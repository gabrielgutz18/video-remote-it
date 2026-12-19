/*
 * Viewer: plays the admin's video in step with every other screen.
 * Written in ES5 on purpose: smart TV browsers can be many years old.
 * Add ?debug=1 to the address to see how closely this screen is keeping up.
 */
(function () {
  'use strict';

  var Sync = window.ScreenSync;

  var TICK_MS = 250;
  var CLOCK_REFRESH_MS = 10 * 60 * 1000;
  var RETRY_MS = 5000;
  var SEEK_COOLDOWN_MS = 4000;
  var PROMPT_MS = 8000;
  // Larger videos are streamed instead, since a TV may not have room for them.
  var KEEP_COPY_BELOW_BYTES = 200 * 1024 * 1024;
  var CACHE_NAME = 'videoduper';

  var video = document.getElementById('video');
  var message = document.getElementById('message');
  var prompt = document.getElementById('prompt');
  var debug = document.getElementById('debug');

  var offset = null; // server time minus this device's timer
  var current = null; // the state this screen is following
  var newest = null; // the latest state heard of, which may start in a moment
  var applyTimer = null;
  var pollTimer = null;

  var loadedUrl = null; // the video that is in the player now
  var loadingUrl = null;
  var objectUrl = null;

  var soundBlocked = false; // the browser wants a button press before sound
  var startedAt = -Infinity; // when play() was last requested
  var promptTimer = null;

  var samples = []; // recent timing errors
  var seekedAt = -Infinity;
  var seekLead = 0; // how long this device takes to jump, learned as it goes
  var checkSeek = false;
  var rateWorks = true;
  var nudge = null; // { at, error } when a speed change began
  var pausedVersion = null;

  function timer() {
    return window.performance.now();
  }

  function serverNow() {
    return timer() + offset;
  }

  function getJson(url, done) {
    var request = new XMLHttpRequest();
    request.open('GET', url);
    request.timeout = 10000;
    request.onload = function () {
      var body = null;
      try { body = JSON.parse(request.responseText); } catch (ignore) { /* handled below */ }
      if (request.status === 200 && body) done(null, body);
      else if (body && body.error) done(new Error(body.error));
      else if (request.status === 404) done(new Error('This page needs its server. Run "npm run dev" in the project folder and open the address it prints.'));
      else done(new Error('The server did not answer properly. Trying again.'));
    };
    request.onerror = request.ontimeout = function () {
      done(new Error('No connection. Trying again.'));
    };
    request.send();
  }

  function say(text) {
    message.textContent = text;
    message.hidden = !text;
  }

  /* ---------- Clock ---------- */

  function syncClock(count, done) {
    var results = [];
    var left = count;

    function next() {
      var sent = timer();
      getJson('/api/time', function (error, body) {
        var received = timer();
        if (!error) {
          results.push({
            rtt: received - sent,
            offset: body.now + (received - sent) / 2 - received
          });
        }
        left -= 1;
        if (left > 0) return next();
        if (results.length) offset = Sync.bestOffset(results);
        done(results.length ? null : error);
      });
    }
    next();
  }

  /* ---------- Following the admin ---------- */

  function poll() {
    clearTimeout(pollTimer);
    getJson('/api/state', function (error, body) {
      clearTimeout(pollTimer);
      pollTimer = setTimeout(poll, error ? RETRY_MS : body.poll);
      if (!error) hear(body.state);
      else if (!loadedUrl) say(error.message);
    });
  }

  function hear(state) {
    if (newest && newest.version === state.version) return;
    newest = state;
    clearTimeout(applyTimer);
    var wait = state.effectiveAt - serverNow();
    if (current && wait > 0) applyTimer = setTimeout(function () { follow(state); }, wait);
    else follow(state);
  }

  function follow(state) {
    current = state;
    resetTiming();
    if (!state.video) return say('Waiting for a video');
    if (state.video.url !== loadedUrl) return load(state.video);
    applySound();
    tick();
  }

  /* ---------- Loading: download once, then loop the local copy ---------- */

  function load(item) {
    if (loadingUrl === item.url) return;
    loadingUrl = item.url;
    if (!loadedUrl) say('Loading video');

    function stillWanted() {
      return loadingUrl === item.url;
    }
    function stream() {
      if (stillWanted()) show(item.url, item.url);
    }
    function useCopy(blob) {
      if (stillWanted()) show(item.url, URL.createObjectURL(blob));
    }

    if (item.size > KEEP_COPY_BELOW_BYTES) return stream();

    findSaved(item.url, function (saved) {
      if (saved) return useCopy(saved);
      if (!stillWanted()) return;

      var request = new XMLHttpRequest();
      request.open('GET', item.url);
      request.responseType = 'blob';
      request.onprogress = function (event) {
        if (!loadedUrl && stillWanted() && event.lengthComputable) {
          say('Loading video ' + Math.floor(event.loaded / event.total * 100) + '%');
        }
      };
      request.onload = function () {
        if (request.status !== 200 || !request.response) return stream();
        keepSaved(item.url, request.response);
        useCopy(request.response);
      };
      request.onerror = stream;
      request.send();
    });
  }

  /* Saved copies survive a restart of the TV, so it is not downloaded again. */
  function findSaved(url, done) {
    if (!window.caches) return done(null);
    window.caches.open(CACHE_NAME)
      .then(function (cache) { return cache.match(url); })
      .then(function (response) { return response ? response.blob() : null; })
      .then(done, function () { done(null); });
  }

  function keepSaved(url, blob) {
    if (!window.caches) return;
    window.caches['delete'](CACHE_NAME)
      .then(function () { return window.caches.open(CACHE_NAME); })
      .then(function (cache) {
        return cache.put(url, new Response(blob, { headers: { 'Content-Type': blob.type } }));
      })
      .then(null, function () { /* no room: it still plays from memory */ });
  }

  function show(url, source) {
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    objectUrl = source === url ? null : source;
    loadedUrl = url;
    loadingUrl = null;
    rateWorks = true;
    resetTiming();
    video.src = source;
    video.load();
  }

  video.addEventListener('loadedmetadata', function () {
    say('');
    startedAt = -Infinity;
    tick();
    showPrompt();
  });

  video.addEventListener('error', function () {
    if (!video.getAttribute('src')) return;
    say('This screen could not play the video. An MP4 (H.264) file works on most TVs.');
    loadedUrl = null;
    setTimeout(function () {
      if (current && current.video && !loadedUrl) load(current.video);
    }, RETRY_MS * 3);
  });

  /* ---------- Playing and sound ---------- */

  function applySound() {
    if (!current.muted && video.muted && !soundBlocked) {
      video.muted = false;
      // Browsers that refuse will have paused the video, which start() handles.
      if (video.paused && !current.paused) start();
    } else {
      video.muted = current.muted || soundBlocked;
    }
    showPrompt();
  }

  function start() {
    startedAt = timer();
    video.muted = current.muted || soundBlocked;

    var attempt = video.play();
    if (attempt && attempt.then) {
      attempt.then(null, function (error) {
        if (error && error.name === 'NotAllowedError') refused();
      });
    } else {
      setTimeout(function () {
        if (video.paused && current && !current.paused) refused();
      }, 1000);
    }
  }

  function refused() {
    var hadSound = !video.muted;
    soundBlocked = true;
    video.muted = true;
    if (hadSound) start();
    showPrompt();
  }

  function fullscreenElement() {
    return document.fullscreenElement || document.webkitFullscreenElement ||
      document.webkitCurrentFullScreenElement || document.mozFullScreenElement || null;
  }

  function enterFullscreen() {
    var page = document.documentElement;
    var request = page.requestFullscreen || page.webkitRequestFullscreen ||
      page.webkitRequestFullScreen || page.mozRequestFullScreen;
    try {
      if (request) {
        var result = request.call(page);
        if (result && result.then) result.then(null, function () { /* the page is still filled */ });
      } else if (video.webkitEnterFullscreen) {
        video.webkitEnterFullscreen(); // iPhone
      }
    } catch (ignore) { /* the page is still filled */ }
  }

  /* One press of OK, a tap or a click unlocks both sound and fullscreen. */
  function press() {
    soundBlocked = false;
    if (current && loadedUrl && !current.paused) start();
    else if (current) video.muted = current.muted;
    if (!fullscreenElement()) enterFullscreen();
    showPrompt();
  }

  function showPrompt() {
    clearTimeout(promptTimer);
    var needsSound = soundBlocked && current && !current.muted;
    var wanted = loadedUrl && (needsSound || !fullscreenElement());
    prompt.hidden = !wanted;
    document.body.className = wanted ? 'awake' : '';
    if (!wanted) return;

    prompt.textContent = needsSound
      ? 'Press OK or tap for sound and fullscreen'
      : 'Press OK or tap for fullscreen';
    prompt.focus();
    if (!needsSound) {
      promptTimer = setTimeout(function () {
        prompt.hidden = true;
        document.body.className = '';
      }, PROMPT_MS);
    }
  }

  /* ---------- Staying in step ---------- */

  function resetTiming() {
    samples = [];
    nudge = null;
    checkSeek = false;
    setRate(1);
  }

  function setRate(rate) {
    if (video.playbackRate !== rate) video.playbackRate = rate;
  }

  function jumpTo(seconds) {
    var length = current.video.duration;
    var last = Math.min(length, isFinite(video.duration) ? video.duration : length) - 0.05;
    video.currentTime = Sync.clamp(Sync.wrap(seconds, length), 0, last);
  }

  function tick() {
    if (!current || !current.video || loadedUrl !== current.video.url || video.readyState < 1) return;

    if (current.paused) {
      if (!video.paused) video.pause();
      if (pausedVersion !== current.version) {
        pausedVersion = current.version;
        jumpTo(current.pausedAt);
      }
      return;
    }
    pausedVersion = null;

    var now = timer();
    var target = Sync.positionAt(current, serverNow());

    if (video.paused || video.ended) {
      if (now - startedAt < 3000) return;
      jumpTo(target + seekLead);
      seekedAt = now;
      checkSeek = true;
      samples = [];
      start();
      return;
    }
    if (video.seeking || video.readyState < 3) {
      samples = [];
      return;
    }

    samples.push(Sync.circularError(target, video.currentTime, current.video.duration));
    if (samples.length > 3) samples.shift();
    if (samples.length < 3) return;
    var error = Sync.median(samples);
    report(error);

    if (checkSeek) {
      checkSeek = false;
      seekLead = Sync.clamp(seekLead + error, 0, 1.5);
    }

    var fix = Sync.correction(error, video.playbackRate, rateWorks);
    if (fix.seek) {
      if (now - seekedAt < SEEK_COOLDOWN_MS) return;
      resetTiming();
      jumpTo(target + seekLead);
      seekedAt = now;
      checkSeek = true;
      return;
    }

    // A TV that ignores speed changes shows no progress after a few seconds.
    if (fix.rate === 1) {
      nudge = null;
    } else if (!nudge) {
      nudge = { at: now, error: Math.abs(error) };
    } else if (now - nudge.at > 6000) {
      if (Math.abs(error) > nudge.error * 0.75) rateWorks = false;
      nudge = null;
    }
    setRate(rateWorks ? fix.rate : 1);
  }

  function report(error) {
    if (debug.hidden) return;
    debug.textContent = [
      'behind by   ' + Math.round(error * 1000) + ' ms',
      'speed       ' + video.playbackRate.toFixed(3) + (rateWorks ? '' : ' (not supported)'),
      'jump delay  ' + Math.round(seekLead * 1000) + ' ms',
      'sound       ' + (video.muted ? 'off' : 'on') + (soundBlocked ? ' (needs a press)' : '')
    ].join('\n');
  }

  /* ---------- Start ---------- */

  document.addEventListener('click', press);
  document.addEventListener('keydown', function (event) {
    if (event.keyCode === 13 || event.keyCode === 32) {
      event.preventDefault();
      press();
    } else {
      showPrompt();
    }
  });
  document.addEventListener('mousemove', function () {
    if (prompt.hidden) showPrompt();
  });
  ['fullscreenchange', 'webkitfullscreenchange', 'mozfullscreenchange'].forEach(function (name) {
    document.addEventListener(name, showPrompt);
  });
  document.addEventListener('visibilitychange', function () {
    if (document.hidden || offset === null) return;
    syncClock(3, function () { resetTiming(); poll(); });
  });

  debug.hidden = !/[?&]debug=1/.test(location.search);

  (function begin() {
    syncClock(6, function (error) {
      if (error) {
        say(error.message);
        return setTimeout(begin, RETRY_MS);
      }
      poll();
      setInterval(tick, TICK_MS);
      setInterval(function () { syncClock(5, function () {}); }, CLOCK_REFRESH_MS);
    });
  })();
})();
