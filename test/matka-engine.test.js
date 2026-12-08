'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const engine = require('../lib/matka-engine');
const security = require('../lib/security');
const { JsonDataStore } = require('../lib/store');
const { MySqlDataStore } = require('../lib/store-mysql');
const { createAppServer } = require('../server');

test('All 220 Matka Pannas count and distribution (120 SP, 90 DP, 10 TP)', () => {
  assert.equal(engine.ALL_PANNAS.length, 220);
  const sp = engine.ALL_PANNAS.filter((p) => p.type === 'SP').length;
  const dp = engine.ALL_PANNAS.filter((p) => p.type === 'DP').length;
  const tp = engine.ALL_PANNAS.filter((p) => p.type === 'TP').length;
  assert.equal(sp, 120);
  assert.equal(dp, 90);
  assert.equal(tp, 10);
});

test('Canonical Panna ordering treats 0 as highest digit (1..9,0) and computes Ank', () => {
  assert.equal(engine.isCanonicalPanna('128'), true);
  assert.equal(engine.isCanonicalPanna('190'), true);
  assert.equal(engine.isCanonicalPanna('220'), true);
  assert.equal(engine.isCanonicalPanna('000'), true);
  assert.equal(engine.isCanonicalPanna('019'), false);
  assert.equal(engine.isCanonicalPanna('812'), false);

  assert.equal(engine.toCanonicalPanna('019'), '190');
  assert.equal(engine.toCanonicalPanna('812'), '128');

  assert.equal(engine.calculateAnk('128'), '1');
  assert.equal(engine.calculateAnk('460'), '0');
  assert.equal(engine.calculateAnk('000'), '0');
  assert.equal(engine.calculateAnk('149'), '4');
});

test('Market result computation derives Open Ank, Close Ank, and Jodi accurately', () => {
  const openOnly = engine.computeMarketResultNumbers('149', null);
  assert.equal(openOnly.openAnk, '4');
  assert.equal(openOnly.jodi, null);
  assert.equal(openOnly.display, '149 - 4x - xxx');

  const full = engine.computeMarketResultNumbers('149', '250');
  assert.equal(full.openAnk, '4');
  assert.equal(full.closeAnk, '7');
  assert.equal(full.jodi, '47');
  assert.equal(full.display, '149 - 47 - 250');
});

test('Bet validation rejects non-canonical Panna and mismatched Panna type', () => {
  assert.throws(
    () => engine.validateAndNormalizeBet({ gameType: 'SP', session: 'OPEN', number: '812', amount: 100 }),
    /Canonical Matka order is "128"/
  );
  assert.throws(
    () => engine.validateAndNormalizeBet({ gameType: 'SP', session: 'OPEN', number: '112', amount: 100 }),
    /is a DP, not a SP/
  );
  const validHalf = engine.validateAndNormalizeBet({
    gameType: 'HALF_SANGAM',
    session: 'OPEN',
    number: '128-4',
    amount: 50,
  });
  assert.equal(validHalf.session, 'FULL');
  assert.equal(validHalf.number, '128-4');
});

test('Bulk shorthand parser detects Single, Jodi, SP/DP/TP and normalizes Panna order', () => {
  const parsed = engine.parseBulkBetText('1-500, 14=200, 812:100, 220 50, 777-25', 'OPEN');
  assert.equal(parsed.length, 5);
  assert.deepEqual(parsed.map((b) => [b.gameType, b.number, b.session, b.amount]), [
    ['SINGLE', '1', 'OPEN', 500],
    ['JODI', '14', 'FULL', 200],
    ['SP', '128', 'OPEN', 100],
    ['DP', '220', 'OPEN', 50],
    ['TP', '777', 'OPEN', 25],
  ]);
});

test('Settlement evaluation covers Single, Jodi, SP/DP/TP, Half Sangam, Full Sangam', () => {
  const result = { openPanna: '128', closePanna: '257' };
  const rates = engine.DEFAULT_RATES;

  assert.deepEqual(
    engine.evaluateBet({ gameType: 'SINGLE', session: 'OPEN', number: '1', amount: 100 }, result, rates),
    { status: 'WON', payout: 950, rateUsed: 9.5 }
  );
  assert.deepEqual(
    engine.evaluateBet({ gameType: 'JODI', session: 'FULL', number: '14', amount: 100 }, result, rates),
    { status: 'WON', payout: 9500, rateUsed: 95 }
  );
  assert.deepEqual(
    engine.evaluateBet({ gameType: 'SP', session: 'OPEN', number: '128', amount: 10 }, result, rates),
    { status: 'WON', payout: 1500, rateUsed: 150 }
  );
  assert.deepEqual(
    engine.evaluateBet({ gameType: 'HALF_SANGAM', session: 'FULL', number: '128-4', amount: 10 }, result, rates),
    { status: 'WON', payout: 10000, rateUsed: 1000 }
  );
  assert.deepEqual(
    engine.evaluateBet({ gameType: 'HALF_SANGAM', session: 'FULL', number: '1-257', amount: 10 }, result, rates),
    { status: 'WON', payout: 10000, rateUsed: 1000 }
  );
  assert.deepEqual(
    engine.evaluateBet({ gameType: 'FULL_SANGAM', session: 'FULL', number: '128-257', amount: 10 }, result, rates),
    { status: 'WON', payout: 100000, rateUsed: 10000 }
  );
  assert.deepEqual(
    engine.evaluateBet({ gameType: 'SINGLE', session: 'CLOSE', number: '9', amount: 500 }, result, rates),
    { status: 'LOST', payout: 0, rateUsed: 9.5 }
  );
});

test('Exposure & Cutting calculator computes Ank load, cutting amount, and combined Panna payout', () => {
  const bets = [
    { id: '1', status: 'PENDING', gameType: 'SINGLE', session: 'OPEN', number: '1', amount: 1500 },
    { id: '2', status: 'PENDING', gameType: 'SINGLE', session: 'OPEN', number: '2', amount: 500 },
    { id: '3', status: 'PENDING', gameType: 'SP', session: 'OPEN', number: '128', amount: 100 },
    { id: '4', status: 'PENDING', gameType: 'JODI', session: 'FULL', number: '14', amount: 300 },
  ];
  const exp = engine.calculateMarketExposure(bets, {
    session: 'OPEN',
    rates: engine.DEFAULT_RATES,
    ankCap: 1000,
    jodiCap: 200,
  });

  assert.equal(exp.totals.totalSingleCollection, 2000);
  assert.equal(exp.totals.totalPannaCollection, 100);
  assert.equal(exp.totals.sessionCollection, 2100);
  assert.equal(exp.totals.totalJodiCollection, 300);

  const ank1 = exp.ankAnalysis.find((a) => a.digit === '1');
  assert.equal(ank1.stake, 1500);
  assert.equal(ank1.potentialPayout, 14250);
  assert.equal(ank1.cutAmount, 500);

  const outcome128 = exp.highestRiskOutcomes.find((o) => o.panna === '128');
  assert.equal(outcome128.totalPayout, 29250);
  assert.equal(outcome128.netProfit, -27150);
});

test('Security hashing, stateless HMAC token verification & tampering check, and rate limiter', () => {
  const hash = security.hashPassword('StrongPass!99');
  assert.equal(security.verifyPassword('StrongPass!99', hash), true);
  assert.equal(security.verifyPassword('WrongPass', hash), false);

  const { token } = security.signSessionToken({ kind: 'ADMIN', sub: 'adm_1', tv: 1 });
  const verified = security.verifySessionToken(token);
  assert.equal(verified.kind, 'ADMIN');
  assert.equal(verified.sub, 'adm_1');

  // Tamper one character -> must reject
  const tampered = token.slice(0, -1) + (token.endsWith('a') ? 'b' : 'a');
  assert.equal(security.verifySessionToken(tampered), null);

  const limiter = new security.LoginRateLimiter(3, 60000);
  limiter.recordFailure('ip:admin');
  limiter.recordFailure('ip:admin');
  limiter.recordFailure('ip:admin');
  assert.equal(limiter.checkBlocked('ip:admin').blocked, true);
  limiter.recordSuccess('ip:admin');
  assert.equal(limiter.checkBlocked('ip:admin').blocked, false);
});

test('MySQL store & schema file load cleanly with valid pool config builder', () => {
  const schemaPath = path.join(__dirname, '..', 'sql', 'mysql-schema.sql');
  const sql = fs.readFileSync(schemaPath, 'utf8');
  assert.ok(sql.includes('CREATE TABLE IF NOT EXISTS admins'));
  assert.ok(sql.includes('CREATE TABLE IF NOT EXISTS wallet_requests'));
  assert.equal(typeof MySqlDataStore, 'function');
  const cfg = MySqlDataStore.buildPoolConfigFromEnv();
  assert.equal(cfg.waitForConnections, true);
});

test('End-to-end Admin & Player Real-Time Flow: login, player bet, wallet approval, block user, result & rollback', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'matka-rt-'));
  const dbPath = path.join(tmpDir, 'db.json');
  const store = new JsonDataStore(dbPath);
  const { server } = createAppServer({ store });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    // 1. Admin login
    const adminLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'Admin@123' }),
    });
    assert.equal(adminLogin.status, 200);
    const adminCookie = adminLogin.headers.get('set-cookie').split(';')[0];
    const adminJson = await adminLogin.json();

    // 2. Player login (Ramesh Patil)
    const playerLogin = await fetch(`${baseUrl}/api/player/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone: '9876543210', password: 'Player@123' }),
    });
    assert.equal(playerLogin.status, 200);
    const playerCookie = playerLogin.headers.get('set-cookie').split(';')[0];
    const playerJson = await playerLogin.json();
    assert.equal(playerJson.user.balance, 25000);

    // 3. Player places a live bet on Kalyan OPEN Single '2' for 500
    const pBetRes = await fetch(`${baseUrl}/api/player/bets`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: playerCookie,
        'X-CSRF-Token': playerJson.csrfToken,
      },
      body: JSON.stringify({ marketId: 'mkt_kalyan', gameType: 'SINGLE', session: 'OPEN', number: '2', amount: 500 }),
    });
    assert.equal(pBetRes.status, 201);
    const pBetJson = await pBetRes.json();
    assert.equal(pBetJson.userBalance, 24500);
    const placedBetId = pBetJson.createdBets[0].id;

    // 4. Admin cancels & refunds that pending bet
    const cancelRes = await fetch(`${baseUrl}/api/bets/cancel`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: adminCookie,
        'X-CSRF-Token': adminJson.csrfToken,
      },
      body: JSON.stringify({ betId: placedBetId }),
    });
    assert.equal(cancelRes.status, 200);
    const cancelJson = await cancelRes.json();
    assert.equal(cancelJson.userBalance, 25000);

    // 5. Player submits a Deposit Request of 2000; Admin approves it
    const wReqRes = await fetch(`${baseUrl}/api/player/wallet-request`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: playerCookie,
        'X-CSRF-Token': playerJson.csrfToken,
      },
      body: JSON.stringify({ reqType: 'DEPOSIT', amount: 2000, reference: 'UTR99887766' }),
    });
    assert.equal(wReqRes.status, 201);
    const wReqJson = await wReqRes.json();

    const procRes = await fetch(`${baseUrl}/api/wallet-requests/process`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: adminCookie,
        'X-CSRF-Token': adminJson.csrfToken,
      },
      body: JSON.stringify({ requestId: wReqJson.request.id, decision: 'APPROVE' }),
    });
    assert.equal(procRes.status, 200);
    const procJson = await procRes.json();
    assert.equal(procJson.user.balance, 27000);

    // 6. Admin locks Kalyan betting -> Player bet is rejected
    await fetch(`${baseUrl}/api/markets/lock`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie, 'X-CSRF-Token': adminJson.csrfToken },
      body: JSON.stringify({ marketId: 'mkt_kalyan', locked: true }),
    });
    const lockedBetRes = await fetch(`${baseUrl}/api/player/bets`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: playerCookie, 'X-CSRF-Token': playerJson.csrfToken },
      body: JSON.stringify({ marketId: 'mkt_kalyan', gameType: 'SINGLE', session: 'OPEN', number: '2', amount: 100 }),
    });
    assert.equal(lockedBetRes.status, 400);

    // 7. Admin blocks player -> Player snapshot immediately returns 401
    await fetch(`${baseUrl}/api/users/control`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie, 'X-CSRF-Token': adminJson.csrfToken },
      body: JSON.stringify({ userId: 'usr_ramesh', blocked: true }),
    });
    const blockedCheck = await fetch(`${baseUrl}/api/player/snapshot`, { headers: { Cookie: playerCookie } });
    assert.equal(blockedCheck.status, 401);

    // 8. Admin declares Open Result 128 on Kalyan (payout 33900) and rolls back cleanly
    const decRes = await fetch(`${baseUrl}/api/results/declare`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie, 'X-CSRF-Token': adminJson.csrfToken },
      body: JSON.stringify({ marketId: 'mkt_kalyan', session: 'OPEN', panna: '128' }),
    });
    assert.equal(decRes.status, 200);
    const decJson = await decRes.json();
    assert.equal(decJson.settlement.totalPayout, 33900);

    const rbRes = await fetch(`${baseUrl}/api/results/rollback`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: adminCookie, 'X-CSRF-Token': adminJson.csrfToken },
      body: JSON.stringify({ marketId: 'mkt_kalyan' }),
    });
    assert.equal(rbRes.status, 200);
    const rbJson = await rbRes.json();
    assert.equal(rbJson.reversedPayout, 33900);
  } finally {
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
