'use strict';
const { endpoint } = require('./_lib/http');
const store = require('./_lib/store');

/*
 * Screens check in often only while someone has the admin page open. The slow
 * pace keeps two screens running day and night inside the free plans.
 */
const FAST_MS = 1000;
const SLOW_MS = 15000;

module.exports = endpoint('GET', async () => {
  const { state, adminPresent } = await store.read();
  return { state, poll: adminPresent ? FAST_MS : SLOW_MS };
});
