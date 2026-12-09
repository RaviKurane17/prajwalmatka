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

function todayDateStr() {
  return new Date().toISOString().slice(0, 10);
}

function buildSeedData() {
  const createdAt = nowIso();
  const today = todayDateStr();
  const defaultPlayerHash = security.hashPassword('Player@123');

  const admins = [
    {
      id: 'adm_1',
      username: 'admin',
      displayName: 'ADMIN',
      role: 'ADMIN',
      blocked: false,
      canDeclareResult: true,
      passwordHash: security.hashPassword('Admin@123'),
      tokenVersion: 1,
      updatedAt: createdAt,
    },
    {
      id: 'adm_sidhu',
      username: 'sidhu',
      displayName: 'SIDHU',
      role: 'SUBUSER',
      blocked: false,
      canDeclareResult: false,
      passwordHash: security.hashPassword('Sidhu@123'),
      tokenVersion: 1,
      updatedAt: createdAt,
    },
  ];

  const rates = { ...engine.DEFAULT_RATES };

  const config = {
    brandName: 'PRAJWAL MATKA',
    notice: 'Welcome to Matka CRM Live! Instant settlement on Open & Close declaration.',
    minBet: 10,
    maxBet: 50000,
    allowRegistration: true,
    maintenanceMode: false,
    syncVersion: 1,
  };

  const markets = [
    {
      id: 'mkt_mumbai',
      name: 'Mumbai',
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
    {
      id: 'mkt_kalyan',
      name: 'Kalyan',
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
  ];

  const users = [
    {
      id: 'usr_mahesh_098',
      agentCode: '098',
      name: 'mahesh ramnaik',
      phone: '9765432109',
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
      id: 'usr_suresh_099',
      agentCode: '099',
      name: 'Suresh Khaiwal',
      phone: '9822011223',
      passwordHash: defaultPlayerHash,
      type: 'AGENT',
      commissionPct: 5,
      balance: 65000,
      minBet: 10,
      maxBet: 100000,
      blocked: false,
      tokenVersion: 1,
      createdAt,
    },
    {
      id: 'usr_ramesh_101',
      agentCode: '101',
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
      id: 'usr_vikram_102',
      agentCode: '102',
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

  const crmCards = [];
  const bets = [];

  function addSeedCard({ cardId, marketId, user, entryMode, session, numbers, amountPerNumber, msgNo = 'MSG #1' }) {
    const totalAmount = engine.roundMoney(numbers.length * amountPerNumber);
    crmCards.push({
      id: cardId,
      marketId,
      userId: user.id,
      agentCode: user.agentCode,
      userName: user.name,
      entryDate: today,
      msgNo,
      entryMode,
      session,
      displayNumbers: numbers.join(', '),
      amountPerNumber,
      totalAmount,
      itemCount: numbers.length,
      status: 'ACTIVE',
      createdBy: 'sidhu',
      createdAt,
    });

    for (const num of numbers) {
      let gameType = 'SINGLE';
      if (num.length === 2) gameType = 'JODI';
      else if (num.length === 3) gameType = engine.classifyPanna(num);
      bets.push({
        id: uid('bet'),
        cardId,
        marketId,
        userId: user.id,
        userName: user.name,
        gameType,
        session: gameType === 'JODI' ? 'FULL' : session,
        number: num,
        amount: amountPerNumber,
        status: 'PENDING',
        payout: 0,
        rateUsed: rates[gameType],
        createdAt,
        settledAt: null,
      });
    }
  }

  const mahesh = users[0];
  addSeedCard({ cardId: 'crd_1', marketId: 'mkt_mumbai', user: mahesh, entryMode: 'OPENPAN', session: 'OPEN', numbers: ['249', '690'], amountPerNumber: 30 });
  addSeedCard({ cardId: 'crd_2', marketId: 'mkt_mumbai', user: mahesh, entryMode: 'JODI', session: 'FULL', numbers: ['75', '78', '73', '42', '45', '46'], amountPerNumber: 30 });
  addSeedCard({ cardId: 'crd_3', marketId: 'mkt_mumbai', user: mahesh, entryMode: 'JODI', session: 'FULL', numbers: ['54', '59'], amountPerNumber: 50 });
  addSeedCard({ cardId: 'crd_4', marketId: 'mkt_mumbai', user: mahesh, entryMode: 'OPEN', session: 'OPEN', numbers: ['0', '5'], amountPerNumber: 100 });
  addSeedCard({ cardId: 'crd_5', marketId: 'mkt_mumbai', user: mahesh, entryMode: 'OPEN', session: 'OPEN', numbers: ['1', '6', '3', '8'], amountPerNumber: 150 });
  addSeedCard({ cardId: 'crd_6', marketId: 'mkt_mumbai', user: mahesh, entryMode: 'JODI', session: 'FULL', numbers: ['64'], amountPerNumber: 15 });
  addSeedCard({ cardId: 'crd_7', marketId: 'mkt_mumbai', user: mahesh, entryMode: 'JODI', session: 'FULL', numbers: ['16'], amountPerNumber: 20 });
  addSeedCard({ cardId: 'crd_8', marketId: 'mkt_mumbai', user: mahesh, entryMode: 'JODI', session: 'FULL', numbers: ['61'], amountPerNumber: 20 });

  // Also add Kalyan open bets for exposure & result demo
  const suresh = users[1];
  addSeedCard({ cardId: 'crd_9', marketId: 'mkt_kalyan', user: suresh, entryMode: 'OPEN', session: 'OPEN', numbers: ['1', '4'], amountPerNumber: 1200 });
  addSeedCard({ cardId: 'crd_10', marketId: 'mkt_kalyan', user: suresh, entryMode: 'OPENPAN', session: 'OPEN', numbers: ['128'], amountPerNumber: 150 });
  addSeedCard({ cardId: 'crd_11', marketId: 'mkt_kalyan', user: suresh, entryMode: 'JODI', session: 'FULL', numbers: ['14', '47'], amountPerNumber: 250 });

  const payments = [
    {
      id: 'pay_1',
      userId: mahesh.id,
      agentCode: mahesh.agentCode,
      agentName: mahesh.name,
      entryDate: today,
      marketId: 'mkt_mumbai',
      marketName: 'Mumbai',
      paymentMedium: 'UPI',
      transactionHead: 'COLLECTION',
      transactionType: 'CREDIT',
      amount: 10000,
      note: 'Opening UPI collection from 098 Mahesh',
      createdBy: 'sidhu',
      createdAt,
    },
  ];

  const walletRequests = [
    {
      id: 'wreq_1',
      userId: 'usr_ramesh_101',
      userName: 'Ramesh Patil',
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
      userId: mahesh.id,
      userName: mahesh.name,
      type: 'DEPOSIT',
      amount: 10000,
      balanceAfter: 85000,
      referenceId: 'pay_1',
      note: 'Opening UPI collection (Mumbai)',
      createdAt,
    },
  ];

  const auditLogs = [
    {
      id: 'aud_1',
      actor: 'system',
      action: 'DEMO_SEED',
      details: 'Initialized Matka CRM with Sub-User SIDHU, Agent 098 mahesh ramnaik, Mumbai & Kalyan markets.',
      createdAt,
    },
  ];

  const marketResults = [
    {
      id: 'mres_milan',
      marketId: 'mkt_milan',
      marketName: 'Milan Day',
      resultDate: today,
      openPanna: '128',
      openAnk: '1',
      closePanna: null,
      closeAnk: null,
      jodi: null,
      declaredBy: 'admin',
      updatedAt: createdAt,
    },
    {
      id: 'mres_time',
      marketId: 'mkt_time',
      marketName: 'Time Bazar',
      resultDate: today,
      openPanna: '149',
      openAnk: '4',
      closePanna: '250',
      closeAnk: '7',
      jodi: '47',
      declaredBy: 'admin',
      updatedAt: createdAt,
    },
  ];

  return {
    version: 4,
    admins,
    rates,
    config,
    markets,
    marketResults,
    users,
    crmCards,
    bets,
    payments,
    walletRequests,
    ledger,
    auditLogs,
  };
}

function sanitizeUserForClient(u) {
  return {
    id: u.id,
    agentCode: u.agentCode || '',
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

function sanitizeStaffForClient(a) {
  return {
    id: a.id,
    username: a.username,
    displayName: a.displayName,
    role: a.role,
    blocked: Boolean(a.blocked),
    canDeclareResult: Boolean(a.canDeclareResult),
    updatedAt: a.updatedAt,
  };
}

module.exports = {
  uid,
  nowIso,
  todayDateStr,
  buildSeedData,
  sanitizeUserForClient,
  sanitizeStaffForClient,
};
