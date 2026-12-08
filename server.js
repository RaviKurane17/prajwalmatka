'use strict';

const http = require('node:http');
const { createRequestHandler } = require('./lib/router');

function createAppServer(options = {}) {
  const handler = createRequestHandler(options);
  const server = http.createServer(handler);
  return { server };
}

if (require.main === module) {
  const PORT = Number(process.env.PORT || 3456);
  const HOST = process.env.HOST || '127.0.0.1';
  const { server } = createAppServer();
  server.listen(PORT, HOST, () => {
    console.log(`Matka Live Server running at http://${HOST}:${PORT}`);
    console.log(`  Player Portal: http://${HOST}:${PORT}/`);
    console.log(`  Admin Panel:   http://${HOST}:${PORT}/admin`);
  });
}

module.exports = { createAppServer };
