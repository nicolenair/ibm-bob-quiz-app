'use strict';
const http = require('node:http');
const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const QRCode = require('qrcode');
const { Server } = require('socket.io');
const { Game } = require('./game');
const { loadQuizzes } = require('./quizzes');

const PORT = Number(process.env.PORT) || 3000;
const MAX_GAMES = Number(process.env.MAX_GAMES) || 50;
const ROOT = path.join(__dirname, '..');

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', true);
const server = http.createServer(app);
const io = new Server(server, {
  maxHttpBufferSize: 10 * 1024, // messages are tiny; reject anything large
  perMessageDeflate: false, // saves CPU/memory with hundreds of sockets
  pingInterval: 20000,
  pingTimeout: 25000,
});

const games = new Map(); // pin -> Game

function newPin() {
  for (let i = 0; i < 100; i++) {
    const pin = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
    if (!games.has(pin)) return pin;
  }
  return null;
}

// ---- HTTP ------------------------------------------------------------------

app.get('/healthz', (_req, res) => res.json({ ok: true, games: games.size }));

// Base URL players' phones can reach. Set PUBLIC_URL (e.g. https://quiz.example.com)
// when running behind a proxy or when the host opens the app via localhost.
function publicBase(req) {
  const base = process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`;
  return base.replace(/\/+$/, '');
}

// Join link + QR code (SVG) for a game. Scanning lands on /play?pin=XXXXXX.
app.get('/api/join/:pin', async (req, res) => {
  const { pin } = req.params;
  if (!/^\d{6}$/.test(pin) || !games.has(pin)) return res.status(404).json({ error: 'Game not found' });
  const url = `${publicBase(req)}/play?pin=${pin}`;
  const svg = await QRCode.toString(url, { type: 'svg', margin: 1, errorCorrectionLevel: 'M' });
  res.json({ url, svg });
});

app.get('/api/quizzes', (_req, res) => {
  const list = [...loadQuizzes().values()].map((q) => ({
    id: q.id,
    title: q.title,
    questions: q.questions.length,
  }));
  res.json(list);
});

const asset = { maxAge: '1h' };
app.use('/fonts/plex-sans', express.static(path.join(ROOT, 'node_modules/@fontsource/ibm-plex-sans/files'), asset));
app.use('/fonts/plex-mono', express.static(path.join(ROOT, 'node_modules/@fontsource/ibm-plex-mono/files'), asset));
app.use(express.static(path.join(ROOT, 'public'), { extensions: ['html'], maxAge: 0 }));

// ---- Sockets ---------------------------------------------------------------

// Wrap handlers so a bad payload from one client can never crash the process.
const safe = (fn) => (...args) => {
  const ack = typeof args[args.length - 1] === 'function' ? args[args.length - 1] : () => {};
  try {
    fn(...args);
  } catch (err) {
    console.error('handler error:', err);
    ack({ error: 'Server error' });
  }
};

function hostGame(socket) {
  if (socket.data.role !== 'host') return null;
  const game = games.get(socket.data.pin);
  return game && game.isHost(socket) ? game : null;
}

io.on('connection', (socket) => {
  socket.on(
    'host:create',
    safe((payload, ack) => {
      const quiz = loadQuizzes().get(payload && payload.quizId);
      if (!quiz) return ack({ error: 'Quiz not found' });
      if (games.size >= MAX_GAMES) return ack({ error: 'Server is at capacity' });
      const pin = newPin();
      if (!pin) return ack({ error: 'Could not allocate a PIN' });
      const game = new Game({ io, pin, quiz, onDestroy: (p) => games.delete(p) });
      games.set(pin, game);
      game.attachHost(socket);
      ack({ ok: true, pin, hostToken: game.hostToken });
    }),
  );

  socket.on(
    'host:resume',
    safe((payload, ack) => {
      const game = payload && games.get(String(payload.pin));
      if (!game || game.hostToken !== payload.hostToken) return ack({ error: 'Game not found' });
      game.attachHost(socket);
      ack({ ok: true, pin: game.pin });
    }),
  );

  socket.on('host:start', safe(() => hostGame(socket)?.start()));
  socket.on('host:next', safe(() => hostGame(socket)?.next()));
  socket.on('host:skip', safe(() => hostGame(socket)?.skip()));

  socket.on(
    'player:join',
    safe((payload, ack) => {
      const game = payload && games.get(String(payload.pin));
      if (!game) return ack({ error: 'Game not found. Check the PIN.' });
      if (socket.data.pin) return ack({ error: 'Already joined' });
      ack(game.join(socket, payload.name));
    }),
  );

  socket.on(
    'player:resume',
    safe((payload, ack) => {
      const game = payload && games.get(String(payload.pin));
      if (!game) return ack({ error: 'Game not found' });
      ack(game.resume(socket, String(payload.playerId)));
    }),
  );

  socket.on(
    'player:answer',
    safe((payload) => {
      if (socket.data.role !== 'player') return;
      games.get(socket.data.pin)?.answer(socket, payload && payload.choice);
    }),
  );

  socket.on('disconnect', () => {
    const game = games.get(socket.data.pin);
    if (!game) return;
    if (socket.data.role === 'host') game.hostDisconnected(socket);
    else if (socket.data.role === 'player') game.playerDisconnected(socket);
  });
});

if (require.main === module) {
  server.listen(PORT, () => console.log(`Quiz server listening on :${PORT}`));
  const shutdown = () => {
    io.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

module.exports = { server, io, games };
