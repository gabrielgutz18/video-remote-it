'use strict';
/*
 * Runs the whole app on this computer, without Vercel: `npm run dev`.
 * State is kept in memory and uploads go to the .data folder.
 */
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { pipeline } = require('node:stream/promises');

const ROOT = path.join(__dirname, '..');
const MEDIA = path.join(ROOT, '.data');
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';

process.env.ADMIN_PASSWORD ||= crypto.randomBytes(4).toString('hex');
fs.mkdirSync(MEDIA, { recursive: true });

const { requireAdmin } = require('../api/_lib/auth');
const { MAX_BYTES } = require('../api/_lib/media');

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
};

// Only these are served, matching what a browser needs on Vercel.
const PAGES = {
  '/': 'index.html',
  '/script.js': 'script.js',
  '/style.css': 'style.css',
  '/sync.js': 'sync.js',
  '/admin': 'admin/index.html',
  '/admin/admin.js': 'admin/admin.js',
  '/admin/admin.css': 'admin/admin.css',
  '/admin/blob-client.js': 'admin/blob-client.js',
};

async function readJson(req) {
  let text = '';
  for await (const chunk of req) text += chunk;
  return text ? JSON.parse(text) : undefined;
}

async function sendFile(req, res, file, cache) {
  const { size } = await fs.promises.stat(file);
  const headers = {
    'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream',
    'Cache-Control': cache,
    'Accept-Ranges': 'bytes',
  };
  const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || '');
  const start = range ? Number(range[1]) : 0;
  const end = range && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
  if (range) headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
  headers['Content-Length'] = end - start + 1;
  res.writeHead(range ? 206 : 200, headers);
  await pipeline(fs.createReadStream(file, { start, end }), res);
}

async function saveUpload(req, res) {
  requireAdmin(req);
  if (Number(req.headers['content-length']) > MAX_BYTES) throw Object.assign(new Error('Too large.'), { status: 413 });
  const extension = req.headers['content-type'] === 'video/webm' ? '.webm' : '.mp4';
  const name = crypto.randomUUID() + extension;
  await pipeline(req, fs.createWriteStream(path.join(MEDIA, name)));
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify({ url: `/media/${name}` }));
}

const server = http.createServer(async (req, res) => {
  try {
    const { pathname } = new URL(req.url, 'http://localhost');
    const api = /^\/api\/([a-z]+)$/.exec(pathname);
    const mediaFile = /^\/media\/([\w-]+\.(?:mp4|webm))$/.exec(pathname);

    if (api && fs.existsSync(path.join(ROOT, 'api', `${api[1]}.js`))) {
      if (req.method === 'POST') req.body = await readJson(req);
      await require(`../api/${api[1]}.js`)(req, res);
    } else if (pathname === '/dev/upload' && req.method === 'PUT') {
      await saveUpload(req, res);
    } else if (mediaFile) {
      await sendFile(req, res, path.join(MEDIA, mediaFile[1]), 'public, max-age=31536000');
    } else if (PAGES[pathname]) {
      await sendFile(req, res, path.join(ROOT, PAGES[pathname]), 'no-cache');
    } else {
      res.writeHead(404).end('Not found');
    }
  } catch (error) {
    if (error.code === 'ERR_STREAM_PREMATURE_CLOSE') return;
    if (!res.headersSent) res.writeHead(error.status || (error.code === 'ENOENT' ? 404 : 500));
    res.end(JSON.stringify({ error: error.message }));
  }
});

server.listen(PORT, HOST, () => {
  const addresses = Object.values(os.networkInterfaces()).flat()
    .filter((entry) => entry.family === 'IPv4' && !entry.internal)
    .map((entry) => entry.address);
  console.log(`Viewer:   http://localhost:${PORT}`);
  if (HOST === '0.0.0.0') addresses.forEach((address) => console.log(`          http://${address}:${PORT}`));
  console.log(`Admin:    http://localhost:${PORT}/admin`);
  console.log(`Password: ${process.env.ADMIN_PASSWORD}`);
});
