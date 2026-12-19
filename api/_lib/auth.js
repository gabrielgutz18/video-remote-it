'use strict';
const crypto = require('node:crypto');
const { HttpError } = require('./http');

const COOKIE = 'videoduper_admin';
const SESSION_SECONDS = 30 * 24 * 60 * 60;

let cached = {};
function signingKey() {
  const password = process.env.ADMIN_PASSWORD;
  if (!password) {
    throw new HttpError(503, 'No admin password is set. Add ADMIN_PASSWORD to this project in Vercel, then redeploy.');
  }
  // Derived from the password, so changing the password signs everyone out.
  if (cached.password !== password) {
    cached = { password, key: crypto.scryptSync(password, 'videoduper-session', 32) };
  }
  return cached.key;
}

const sign = (text) => crypto.createHmac('sha256', signingKey()).update(text).digest();

function same(a, b) {
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function passwordMatches(attempt) {
  return same(sign(`password:${attempt}`), sign(`password:${process.env.ADMIN_PASSWORD}`));
}

function sessionCookie(req) {
  const expires = String(Date.now() + SESSION_SECONDS * 1000);
  const value = `${expires}.${sign(`session:${expires}`).toString('base64url')}`;
  const secure = process.env.VERCEL || req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
  return `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${SESSION_SECONDS}${secure}`;
}

function requireAdmin(req) {
  const match = new RegExp(`(?:^|;\\s*)${COOKIE}=(\\d+)\\.([\\w-]+)`).exec(req.headers.cookie || '');
  const valid = match
    && Number(match[1]) > Date.now()
    && same(sign(`session:${match[1]}`), Buffer.from(match[2], 'base64url'));
  if (!valid) throw new HttpError(401, 'Please sign in.');
}

module.exports = { passwordMatches, sessionCookie, requireAdmin };
