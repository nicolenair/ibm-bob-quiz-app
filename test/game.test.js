'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { io: connect } = require('socket.io-client');
const { server, io, games } = require('../server/index');

let url;
const clients = [];

before(async () => {
  await new Promise((r) => server.listen(0, r));
  url = `http://localhost:${server.address().port}`;
});

after(async () => {
  for (const c of clients) c.close();
  for (const g of games.values()) g.destroy();
  await io.close();
});

function client() {
  const c = connect(url, { transports: ['websocket'], forceNew: true });
  clients.push(c);
  return c;
}
const emit = (c, ev, payload) => new Promise((r) => c.emit(ev, payload, r));
const once = (c, ev, pred = () => true) =>
  new Promise((resolve) => {
    const h = (s) => {
      if (pred(s)) {
        c.off(ev, h);
        resolve(s);
      }
    };
    c.on(ev, h);
  });

test('full game: join, answer, score, leaderboard', async () => {
  const host = client();
  const created = await emit(host, 'host:create', { quizId: 'sample' });
  assert.ok(created.ok);
  const { pin } = created;

  const qr = await (await fetch(`${url}/api/join/${pin}`)).json();
  assert.match(qr.url, new RegExp(`/play\\?pin=${pin}$`));
  assert.match(qr.svg, /<svg/);

  const a = client();
  const b = client();
  assert.ok((await emit(a, 'player:join', { pin, name: 'Alice' })).ok);
  assert.ok((await emit(b, 'player:join', { pin, name: 'Bob' })).ok);
  assert.match((await emit(client(), 'player:join', { pin, name: 'alice' })).error, /taken/);

  const q1 = once(a, 'player:state', (s) => s.phase === 'question');
  host.emit('host:start');
  const question = await q1;
  assert.equal(question.index, 0);
  assert.equal(question.options.length, 4);
  assert.equal(question.correct, undefined, 'answer must not leak to players');

  a.emit('player:answer', { choice: 1 }); // correct
  b.emit('player:answer', { choice: 0 }); // wrong
  const revealA = await once(a, 'player:state', (s) => s.phase === 'reveal');
  const revealB = await once(b, 'player:state', (s) => s.phase === 'reveal').catch(() => null);

  assert.equal(revealA.wasCorrect, true);
  assert.ok(revealA.points >= 500 && revealA.points <= 1000);
  assert.equal(revealA.rank, 1);
  if (revealB) assert.equal(revealB.points, 0);
});

test('rejects bad input and unknown pins', async () => {
  const c = client();
  assert.match((await emit(c, 'player:join', { pin: '000000', name: 'x' })).error, /not found/i);
  assert.match((await emit(c, 'host:create', { quizId: 'nope' })).error, /not found/i);
  assert.equal((await fetch(`${url}/api/join/abc`)).status, 404);
});
