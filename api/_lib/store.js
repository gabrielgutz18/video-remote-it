'use strict';
/*
 * Holds the play/pause/mute state and the "admin is here" marker.
 * On Vercel this is Upstash Redis. Without it (local use) it is kept in memory.
 */
const { HttpError } = require('./http');
const { EMPTY } = require('./state');

const STATE_KEY = 'videoduper:state';
const ADMIN_KEY = 'videoduper:admin';
const ADMIN_TTL_SECONDS = 30;

const memory = new Map();

function memoryRun([name, key, ...args]) {
  const live = (k) => {
    const entry = memory.get(k);
    if (entry && entry.expires <= Date.now()) memory.delete(k);
    return memory.get(k);
  };
  switch (name) {
    case 'GET': return live(key)?.value ?? null;
    case 'MGET': return [key, ...args].map((k) => live(k)?.value ?? null);
    case 'SET': {
      if (args.includes('NX') && live(key)) return null;
      const ex = args.indexOf('EX');
      const expires = ex > 0 ? Date.now() + args[ex + 1] * 1000 : Infinity;
      memory.set(key, { value: String(args[0]), expires });
      return 'OK';
    }
    case 'INCR': {
      const entry = live(key) || { value: '0', expires: Infinity };
      entry.value = String(Number(entry.value) + 1);
      memory.set(key, entry);
      return Number(entry.value);
    }
    case 'EXPIRE': {
      const entry = live(key);
      if (entry) entry.expires = Date.now() + args[0] * 1000;
      return entry ? 1 : 0;
    }
    default: throw new Error(`Unsupported command ${name}`);
  }
}

async function run(...commands) {
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;

  if (!url || !token) {
    if (process.env.VERCEL) {
      throw new HttpError(503, 'Storage is not connected. Add Upstash Redis to this project in Vercel, then redeploy.');
    }
    return commands.map(memoryRun);
  }

  const response = await fetch(`${url.replace(/\/$/, '')}/pipeline`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(commands),
  });
  const replies = await response.json();
  if (!response.ok) throw new Error(`Redis replied ${response.status}: ${replies.error}`);
  return replies.map((reply) => {
    if (reply.error) throw new Error(`Redis: ${reply.error}`);
    return reply.result;
  });
}

const parse = (text) => (text ? JSON.parse(text) : EMPTY);

/* One Redis command, because every screen calls this all day long. */
async function read() {
  const [[state, adminSince]] = await run(['MGET', STATE_KEY, ADMIN_KEY]);
  return { state: parse(state), adminPresent: adminSince !== null };
}

async function save(state) {
  await run(['SET', STATE_KEY, JSON.stringify(state)]);
}

/* Marks the admin page as open. Returns the state and when the admin arrived. */
async function touchAdmin(now) {
  const [, , since, state] = await run(
    ['SET', ADMIN_KEY, now, 'EX', ADMIN_TTL_SECONDS, 'NX'],
    ['EXPIRE', ADMIN_KEY, ADMIN_TTL_SECONDS],
    ['GET', ADMIN_KEY],
    ['GET', STATE_KEY]
  );
  return { adminSince: Number(since), state: parse(state) };
}

async function countAttempt(id, windowSeconds) {
  const key = `videoduper:login:${id}`;
  const [count] = await run(['INCR', key], ['EXPIRE', key, windowSeconds]);
  return count;
}

module.exports = { read, save, touchAdmin, countAttempt };
