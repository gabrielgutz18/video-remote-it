'use strict';
const { HttpError } = require('./http');

const TYPES = ['video/mp4', 'video/webm'];
const MAX_BYTES = 500 * 1024 * 1024; // Vercel's CDN does not cache files above 512 MB.

/* 'blob' on Vercel, 'local' under `npm run dev`, or null when nothing is connected. */
function uploadMode() {
  if (process.env.BLOB_READ_WRITE_TOKEN) return 'blob';
  return process.env.VERCEL ? null : 'local';
}

/* Checks what the admin page sent and returns the video record to store. */
async function describe({ url, name, duration } = {}) {
  if (typeof url !== 'string') throw new HttpError(400, 'The video address is missing.');
  if (typeof duration !== 'number' || !(duration >= 1 && duration <= 86400)) {
    throw new HttpError(400, 'The video must be at least one second long.');
  }
  const video = { url, duration, name: String(name || 'Video').slice(0, 200), size: 0 };

  if (uploadMode() === 'blob') {
    const { head } = require('@vercel/blob');
    try {
      // Fails unless the file is in this project's own store.
      const file = await head(url, { token: process.env.BLOB_READ_WRITE_TOKEN });
      return { ...video, url: file.url, size: file.size };
    } catch (error) {
      console.error(error);
      throw new HttpError(400, 'That video was not found in your Blob store.');
    }
  }
  if (!/^\/media\/[\w.-]+$/.test(url)) throw new HttpError(400, 'That is not an uploaded video.');
  return video;
}

/* Blob's free plan has 1 GB, so the replaced video is removed. */
async function remove(video) {
  if (uploadMode() !== 'blob') return;
  const { del } = require('@vercel/blob');
  await del(video.url, { token: process.env.BLOB_READ_WRITE_TOKEN }).catch(console.error);
}

module.exports = { MAX_BYTES, TYPES, describe, remove, uploadMode };
