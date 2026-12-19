/*
 * Timing rules shared by the viewer, the admin page and the server.
 * Written in ES5 on purpose: smart TV browsers can be many years old.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ScreenSync = factory();
})(this, function () {
  'use strict';

  function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
  }

  function wrap(seconds, duration) {
    return ((seconds % duration) + duration) % duration;
  }

  /* Where in the loop every screen should be at a given server time. */
  function positionAt(state, serverMs) {
    if (!state.video) return 0;
    if (state.paused) return state.pausedAt;
    return wrap((serverMs - state.epoch) / 1000, state.video.duration);
  }

  /* Seconds the screen is behind (+) or ahead (-), the short way round the loop. */
  function circularError(target, actual, duration) {
    return wrap(target - actual + duration / 2, duration) - duration / 2;
  }

  /* The sample with the shortest round trip is the most trustworthy one. */
  function bestOffset(samples) {
    var best = samples[0];
    for (var i = 1; i < samples.length; i++) {
      if (samples[i].rtt < best.rtt) best = samples[i];
    }
    return best.offset;
  }

  function median(values) {
    var sorted = values.slice().sort(function (a, b) { return a - b; });
    return sorted[Math.floor(sorted.length / 2)];
  }

  /*
   * How to fix an error: jump if it is large, otherwise play slightly faster or
   * slower, which nobody notices. Some TVs ignore speed changes (rateWorks false),
   * so they jump sooner instead.
   */
  function correction(error, currentRate, rateWorks) {
    var size = Math.abs(error);
    if (size > (rateWorks ? 0.4 : 0.15)) return { seek: true, rate: 1 };
    if (!rateWorks) return { seek: false, rate: 1 };
    if (size < (currentRate === 1 ? 0.03 : 0.01)) return { seek: false, rate: 1 };
    return { seek: false, rate: 1 + clamp(error * 0.5, -0.06, 0.06) };
  }

  return {
    clamp: clamp,
    wrap: wrap,
    positionAt: positionAt,
    circularError: circularError,
    bestOffset: bestOffset,
    median: median,
    correction: correction
  };
});
