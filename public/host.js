'use strict';
const socket = io();
const root = document.getElementById('root');
const SESSION_KEY = 'quiz.host';

let state = null;
let stopTimer = null;
let joinInfo = null; // { url, svg }

function render(...nodes) {
  if (stopTimer) stopTimer();
  stopTimer = null;
  root.replaceChildren(...nodes);
}

// ---- screens -----------------------------------------------------------------

async function showPicker(error) {
  render(header(), el('main', { class: 'stage' }, el('div', { class: 'center' }, el('p', { class: 'muted', text: 'Loading quizzes…' }))));
  let quizzes = [];
  try {
    quizzes = await (await fetch('/api/quizzes')).json();
  } catch {
    error = 'Could not load quizzes';
  }
  const select = el('select', { id: 'quiz', 'aria-label': 'Quiz' }, quizzes.map((q) => el('option', { value: q.id, text: `${q.title} (${q.questions} questions)` })));
  const start = el('button', { class: 'btn', text: 'Create game', disabled: quizzes.length === 0, onclick: () => create(select.value, start, msg) });
  const msg = el('div', { class: 'notice', hidden: !error, text: error || '' });
  render(
    header(),
    el('main', { class: 'stage' }, el('div', { class: 'center' },
      el('h1', { text: 'Host a game' }),
      el('div', { class: 'panel' },
        el('div', { class: 'field' }, el('label', { class: 'label', for: 'quiz', text: 'Choose a quiz' }), select),
        msg, start))),
  );
}

function create(quizId, btn, msg) {
  btn.disabled = true;
  socket.emit('host:create', { quizId }, (res) => {
    if (res.error) {
      btn.disabled = false;
      msg.textContent = res.error;
      msg.hidden = false;
      return;
    }
    sessionStorage.setItem(SESSION_KEY, JSON.stringify({ pin: res.pin, hostToken: res.hostToken }));
    joinInfo = null;
  });
}

async function loadJoinInfo(pin) {
  try {
    const res = await fetch(`/api/join/${pin}`);
    if (res.ok) joinInfo = await res.json();
  } catch { /* QR is optional; PIN still displayed */ }
  if (state && state.phase === 'lobby') showLobby(state);
}

function qrNode() {
  if (!joinInfo) return el('div', { class: 'spinner', role: 'status', 'aria-label': 'Loading QR code' });
  return el('img', {
    class: 'qr',
    alt: `QR code to join: ${joinInfo.url}`,
    src: `data:image/svg+xml;utf8,${encodeURIComponent(joinInfo.svg)}`,
  });
}

function showLobby(s) {
  const url = joinInfo ? joinInfo.url : '';
  render(
    header(`${s.title}`),
    el('main', { class: 'stage' }, el('div', { class: 'center' },
      el('div', { class: 'lobby-join' },
        el('div', { class: 'qr-box' }, qrNode()),
        el('div', { class: 'pin-box' },
          el('div', { class: 'label', text: 'Scan the QR code, or go to' }),
          el('div', { class: 'joinhint mono', text: url ? url.replace(/\?.*$/, '') : '/play' }),
          el('div', { class: 'label', style: 'margin-top:16px', text: 'and enter the game PIN' }),
          el('div', { class: 'pin-num', text: s.pin }))),
      el('div', { class: 'count-big', text: String(s.count) }),
      el('div', { class: 'label', text: s.count === 1 ? 'player joined' : 'players joined' }),
      el('div', { class: 'chips' }, s.names.slice(-200).map((n) => el('span', { class: 'chip', text: n }))),
      el('div', { class: 'panel', style: 'max-width:320px' },
        el('button', { class: 'btn', text: 'Start game', disabled: s.count === 0, onclick: () => socket.emit('host:start') })))),
  );
}

function showQuestion(s) {
  const bar = timerBar();
  const clock = el('div', { class: 'big-clock' });
  const answered = el('span', { id: 'answered' });
  const skip = el('button', { class: 'btn secondary small', text: 'Skip', onclick: () => socket.emit('host:skip') });
  render(
    header(s.title),
    bar,
    el('main', { class: 'q-wrap' },
      el('div', { class: 'q-top' }, el('span', { text: `Question ${s.index + 1} of ${s.total}` }), answered),
      el('div', { style: 'display:flex;gap:24px;align-items:center;justify-content:space-between' },
        el('div', { class: 'q-text', text: s.text }), clock),
      el('div', { class: 'answers' }, s.options.map((o, i) => el('div', { class: `tile c${i}` }, shapeIcon(i), el('span', { text: o })))),
      el('div', { style: 'margin-top:auto;align-self:flex-end' }, skip)),
  );
  updateProgress(s);
  stopTimer = runTimer({ remainingMs: s.remainingMs, limitMs: s.limitMs, bar, clock });
}

function updateProgress(p) {
  const a = document.getElementById('answered');
  if (a) a.textContent = `${p.answered} / ${p.connected} answered`;
}

function showReveal(s) {
  render(
    header(s.title),
    el('main', { class: 'q-wrap' },
      el('div', { class: 'q-top' }, el('span', { text: `Question ${s.index + 1} of ${s.total}` })),
      el('div', { class: 'q-text', text: s.text }),
      el('div', { class: 'answers' }, s.options.map((o, i) => el('div', { class: `tile c${i}${i === s.correctIndex ? ' correct' : ' dim'}` },
        shapeIcon(i), el('span', { text: o }), el('span', { class: 'count', text: String(s.counts[i]) })))),
      el('div', { class: 'center', style: 'flex:0 0 auto;padding:0' },
        el('h2', { text: 'Leaderboard' }), board(s.leaderboard, true),
        el('div', { class: 'panel', style: 'max-width:320px;padding:0;background:none' },
          el('button', { class: 'btn', text: s.isLast ? 'Final results' : 'Next question', onclick: () => socket.emit('host:next') })))),
  );
}

function board(rows, showPts) {
  return el('div', { class: 'board' }, rows.map((r, i) => el('div', { class: `row${i === 0 ? ' first' : ''}` },
    el('span', { class: 'rk', text: String(i + 1) }),
    el('span', { text: r.name }),
    el('span', { class: 'pts', text: showPts && r.points ? `+${r.points}` : '' }),
    el('span', { class: 'sc', text: String(r.score) }))));
}

function showEnded(s) {
  sessionStorage.removeItem(SESSION_KEY);
  render(
    header(s.title),
    el('main', { class: 'stage' }, el('div', { class: 'center' },
      el('h1', { text: 'Final results' }),
      board(s.leaderboard, false),
      el('div', { class: 'panel', style: 'max-width:320px' },
        el('a', { class: 'btn', href: '/host', style: 'text-decoration:none', text: 'New game' })))),
  );
}

// ---- socket wiring -------------------------------------------------------------

socket.on('host:state', (s) => {
  const phaseChanged = !state || state.phase !== s.phase;
  state = s;
  if (s.phase === 'lobby') {
    if (!joinInfo) loadJoinInfo(s.pin);
    showLobby(s);
  } else if (s.phase === 'question') showQuestion(s);
  else if (s.phase === 'reveal') showReveal(s);
  else if (phaseChanged || s.phase === 'ended') showEnded(s);
});

socket.on('host:progress', (p) => updateProgress(p));

socket.on('game:closed', () => {
  sessionStorage.removeItem(SESSION_KEY);
  state = null;
  showPicker('The game was closed');
});

function resumeOrPick() {
  const saved = JSON.parse(sessionStorage.getItem(SESSION_KEY) || 'null');
  if (!saved) return showPicker();
  socket.emit('host:resume', saved, (res) => {
    if (res.error) {
      sessionStorage.removeItem(SESSION_KEY);
      showPicker();
    }
  });
}

// Runs on first load and again after every reconnect (new socket id).
socket.on('connect', resumeOrPick);
