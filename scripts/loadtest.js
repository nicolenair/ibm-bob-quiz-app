'use strict';
// Usage: node scripts/loadtest.js [url] [players]   (defaults: http://localhost:3000, 400)
const { io } = require('socket.io-client');

const URL_ = process.argv[2] || 'http://localhost:3000';
const N = Number(process.argv[3]) || 400;
const emit = (s, ev, p) => new Promise((r) => s.emit(ev, p, r));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const host = io(URL_, { transports: ['websocket'] });
  const { pin, error } = await emit(host, 'host:create', { quizId: 'sample' });
  if (error) throw new Error(error);
  console.log(`game ${pin}, connecting ${N} players...`);

  const latencies = [];
  let revealed = 0;
  const players = [];
  for (let i = 0; i < N; i++) {
    const s = io(URL_, { transports: ['websocket'] });
    s.on('player:state', (st) => {
      if (st.phase === 'question' && st.answered === null) {
        setTimeout(() => {
          s.t0 = Date.now();
          s.emit('player:answer', { choice: Math.floor(Math.random() * st.options.length) });
        }, Math.random() * 3000);
      } else if (st.phase === 'question') {
        latencies.push(Date.now() - s.t0);
      } else if (st.phase === 'reveal') revealed++;
    });
    players.push(s);
    emit(s, 'player:join', { pin, name: `player-${i}` }).then((r) => r.error && console.error(r.error));
    if (i % 50 === 49) await sleep(100);
  }
  await sleep(2000);
  host.emit('host:start');

  const waitFor = (phase) =>
    new Promise((resolve) => {
      const h = (s) => {
        if (s.phase === phase) {
          host.off('host:state', h);
          resolve(s);
        }
      };
      host.on('host:state', h);
    });

  const total = 8;
  for (let q = 0; q < total; q++) {
    const reveal = await waitFor('reveal');
    console.log(`question ${q + 1}/${total} revealed (${reveal.counts.join('/')})`);
    host.emit('host:next');
  }
  await sleep(1000);
  latencies.sort((a, b) => a - b);
  const p = (x) => latencies[Math.floor(latencies.length * x)] || 0;
  console.log(`reveals received: ${revealed}`);
  console.log(`answer ack latency ms  p50=${p(0.5)} p95=${p(0.95)} p99=${p(0.99)}`);
  players.forEach((s) => s.close());
  host.close();
  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
