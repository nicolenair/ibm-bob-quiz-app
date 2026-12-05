'use strict';
const socket = io();
const root = document.getElementById('root');
const SESSION_KEY = 'quiz.player';

const urlPin = (new URLSearchParams(location.search).get('pin') || '').replace(/\D/g, '').slice(0, 6);
{
  // Scanning a QR for a new game must not resume a stale session from another game.
  const saved = JSON.parse(sessionStorage.getItem(SESSION_KEY) || 'null');
  if (saved && urlPin && saved.pin !== urlPin) sessionStorage.removeItem(SESSION_KEY);
}
let stopTimer = null;
let joined = false;

function render(...nodes) {
  if (stopTimer) stopTimer();
  stopTimer = null;
  root.replaceChildren(...nodes);
}

function center(...kids) {
  return [header(), el('main', { class: 'stage' }, el('div', { class: 'center' }, kids))];
}

// ---- join form (QR scan lands here with ?pin= prefilled) -------------------------

function showJoin(error) {
  const pin = el('input', { type: 'text', class: 'pin', id: 'pin', inputmode: 'numeric', autocomplete: 'off', maxlength: '6', placeholder: '000000', 'aria-label': 'Game PIN', value: urlPin });
  const name = el('input', { type: 'text', id: 'name', maxlength: '20', autocomplete: 'nickname', placeholder: 'Your name', 'aria-label': 'Your name' });
  const msg = el('div', { class: 'notice', hidden: !error, text: error || '' });
  const btn = el('button', { class: 'btn', text: 'Join', onclick: submit });

  function submit() {
    msg.hidden = true;
    btn.disabled = true;
    socket.emit('player:join', { pin: pin.value.trim(), name: name.value }, (res) => {
      if (res.error) {
        btn.disabled = false;
        msg.textContent = res.error;
        msg.hidden = false;
        return;
      }
      joined = true;
      sessionStorage.setItem(SESSION_KEY, JSON.stringify({ pin: pin.value.trim(), playerId: res.playerId }));
      // Drop the PIN from the address bar so a refresh resumes instead of re-joining.
      history.replaceState(null, '', '/play');
    });
  }
  for (const input of [pin, name]) input.addEventListener('keydown', (e) => e.key === 'Enter' && submit());

  render(...center(
    el('h1', { text: urlPin ? 'You scanned the code' : 'Join a game' }),
    el('div', { class: 'panel' },
      el('div', { class: 'field', hidden: !!urlPin }, el('label', { class: 'label', for: 'pin', text: 'Game PIN' }), pin),
      el('div', { class: 'field' }, el('label', { class: 'label', for: 'name', text: 'Nickname' }), name),
      msg, btn)),
  );
  (urlPin ? name : pin).focus();
}

// ---- game screens ----------------------------------------------------------------

function showLobby(s) {
  render(...center(
    el('h1', { text: `You're in, ${s.name}` }),
    el('div', { class: 'spinner', role: 'status', 'aria-label': 'Waiting' }),
    el('p', { class: 'muted', text: 'Waiting for the host to start…' }),
    el('p', { class: 'label', text: `${s.count} ${s.count === 1 ? 'player' : 'players'} joined` })));
}

function showQuestion(s) {
  const bar = timerBar();
  const answered = s.answered !== null;
  const tiles = s.options.map((o, i) => {
    const attrs = { class: `tile c${i}${answered && s.answered === i ? ' picked' : ''}${answered && s.answered !== i ? ' dim' : ''}`, 'aria-label': o };
    if (!answered) attrs.onclick = () => pick(i);
    return el(answered ? 'div' : 'button', attrs, shapeIcon(i), el('span', { text: o }));
  });

  function pick(i) {
    socket.emit('player:answer', { choice: i });
    // Optimistic lock so double taps can't re-send; server state confirms.
    for (const t of document.querySelectorAll('.answers.player button.tile')) {
      t.disabled = true;
      t.classList.add(t.classList.contains(`c${i}`) ? 'picked' : 'dim');
    }
  }

  render(
    header(`${s.index + 1} / ${s.total}`),
    bar,
    el('main', { class: 'stage' },
      el('div', { class: 'player-q', text: answered ? 'Answer locked in. Waiting for others…' : s.text }),
      el('div', { class: 'answers player' }, tiles)),
  );
  stopTimer = runTimer({ remainingMs: s.remainingMs, limitMs: s.limitMs, bar });
}

function showReveal(s) {
  const good = s.wasCorrect;
  const timedOut = s.choice === null;
  render(...center(
    el('div', { class: `result ${good ? 'good' : 'bad'}` },
      el('div', { class: 'big', text: good ? 'Correct' : timedOut ? "Time's up" : 'Incorrect' }),
      el('div', { class: 'mono', text: good ? `+${s.points}` : '+0' })),
    el('div', { class: 'stat' },
      el('div', {}, el('div', { class: 'label', text: 'Score' }), el('div', { class: 'v', text: String(s.score) })),
      el('div', {}, el('div', { class: 'label', text: 'Rank' }), el('div', { class: 'v', text: `${s.rank} / ${s.count}` }))),
    el('p', { class: 'muted', text: s.isLast ? 'Waiting for final results…' : 'Next question coming up…' })));
}

function showEnded(s) {
  sessionStorage.removeItem(SESSION_KEY);
  render(...center(
    el('h1', { text: 'Game over' }),
    el('div', { class: 'stat' },
      el('div', {}, el('div', { class: 'label', text: 'Final rank' }), el('div', { class: 'v', text: `${s.rank} / ${s.count}` })),
      el('div', {}, el('div', { class: 'label', text: 'Score' }), el('div', { class: 'v', text: String(s.score) }))),
    el('a', { class: 'btn', href: '/play', style: 'text-decoration:none;min-width:240px', text: 'Play again' })));
}

// ---- socket wiring -----------------------------------------------------------------

socket.on('player:state', (s) => {
  joined = true;
  if (s.phase === 'lobby') showLobby(s);
  else if (s.phase === 'question') showQuestion(s);
  else if (s.phase === 'reveal') showReveal(s);
  else showEnded(s);
});

socket.on('game:closed', () => {
  sessionStorage.removeItem(SESSION_KEY);
  joined = false;
  showJoin('The game has ended');
});

// Runs on first load and after each reconnect (e.g. phone sleeps, wifi drops).
socket.on('connect', () => {
  const saved = JSON.parse(sessionStorage.getItem(SESSION_KEY) || 'null');
  if (saved) {
    socket.emit('player:resume', saved, (res) => {
      if (res.error) {
        sessionStorage.removeItem(SESSION_KEY);
        joined = false;
        showJoin(res.error);
      }
    });
  } else if (!joined) {
    showJoin();
  }
});
