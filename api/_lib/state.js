'use strict';
const { positionAt } = require('../../sync.js');

/*
 * Changes take effect slightly in the future, so every screen has heard about
 * a pause before it happens and they all stop on the same frame.
 */
const LEAD_MS = 1500;

const EMPTY = Object.freeze({
  version: 0,
  video: null, // { url, name, duration, size }
  paused: false,
  pausedAt: 0, // seconds into the video, used while paused
  epoch: 0, // server time (ms) at which the loop was at 0:00, used while playing
  effectiveAt: 0, // server time (ms) from which screens should follow this state
  muted: false,
});

function change(state, changes) {
  return { ...state, ...changes, version: state.version + 1 };
}

const actions = {
  pause(state, now) {
    if (state.paused || !state.video) return state;
    const at = now + LEAD_MS;
    return change(state, { paused: true, pausedAt: positionAt(state, at), effectiveAt: at });
  },
  play(state, now) {
    if (!state.paused || !state.video) return state;
    const at = now + LEAD_MS;
    return change(state, { paused: false, epoch: at - state.pausedAt * 1000, effectiveAt: at });
  },
  mute: (state) => (state.muted ? state : change(state, { muted: true })),
  unmute: (state) => (state.muted ? change(state, { muted: false }) : state),
  video(state, now, video) {
    const at = now + LEAD_MS;
    return change(state, { video, paused: false, pausedAt: 0, epoch: at, effectiveAt: at });
  },
};

module.exports = { EMPTY, LEAD_MS, actions };
