'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { URL } = require('node:url');

const engine = require('./matka-engine');
const security = require('./security');
const { getDataStore } = require('./db');

const MAX_BODY_BYTES = 128 * 1024;
const ADMIN_COOKIE = 'matka_admin_sid';
const USER_COOKIE = 'matka_user_sid';

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function sendJson(res, statusCode, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    ...security.getSecurityHeaders(),
    'Cache-Control': 'no-store, no-cache, must-revalidate',
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    ...extraHeaders,
  });
  res.end(body);
}

function readJsonBody(req) {
  if (req.body !== undefined && req.body !== null) {
    if (typeof req.body === 'object' && !Buffer.isBuffer(req.body) && !Array.isArray(req.body)) {
      return Promise.resolve(req.body);
    }
    if (typeof req.body === 'string' || Buffer.isBuffer(req.body)) {
      try {
        const str = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : req.body;
        const parsed = str.trim() ? JSON.parse(str) : {};
        if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
          return Promise.reject(Object.assign(new Error('JSON body must be an object.'), { statusCode: 400 }));
        }
        return Promise.resolve(parsed);
      } catch {
        return Promise.reject(Object.assign(new Error('Invalid JSON payload.'), { statusCode: 400 }));
      }
    }
  }
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(Object.assign(new Error('Request payload too large.'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        const parsed = JSON.parse(raw);
        if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
          reject(Object.assign(new Error('JSON body must be an object.'), { statusCode: 400 }));
          return;
        }
        resolve(parsed);
      } catch {
        reject(Object.assign(new Error('Invalid JSON payload.'), { statusCode: 400 }));
      }
    });
    req.on('error', (err) => reject(err));
  });
}

function buildCookieString(name, value, req, maxAgeSeconds = 8 * 3600) {
  const isHttps = req.headers['x-forwarded-proto'] === 'https' || Boolean(process.env.VERCEL);
  const secureFlag = isHttps ? '; Secure' : '';
  return `${name}=${value}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAgeSeconds}${secureFlag}`;
}

function createRequestHandler(options = {}) {
  const store = getDataStore(options);
  const rateLimiter = options.rateLimiter || new security.LoginRateLimiter();
  const publicDir = options.publicDir || path.join(__dirname, '..', 'public');
  const serveStaticFiles = options.serveStaticFiles !== false;

  function getClientIp(req) {
    const fwd = req.headers['x-forwarded-for'];
    if (typeof fwd === 'string' && fwd.trim()) return fwd.split(',')[0].trim();
    return req.socket?.remoteAddress || '127.0.0.1';
  }

  async function authenticateAdmin(req) {
    const cookies = security.parseCookies(req.headers.cookie);
    const tokenPayload = security.verifySessionToken(cookies[ADMIN_COOKIE]);
    if (!tokenPayload || tokenPayload.kind !== 'ADMIN') return null;
    const admin = await store.findAdminById(tokenPayload.sub);
    if (!admin || admin.blocked || Number(admin.tokenVersion || 1) !== Number(tokenPayload.tv || 1)) {
      return null;
    }
    return {
      adminId: admin.id,
      username: admin.username,
      displayName: admin.displayName || admin.username.toUpperCase(),
      role: admin.role,
      canDeclareResult: admin.role === 'ADMIN' || Boolean(admin.canDeclareResult),
      csrfToken: tokenPayload.csrf,
    };
  }

  async function authenticatePlayer(req) {
    const cookies = security.parseCookies(req.headers.cookie);
    const tokenPayload = security.verifySessionToken(cookies[USER_COOKIE]);
    if (!tokenPayload || tokenPayload.kind !== 'USER') return null;
    const user = await store.findUserById(tokenPayload.sub);
    if (!user || user.blocked || Number(user.tokenVersion || 1) !== Number(tokenPayload.tv || 1)) {
      return null;
    }
    return {
      user,
      csrfToken: tokenPayload.csrf,
    };
  }

  function verifyCsrf(req, csrfToken) {
    const headerToken = req.headers['x-csrf-token'];
    return security.safeEqualString(String(headerToken || ''), csrfToken);
  }

  function serveStatic(reqPath, res) {
    let target = reqPath;
    if (target === '/' || target === '' || target === '/home' || target === '/entry-payment' || target === '/daily_result' || target === '/add-result' || target === '/admin' || target === '/admin/') {
      target = '/admin.html';
    } else if (target === '/player' || target === '/player/') {
      target = '/index.html';
    }

    const safePath = path.normalize(target).replace(/^(\.\.[/\\])+/, '');
    const fullPath = path.join(publicDir, safePath);

    if (!fullPath.startsWith(publicDir)) {
      sendJson(res, 403, { error: 'Forbidden path.' });
      return;
    }

    fs.readFile(fullPath, (err, content) => {
      if (err) {
        sendJson(res, err.code === 'ENOENT' ? 404 : 500, {
          error: err.code === 'ENOENT' ? 'Resource not found.' : 'Failed to read asset.',
        });
        return;
      }
      const ext = path.extname(fullPath).toLowerCase();
      res.writeHead(200, {
        ...security.getSecurityHeaders(),
        'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
        'Content-Length': content.length,
      });
      res.end(content);
    });
  }

  return async function handleRequest(req, res) {
    try {
      const parsedUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
      let pathname = parsedUrl.pathname;
      const vercelPath = parsedUrl.searchParams.get('__path');
      if (vercelPath && vercelPath.startsWith('/')) {
        pathname = vercelPath;
        parsedUrl.searchParams.delete('__path');
      } else if ((pathname === '/api/index.js' || pathname === '/api/index') && req.headers['x-vercel-original-uri']) {
        const orig = new URL(String(req.headers['x-vercel-original-uri']), `http://${req.headers.host || 'localhost'}`);
        pathname = orig.pathname;
      }
      const method = (req.method || 'GET').toUpperCase();

      if (!pathname.startsWith('/api/')) {
        if (!serveStaticFiles) {
          sendJson(res, 404, { error: 'Not found.' });
          return;
        }
        if (method !== 'GET' && method !== 'HEAD') {
          sendJson(res, 405, { error: 'Method not allowed.' });
          return;
        }
        serveStatic(pathname, res);
        return;
      }

      // ── Public endpoints ──
      if (pathname === '/api/health' && method === 'GET') {
        const syncVersion = await store.getSyncVersion();
        sendJson(res, 200, { ok: true, dbMode: store.mode, syncVersion, time: new Date().toISOString() });
        return;
      }

      if (pathname === '/api/sync' && method === 'GET') {
        const syncVersion = await store.getSyncVersion();
        sendJson(res, 200, { syncVersion, dbMode: store.mode });
        return;
      }

      if (pathname === '/api/public/bootstrap' && method === 'GET') {
        const data = await store.getPublicBootstrap();
        sendJson(res, 200, data);
        return;
      }

      if (pathname === '/api/pannas' && method === 'GET') {
        const q = (parsedUrl.searchParams.get('q') || '').trim();
        let calculator = null;
        if (/^[0-9]{3}$/.test(q)) {
          const canonical = engine.toCanonicalPanna(q);
          calculator = {
            input: q,
            isCanonicalInput: q === canonical,
            canonical,
            ank: engine.calculateAnk(canonical),
            type: engine.classifyPanna(canonical),
          };
        }
        sendJson(res, 200, { total: engine.ALL_PANNAS.length, pannas: engine.ALL_PANNAS, calculator });
        return;
      }

      // ── Player Auth & Portal Endpoints ──
      if (pathname === '/api/player/me' && method === 'GET') {
        const pSession = await authenticatePlayer(req);
        if (!pSession) {
          sendJson(res, 200, { authenticated: false });
          return;
        }
        sendJson(res, 200, {
          authenticated: true,
          user: {
            id: pSession.user.id,
            name: pSession.user.name,
            phone: pSession.user.phone,
            type: pSession.user.type,
            balance: pSession.user.balance,
            minBet: pSession.user.minBet,
            maxBet: pSession.user.maxBet,
          },
          csrfToken: pSession.csrfToken,
        });
        return;
      }

      if (pathname === '/api/player/register' && method === 'POST') {
        const body = await readJsonBody(req);
        const created = await store.registerPlayer(body);
        const userRecord = await store.findUserById(created.id);
        const { token, payload } = security.signSessionToken({
          kind: 'USER',
          sub: userRecord.id,
          phone: userRecord.phone,
          tv: userRecord.tokenVersion,
        });
        sendJson(
          res,
          201,
          { authenticated: true, user: created, csrfToken: payload.csrf },
          { 'Set-Cookie': buildCookieString(USER_COOKIE, token, req) }
        );
        return;
      }

      if (pathname === '/api/player/login' && method === 'POST') {
        const body = await readJsonBody(req);
        const phone = String(body.phone || '').replace(/\D/g, '');
        const password = String(body.password || '');
        const ip = getClientIp(req);
        const limitKey = `user:${ip}:${phone}`;

        const blockStatus = rateLimiter.checkBlocked(limitKey);
        if (blockStatus.blocked) {
          sendJson(res, 429, { error: `Too many failed attempts. Try again in ${blockStatus.remainingSeconds}s.` });
          return;
        }

        const user = await store.findUserByPhone(phone);
        if (!user || !security.verifyPassword(password, user.passwordHash)) {
          rateLimiter.recordFailure(limitKey);
          sendJson(res, 401, { error: 'Invalid mobile number or password.' });
          return;
        }
        if (user.blocked) {
          sendJson(res, 403, { error: 'Your account has been blocked by Admin.' });
          return;
        }

        rateLimiter.recordSuccess(limitKey);
        const { token, payload } = security.signSessionToken({
          kind: 'USER',
          sub: user.id,
          phone: user.phone,
          tv: user.tokenVersion,
        });
        await store.recordAudit(user.phone, 'PLAYER_LOGIN', `Player ${user.name} logged in from ${ip}.`);

        sendJson(
          res,
          200,
          {
            authenticated: true,
            user: {
              id: user.id,
              name: user.name,
              phone: user.phone,
              type: user.type,
              balance: user.balance,
              minBet: user.minBet,
              maxBet: user.maxBet,
            },
            csrfToken: payload.csrf,
          },
          { 'Set-Cookie': buildCookieString(USER_COOKIE, token, req) }
        );
        return;
      }

      if (pathname === '/api/player/logout' && method === 'POST') {
        sendJson(
          res,
          200,
          { ok: true },
          { 'Set-Cookie': buildCookieString(USER_COOKIE, '', req, 0) }
        );
        return;
      }

      if (pathname.startsWith('/api/player/')) {
        const pSession = await authenticatePlayer(req);
        if (!pSession) {
          sendJson(res, 401, { error: 'Please sign in to your player account.' });
          return;
        }
        if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method) && !verifyCsrf(req, pSession.csrfToken)) {
          sendJson(res, 403, { error: 'Invalid or missing CSRF token.' });
          return;
        }

        if (pathname === '/api/player/snapshot' && method === 'GET') {
          const snap = await store.getPlayerSnapshot(pSession.user.id);
          sendJson(res, 200, snap);
          return;
        }

        if (pathname === '/api/player/bets' && method === 'POST') {
          const body = await readJsonBody(req);
          const items = Array.isArray(body.items)
            ? body.items
            : [{ gameType: body.gameType, session: body.session, number: body.number, amount: body.amount }];
          const result = await store.placeBets(
            { marketId: body.marketId, userId: pSession.user.id, items, enforceLimits: true },
            pSession.user.phone
          );
          sendJson(res, 201, result);
          return;
        }

        if (pathname === '/api/player/wallet-request' && method === 'POST') {
          const body = await readJsonBody(req);
          const result = await store.submitWalletRequest({
            userId: pSession.user.id,
            reqType: body.reqType,
            amount: body.amount,
            reference: body.reference,
          });
          sendJson(res, 201, result);
          return;
        }

        sendJson(res, 404, { error: 'Player endpoint not found.' });
        return;
      }

      // ── Admin / Sub-User CRM Auth Endpoints ──
      if (pathname === '/api/auth/me' && method === 'GET') {
        const session = await authenticateAdmin(req);
        if (!session) {
          sendJson(res, 200, { authenticated: false, dbMode: store.mode });
          return;
        }
        sendJson(res, 200, {
          authenticated: true,
          dbMode: store.mode,
          user: {
            username: session.username,
            displayName: session.displayName,
            role: session.role,
            canDeclareResult: session.canDeclareResult,
          },
          csrfToken: session.csrfToken,
        });
        return;
      }

      if (pathname === '/api/auth/login' && method === 'POST') {
        const body = await readJsonBody(req);
        const username = security.sanitizeText(body.username || '', 40);
        const password = String(body.password || '');
        const ip = getClientIp(req);
        const limitKey = `admin:${ip}:${username.toLowerCase()}`;

        const blockStatus = rateLimiter.checkBlocked(limitKey);
        if (blockStatus.blocked) {
          sendJson(res, 429, { error: `Too many failed login attempts. Try again in ${blockStatus.remainingSeconds}s.` });
          return;
        }

        const admin = await store.findAdmin(username);
        if (!admin || !security.verifyPassword(password, admin.passwordHash)) {
          rateLimiter.recordFailure(limitKey);
          await store.recordAudit(username || 'unknown', 'LOGIN_FAILED', `Failed CRM login from ${ip}.`);
          sendJson(res, 401, { error: 'Invalid username or password.' });
          return;
        }
        if (admin.blocked) {
          sendJson(res, 403, { error: 'This sub-user account has been blocked by Admin.' });
          return;
        }

        rateLimiter.recordSuccess(limitKey);
        const { token, payload } = security.signSessionToken({
          kind: 'ADMIN',
          sub: admin.id,
          username: admin.username,
          role: admin.role,
          tv: admin.tokenVersion,
        });
        await store.recordAudit(admin.username, 'LOGIN_SUCCESS', `${admin.role} (${admin.displayName}) logged in from ${ip}.`);

        sendJson(
          res,
          200,
          {
            authenticated: true,
            dbMode: store.mode,
            user: {
              username: admin.username,
              displayName: admin.displayName || admin.username.toUpperCase(),
              role: admin.role,
              canDeclareResult: admin.role === 'ADMIN' || Boolean(admin.canDeclareResult),
            },
            csrfToken: payload.csrf,
          },
          { 'Set-Cookie': buildCookieString(ADMIN_COOKIE, token, req) }
        );
        return;
      }

      // ── Protected Admin Endpoints ──
      const session = await authenticateAdmin(req);
      if (!session) {
        sendJson(res, 401, { error: 'Admin authentication required.' });
        return;
      }

      if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method) && !verifyCsrf(req, session.csrfToken)) {
        sendJson(res, 403, { error: 'Invalid or missing CSRF token.' });
        return;
      }

      if (pathname === '/api/auth/logout' && method === 'POST') {
        await store.recordAudit(session.username, 'LOGOUT', 'Admin logged out.');
        sendJson(
          res,
          200,
          { ok: true },
          { 'Set-Cookie': buildCookieString(ADMIN_COOKIE, '', req, 0) }
        );
        return;
      }

      if (pathname === '/api/auth/change-password' && method === 'POST') {
        const body = await readJsonBody(req);
        const updatedAdmin = await store.changeAdminPassword(session.adminId, body.currentPassword, body.newPassword);
        const { token, payload } = security.signSessionToken({
          kind: 'ADMIN',
          sub: updatedAdmin.id,
          username: updatedAdmin.username,
          role: updatedAdmin.role,
          tv: updatedAdmin.tokenVersion,
        });
        sendJson(
          res,
          200,
          { ok: true, csrfToken: payload.csrf, message: 'Password updated and previous sessions revoked.' },
          { 'Set-Cookie': buildCookieString(ADMIN_COOKIE, token, req) }
        );
        return;
      }

      if (pathname === '/api/dashboard' && method === 'GET') {
        sendJson(res, 200, await store.getDashboardSnapshot());
        return;
      }

      if (pathname === '/api/markets' && method === 'GET') {
        const dash = await store.getDashboardSnapshot();
        sendJson(res, 200, { markets: dash.markets });
        return;
      }

      if (pathname === '/api/markets' && method === 'POST') {
        const body = await readJsonBody(req);
        sendJson(res, 201, { market: await store.createMarket(body, session.username) });
        return;
      }

      if (pathname === '/api/markets/update' && method === 'POST') {
        if (session.role !== 'ADMIN') {
          sendJson(res, 403, { error: 'Only Admin can edit market timings.' });
          return;
        }
        const body = await readJsonBody(req);
        sendJson(res, 200, { market: await store.updateMarket(body, session.username) });
        return;
      }

      if (pathname === '/api/markets/holiday' && method === 'POST') {
        const body = await readJsonBody(req);
        sendJson(res, 200, { market: await store.setMarketHoliday(body.marketId, Boolean(body.isHoliday), session.username) });
        return;
      }

      if (pathname === '/api/markets/lock' && method === 'POST') {
        const body = await readJsonBody(req);
        sendJson(res, 200, { market: await store.toggleMarketLock(body.marketId, Boolean(body.locked), session.username) });
        return;
      }

      if (pathname === '/api/bets' && method === 'GET') {
        const data = await store.listBets({
          marketId: parsedUrl.searchParams.get('marketId') || '',
          status: parsedUrl.searchParams.get('status') || '',
          userId: parsedUrl.searchParams.get('userId') || '',
        });
        sendJson(res, 200, data);
        return;
      }

      if (pathname === '/api/bets/parse-bulk' && method === 'POST') {
        const body = await readJsonBody(req);
        const defaultSession = body.defaultSession === 'CLOSE' ? 'CLOSE' : 'OPEN';
        const items = engine.parseBulkBetText(body.text, defaultSession);
        const totalStake = items.reduce((s, i) => engine.roundMoney(s + i.amount), 0);
        sendJson(res, 200, { items, totalStake });
        return;
      }

      if (pathname === '/api/bets' && method === 'POST') {
        const body = await readJsonBody(req);
        const items = Array.isArray(body.items)
          ? body.items
          : [{ gameType: body.gameType, session: body.session, number: body.number, amount: body.amount }];
        const result = await store.placeBets(
          { marketId: body.marketId, userId: body.userId, items, enforceLimits: false, allowAfterOpen: session.role === 'ADMIN' },
          session.username
        );
        sendJson(res, 201, result);
        return;
      }

      if (pathname === '/api/bets/cancel' && method === 'POST') {
        const body = await readJsonBody(req);
        sendJson(res, 200, await store.cancelBet(body.betId, session.username));
        return;
      }

      if (pathname === '/api/exposure' && method === 'GET') {
        const marketId = parsedUrl.searchParams.get('marketId') || '';
        const found = await store.getMarketAndBets(marketId);
        if (!found) {
          sendJson(res, 404, { error: 'No markets found.' });
          return;
        }
        const sess = parsedUrl.searchParams.get('session') === 'CLOSE' ? 'CLOSE' : 'OPEN';
        const ankCap = Number(parsedUrl.searchParams.get('ankCap') || 0);
        const jodiCap = Number(parsedUrl.searchParams.get('jodiCap') || 0);
        const pannaCap = Number(parsedUrl.searchParams.get('pannaCap') || 0);
        const exposure = engine.calculateMarketExposure(found.marketBets, {
          session: sess,
          rates: found.rates,
          ankCap: Number.isFinite(ankCap) && ankCap >= 0 ? ankCap : 0,
          jodiCap: Number.isFinite(jodiCap) && jodiCap >= 0 ? jodiCap : 0,
          pannaCap: Number.isFinite(pannaCap) && pannaCap >= 0 ? pannaCap : 0,
        });
        sendJson(res, 200, { market: found.market, rates: found.rates, exposure });
        return;
      }

      if (pathname === '/api/results/preview' && method === 'POST') {
        const body = await readJsonBody(req);
        sendJson(res, 200, await store.previewMarketResult(body));
        return;
      }

      if (pathname === '/api/results/declare' && method === 'POST') {
        if (!session.canDeclareResult) {
          sendJson(res, 403, { error: 'Only Admin or authorized Sub-Users can declare results.' });
          return;
        }
        const body = await readJsonBody(req);
        sendJson(res, 200, await store.declareMarketResult(body, session.username));
        return;
      }

      if (pathname === '/api/results/rollback' && method === 'POST') {
        if (session.role !== 'ADMIN') {
          sendJson(res, 403, { error: 'Only Super Admin can rollback declared results.' });
          return;
        }
        const body = await readJsonBody(req);
        sendJson(res, 200, await store.rollbackMarketResult(body.marketId, session.username));
        return;
      }

      // ── CRM Agent Lookup, Cards, Payments & Sub-Users ──
      if (pathname === '/api/agents/lookup' && method === 'GET') {
        const code = parsedUrl.searchParams.get('code') || '';
        const agent = await store.findAgentByCodeOrId(code);
        sendJson(res, 200, { agent });
        return;
      }

      if (pathname === '/api/crm/cards' && method === 'GET') {
        const data = await store.listCrmCards({
          marketId: parsedUrl.searchParams.get('marketId') || '',
          userId: parsedUrl.searchParams.get('userId') || '',
          entryDate: parsedUrl.searchParams.get('entryDate') || '',
          msgNo: parsedUrl.searchParams.get('msgNo') || '',
        });
        sendJson(res, 200, data);
        return;
      }

      if (pathname === '/api/crm/cards/preview' && method === 'POST') {
        const body = await readJsonBody(req);
        const expanded = engine.expandCrmEntry(body);
        const totalAmount = expanded.items.reduce((s, i) => engine.roundMoney(s + i.amount), 0);
        sendJson(res, 200, {
          mode: expanded.mode,
          count: expanded.items.length,
          numbers: expanded.items.map((i) => i.number),
          totalAmount,
        });
        return;
      }

      if (pathname === '/api/crm/cards' && method === 'POST') {
        const body = await readJsonBody(req);
        sendJson(res, 201, await store.submitCrmCard({ ...body, allowAfterOpen: session.role === 'ADMIN' }, session.username));
        return;
      }

      if (pathname === '/api/crm/cards' && method === 'PUT') {
        const body = await readJsonBody(req);
        sendJson(res, 200, await store.editCrmCard(body, session.username));
        return;
      }

      if (pathname === '/api/crm/cards/delete' && method === 'POST') {
        const body = await readJsonBody(req);
        sendJson(res, 200, await store.deleteCrmCard(body.cardId, session.username));
        return;
      }

      if (pathname === '/api/crm/cards/delete-many' && method === 'POST') {
        const body = await readJsonBody(req);
        sendJson(res, 200, await store.deleteManyCrmCards(body.cardIds, session.username));
        return;
      }

      if (pathname === '/api/crm/save-msg' && method === 'POST') {
        const body = await readJsonBody(req);
        sendJson(res, 200, await store.saveMsgBatch(body, session.username));
        return;
      }

      if (pathname === '/api/crm/bulk-paste' && method === 'POST') {
        const body = await readJsonBody(req);
        sendJson(res, 201, await store.submitCrmBulkPaste({ ...body, allowAfterOpen: session.role === 'ADMIN' }, session.username));
        return;
      }

      if (pathname === '/api/payments' && method === 'GET') {
        sendJson(res, 200, { payments: await store.listPayments() });
        return;
      }

      if (pathname === '/api/payments' && method === 'POST') {
        const body = await readJsonBody(req);
        sendJson(res, 201, await store.addPayment(body, session.username));
        return;
      }

      if (pathname === '/api/payments/delete' && method === 'POST') {
        if (session.role !== 'ADMIN') {
          sendJson(res, 403, { error: 'Only Admin can delete or reverse payment entries.' });
          return;
        }
        const body = await readJsonBody(req);
        sendJson(res, 200, await store.deletePayment(body, session.username));
        return;
      }

      if (pathname === '/api/daily-result' && method === 'GET') {
        const data = await store.getAgentDailyResult({
          agentCode: parsedUrl.searchParams.get('agentCode') || '',
          marketId: parsedUrl.searchParams.get('marketId') || '',
          entryDate: parsedUrl.searchParams.get('date') || '',
          cutClose: Number(parsedUrl.searchParams.get('cutClose') || 0),
        });
        sendJson(res, 200, data);
        return;
      }

      if (pathname === '/api/daily-result/all-agents' && method === 'GET') {
        const data = await store.getAllAgentsDailyResult({
          marketId: parsedUrl.searchParams.get('marketId') || '',
          entryDate: parsedUrl.searchParams.get('date') || '',
          cutClose: Number(parsedUrl.searchParams.get('cutClose') || 0),
        });
        sendJson(res, 200, data);
        return;
      }

      if (pathname === '/api/daily-result/add-to-ledger' && method === 'POST') {
        const body = await readJsonBody(req);
        const result = await store.postDailyResultToLedger(
          {
            agentCode: body.agentCode,
            marketId: body.marketId,
            entryDate: body.entryDate,
            cutClose: Number(body.cutClose || 0),
          },
          session.username
        );
        sendJson(res, 200, result);
        return;
      }

      if (pathname === '/api/daily-result/revert-ledger' && method === 'POST') {
        if (session.role !== 'ADMIN') {
          sendJson(res, 403, { error: 'Only Admin can revert Daily Result ledger entries.' });
          return;
        }
        const body = await readJsonBody(req);
        const result = await store.revertDailyResultFromLedger(
          {
            agentCode: body.agentCode,
            marketId: body.marketId,
            entryDate: body.entryDate,
          },
          session.username
        );
        sendJson(res, 200, result);
        return;
      }

      if (pathname === '/api/market-results' && method === 'GET') {
        sendJson(res, 200, { results: await store.listMarketResults() });
        return;
      }

      if (pathname === '/api/market-results/preview' && method === 'POST') {
        const body = await readJsonBody(req);
        sendJson(res, 200, await store.previewDateResult(body));
        return;
      }

      if (pathname === '/api/market-results' && method === 'POST') {
        if (!session.canDeclareResult) {
          sendJson(res, 403, { error: 'Only Admin or authorized Sub-Users can add market results.' });
          return;
        }
        const body = await readJsonBody(req);
        sendJson(res, 200, await store.saveDateResult(body, session.username));
        return;
      }

      if (pathname === '/api/market-results/delete' && method === 'POST') {
        if (session.role !== 'ADMIN') {
          sendJson(res, 403, { error: 'Only Admin can delete declared results.' });
          return;
        }
        const body = await readJsonBody(req);
        sendJson(res, 200, await store.deleteDateResult(body, session.username));
        return;
      }

      if (pathname === '/api/staff' && method === 'GET') {
        if (session.role !== 'ADMIN') {
          sendJson(res, 403, { error: 'Admin access required to manage Sub-Users.' });
          return;
        }
        sendJson(res, 200, { staff: await store.listStaff() });
        return;
      }

      if (pathname === '/api/staff' && method === 'POST') {
        if (session.role !== 'ADMIN') {
          sendJson(res, 403, { error: 'Admin access required to create Sub-Users.' });
          return;
        }
        const body = await readJsonBody(req);
        sendJson(res, 201, { staff: await store.createStaff(body, session.username) });
        return;
      }

      if (pathname === '/api/staff/update' && method === 'POST') {
        if (session.role !== 'ADMIN') {
          sendJson(res, 403, { error: 'Admin access required to update Sub-Users.' });
          return;
        }
        const body = await readJsonBody(req);
        sendJson(res, 200, { staff: await store.updateStaff(body, session.username) });
        return;
      }

      if (pathname === '/api/users' && method === 'GET') {
        sendJson(res, 200, { users: await store.listUsers() });
        return;
      }

      if (pathname === '/api/users' && method === 'POST') {
        const body = await readJsonBody(req);
        sendJson(res, 201, { user: await store.createUser(body, session.username) });
        return;
      }

      if (pathname === '/api/users/control' && method === 'POST') {
        const body = await readJsonBody(req);
        sendJson(res, 200, { user: await store.updateUserControls(body, session.username) });
        return;
      }

      if (pathname === '/api/users/wallet' && method === 'POST') {
        const body = await readJsonBody(req);
        sendJson(res, 200, await store.adjustUserWallet(body, session.username));
        return;
      }

      if (pathname === '/api/wallet-requests' && method === 'GET') {
        const status = parsedUrl.searchParams.get('status') || '';
        sendJson(res, 200, { requests: await store.listWalletRequests(status) });
        return;
      }

      if (pathname === '/api/wallet-requests/process' && method === 'POST') {
        const body = await readJsonBody(req);
        sendJson(res, 200, await store.processWalletRequest(body, session.username));
        return;
      }

      if (pathname === '/api/ledger' && method === 'GET') {
        const userId = parsedUrl.searchParams.get('userId') || '';
        sendJson(res, 200, { ledger: await store.listLedger(userId) });
        return;
      }

      if (pathname === '/api/rates' && method === 'GET') {
        const dash = await store.getDashboardSnapshot();
        sendJson(res, 200, { rates: dash.rates });
        return;
      }

      if (pathname === '/api/rates' && method === 'PUT') {
        if (session.role !== 'ADMIN') {
          sendJson(res, 403, { error: 'Only Admin can modify payout rates.' });
          return;
        }
        const body = await readJsonBody(req);
        sendJson(res, 200, { rates: await store.updateRates(body.rates || body, session.username) });
        return;
      }

      if (pathname === '/api/config' && method === 'PUT') {
        if (session.role !== 'ADMIN') {
          sendJson(res, 403, { error: 'Only Admin can modify global settings.' });
          return;
        }
        const body = await readJsonBody(req);
        sendJson(res, 200, { config: await store.updateConfig(body, session.username) });
        return;
      }

      if (pathname === '/api/audit' && method === 'GET') {
        sendJson(res, 200, {
          dbMode: store.mode,
          auditLogs: await store.listAuditLogs(),
        });
        return;
      }

      if (pathname === '/api/demo/reset' && method === 'POST') {
        const snapshot = await store.resetDemoData(session.username);
        sendJson(res, 200, { ok: true, snapshot });
        return;
      }

      sendJson(res, 404, { error: 'API endpoint not found.' });
    } catch (err) {
      const status = err.statusCode || 400;
      sendJson(res, status, { error: err.message || 'Bad request.' });
    }
  };
}

module.exports = {
  createRequestHandler,
};
