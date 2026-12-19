'use strict';
const { handleUpload } = require('@vercel/blob/client');
const { HttpError, endpoint } = require('./_lib/http');
const { requireAdmin } = require('./_lib/auth');
const { MAX_BYTES, TYPES } = require('./_lib/media');

/* Gives the admin's browser a short-lived pass to send one video straight to Blob. */
module.exports = endpoint('POST', async (req) => {
  requireAdmin(req);
  if (!process.env.BLOB_READ_WRITE_TOKEN) {
    throw new HttpError(503, 'Video storage is not connected. Add a public Blob store to this project in Vercel, then redeploy.');
  }
  return handleUpload({
    request: req,
    body: req.body,
    onBeforeGenerateToken: async () => ({
      allowedContentTypes: TYPES,
      maximumSizeInBytes: MAX_BYTES,
      addRandomSuffix: true,
      cacheControlMaxAge: 365 * 24 * 60 * 60,
    }),
  });
});
