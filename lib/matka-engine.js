'use strict';

/**
 * Pure Matka Mathematical & Settlement Calculation Engine.
 * Standard Matka digit order treats '0' as highest (value 10):
 * 1 < 2 < 3 < 4 < 5 < 6 < 7 < 8 < 9 < 0
 */

const GAME_TYPES = Object.freeze({
  SINGLE: 'SINGLE',
  JODI: 'JODI',
  SP: 'SP',
  DP: 'DP',
  TP: 'TP',
  HALF_SANGAM: 'HALF_SANGAM',
  FULL_SANGAM: 'FULL_SANGAM',
});

const SESSIONS = Object.freeze({
  OPEN: 'OPEN',
  CLOSE: 'CLOSE',
  FULL: 'FULL',
});

const DEFAULT_RATES = Object.freeze({
  SINGLE: 9.5,        // 10 ka 95
  JODI: 95,           // 10 ka 950
  SP: 150,            // 10 ka 1500
  DP: 300,            // 10 ka 3000
  TP: 700,            // 10 ka 7000
  HALF_SANGAM: 1000,  // 10 ka 10000
  FULL_SANGAM: 10000, // 10 ka 100000
});

function roundMoney(value) {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

function digitWeight(ch) {
  if (typeof ch !== 'string' || !/^[0-9]$/.test(ch)) {
    throw new Error(`Invalid digit: ${ch}`);
  }
  return ch === '0' ? 10 : Number(ch);
}

function isValidThreeDigitString(str) {
  return typeof str === 'string' && /^[0-9]{3}$/.test(str);
}

function isCanonicalPanna(panna) {
  if (!isValidThreeDigitString(panna)) return false;
  const w1 = digitWeight(panna[0]);
  const w2 = digitWeight(panna[1]);
  const w3 = digitWeight(panna[2]);
  return w1 <= w2 && w2 <= w3;
}

function toCanonicalPanna(digits) {
  if (!isValidThreeDigitString(digits)) {
    throw new Error('Panna must be exactly 3 digits (0-9).');
  }
  return digits
    .split('')
    .sort((a, b) => digitWeight(a) - digitWeight(b))
    .join('');
}

function classifyPanna(panna) {
  if (!isCanonicalPanna(panna)) {
    return null;
  }
  const [a, b, c] = panna;
  if (a === b && b === c) return GAME_TYPES.TP;
  if (a === b || b === c || a === c) return GAME_TYPES.DP;
  return GAME_TYPES.SP;
}

function calculateAnk(panna) {
  if (!isValidThreeDigitString(panna)) {
    throw new Error('Panna must be 3 digits to calculate Ank.');
  }
  const sum = Number(panna[0]) + Number(panna[1]) + Number(panna[2]);
  return String(sum % 10);
}

function computeMarketResultNumbers(openPanna, closePanna = null, explicitJodi = null) {
  if (!isCanonicalPanna(openPanna)) {
    throw new Error('Open Panna must be a valid canonical 3-digit Panna (digits ordered 1..9,0).');
  }
  const openAnk = calculateAnk(openPanna);
  const openType = classifyPanna(openPanna);
  const cleanJodi = explicitJodi && /^[0-9]{2}$/.test(String(explicitJodi).trim())
    ? String(explicitJodi).trim()
    : null;

  if (!closePanna) {
    const closeAnk = cleanJodi ? cleanJodi[1] : null;
    return {
      openPanna,
      openAnk,
      openType,
      closePanna: null,
      closeAnk,
      closeType: null,
      jodi: cleanJodi,
      display: cleanJodi ? `${openPanna} - ${cleanJodi} - xxx` : `${openPanna} - ${openAnk}x - xxx`,
    };
  }

  if (!isCanonicalPanna(closePanna)) {
    throw new Error('Close Panna must be a valid canonical 3-digit Panna (digits ordered 1..9,0).');
  }
  const closeAnk = calculateAnk(closePanna);
  const closeType = classifyPanna(closePanna);
  const jodi = cleanJodi || `${openAnk}${closeAnk}`;

  return {
    openPanna,
    openAnk,
    openType,
    closePanna,
    closeAnk,
    closeType,
    jodi,
    display: `${openPanna} - ${jodi} - ${closePanna}`,
  };
}

/**
 * Generate all 220 canonical Matka Pannas (120 SP, 90 DP, 10 TP).
 */
function generateAllPannas() {
  const digits = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'];
  const all = [];
  for (let i = 0; i < digits.length; i++) {
    for (let j = i; j < digits.length; j++) {
      for (let k = j; k < digits.length; k++) {
        const panna = `${digits[i]}${digits[j]}${digits[k]}`;
        all.push({
          panna,
          ank: calculateAnk(panna),
          type: classifyPanna(panna),
        });
      }
    }
  }
  return all;
}

const ALL_PANNAS = Object.freeze(generateAllPannas());

function validateAndNormalizeBet({ gameType, session, number, amount }) {
  const cleanAmount = roundMoney(Number(amount));
  if (!Number.isFinite(cleanAmount) || cleanAmount <= 0) {
    throw new Error('Bet amount must be a positive number.');
  }
  if (cleanAmount > 10000000) {
    throw new Error('Bet amount exceeds maximum single ticket limit.');
  }

  const rawNum = String(number || '').trim();
  const normType = String(gameType || '').toUpperCase();
  let normSession = String(session || '').toUpperCase();

  switch (normType) {
    case GAME_TYPES.SINGLE: {
      if (!/^[0-9]$/.test(rawNum)) {
        throw new Error('Single Ank must be a single digit (0-9).');
      }
      if (normSession !== SESSIONS.OPEN && normSession !== SESSIONS.CLOSE) {
        throw new Error('Single Ank requires OPEN or CLOSE session.');
      }
      return { gameType: normType, session: normSession, number: rawNum, amount: cleanAmount };
    }

    case GAME_TYPES.JODI: {
      if (!/^[0-9]{2}$/.test(rawNum)) {
        throw new Error('Jodi must be a 2-digit number (00-99).');
      }
      normSession = SESSIONS.FULL;
      return { gameType: normType, session: normSession, number: rawNum, amount: cleanAmount };
    }

    case GAME_TYPES.SP:
    case GAME_TYPES.DP:
    case GAME_TYPES.TP: {
      if (!isValidThreeDigitString(rawNum)) {
        throw new Error(`${normType} must be a 3-digit Panna.`);
      }
      if (!isCanonicalPanna(rawNum)) {
        const suggested = toCanonicalPanna(rawNum);
        throw new Error(`Invalid Panna order "${rawNum}". Canonical Matka order is "${suggested}".`);
      }
      const detected = classifyPanna(rawNum);
      if (detected !== normType) {
        throw new Error(`Panna ${rawNum} is a ${detected}, not a ${normType}.`);
      }
      if (normSession !== SESSIONS.OPEN && normSession !== SESSIONS.CLOSE) {
        throw new Error(`${normType} requires OPEN or CLOSE session.`);
      }
      return { gameType: normType, session: normSession, number: rawNum, amount: cleanAmount };
    }

    case GAME_TYPES.HALF_SANGAM: {
      const parts = rawNum.split('-');
      if (parts.length !== 2) {
        throw new Error('Half Sangam format must be OpenPanna-CloseAnk (e.g. 128-4) or OpenAnk-ClosePanna (e.g. 1-257).');
      }
      const [left, right] = parts;
      const isLeftPanna = isCanonicalPanna(left) && /^[0-9]$/.test(right);
      const isRightPanna = /^[0-9]$/.test(left) && isCanonicalPanna(right);
      if (!isLeftPanna && !isRightPanna) {
        throw new Error('Half Sangam must be valid CanonicalPanna-Digit or Digit-CanonicalPanna.');
      }
      normSession = SESSIONS.FULL;
      return { gameType: normType, session: normSession, number: `${left}-${right}`, amount: cleanAmount };
    }

    case GAME_TYPES.FULL_SANGAM: {
      const parts = rawNum.split('-');
      if (parts.length !== 2 || !isCanonicalPanna(parts[0]) || !isCanonicalPanna(parts[1])) {
        throw new Error('Full Sangam format must be OpenPanna-ClosePanna (e.g. 128-257) with canonical Pannas.');
      }
      normSession = SESSIONS.FULL;
      return { gameType: normType, session: normSession, number: `${parts[0]}-${parts[1]}`, amount: cleanAmount };
    }

    default:
      throw new Error(`Unsupported game type: ${gameType}`);
  }
}

/**
 * Parse quick Khaiwal shorthand lines/comma-separated entries like:
 * "1-500, 4-500, 14-200, 128-100"
 */
function parseBulkBetText(text, defaultSession = SESSIONS.OPEN) {
  if (typeof text !== 'string' || !text.trim()) {
    throw new Error('Bulk bet input is empty.');
  }
  const tokens = text
    .split(/[\n,;]+/)
    .map((t) => t.trim())
    .filter(Boolean);

  if (tokens.length === 0) {
    throw new Error('No valid entries found.');
  }
  if (tokens.length > 200) {
    throw new Error('Maximum 200 entries allowed per bulk batch.');
  }

  const parsed = [];
  for (const token of tokens) {
    // Supported separators: 128-100, 128=100, 128:100, 128 100
    // Note: Half/Full Sangam has an internal '-' like 128-4=500 or 128-4:500
    let numPart = '';
    let amtPart = '';

    const eqMatch = token.match(/^([0-9-]+)\s*[=:]\s*([0-9]+(?:\.[0-9]{1,2})?)$/);
    const spaceMatch = token.match(/^([0-9-]+)\s+([0-9]+(?:\.[0-9]{1,2})?)$/);
    const dashMatch = token.match(/^([0-9]{1,3})-([0-9]+(?:\.[0-9]{1,2})?)$/);

    if (eqMatch) {
      numPart = eqMatch[1];
      amtPart = eqMatch[2];
    } else if (spaceMatch) {
      numPart = spaceMatch[1];
      amtPart = spaceMatch[2];
    } else if (dashMatch) {
      numPart = dashMatch[1];
      amtPart = dashMatch[2];
    } else {
      throw new Error(`Cannot parse entry "${token}". Use formats like 1-500, 14=200, 128:100, or 128-4=100.`);
    }

    let gameType;
    let session = defaultSession;
    let normalizedNumber = numPart;

    if (/^[0-9]$/.test(numPart)) {
      gameType = GAME_TYPES.SINGLE;
    } else if (/^[0-9]{2}$/.test(numPart)) {
      gameType = GAME_TYPES.JODI;
      session = SESSIONS.FULL;
    } else if (/^[0-9]{3}$/.test(numPart)) {
      normalizedNumber = toCanonicalPanna(numPart);
      gameType = classifyPanna(normalizedNumber);
    } else if (/^([0-9]{3}-[0-9]|[0-9]-[0-9]{3})$/.test(numPart)) {
      const [l, r] = numPart.split('-');
      normalizedNumber = l.length === 3 ? `${toCanonicalPanna(l)}-${r}` : `${l}-${toCanonicalPanna(r)}`;
      gameType = GAME_TYPES.HALF_SANGAM;
      session = SESSIONS.FULL;
    } else if (/^[0-9]{3}-[0-9]{3}$/.test(numPart)) {
      const [l, r] = numPart.split('-');
      normalizedNumber = `${toCanonicalPanna(l)}-${toCanonicalPanna(r)}`;
      gameType = GAME_TYPES.FULL_SANGAM;
      session = SESSIONS.FULL;
    } else {
      throw new Error(`Invalid number format "${numPart}" in "${token}".`);
    }

    parsed.push(
      validateAndNormalizeBet({
        gameType,
        session,
        number: normalizedNumber,
        amount: Number(amtPart),
      })
    );
  }

  return parsed;
}

/**
 * Determine if a single bet wins for a given market result state.
 * Returns { status: 'WON' | 'LOST' | 'PENDING', payout: number, rateUsed: number }
 */
function evaluateBet(bet, result, rates = DEFAULT_RATES) {
  const rate = Number(rates[bet.gameType] ?? DEFAULT_RATES[bet.gameType]);
  if (!result || !result.openPanna) {
    return { status: 'PENDING', payout: 0, rateUsed: rate };
  }

  const openAnk = calculateAnk(result.openPanna);
  const hasClose = Boolean(result.closePanna);
  const hasExplicitJodi = Boolean(result.jodi && /^[0-9]{2}$/.test(String(result.jodi)));
  const closeAnk = hasClose ? calculateAnk(result.closePanna) : (hasExplicitJodi ? String(result.jodi)[1] : null);
  const jodi = hasExplicitJodi ? String(result.jodi) : (hasClose ? `${openAnk}${closeAnk}` : null);

  // OPEN session bets settle as soon as Open Panna is declared
  if (bet.session === SESSIONS.OPEN) {
    let won = false;
    if (bet.gameType === GAME_TYPES.SINGLE) {
      won = bet.number === openAnk;
    } else if (
      bet.gameType === GAME_TYPES.SP ||
      bet.gameType === GAME_TYPES.DP ||
      bet.gameType === GAME_TYPES.TP
    ) {
      won = bet.number === result.openPanna;
    }
    return {
      status: won ? 'WON' : 'LOST',
      payout: won ? roundMoney(bet.amount * rate) : 0,
      rateUsed: rate,
    };
  }

  // CLOSE & FULL session bets wait for Close Panna (except JODI when explicit Jodi is declared)
  if (!hasClose) {
    if (bet.session === SESSIONS.FULL && bet.gameType === GAME_TYPES.JODI && jodi) {
      const jWon = bet.number === jodi;
      return {
        status: jWon ? 'WON' : 'LOST',
        payout: jWon ? roundMoney(bet.amount * rate) : 0,
        rateUsed: rate,
      };
    }
    return { status: 'PENDING', payout: 0, rateUsed: rate };
  }

  let won = false;
  if (bet.session === SESSIONS.CLOSE) {
    if (bet.gameType === GAME_TYPES.SINGLE) {
      won = bet.number === closeAnk;
    } else if (
      bet.gameType === GAME_TYPES.SP ||
      bet.gameType === GAME_TYPES.DP ||
      bet.gameType === GAME_TYPES.TP
    ) {
      won = bet.number === result.closePanna;
    }
  } else if (bet.session === SESSIONS.FULL) {
    if (bet.gameType === GAME_TYPES.JODI) {
      won = bet.number === jodi;
    } else if (bet.gameType === GAME_TYPES.HALF_SANGAM) {
      const expectedA = `${result.openPanna}-${closeAnk}`;
      const expectedB = `${openAnk}-${result.closePanna}`;
      won = bet.number === expectedA || bet.number === expectedB;
    } else if (bet.gameType === GAME_TYPES.FULL_SANGAM) {
      won = bet.number === `${result.openPanna}-${result.closePanna}`;
    }
  }

  return {
    status: won ? 'WON' : 'LOST',
    payout: won ? roundMoney(bet.amount * rate) : 0,
    rateUsed: rate,
  };
}

/**
 * Preview settlement impact before admin commits Open or Close result.
 */
function simulateSettlement(bets, candidateResult, rates = DEFAULT_RATES, onlyPending = true) {
  let totalChecked = 0;
  let totalCollection = 0;
  let totalPayout = 0;
  const winners = [];
  const evaluations = [];

  for (const bet of bets) {
    if (onlyPending && bet.status !== 'PENDING') {
      continue;
    }
    const evalRes = evaluateBet(bet, candidateResult, rates);
    if (evalRes.status === 'PENDING') {
      continue;
    }
    totalChecked += 1;
    totalCollection = roundMoney(totalCollection + bet.amount);
    totalPayout = roundMoney(totalPayout + evalRes.payout);
    evaluations.push({ betId: bet.id, userId: bet.userId, ...evalRes });
    if (evalRes.status === 'WON') {
      winners.push({
        betId: bet.id,
        userId: bet.userId,
        userName: bet.userName || bet.userId,
        gameType: bet.gameType,
        session: bet.session,
        number: bet.number,
        amount: bet.amount,
        rate: evalRes.rateUsed,
        payout: evalRes.payout,
      });
    }
  }

  return {
    totalChecked,
    winningCount: winners.length,
    losingCount: totalChecked - winners.length,
    totalCollection,
    totalPayout,
    netHouseProfit: roundMoney(totalCollection - totalPayout),
    winners,
    evaluations,
  };
}

/**
 * Live Load / Exposure / Profit-Loss & Khaiwal Cutting Calculator for a Market.
 * Computes:
 * 1. Single Ank load (0-9) for OPEN or CLOSE session
 * 2. Jodi 10x10 load (00-99)
 * 3. Panna load + Combined Outcome Simulator (Ank payout + Panna payout if Panna X opens/closes)
 * 4. Auto-Cutting (pass-on) recommendations given a max risk cap per Ank / Jodi
 */
function calculateMarketExposure(bets, options = {}) {
  const session = options.session === SESSIONS.CLOSE ? SESSIONS.CLOSE : SESSIONS.OPEN;
  const rates = options.rates || DEFAULT_RATES;
  const ankRetentionCap = Number(options.ankCap ?? 0);
  const jodiRetentionCap = Number(options.jodiCap ?? 0);
  const pannaRetentionCap = Number(options.pannaCap ?? 0);

  const pendingBets = bets.filter((b) => b.status === 'PENDING');

  // 1. Single Ank buckets (0-9) for selected session
  const singleAnkStake = Array(10).fill(0);
  let totalSingleCollection = 0;

  // 2. Panna buckets for selected session
  const pannaStakeMap = new Map();
  let totalPannaCollection = 0;

  // 3. Jodi buckets (00-99)
  const jodiStakeMap = new Map();
  let totalJodiCollection = 0;

  // 4. Sangam collections
  let totalSangamCollection = 0;
  const sangamBets = [];

  for (const bet of pendingBets) {
    if (bet.session === session) {
      if (bet.gameType === GAME_TYPES.SINGLE) {
        const idx = Number(bet.number);
        singleAnkStake[idx] = roundMoney(singleAnkStake[idx] + bet.amount);
        totalSingleCollection = roundMoney(totalSingleCollection + bet.amount);
      } else if (
        bet.gameType === GAME_TYPES.SP ||
        bet.gameType === GAME_TYPES.DP ||
        bet.gameType === GAME_TYPES.TP
      ) {
        const prev = pannaStakeMap.get(bet.number) || { amount: 0, type: bet.gameType };
        prev.amount = roundMoney(prev.amount + bet.amount);
        pannaStakeMap.set(bet.number, prev);
        totalPannaCollection = roundMoney(totalPannaCollection + bet.amount);
      }
    } else if (bet.gameType === GAME_TYPES.JODI) {
      const prev = jodiStakeMap.get(bet.number) || 0;
      jodiStakeMap.set(bet.number, roundMoney(prev + bet.amount));
      totalJodiCollection = roundMoney(totalJodiCollection + bet.amount);
    } else if (
      bet.gameType === GAME_TYPES.HALF_SANGAM ||
      bet.gameType === GAME_TYPES.FULL_SANGAM
    ) {
      totalSangamCollection = roundMoney(totalSangamCollection + bet.amount);
      sangamBets.push(bet);
    }
  }

  const sessionCollection = roundMoney(totalSingleCollection + totalPannaCollection);

  // Build Single Ank Load & Profit/Loss Table
  const ankAnalysis = [];
  for (let d = 0; d <= 9; d++) {
    const stake = singleAnkStake[d];
    const payout = roundMoney(stake * rates.SINGLE);
    const netProfitSingleOnly = roundMoney(totalSingleCollection - payout);
    const cutAmount = ankRetentionCap > 0 && stake > ankRetentionCap
      ? roundMoney(stake - ankRetentionCap)
      : 0;
    const retainedStake = roundMoney(stake - cutAmount);
    ankAnalysis.push({
      digit: String(d),
      stake,
      potentialPayout: payout,
      netProfitSingleOnly,
      cutAmount,
      retainedStake,
      riskLevel: netProfitSingleOnly < 0 ? 'DANGER' : stake === 0 ? 'SAFE' : 'NORMAL',
    });
  }

  // Build Jodi Matrix (00-99)
  const jodiAnalysis = [];
  for (let n = 0; n < 100; n++) {
    const code = String(n).padStart(2, '0');
    const stake = jodiStakeMap.get(code) || 0;
    const payout = roundMoney(stake * rates.JODI);
    const netProfit = roundMoney(totalJodiCollection - payout);
    const cutAmount = jodiRetentionCap > 0 && stake > jodiRetentionCap
      ? roundMoney(stake - jodiRetentionCap)
      : 0;
    jodiAnalysis.push({
      jodi: code,
      stake,
      potentialPayout: payout,
      netProfit,
      cutAmount,
      riskLevel: stake > 0 && netProfit < 0 ? 'DANGER' : stake > 0 ? 'ACTIVE' : 'EMPTY',
    });
  }

  // Combined 220 Panna Outcome Simulator for selected session:
  // If Panna P opens (or closes), house pays BOTH Single Ank(P) AND Panna(P).
  const pannaOutcomes = ALL_PANNAS.map((entry) => {
    const ankIdx = Number(entry.ank);
    const ankStake = singleAnkStake[ankIdx];
    const ankPayout = roundMoney(ankStake * rates.SINGLE);

    const pInfo = pannaStakeMap.get(entry.panna);
    const pannaStake = pInfo ? pInfo.amount : 0;
    const pannaRate = rates[entry.type];
    const pannaPayout = roundMoney(pannaStake * pannaRate);

    const totalPayout = roundMoney(ankPayout + pannaPayout);
    const netProfit = roundMoney(sessionCollection - totalPayout);
    const cutAmount = pannaRetentionCap > 0 && pannaStake > pannaRetentionCap
      ? roundMoney(pannaStake - pannaRetentionCap)
      : 0;

    return {
      panna: entry.panna,
      ank: entry.ank,
      type: entry.type,
      ankStake,
      pannaStake,
      cutAmount,
      retainedStake: roundMoney(pannaStake - cutAmount),
      ankPayout,
      pannaPayout,
      totalPayout,
      netProfit,
    };
  });

  // Sort staked pannas & top risk / safest outcomes
  const stakedPannas = pannaOutcomes
    .filter((p) => p.pannaStake > 0)
    .sort((a, b) => b.totalPayout - a.totalPayout);

  const highestRiskOutcomes = [...pannaOutcomes]
    .sort((a, b) => a.netProfit - b.netProfit)
    .slice(0, 15);

  const safestOutcomes = [...pannaOutcomes]
    .sort((a, b) => b.netProfit - a.netProfit)
    .slice(0, 15);

  const maxSessionLossOutcome = highestRiskOutcomes[0] || null;
  const ankCuts = ankAnalysis.filter((a) => a.cutAmount > 0);
  const jodiCuts = jodiAnalysis.filter((j) => j.cutAmount > 0);
  const pannaCuts = stakedPannas.filter((p) => p.cutAmount > 0);

  return {
    session,
    totals: {
      totalSingleCollection,
      totalPannaCollection,
      sessionCollection,
      totalJodiCollection,
      totalSangamCollection,
      grandPendingCollection: roundMoney(sessionCollection + totalJodiCollection + totalSangamCollection),
    },
    ankAnalysis,
    jodiAnalysis,
    stakedPannas,
    highestRiskOutcomes,
    safestOutcomes,
    maxSessionLossOutcome,
    cuttingSummary: {
      ankCuts,
      jodiCuts,
      pannaCuts,
      totalCutAmount: roundMoney(
        ankCuts.reduce((s, a) => s + a.cutAmount, 0) +
        jodiCuts.reduce((s, j) => s + j.cutAmount, 0) +
        pannaCuts.reduce((s, p) => s + p.cutAmount, 0)
      ),
    },
    sangamCount: sangamBets.length,
  };
}

/**
 * CRM Entry Mode Generators (Chokada, Cycle, Cut, Running Pan, Saral/Ulta Pan, Beriz, Farak, SP/DP/TP)
 */
function uniquePush(set, val) {
  if (!set.includes(val)) set.push(val);
}

function getChokadaPannas(digitsStr) {
  const clean = String(digitsStr || '').replace(/\D/g, '');
  if (clean.length < 4 || clean.length > 7) {
    throw new Error('CHOKADA requires 4 to 7 digits (e.g. 1234).');
  }
  const chars = clean.split('');
  const out = [];
  for (let i = 0; i < chars.length; i++) {
    for (let j = i + 1; j < chars.length; j++) {
      for (let k = j + 1; k < chars.length; k++) {
        uniquePush(out, toCanonicalPanna(`${chars[i]}${chars[j]}${chars[k]}`));
      }
    }
  }
  return out;
}

function getCyclePannas(twoDigits) {
  const clean = String(twoDigits || '').replace(/\D/g, '');
  if (!/^[0-9]{2}$/.test(clean)) {
    throw new Error('CYCLE requires a 2-digit pair (e.g. 12).');
  }
  const out = [];
  for (let d = 0; d <= 9; d++) {
    uniquePush(out, toCanonicalPanna(`${clean[0]}${clean[1]}${d}`));
  }
  return out;
}

function getMultiDigitCyclePannas(digitsStr) {
  const clean = String(digitsStr || '').replace(/\D/g, '');
  if (clean.length < 2 || clean.length > 9) {
    throw new Error('CYCLE requires 2 to 9 digits (e.g. 12 or 123456789).');
  }
  const chars = clean.split('');
  const out = [];
  for (let i = 0; i < chars.length; i++) {
    for (let j = i + 1; j < chars.length; j++) {
      for (const p of getCyclePannas(`${chars[i]}${chars[j]}`)) {
        uniquePush(out, p);
      }
    }
  }
  return out;
}

function cutDigit(d) {
  return String((Number(d) + 5) % 10);
}

function getCutPannas(panna) {
  const clean = String(panna || '').replace(/\D/g, '');
  if (!/^[0-9]{3}$/.test(clean)) {
    throw new Error('CUT requires a 3-digit Panna (e.g. 123).');
  }
  const opts = clean.split('').map((d) => [d, cutDigit(d)]);
  const out = [];
  for (const a of opts[0]) {
    for (const b of opts[1]) {
      for (const c of opts[2]) {
        uniquePush(out, toCanonicalPanna(`${a}${b}${c}`));
      }
    }
  }
  return out;
}

function getRunningPannas(input, secondInput = '') {
  const clean = String(input || '').trim().toUpperCase();
  const clean2 = String(secondInput || '').trim();

  if (clean2) {
    if (!/^[0-9]{3}$/.test(clean) || !/^[0-9]{3}$/.test(clean2)) {
      throw new Error('RUNNING PAN requires two 3-digit Pannas (small to bigger).');
    }
    const startPanna = toCanonicalPanna(clean);
    const endPanna = toCanonicalPanna(clean2);
    const idx1 = ALL_PANNAS.findIndex((p) => p.panna === startPanna);
    const idx2 = ALL_PANNAS.findIndex((p) => p.panna === endPanna);
    if (idx1 === -1 || idx2 === -1) {
      throw new Error('Invalid Panna range.');
    }
    if (idx1 > idx2) {
      throw new Error(`Number 2 (${endPanna}) must be bigger than or equal to Number 1 (${startPanna}) in Matka order (1..9,0).`);
    }
    return ALL_PANNAS.slice(idx1, idx2 + 1).map((p) => p.panna);
  }

  const rangeMatch = clean.match(/^([0-9]{3})\s*-\s*([0-9]{3})$/);
  if (rangeMatch) {
    return getRunningPannas(rangeMatch[1], rangeMatch[2]);
  }

  if (!clean || clean === 'ALL') {
    return ['123', '234', '345', '456', '567', '678', '789', '890'];
  }
  if (/^[0-9]$/.test(clean)) {
    const start = Number(clean);
    const d1 = String(start % 10);
    const d2 = String((start + 1) % 10);
    const d3 = String((start + 2) % 10);
    return [toCanonicalPanna(`${d1}${d2}${d3}`)];
  }
  if (/^[0-9]{3}$/.test(clean)) {
    return [toCanonicalPanna(clean)];
  }
  throw new Error('RUNNING PAN requires two 3-digit Pannas (small to bigger), a starting digit, or ALL.');
}

function getBerizJodis(digit) {
  if (!/^[0-9]$/.test(String(digit))) {
    throw new Error('BERIZ requires a single digit (0-9).');
  }
  const target = Number(digit);
  const out = [];
  for (let a = 0; a <= 9; a++) {
    const b = (target - a + 10) % 10;
    out.push(`${a}${b}`);
  }
  return out;
}

function getFarakJodis(digit) {
  if (!/^[0-9]$/.test(String(digit))) {
    throw new Error('FARAK requires a single digit (0-9).');
  }
  const diff = Number(digit);
  const out = [];
  for (let a = 0; a <= 9; a++) {
    const b = (a + diff) % 10;
    out.push(`${a}${b}`);
  }
  return out;
}

function getMotorPannas(digitsStr, pannaType = 'SP') {
  const clean = Array.from(new Set(String(digitsStr || '').replace(/\D/g, '').split('')));
  const typeFilter = ['SP', 'DP', 'TP'].includes(String(pannaType).toUpperCase())
    ? String(pannaType).toUpperCase()
    : 'SP';
  const minLen = typeFilter === 'SP' ? 3 : typeFilter === 'DP' ? 2 : 1;
  if (clean.length < minLen || clean.length > 10) {
    throw new Error(`${typeFilter} MOTOR requires ${minLen} to 10 unique digits.`);
  }
  const out = [];
  if (typeFilter === 'SP') {
    for (let i = 0; i < clean.length; i++) {
      for (let j = i + 1; j < clean.length; j++) {
        for (let k = j + 1; k < clean.length; k++) {
          uniquePush(out, toCanonicalPanna(`${clean[i]}${clean[j]}${clean[k]}`));
        }
      }
    }
  } else if (typeFilter === 'DP') {
    for (let i = 0; i < clean.length; i++) {
      for (let j = 0; j < clean.length; j++) {
        if (i === j) continue;
        uniquePush(out, toCanonicalPanna(`${clean[i]}${clean[i]}${clean[j]}`));
      }
    }
  } else if (typeFilter === 'TP') {
    for (const d of clean) {
      uniquePush(out, `${d}${d}${d}`);
    }
  }
  if (!out.length) throw new Error(`No ${typeFilter} Pannas can be formed from "${clean.join('')}".`);
  return out;
}

function getPannasByAnkAndType(ankDigit, pannaType) {
  if (!/^[0-9]$/.test(String(ankDigit))) {
    throw new Error('Ank must be a single digit (0-9).');
  }
  return ALL_PANNAS
    .filter((p) => p.ank === String(ankDigit) && (!pannaType || p.type === pannaType))
    .map((p) => p.panna);
}

/**
 * Expand any of the 13 Matka CRM entry modes into normalized bet items.
 * Modes: OPEN, CLOSE, JODI, CHOKADA, CYCLE, CUT, RUNNING_PAN, SARAL_PAN, ULTA_PAN,
 *        BERIZ, FARAK, OPEN_PAN, CLOSE_PAN
 */
function expandCrmEntry({ mode, numberInput, secondNumberInput = '', amount, pannaFilter = '', panSession = 'OPEN' }) {
  const cleanAmount = roundMoney(Number(amount));
  if (!Number.isFinite(cleanAmount) || cleanAmount <= 0) {
    throw new Error('Enter a positive amount per number.');
  }

  const m = String(mode || 'OPEN').toUpperCase().replace(/\s+/g, '_');
  const rawTokens = String(numberInput || '')
    .split(/[\s,;]+/)
    .map((t) => t.trim())
    .filter(Boolean);

  const items = [];
  const pSession = panSession === 'CLOSE' ? SESSIONS.CLOSE : SESSIONS.OPEN;

  if (m === 'GUNULE') {
    if (!rawTokens.length) throw new Error('Enter number(s) for GUNULE.');
    for (const tok of rawTokens) {
      const mulMatch = tok.match(/^([0-9]+)[*xX/]([0-9]+)$/);
      if (mulMatch) {
        const leftDigits = mulMatch[1].split('');
        const rightDigits = mulMatch[2].split('');
        for (const l of leftDigits) {
          for (const r of rightDigits) {
            items.push(validateAndNormalizeBet({ gameType: GAME_TYPES.JODI, session: SESSIONS.FULL, number: `${l}${r}`, amount: cleanAmount }));
          }
        }
      } else if (/^[0-9]$/.test(tok)) {
        items.push(validateAndNormalizeBet({ gameType: GAME_TYPES.SINGLE, session: pSession, number: tok, amount: cleanAmount }));
      } else if (/^[0-9]{2}$/.test(tok)) {
        items.push(validateAndNormalizeBet({ gameType: GAME_TYPES.JODI, session: SESSIONS.FULL, number: tok, amount: cleanAmount }));
      } else if (/^[0-9]{3}$/.test(tok)) {
        const canon = toCanonicalPanna(tok);
        items.push(validateAndNormalizeBet({ gameType: classifyPanna(canon), session: pSession, number: canon, amount: cleanAmount }));
      } else {
        throw new Error(`Invalid GUNULE number "${tok}". Use 1-3 digit numbers or 12*34.`);
      }
    }
    const dedup = [];
    const seen = new Set();
    for (const it of items) {
      const key = `${it.gameType}|${it.session}|${it.number}`;
      if (!seen.has(key)) {
        seen.add(key);
        dedup.push(it);
      }
    }
    return {
      mode: m,
      items: dedup,
      displayLabel: dedup.length > 6 ? `${rawTokens.join(', ')} (${dedup.length} nos)` : dedup.map((i) => i.number).join(', '),
    };
  }

  if (m === 'OPEN' || m === 'CLOSE') {
    if (!rawTokens.length) throw new Error(`Enter 0-9 digit(s) for ${m}.`);
    const sess = m === 'OPEN' ? SESSIONS.OPEN : SESSIONS.CLOSE;
    for (const tok of rawTokens) {
      if (!/^[0-9]$/.test(tok)) throw new Error(`Invalid digit "${tok}" for ${m} (use 0-9).`);
      items.push(validateAndNormalizeBet({ gameType: GAME_TYPES.SINGLE, session: sess, number: tok, amount: cleanAmount }));
    }
    return { mode: m, items };
  }

  if (m === 'JODI') {
    if (!rawTokens.length) throw new Error('Enter 2-digit number(s) (00-99) for JODI.');
    const jodiTotal = roundMoney(cleanAmount * 4);
    for (const tok of rawTokens) {
      if (!/^[0-9]{2}$/.test(tok)) throw new Error(`Invalid Jodi "${tok}" (use 00-99).`);
      items.push(validateAndNormalizeBet({ gameType: GAME_TYPES.JODI, session: SESSIONS.FULL, number: tok, amount: jodiTotal }));
    }
    return { mode: m, items, displayLabel: rawTokens.join(', ') };
  }

  if (m === 'BERIZ' || m === 'FARAK') {
    if (!rawTokens.length) throw new Error(`Enter digit (0-9) for ${m}.`);
    const expanded = [];
    for (const tok of rawTokens) {
      const list = m === 'BERIZ' ? getBerizJodis(tok) : getFarakJodis(tok);
      for (const j of list) uniquePush(expanded, j);
    }
    for (const j of expanded) {
      items.push(validateAndNormalizeBet({ gameType: GAME_TYPES.JODI, session: SESSIONS.FULL, number: j, amount: cleanAmount }));
    }
    return { mode: m, items, displayLabel: `${rawTokens.join(', ')} (${items.length} nos)` };
  }

  if (m === 'OPEN_PAN' || m === 'CLOSE_PAN' || m === 'SARAL_PAN' || m === 'ULTA_PAN') {
    const sess = m === 'CLOSE_PAN' ? SESSIONS.CLOSE : pSession;
    const filter = ['SP', 'DP', 'TP'].includes(String(pannaFilter).toUpperCase())
      ? String(pannaFilter).toUpperCase()
      : '';

    if (!rawTokens.length) throw new Error(`Enter number(s) for ${m.replace('_', ' ')}.`);
    const expandedPannas = [];
    for (const tok of rawTokens) {
      if (/^[0-9]$/.test(tok) && filter) {
        for (const p of getPannasByAnkAndType(tok, filter)) uniquePush(expandedPannas, p);
      } else if (/^[0-9]{4,7}$/.test(tok) && (m === 'SARAL_PAN' || m === 'ULTA_PAN')) {
        for (const p of getChokadaPannas(tok)) {
          const cls = classifyPanna(p);
          if (filter ? cls === filter : (m === 'ULTA_PAN' || cls === GAME_TYPES.SP)) {
            uniquePush(expandedPannas, p);
          }
        }
      } else if (/^[0-9]{3}$/.test(tok)) {
        const ordered = m === 'ULTA_PAN' ? tok.split('').reverse().join('') : tok;
        const canon = toCanonicalPanna(ordered);
        const cls = classifyPanna(canon);
        if (filter && cls !== filter) {
          throw new Error(`Panna ${canon} is ${cls}, not ${filter}.`);
        }
        uniquePush(expandedPannas, canon);
      } else {
        throw new Error(`Invalid input "${tok}" for ${m.replace('_', ' ')}. Enter 3-digit Panna(s)${filter ? ` or single Ank for ${filter}` : ''}.`);
      }
    }
    for (const p of expandedPannas) {
      items.push(validateAndNormalizeBet({ gameType: classifyPanna(p), session: sess, number: p, amount: cleanAmount }));
    }
    const displayLabel = items.length > 6 ? `${rawTokens.join(', ')} (${items.length} nos)` : items.map((i) => i.number).join(', ');
    return { mode: m, items, displayLabel };
  }

  if (m === 'CHOKADA') {
    const tokens = rawTokens;
    if (!tokens.length) throw new Error('Enter 2-digit or 4-digit number(s) for CHOKADA.');
    for (const tok of tokens) {
      let pannas;
      if (/^[0-9]{2}$/.test(tok)) {
        pannas = getCyclePannas(tok);
      } else if (/^[0-9]{4,7}$/.test(tok)) {
        pannas = getChokadaPannas(tok);
      } else {
        throw new Error(`Invalid CHOKADA number "${tok}". Use 2-digit pair (e.g. 25, 49) or 4-digit group (e.g. 1234).`);
      }
      // Each CHOKADA entry adds 4x the entered amount (e.g. 20 -> 80 in OPEN/CLOSE)
      const tokenTotal = roundMoney(cleanAmount * 4);
      const k = pannas.length;
      const baseAmt = roundMoney(tokenTotal / k);
      let assigned = 0;
      for (let i = 0; i < k; i++) {
        const p = pannas[i];
        const sliceAmt = i === k - 1 ? roundMoney(tokenTotal - assigned) : baseAmt;
        assigned = roundMoney(assigned + sliceAmt);
        if (sliceAmt > 0) {
          items.push(validateAndNormalizeBet({ gameType: classifyPanna(p), session: pSession, number: p, amount: sliceAmt }));
        }
      }
    }
    return { mode: m, items, displayLabel: tokens.join(', ') };
  }

  if (m === 'CYCLE' || m === 'CUT' || m === 'RUNNING_PAN') {
    if (m === 'CYCLE' && String(secondNumberInput || '').trim()) {
      const openList = [];
      const closeList = [];
      for (const tok of rawTokens) {
        for (const p of getMultiDigitCyclePannas(tok)) uniquePush(openList, p);
      }
      const closeTokens = String(secondNumberInput).split(/[\s,;]+/).map((t) => t.trim()).filter(Boolean);
      for (const tok of closeTokens) {
        for (const p of getMultiDigitCyclePannas(tok)) uniquePush(closeList, p);
      }
      for (const p of openList) {
        items.push(validateAndNormalizeBet({ gameType: classifyPanna(p), session: SESSIONS.OPEN, number: p, amount: cleanAmount }));
      }
      for (const p of closeList) {
        items.push(validateAndNormalizeBet({ gameType: classifyPanna(p), session: SESSIONS.CLOSE, number: p, amount: cleanAmount }));
      }
      const labelParts = [];
      if (rawTokens.length) labelParts.push(`O:${rawTokens.join(',')}`);
      if (closeTokens.length) labelParts.push(`C:${closeTokens.join(',')}`);
      return { mode: m, items, displayLabel: `${labelParts.join(' ')} (${items.length} nos)` };
    }
    if (m === 'RUNNING_PAN' && String(secondNumberInput || '').trim()) {
      const rangeList = getRunningPannas(numberInput, secondNumberInput);
      const filter = ['SP', 'DP', 'TP'].includes(String(pannaFilter).toUpperCase())
        ? String(pannaFilter).toUpperCase()
        : '';
      const filtered = filter ? rangeList.filter((p) => classifyPanna(p) === filter) : rangeList;
      if (!filtered.length) throw new Error('No Pannas matched the selected filter in this range.');
      for (const p of filtered) {
        items.push(validateAndNormalizeBet({ gameType: classifyPanna(p), session: pSession, number: p, amount: cleanAmount }));
      }
      const p1 = toCanonicalPanna(String(numberInput).trim());
      const p2 = toCanonicalPanna(String(secondNumberInput).trim());
      return { mode: m, items, displayLabel: `${p1} - ${p2}` };
    }
    const tokens = rawTokens.length ? rawTokens : (m === 'RUNNING_PAN' ? ['ALL'] : []);
    if (!tokens.length) throw new Error(`Enter number(s) for ${m.replace('_', ' ')}.`);
    const expandedPannas = [];
    for (const tok of tokens) {
      const list = m === 'CYCLE'
        ? getMultiDigitCyclePannas(tok)
        : m === 'CUT'
          ? getCutPannas(tok)
          : getRunningPannas(tok);
      for (const p of list) uniquePush(expandedPannas, p);
    }
    for (const p of expandedPannas) {
      items.push(validateAndNormalizeBet({ gameType: classifyPanna(p), session: pSession, number: p, amount: cleanAmount }));
    }
    const displayLabel = items.length > 6 ? `${tokens.join(', ')} (${items.length} nos)` : items.map((i) => i.number).join(', ');
    return { mode: m, items, displayLabel };
  }

  if (m === 'MOTOR') {
    if (!rawTokens.length) throw new Error('Enter 3 to 10 digits for MOTOR (e.g. 12345).');
    const motorType = ['SP', 'DP', 'TP'].includes(String(pannaFilter).toUpperCase())
      ? String(pannaFilter).toUpperCase()
      : 'SP';
    const expandedPannas = [];
    for (const tok of rawTokens) {
      for (const p of getMotorPannas(tok, motorType)) uniquePush(expandedPannas, p);
    }
    for (const p of expandedPannas) {
      items.push(validateAndNormalizeBet({ gameType: classifyPanna(p), session: pSession, number: p, amount: cleanAmount }));
    }
    return { mode: m, items, displayLabel: `${motorType}:${rawTokens.join(',')} (${items.length} nos)` };
  }

  if (m === 'SANGAM') {
    const num2Trim = String(secondNumberInput || '').trim();
    const pairs = num2Trim && rawTokens.length <= 1
      ? [`${rawTokens[0] || ''}-${num2Trim}`]
      : rawTokens;
    if (!pairs.length || pairs.some((p) => !p.includes('-'))) {
      throw new Error('Enter Half Sangam (e.g. 128-4 or 4-128) or Full Sangam (128-589).');
    }
    for (const pair of pairs) {
      const cleanPair = pair.replace(/\s+/g, '');
      if (/^([0-9]{3}-[0-9]|[0-9]-[0-9]{3})$/.test(cleanPair)) {
        const [l, r] = cleanPair.split('-');
        const norm = l.length === 3 ? `${toCanonicalPanna(l)}-${r}` : `${l}-${toCanonicalPanna(r)}`;
        items.push(validateAndNormalizeBet({ gameType: GAME_TYPES.HALF_SANGAM, session: SESSIONS.FULL, number: norm, amount: cleanAmount }));
      } else if (/^[0-9]{3}-[0-9]{3}$/.test(cleanPair)) {
        const [l, r] = cleanPair.split('-');
        const norm = `${toCanonicalPanna(l)}-${toCanonicalPanna(r)}`;
        items.push(validateAndNormalizeBet({ gameType: GAME_TYPES.FULL_SANGAM, session: SESSIONS.FULL, number: norm, amount: cleanAmount }));
      } else {
        throw new Error(`Invalid Sangam "${pair}". Use 128-4 (Half) or 128-589 (Full).`);
      }
    }
    return { mode: m, items, displayLabel: items.map((i) => i.number).join(', ') };
  }

  throw new Error(`Unsupported CRM mode: ${mode}`);
}

function resolveEditedCardItems({ card, existingBets, numberInput, amount }) {
  const newAmt = roundMoney(Number(amount !== undefined ? amount : card.amountPerNumber));
  if (!Number.isFinite(newAmt) || newAmt <= 0) {
    throw new Error('Amount must be a positive number.');
  }

  const trimmedInput = numberInput !== undefined ? String(numberInput).trim() : '';
  if (card.entryMode === 'CHOKADA' || card.entryMode === 'JODI') {
    const numSource = trimmedInput || card.displayNumbers;
    return expandCrmEntry({
      mode: card.entryMode,
      numberInput: numSource,
      amount: newAmt,
      panSession: card.session === 'CLOSE' ? 'CLOSE' : 'OPEN',
    }).items;
  }

  if (numberInput === undefined || trimmedInput === String(card.displayNumbers || '').trim()) {
    return existingBets.map((b) =>
      validateAndNormalizeBet({
        gameType: b.gameType,
        session: b.session,
        number: b.number,
        amount: newAmt,
      })
    );
  }

  const modeMap = {
    OPENPAN: 'OPEN_PAN',
    CLOSEPAN: 'CLOSE_PAN',
    RUNNINGPAN: 'RUNNING_PAN',
    SARALPAN: 'SARAL_PAN',
    ULTAPAN: 'ULTA_PAN',
  };
  let mode = modeMap[card.entryMode] || card.entryMode;
  const rangeMatch = trimmedInput.match(/^([0-9]{3})\s*-\s*([0-9]{3})$/);
  if (mode === 'RUNNING_PAN' && rangeMatch) {
    return expandCrmEntry({
      mode: 'RUNNING_PAN',
      numberInput: rangeMatch[1],
      secondNumberInput: rangeMatch[2],
      amount: newAmt,
      panSession: card.session === 'CLOSE' ? 'CLOSE' : 'OPEN',
    }).items;
  }

  const tokens = trimmedInput.split(/[\s,;]+/).map((t) => t.trim()).filter(Boolean);

  if (['CHOKADA', 'CYCLE', 'CUT', 'RUNNING_PAN', 'SARAL_PAN', 'ULTA_PAN'].includes(mode) && tokens.length > 0 && tokens.every((t) => /^[0-9]{3}$/.test(t))) {
    mode = card.session === 'CLOSE' ? 'CLOSE_PAN' : 'OPEN_PAN';
  } else if (['BERIZ', 'FARAK'].includes(mode) && tokens.length > 0 && tokens.every((t) => /^[0-9]{2}$/.test(t))) {
    mode = 'JODI';
  }

  return expandCrmEntry({
    mode,
    numberInput: trimmedInput,
    amount: newAmt,
    panSession: card.session === 'CLOSE' ? 'CLOSE' : 'OPEN',
  }).items;
}

/**
 * Compute Agent Daily Result Hishob (Khata) matching the 3-table CRM report:
 * - Left: पेमेंट (Winning breakdown by game category + total payout)
 * - Middle: एकूण (ओपन काम, क्लोज काम, एकूण, कट क्लोज, कमीशन, एकूण, पेमेंट, येणे/देणे, मागील पेमेंट, एकूण येणे)
 * - Right: इतर पेमेंट (Other payments / cash / UPI on that date & market)
 */
function computeAgentDailyResult({
  bets = [],
  payments = [],
  market,
  user,
  entryDate,
  rates = DEFAULT_RATES,
  cutClose: cutCloseInput = 0,
}) {
  let openWork = 0;
  let closeWork = 0;

  const winBuckets = new Map([
    ['OPEN_SINGLE', { key: 'OPEN_SINGLE', label: 'ओपन', winningStake: 0, payout: 0 }],
    ['OPEN_PAN', { key: 'OPEN_PAN', label: 'ओपन पान', winningStake: 0, payout: 0 }],
    ['JODI', { key: 'JODI', label: 'जोडी', winningStake: 0, payout: 0 }],
    ['CLOSE_SINGLE', { key: 'CLOSE_SINGLE', label: 'क्लोज', winningStake: 0, payout: 0 }],
    ['CLOSE_PAN', { key: 'CLOSE_PAN', label: 'क्लोज पान', winningStake: 0, payout: 0 }],
    ['SANGAM', { key: 'SANGAM', label: 'संगम', winningStake: 0, payout: 0 }],
  ]);

  const resultState = market && market.openPanna
    ? { openPanna: market.openPanna, closePanna: market.closePanna || null, jodi: market.jodi || null }
    : null;

  for (const b of bets) {
    if (b.status === 'CANCELLED') continue;
    const amt = Number(b.amount || 0);
    if (b.session === SESSIONS.OPEN) {
      openWork = roundMoney(openWork + amt);
    } else {
      closeWork = roundMoney(closeWork + amt);
    }

    let wonPayout = 0;
    if (b.status === 'WON') {
      wonPayout = Number(b.payout || 0);
    } else if (b.status === 'PENDING' && resultState) {
      const ev = evaluateBet(b, resultState, rates);
      if (ev.status === 'WON') wonPayout = ev.payout;
    }

    if (wonPayout > 0) {
      let bucketKey = 'SANGAM';
      if (b.gameType === GAME_TYPES.SINGLE) {
        bucketKey = b.session === SESSIONS.CLOSE ? 'CLOSE_SINGLE' : 'OPEN_SINGLE';
      } else if (b.gameType === GAME_TYPES.SP || b.gameType === GAME_TYPES.DP || b.gameType === GAME_TYPES.TP) {
        bucketKey = b.session === SESSIONS.CLOSE ? 'CLOSE_PAN' : 'OPEN_PAN';
      } else if (b.gameType === GAME_TYPES.JODI) {
        bucketKey = 'JODI';
      }
      const bucket = winBuckets.get(bucketKey);
      bucket.winningStake = roundMoney(bucket.winningStake + amt);
      bucket.payout = roundMoney(bucket.payout + wonPayout);
    }
  }

  const paymentRows = Array.from(winBuckets.values()).filter((r) => r.payout > 0);
  const totalPayment = paymentRows.reduce((s, r) => roundMoney(s + r.payout), 0);

  const grossWork = roundMoney(openWork + closeWork);
  const cutClose = roundMoney(Math.max(0, Number(cutCloseInput || 0)));
  const workAfterCut = roundMoney(Math.max(0, grossWork - cutClose));
  const commissionPct = Number(user.commissionPct || 0);
  const commission = roundMoney(workAfterCut * (commissionPct / 100));
  const netAfterCommission = roundMoney(workAfterCut - commission);

  const todayNet = roundMoney(netAfterCommission - totalPayment);
  const previousBalance = roundMoney(Number(user.balance || 0));
  const grandTotal = roundMoney(todayNet + previousBalance);

  let otherPaymentsNet = 0;
  for (const p of payments) {
    const pAmt = Number(p.amount || 0);
    otherPaymentsNet = p.transactionType === 'DEBIT'
      ? roundMoney(otherPaymentsNet - pAmt)
      : roundMoney(otherPaymentsNet + pAmt);
  }

  const openP = (market && market.openPanna) || '***';
  const closeP = (market && market.closePanna) || '***';
  const midJodi = (market && (market.jodi || (market.openAnk ? `${market.openAnk}*` : '**'))) || '**';
  const headerText = `${String(user.name || '').toUpperCase()} - ${String((market && market.name) || 'ALL').toUpperCase()} - ${openP}/${closeP}(${midJodi}) - DATE: ${entryDate}`;

  return {
    headerText,
    paymentRows,
    totalPayment,
    openWork,
    closeWork,
    grossWork,
    cutClose,
    commissionPct,
    commission,
    netAfterCommission,
    todayNet,
    todayNetLabel: todayNet >= 0 ? 'येणे' : 'देणे',
    previousBalance,
    grandTotal,
    grandTotalLabel: grandTotal >= 0 ? 'एकूण येणे' : 'एकूण देणे',
    otherPayments: payments,
    otherPaymentsNet,
  };
}

module.exports = {
  GAME_TYPES,
  SESSIONS,
  DEFAULT_RATES,
  ALL_PANNAS,
  roundMoney,
  digitWeight,
  isCanonicalPanna,
  toCanonicalPanna,
  classifyPanna,
  calculateAnk,
  computeMarketResultNumbers,
  validateAndNormalizeBet,
  parseBulkBetText,
  evaluateBet,
  simulateSettlement,
  calculateMarketExposure,
  getChokadaPannas,
  getCyclePannas,
  getCutPannas,
  getRunningPannas,
  getBerizJodis,
  getFarakJodis,
  getPannasByAnkAndType,
  getMotorPannas,
  expandCrmEntry,
  resolveEditedCardItems,
  computeAgentDailyResult,
};
