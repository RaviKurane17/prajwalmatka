'use strict';

let cachedHandler = null;

module.exports = async function vercelHandler(req, res) {
  try {
    if (!cachedHandler) {
      const { createRequestHandler } = require('../lib/router');
      cachedHandler = createRequestHandler({ serveStaticFiles: true });
    }
    return await cachedHandler(req, res);
  } catch (err) {
    const body = JSON.stringify({
      ok: false,
      error: err && err.message ? err.message : 'Server initialization failed.',
    });
    res.statusCode = 500;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(body);
  }
};
