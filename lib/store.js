'use strict';

const fs = require('node:fs');
const path = require('node:path');
const engine = require('./matka-engine');
const security = require('./security');
const { uid, nowIso, todayDateStr, buildSeedData, sanitizeUserForClient, sanitizeStaffForClient } = require('./store-common');

class JsonDataStore {
  constructor(filePath = path.join(__dirname, '..', 'data', 'db.json')) {
    this.filePath = filePath;
    this.mode = 'LOCAL_JSON';
    this.data = this.loadOrSeed();
  }

  async init() {
    return this;
  }

  loadOrSeed() {
    const dir = path.dirname(this.filePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    if (!fs.existsSync(this.filePath)) {
      const seed = buildSeedData();
      this.writeAtomic(seed);
      return seed;
    }
    try {
      const raw = fs.readFileSync(this.filePath, 'utf8');
      const parsed = JSON.parse(raw);
      if (!parsed || !Array.isArray(parsed.markets) || !Array.isArray(parsed.admins)) {
        throw new Error('Corrupt DB structure');
      }
      // Migrate v1 seed if upgrading existing db.json
      if (!parsed.config) {
        parsed.config = buildSeedData().config;
      }
      if (!Array.isArray(parsed.walletRequests)) {
        parsed.walletRequests = [];
      }
      if (!Array.isArray(parsed.crmCards)) {
        parsed.crmCards = [];
      }
      if (!Array.isArray(parsed.payments)) {
        parsed.payments = [];
      }
      if (!Array.isArray(parsed.marketResults)) {
        parsed.marketResults = [];
      }
      for (const a of parsed.admins) {
        if (!a.tokenVersion) a.tokenVersion = 1;
        if (a.blocked === undefined) a.blocked = false;
        if (a.canDeclareResult === undefined) a.canDeclareResult = a.role === 'ADMIN';
      }
      for (const m of parsed.markets) {
        if (m.bettingLocked === undefined) m.bettingLocked = m.status === 'CLOSED';
      }
      for (const u of parsed.users || []) {
        if (!u.passwordHash) u.passwordHash = security.hashPassword('Player@123');
        if (u.blocked === undefined) u.blocked = false;
        if (u.minBet === undefined) u.minBet = 10;
        if (u.maxBet === undefined) u.maxBet = 50000;
        if (!u.tokenVersion) u.tokenVersion = 1;
      }
      return parsed;
    } catch {
      const seed = buildSeedData();
      this.writeAtomic(seed);
      return seed;
    }
  }

  writeAtomic(payload) {
    const dir = path.dirname(this.filePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const tmpPath = `${this.filePath}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), 'utf8');
    fs.renameSync(tmpPath, this.filePath);
  }

  bumpSyncAndSave() {
    this.data.config.syncVersion = Number(this.data.config.syncVersion || 0) + 1;
    this.writeAtomic(this.data);
  }

  addAudit(actor, action, details) {
    this.data.auditLogs.unshift({
      id: uid('aud'),
      actor,
      action,
      details: security.sanitizeText(details, 300),
      createdAt: nowIso(),
    });
    if (this.data.auditLogs.length > 500) {
      this.data.auditLogs.length = 500;
    }
  }

  async getSyncVersion() {
    return Number(this.data.config?.syncVersion || 1);
  }

  async getPublicBootstrap() {
    return {
      dbMode: this.mode,
      syncVersion: Number(this.data.config?.syncVersion || 1),
      config: this.data.config,
      rates: this.data.rates,
      markets: this.data.markets,
    };
  }

  async resetDemoData(actor = 'admin') {
    const currentAdmins = this.data.admins;
    const fresh = buildSeedData();
    if (Array.isArray(currentAdmins) && currentAdmins.length > 0) {
      fresh.admins = currentAdmins;
    }
    this.data = fresh;
    this.addAudit(actor, 'DEMO_RESET', 'Reset demo markets, bets, players, and ledger to factory state.');
    this.bumpSyncAndSave();
    return this.getDashboardSnapshot();
  }

  async findAdmin(username) {
    const clean = String(username || '').trim().toLowerCase();
    return this.data.admins.find((a) => a.username.toLowerCase() === clean) || null;
  }

  async findAdminById(id) {
    return this.data.admins.find((a) => a.id === id) || null;
  }

  async findUserByPhone(phone) {
    const clean = String(phone || '').replace(/\D/g, '');
    return this.data.users.find((u) => u.phone === clean) || null;
  }

  async findUserById(id) {
    return this.data.users.find((u) => u.id === id) || null;
  }

  async recordAudit(actor, action, details) {
    this.addAudit(actor, action, details);
    this.bumpSyncAndSave();
  }

  async changeAdminPassword(adminId, currentPassword, newPassword) {
    const admin = this.data.admins.find((a) => a.id === adminId);
    if (!admin) throw new Error('Admin account not found.');
    if (!security.verifyPassword(currentPassword, admin.passwordHash)) {
      throw new Error('Current password is incorrect.');
    }
    if (typeof newPassword !== 'string' || newPassword.length < 8) {
      throw new Error('New password must be at least 8 characters.');
    }
    admin.passwordHash = security.hashPassword(newPassword);
    admin.tokenVersion = Number(admin.tokenVersion || 1) + 1;
    admin.updatedAt = nowIso();
    this.addAudit(admin.username, 'PASSWORD_CHANGE', 'Admin password updated securely.');
    this.bumpSyncAndSave();
    return admin;
  }

  async registerPlayer({ name, phone, password }) {
    if (!this.data.config.allowRegistration) {
      throw new Error('New player registration is currently disabled by Admin.');
    }
    const cleanName = security.sanitizeText(name, 60);
    const cleanPhone = String(phone || '').replace(/\D/g, '');
    if (cleanName.length < 2) throw new Error('Full name must be at least 2 characters.');
    if (!/^[0-9]{10,15}$/.test(cleanPhone)) throw new Error('Enter a valid 10-15 digit mobile number.');
    if (typeof password !== 'string' || password.length < 6) {
      throw new Error('Password must be at least 6 characters.');
    }
    if (this.data.users.some((u) => u.phone === cleanPhone)) {
      throw new Error('Mobile number is already registered.');
    }

    const createdAt = nowIso();
    const user = {
      id: uid('usr'),
      name: cleanName,
      phone: cleanPhone,
      passwordHash: security.hashPassword(password),
      type: 'PLAYER',
      commissionPct: 0,
      balance: 0,
      minBet: Number(this.data.config.minBet || 10),
      maxBet: Number(this.data.config.maxBet || 50000),
      blocked: false,
      tokenVersion: 1,
      createdAt,
    };
    this.data.users.push(user);
    this.addAudit(cleanPhone, 'PLAYER_REGISTER', `New player "${cleanName}" registered.`);
    this.bumpSyncAndSave();
    return sanitizeUserForClient(user);
  }

  async getPlayerSnapshot(userId) {
    const user = this.data.users.find((u) => u.id === userId);
    if (!user) throw new Error('Player account not found.');

    const marketMap = new Map(this.data.markets.map((m) => [m.id, m.name]));
    const myBets = this.data.bets
      .filter((b) => b.userId === userId)
      .slice(0, 150)
      .map((b) => ({ ...b, marketName: marketMap.get(b.marketId) || b.marketId }));

    const myRequests = this.data.walletRequests
      .filter((r) => r.userId === userId)
      .slice(0, 50);

    const myLedger = this.data.ledger
      .filter((l) => l.userId === userId)
      .slice(0, 100);

    return {
      dbMode: this.mode,
      syncVersion: Number(this.data.config.syncVersion || 1),
      user: sanitizeUserForClient(user),
      config: this.data.config,
      rates: this.data.rates,
      markets: this.data.markets,
      bets: myBets,
      walletRequests: myRequests,
      ledger: myLedger,
    };
  }

  async getDashboardSnapshot() {
    const allBets = this.data.bets;
    let totalCollection = 0;
    let totalPayout = 0;
    let pendingVolume = 0;
    let settledCount = 0;
    let pendingCount = 0;

    for (const b of allBets) {
      if (b.status === 'CANCELLED') continue;
      totalCollection = engine.roundMoney(totalCollection + b.amount);
      if (b.status === 'PENDING') {
        pendingCount += 1;
        pendingVolume = engine.roundMoney(pendingVolume + b.amount);
      } else {
        settledCount += 1;
        totalPayout = engine.roundMoney(totalPayout + (b.payout || 0));
      }
    }

    const totalPlayerBalances = this.data.users.reduce(
      (sum, u) => engine.roundMoney(sum + u.balance),
      0
    );

    const pendingWalletRequests = this.data.walletRequests.filter((r) => r.status === 'PENDING').length;

    const marketsWithStats = this.data.markets.map((m) => {
      const mBets = allBets.filter((b) => b.marketId === m.id && b.status !== 'CANCELLED');
      const collection = mBets.reduce((s, b) => engine.roundMoney(s + b.amount), 0);
      const payout = mBets.reduce((s, b) => engine.roundMoney(s + (b.payout || 0)), 0);
      const pending = mBets.filter((b) => b.status === 'PENDING').length;
      return {
        ...m,
        stats: {
          betCount: mBets.length,
          pendingCount: pending,
          collection,
          payout,
          netProfit: engine.roundMoney(collection - payout),
        },
      };
    });

    return {
      dbMode: this.mode,
      syncVersion: Number(this.data.config.syncVersion || 1),
      summary: {
        totalCollection,
        totalPayout,
        netHouseProfit: engine.roundMoney(totalCollection - totalPayout),
        pendingVolume,
        pendingCount,
        settledCount,
        totalUsers: this.data.users.length,
        blockedUsers: this.data.users.filter((u) => u.blocked).length,
        totalPlayerBalances,
        pendingWalletRequests,
      },
      config: this.data.config,
      markets: marketsWithStats,
      rates: this.data.rates,
    };
  }

  async listUsers() {
    return this.data.users.map(sanitizeUserForClient);
  }

  async listBets({ marketId = '', status = '', userId = '' } = {}) {
    let list = this.data.bets;
    if (marketId) list = list.filter((b) => b.marketId === marketId);
    if (status) list = list.filter((b) => b.status === status);
    if (userId) list = list.filter((b) => b.userId === userId);
    const marketMap = new Map(this.data.markets.map((m) => [m.id, m.name]));
    return {
      bets: list.slice(0, 300).map((b) => ({
        ...b,
        marketName: marketMap.get(b.marketId) || b.marketId,
      })),
      totalCount: list.length,
    };
  }

  async getMarketAndBets(marketId) {
    const market = this.data.markets.find((m) => m.id === marketId) || this.data.markets[0];
    if (!market) return null;
    const marketBets = this.data.bets.filter((b) => b.marketId === market.id);
    return { market, marketBets, rates: this.data.rates };
  }

  async listLedger(userId = '') {
    const list = userId
      ? this.data.ledger.filter((l) => l.userId === userId)
      : this.data.ledger;
    return list.slice(0, 200);
  }

  async listWalletRequests(status = '') {
    const list = status
      ? this.data.walletRequests.filter((r) => r.status === status)
      : this.data.walletRequests;
    return list.slice(0, 200);
  }

  async listAuditLogs() {
    return this.data.auditLogs.slice(0, 150);
  }

  async createMarket({ name, openTime, closeTime }, actor) {
    const cleanName = security.sanitizeText(name, 50);
    if (!cleanName || cleanName.length < 2) {
      throw new Error('Market name must be at least 2 characters.');
    }
    const timeRegex = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;
    if (!timeRegex.test(openTime) || !timeRegex.test(closeTime)) {
      throw new Error('Open and Close times must be in HH:MM 24-hour format.');
    }
    if (this.data.markets.some((m) => m.name.toLowerCase() === cleanName.toLowerCase())) {
      throw new Error(`Market "${cleanName}" already exists.`);
    }

    const market = {
      id: uid('mkt'),
      name: cleanName,
      openTime,
      closeTime,
      status: 'OPEN',
      bettingLocked: false,
      openPanna: null,
      openAnk: null,
      closePanna: null,
      closeAnk: null,
      jodi: null,
      updatedAt: nowIso(),
    };
    this.data.markets.push(market);
    this.addAudit(actor, 'MARKET_CREATE', `Created market "${cleanName}" (${openTime} - ${closeTime}).`);
    this.bumpSyncAndSave();
    return market;
  }

  async updateMarket({ marketId, name, openTime, closeTime }, actor) {
    const market = this.data.markets.find((m) => m.id === marketId);
    if (!market) throw new Error('Market not found.');
    const cleanName = security.sanitizeText(name, 50);
    if (!cleanName || cleanName.length < 2) {
      throw new Error('Market name must be at least 2 characters.');
    }
    const timeRegex = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;
    if (!timeRegex.test(openTime) || !timeRegex.test(closeTime)) {
      throw new Error('Open and Close times must be in HH:MM 24-hour format.');
    }
    if (this.data.markets.some((m) => m.id !== marketId && m.name.toLowerCase() === cleanName.toLowerCase())) {
      throw new Error(`Market "${cleanName}" already exists.`);
    }
    market.name = cleanName;
    market.openTime = openTime;
    market.closeTime = closeTime;
    market.updatedAt = nowIso();
    this.addAudit(actor, 'MARKET_UPDATE', `Updated market "${cleanName}" (${openTime} - ${closeTime}).`);
    this.bumpSyncAndSave();
    return market;
  }

  async setMarketHoliday(marketId, isHoliday, actor) {
    const market = this.data.markets.find((m) => m.id === marketId);
    if (!market) throw new Error('Market not found.');
    if (market.status === 'CLOSED') {
      throw new Error('Cannot mark an already settled market as Holiday.');
    }
    market.status = isHoliday ? 'HOLIDAY' : (market.openPanna ? 'OPEN_DECLARED' : 'OPEN');
    market.updatedAt = nowIso();
    this.addAudit(actor, 'MARKET_STATUS', `Set ${market.name} status to ${market.status}.`);
    this.bumpSyncAndSave();
    return market;
  }

  async toggleMarketLock(marketId, locked, actor) {
    const market = this.data.markets.find((m) => m.id === marketId);
    if (!market) throw new Error('Market not found.');
    market.bettingLocked = Boolean(locked);
    market.updatedAt = nowIso();
    this.addAudit(actor, 'MARKET_LOCK', `${market.bettingLocked ? 'Locked' : 'Unlocked'} betting for ${market.name}.`);
    this.bumpSyncAndSave();
    return market;
  }

  async createUser({ agentCode, name, phone, password, type, commissionPct, initialBalance, minBet, maxBet }, actor) {
    const cleanName = security.sanitizeText(name, 60);
    if (cleanName.length < 2) throw new Error('Player/Agent name is required.');
    const cleanPhone = String(phone || '').replace(/\D/g, '').slice(0, 15);
    if (!/^[0-9]{10,15}$/.test(cleanPhone)) {
      throw new Error('Valid 10-15 digit mobile number is required.');
    }
    if (this.data.users.some((u) => u.phone === cleanPhone)) {
      throw new Error(`Mobile ${cleanPhone} already exists.`);
    }
    const cleanCode = security.sanitizeText(agentCode || '', 20);
    if (cleanCode && this.data.users.some((u) => (u.agentCode || '').toLowerCase() === cleanCode.toLowerCase())) {
      throw new Error(`Agent code "${cleanCode}" already exists.`);
    }
    const cleanType = type === 'AGENT' ? 'AGENT' : 'PLAYER';
    const comm = cleanType === 'AGENT' ? Math.min(20, Math.max(0, Number(commissionPct || 0))) : 0;
    const balance = engine.roundMoney(Math.max(0, Number(initialBalance || 0)));
    const pass = password && String(password).length >= 6 ? String(password) : 'Player@123';

    const user = {
      id: uid('usr'),
      agentCode: cleanCode || String(100 + this.data.users.length + 1),
      name: cleanName,
      phone: cleanPhone,
      passwordHash: security.hashPassword(pass),
      type: cleanType,
      commissionPct: comm,
      balance,
      minBet: Math.max(1, Number(minBet || this.data.config.minBet || 10)),
      maxBet: Math.max(10, Number(maxBet || this.data.config.maxBet || 50000)),
      blocked: false,
      tokenVersion: 1,
      createdAt: nowIso(),
    };
    this.data.users.push(user);

    if (balance > 0) {
      this.data.ledger.unshift({
        id: uid('led'),
        userId: user.id,
        userName: user.name,
        type: 'DEPOSIT',
        amount: balance,
        balanceAfter: balance,
        referenceId: user.id,
        note: `Opening balance for ${cleanType}`,
        createdAt: nowIso(),
      });
    }

    this.addAudit(actor, 'USER_CREATE', `Added ${cleanType} "${cleanName}" (${cleanPhone}) with balance ${balance}.`);
    this.bumpSyncAndSave();
    return sanitizeUserForClient(user);
  }

  async updateUserControls({ userId, name, agentCode, blocked, minBet, maxBet, commissionPct, newPassword }, actor) {
    const user = this.data.users.find((u) => u.id === userId);
    if (!user) throw new Error('User not found.');

    const changes = [];
    if (name !== undefined && security.sanitizeText(name, 60).length >= 2) {
      user.name = security.sanitizeText(name, 60);
      changes.push(`name=${user.name}`);
    }
    if (agentCode !== undefined) {
      const cleanCode = security.sanitizeText(agentCode, 20);
      if (cleanCode && this.data.users.some((u) => u.id !== user.id && (u.agentCode || '').toLowerCase() === cleanCode.toLowerCase())) {
        throw new Error(`Agent code "${cleanCode}" is already used by another account.`);
      }
      user.agentCode = cleanCode;
      changes.push(`code=${cleanCode || '-'}`);
    }
    if (blocked !== undefined) {
      user.blocked = Boolean(blocked);
      if (user.blocked) user.tokenVersion = Number(user.tokenVersion || 1) + 1;
      changes.push(user.blocked ? 'BLOCKED' : 'UNBLOCKED');
    }
    if (minBet !== undefined && Number(minBet) >= 1) {
      user.minBet = engine.roundMoney(Number(minBet));
      changes.push(`minBet=${user.minBet}`);
    }
    if (maxBet !== undefined && Number(maxBet) >= user.minBet) {
      user.maxBet = engine.roundMoney(Number(maxBet));
      changes.push(`maxBet=${user.maxBet}`);
    }
    if (commissionPct !== undefined && user.type === 'AGENT') {
      user.commissionPct = Math.min(20, Math.max(0, Number(commissionPct)));
      changes.push(`comm=${user.commissionPct}%`);
    }
    if (newPassword && String(newPassword).trim().length > 0) {
      if (String(newPassword).length < 6) throw new Error('User password must be at least 6 characters.');
      user.passwordHash = security.hashPassword(String(newPassword));
      user.tokenVersion = Number(user.tokenVersion || 1) + 1;
      changes.push('password reset');
    }

    this.addAudit(actor, 'USER_CONTROL', `Updated ${user.name}: ${changes.join(', ')}.`);
    this.bumpSyncAndSave();
    return sanitizeUserForClient(user);
  }

  async adjustUserWallet({ userId, action, amount, note }, actor) {
    const user = this.data.users.find((u) => u.id === userId);
    if (!user) throw new Error('Player/Agent not found.');
    const cleanAmount = engine.roundMoney(Number(amount));
    if (!Number.isFinite(cleanAmount) || cleanAmount <= 0) {
      throw new Error('Amount must be greater than zero.');
    }
    const cleanAction = action === 'WITHDRAW' ? 'WITHDRAW' : 'DEPOSIT';
    if (cleanAction === 'WITHDRAW' && user.type === 'PLAYER' && user.balance < cleanAmount) {
      throw new Error(`Insufficient balance for player ${user.name}. Available: ${user.balance}`);
    }

    user.balance = cleanAction === 'DEPOSIT'
      ? engine.roundMoney(user.balance + cleanAmount)
      : engine.roundMoney(user.balance - cleanAmount);

    const ledgerEntry = {
      id: uid('led'),
      userId: user.id,
      userName: user.name,
      type: cleanAction,
      amount: cleanAction === 'DEPOSIT' ? cleanAmount : -cleanAmount,
      balanceAfter: user.balance,
      referenceId: uid('adj'),
      note: security.sanitizeText(note, 150) || `${cleanAction} by Admin`,
      createdAt: nowIso(),
    };
    this.data.ledger.unshift(ledgerEntry);
    this.addAudit(actor, `WALLET_${cleanAction}`, `${cleanAction} ${cleanAmount} for ${user.name}. New balance: ${user.balance}.`);
    this.bumpSyncAndSave();
    return { user: sanitizeUserForClient(user), ledgerEntry };
  }

  async submitWalletRequest({ userId, reqType, amount, reference }) {
    const user = this.data.users.find((u) => u.id === userId);
    if (!user) throw new Error('User not found.');
    if (user.blocked) throw new Error('Your account is blocked by Admin.');

    const cleanType = reqType === 'WITHDRAW' ? 'WITHDRAW' : 'DEPOSIT';
    const cleanAmount = engine.roundMoney(Number(amount));
    if (!Number.isFinite(cleanAmount) || cleanAmount < 10 || cleanAmount > 500000) {
      throw new Error('Request amount must be between 10 and 500,000.');
    }
    const cleanRef = security.sanitizeText(reference, 100);
    if (cleanRef.length < 3) {
      throw new Error('Please enter payment reference / UTR / UPI ID.');
    }

    // Hold funds immediately for WITHDRAW requests so user cannot double-spend
    if (cleanType === 'WITHDRAW') {
      if (user.balance < cleanAmount) {
        throw new Error(`Insufficient balance for withdrawal. Available: ${user.balance}`);
      }
      user.balance = engine.roundMoney(user.balance - cleanAmount);
      this.data.ledger.unshift({
        id: uid('led'),
        userId: user.id,
        userName: user.name,
        type: 'WITHDRAW_HOLD',
        amount: -cleanAmount,
        balanceAfter: user.balance,
        referenceId: cleanRef,
        note: `Withdrawal request hold (${cleanRef})`,
        createdAt: nowIso(),
      });
    }

    const req = {
      id: uid('wreq'),
      userId: user.id,
      userName: user.name,
      reqType: cleanType,
      amount: cleanAmount,
      reference: cleanRef,
      status: 'PENDING',
      adminNote: '',
      createdAt: nowIso(),
      processedAt: null,
    };
    this.data.walletRequests.unshift(req);
    this.addAudit(user.phone, `WREQ_${cleanType}`, `${user.name} requested ${cleanType} of ${cleanAmount} (${cleanRef}).`);
    this.bumpSyncAndSave();
    return { request: req, balance: user.balance };
  }

  async processWalletRequest({ requestId, decision, adminNote }, actor) {
    const req = this.data.walletRequests.find((r) => r.id === requestId);
    if (!req) throw new Error('Wallet request not found.');
    if (req.status !== 'PENDING') throw new Error('Request is already processed.');

    const user = this.data.users.find((u) => u.id === req.userId);
    if (!user) throw new Error('Associated user not found.');

    const approve = decision === 'APPROVE';
    const now = nowIso();
    req.status = approve ? 'APPROVED' : 'REJECTED';
    req.adminNote = security.sanitizeText(adminNote || '', 150);
    req.processedAt = now;

    if (req.reqType === 'DEPOSIT' && approve) {
      user.balance = engine.roundMoney(user.balance + req.amount);
      this.data.ledger.unshift({
        id: uid('led'),
        userId: user.id,
        userName: user.name,
        type: 'DEPOSIT',
        amount: req.amount,
        balanceAfter: user.balance,
        referenceId: req.id,
        note: `Deposit approved (${req.reference})`,
        createdAt: now,
      });
    } else if (req.reqType === 'WITHDRAW' && !approve) {
      // Refund held amount
      user.balance = engine.roundMoney(user.balance + req.amount);
      this.data.ledger.unshift({
        id: uid('led'),
        userId: user.id,
        userName: user.name,
        type: 'WITHDRAW_REFUND',
        amount: req.amount,
        balanceAfter: user.balance,
        referenceId: req.id,
        note: `Withdrawal rejected & refunded (${req.adminNote || req.reference})`,
        createdAt: now,
      });
    }

    this.addAudit(actor, `WREQ_${req.status}`, `${req.status} ${req.reqType} ${req.amount} for ${user.name}.`);
    this.bumpSyncAndSave();
    return { request: req, user: sanitizeUserForClient(user) };
  }

  async placeBets({ marketId, userId, items, enforceLimits = false, allowAfterOpen = false }, actor) {
    if (enforceLimits && this.data.config.maintenanceMode) {
      throw new Error('Matka betting is temporarily paused for maintenance.');
    }
    const market = this.data.markets.find((m) => m.id === marketId);
    if (!market) throw new Error('Market not found.');
    if (market.status === 'HOLIDAY' || (!allowAfterOpen && market.status === 'CLOSED')) {
      throw new Error(`Market "${market.name}" is currently ${market.status}.`);
    }
    if (enforceLimits && market.bettingLocked) {
      throw new Error(`Betting is currently locked for "${market.name}" by Admin.`);
    }

    const user = this.data.users.find((u) => u.id === userId);
    if (!user) throw new Error('Player/Agent not found.');
    if (user.blocked) throw new Error(`Account "${user.name}" is blocked by Admin.`);

    if (!Array.isArray(items) || items.length === 0) {
      throw new Error('At least one bet item is required.');
    }

    const normalizedItems = items.map((item) => engine.validateAndNormalizeBet(item));
    const minLimit = Math.max(Number(this.data.config.minBet || 10), Number(user.minBet || 10));
    const maxLimit = Math.min(Number(this.data.config.maxBet || 50000), Number(user.maxBet || 50000));

    for (const item of normalizedItems) {
      if (!allowAfterOpen && market.status === 'OPEN_DECLARED' && item.session !== 'CLOSE') {
        throw new Error(`Open result is declared for ${market.name}. Only CLOSE session bets are allowed.`);
      }
      if (enforceLimits) {
        if (item.amount < minLimit) {
          throw new Error(`Minimum bet amount is ${minLimit}.`);
        }
        if (item.amount > maxLimit) {
          throw new Error(`Maximum single bet amount for your account is ${maxLimit}.`);
        }
      }
    }

    const totalStake = normalizedItems.reduce(
      (sum, item) => engine.roundMoney(sum + item.amount),
      0
    );

    if (enforceLimits && user.balance < totalStake) {
      throw new Error(`Insufficient wallet balance. Required: ${totalStake}, Available: ${user.balance}`);
    }

    user.balance = engine.roundMoney(user.balance - totalStake);
    const commissionEarned = user.type === 'AGENT' && user.commissionPct > 0
      ? engine.roundMoney((totalStake * user.commissionPct) / 100)
      : 0;
    if (commissionEarned > 0) {
      user.balance = engine.roundMoney(user.balance + commissionEarned);
    }

    const createdAt = nowIso();
    const createdBets = [];

    for (const item of normalizedItems) {
      const rateUsed = Number(this.data.rates[item.gameType]);
      const bet = {
        id: uid('bet'),
        marketId: market.id,
        userId: user.id,
        userName: user.name,
        gameType: item.gameType,
        session: item.session,
        number: item.number,
        amount: item.amount,
        status: 'PENDING',
        payout: 0,
        rateUsed,
        createdAt,
        settledAt: null,
      };
      this.data.bets.unshift(bet);
      createdBets.push(bet);
    }

    this.data.ledger.unshift({
      id: uid('led'),
      userId: user.id,
      userName: user.name,
      type: 'BET_DEBIT',
      amount: -totalStake,
      balanceAfter: commissionEarned > 0
        ? engine.roundMoney(user.balance - commissionEarned)
        : user.balance,
      referenceId: createdBets[0].id,
      note: `${market.name}: ${createdBets.length} bet(s) placed`,
      createdAt,
    });

    if (commissionEarned > 0) {
      this.data.ledger.unshift({
        id: uid('led'),
        userId: user.id,
        userName: user.name,
        type: 'AGENT_COMMISSION',
        amount: commissionEarned,
        balanceAfter: user.balance,
        referenceId: createdBets[0].id,
        note: `${user.commissionPct}% Khaiwal commission on ${totalStake}`,
        createdAt,
      });
    }

    this.addAudit(actor, 'BET_PLACED', `Placed ${createdBets.length} bet(s) (${totalStake}) in ${market.name} for ${user.name}.`);
    this.bumpSyncAndSave();

    return {
      createdBets,
      totalStake,
      commissionEarned,
      userBalance: user.balance,
    };
  }

  async cancelBet(betId, actor) {
    const bet = this.data.bets.find((b) => b.id === betId);
    if (!bet) throw new Error('Bet not found.');
    if (bet.status !== 'PENDING') throw new Error('Only PENDING bets can be cancelled & refunded.');

    const user = this.data.users.find((u) => u.id === bet.userId);
    if (!user) throw new Error('Player account not found.');

    bet.status = 'CANCELLED';
    bet.settledAt = nowIso();
    user.balance = engine.roundMoney(user.balance + bet.amount);

    this.data.ledger.unshift({
      id: uid('led'),
      userId: user.id,
      userName: user.name,
      type: 'BET_REFUND',
      amount: bet.amount,
      balanceAfter: user.balance,
      referenceId: bet.id,
      note: `Admin cancelled & refunded ${bet.gameType} (${bet.number})`,
      createdAt: bet.settledAt,
    });
    this.addAudit(actor, 'BET_CANCELLED', `Cancelled & refunded bet ${bet.id} (${bet.amount}) for ${user.name}.`);
    this.bumpSyncAndSave();
    return { bet, userBalance: user.balance };
  }

  async previewMarketResult({ marketId, session, panna }) {
    const market = this.data.markets.find((m) => m.id === marketId);
    if (!market) throw new Error('Market not found.');

    const cleanSession = String(session || '').toUpperCase();
    if (cleanSession !== 'OPEN' && cleanSession !== 'CLOSE') {
      throw new Error('Session must be OPEN or CLOSE.');
    }
    if (cleanSession === 'OPEN' && market.openPanna) {
      throw new Error(`Open result (${market.openPanna}) is already declared for ${market.name}.`);
    }
    if (cleanSession === 'CLOSE' && !market.openPanna) {
      throw new Error(`Cannot declare CLOSE before OPEN result for ${market.name}.`);
    }
    if (cleanSession === 'CLOSE' && market.closePanna) {
      throw new Error(`Close result (${market.closePanna}) is already declared.`);
    }

    const candidateResult = cleanSession === 'OPEN'
      ? engine.computeMarketResultNumbers(panna, null)
      : engine.computeMarketResultNumbers(market.openPanna, panna);

    const marketBets = this.data.bets.filter((b) => b.marketId === marketId);
    const simulation = engine.simulateSettlement(
      marketBets,
      candidateResult,
      this.data.rates,
      true
    );

    return {
      market,
      session: cleanSession,
      candidateResult,
      simulation,
    };
  }

  async declareMarketResult({ marketId, session, panna }, actor) {
    const preview = await this.previewMarketResult({ marketId, session, panna });
    const { market, session: cleanSession, candidateResult, simulation } = preview;

    const settledAt = nowIso();
    const evalMap = new Map(simulation.evaluations.map((e) => [e.betId, e]));

    for (const bet of this.data.bets) {
      if (bet.marketId !== marketId || bet.status !== 'PENDING') continue;
      const ev = evalMap.get(bet.id);
      if (!ev) continue;

      bet.status = ev.status;
      bet.payout = ev.payout;
      bet.rateUsed = ev.rateUsed;
      bet.settledAt = settledAt;

      if (ev.status === 'WON' && ev.payout > 0) {
        const user = this.data.users.find((u) => u.id === bet.userId);
        if (user) {
          user.balance = engine.roundMoney(user.balance + ev.payout);
          this.data.ledger.unshift({
            id: uid('led'),
            userId: user.id,
            userName: user.name,
            type: 'WIN_CREDIT',
            amount: ev.payout,
            balanceAfter: user.balance,
            referenceId: bet.id,
            note: `${market.name} ${bet.gameType} (${bet.number}) WIN`,
            createdAt: settledAt,
          });
        }
      }
    }

    market.openPanna = candidateResult.openPanna;
    market.openAnk = candidateResult.openAnk;
    market.closePanna = candidateResult.closePanna;
    market.closeAnk = candidateResult.closeAnk;
    market.jodi = candidateResult.jodi;
    market.status = cleanSession === 'OPEN' ? 'OPEN_DECLARED' : 'CLOSED';
    if (cleanSession === 'CLOSE') market.bettingLocked = true;
    market.updatedAt = settledAt;

    this.addAudit(
      actor,
      `RESULT_${cleanSession}`,
      `Declared ${market.name} ${cleanSession}: ${candidateResult.display}. Checked ${simulation.totalChecked} bets, Winners: ${simulation.winningCount}, Payout: ${simulation.totalPayout}, Net: ${simulation.netHouseProfit}.`
    );
    this.bumpSyncAndSave();

    return {
      market,
      result: candidateResult,
      settlement: simulation,
    };
  }

  async rollbackMarketResult(marketId, actor) {
    const market = this.data.markets.find((m) => m.id === marketId);
    if (!market) throw new Error('Market not found.');
    if (!market.openPanna) throw new Error('Market has no declared result to roll back.');

    const rolledAt = nowIso();
    let reversedCount = 0;
    let reversedPayout = 0;

    for (const bet of this.data.bets) {
      if (bet.marketId !== marketId || bet.status === 'PENDING' || bet.status === 'CANCELLED') continue;
      if (bet.status === 'WON' && bet.payout > 0) {
        const user = this.data.users.find((u) => u.id === bet.userId);
        if (user) {
          user.balance = engine.roundMoney(user.balance - bet.payout);
          this.data.ledger.unshift({
            id: uid('led'),
            userId: user.id,
            userName: user.name,
            type: 'ROLLBACK_DEBIT',
            amount: -bet.payout,
            balanceAfter: user.balance,
            referenceId: bet.id,
            note: `Rollback ${market.name} result payout`,
            createdAt: rolledAt,
          });
        }
        reversedPayout = engine.roundMoney(reversedPayout + bet.payout);
      }
      bet.status = 'PENDING';
      bet.payout = 0;
      bet.settledAt = null;
      reversedCount += 1;
    }

    const prevDisplay = `${market.openPanna}-${market.jodi || (market.openAnk + 'x')}-${market.closePanna || 'xxx'}`;
    market.openPanna = null;
    market.openAnk = null;
    market.closePanna = null;
    market.closeAnk = null;
    market.jodi = null;
    market.status = 'OPEN';
    market.bettingLocked = false;
    market.updatedAt = rolledAt;

    this.addAudit(actor, 'RESULT_ROLLBACK', `Rolled back ${market.name} result (${prevDisplay}). Reverted ${reversedCount} bets.`);
    this.bumpSyncAndSave();

    return { market, reversedCount, reversedPayout };
  }

  async updateRates(newRates, actor) {
    const updated = { ...this.data.rates };
    for (const key of Object.keys(engine.DEFAULT_RATES)) {
      if (newRates[key] !== undefined) {
        const val = Number(newRates[key]);
        if (!Number.isFinite(val) || val <= 0 || val > 100000) {
          throw new Error(`Invalid rate for ${key}.`);
        }
        updated[key] = engine.roundMoney(val);
      }
    }
    this.data.rates = updated;
    this.addAudit(actor, 'RATES_UPDATE', `Updated game payout rates.`);
    this.bumpSyncAndSave();
    return this.data.rates;
  }

  async updateConfig(patch, actor) {
    const cfg = { ...this.data.config };
    if (patch.notice !== undefined) cfg.notice = security.sanitizeText(String(patch.notice), 260);
    if (patch.minBet !== undefined && Number(patch.minBet) >= 1) cfg.minBet = engine.roundMoney(Number(patch.minBet));
    if (patch.maxBet !== undefined && Number(patch.maxBet) >= cfg.minBet) cfg.maxBet = engine.roundMoney(Number(patch.maxBet));
    if (patch.allowRegistration !== undefined) cfg.allowRegistration = Boolean(patch.allowRegistration);
    if (patch.maintenanceMode !== undefined) cfg.maintenanceMode = Boolean(patch.maintenanceMode);

    this.data.config = cfg;
    this.addAudit(actor, 'CONFIG_UPDATE', 'Updated global notice / betting limits / site controls.');
    this.bumpSyncAndSave();
    return this.data.config;
  }

  // ── Staff / Sub-User Management (e.g. SIDHU) ──
  async listStaff() {
    return this.data.admins.map(sanitizeStaffForClient);
  }

  async createStaff({ username, displayName, password, role, canDeclareResult }, actor) {
    const cleanUsername = security.sanitizeText(username, 40).toLowerCase().replace(/[^a-z0-9_.-]/g, '');
    if (cleanUsername.length < 3) throw new Error('Username must be at least 3 characters (letters/numbers).');
    if (this.data.admins.some((a) => a.username.toLowerCase() === cleanUsername)) {
      throw new Error(`Staff username "${cleanUsername}" already exists.`);
    }
    const cleanDisplay = security.sanitizeText(displayName || cleanUsername.toUpperCase(), 60);
    if (typeof password !== 'string' || password.length < 6) {
      throw new Error('Password must be at least 6 characters.');
    }
    const cleanRole = role === 'ADMIN' ? 'ADMIN' : 'SUBUSER';
    const staff = {
      id: uid('adm'),
      username: cleanUsername,
      displayName: cleanDisplay,
      role: cleanRole,
      blocked: false,
      canDeclareResult: cleanRole === 'ADMIN' ? true : Boolean(canDeclareResult),
      passwordHash: security.hashPassword(password),
      tokenVersion: 1,
      updatedAt: nowIso(),
    };
    this.data.admins.push(staff);
    this.addAudit(actor, 'STAFF_CREATE', `Created ${cleanRole} "${cleanUsername}" (${cleanDisplay}).`);
    this.bumpSyncAndSave();
    return sanitizeStaffForClient(staff);
  }

  async updateStaff({ staffId, blocked, canDeclareResult, newPassword }, actor) {
    const staff = this.data.admins.find((a) => a.id === staffId);
    if (!staff) throw new Error('Staff account not found.');
    if (staff.id === 'adm_1' && blocked) {
      throw new Error('Cannot block primary Super Admin.');
    }
    const changes = [];
    if (blocked !== undefined) {
      staff.blocked = Boolean(blocked);
      if (staff.blocked) staff.tokenVersion = Number(staff.tokenVersion || 1) + 1;
      changes.push(staff.blocked ? 'BLOCKED' : 'UNBLOCKED');
    }
    if (canDeclareResult !== undefined && staff.role !== 'ADMIN') {
      staff.canDeclareResult = Boolean(canDeclareResult);
      changes.push(`canDeclareResult=${staff.canDeclareResult}`);
    }
    if (newPassword && String(newPassword).trim()) {
      if (String(newPassword).length < 6) throw new Error('Password must be at least 6 characters.');
      staff.passwordHash = security.hashPassword(String(newPassword));
      staff.tokenVersion = Number(staff.tokenVersion || 1) + 1;
      changes.push('password reset');
    }
    staff.updatedAt = nowIso();
    this.addAudit(actor, 'STAFF_UPDATE', `Updated ${staff.username}: ${changes.join(', ')}.`);
    this.bumpSyncAndSave();
    return sanitizeStaffForClient(staff);
  }

  async findAgentByCodeOrId(codeOrId) {
    const raw = String(codeOrId || '').trim();
    if (!raw) return null;
    const lower = raw.toLowerCase();
    const found = this.data.users.find(
      (u) => u.id === raw ||
        (u.agentCode && u.agentCode.toLowerCase() === lower) ||
        u.phone === raw.replace(/\D/g, '')
    );
    return found ? sanitizeUserForClient(found) : null;
  }

  // ── CRM Cards Workspace (/home) ──
  async listCrmCards({ marketId = '', userId = '', entryDate = '', msgNo = '' } = {}) {
    let cards = (this.data.crmCards || []).filter((c) => c.status !== 'DELETED');
    if (marketId) cards = cards.filter((c) => c.marketId === marketId);
    if (userId) cards = cards.filter((c) => c.userId === userId);
    if (entryDate) cards = cards.filter((c) => c.entryDate === entryDate);
    if (msgNo && msgNo !== 'ALL') cards = cards.filter((c) => c.msgNo === msgNo);

    const cardNumsMap = new Map();
    for (const b of this.data.bets) {
      if (!b.cardId || b.status === 'CANCELLED') continue;
      if (!cardNumsMap.has(b.cardId)) cardNumsMap.set(b.cardId, []);
      cardNumsMap.get(b.cardId).push(b.number);
    }

    const enrichedCards = cards.map((c) => ({
      ...c,
      fullNumbers: (c.entryMode === 'CHOKADA' || c.entryMode === 'JODI')
        ? c.displayNumbers
        : ((cardNumsMap.get(c.id) || []).join(', ') || c.displayNumbers),
    }));

    let openTotal = 0;
    let closeTotal = 0;
    for (const c of cards) {
      if (c.session === 'CLOSE') closeTotal = engine.roundMoney(closeTotal + c.totalAmount);
      else openTotal = engine.roundMoney(openTotal + c.totalAmount);
    }
    const baseMarket = this.data.markets.find((m) => m.id === marketId) || null;
    const cleanDate = entryDate || todayDateStr();
    const dateRes = baseMarket
      ? (this.data.marketResults || []).find((r) => r.marketId === baseMarket.id && r.resultDate === cleanDate)
      : null;
    const market = baseMarket && dateRes
      ? { ...baseMarket, openPanna: dateRes.openPanna, openAnk: dateRes.openAnk, closePanna: dateRes.closePanna, closeAnk: dateRes.closeAnk, jodi: dateRes.jodi }
      : (baseMarket && cleanDate !== todayDateStr()
        ? { ...baseMarket, openPanna: null, openAnk: null, closePanna: null, closeAnk: null, jodi: null }
        : baseMarket);

    const msgSet = Array.from(new Set(cards.map((c) => c.msgNo).filter((v) => v && v !== 'Null')));

    return {
      cards: enrichedCards,
      msgList: msgSet,
      totals: {
        openTotal,
        closeTotal,
        grandTotal: engine.roundMoney(openTotal + closeTotal),
      },
      market,
    };
  }

  async submitCrmCard({ marketId, userId, agentCode, entryDate, msgNo, mode, numberInput, secondNumberInput, amount, pannaFilter, panSession, allowAfterOpen = false }, actor) {
    const market = this.data.markets.find((m) => m.id === marketId);
    if (!market) throw new Error('Market not found.');
    if (market.status === 'HOLIDAY' || (!allowAfterOpen && market.status === 'CLOSED')) {
      throw new Error(`Market "${market.name}" is ${market.status}.`);
    }

    const cleanCode = String(agentCode || '').trim();
    const user = this.data.users.find((u) =>
      (userId && u.id === userId) ||
      (cleanCode && (u.agentCode || '').toLowerCase() === cleanCode.toLowerCase())
    );
    if (!user) throw new Error('Valid Agent ID / Player is required.');
    if (user.blocked) throw new Error(`Account "${user.name}" is blocked.`);

    const expanded = engine.expandCrmEntry({ mode, numberInput, secondNumberInput, amount, pannaFilter, panSession });
    const items = expanded.items;
    const cleanDate = entryDate || todayDateStr();
    const dateRes = (this.data.marketResults || []).find((r) => r.marketId === market.id && r.resultDate === cleanDate);
    const openDeclared = (dateRes && Boolean(dateRes.openPanna)) || (cleanDate === todayDateStr() && market.status === 'OPEN_DECLARED');

    if (!allowAfterOpen) {
      for (const item of items) {
        if (openDeclared && item.session !== 'CLOSE') {
          throw new Error(`Open result already declared for ${market.name}. Enter CLOSE or CLOSE PAN.`);
        }
      }
    }

    const totalAmount = items.reduce((s, i) => engine.roundMoney(s + i.amount), 0);
    // CRM runs on Khata/Udari (Baki Yene credit permitted), so balance can go negative
    user.balance = engine.roundMoney(user.balance - totalAmount);
    const createdAt = nowIso();
    const cleanMode = expanded.mode.replace('_', '');

    // Split mixed-session submissions (e.g. CYCLE with both Open No. and Close No.) into accurate OPEN & CLOSE cards
    const openGroup = items.filter((i) => i.session !== 'CLOSE');
    const closeGroup = items.filter((i) => i.session === 'CLOSE');
    const groups = [];
    if (openGroup.length && closeGroup.length) {
      groups.push({ session: openGroup[0].session === 'FULL' ? 'FULL' : 'OPEN', list: openGroup, label: openGroup.length > 6 ? `${String(numberInput).trim()} (${openGroup.length} nos)` : openGroup.map((i) => i.number).join(', ') });
      groups.push({ session: 'CLOSE', list: closeGroup, label: closeGroup.length > 6 ? `${String(secondNumberInput).trim()} (${closeGroup.length} nos)` : closeGroup.map((i) => i.number).join(', ') });
    } else {
      groups.push({ session: items[0].session === 'FULL' ? 'FULL' : items[0].session, list: items, label: expanded.displayLabel || items.map((i) => i.number).join(', ') });
    }

    let primaryCard = null;
    for (const grp of groups) {
      const cardId = uid('crd');
      const grpTotal = grp.list.reduce((s, i) => engine.roundMoney(s + i.amount), 0);
      const card = {
        id: cardId,
        marketId: market.id,
        userId: user.id,
        agentCode: user.agentCode || '',
        userName: user.name,
        entryDate: cleanDate,
        msgNo: msgNo || 'Null',
        entryMode: cleanMode,
        session: grp.session,
        displayNumbers: grp.label,
        amountPerNumber: engine.roundMoney(Number(amount)),
        totalAmount: grpTotal,
        itemCount: grp.list.length,
        status: 'ACTIVE',
        createdBy: actor,
        createdAt,
      };
      this.data.crmCards.unshift(card);
      if (!primaryCard) primaryCard = card;

      for (const item of grp.list) {
        const rateUsed = Number(this.data.rates[item.gameType]);
        this.data.bets.unshift({
          id: uid('bet'),
          cardId,
          marketId: market.id,
          userId: user.id,
          userName: user.name,
          gameType: item.gameType,
          session: item.session,
          number: item.number,
          amount: item.amount,
          status: 'PENDING',
          payout: 0,
          rateUsed,
          createdAt,
          settledAt: null,
        });
      }
    }

    this.data.ledger.unshift({
      id: uid('led'),
      userId: user.id,
      userName: user.name,
      type: 'BET_DEBIT',
      amount: -totalAmount,
      balanceAfter: user.balance,
      referenceId: primaryCard.id,
      note: `${market.name} ${cleanMode} (${items.length} nos × ${amount})`,
      createdAt,
    });
    this.addAudit(actor, 'CRM_ENTRY', `${cleanMode} [${primaryCard.displayNumbers}] ₹${amount} (${market.name}) for ${user.name}`);
    this.bumpSyncAndSave();
    return { card: primaryCard, userBalance: user.balance, syncVersion: this.data.config.syncVersion };
  }

  async editCrmCard({ cardId, numberInput, amount }, actor) {
    const card = (this.data.crmCards || []).find((c) => c.id === cardId && c.status !== 'DELETED');
    if (!card) throw new Error('Entry card not found.');
    const linkedBets = this.data.bets.filter((b) => b.cardId === cardId);
    if (linkedBets.some((b) => b.status !== 'PENDING')) {
      throw new Error('Cannot edit a card that has already been settled.');
    }

    const user = this.data.users.find((u) => u.id === card.userId);
    if (!user) throw new Error('Agent/User not found.');

    const newItems = engine.resolveEditedCardItems({
      card,
      existingBets: linkedBets,
      numberInput,
      amount,
    });

    const newTotal = newItems.reduce((s, i) => engine.roundMoney(s + i.amount), 0);
    const delta = engine.roundMoney(newTotal - card.totalAmount);

    user.balance = engine.roundMoney(user.balance - delta);
    this.data.bets = this.data.bets.filter((b) => b.cardId !== cardId);

    const now = nowIso();
    for (const item of newItems) {
      const rateUsed = Number(this.data.rates[item.gameType]);
      this.data.bets.unshift({
        id: uid('bet'),
        cardId,
        marketId: card.marketId,
        userId: user.id,
        userName: user.name,
        gameType: item.gameType,
        session: item.session,
        number: item.number,
        amount: item.amount,
        status: 'PENDING',
        payout: 0,
        rateUsed,
        createdAt: now,
        settledAt: null,
      });
    }

    card.displayNumbers = (card.entryMode === 'CHOKADA' || card.entryMode === 'JODI')
      ? (numberInput !== undefined ? String(numberInput).trim() : card.displayNumbers)
      : newItems.map((i) => i.number).join(', ');
    card.amountPerNumber = engine.roundMoney(Number(amount !== undefined ? amount : card.amountPerNumber));
    card.totalAmount = newTotal;
    card.itemCount = newItems.length;

    if (delta !== 0) {
      this.data.ledger.unshift({
        id: uid('led'),
        userId: user.id,
        userName: user.name,
        type: delta > 0 ? 'BET_DEBIT' : 'BET_REFUND',
        amount: -delta,
        balanceAfter: user.balance,
        referenceId: cardId,
        note: `Edited ${card.entryMode} card (${card.displayNumbers})`,
        createdAt: now,
      });
    }
    this.addAudit(actor, 'CRM_CARD_EDIT', `Edited card ${cardId}: [${card.displayNumbers}] ₹${card.amountPerNumber}`);
    this.bumpSyncAndSave();
    return { card, userBalance: user.balance, syncVersion: this.data.config.syncVersion };
  }

  async deleteCrmCard(cardId, actor) {
    const card = (this.data.crmCards || []).find((c) => c.id === cardId && c.status !== 'DELETED');
    if (!card) throw new Error('Entry card not found.');
    const linkedBets = this.data.bets.filter((b) => b.cardId === cardId);
    if (linkedBets.some((b) => b.status === 'WON' || b.status === 'LOST')) {
      throw new Error('Cannot delete a card whose bets are already settled.');
    }

    const user = this.data.users.find((u) => u.id === card.userId);
    let refund = 0;
    const now = nowIso();
    for (const b of linkedBets) {
      if (b.status === 'PENDING') {
        b.status = 'CANCELLED';
        b.settledAt = now;
        refund = engine.roundMoney(refund + b.amount);
      }
    }
    if (user && refund > 0) {
      user.balance = engine.roundMoney(user.balance + refund);
      this.data.ledger.unshift({
        id: uid('led'),
        userId: user.id,
        userName: user.name,
        type: 'BET_REFUND',
        amount: refund,
        balanceAfter: user.balance,
        referenceId: cardId,
        note: `Deleted ${card.entryMode} card (${card.displayNumbers})`,
        createdAt: now,
      });
    }
    card.status = 'DELETED';
    this.addAudit(actor, 'CRM_CARD_DELETE', `Deleted card ${cardId} (${card.displayNumbers}) & refunded ${refund}.`);
    this.bumpSyncAndSave();
    return { refunded: refund, userBalance: user ? user.balance : 0, syncVersion: this.data.config.syncVersion };
  }

  async deleteManyCrmCards(cardIds, actor) {
    const ids = Array.isArray(cardIds) ? Array.from(new Set(cardIds.filter(Boolean))) : [];
    if (!ids.length) throw new Error('Select at least one card to delete.');

    const now = nowIso();
    let deletedCount = 0;
    let totalRefund = 0;

    for (const cardId of ids) {
      const card = (this.data.crmCards || []).find((c) => c.id === cardId && c.status !== 'DELETED');
      if (!card) continue;
      const linkedBets = this.data.bets.filter((b) => b.cardId === cardId);
      if (linkedBets.some((b) => b.status === 'WON' || b.status === 'LOST')) {
        throw new Error(`Cannot delete settled card ${card.entryMode} (${card.displayNumbers}).`);
      }

      let refund = 0;
      for (const b of linkedBets) {
        if (b.status === 'PENDING') {
          b.status = 'CANCELLED';
          b.settledAt = now;
          refund = engine.roundMoney(refund + b.amount);
        }
      }
      const user = this.data.users.find((u) => u.id === card.userId);
      if (user && refund > 0) {
        user.balance = engine.roundMoney(user.balance + refund);
        this.data.ledger.unshift({
          id: uid('led'),
          userId: user.id,
          userName: user.name,
          type: 'BET_REFUND',
          amount: refund,
          balanceAfter: user.balance,
          referenceId: cardId,
          note: `Bulk deleted ${card.entryMode} card (${card.displayNumbers})`,
          createdAt: now,
        });
      }
      card.status = 'DELETED';
      deletedCount += 1;
      totalRefund = engine.roundMoney(totalRefund + refund);
    }

    if (deletedCount === 0) throw new Error('No eligible active cards found to delete.');
    this.addAudit(actor, 'CRM_CARDS_BULK_DELETE', `Deleted ${deletedCount} card(s) & refunded ${totalRefund}.`);
    this.bumpSyncAndSave();
    return { deletedCount, refunded: totalRefund, syncVersion: this.data.config.syncVersion };
  }

  async saveMsgBatch({ marketId, userId, entryDate }, actor) {
    const pendingCards = (this.data.crmCards || []).filter(
      (c) => c.status !== 'DELETED' &&
        (!marketId || c.marketId === marketId) &&
        (!userId || c.userId === userId) &&
        (!entryDate || c.entryDate === entryDate)
    );
    const existingNums = pendingCards
      .map((c) => {
        const m = String(c.msgNo || '').match(/(\d+)/);
        return m ? Number(m[1]) : 0;
      });
    const nextNum = (existingNums.length ? Math.max(...existingNums) : 0) + 1;
    const msgLabel = `MSG #${nextNum}`;
    let updatedCount = 0;
    for (const c of pendingCards) {
      if (!c.msgNo || c.msgNo === 'Null') {
        c.msgNo = msgLabel;
        updatedCount += 1;
      }
    }
    this.addAudit(actor, 'SAVE_MSG', `Saved ${updatedCount} entry card(s) under ${msgLabel}.`);
    this.bumpSyncAndSave();
    return { msgNo: msgLabel, updatedCount, syncVersion: this.data.config.syncVersion };
  }

  async submitCrmBulkPaste({ marketId, userId, agentCode, entryDate, msgNo, text, panSession = 'OPEN', allowAfterOpen = false }, actor) {
    const parsed = engine.parseBulkBetText(text, panSession === 'CLOSE' ? 'CLOSE' : 'OPEN');
    const market = this.data.markets.find((m) => m.id === marketId);
    if (!market) throw new Error('Market not found.');
    if (market.status === 'HOLIDAY' || (!allowAfterOpen && market.status === 'CLOSED')) {
      throw new Error(`Market "${market.name}" is ${market.status}.`);
    }
    const cleanDate = entryDate || todayDateStr();
    const dateRes = (this.data.marketResults || []).find((r) => r.marketId === market.id && r.resultDate === cleanDate);
    const openDeclared = (dateRes && Boolean(dateRes.openPanna)) || (cleanDate === todayDateStr() && market.status === 'OPEN_DECLARED');
    if (!allowAfterOpen && openDeclared && parsed.some((it) => it.session !== 'CLOSE')) {
      throw new Error(`Open result already declared for ${market.name}. Paste under CLOSE session.`);
    }

    const cleanCode = String(agentCode || '').trim();
    const user = userId
      ? this.data.users.find((u) => u.id === userId)
      : this.data.users.find((u) => u.agentCode && u.agentCode.toLowerCase() === cleanCode.toLowerCase());
    if (!user) throw new Error('Valid Agent ID / Player is required.');
    if (user.blocked) throw new Error(`Account "${user.name}" is blocked.`);

    const totalAmount = parsed.reduce((s, i) => engine.roundMoney(s + i.amount), 0);
    user.balance = engine.roundMoney(user.balance - totalAmount);

    const groupsMap = new Map();
    for (const item of parsed) {
      let entryMode = 'OPEN';
      if (item.gameType === 'SINGLE') entryMode = item.session === 'CLOSE' ? 'CLOSE' : 'OPEN';
      else if (item.gameType === 'JODI') entryMode = 'JODI';
      else if (item.gameType === 'HALF_SANGAM' || item.gameType === 'FULL_SANGAM') entryMode = 'SANGAM';
      else entryMode = item.session === 'CLOSE' ? 'CLOSEPAN' : 'OPENPAN';
      const key = `${entryMode}|${item.session}|${item.amount}`;
      if (!groupsMap.has(key)) groupsMap.set(key, { entryMode, session: item.session, amountPerNumber: item.amount, items: [] });
      groupsMap.get(key).items.push(item);
    }

    const createdAt = nowIso();
    if (!Array.isArray(this.data.crmCards)) this.data.crmCards = [];
    const createdCards = [];
    for (const grp of groupsMap.values()) {
      const cardId = uid('crd');
      const grpTotal = grp.items.reduce((s, i) => engine.roundMoney(s + i.amount), 0);
      const card = {
        id: cardId,
        marketId: market.id,
        userId: user.id,
        agentCode: user.agentCode || '',
        userName: user.name,
        entryDate: cleanDate,
        msgNo: msgNo || 'Null',
        entryMode: grp.entryMode,
        session: grp.session,
        displayNumbers: grp.items.length > 6
          ? `${grp.items.slice(0, 4).map((i) => i.number).join(', ')} (${grp.items.length} nos)`
          : grp.items.map((i) => i.number).join(', '),
        amountPerNumber: grp.amountPerNumber,
        totalAmount: grpTotal,
        itemCount: grp.items.length,
        status: 'ACTIVE',
        createdBy: actor,
        createdAt,
      };
      this.data.crmCards.unshift(card);
      createdCards.push(card);
      for (const item of grp.items) {
        const rateUsed = Number(this.data.rates[item.gameType]);
        this.data.bets.unshift({
          id: uid('bet'),
          cardId,
          marketId: market.id,
          userId: user.id,
          userName: user.name,
          gameType: item.gameType,
          session: item.session,
          number: item.number,
          amount: item.amount,
          status: 'PENDING',
          payout: 0,
          rateUsed,
          createdAt,
          settledAt: null,
        });
      }
    }

    this.data.ledger.unshift({
      id: uid('led'),
      userId: user.id,
      userName: user.name,
      type: 'BET_DEBIT',
      amount: -totalAmount,
      balanceAfter: user.balance,
      referenceId: createdCards[0].id,
      note: `${market.name} BULK PASTE (${parsed.length} nos)`,
      createdAt,
    });
    this.addAudit(actor, 'CRM_BULK_PASTE', `Pasted ${parsed.length} bets (${createdCards.length} cards, ₹${totalAmount}) in ${market.name} for ${user.name}`);
    this.bumpSyncAndSave();
    return { cardCount: createdCards.length, itemCount: parsed.length, totalAmount, userId: user.id, userBalance: user.balance, syncVersion: this.data.config.syncVersion };
  }

  // ── ADD PAYMENT (/entry-payment) ──
  async addPayment({ agentIdOrCode, entryDate, marketId, paymentMedium, transactionHead, transactionType, amount, note }, actor) {
    const cleanCode = String(agentIdOrCode || '').trim();
    const user = this.data.users.find(
      (u) => u.id === cleanCode || (u.agentCode && u.agentCode.toLowerCase() === cleanCode.toLowerCase())
    );
    if (!user) throw new Error('Valid Agent ID / Code is required.');

    const cleanAmt = engine.roundMoney(Number(amount));
    if (!Number.isFinite(cleanAmt) || cleanAmt <= 0) throw new Error('Payment amount must be greater than zero.');

    const txType = transactionType === 'DEBIT' ? 'DEBIT' : 'CREDIT';

    const market = this.data.markets.find((m) => m.id === marketId) || null;
    user.balance = txType === 'CREDIT'
      ? engine.roundMoney(user.balance + cleanAmt)
      : engine.roundMoney(user.balance - cleanAmt);

    const now = nowIso();
    const payment = {
      id: uid('pay'),
      userId: user.id,
      agentCode: user.agentCode || '',
      agentName: user.name,
      entryDate: entryDate || todayDateStr(),
      marketId: market ? market.id : null,
      marketName: market ? market.name : 'All Markets',
      paymentMedium: security.sanitizeText(paymentMedium || 'CASH', 32),
      transactionHead: security.sanitizeText(transactionHead || 'COLLECTION', 32),
      transactionType: txType,
      amount: cleanAmt,
      note: security.sanitizeText(note || '', 260),
      createdBy: actor,
      createdAt: now,
    };
    if (!Array.isArray(this.data.payments)) this.data.payments = [];
    this.data.payments.unshift(payment);

    this.data.ledger.unshift({
      id: uid('led'),
      userId: user.id,
      userName: user.name,
      type: txType === 'CREDIT' ? 'DEPOSIT' : 'WITHDRAW',
      amount: txType === 'CREDIT' ? cleanAmt : -cleanAmt,
      balanceAfter: user.balance,
      referenceId: payment.id,
      note: `${payment.paymentMedium} · ${payment.transactionHead}${payment.note ? ` — ${payment.note}` : ''}`,
      createdAt: now,
    });

    this.addAudit(actor, `PAYMENT_${txType}`, `${txType} ${cleanAmt} via ${payment.paymentMedium} (${payment.transactionHead}) for ${user.name}.`);
    this.bumpSyncAndSave();
    return { payment, user: sanitizeUserForClient(user) };
  }

  async listPayments() {
    return (this.data.payments || []).slice(0, 200);
  }

  async deletePayment({ paymentId }, actor) {
    const idx = (this.data.payments || []).findIndex((p) => p.id === paymentId);
    if (idx === -1) throw new Error('Payment record not found.');
    const removed = this.data.payments[idx];
    const user = this.data.users.find((u) => u.id === removed.userId);
    let userBalance = 0;
    if (user) {
      const delta = removed.transactionType === 'CREDIT' ? -removed.amount : removed.amount;
      user.balance = engine.roundMoney(user.balance + delta);
      userBalance = user.balance;
      this.data.ledger.unshift({
        id: uid('led'),
        userId: user.id,
        userName: user.name,
        type: 'PAYMENT_REVERT',
        amount: delta,
        balanceAfter: user.balance,
        referenceId: removed.id,
        note: `Reverted ${removed.transactionType} ${removed.paymentMedium} (${removed.amount})`,
        createdAt: nowIso(),
      });
    }
    this.data.payments.splice(idx, 1);
    this.addAudit(actor, 'PAYMENT_DELETE', `Deleted ${removed.transactionType} payment ${removed.amount} for ${removed.agentName}.`);
    this.bumpSyncAndSave();
    return { removed, userBalance, syncVersion: this.data.config.syncVersion };
  }

  async getAgentDailyResult({ agentCode, marketId, entryDate, cutClose = 0 }) {
    const cleanCode = String(agentCode || '').trim();
    const user = this.data.users.find(
      (u) => u.id === cleanCode ||
        (u.agentCode && u.agentCode.toLowerCase() === cleanCode.toLowerCase()) ||
        u.phone === cleanCode.replace(/\D/g, '')
    );
    if (!user) throw new Error('Enter a valid Agent Code (e.g. 098).');

    const market = this.data.markets.find((m) => m.id === marketId);
    if (!market) throw new Error('Select a Market.');

    const cleanDate = entryDate || todayDateStr();
    const dateRes = (this.data.marketResults || []).find(
      (r) => r.marketId === market.id && r.resultDate === cleanDate
    );
    const effectiveMarket = dateRes
      ? { ...market, openPanna: dateRes.openPanna, openAnk: dateRes.openAnk, closePanna: dateRes.closePanna, closeAnk: dateRes.closeAnk, jodi: dateRes.jodi }
      : (cleanDate === todayDateStr()
        ? market
        : { ...market, openPanna: null, openAnk: null, closePanna: null, closeAnk: null, jodi: null });

    const cardDateMap = new Map(
      (this.data.crmCards || []).map((c) => [c.id, c.entryDate])
    );

    const matchedBets = this.data.bets.filter((b) => {
      if (b.userId !== user.id || b.marketId !== market.id) return false;
      const bDate = (b.cardId && cardDateMap.get(b.cardId)) || String(b.createdAt || '').slice(0, 10);
      return bDate === cleanDate;
    });

    const matchedPayments = (this.data.payments || []).filter(
      (p) => p.userId === user.id && p.entryDate === cleanDate && (!p.marketId || p.marketId === market.id)
    );

    const refId = `daily_${market.id}_${cleanDate}`;
    const dailyEntry = this.data.ledger.find(
      (l) => l.userId === user.id && l.referenceId === refId
    );
    const alreadyAdded = Boolean(dailyEntry);
    const sheetStake = matchedBets.filter((b) => b.status !== 'CANCELLED').reduce((s, b) => engine.roundMoney(s + b.amount), 0);
    const sheetWonPaid = matchedBets.filter((b) => b.status === 'WON').reduce((s, b) => engine.roundMoney(s + (b.payout || 0)), 0);
    const postedDelta = dailyEntry ? Number(dailyEntry.amount || 0) : 0;
    const openingBalanceBeforeSheet = engine.roundMoney(user.balance - postedDelta + sheetStake - sheetWonPaid);

    const report = engine.computeAgentDailyResult({
      bets: matchedBets,
      payments: matchedPayments,
      market: effectiveMarket,
      user: { ...user, balance: openingBalanceBeforeSheet },
      entryDate: cleanDate,
      rates: this.data.rates,
      cutClose,
    });

    return {
      agent: sanitizeUserForClient(user),
      market: effectiveMarket,
      entryDate: cleanDate,
      alreadyAdded,
      report,
    };
  }

  async listMarketResults() {
    return [...(this.data.marketResults || [])].sort((a, b) =>
      String(b.resultDate).localeCompare(String(a.resultDate)) ||
      String(b.updatedAt).localeCompare(String(a.updatedAt))
    );
  }

  async previewDateResult({ marketId, resultDate, openPanna, closePanna, jodi }) {
    const market = this.data.markets.find((m) => m.id === marketId);
    if (!market) throw new Error('Select a valid Market.');
    const cleanDate = resultDate || todayDateStr();
    const cleanOpen = String(openPanna || '').trim();
    const cleanClose = String(closePanna || '').trim() || null;
    const cleanJodi = String(jodi || '').trim() || null;

    if (!cleanOpen) throw new Error('Enter 3-digit Open Panna.');
    const computed = engine.computeMarketResultNumbers(cleanOpen, cleanClose, cleanJodi);

    const cardDateMap = new Map((this.data.crmCards || []).map((c) => [c.id, c.entryDate]));
    const matchingBets = this.data.bets.filter((b) => {
      if (b.marketId !== market.id || b.status === 'CANCELLED') return false;
      const bDate = (b.cardId && cardDateMap.get(b.cardId)) || String(b.createdAt || '').slice(0, 10);
      return bDate === cleanDate;
    });

    const simulation = engine.simulateSettlement(
      matchingBets,
      { openPanna: computed.openPanna, closePanna: computed.closePanna, jodi: computed.jodi },
      this.data.rates,
      false
    );
    const display = `${computed.openPanna}/${computed.closePanna || '***'}(${computed.jodi || `${computed.openAnk}*`})`;
    return { market, resultDate: cleanDate, computed, display, simulation };
  }

  async saveDateResult({ marketId, resultDate, openPanna, closePanna, jodi }, actor) {
    const market = this.data.markets.find((m) => m.id === marketId);
    if (!market) throw new Error('Select a valid Market.');
    const cleanDate = resultDate || todayDateStr();
    const cleanOpen = String(openPanna || '').trim();
    const cleanClose = String(closePanna || '').trim() || null;
    const cleanJodi = String(jodi || '').trim() || null;

    if (!cleanOpen) throw new Error('Enter 3-digit Open Panna.');
    const computed = engine.computeMarketResultNumbers(cleanOpen, cleanClose, cleanJodi);

    if (!Array.isArray(this.data.marketResults)) this.data.marketResults = [];
    const now = nowIso();
    let entry = this.data.marketResults.find((r) => r.marketId === market.id && r.resultDate === cleanDate);
    const isUpdate = Boolean(entry);
    if (!entry) {
      entry = {
        id: uid('mres'),
        marketId: market.id,
        marketName: market.name,
        resultDate: cleanDate,
        openPanna: computed.openPanna,
        openAnk: computed.openAnk,
        closePanna: computed.closePanna,
        closeAnk: computed.closeAnk,
        jodi: computed.jodi,
        declaredBy: actor,
        updatedAt: now,
      };
      this.data.marketResults.unshift(entry);
    } else {
      entry.openPanna = computed.openPanna;
      entry.openAnk = computed.openAnk;
      entry.closePanna = computed.closePanna;
      entry.closeAnk = computed.closeAnk;
      entry.jodi = computed.jodi;
      entry.declaredBy = actor;
      entry.updatedAt = now;
    }

    if (cleanDate === todayDateStr()) {
      market.openPanna = computed.openPanna;
      market.openAnk = computed.openAnk;
      market.closePanna = computed.closePanna;
      market.closeAnk = computed.closeAnk;
      market.jodi = computed.jodi;
      market.status = computed.closePanna ? 'CLOSED' : 'OPEN_DECLARED';
      if (computed.closePanna) market.bettingLocked = true;
      market.updatedAt = now;
    }

    const cardDateMap = new Map((this.data.crmCards || []).map((c) => [c.id, c.entryDate]));

    // If correcting/updating an already declared result for this date, reverse previous settlements cleanly first
    if (isUpdate) {
      for (const bet of this.data.bets) {
        if (bet.marketId !== market.id || (bet.status !== 'WON' && bet.status !== 'LOST')) continue;
        const bDate = (bet.cardId && cardDateMap.get(bet.cardId)) || String(bet.createdAt || '').slice(0, 10);
        if (bDate !== cleanDate) continue;
        if (bet.status === 'WON' && bet.payout > 0) {
          const user = this.data.users.find((u) => u.id === bet.userId);
          if (user) {
            user.balance = engine.roundMoney(user.balance - bet.payout);
            this.data.ledger.unshift({
              id: uid('led'),
              userId: user.id,
              userName: user.name,
              type: 'ROLLBACK_DEBIT',
              amount: -bet.payout,
              balanceAfter: user.balance,
              referenceId: bet.id,
              note: `Re-settle reversal ${market.name} (${cleanDate})`,
              createdAt: now,
            });
          }
        }
        bet.status = 'PENDING';
        bet.payout = 0;
        bet.settledAt = null;
      }
    }

    // Settle matching PENDING bets for that marketId + resultDate
    const matchingPending = this.data.bets.filter((b) => {
      if (b.marketId !== market.id || b.status !== 'PENDING') return false;
      const bDate = (b.cardId && cardDateMap.get(b.cardId)) || String(b.createdAt || '').slice(0, 10);
      return bDate === cleanDate;
    });

    const simulation = engine.simulateSettlement(
      matchingPending,
      { openPanna: computed.openPanna, closePanna: computed.closePanna, jodi: computed.jodi },
      this.data.rates,
      true
    );
    const evalMap = new Map(simulation.evaluations.map((e) => [e.betId, e]));
    for (const bet of matchingPending) {
      const ev = evalMap.get(bet.id);
      if (!ev) continue;
      bet.status = ev.status;
      bet.payout = ev.payout;
      bet.rateUsed = ev.rateUsed;
      bet.settledAt = now;
      if (ev.status === 'WON' && ev.payout > 0) {
        const user = this.data.users.find((u) => u.id === bet.userId);
        if (user) {
          user.balance = engine.roundMoney(user.balance + ev.payout);
          this.data.ledger.unshift({
            id: uid('led'),
            userId: user.id,
            userName: user.name,
            type: 'WIN_CREDIT',
            amount: ev.payout,
            balanceAfter: user.balance,
            referenceId: bet.id,
            note: `${market.name} (${cleanDate}) ${bet.gameType} (${bet.number}) WIN`,
            createdAt: now,
          });
        }
      }
    }

    const display = `${computed.openPanna}/${computed.closePanna || '***'}(${computed.jodi || `${computed.openAnk}*`})`;
    this.addAudit(actor, 'DATE_RESULT_SAVE', `Saved ${market.name} [${cleanDate}]: ${display}. Settled ${simulation.totalChecked} bets, Payout ${simulation.totalPayout}.`);
    this.bumpSyncAndSave();
    return { resultEntry: entry, display, settlement: simulation };
  }

  async deleteDateResult({ marketId, resultDate }, actor) {
    const cleanDate = resultDate || todayDateStr();
    const idx = (this.data.marketResults || []).findIndex(
      (r) => r.marketId === marketId && r.resultDate === cleanDate
    );
    if (idx === -1) throw new Error('Result entry not found for that market and date.');
    const removed = this.data.marketResults[idx];
    this.data.marketResults.splice(idx, 1);

    // Reverse settled bets for that marketId + cleanDate
    const cardDateMap = new Map((this.data.crmCards || []).map((c) => [c.id, c.entryDate]));
    const now = nowIso();
    let reversedCount = 0;
    for (const bet of this.data.bets) {
      if (bet.marketId !== marketId || (bet.status !== 'WON' && bet.status !== 'LOST')) continue;
      const bDate = (bet.cardId && cardDateMap.get(bet.cardId)) || String(bet.createdAt || '').slice(0, 10);
      if (bDate !== cleanDate) continue;
      if (bet.status === 'WON' && bet.payout > 0) {
        const user = this.data.users.find((u) => u.id === bet.userId);
        if (user) {
          user.balance = engine.roundMoney(user.balance - bet.payout);
          this.data.ledger.unshift({
            id: uid('led'),
            userId: user.id,
            userName: user.name,
            type: 'ROLLBACK_DEBIT',
            amount: -bet.payout,
            balanceAfter: user.balance,
            referenceId: bet.id,
            note: `Rollback ${removed.marketName} (${cleanDate}) result`,
            createdAt: now,
          });
        }
      }
      bet.status = 'PENDING';
      bet.payout = 0;
      bet.settledAt = null;
      reversedCount += 1;
    }

    if (cleanDate === todayDateStr()) {
      const market = this.data.markets.find((m) => m.id === marketId);
      if (market) {
        market.openPanna = null;
        market.openAnk = null;
        market.closePanna = null;
        market.closeAnk = null;
        market.jodi = null;
        market.status = 'OPEN';
        market.bettingLocked = false;
        market.updatedAt = now;
      }
    }

    this.addAudit(actor, 'DATE_RESULT_DELETE', `Deleted result for ${removed.marketName} [${cleanDate}] and reverted ${reversedCount} bets.`);
    this.bumpSyncAndSave();
    return { removed, reversedCount };
  }

  async postDailyResultToLedger({ agentCode, marketId, entryDate, cutClose = 0 }, actor) {
    const res = await this.getAgentDailyResult({ agentCode, marketId, entryDate, cutClose });
    if (res.alreadyAdded) {
      throw new Error(`Daily Result for ${res.agent.name} (${res.market.name} · ${res.entryDate}) is already added to ledger.`);
    }
    const user = this.data.users.find((u) => u.id === res.agent.id);
    const refId = `daily_${res.market.id}_${res.entryDate}`;
    const netLedgerChange = engine.roundMoney(res.report.grandTotal - user.balance);
    user.balance = res.report.grandTotal;
    const ledgerEntry = {
      id: uid('led'),
      userId: user.id,
      userName: user.name,
      type: 'DAILY_HISHOB',
      amount: netLedgerChange,
      balanceAfter: user.balance,
      referenceId: refId,
      note: res.report.headerText,
      createdAt: nowIso(),
    };
    this.data.ledger.unshift(ledgerEntry);
    this.addAudit(actor, 'DAILY_ADD_LEDGER', `Added Daily Result to ledger: ${res.report.headerText} (Net ${res.report.todayNet}).`);
    this.bumpSyncAndSave();
    return { ledgerEntry, user: sanitizeUserForClient(user), report: res.report };
  }

  async revertDailyResultFromLedger({ agentCode, marketId, entryDate }, actor) {
    const cleanCode = String(agentCode || '').trim();
    const user = this.data.users.find(
      (u) => u.id === cleanCode || (u.agentCode && u.agentCode.toLowerCase() === cleanCode.toLowerCase()) || u.phone === cleanCode.replace(/\D/g, '')
    );
    if (!user) throw new Error('Agent not found.');
    const market = this.data.markets.find((m) => m.id === marketId);
    if (!market) throw new Error('Market not found.');
    const cleanDate = entryDate || todayDateStr();
    const refId = `daily_${market.id}_${cleanDate}`;
    const idx = this.data.ledger.findIndex((l) => l.userId === user.id && l.referenceId === refId);
    if (idx === -1) throw new Error('Daily Result ledger entry not found.');

    const entry = this.data.ledger[idx];
    user.balance = engine.roundMoney(user.balance - Number(entry.amount || 0));
    this.data.ledger.splice(idx, 1);
    this.addAudit(actor, 'DAILY_REVERT_LEDGER', `Reverted Daily Result ledger for ${user.name} (${market.name} · ${cleanDate}).`);
    this.bumpSyncAndSave();
    return { user: sanitizeUserForClient(user), syncVersion: this.data.config.syncVersion };
  }

  async getAllAgentsDailyResult({ marketId, entryDate, cutClose = 0 }) {
    const market = this.data.markets.find((m) => m.id === marketId);
    if (!market) throw new Error('Select a Market.');
    const cleanDate = entryDate || todayDateStr();
    const dateRes = (this.data.marketResults || []).find((r) => r.marketId === market.id && r.resultDate === cleanDate);
    const effectiveMarket = dateRes
      ? { ...market, openPanna: dateRes.openPanna, openAnk: dateRes.openAnk, closePanna: dateRes.closePanna, closeAnk: dateRes.closeAnk, jodi: dateRes.jodi }
      : (cleanDate === todayDateStr()
        ? market
        : { ...market, openPanna: null, openAnk: null, closePanna: null, closeAnk: null, jodi: null });

    const cardDateMap = new Map((this.data.crmCards || []).map((c) => [c.id, c.entryDate]));
    const activeUsers = this.data.users.filter((u) => {
      if (u.type === 'AGENT') return true;
      const hasBet = this.data.bets.some((b) => b.userId === u.id && b.marketId === market.id && ((b.cardId && cardDateMap.get(b.cardId)) || String(b.createdAt || '').slice(0, 10)) === cleanDate);
      const hasPay = (this.data.payments || []).some((p) => p.userId === u.id && p.entryDate === cleanDate && (!p.marketId || p.marketId === market.id));
      return hasBet || hasPay;
    });

    const rows = [];
    const totals = { openWork: 0, closeWork: 0, grossWork: 0, commission: 0, netAfterCommission: 0, totalPayment: 0, todayNet: 0, previousBalance: 0, grandTotal: 0 };
    const refId = `daily_${market.id}_${cleanDate}`;

    for (const user of activeUsers) {
      const matchedBets = this.data.bets.filter((b) => {
        if (b.userId !== user.id || b.marketId !== market.id) return false;
        const bDate = (b.cardId && cardDateMap.get(b.cardId)) || String(b.createdAt || '').slice(0, 10);
        return bDate === cleanDate;
      });
      const matchedPayments = (this.data.payments || []).filter(
        (p) => p.userId === user.id && p.entryDate === cleanDate && (!p.marketId || p.marketId === market.id)
      );
      const dailyEntry = this.data.ledger.find((l) => l.userId === user.id && l.referenceId === refId);
      const alreadyAdded = Boolean(dailyEntry);
      const sheetStake = matchedBets.filter((b) => b.status !== 'CANCELLED').reduce((s, b) => engine.roundMoney(s + b.amount), 0);
      const sheetWonPaid = matchedBets.filter((b) => b.status === 'WON').reduce((s, b) => engine.roundMoney(s + (b.payout || 0)), 0);
      const postedDelta = dailyEntry ? Number(dailyEntry.amount || 0) : 0;
      const openingBal = engine.roundMoney(user.balance - postedDelta + sheetStake - sheetWonPaid);

      const report = engine.computeAgentDailyResult({
        bets: matchedBets,
        payments: matchedPayments,
        market: effectiveMarket,
        user: { ...user, balance: openingBal },
        entryDate: cleanDate,
        rates: this.data.rates,
        cutClose,
      });

      rows.push({
        agentId: user.id,
        agentCode: user.agentCode || user.phone,
        agentName: user.name,
        alreadyAdded,
        ...report,
      });

      totals.openWork = engine.roundMoney(totals.openWork + report.openWork);
      totals.closeWork = engine.roundMoney(totals.closeWork + report.closeWork);
      totals.grossWork = engine.roundMoney(totals.grossWork + report.grossWork);
      totals.commission = engine.roundMoney(totals.commission + report.commission);
      totals.netAfterCommission = engine.roundMoney(totals.netAfterCommission + report.netAfterCommission);
      totals.totalPayment = engine.roundMoney(totals.totalPayment + report.totalPayment);
      totals.todayNet = engine.roundMoney(totals.todayNet + report.todayNet);
      totals.previousBalance = engine.roundMoney(totals.previousBalance + report.previousBalance);
      totals.grandTotal = engine.roundMoney(totals.grandTotal + report.grandTotal);
    }

    return { market: effectiveMarket, entryDate: cleanDate, rows, totals };
  }
}

module.exports = {
  JsonDataStore,
};
