'use strict';

const { createRequestHandler } = require('../lib/router');

const handler = createRequestHandler({ serveStaticFiles: false });

module.exports = handler;
