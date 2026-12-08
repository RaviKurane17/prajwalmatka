'use strict';

const crypto = require('node:crypto');
const engine = require('./matka-engine');
const security = require('./security');

function uid(prefix) {
  return `${prefix}_${crypto.randomBytes(5).toString('hex')}`;
}

function nowIso() {
  return new Date().toISOString();
}

function buildSeedData() {
  const createdAt = nowIso();
  const defaultPlayerHash = security.hashPassword('Player@123');

  const admin = {
    id: 'adm_1',
    username: 'admin',
    displayName: 'Super Admin',
    role: 'ADMIN',
    passwordHash: security.hashPassword('Admin@123'),
    tokenVersion: 1,
    updatedAt: createdAt,
  };

  const rates = { ...engine.DEFAULT_RATES };

  const config = {
    notice: 'Welcome to Matka Live! Play responsibly. Instant auto-settlement on Open & Close declaration.',
    minBet: 10,
    maxBet: 50000,
    allowRegistration: true,
    maintenanceMode: false,
    syncVersion: 1,
  };

  const markets = [
    {
      id: 'mkt_kalyan',
      name: 'Kalyan Day',
      openTime: '15:45',
      closeTime: '17:45',
      status: 'OPEN',
      bettingLocked: false,
      openPanna: null,
      openAnk: null,
      closePanna: null,
      closeAnk: null,
      jodi: null,
      updatedAt: createdAt,
    },
    {
      id: 'mkt_milan',
      name: 'Milan Day',
      openTime: '15:00',
      closeTime: '17:00',
      status: 'OPEN_DECLARED',
      bettingLocked: false,
      openPanna: '128',
      openAnk: '1',
      closePanna: null,
      closeAnk: null,
      jodi: null,
      updatedAt: createdAt,
    },
    {
      id: 'mkt_time',
      name: 'Time Bazar',
      openTime: '13:00',
      closeTime: '14:00',
      status: 'CLOSED',
      bettingLocked: true,
      openPanna: '149',
      openAnk: '4',
      closePanna: '250',
      closeAnk: '7',
      jodi: '47',
      updatedAt: createdAt,
    },
    {
      id: 'mkt_main',
      name: 'Main Bazar',
      openTime: '21:35',
      closeTime: '00:05',
      status: 'OPEN',
      bettingLocked: false,
      openPanna: null,
      openAnk: null,
      closePanna: null,
      closeAnk: null,
      jodi: null,
      updatedAt: createdAt,
    },
  ];

  const users = [
    {
      id: 'usr_ramesh',
      name: 'Ramesh Patil',
      phone: '9876543210',
      passwordHash: defaultPlayerHash,
      type: 'PLAYER',
      commissionPct: 0,
      balance: 25000,
      minBet: 10,
      maxBet: 50000,
      blocked: false,
      tokenVersion: 1,
      createdAt,
    },
    {
      id: 'usr_suresh',
      name: 'Suresh Khaiwal',
      phone: '9822011223',
      passwordHash: defaultPlayerHash,
      type: 'AGENT',
      commissionPct: 5,
      balance: 85000,
      minBet: 10,
      maxBet: 100000,
      blocked: false,
      tokenVersion: 1,
      createdAt,
    },
    {
      id: 'usr_mahesh',
      name: 'Mahesh Kumar',
      phone: '9765432109',
      passwordHash: defaultPlayerHash,
      type: 'PLAYER',
      commissionPct: 0,
      balance: 15500,
      minBet: 10,
      maxBet: 25000,
      blocked: false,
      tokenVersion: 1,
      createdAt,
    },
    {
      id: 'usr_vikram',
      name: 'Vikram Shetty',
      phone: '9911223344',
      passwordHash: defaultPlayerHash,
      type: 'AGENT',
      commissionPct: 5,
      balance: 50000,
      minBet: 10,
      maxBet: 100000,
      blocked: false,
      tokenVersion: 1,
      createdAt,
    },
  ];

  const bets = [
    { id: 'bet_101', marketId: 'mkt_kalyan', userId: 'usr_suresh', userName: 'Suresh Khaiwal', gameType: 'SINGLE', session: 'OPEN', number: '1', amount: 1200, status: 'PENDING', payout: 0, rateUsed: rates.SINGLE, createdAt, settledAt: null },
    { id: 'bet_102', marketId: 'mkt_kalyan', userId: 'usr_ramesh', userName: 'Ramesh Patil', gameType: 'SINGLE', session: 'OPEN', number: '4', amount: 1800, status: 'PENDING', payout: 0, rateUsed: rates.SINGLE, createdAt, settledAt: null },
    { id: 'bet_103', marketId: 'mkt_kalyan', userId: 'usr_mahesh', userName: 'Mahesh Kumar', gameType: 'SINGLE', session: 'OPEN', number: '7', amount: 600, status: 'PENDING', payout: 0, rateUsed: rates.SINGLE, createdAt, settledAt: null },
    { id: 'bet_104', marketId: 'mkt_kalyan', userId: 'usr_vikram', userName: 'Vikram Shetty', gameType: 'SINGLE', session: 'OPEN', number: '0', amount: 900, status: 'PENDING', payout: 0, rateUsed: rates.SINGLE, createdAt, settledAt: null },
    { id: 'bet_105', marketId: 'mkt_kalyan', userId: 'usr_suresh', userName: 'Suresh Khaiwal', gameType: 'SP', session: 'OPEN', number: '128', amount: 150, status: 'PENDING', payout: 0, rateUsed: rates.SP, createdAt, settledAt: null },
    { id: 'bet_106', marketId: 'mkt_kalyan', userId: 'usr_ramesh', userName: 'Ramesh Patil', gameType: 'DP', session: 'OPEN', number: '220', amount: 100, status: 'PENDING', payout: 0, rateUsed: rates.DP, createdAt, settledAt: null },
    { id: 'bet_107', marketId: 'mkt_kalyan', userId: 'usr_vikram', userName: 'Vikram Shetty', gameType: 'TP', session: 'OPEN', number: '777', amount: 50, status: 'PENDING', payout: 0, rateUsed: rates.TP, createdAt, settledAt: null },
    { id: 'bet_108', marketId: 'mkt_kalyan', userId: 'usr_suresh', userName: 'Suresh Khaiwal', gameType: 'JODI', session: 'FULL', number: '14', amount: 300, status: 'PENDING', payout: 0, rateUsed: rates.JODI, createdAt, settledAt: null },
    { id: 'bet_109', marketId: 'mkt_kalyan', userId: 'usr_mahesh', userName: 'Mahesh Kumar', gameType: 'JODI', session: 'FULL', number: '47', amount: 200, status: 'PENDING', payout: 0, rateUsed: rates.JODI, createdAt, settledAt: null },
    { id: 'bet_110', marketId: 'mkt_kalyan', userId: 'usr_ramesh', userName: 'Ramesh Patil', gameType: 'HALF_SANGAM', session: 'FULL', number: '128-4', amount: 50, status: 'PENDING', payout: 0, rateUsed: rates.HALF_SANGAM, createdAt, settledAt: null },

    { id: 'bet_201', marketId: 'mkt_milan', userId: 'usr_ramesh', userName: 'Ramesh Patil', gameType: 'SINGLE', session: 'OPEN', number: '1', amount: 500, status: 'WON', payout: 4750, rateUsed: rates.SINGLE, createdAt, settledAt: createdAt },
    { id: 'bet_202', marketId: 'mkt_milan', userId: 'usr_mahesh', userName: 'Mahesh Kumar', gameType: 'SINGLE', session: 'OPEN', number: '5', amount: 800, status: 'LOST', payout: 0, rateUsed: rates.SINGLE, createdAt, settledAt: createdAt },
    { id: 'bet_203', marketId: 'mkt_milan', userId: 'usr_suresh', userName: 'Suresh Khaiwal', gameType: 'SINGLE', session: 'CLOSE', number: '6', amount: 1000, status: 'PENDING', payout: 0, rateUsed: rates.SINGLE, createdAt, settledAt: null },
    { id: 'bet_204', marketId: 'mkt_milan', userId: 'usr_vikram', userName: 'Vikram Shetty', gameType: 'SP', session: 'CLOSE', number: '240', amount: 100, status: 'PENDING', payout: 0, rateUsed: rates.SP, createdAt, settledAt: null },
    { id: 'bet_205', marketId: 'mkt_milan', userId: 'usr_ramesh', userName: 'Ramesh Patil', gameType: 'JODI', session: 'FULL', number: '16', amount: 250, status: 'PENDING', payout: 0, rateUsed: rates.JODI, createdAt, settledAt: null },

    { id: 'bet_301', marketId: 'mkt_time', userId: 'usr_ramesh', userName: 'Ramesh Patil', gameType: 'SINGLE', session: 'OPEN', number: '4', amount: 1000, status: 'WON', payout: 9500, rateUsed: rates.SINGLE, createdAt, settledAt: createdAt },
    { id: 'bet_302', marketId: 'mkt_time', userId: 'usr_mahesh', userName: 'Mahesh Kumar', gameType: 'JODI', session: 'FULL', number: '47', amount: 100, status: 'WON', payout: 9500, rateUsed: rates.JODI, createdAt, settledAt: createdAt },
    { id: 'bet_303', marketId: 'mkt_time', userId: 'usr_suresh', userName: 'Suresh Khaiwal', gameType: 'SINGLE', session: 'CLOSE', number: '9', amount: 2500, status: 'LOST', payout: 0, rateUsed: rates.SINGLE, createdAt, settledAt: createdAt },
    { id: 'bet_304', marketId: 'mkt_time', userId: 'usr_vikram', userName: 'Vikram Shetty', gameType: 'SP', session: 'OPEN', number: '123', amount: 200, status: 'LOST', payout: 0, rateUsed: rates.SP, createdAt, settledAt: createdAt },
  ];

  const walletRequests = [
    {
      id: 'wreq_1',
      userId: 'usr_mahesh',
      userName: 'Mahesh Kumar',
      reqType: 'DEPOSIT',
      amount: 5000,
      reference: 'UPI-UTR-4192837465',
      status: 'PENDING',
      adminNote: '',
      createdAt,
      processedAt: null,
    },
  ];

  const ledger = [
    {
      id: 'led_1',
      userId: 'usr_ramesh',
      userName: 'Ramesh Patil',
      type: 'WIN_CREDIT',
      amount: 9500,
      balanceAfter: 25000,
      referenceId: 'bet_301',
      note: 'Time Bazar Open Single (4) Win',
      createdAt,
    },
    {
      id: 'led_2',
      userId: 'usr_suresh',
      userName: 'Suresh Khaiwal',
      type: 'DEPOSIT',
      amount: 85000,
      balanceAfter: 85000,
      referenceId: 'init',
      note: 'Opening Agent Credit Limit',
      createdAt,
    },
  ];

  const auditLogs = [
    {
      id: 'aud_1',
      actor: 'system',
      action: 'DEMO_SEED',
      details: 'Initialized Matka Live Admin & Player database.',
      createdAt,
    },
  ];

  return {
    version: 2,
    admins: [admin],
    rates,
    config,
    markets,
    users,
    bets,
    walletRequests,
    ledger,
    auditLogs,
  };
}

function sanitizeUserForClient(u) {
  return {
    id: u.id,
    name: u.name,
    phone: u.phone,
    type: u.type,
    commissionPct: Number(u.commissionPct || 0),
    balance: Number(u.balance || 0),
    minBet: Number(u.minBet ?? 10),
    maxBet: Number(u.maxBet ?? 50000),
    blocked: Boolean(u.blocked),
    createdAt: u.createdAt,
  };
}

module.exports = {
  uid,
  nowIso,
  buildSeedData,
  sanitizeUserForClient,
};
