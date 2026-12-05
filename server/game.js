'use strict';
const crypto = require('node:crypto');

const MAX_POINTS = 1000;
const GRACE_MS = 500; // network latency allowance after the timer reaches zero
const HOST_IDLE_MS = 15 * 60 * 1000; // destroy game if host is gone this long
const ENDED_TTL_MS = 30 * 60 * 1000;
const UPDATE_THROTTLE_MS = 250;
const MAX_NAME_LEN = 20;
const MAX_PLAYERS = Number(process.env.MAX_PLAYERS) || 600;

function normalizeName(raw) {
  if (typeof raw !== 'string') return '';
  // eslint-disable-next-line no-control-regex
  const name = raw.replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim();
  return name.length > MAX_NAME_LEN ? '' : name;
}

/**
 * One quiz session. State machine: lobby -> (question -> reveal)* -> ended.
 * The server is authoritative for time and score; clients only render state.
 */
class Game {
  constructor({ io, pin, quiz, onDestroy }) {
    this.io = io;
    this.pin = pin;
    this.quiz = quiz;
    this.onDestroy = onDestroy;
    this.hostToken = crypto.randomBytes(16).toString('hex');
    this.hostSocketId = null;

    this.players = new Map(); // id -> player
    this.names = new Set(); // lower-cased, for uniqueness
    this.connectedCount = 0;

    this.phase = 'lobby';
    this.qIndex = -1;
    this.startedAt = 0;
    this.endsAt = 0;
    this.answeredCount = 0;
    this.counts = [];
    this.ranking = [];

    this.questionTimer = null;
    this.updateTimer = null;
    this.idleTimer = null;
    this.endedTimer = null;
  }

  get playerRoom() {
    return `players:${this.pin}`;
  }

  get question() {
    return this.quiz.questions[this.qIndex];
  }

  get isLast() {
    return this.qIndex === this.quiz.questions.length - 1;
  }

  // ---- host ---------------------------------------------------------------

  attachHost(socket) {
    this.hostSocketId = socket.id;
    socket.data.role = 'host';
    socket.data.pin = this.pin;
    clearTimeout(this.idleTimer);
    this.idleTimer = null;
    socket.emit('host:state', this.hostState());
  }

  isHost(socket) {
    return this.hostSocketId === socket.id;
  }

  hostDisconnected(socket) {
    if (this.hostSocketId !== socket.id) return;
    this.hostSocketId = null;
    this.idleTimer = setTimeout(() => this.destroy(), HOST_IDLE_MS);
  }

  start() {
    if (this.phase !== 'lobby' || this.players.size === 0) return;
    this.startQuestion(0);
  }

  next() {
    if (this.phase !== 'reveal') return;
    if (this.isLast) this.end();
    else this.startQuestion(this.qIndex + 1);
  }

  skip() {
    if (this.phase === 'question') this.endQuestion();
  }

  // ---- players ------------------------------------------------------------

  join(socket, rawName) {
    if (this.phase !== 'lobby') return { error: 'This game has already started' };
    const name = normalizeName(rawName);
    if (!name) return { error: `Enter a name of 1-${MAX_NAME_LEN} characters` };
    if (this.names.has(name.toLowerCase())) return { error: 'That name is already taken' };
    if (this.players.size >= MAX_PLAYERS) return { error: 'This game is full' };

    const player = {
      id: crypto.randomBytes(8).toString('hex'),
      name,
      score: 0,
      rank: 0,
      socketId: null,
      connected: false,
      answer: null, // { choice, correct, points } for the current question
      result: null, // same shape, frozen at reveal
    };
    this.players.set(player.id, player);
    this.names.add(name.toLowerCase());
    this.attachPlayer(player, socket);
    this.scheduleHostUpdate();
    return { ok: true, playerId: player.id, name };
  }

  resume(socket, playerId) {
    const player = this.players.get(playerId);
    if (!player) return { error: 'Session expired' };
    this.attachPlayer(player, socket);
    this.scheduleHostUpdate();
    return { ok: true, playerId: player.id, name: player.name };
  }

  attachPlayer(player, socket) {
    if (!player.connected) this.connectedCount++;
    player.connected = true;
    player.socketId = socket.id;
    socket.data.role = 'player';
    socket.data.pin = this.pin;
    socket.data.playerId = player.id;
    socket.join(this.playerRoom);
    socket.emit('player:state', this.playerState(player));
  }

  playerDisconnected(socket) {
    const player = this.players.get(socket.data.playerId);
    // Ignore if the player already re-attached on a newer socket.
    if (!player || player.socketId !== socket.id) return;
    player.connected = false;
    player.socketId = null;
    this.connectedCount--;
    this.scheduleHostUpdate();
    if (this.shouldEndEarly()) this.endQuestion();
  }

  answer(socket, choice) {
    const player = this.players.get(socket.data.playerId);
    if (!player || this.phase !== 'question' || player.answer) return;
    const q = this.question;
    if (!Number.isInteger(choice) || choice < 0 || choice >= q.options.length) return;

    const now = Date.now();
    if (now > this.endsAt + GRACE_MS) return;

    const limitMs = q.time * 1000;
    const elapsed = Math.min(Math.max(now - this.startedAt, 0), limitMs);
    const correct = choice === q.correct;
    // Kahoot-style: 1000 for an instant answer, falling linearly to 500 at the buzzer.
    const points = correct ? Math.round(MAX_POINTS * (1 - elapsed / limitMs / 2)) : 0;

    player.answer = { choice, correct, points };
    this.counts[choice]++;
    this.answeredCount++;
    socket.emit('player:state', this.playerState(player));

    if (this.shouldEndEarly()) this.endQuestion();
    else this.scheduleHostUpdate();
  }

  // ---- game flow ----------------------------------------------------------

  startQuestion(index) {
    const q = this.quiz.questions[index];
    this.phase = 'question';
    this.qIndex = index;
    this.counts = q.options.map(() => 0);
    this.answeredCount = 0;
    for (const p of this.players.values()) {
      p.answer = null;
      p.result = null;
    }
    this.startedAt = Date.now();
    this.endsAt = this.startedAt + q.time * 1000;
    this.questionTimer = setTimeout(() => this.endQuestion(), q.time * 1000 + GRACE_MS);

    // One broadcast for everybody (nobody has answered yet).
    this.io.to(this.playerRoom).emit('player:state', this.questionState(null, q.time * 1000));
    this.emitHost('host:state', this.hostState());
  }

  endQuestion() {
    if (this.phase !== 'question') return;
    clearTimeout(this.questionTimer);
    this.phase = 'reveal';

    for (const p of this.players.values()) {
      const a = p.answer;
      p.result = { choice: a ? a.choice : null, correct: !!(a && a.correct), points: a ? a.points : 0 };
      p.score += p.result.points;
    }
    this.ranking = [...this.players.values()].sort((a, b) => b.score - a.score);
    this.ranking.forEach((p, i) => {
      p.rank = i + 1;
    });

    for (const p of this.players.values()) {
      if (p.connected) this.io.to(p.socketId).emit('player:state', this.playerState(p));
    }
    this.emitHost('host:state', this.hostState());
  }

  end() {
    this.phase = 'ended';
    this.endedTimer = setTimeout(() => this.destroy(), ENDED_TTL_MS);
    for (const p of this.players.values()) {
      if (p.connected) this.io.to(p.socketId).emit('player:state', this.playerState(p));
    }
    this.emitHost('host:state', this.hostState());
  }

  destroy() {
    clearTimeout(this.questionTimer);
    clearTimeout(this.updateTimer);
    clearTimeout(this.idleTimer);
    clearTimeout(this.endedTimer);
    this.io.to(this.playerRoom).emit('game:closed');
    this.emitHost('game:closed');
    this.onDestroy(this.pin);
  }

  shouldEndEarly() {
    if (this.phase !== 'question' || this.connectedCount === 0) return false;
    for (const p of this.players.values()) {
      if (p.connected && !p.answer) return false;
    }
    return true;
  }

  // ---- state snapshots ----------------------------------------------------

  emitHost(event, payload) {
    if (this.hostSocketId) this.io.to(this.hostSocketId).emit(event, payload);
  }

  /** Coalesces bursts of joins/answers into at most one host update per interval. */
  scheduleHostUpdate() {
    if (this.updateTimer || !this.hostSocketId) return;
    this.updateTimer = setTimeout(() => {
      this.updateTimer = null;
      if (this.phase === 'lobby') {
        this.emitHost('host:state', this.hostState());
      } else if (this.phase === 'question') {
        this.emitHost('host:progress', this.progress());
      }
    }, UPDATE_THROTTLE_MS);
  }

  progress() {
    return { answered: this.answeredCount, connected: this.connectedCount, count: this.players.size };
  }

  questionState(answered, remainingMs) {
    const q = this.question;
    return {
      phase: 'question',
      index: this.qIndex,
      total: this.quiz.questions.length,
      text: q.text,
      options: q.options,
      limitMs: q.time * 1000,
      remainingMs,
      answered,
    };
  }

  playerState(p) {
    const count = this.players.size;
    switch (this.phase) {
      case 'lobby':
        return { phase: 'lobby', name: p.name, count };
      case 'question':
        return this.questionState(
          p.answer ? p.answer.choice : null,
          Math.max(0, this.endsAt - Date.now()),
        );
      case 'reveal':
        return {
          phase: 'reveal',
          index: this.qIndex,
          total: this.quiz.questions.length,
          correctIndex: this.question.correct,
          choice: p.result.choice,
          wasCorrect: p.result.correct,
          points: p.result.points,
          score: p.score,
          rank: p.rank,
          count,
          isLast: this.isLast,
        };
      default:
        return { phase: 'ended', name: p.name, score: p.score, rank: p.rank, count };
    }
  }

  hostState() {
    const base = { pin: this.pin, title: this.quiz.title, count: this.players.size };
    const board = (n) =>
      this.ranking.slice(0, n).map((p) => ({
        name: p.name,
        score: p.score,
        points: p.result ? p.result.points : 0,
      }));

    switch (this.phase) {
      case 'lobby':
        return { ...base, phase: 'lobby', names: [...this.players.values()].map((p) => p.name) };
      case 'question': {
        const q = this.question;
        return {
          ...base,
          phase: 'question',
          index: this.qIndex,
          total: this.quiz.questions.length,
          text: q.text,
          options: q.options,
          limitMs: q.time * 1000,
          remainingMs: Math.max(0, this.endsAt - Date.now()),
          ...this.progress(),
        };
      }
      case 'reveal': {
        const q = this.question;
        return {
          ...base,
          phase: 'reveal',
          index: this.qIndex,
          total: this.quiz.questions.length,
          text: q.text,
          options: q.options,
          correctIndex: q.correct,
          counts: this.counts,
          leaderboard: board(5),
          isLast: this.isLast,
        };
      }
      default:
        return { ...base, phase: 'ended', leaderboard: board(10) };
    }
  }
}

module.exports = { Game, normalizeName };
