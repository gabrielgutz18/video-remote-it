const { positionAt } = window.ScreenSync;
const $ = (id) => document.getElementById(id);

const HEARTBEAT_MS = 10_000;
// Screens check in every 15 s until they notice this page is open.
const SCREENS_READY_MS = 16_000;
// A forgotten tab must not keep every screen checking in once a second.
const IDLE_MS = 5 * 60_000;

const ICONS = {
  play: 'M7 4v16l13-8z',
  pause: 'M6 4h4v16H6zM14 4h4v16h-4z',
  soundOn: 'M3 9v6h4l5 5V4L7 9zM15 8.5v7a4 4 0 0 0 0-7zM15 4v2.2a6.3 6.3 0 0 1 0 11.6V20a8.4 8.4 0 0 0 0-16z',
  soundOff: 'M3 9v6h4l5 5V4L7 9zM21.5 9.9 20.1 8.5 18 10.6l-2.1-2.1-1.4 1.4 2.1 2.1-2.1 2.1 1.4 1.4 2.1-2.1 2.1 2.1 1.4-1.4-2.1-2.1z',
};

let state = null;
let offset = 0;
let adminSince = 0;
let uploads = null;
let busy = false;
let lastActivity = Date.now();
let lastHeartbeat = 0;
let upload = null; // AbortController while a video is being sent

const serverNow = () => Date.now() + offset;

/* ---------- Server ---------- */

async function post(path, body) {
  let response;
  try {
    response = await fetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch {
    throw new Error('No connection to the server. Check your internet and try again.');
  }
  const reply = await response.json().catch(() => ({}));
  if (!response.ok) {
    // Live Server and similar tools only show files, and answer 404 or 405 here.
    const fallback = [404, 405].includes(response.status)
      ? 'This page needs its server. Run "npm run dev" in the project folder and open the address it prints.'
      : 'The server did not answer properly. Try again.';
    throw Object.assign(new Error(reply.error || fallback), { status: response.status });
  }
  return reply;
}

async function control(action, extra) {
  const sent = Date.now();
  const reply = await post('/api/control', { action, ...extra });
  const received = Date.now();
  offset = reply.now + (received - sent) / 2 - received;
  lastHeartbeat = received;
  ({ adminSince, uploads } = reply);
  // A slow heartbeat may answer after a newer button press; keep the newer one.
  if (action !== 'heartbeat' || !state || reply.state.version >= state.version) state = reply.state;
  $('login').hidden = true;
  $('remote').hidden = false;
  render();
}

/* Runs something the admin asked for and shows what went wrong, if anything. */
async function attempt(task) {
  $('problem').textContent = '';
  try {
    await task();
    return true;
  } catch (error) {
    if (error.status === 401) showLogin();
    $('problem').textContent = error.message;
    return false;
  }
}

/* ---------- Page ---------- */

function showLogin() {
  $('remote').hidden = true;
  $('login').hidden = false;
  $('password').focus();
}

function setKey(id, { icon, text, colour, disabled }) {
  const key = $(id);
  key.querySelector('path').setAttribute('d', ICONS[icon]);
  key.querySelector('span').textContent = text;
  key.className = `key ${colour}`;
  key.disabled = disabled;
}

function clock(seconds) {
  const whole = Math.floor(seconds);
  const pad = (n) => String(n).padStart(2, '0');
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor(whole / 60) % 60;
  return hours ? `${hours}:${pad(minutes)}:${pad(whole % 60)}` : `${minutes}:${pad(whole % 60)}`;
}

function render() {
  const { video, paused, muted } = state;
  $('name').textContent = video ? video.name : 'No video yet';
  $('status').textContent = video
    ? `${paused ? 'Paused' : 'Playing on a loop'}, sound ${muted ? 'off' : 'on'}`
    : 'Upload one to start the screens.';
  $('timeline').hidden = !video;

  setKey('playback', paused
    ? { icon: 'play', text: 'Play', colour: 'green', disabled: busy || !video }
    : { icon: 'pause', text: 'Pause', colour: 'yellow', disabled: busy || !video });
  setKey('sound', muted
    ? { icon: 'soundOn', text: 'Unmute', colour: 'green', disabled: busy }
    : { icon: 'soundOff', text: 'Mute', colour: 'red', disabled: busy });

  $('choose-text').textContent = video ? 'Replace the video' : 'Upload a video';
  $('choose').hidden = Boolean(upload);
  $('sending').hidden = !upload;
  renderTime();
}

function renderTime() {
  if (!state) return;
  const ready = serverNow() - adminSince > SCREENS_READY_MS;
  $('reach').textContent = ready
    ? 'Screens respond within about 2 seconds.'
    : 'Reaching the screens. The first change can take up to 15 seconds.';
  if (!state.video) return;
  const { duration } = state.video;
  const position = positionAt(state, serverNow());
  $('played').style.transform = `scaleX(${position / duration})`;
  $('time').textContent = `${clock(position)} of ${clock(duration)}`;
}

/* ---------- Upload ---------- */

/* Every screen must agree on the exact length, so it is measured once, here. */
function measure(file) {
  return new Promise((resolve, reject) => {
    const probe = document.createElement('video');
    const url = URL.createObjectURL(file);
    const finish = (settle, value) => {
      URL.revokeObjectURL(url);
      settle(value);
    };
    probe.preload = 'metadata';
    probe.onloadedmetadata = () => {
      if (!probe.videoWidth) finish(reject, new Error('That file has no picture this browser can show. Use an MP4 (H.264) video.'));
      else if (!Number.isFinite(probe.duration)) finish(reject, new Error('That recording does not say how long it is. Convert it to MP4 and upload that.'));
      else finish(resolve, probe.duration);
    };
    probe.onerror = () => finish(reject, new Error('This browser cannot read that file. Use an MP4 (H.264) video.'));
    probe.src = url;
  });
}

function sendLocal(file, signal, onProgress) {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open('PUT', '/dev/upload');
    request.setRequestHeader('Content-Type', file.type);
    request.upload.onprogress = (event) => onProgress((event.loaded / event.total) * 100);
    request.onload = () => (request.status === 200
      ? resolve(JSON.parse(request.responseText).url)
      : reject(new Error('The upload failed. Try again.')));
    request.onerror = () => reject(new Error('The upload was interrupted. Try again.'));
    signal.addEventListener('abort', () => request.abort());
    request.send(file);
  });
}

async function sendToBlob(file, signal, onProgress) {
  const { upload: send } = await import('/admin/blob-client.js');
  const safeName = file.name.replace(/[^\w.-]+/g, '-');
  const blob = await send(`videos/${safeName}`, file, {
    access: 'public',
    handleUploadUrl: '/api/upload',
    contentType: file.type,
    multipart: file.size > 20 * 1024 * 1024,
    abortSignal: signal,
    onUploadProgress: ({ percentage }) => onProgress(percentage),
  });
  return blob.url;
}

async function sendVideo(file) {
  if (upload || !file) return;
  const controller = new AbortController();

  await attempt(async () => {
    if (!uploads) throw new Error('Video storage is not connected. Add a public Blob store to this project in Vercel, then redeploy.');
    if (!['video/mp4', 'video/webm'].includes(file.type)) throw new Error('Use an MP4 or WebM video.');
    if (file.size > 500 * 1024 * 1024) throw new Error('That video is over 500 MB. Compress it and try again.');
    const duration = await measure(file);
    if (duration < 1) throw new Error('The video must be at least one second long.');

    upload = controller;
    const onProgress = (percent) => {
      $('progress').value = percent;
      $('sending-text').textContent = percent < 100
        ? `Uploading ${file.name}, ${Math.floor(percent)}%`
        : 'Starting it on the screens';
    };
    onProgress(0);
    render();
    try {
      const url = await (uploads === 'blob' ? sendToBlob : sendLocal)(file, controller.signal, onProgress);
      await control('video', { video: { url, duration, name: file.name } });
    } catch (error) {
      if (!controller.signal.aborted) throw error;
    } finally {
      upload = null;
      render();
    }
  });
  $('file').value = '';
}

/* ---------- Events ---------- */

async function press(action) {
  if (busy) return;
  busy = true;
  render();
  await attempt(() => control(action));
  busy = false;
  render();
}

$('playback').addEventListener('click', () => press(state.paused ? 'play' : 'pause'));
$('sound').addEventListener('click', () => press(state.muted ? 'unmute' : 'mute'));
$('file').addEventListener('change', (event) => sendVideo(event.target.files[0]));
$('cancel').addEventListener('click', () => upload?.abort());

$('login').addEventListener('submit', async (event) => {
  event.preventDefault();
  const signedIn = await attempt(async () => {
    await post('/api/login', { password: $('password').value });
    await control('heartbeat');
  });
  if (signedIn) $('password').value = '';
});

document.addEventListener('dragover', (event) => {
  event.preventDefault();
  $('upload').classList.add('dropping');
});
for (const name of ['dragleave', 'drop']) {
  document.addEventListener(name, () => $('upload').classList.remove('dropping'));
}
document.addEventListener('drop', (event) => {
  event.preventDefault();
  if (state) sendVideo(event.dataTransfer.files[0]);
});

window.addEventListener('beforeunload', (event) => {
  if (upload) event.preventDefault();
});

function beat() {
  const here = !document.hidden && (upload || Date.now() - lastActivity < IDLE_MS);
  if (!state || busy || !here || Date.now() - lastHeartbeat < HEARTBEAT_MS) return;
  lastHeartbeat = Date.now();
  // A missed one is not worth a message: the next is 10 seconds away.
  control('heartbeat').catch((error) => { if (error.status === 401) showLogin(); });
}

for (const name of ['pointermove', 'pointerdown', 'keydown']) {
  document.addEventListener(name, () => { lastActivity = Date.now(); beat(); }, { passive: true });
}
document.addEventListener('visibilitychange', () => { lastActivity = Date.now(); beat(); });
setInterval(() => { beat(); renderTime(); }, 500);

$('viewer').textContent = location.origin.replace(/^https:\/\//, '');

control('heartbeat').catch((error) => {
  showLogin();
  if (error.status !== 401) $('problem').textContent = error.message;
});
