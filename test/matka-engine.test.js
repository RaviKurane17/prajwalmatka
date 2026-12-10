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

test('MySQL store & schema file load cleanly with TiDB /sys auto-switch and SSL config', () => {
  const schemaPath = path.join(__dirname, '..', 'sql', 'mysql-schema.sql');
  const sql = fs.readFileSync(schemaPath, 'utf8');
  assert.ok(sql.includes('CREATE TABLE IF NOT EXISTS admins'));
  assert.ok(sql.includes('CREATE TABLE IF NOT EXISTS wallet_requests'));
  assert.equal(typeof MySqlDataStore, 'function');

  const prevUrl = process.env.MYSQL_URL;
  try {
    process.env.MYSQL_URL = 'mysql://testuser.root:p%40ss@gateway01.ap-northeast-1.prod.aws.tidbcloud.com:4000/sys';
    const cfg = MySqlDataStore.buildPoolConfigFromEnv();
    assert.equal(cfg.host, 'gateway01.ap-northeast-1.prod.aws.tidbcloud.com');
    assert.equal(cfg.port, 4000);
    assert.equal(cfg.user, 'testuser.root');
    assert.equal(cfg.password, 'p@ss');
    assert.equal(cfg.database, 'matka_admin');
    assert.equal(cfg.ssl.minVersion, 'TLSv1.2');
    assert.equal(cfg.waitForConnections, true);
  } finally {
    if (prevUrl === undefined) delete process.env.MYSQL_URL;
    else process.env.MYSQL_URL = prevUrl;
  }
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
      body: JSON.stringify({ userId: 'usr_ramesh_101', blocked: true }),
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

test('CRM 13 Entry Modes expand accurately (Chokada, Cycle, Cut, Running, Beriz, Farak, SP/DP/TP)', () => {
  assert.deepEqual(engine.getChokadaPannas('1234'), ['123', '124', '134', '234']);
  assert.equal(engine.getCyclePannas('12').length, 10);
  assert.deepEqual(engine.getCutPannas('123'), ['123', '128', '137', '178', '236', '268', '367', '678']);
  assert.equal(engine.getRunningPannas('ALL').length, 8);
  assert.deepEqual(engine.getRunningPannas('123', '127'), ['123', '124', '125', '126', '127']);
  assert.deepEqual(engine.getRunningPannas('123', '120'), ['123', '124', '125', '126', '127', '128', '129', '120']);
  assert.throws(() => engine.getRunningPannas('128', '123'), /must be bigger than or equal/);
  assert.deepEqual(engine.getBerizJodis('5'), ['05', '14', '23', '32', '41', '50', '69', '78', '87', '96']);
  assert.deepEqual(engine.getFarakJodis('3'), ['03', '14', '25', '36', '47', '58', '69', '70', '81', '92']);

  const spForAnk1 = engine.expandCrmEntry({ mode: 'OPEN_PAN', numberInput: '1', amount: 10, pannaFilter: 'SP', panSession: 'OPEN' });
  assert.equal(spForAnk1.items.length, 12);
  assert.ok(spForAnk1.items.every((i) => i.gameType === 'SP' && engine.calculateAnk(i.number) === '1'));

  const ulta = engine.expandCrmEntry({ mode: 'ULTA_PAN', numberInput: '942', amount: 30, panSession: 'OPEN' });
  assert.equal(ulta.items[0].number, '249');

  const runRange = engine.expandCrmEntry({ mode: 'RUNNING_PAN', numberInput: '123', secondNumberInput: '127', amount: 10, panSession: 'OPEN' });
  assert.equal(runRange.displayLabel, '123 - 127');
  assert.equal(runRange.items.length, 5);
});

test('CRM Sub-User Flow: SIDHU login, Agent 098 lookup, Card Submit/Edit/Delete/SaveMsg, Add Payment, & Staff Block', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'matka-crm-'));
  const dbPath = path.join(tmpDir, 'db.json');
  const store = new JsonDataStore(dbPath);
  const { server } = createAppServer({ store });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    // 1. Sub-User SIDHU logs in
    const subLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'sidhu', password: 'Sidhu@123' }),
    });
    assert.equal(subLogin.status, 200);
    const subCookie = subLogin.headers.get('set-cookie').split(';')[0];
    const subJson = await subLogin.json();
    assert.equal(subJson.user.displayName, 'SIDHU');
    assert.equal(subJson.user.role, 'SUBUSER');

    // 2. Lookup Agent 098 -> mahesh ramnaik
    const lookupRes = await fetch(`${baseUrl}/api/agents/lookup?code=098`, { headers: { Cookie: subCookie } });
    const lookupJson = await lookupRes.json();
    assert.equal(lookupJson.agent.name, 'mahesh ramnaik');

    // 3. Submit a CHOKADA CRM card (1234 -> 4x entered amount = 100)
    const cardRes = await fetch(`${baseUrl}/api/crm/cards`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: subCookie, 'X-CSRF-Token': subJson.csrfToken },
      body: JSON.stringify({
        marketId: 'mkt_mumbai',
        agentCode: '098',
        mode: 'CHOKADA',
        numberInput: '1234',
        amount: 25,
        panSession: 'OPEN',
      }),
    });
    assert.equal(cardRes.status, 201);
    const cardJson = await cardRes.json();
    assert.equal(cardJson.card.itemCount, 4);
    assert.equal(cardJson.card.totalAmount, 100);
    assert.equal(cardJson.userBalance, 84900);

    // 4. Edit card amount to 50 -> total becomes 200 (4x * 50, balance 84800)
    const editRes = await fetch(`${baseUrl}/api/crm/cards`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: subCookie, 'X-CSRF-Token': subJson.csrfToken },
      body: JSON.stringify({ cardId: cardJson.card.id, amount: 50 }),
    });
    assert.equal(editRes.status, 200);
    const editJson = await editRes.json();
    assert.equal(editJson.userBalance, 84800);

    // 5. Save Msg assigns MSG #N
    const saveMsgRes = await fetch(`${baseUrl}/api/crm/save-msg`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: subCookie, 'X-CSRF-Token': subJson.csrfToken },
      body: JSON.stringify({ marketId: 'mkt_mumbai', userId: lookupJson.agent.id }),
    });
    assert.equal(saveMsgRes.status, 200);
    const saveMsgJson = await saveMsgRes.json();
    assert.match(saveMsgJson.msgNo, /^MSG #\d+$/);

    // 6. Delete card -> refunds 200 (balance back to 85000)
    const delRes = await fetch(`${baseUrl}/api/crm/cards/delete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: subCookie, 'X-CSRF-Token': subJson.csrfToken },
      body: JSON.stringify({ cardId: cardJson.card.id }),
    });
    assert.equal(delRes.status, 200);
    const delJson = await delRes.json();
    assert.equal(delJson.refunded, 200);
    assert.equal(delJson.userBalance, 85000);

    // Also test 2-digit CHOKADA pairs (15, 25 @ 20 = 2 * 4 * 20 = 160)
    const chk2Res = await fetch(`${baseUrl}/api/crm/cards`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: subCookie, 'X-CSRF-Token': subJson.csrfToken },
      body: JSON.stringify({
        marketId: 'mkt_mumbai',
        agentCode: '098',
        mode: 'CHOKADA',
        numberInput: '15, 25',
        amount: 20,
        panSession: 'OPEN',
      }),
    });
    assert.equal(chk2Res.status, 201);
    const chk2Json = await chk2Res.json();
    assert.equal(chk2Json.card.totalAmount, 160);
    await fetch(`${baseUrl}/api/crm/cards/delete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: subCookie, 'X-CSRF-Token': subJson.csrfToken },
      body: JSON.stringify({ cardId: chk2Json.card.id }),
    });

    // 7. Sub-User submits ADD PAYMENT CREDIT 5000 for 098 -> balance 90000
    const payRes = await fetch(`${baseUrl}/api/payments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: subCookie, 'X-CSRF-Token': subJson.csrfToken },
      body: JSON.stringify({
        agentIdOrCode: '098',
        marketId: 'mkt_mumbai',
        paymentMedium: 'UPI',
        transactionHead: 'COLLECTION',
        transactionType: 'CREDIT',
        amount: 5000,
        note: 'Cash collected',
      }),
    });
    assert.equal(payRes.status, 201);
    const payJson = await payRes.json();
    assert.equal(payJson.user.balance, 90000);

    // 8. Sub-User cannot declare result without permission (403)
    const forbidRes = await fetch(`${baseUrl}/api/results/declare`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: subCookie, 'X-CSRF-Token': subJson.csrfToken },
      body: JSON.stringify({ marketId: 'mkt_mumbai', session: 'OPEN', panna: '128' }),
    });
    assert.equal(forbidRes.status, 403);

    // 9. Admin logs in and blocks Sub-User SIDHU -> SIDHU session fails with 401
    const admLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: 'Admin@123' }),
    });
    const admCookie = admLogin.headers.get('set-cookie').split(';')[0];
    const admJson = await admLogin.json();

    const blockStaffRes = await fetch(`${baseUrl}/api/staff/update`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: admCookie, 'X-CSRF-Token': admJson.csrfToken },
      body: JSON.stringify({ staffId: 'adm_sidhu', blocked: true }),
    });
    assert.equal(blockStaffRes.status, 200);

    const subAfterBlock = await fetch(`${baseUrl}/api/dashboard`, { headers: { Cookie: subCookie } });
    assert.equal(subAfterBlock.status, 401);

    // 10. Simulate Vercel rewrite (/api/index.js?__path=/api/health and /api/index.js?__path=/api/agents/lookup&code=098)
    const vHealth = await fetch(`${baseUrl}/api/index.js?__path=/api/health`);
    assert.equal(vHealth.status, 200);
    const vHealthJson = await vHealth.json();
    assert.equal(vHealthJson.ok, true);

    const vLookup = await fetch(`${baseUrl}/api/index.js?__path=/api/agents/lookup&code=098`, {
      headers: { Cookie: admCookie },
    });
    assert.equal(vLookup.status, 200);
    const vLookupJson = await vLookup.json();
    assert.equal(vLookupJson.agent.name, 'mahesh ramnaik');

    // 11. Daily Result endpoint + Add to Ledger (prevent duplicate post)
    const today = new Date().toISOString().slice(0, 10);
    const drRes = await fetch(`${baseUrl}/api/daily-result?agentCode=098&marketId=mkt_mumbai&date=${today}`, {
      headers: { Cookie: admCookie },
    });
    assert.equal(drRes.status, 200);
    const drJson = await drRes.json();
    assert.equal(drJson.report.openWork, 860);
    assert.equal(drJson.report.closeWork, 335);
    assert.equal(drJson.report.grossWork, 1195);

    const addLedRes = await fetch(`${baseUrl}/api/daily-result/add-to-ledger`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: admCookie, 'X-CSRF-Token': admJson.csrfToken },
      body: JSON.stringify({ agentCode: '098', marketId: 'mkt_mumbai', entryDate: today }),
    });
    assert.equal(addLedRes.status, 200);

    const dupLedRes = await fetch(`${baseUrl}/api/daily-result/add-to-ledger`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: admCookie, 'X-CSRF-Token': admJson.csrfToken },
      body: JSON.stringify({ agentCode: '098', marketId: 'mkt_mumbai', entryDate: today }),
    });
    assert.equal(dupLedRes.status, 400);

    // 12. Add Date-wise Result (***/***(**)) on ADD RESULT page -> reflects in DAILY RESULT
    const saveRes = await fetch(`${baseUrl}/api/market-results`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: admCookie, 'X-CSRF-Token': admJson.csrfToken },
      body: JSON.stringify({ marketId: 'mkt_time', resultDate: '2026-12-05', openPanna: '170', closePanna: '589' }),
    });
    assert.equal(saveRes.status, 200);
    const saveJson = await saveRes.json();
    assert.equal(saveJson.display, '170/589(82)');

    const drHistRes = await fetch(`${baseUrl}/api/daily-result?agentCode=098&marketId=mkt_time&date=2026-12-05`, {
      headers: { Cookie: admCookie },
    });
    assert.equal(drHistRes.status, 200);
    const drHistJson = await drHistRes.json();
    assert.equal(drHistJson.report.headerText, 'MAHESH RAMNAIK - TIME BAZAR - 170/589(82) - DATE: 2026-12-05');

    const delDateRes = await fetch(`${baseUrl}/api/market-results/delete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: admCookie, 'X-CSRF-Token': admJson.csrfToken },
      body: JSON.stringify({ marketId: 'mkt_time', resultDate: '2026-12-05' }),
    });
    assert.equal(delDateRes.status, 200);
  } finally {
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Agent Daily Result Hishob math matches exact screenshot calculation', () => {
  const report = engine.computeAgentDailyResult({
    bets: [
      { gameType: 'SP', session: 'OPEN', number: '170', amount: 30, status: 'WON', payout: 4200 },
      { gameType: 'SINGLE', session: 'OPEN', number: '5', amount: 10515, status: 'LOST', payout: 0 },
      { gameType: 'SINGLE', session: 'CLOSE', number: '2', amount: 15, status: 'WON', payout: 135 },
      { gameType: 'JODI', session: 'FULL', number: '82', amount: 685, status: 'LOST', payout: 0 },
    ],
    payments: [],
    market: { name: 'Kalyan', openPanna: '170', closePanna: '589', jodi: '82' },
    user: { name: 'RAJU BAGDI2', commissionPct: 10, balance: 18245.5 },
    entryDate: '2026-12-05',
  });

  assert.equal(report.headerText, 'RAJU BAGDI2 - KALYAN - 170/589(82) - DATE: 2026-12-05');
  assert.equal(report.openWork, 10545);
  assert.equal(report.closeWork, 700);
  assert.equal(report.grossWork, 11245);
  assert.equal(report.commission, 1124.5);
  assert.equal(report.netAfterCommission, 10120.5);
  assert.equal(report.totalPayment, 4335);
  assert.equal(report.todayNet, 5785.5);
  assert.equal(report.previousBalance, 18245.5);
  assert.equal(report.grandTotal, 24031);
    assert.deepEqual(report.paymentRows.map((r) => [r.label, r.winningStake, r.payout]), [
    ['ओपन पान', 30, 4200],
    ['क्लोज', 15, 135],
  ]);
});

test('GUNULE (numbers + 12*34), CYCLE dual split, explicit Jodi settlement, and result correction work accurately', async () => {
  const g1 = engine.expandCrmEntry({ mode: 'GUNULE', numberInput: '1, 14, 128', amount: 20, panSession: 'OPEN' });
  assert.equal(g1.items.length, 3);
  assert.deepEqual(g1.items.map((i) => i.gameType), ['SINGLE', 'JODI', 'SP']);

  const gMul = engine.expandCrmEntry({ mode: 'GUNULE', numberInput: '12*34', amount: 15 });
  assert.deepEqual(gMul.items.map((i) => i.number), ['13', '14', '23', '24']);

  const cyc = engine.expandCrmEntry({ mode: 'CYCLE', numberInput: '12', secondNumberInput: '34', amount: 10 });
  assert.equal(cyc.items.length, 20);
  assert.equal(cyc.items.filter((i) => i.session === 'OPEN').length, 10);
  assert.equal(cyc.items.filter((i) => i.session === 'CLOSE').length, 10);

  const cyc9 = engine.expandCrmEntry({ mode: 'CYCLE', numberInput: '123456789', amount: 10, panSession: 'OPEN' });
  assert.ok(cyc9.items.length > 50);

  const jodi4x = engine.expandCrmEntry({ mode: 'JODI', numberInput: '25', amount: 10 });
  assert.equal(jodi4x.items.length, 1);
  assert.equal(jodi4x.items[0].number, '25');
  assert.equal(jodi4x.items[0].amount, 40);

  const explicitJodiRes = engine.computeMarketResultNumbers('170', null, '82');
  assert.equal(explicitJodiRes.jodi, '82');
  assert.equal(explicitJodiRes.closeAnk, '2');
  assert.equal(explicitJodiRes.display, '170 - 82 - xxx');

  const jodiWinEval = engine.evaluateBet(
    { gameType: 'JODI', session: 'FULL', number: '82', amount: 10 },
    { openPanna: '170', closePanna: null, jodi: '82' }
  );
  assert.equal(jodiWinEval.status, 'WON');
  assert.equal(jodiWinEval.payout, 950);

  const editedRun = engine.resolveEditedCardItems({
    card: { entryMode: 'RUNNINGPAN', session: 'OPEN', displayNumbers: '123 - 126', amountPerNumber: 10 },
    existingBets: [],
    numberInput: '123 - 125',
    amount: 20,
  });
  assert.ok(editedRun.length >= 3);
  assert.equal(editedRun[0].amount, 20);

  // End-to-end API test for CYCLE dual-card split, result preview, and result re-settlement
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'matka-audit-'));
  const dbPath = path.join(tmpDir, 'db.json');
  const store = new JsonDataStore(dbPath);
  const { server } = createAppServer({ store });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const admLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: process.env.ADMIN_DEMO_PASSWORD || 'Admin@123' }),
    });
    const admCookie = admLogin.headers.get('set-cookie').split(';')[0];
    const admJson = await admLogin.json();

    // Submit CYCLE with both Open No. 12 and Close No. 34 on Kalyan for a future/specific date
    const testDate = '2026-12-07';
    const cycSubmit = await fetch(`${baseUrl}/api/crm/cards`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: admCookie, 'X-CSRF-Token': admJson.csrfToken },
      body: JSON.stringify({
        marketId: 'mkt_kalyan',
        agentCode: '098',
        entryDate: testDate,
        mode: 'CYCLE',
        numberInput: '12',
        secondNumberInput: '34',
        amount: 10,
      }),
    });
    assert.equal(cycSubmit.status, 201);

    const cardsList = await fetch(`${baseUrl}/api/crm/cards?marketId=mkt_kalyan&entryDate=${testDate}`, {
      headers: { Cookie: admCookie },
    });
    const cardsJson = await cardsList.json();
    assert.equal(cardsJson.cards.length, 2);
    assert.equal(cardsJson.totals.openTotal, 100);
    assert.equal(cardsJson.totals.closeTotal, 100);
    assert.equal(cardsJson.totals.grandTotal, 200);

    // Preview result payout before declaring
    const prevRes = await fetch(`${baseUrl}/api/market-results/preview`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: admCookie, 'X-CSRF-Token': admJson.csrfToken },
      body: JSON.stringify({ marketId: 'mkt_kalyan', resultDate: testDate, openPanna: '128', closePanna: '349' }),
    });
    assert.equal(prevRes.status, 200);
    const prevJson = await prevRes.json();
    assert.equal(prevJson.simulation.winningCount, 2); // 128 in cycle 12 + 349 in cycle 34

    // Declare result, then correct it and verify payouts cleanly re-settle without double credit
    const save1 = await fetch(`${baseUrl}/api/market-results`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: admCookie, 'X-CSRF-Token': admJson.csrfToken },
      body: JSON.stringify({ marketId: 'mkt_kalyan', resultDate: testDate, openPanna: '128', closePanna: '349' }),
    });
    assert.equal(save1.status, 200);

    const agentAfter1 = await fetch(`${baseUrl}/api/agents/lookup?code=098`, { headers: { Cookie: admCookie } }).then((r) => r.json());
    const balAfterWin1 = agentAfter1.agent.balance;

    // Update result to a non-matching close panna 589 -> should reverse 349 SP win cleanly
    const save2 = await fetch(`${baseUrl}/api/market-results`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: admCookie, 'X-CSRF-Token': admJson.csrfToken },
      body: JSON.stringify({ marketId: 'mkt_kalyan', resultDate: testDate, openPanna: '128', closePanna: '589' }),
    });
    assert.equal(save2.status, 200);
    const save2Json = await save2.json();
    assert.equal(save2Json.settlement.winningCount, 1);

    const agentAfter2 = await fetch(`${baseUrl}/api/agents/lookup?code=098`, { headers: { Cookie: admCookie } }).then((r) => r.json());
    assert.equal(agentAfter2.agent.balance, engine.roundMoney(balAfterWin1 - 1500));

    // Admin can add OPEN entries even on OPEN_DECLARED market (mkt_milan), then bulk delete multiple selected cards
    const milanOpen1 = await fetch(`${baseUrl}/api/crm/cards`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: admCookie, 'X-CSRF-Token': admJson.csrfToken },
      body: JSON.stringify({ marketId: 'mkt_milan', agentCode: '098', mode: 'OPEN', numberInput: '1, 2', amount: 25 }),
    });
    assert.equal(milanOpen1.status, 201);
    const milanJson1 = await milanOpen1.json();

    const milanOpen2 = await fetch(`${baseUrl}/api/crm/cards`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: admCookie, 'X-CSRF-Token': admJson.csrfToken },
      body: JSON.stringify({ marketId: 'mkt_milan', agentCode: '098', mode: 'OPEN', numberInput: '5', amount: 30 }),
    });
    assert.equal(milanOpen2.status, 201);
    const milanJson2 = await milanOpen2.json();

    const bulkDelRes = await fetch(`${baseUrl}/api/crm/cards/delete-many`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: admCookie, 'X-CSRF-Token': admJson.csrfToken },
      body: JSON.stringify({ cardIds: [milanJson1.card.id, milanJson2.card.id] }),
    });
    assert.equal(bulkDelRes.status, 200);
    const bulkDelJson = await bulkDelRes.json();
    assert.equal(bulkDelJson.deletedCount, 2);
    assert.equal(bulkDelJson.refunded, 80);

    // Agent Udari / Baki Yene test: 111 rahul starts with 980 and enters 4000 (2,7,0,5 @ 1000) -> -3020
    const rahulCreate = await fetch(`${baseUrl}/api/users`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: admCookie, 'X-CSRF-Token': admJson.csrfToken },
      body: JSON.stringify({ agentCode: '111', name: 'rahul', phone: '9000000111', type: 'AGENT', commissionPct: 5, initialBalance: 980 }),
    });
    assert.equal(rahulCreate.status, 201);

    const udariCardRes = await fetch(`${baseUrl}/api/crm/cards`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: admCookie, 'X-CSRF-Token': admJson.csrfToken },
      body: JSON.stringify({ marketId: 'mkt_kalyan', agentCode: '111', mode: 'CLOSE', numberInput: '2, 7, 0, 5', amount: 1000 }),
    });
    assert.equal(udariCardRes.status, 201);
    const udariJson = await udariCardRes.json();
    assert.equal(udariJson.card.totalAmount, 4000);
    assert.equal(udariJson.userBalance, -3020);

    // Daily Result accounting check: मागील पेमेंट is non-double-counted before & after ADD TO LEDGER
    const drDate = '2026-12-11';
    const drCardRes = await fetch(`${baseUrl}/api/crm/cards`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: admCookie, 'X-CSRF-Token': admJson.csrfToken },
      body: JSON.stringify({ marketId: 'mkt_kalyan', agentCode: '111', entryDate: drDate, mode: 'OPEN', numberInput: '3', amount: 100 }),
    });
    assert.equal(drCardRes.status, 201);

    const drDecl = await fetch(`${baseUrl}/api/market-results`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: admCookie, 'X-CSRF-Token': admJson.csrfToken },
      body: JSON.stringify({ marketId: 'mkt_kalyan', resultDate: drDate, openPanna: '120', closePanna: '569' }),
    });
    assert.equal(drDecl.status, 200);

    const drGet1 = await fetch(`${baseUrl}/api/daily-result?agentCode=111&marketId=mkt_kalyan&date=${drDate}&cutClose=0`, {
      headers: { Cookie: admCookie },
    });
    assert.equal(drGet1.status, 200);
    const dr1 = await drGet1.json();
    assert.equal(dr1.alreadyAdded, false);
    assert.equal(dr1.report.openWork, 100);
    assert.equal(dr1.report.commission, 5);
    assert.equal(dr1.report.totalPayment, 950);
    assert.equal(dr1.report.todayNet, -855);
    assert.equal(dr1.report.previousBalance, -3020);
    assert.equal(dr1.report.grandTotal, -3875);

    const drAdd = await fetch(`${baseUrl}/api/daily-result/add-to-ledger`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: admCookie, 'X-CSRF-Token': admJson.csrfToken },
      body: JSON.stringify({ agentCode: '111', marketId: 'mkt_kalyan', entryDate: drDate, cutClose: 0 }),
    });
    assert.equal(drAdd.status, 200);
    const drAddJson = await drAdd.json();
    assert.equal(drAddJson.user.balance, -3875);

    const drGet2 = await fetch(`${baseUrl}/api/daily-result?agentCode=111&marketId=mkt_kalyan&date=${drDate}&cutClose=0`, {
      headers: { Cookie: admCookie },
    });
    assert.equal(drGet2.status, 200);
    const dr2 = await drGet2.json();
    assert.equal(dr2.alreadyAdded, true);
    assert.equal(dr2.report.previousBalance, -3020);
    assert.equal(dr2.report.grandTotal, -3875);

    // Revert Daily Result ledger entry & verify All Agents Hishob
    const drAll = await fetch(`${baseUrl}/api/daily-result/all-agents?marketId=mkt_kalyan&date=${drDate}`, {
      headers: { Cookie: admCookie },
    }).then((r) => r.json());
    assert.ok(drAll.rows.some((r) => r.agentCode === '111' && r.totalPayment === 950));
    assert.ok(drAll.totals.totalPayment >= 950);

    const drRevert = await fetch(`${baseUrl}/api/daily-result/revert-ledger`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: admCookie, 'X-CSRF-Token': admJson.csrfToken },
      body: JSON.stringify({ agentCode: '111', marketId: 'mkt_kalyan', entryDate: drDate }),
    });
    assert.equal(drRevert.status, 200);
    const revJson = await revJsonOrErr(drRevert);
    assert.equal(revJson.user.balance, -2170);

    // Test Motor, Sangam, Bulk Paste, Exposure Panna Cap, Payment Delete & Market Edit
    const motorExp = engine.expandCrmEntry({ mode: 'MOTOR', numberInput: '1234', amount: 10, pannaFilter: 'SP', panSession: 'OPEN' });
    assert.equal(motorExp.items.length, 4); // C(4,3) = 4 SP pannas
    const dpMotorExp = engine.expandCrmEntry({ mode: 'MOTOR', numberInput: '12', amount: 10, pannaFilter: 'DP', panSession: 'OPEN' });
    assert.deepEqual(dpMotorExp.items.map((i) => i.number).sort(), ['112', '122']);
    const sangamExp = engine.expandCrmEntry({ mode: 'SANGAM', numberInput: '128', secondNumberInput: '4', amount: 50 });
    assert.equal(sangamExp.items[0].gameType, 'HALF_SANGAM');
    assert.equal(sangamExp.items[0].number, '128-4');

    const pasteRes = await fetch(`${baseUrl}/api/crm/bulk-paste`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: admCookie, 'X-CSRF-Token': admJson.csrfToken },
      body: JSON.stringify({
        marketId: 'mkt_time',
        agentCode: '098',
        entryDate: '2026-12-12',
        panSession: 'OPEN',
        text: '128=200, 12=50, 128-4=30',
      }),
    });
    assert.equal(pasteRes.status, 201);
    const pasteJson = await pasteRes.json();
    assert.equal(pasteJson.itemCount, 3);
    assert.equal(pasteJson.totalAmount, 280);

    const expRes = await fetch(`${baseUrl}/api/exposure?marketId=mkt_time&session=OPEN&ankCap=100&jodiCap=30&pannaCap=150`, {
      headers: { Cookie: admCookie },
    }).then((r) => r.json());
    assert.ok(expRes.exposure.cuttingSummary.pannaCuts.some((p) => p.panna === '128' && p.cutAmount === 50));
    assert.ok(expRes.exposure.cuttingSummary.jodiCuts.some((j) => j.jodi === '12' && j.cutAmount === 20));

    const payAdd = await fetch(`${baseUrl}/api/payments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: admCookie, 'X-CSRF-Token': admJson.csrfToken },
      body: JSON.stringify({ agentIdOrCode: '098', entryDate: '2026-12-12', paymentMedium: 'CASH', transactionHead: 'COLLECTION', transactionType: 'CREDIT', amount: 500 }),
    }).then((r) => r.json());
    const balAfterPay = payAdd.user.balance;
    const payDel = await fetch(`${baseUrl}/api/payments/delete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: admCookie, 'X-CSRF-Token': admJson.csrfToken },
      body: JSON.stringify({ paymentId: payAdd.payment.id }),
    }).then((r) => r.json());
    assert.equal(payDel.userBalance, engine.roundMoney(balAfterPay - 500));

    const mktUpd = await fetch(`${baseUrl}/api/markets/update`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: admCookie, 'X-CSRF-Token': admJson.csrfToken },
      body: JSON.stringify({ marketId: 'mkt_time', name: 'Time Bazar', openTime: '13:05', closeTime: '14:05' }),
    });
    assert.equal(mktUpd.status, 200);
    const mktUpdJson = await mktUpd.json();
    assert.equal(mktUpdJson.market.openTime, '13:05');
  } finally {
    server.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

async function revJsonOrErr(res) {
  return res.json();
}
