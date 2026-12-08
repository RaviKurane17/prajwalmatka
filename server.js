'use strict';

const http = require('node:http');
const { createRequestHandler } = require('./lib/router');

let defaultHandler = null;

function createAppServer(options = {}) {
  const handler = createRequestHandler(options);
  const server = http.createServer(handler);
  return { server };
}

async function serverEntry(req, res) {
  try {
    if (!defaultHandler) {
      defaultHandler = createRequestHandler({ serveStaticFiles: true });
    }
    return await defaultHandler(req, res);
  } catch (err) {
    res.statusCode = 500;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ ok: false, error: err && err.message ? err.message : 'Server error.' }));
  }
}

serverEntry.createAppServer = createAppServer;
module.exports = serverEntry;

if (require.main === module) {
  const PORT = Number(process.env.PORT || 3456);
  const HOST = process.env.HOST || '127.0.0.1';
  const { server } = createAppServer();
  server.listen(PORT, HOST, () => {
    console.log(`Matka Live Server running at http://${HOST}:${PORT}`);
    console.log(`  CRM Workspace: http://${HOST}:${PORT}/`);
    console.log(`  Player Portal: http://${HOST}:${PORT}/player`);
  });
}
