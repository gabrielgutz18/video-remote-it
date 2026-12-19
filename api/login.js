'use strict';
const { HttpError, endpoint } = require('./_lib/http');
const { passwordMatches, sessionCookie } = require('./_lib/auth');
const store = require('./_lib/store');

const MAX_ATTEMPTS = 10;
const WINDOW_SECONDS = 600;

module.exports = endpoint('POST', async (req, res) => {
  const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress).split(',')[0].trim();
  if ((await store.countAttempt(ip, WINDOW_SECONDS)) > MAX_ATTEMPTS) {
    throw new HttpError(429, 'Too many attempts. Wait 10 minutes and try again.');
  }
  if (!passwordMatches(String(req.body?.password ?? ''))) {
    throw new HttpError(401, 'That password is not right.');
  }
  res.setHeader('Set-Cookie', sessionCookie(req));
  return { ok: true };
});
