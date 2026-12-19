'use strict';
const { HttpError, endpoint } = require('./_lib/http');
const { requireAdmin } = require('./_lib/auth');
const { actions } = require('./_lib/state');
const media = require('./_lib/media');
const store = require('./_lib/store');

/* Everything the admin page does. 'heartbeat' only says the page is open. */
module.exports = endpoint('POST', async (req) => {
  requireAdmin(req);
  const { action, video } = req.body || {};
  if (action !== 'heartbeat' && !Object.hasOwn(actions, action)) {
    throw new HttpError(400, 'Unknown action.');
  }

  const record = action === 'video' ? await media.describe(video) : undefined;
  const { state, adminSince } = await store.touchAdmin(Date.now());
  let next = state;

  if (action !== 'heartbeat') {
    next = actions[action](state, Date.now(), record);
    if (next !== state) await store.save(next);
    if (record && state.video && state.video.url !== record.url) await media.remove(state.video);
  }
  return { state: next, adminSince, uploads: media.uploadMode(), now: Date.now() };
});
