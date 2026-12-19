'use strict';
const assert = require('node:assert/strict');
const http = require('node:http');
const { test, beforeEach } = require('node:test');

process.env.ADMIN_PASSWORD = 'correct horse';
for (const name of ['VERCEL', 'BLOB_READ_WRITE_TOKEN', 'KV_REST_API_URL', 'UPSTASH_REDIS_REST_URL']) delete process.env[name];

const sync = require('../sync.js');
const { EMPTY, LEAD_MS, actions } = require('../api/_lib/state');

const VIDEO = { url: '/media/a.mp4', name: 'a.mp4', duration: 20, size: 0 };
const playing = () => actions.video(EMPTY, 1_000_000, VIDEO);

/* Calls an endpoint the way Vercel does. */
async function call(name, { method = 'POST', body, cookie, ip = '10.0.0.1' } = {}) {
  const headers = {};
  const res = {
    setHeader: (key, value) => { headers[key.toLowerCase()] = value; },
    end: (text) => { res.text = text; },
  };
  const req = { method, body, headers: { cookie, 'x-forwarded-for': ip }, socket: {} };
  await require(`../api/${name}.js`)(req, res);
  return { status: res.statusCode, headers, body: JSON.parse(res.text) };
}

async function signIn(ip) {
  const reply = await call('login', { body: { password: 'correct horse' }, ip });
  return reply.headers['set-cookie'].split(';')[0];
}

test('every screen works out the same position, and it loops', () => {
  const state = playing();
  assert.equal(sync.positionAt(state, state.epoch + 5000), 5);
  assert.equal(sync.positionAt(state, state.epoch + 25000), 5);
  assert.equal(sync.positionAt(state, state.epoch - 1000), 19);
});

test('error is measured the short way round the loop', () => {
  assert.ok(Math.abs(sync.circularError(0.1, 19.9, 20) - 0.2) < 1e-9);
  assert.ok(Math.abs(sync.circularError(19.9, 0.1, 20) + 0.2) < 1e-9);
});

test('clock uses the quickest round trip', () => {
  assert.equal(sync.bestOffset([{ rtt: 300, offset: 90 }, { rtt: 20, offset: 5 }, { rtt: 80, offset: 30 }]), 5);
});

test('correction: leaves small errors, nudges medium ones, jumps on large ones', () => {
  assert.deepEqual(sync.correction(0.02, 1, true), { seek: false, rate: 1 });
  assert.ok(sync.correction(0.1, 1, true).rate > 1);
  assert.ok(sync.correction(-0.1, 1, true).rate < 1);
  assert.ok(sync.correction(0.02, 1.02, true).rate > 1, 'keeps nudging until well inside');
  assert.equal(sync.correction(2, 1, true).seek, true);
  assert.equal(sync.correction(0.2, 1, false).seek, true, 'TVs without speed control jump sooner');
});

test('pause freezes one agreed frame and play resumes from it', () => {
  const now = 1_010_000;
  const paused = actions.pause(playing(), now);
  assert.equal(paused.effectiveAt, now + LEAD_MS);
  assert.equal(paused.pausedAt, sync.positionAt(playing(), now + LEAD_MS));

  const resumed = actions.play(paused, now + 60_000);
  assert.equal(sync.positionAt(resumed, resumed.effectiveAt), paused.pausedAt);
});

test('repeating a command changes nothing, and nothing to pause without a video', () => {
  const paused = actions.pause(playing(), 1_010_000);
  assert.equal(actions.pause(paused, 1_020_000), paused);
  assert.equal(actions.unmute(paused, 0), paused);
  assert.equal(actions.pause(EMPTY, 0), EMPTY);
});

test('sound is on by default and a new video keeps the mute choice', () => {
  assert.equal(EMPTY.muted, false);
  assert.equal(actions.video(actions.mute(EMPTY), 0, VIDEO).muted, true);
});

test('control and upload refuse visitors and forged or expired sessions', async () => {
  const cookie = await signIn('10.0.1.1');
  const expired = cookie.replace(/=\d+/, '=1000');
  const extended = cookie.replace(/=\d+/, '=99999999999999');
  for (const bad of [undefined, 'videoduper_admin=1.x', expired, extended]) {
    assert.equal((await call('control', { body: { action: 'pause' }, cookie: bad })).status, 401);
    assert.equal((await call('upload', { body: {}, cookie: bad })).status, 401);
  }
});

test('login rejects a wrong password, then blocks repeated guessing', async () => {
  const guess = () => call('login', { body: { password: 'nope' }, ip: '10.0.2.1' });
  for (let i = 0; i < 10; i++) assert.equal((await guess()).status, 401);
  assert.equal((await guess()).status, 429);
  assert.equal((await call('login', { body: undefined, ip: '10.0.2.2' })).status, 401);
});

test('no password configured means nobody gets in', async () => {
  const saved = process.env.ADMIN_PASSWORD;
  delete process.env.ADMIN_PASSWORD;
  try {
    assert.equal((await call('login', { body: { password: '' }, ip: '10.0.3.1' })).status, 503);
    assert.equal((await call('login', { body: { password: 'undefined' }, ip: '10.0.3.2' })).status, 503);
  } finally {
    process.env.ADMIN_PASSWORD = saved;
  }
});

test('admin commands reach viewers, and viewers speed up while admin is open', async () => {
  const cookie = await signIn('10.0.4.1');
  const before = await call('state', { method: 'GET' });
  assert.equal(before.body.state.video, null);

  const set = await call('control', { cookie, body: { action: 'video', video: VIDEO } });
  assert.equal(set.status, 200);
  assert.equal(set.body.uploads, 'local');
  await call('control', { cookie, body: { action: 'mute' } });
  await call('control', { cookie, body: { action: 'pause' } });

  const { body, headers } = await call('state', { method: 'GET' });
  assert.equal(headers['cache-control'], 'no-store');
  assert.equal(body.poll, 1000);
  assert.deepEqual([body.state.video.url, body.state.muted, body.state.paused], ['/media/a.mp4', true, true]);
});

test('control rejects unknown actions and bad videos', async () => {
  const cookie = await signIn('10.0.5.1');
  const status = async (body) => (await call('control', { cookie, body })).status;
  assert.equal(await status({ action: 'constructor' }), 400);
  assert.equal(await status(undefined), 400);
  assert.equal(await status({ action: 'video' }), 400);
  assert.equal(await status({ action: 'video', video: { ...VIDEO, duration: null } }), 400);
  assert.equal(await status({ action: 'video', video: { ...VIDEO, url: 'https://evil.example/x.mp4' } }), 400);
});

test('upload gives a signed-in admin a token limited to videos', async () => {
  const cookie = await signIn('10.0.6.1');
  const body = { type: 'blob.generate-client-token', payload: { pathname: 'a.mp4', clientPayload: null, multipart: true } };
  assert.equal((await call('upload', { cookie, body })).status, 503, 'says so when Blob is not connected');

  process.env.BLOB_READ_WRITE_TOKEN = 'vercel_blob_rw_teststore_secret';
  try {
    const { status, body: reply } = await call('upload', { cookie, body });
    assert.equal(status, 200);
    const encoded = reply.clientToken.split('_').pop();
    const [, payload] = Buffer.from(encoded, 'base64').toString().split('.');
    const limits = JSON.parse(Buffer.from(payload, 'base64').toString());
    assert.deepEqual(limits.allowedContentTypes, ['video/mp4', 'video/webm']);
    assert.equal(limits.maximumSizeInBytes, 500 * 1024 * 1024);
  } finally {
    delete process.env.BLOB_READ_WRITE_TOKEN;
  }
});

test('Redis: sends pipelined commands with the token and reads the replies', async () => {
  const seen = [];
  const server = http.createServer(async (req, res) => {
    let text = '';
    for await (const chunk of req) text += chunk;
    seen.push({ url: req.url, auth: req.headers.authorization, body: JSON.parse(text) });
    res.end(JSON.stringify([{ result: [JSON.stringify({ ...EMPTY, version: 7 }), null] }]));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  process.env.KV_REST_API_URL = `http://127.0.0.1:${server.address().port}`;
  process.env.KV_REST_API_TOKEN = 'secret';
  try {
    const { body } = await call('state', { method: 'GET' });
    assert.equal(body.state.version, 7);
    assert.equal(body.poll, 15000);
    assert.deepEqual(seen, [{
      url: '/pipeline',
      auth: 'Bearer secret',
      body: [['MGET', 'videoduper:state', 'videoduper:admin']],
    }]);
  } finally {
    delete process.env.KV_REST_API_URL;
    delete process.env.KV_REST_API_TOKEN;
    server.close();
  }
});

test('on Vercel without storage, the reason is reported', async () => {
  process.env.VERCEL = '1';
  try {
    const { status, body } = await call('state', { method: 'GET' });
    assert.equal(status, 503);
    assert.match(body.error, /Upstash Redis/);
  } finally {
    delete process.env.VERCEL;
  }
});
