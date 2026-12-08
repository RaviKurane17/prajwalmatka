'use strict';

const fs = require('node:fs');
const path = require('node:path');
const engine = require('./matka-engine');
const security = require('./security');
const { uid, nowIso, buildSeedData, sanitizeUserForClient } = require('./store-common');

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
      for (const a of parsed.admins) {
        if (!a.tokenVersion) a.tokenVersion = 1;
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

  async createUser({ name, phone, password, type, commissionPct, initialBalance, minBet, maxBet }, actor) {
    const cleanName = security.sanitizeText(name, 60);
    if (cleanName.length < 2) throw new Error('Player/Agent name is required.');
    const cleanPhone = String(phone || '').replace(/\D/g, '').slice(0, 15);
    if (!/^[0-9]{10,15}$/.test(cleanPhone)) {
      throw new Error('Valid 10-15 digit mobile number is required.');
    }
    if (this.data.users.some((u) => u.phone === cleanPhone)) {
      throw new Error(`Mobile ${cleanPhone} already exists.`);
    }
    const cleanType = type === 'AGENT' ? 'AGENT' : 'PLAYER';
    const comm = cleanType === 'AGENT' ? Math.min(20, Math.max(0, Number(commissionPct || 0))) : 0;
    const balance = engine.roundMoney(Math.max(0, Number(initialBalance || 0)));
    const pass = password && String(password).length >= 6 ? String(password) : 'Player@123';

    const user = {
      id: uid('usr'),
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

  async updateUserControls({ userId, blocked, minBet, maxBet, commissionPct, newPassword }, actor) {
    const user = this.data.users.find((u) => u.id === userId);
    if (!user) throw new Error('User not found.');

    const changes = [];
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
    if (cleanAction === 'WITHDRAW' && user.balance < cleanAmount) {
      throw new Error(`Insufficient balance. Available: ${user.balance}`);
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

  async placeBets({ marketId, userId, items, enforceLimits = false }, actor) {
    if (enforceLimits && this.data.config.maintenanceMode) {
      throw new Error('Matka betting is temporarily paused for maintenance.');
    }
    const market = this.data.markets.find((m) => m.id === marketId);
    if (!market) throw new Error('Market not found.');
    if (market.status === 'CLOSED' || market.status === 'HOLIDAY') {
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
      if (market.status === 'OPEN_DECLARED' && item.session !== 'CLOSE') {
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

    if (user.balance < totalStake) {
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
}

module.exports = {
  JsonDataStore,
};
