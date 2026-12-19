'use strict';

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function send(res, status, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
}

/* Wraps an endpoint: checks the method, sends JSON, hides unexpected errors. */
function endpoint(method, run) {
  return async (req, res) => {
    if (req.method !== method) {
      res.setHeader('Allow', method);
      return send(res, 405, { error: `Use ${method}.` });
    }
    try {
      send(res, 200, await run(req, res));
    } catch (error) {
      const status = error.status || error.statusCode || 500;
      const known = error instanceof HttpError || status < 500;
      if (!known) console.error(error);
      send(res, status, { error: known ? error.message : 'Something went wrong on the server.' });
    }
  };
}

module.exports = { HttpError, endpoint };
