'use strict';

const fs = require('node:fs');
const path = require('node:path');
const mysql = require('mysql2/promise');
const engine = require('./matka-engine');
const security = require('./security');
const { uid, nowIso, todayDateStr, buildSeedData, sanitizeUserForClient, sanitizeStaffForClient } = require('./store-common');

function mapMarketRow(r) {
  return {
    id: r.id,
    name: r.name,
    openTime: r.open_time,
    closeTime: r.close_time,
    status: r.status,
    bettingLocked: Boolean(r.betting_locked),
    openPanna: r.open_panna,
    openAnk: r.open_ank,
    closePanna: r.close_panna,
    closeAnk: r.close_ank,
    jodi: r.jodi,
    updatedAt: r.updated_at,
  };
}

function mapMarketResultRow(r) {
  return {
    id: r.id,
    marketId: r.market_id,
    marketName: r.market_name,
    resultDate: r.result_date,
    openPanna: r.open_panna,
    openAnk: r.open_ank,
    closePanna: r.close_panna,
    closeAnk: r.close_ank,
    jodi: r.jodi,
    declaredBy: r.declared_by,
    updatedAt: r.updated_at,
  };
}

function mapUserRow(r) {
  return {
    id: r.id,
    agentCode: r.agent_code || '',
    name: r.name,
    phone: r.phone,
    passwordHash: r.password_hash,
    type: r.type,
    commissionPct: Number(r.commission_pct),
    balance: Number(r.balance),
    minBet: Number(r.min_bet),
    maxBet: Number(r.max_bet),
    blocked: Boolean(r.blocked),
    tokenVersion: Number(r.token_version || 1),
    createdAt: r.created_at,
  };
}

function mapBetRow(r) {
  return {
    id: r.id,
    cardId: r.card_id || null,
    marketId: r.market_id,
    userId: r.user_id,
    userName: r.user_name,
    gameType: r.game_type,
    session: r.session,
    number: r.number,
    amount: Number(r.amount),
    status: r.status,
    payout: Number(r.payout),
    rateUsed: Number(r.rate_used),
    createdAt: r.created_at,
    settledAt: r.settled_at,
  };
}

function mapCardRow(r) {
  return {
    id: r.id,
    marketId: r.market_id,
    userId: r.user_id,
    agentCode: r.agent_code || '',
    userName: r.user_name,
    entryDate: r.entry_date,
    msgNo: r.msg_no || 'Null',
    entryMode: r.entry_mode,
    session: r.session,
    displayNumbers: r.display_numbers,
    amountPerNumber: Number(r.amount_per_number),
    totalAmount: Number(r.total_amount),
    itemCount: Number(r.item_count),
    status: r.status,
    createdBy: r.created_by,
    createdAt: r.created_at,
  };
}

function mapPaymentRow(r) {
  return {
    id: r.id,
    userId: r.user_id,
    agentCode: r.agent_code || '',
    agentName: r.agent_name,
    entryDate: r.entry_date,
    marketId: r.market_id,
    marketName: r.market_name || 'All Markets',
    paymentMedium: r.payment_medium,
    transactionHead: r.transaction_head,
    transactionType: r.transaction_type,
    amount: Number(r.amount),
    note: r.note || '',
    createdBy: r.created_by,
    createdAt: r.created_at,
  };
}

function mapWalletReqRow(r) {
  return {
    id: r.id,
    userId: r.user_id,
    userName: r.user_name,
    reqType: r.req_type,
    amount: Number(r.amount),
    reference: r.reference,
    status: r.status,
    adminNote: r.admin_note || '',
    createdAt: r.created_at,
    processedAt: r.processed_at,
  };
}

function mapLedgerRow(r) {
  return {
    id: r.id,
    userId: r.user_id,
    userName: r.user_name,
    type: r.type,
    amount: Number(r.amount),
    balanceAfter: Number(r.balance_after),
    referenceId: r.reference_id,
    note: r.note,
    createdAt: r.created_at,
  };
}

class MySqlDataStore {
  constructor(poolConfig) {
    this.mode = 'MYSQL';
    this.poolConfig = poolConfig;
    this.pool = mysql.createPool(poolConfig);
    this._initPromise = null;
  }

  static buildPoolConfigFromEnv() {
    const connUrl = (process.env.MYSQL_URL || process.env.DATABASE_URL || '').trim();
    const isTiDb = Boolean(connUrl && connUrl.includes('tidbcloud.com')) ||
      Boolean(process.env.MYSQL_HOST && process.env.MYSQL_HOST.includes('tidbcloud.com'));
    const sslEnabled = process.env.MYSQL_SSL === 'true' || isTiDb ||
      (connUrl && !connUrl.includes('127.0.0.1') && !connUrl.includes('localhost') && process.env.MYSQL_SSL !== 'false');

    const sslConfig = sslEnabled
      ? { ssl: { minVersion: 'TLSv1.2', rejectUnauthorized: process.env.MYSQL_SSL_REJECT_UNAUTH !== 'false' } }
      : {};

    if (connUrl) {
      try {
        const parsed = new URL(connUrl);
        let dbName = decodeURIComponent((parsed.pathname || '').replace(/^\//, '').trim());
        if (!dbName || dbName.toLowerCase() === 'sys') {
          dbName = 'matka_admin';
        }
        return {
          host: parsed.hostname,
          port: Number(parsed.port || (isTiDb ? 4000 : 3306)),
          user: decodeURIComponent(parsed.username || ''),
          password: decodeURIComponent(parsed.password || ''),
          database: dbName,
          waitForConnections: true,
          connectionLimit: 10,
          enableKeepAlive: true,
          ...sslConfig,
        };
      } catch {
        return {
          uri: connUrl,
          waitForConnections: true,
          connectionLimit: 10,
          enableKeepAlive: true,
          ...sslConfig,
        };
      }
    }

    const host = (process.env.MYSQL_HOST || '127.0.0.1').trim();
    const isRemote = host !== '127.0.0.1' && host !== 'localhost';
    const useSsl = process.env.MYSQL_SSL === 'true' || isTiDb || (isRemote && process.env.MYSQL_SSL !== 'false');
    let dbName = (process.env.MYSQL_DATABASE || 'matka_admin').trim();
    if (!dbName || dbName.toLowerCase() === 'sys') dbName = 'matka_admin';

    return {
      host,
      port: Number(process.env.MYSQL_PORT || (isTiDb ? 4000 : 3306)),
      user: (process.env.MYSQL_USER || 'root').trim(),
      password: process.env.MYSQL_PASSWORD || '',
      database: dbName,
      waitForConnections: true,
      connectionLimit: 10,
      enableKeepAlive: true,
      ...(useSsl ? { ssl: { minVersion: 'TLSv1.2', rejectUnauthorized: process.env.MYSQL_SSL_REJECT_UNAUTH !== 'false' } } : {}),
    };
  }

  async init() {
    if (this._initPromise) return this._initPromise;
    this._initPromise = (async () => {
      try {
        // Fast path: skip DDL + migrations if schema_v5 marker is already present
        try {
          const [[markerRows], [admRows]] = await Promise.all([
            this.pool.query('SELECT setting_value FROM app_settings WHERE setting_key = ? LIMIT 1', ['schema_v5']),
            this.pool.query('SELECT COUNT(*) AS cnt FROM admins'),
          ]);
          if (markerRows.length > 0 && Number(admRows[0].cnt) > 0) {
            return this;
          }
        } catch {
          // Schema not initialized yet; fall through to full bootstrap
        }

        // Ensure target database exists (especially important on TiDB Cloud where default URI may point to /sys or /test)
        if (this.poolConfig && this.poolConfig.host && this.poolConfig.database) {
          const safeDb = String(this.poolConfig.database).replace(/[^a-zA-Z0-9_]/g, '');
          if (safeDb) {
            const bootstrapConn = await mysql.createConnection({
              host: this.poolConfig.host,
              port: this.poolConfig.port,
              user: this.poolConfig.user,
              password: this.poolConfig.password,
              ssl: this.poolConfig.ssl,
            });
            try {
              await bootstrapConn.query(`CREATE DATABASE IF NOT EXISTS \`${safeDb}\``);
            } finally {
              await bootstrapConn.end();
            }
          }
        }

        const schemaPath = path.join(__dirname, '..', 'sql', 'mysql-schema.sql');
        const schemaSql = fs.readFileSync(schemaPath, 'utf8');
        const statements = schemaSql
          .split(';')
          .map((s) => s.trim())
          .filter(Boolean);

        for (const stmt of statements) {
          await this.pool.query(stmt);
        }

        const safeMigrations = [
          'ALTER TABLE admins ADD COLUMN blocked TINYINT(1) NOT NULL DEFAULT 0',
          'ALTER TABLE admins ADD COLUMN can_declare_result TINYINT(1) NOT NULL DEFAULT 0',
          'ALTER TABLE users ADD COLUMN agent_code VARCHAR(20) NULL',
          'ALTER TABLE users ADD COLUMN commission_pct DECIMAL(5,2) NOT NULL DEFAULT 0.00',
          'ALTER TABLE bets ADD COLUMN card_id VARCHAR(40) NULL',
          'CREATE INDEX idx_bets_user_mkt ON bets (user_id, market_id)',
        ];
        for (const mig of safeMigrations) {
          try {
            await this.pool.query(mig);
          } catch (err) {
            if (err && err.errno !== 1060 && err.code !== 'ER_DUP_FIELDNAME' && err.errno !== 1061 && err.code !== 'ER_DUP_KEYNAME') {
              throw err;
            }
          }
        }

        const [rows] = await this.pool.query('SELECT COUNT(*) AS cnt FROM admins');
        if (Number(rows[0].cnt) === 0) {
          await this._seedDatabase();
        }
        await this.pool.query(
          'REPLACE INTO app_settings (setting_key, setting_value, updated_at) VALUES (?, ?, ?)',
          ['schema_v5', JSON.stringify({ ready: true }), nowIso()]
        );
        return this;
      } catch (err) {
        this._initPromise = null;
        throw err;
      }
    })();
    return this._initPromise;
  }

  async _withTx(fn) {
    await this.init();
    const conn = await this.pool.getConnection();
    try {
      await conn.beginTransaction();
      const result = await fn(conn);
      await conn.commit();
      return result;
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }
  }

  async _seedDatabase() {
    const seed = buildSeedData();
    const conn = await this.pool.getConnection();
    try {
      await conn.beginTransaction();
      for (const a of seed.admins) {
        await conn.query(
          'INSERT INTO admins (id, username, display_name, role, blocked, can_declare_result, password_hash, token_version, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
          [a.id, a.username, a.displayName, a.role, a.blocked ? 1 : 0, a.canDeclareResult ? 1 : 0, a.passwordHash, a.tokenVersion, a.updatedAt]
        );
      }
      await conn.query(
        'INSERT INTO app_settings (setting_key, setting_value, updated_at) VALUES (?, ?, ?), (?, ?, ?)',
        [
          'rates', JSON.stringify(seed.rates), nowIso(),
          'config', JSON.stringify(seed.config), nowIso(),
        ]
      );
      for (const m of seed.markets) {
        await conn.query(
          'INSERT INTO markets (id, name, open_time, close_time, status, betting_locked, open_panna, open_ank, close_panna, close_ank, jodi, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
          [m.id, m.name, m.openTime, m.closeTime, m.status, m.bettingLocked ? 1 : 0, m.openPanna, m.openAnk, m.closePanna, m.closeAnk, m.jodi, m.updatedAt]
        );
      }
      for (const mr of seed.marketResults || []) {
        await conn.query(
          'INSERT INTO market_results (id, market_id, market_name, result_date, open_panna, open_ank, close_panna, close_ank, jodi, declared_by, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
          [mr.id, mr.marketId, mr.marketName, mr.resultDate, mr.openPanna, mr.openAnk, mr.closePanna, mr.closeAnk, mr.jodi, mr.declaredBy, mr.updatedAt]
        );
      }
      for (const u of seed.users) {
        await conn.query(
          'INSERT INTO users (id, agent_code, name, phone, password_hash, type, commission_pct, balance, min_bet, max_bet, blocked, token_version, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
          [u.id, u.agentCode || null, u.name, u.phone, u.passwordHash, u.type, u.commissionPct, u.balance, u.minBet, u.maxBet, u.blocked ? 1 : 0, u.tokenVersion, u.createdAt]
        );
      }
      for (const c of seed.crmCards || []) {
        await conn.query(
          'INSERT INTO crm_cards (id, market_id, user_id, agent_code, user_name, entry_date, msg_no, entry_mode, session, display_numbers, amount_per_number, total_amount, item_count, status, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
          [c.id, c.marketId, c.userId, c.agentCode || null, c.userName, c.entryDate, c.msgNo, c.entryMode, c.session, c.displayNumbers, c.amountPerNumber, c.totalAmount, c.itemCount, c.status, c.createdBy, c.createdAt]
        );
      }
      for (const b of seed.bets) {
        await conn.query(
          'INSERT INTO bets (id, card_id, market_id, user_id, user_name, game_type, session, number, amount, status, payout, rate_used, created_at, settled_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
          [b.id, b.cardId || null, b.marketId, b.userId, b.userName, b.gameType, b.session, b.number, b.amount, b.status, b.payout, b.rateUsed, b.createdAt, b.settledAt]
        );
      }
      for (const p of seed.payments || []) {
        await conn.query(
          'INSERT INTO payments (id, user_id, agent_code, agent_name, entry_date, market_id, market_name, payment_medium, transaction_head, transaction_type, amount, note, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
          [p.id, p.userId, p.agentCode || null, p.agentName, p.entryDate, p.marketId, p.marketName, p.paymentMedium, p.transactionHead, p.transactionType, p.amount, p.note, p.createdBy, p.createdAt]
        );
      }
      for (const w of seed.walletRequests) {
        await conn.query(
          'INSERT INTO wallet_requests (id, user_id, user_name, req_type, amount, reference, status, admin_note, created_at, processed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
          [w.id, w.userId, w.userName, w.reqType, w.amount, w.reference, w.status, w.adminNote, w.createdAt, w.processedAt]
        );
      }
      for (const l of seed.ledger) {
        await conn.query(
          'INSERT INTO ledger (id, user_id, user_name, type, amount, balance_after, reference_id, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
          [l.id, l.userId, l.userName, l.type, l.amount, l.balanceAfter, l.referenceId, l.note, l.createdAt]
        );
      }
      for (const au of seed.auditLogs) {
        await conn.query(
          'INSERT INTO audit_logs (id, actor, action, details, created_at) VALUES (?, ?, ?, ?, ?)',
          [au.id, au.actor, au.action, au.details, au.createdAt]
        );
      }
      await conn.commit();
    } catch (err) {
      await conn.rollback();
      throw err;
    } finally {
      conn.release();
    }
  }

  async _getSettings(conn = this.pool) {
    const [rows] = await conn.query('SELECT setting_key, setting_value FROM app_settings');
    const out = { rates: { ...engine.DEFAULT_RATES }, config: buildSeedData().config };
    for (const r of rows) {
      if (r.setting_key === 'rates') out.rates = JSON.parse(r.setting_value);
      if (r.setting_key === 'config') out.config = JSON.parse(r.setting_value);
    }
    return out;
  }

  async _bumpSync(conn) {
    const [rows] = await conn.query('SELECT setting_value FROM app_settings WHERE setting_key = ? FOR UPDATE', ['config']);
    const cfg = rows.length ? JSON.parse(rows[0].setting_value) : buildSeedData().config;
    cfg.syncVersion = Number(cfg.syncVersion || 0) + 1;
    await conn.query(
      'REPLACE INTO app_settings (setting_key, setting_value, updated_at) VALUES (?, ?, ?)',
      ['config', JSON.stringify(cfg), nowIso()]
    );
    return cfg.syncVersion;
  }

  async _insertAudit(conn, actor, action, details) {
    await conn.query(
      'INSERT INTO audit_logs (id, actor, action, details, created_at) VALUES (?, ?, ?, ?, ?)',
      [uid('aud'), actor, action, security.sanitizeText(details, 300), nowIso()]
    );
  }

  async getSyncVersion() {
    await this.init();
    const { config } = await this._getSettings();
    return Number(config.syncVersion || 1);
  }

  async getPublicBootstrap() {
    await this.init();
    const { config, rates } = await this._getSettings();
    const [mRows] = await this.pool.query('SELECT * FROM markets ORDER BY open_time ASC');
    return {
      dbMode: this.mode,
      syncVersion: Number(config.syncVersion || 1),
      config,
      rates,
      markets: mRows.map(mapMarketRow),
    };
  }

  async resetDemoData(actor = 'admin') {
    await this.init();
    const [adminRows] = await this.pool.query('SELECT * FROM admins');
    await this.pool.query('DELETE FROM audit_logs');
    await this.pool.query('DELETE FROM ledger');
    await this.pool.query('DELETE FROM wallet_requests');
    await this.pool.query('DELETE FROM payments');
    await this.pool.query('DELETE FROM bets');
    await this.pool.query('DELETE FROM crm_cards');
    await this.pool.query('DELETE FROM market_results');
    await this.pool.query('DELETE FROM users');
    await this.pool.query('DELETE FROM markets');
    await this.pool.query('DELETE FROM app_settings');
    await this.pool.query('DELETE FROM admins');
    await this._seedDatabase();
    if (adminRows.length > 0) {
      await this.pool.query('DELETE FROM admins');
      for (const a of adminRows) {
        await this.pool.query(
          'INSERT INTO admins (id, username, display_name, role, blocked, can_declare_result, password_hash, token_version, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
          [a.id, a.username, a.display_name, a.role, a.blocked ? 1 : 0, a.can_declare_result ? 1 : 0, a.password_hash, a.token_version, a.updated_at]
        );
      }
    }
    await this.recordAudit(actor, 'DEMO_RESET', 'Reset demo data in MySQL.');
    return this.getDashboardSnapshot();
  }

  async findAdmin(username) {
    await this.init();
    const [rows] = await this.pool.query('SELECT * FROM admins WHERE LOWER(username) = LOWER(?) LIMIT 1', [String(username || '').trim()]);
    if (!rows.length) return null;
    const r = rows[0];
    return {
      id: r.id,
      username: r.username,
      displayName: r.display_name,
      role: r.role,
      blocked: Boolean(r.blocked),
      canDeclareResult: Boolean(r.can_declare_result),
      passwordHash: r.password_hash,
      tokenVersion: Number(r.token_version || 1),
      updatedAt: r.updated_at,
    };
  }

  async findAdminById(id) {
    await this.init();
    const [rows] = await this.pool.query('SELECT * FROM admins WHERE id = ? LIMIT 1', [id]);
    if (!rows.length) return null;
    const r = rows[0];
    return {
      id: r.id,
      username: r.username,
      displayName: r.display_name,
      role: r.role,
      blocked: Boolean(r.blocked),
      canDeclareResult: Boolean(r.can_declare_result),
      passwordHash: r.password_hash,
      tokenVersion: Number(r.token_version || 1),
      updatedAt: r.updated_at,
    };
  }

  async findUserByPhone(phone) {
    await this.init();
    const clean = String(phone || '').replace(/\D/g, '');
    const [rows] = await this.pool.query('SELECT * FROM users WHERE phone = ? LIMIT 1', [clean]);
    return rows.length ? mapUserRow(rows[0]) : null;
  }

  async findUserById(id) {
    await this.init();
    const [rows] = await this.pool.query('SELECT * FROM users WHERE id = ? LIMIT 1', [id]);
    return rows.length ? mapUserRow(rows[0]) : null;
  }

  async recordAudit(actor, action, details) {
    return this._withTx(async (conn) => {
      await this._insertAudit(conn, actor, action, details);
      await this._bumpSync(conn);
    });
  }

  async changeAdminPassword(adminId, currentPassword, newPassword) {
    return this._withTx(async (conn) => {
      const [rows] = await conn.query('SELECT * FROM admins WHERE id = ? FOR UPDATE', [adminId]);
      if (!rows.length) throw new Error('Admin account not found.');
      const admin = rows[0];
      if (!security.verifyPassword(currentPassword, admin.password_hash)) {
        throw new Error('Current password is incorrect.');
      }
      if (typeof newPassword !== 'string' || newPassword.length < 8) {
        throw new Error('New password must be at least 8 characters.');
      }
      const nextHash = security.hashPassword(newPassword);
      const nextTv = Number(admin.token_version || 1) + 1;
      await conn.query(
        'UPDATE admins SET password_hash = ?, token_version = ?, updated_at = ? WHERE id = ?',
        [nextHash, nextTv, nowIso(), adminId]
      );
      await this._insertAudit(conn, admin.username, 'PASSWORD_CHANGE', 'Admin password updated securely.');
      await this._bumpSync(conn);
      return { id: admin.id, username: admin.username, role: admin.role, tokenVersion: nextTv };
    });
  }

  async registerPlayer({ name, phone, password }) {
    return this._withTx(async (conn) => {
      const { config } = await this._getSettings(conn);
      if (!config.allowRegistration) {
        throw new Error('New player registration is currently disabled by Admin.');
      }
      const cleanName = security.sanitizeText(name, 60);
      const cleanPhone = String(phone || '').replace(/\D/g, '');
      if (cleanName.length < 2) throw new Error('Full name must be at least 2 characters.');
      if (!/^[0-9]{10,15}$/.test(cleanPhone)) throw new Error('Enter a valid 10-15 digit mobile number.');
      if (typeof password !== 'string' || password.length < 6) {
        throw new Error('Password must be at least 6 characters.');
      }
      const [existing] = await conn.query('SELECT id FROM users WHERE phone = ?', [cleanPhone]);
      if (existing.length > 0) throw new Error('Mobile number is already registered.');

      const user = {
        id: uid('usr'),
        name: cleanName,
        phone: cleanPhone,
        passwordHash: security.hashPassword(password),
        type: 'PLAYER',
        commissionPct: 0,
        balance: 0,
        minBet: Number(config.minBet || 10),
        maxBet: Number(config.maxBet || 50000),
        blocked: false,
        tokenVersion: 1,
        createdAt: nowIso(),
      };
      await conn.query(
        'INSERT INTO users (id, name, phone, password_hash, type, commission_pct, balance, min_bet, max_bet, blocked, token_version, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [user.id, user.name, user.phone, user.passwordHash, user.type, user.commissionPct, user.balance, user.minBet, user.maxBet, 0, user.tokenVersion, user.createdAt]
      );
      await this._insertAudit(conn, cleanPhone, 'PLAYER_REGISTER', `New player "${cleanName}" registered.`);
      await this._bumpSync(conn);
      return sanitizeUserForClient(user);
    });
  }

  async getPlayerSnapshot(userId) {
    await this.init();
    const user = await this.findUserById(userId);
    if (!user) throw new Error('Player account not found.');
    const { config, rates } = await this._getSettings();
    const [mRows] = await this.pool.query('SELECT * FROM markets ORDER BY open_time ASC');
    const markets = mRows.map(mapMarketRow);
    const marketMap = new Map(markets.map((m) => [m.id, m.name]));

    const [bRows] = await this.pool.query('SELECT * FROM bets WHERE user_id = ? ORDER BY created_at DESC LIMIT 150', [userId]);
    const [wRows] = await this.pool.query('SELECT * FROM wallet_requests WHERE user_id = ? ORDER BY created_at DESC LIMIT 50', [userId]);
    const [lRows] = await this.pool.query('SELECT * FROM ledger WHERE user_id = ? ORDER BY created_at DESC LIMIT 100', [userId]);

    return {
      dbMode: this.mode,
      syncVersion: Number(config.syncVersion || 1),
      user: sanitizeUserForClient(user),
      config,
      rates,
      markets,
      bets: bRows.map(mapBetRow).map((b) => ({ ...b, marketName: marketMap.get(b.marketId) || b.marketId })),
      walletRequests: wRows.map(mapWalletReqRow),
      ledger: lRows.map(mapLedgerRow),
    };
  }

  async getDashboardSnapshot() {
    await this.init();
    const [
      { config, rates },
      [mRows],
      [uAggRows],
      [bAggRows],
      [wRows],
    ] = await Promise.all([
      this._getSettings(),
      this.pool.query('SELECT * FROM markets ORDER BY open_time ASC'),
      this.pool.query('SELECT COUNT(*) AS total_users, COALESCE(SUM(balance), 0) AS total_bal, COALESCE(SUM(CASE WHEN blocked = 1 THEN 1 ELSE 0 END), 0) AS blocked_cnt FROM users'),
      this.pool.query("SELECT market_id, status, COUNT(*) AS cnt, COALESCE(SUM(amount), 0) AS col_sum, COALESCE(SUM(payout), 0) AS pay_sum FROM bets WHERE status <> 'CANCELLED' GROUP BY market_id, status"),
      this.pool.query('SELECT COUNT(*) AS cnt FROM wallet_requests WHERE status = ?', ['PENDING']),
    ]);

    const markets = mRows.map(mapMarketRow);
    const mStatsMap = new Map();

    let totalCollection = 0;
    let totalPayout = 0;
    let pendingVolume = 0;
    let settledCount = 0;
    let pendingCount = 0;

    for (const row of bAggRows) {
      const cnt = Number(row.cnt || 0);
      const col = engine.roundMoney(Number(row.col_sum || 0));
      const pay = engine.roundMoney(Number(row.pay_sum || 0));
      totalCollection = engine.roundMoney(totalCollection + col);
      if (row.status === 'PENDING') {
        pendingCount += cnt;
        pendingVolume = engine.roundMoney(pendingVolume + col);
      } else {
        settledCount += cnt;
        totalPayout = engine.roundMoney(totalPayout + pay);
      }
      const prev = mStatsMap.get(row.market_id) || { betCount: 0, pendingCount: 0, collection: 0, payout: 0 };
      prev.betCount += cnt;
      if (row.status === 'PENDING') prev.pendingCount += cnt;
      prev.collection = engine.roundMoney(prev.collection + col);
      prev.payout = engine.roundMoney(prev.payout + pay);
      mStatsMap.set(row.market_id, prev);
    }

    const totalUsers = Number(uAggRows[0]?.total_users || 0);
    const blockedUsers = Number(uAggRows[0]?.blocked_cnt || 0);
    const totalPlayerBalances = engine.roundMoney(Number(uAggRows[0]?.total_bal || 0));

    const marketsWithStats = markets.map((m) => {
      const st = mStatsMap.get(m.id) || { betCount: 0, pendingCount: 0, collection: 0, payout: 0 };
      return {
        ...m,
        stats: {
          betCount: st.betCount,
          pendingCount: st.pendingCount,
          collection: st.collection,
          payout: st.payout,
          netProfit: engine.roundMoney(st.collection - st.payout),
        },
      };
    });

    return {
      dbMode: this.mode,
      syncVersion: Number(config.syncVersion || 1),
      summary: {
        totalCollection,
        totalPayout,
        netHouseProfit: engine.roundMoney(totalCollection - totalPayout),
        pendingVolume,
        pendingCount,
        settledCount,
        totalUsers,
        blockedUsers,
        totalPlayerBalances,
        pendingWalletRequests: Number(wRows[0].cnt),
      },
      config,
      markets: marketsWithStats,
      rates,
    };
  }

  async listUsers() {
    await this.init();
    const [rows] = await this.pool.query('SELECT * FROM users ORDER BY created_at DESC');
    return rows.map(mapUserRow).map(sanitizeUserForClient);
  }

  async listBets({ marketId = '', status = '', userId = '' } = {}) {
    await this.init();
    const where = [];
    const params = [];
    if (marketId) { where.push('market_id = ?'); params.push(marketId); }
    if (status) { where.push('status = ?'); params.push(status); }
    if (userId) { where.push('user_id = ?'); params.push(userId); }
    const sqlWhere = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const [rows] = await this.pool.query(`SELECT * FROM bets ${sqlWhere} ORDER BY created_at DESC LIMIT 300`, params);
    const [cntRows] = await this.pool.query(`SELECT COUNT(*) AS cnt FROM bets ${sqlWhere}`, params);
    const [mRows] = await this.pool.query('SELECT id, name FROM markets');
    const marketMap = new Map(mRows.map((m) => [m.id, m.name]));
    return {
      bets: rows.map(mapBetRow).map((b) => ({ ...b, marketName: marketMap.get(b.marketId) || b.marketId })),
      totalCount: Number(cntRows[0].cnt),
    };
  }

  async getMarketAndBets(marketId) {
    await this.init();
    const { rates } = await this._getSettings();
    const [mRows] = marketId
      ? await this.pool.query('SELECT * FROM markets WHERE id = ? LIMIT 1', [marketId])
      : await this.pool.query('SELECT * FROM markets ORDER BY open_time ASC LIMIT 1');
    if (!mRows.length) return null;
    const market = mapMarketRow(mRows[0]);
    const [bRows] = await this.pool.query('SELECT * FROM bets WHERE market_id = ?', [market.id]);
    return { market, marketBets: bRows.map(mapBetRow), rates };
  }

  async listLedger(userId = '') {
    await this.init();
    const [rows] = userId
      ? await this.pool.query('SELECT * FROM ledger WHERE user_id = ? ORDER BY created_at DESC LIMIT 200', [userId])
      : await this.pool.query('SELECT * FROM ledger ORDER BY created_at DESC LIMIT 200');
    return rows.map(mapLedgerRow);
  }

  async listWalletRequests(status = '') {
    await this.init();
    const [rows] = status
      ? await this.pool.query('SELECT * FROM wallet_requests WHERE status = ? ORDER BY created_at DESC LIMIT 200', [status])
      : await this.pool.query('SELECT * FROM wallet_requests ORDER BY created_at DESC LIMIT 200');
    return rows.map(mapWalletReqRow);
  }

  async listAuditLogs() {
    await this.init();
    const [rows] = await this.pool.query('SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 150');
    return rows.map((r) => ({
      id: r.id,
      actor: r.actor,
      action: r.action,
      details: r.details,
      createdAt: r.created_at,
    }));
  }

  async createMarket({ name, openTime, closeTime }, actor) {
    const cleanName = security.sanitizeText(name, 50);
    if (!cleanName || cleanName.length < 2) throw new Error('Market name must be at least 2 characters.');
    const timeRegex = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;
    if (!timeRegex.test(openTime) || !timeRegex.test(closeTime)) {
      throw new Error('Open and Close times must be in HH:MM 24-hour format.');
    }

    return this._withTx(async (conn) => {
      const [exists] = await conn.query('SELECT id FROM markets WHERE LOWER(name) = LOWER(?)', [cleanName]);
      if (exists.length) throw new Error(`Market "${cleanName}" already exists.`);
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
      await conn.query(
        'INSERT INTO markets (id, name, open_time, close_time, status, betting_locked, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [market.id, market.name, market.openTime, market.closeTime, market.status, 0, market.updatedAt]
      );
      await this._insertAudit(conn, actor, 'MARKET_CREATE', `Created market "${cleanName}" (${openTime} - ${closeTime}).`);
      await this._bumpSync(conn);
      return market;
    });
  }

  async updateMarket({ marketId, name, openTime, closeTime }, actor) {
    const cleanName = security.sanitizeText(name, 50);
    if (!cleanName || cleanName.length < 2) throw new Error('Market name must be at least 2 characters.');
    const timeRegex = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;
    if (!timeRegex.test(openTime) || !timeRegex.test(closeTime)) {
      throw new Error('Open and Close times must be in HH:MM 24-hour format.');
    }

    return this._withTx(async (conn) => {
      const [mRows] = await conn.query('SELECT * FROM markets WHERE id = ? FOR UPDATE', [marketId]);
      if (!mRows.length) throw new Error('Market not found.');
      const [exists] = await conn.query('SELECT id FROM markets WHERE id <> ? AND LOWER(name) = LOWER(?)', [marketId, cleanName]);
      if (exists.length) throw new Error(`Market "${cleanName}" already exists.`);
      const now = nowIso();
      await conn.query('UPDATE markets SET name = ?, open_time = ?, close_time = ?, updated_at = ? WHERE id = ?', [cleanName, openTime, closeTime, now, marketId]);
      await this._insertAudit(conn, actor, 'MARKET_UPDATE', `Updated market "${cleanName}" (${openTime} - ${closeTime}).`);
      await this._bumpSync(conn);
      const [uRows] = await conn.query('SELECT * FROM markets WHERE id = ? LIMIT 1', [marketId]);
      return mapMarketRow(uRows[0]);
    });
  }

  async setMarketHoliday(marketId, isHoliday, actor) {
    return this._withTx(async (conn) => {
      const [rows] = await conn.query('SELECT * FROM markets WHERE id = ? FOR UPDATE', [marketId]);
      if (!rows.length) throw new Error('Market not found.');
      const market = mapMarketRow(rows[0]);
      if (market.status === 'CLOSED') throw new Error('Cannot mark an already settled market as Holiday.');
      market.status = isHoliday ? 'HOLIDAY' : (market.openPanna ? 'OPEN_DECLARED' : 'OPEN');
      market.updatedAt = nowIso();
      await conn.query('UPDATE markets SET status = ?, updated_at = ? WHERE id = ?', [market.status, market.updatedAt, marketId]);
      await this._insertAudit(conn, actor, 'MARKET_STATUS', `Set ${market.name} status to ${market.status}.`);
      await this._bumpSync(conn);
      return market;
    });
  }

  async toggleMarketLock(marketId, locked, actor) {
    return this._withTx(async (conn) => {
      const [rows] = await conn.query('SELECT * FROM markets WHERE id = ? FOR UPDATE', [marketId]);
      if (!rows.length) throw new Error('Market not found.');
      const market = mapMarketRow(rows[0]);
      market.bettingLocked = Boolean(locked);
      market.updatedAt = nowIso();
      await conn.query('UPDATE markets SET betting_locked = ?, updated_at = ? WHERE id = ?', [market.bettingLocked ? 1 : 0, market.updatedAt, marketId]);
      await this._insertAudit(conn, actor, 'MARKET_LOCK', `${market.bettingLocked ? 'Locked' : 'Unlocked'} betting for ${market.name}.`);
      await this._bumpSync(conn);
      return market;
    });
  }

  async createUser({ agentCode, name, phone, password, type, commissionPct, initialBalance, minBet, maxBet }, actor) {
    const cleanName = security.sanitizeText(name, 60);
    if (cleanName.length < 2) throw new Error('Player/Agent name is required.');
    const cleanPhone = String(phone || '').replace(/\D/g, '').slice(0, 15);
    if (!/^[0-9]{10,15}$/.test(cleanPhone)) throw new Error('Valid 10-15 digit mobile number is required.');
    const cleanCode = security.sanitizeText(agentCode || '', 20);

    return this._withTx(async (conn) => {
      const [exists] = await conn.query('SELECT id FROM users WHERE phone = ?', [cleanPhone]);
      if (exists.length) throw new Error(`Mobile ${cleanPhone} already exists.`);
      if (cleanCode) {
        const [codeEx] = await conn.query('SELECT id FROM users WHERE LOWER(agent_code) = LOWER(?)', [cleanCode]);
        if (codeEx.length) throw new Error(`Agent code "${cleanCode}" already exists.`);
      }
      const [cntRows] = await conn.query('SELECT COUNT(*) AS cnt FROM users');
      const finalCode = cleanCode || String(100 + Number(cntRows[0].cnt) + 1);
      const { config } = await this._getSettings(conn);
      const cleanType = type === 'AGENT' ? 'AGENT' : 'PLAYER';
      const comm = cleanType === 'AGENT' ? Math.min(20, Math.max(0, Number(commissionPct || 0))) : 0;
      const balance = engine.roundMoney(Math.max(0, Number(initialBalance || 0)));
      const pass = password && String(password).length >= 6 ? String(password) : 'Player@123';
      const createdAt = nowIso();

      const user = {
        id: uid('usr'),
        agentCode: finalCode,
        name: cleanName,
        phone: cleanPhone,
        passwordHash: security.hashPassword(pass),
        type: cleanType,
        commissionPct: comm,
        balance,
        minBet: Math.max(1, Number(minBet || config.minBet || 10)),
        maxBet: Math.max(10, Number(maxBet || config.maxBet || 50000)),
        blocked: false,
        tokenVersion: 1,
        createdAt,
      };
      await conn.query(
        'INSERT INTO users (id, agent_code, name, phone, password_hash, type, commission_pct, balance, min_bet, max_bet, blocked, token_version, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [user.id, user.agentCode, user.name, user.phone, user.passwordHash, user.type, user.commissionPct, user.balance, user.minBet, user.maxBet, 0, user.tokenVersion, user.createdAt]
      );
      if (balance > 0) {
        await conn.query(
          'INSERT INTO ledger (id, user_id, user_name, type, amount, balance_after, reference_id, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
          [uid('led'), user.id, user.name, 'DEPOSIT', balance, balance, user.id, `Opening balance for ${cleanType}`, createdAt]
        );
      }
      await this._insertAudit(conn, actor, 'USER_CREATE', `Added ${cleanType} "${cleanName}" (${cleanPhone}) with balance ${balance}.`);
      await this._bumpSync(conn);
      return sanitizeUserForClient(user);
    });
  }

  async updateUserControls({ userId, name, agentCode, blocked, minBet, maxBet, commissionPct, newPassword }, actor) {
    return this._withTx(async (conn) => {
      const [rows] = await conn.query('SELECT * FROM users WHERE id = ? FOR UPDATE', [userId]);
      if (!rows.length) throw new Error('User not found.');
      const user = mapUserRow(rows[0]);
      const changes = [];

      if (name !== undefined && security.sanitizeText(name, 60).length >= 2) {
        user.name = security.sanitizeText(name, 60);
        changes.push(`name=${user.name}`);
      }
      if (agentCode !== undefined) {
        const cleanCode = security.sanitizeText(agentCode, 20);
        if (cleanCode) {
          const [dup] = await conn.query('SELECT id FROM users WHERE LOWER(agent_code) = LOWER(?) AND id <> ? LIMIT 1', [cleanCode, user.id]);
          if (dup.length) throw new Error(`Agent code "${cleanCode}" is already used by another account.`);
        }
        user.agentCode = cleanCode;
        changes.push(`code=${cleanCode || '-'}`);
      }
      if (blocked !== undefined) {
        user.blocked = Boolean(blocked);
        if (user.blocked) user.tokenVersion += 1;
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
        user.tokenVersion += 1;
        changes.push('password reset');
      }

      await conn.query(
        'UPDATE users SET agent_code = ?, name = ?, blocked = ?, min_bet = ?, max_bet = ?, commission_pct = ?, password_hash = ?, token_version = ? WHERE id = ?',
        [user.agentCode || null, user.name, user.blocked ? 1 : 0, user.minBet, user.maxBet, user.commissionPct, user.passwordHash, user.tokenVersion, user.id]
      );
      await this._insertAudit(conn, actor, 'USER_CONTROL', `Updated ${user.name}: ${changes.join(', ')}.`);
      await this._bumpSync(conn);
      return sanitizeUserForClient(user);
    });
  }

  async adjustUserWallet({ userId, action, amount, note }, actor) {
    const cleanAmount = engine.roundMoney(Number(amount));
    if (!Number.isFinite(cleanAmount) || cleanAmount <= 0) throw new Error('Amount must be greater than zero.');
    const cleanAction = action === 'WITHDRAW' ? 'WITHDRAW' : 'DEPOSIT';

    return this._withTx(async (conn) => {
      const [rows] = await conn.query('SELECT * FROM users WHERE id = ? FOR UPDATE', [userId]);
      if (!rows.length) throw new Error('Player/Agent not found.');
      const user = mapUserRow(rows[0]);
      if (cleanAction === 'WITHDRAW' && user.type === 'PLAYER' && user.balance < cleanAmount) {
        throw new Error(`Insufficient balance for player ${user.name}. Available: ${user.balance}`);
      }

      user.balance = cleanAction === 'DEPOSIT'
        ? engine.roundMoney(user.balance + cleanAmount)
        : engine.roundMoney(user.balance - cleanAmount);

      await conn.query('UPDATE users SET balance = ? WHERE id = ?', [user.balance, user.id]);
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
      await conn.query(
        'INSERT INTO ledger (id, user_id, user_name, type, amount, balance_after, reference_id, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [ledgerEntry.id, ledgerEntry.userId, ledgerEntry.userName, ledgerEntry.type, ledgerEntry.amount, ledgerEntry.balanceAfter, ledgerEntry.referenceId, ledgerEntry.note, ledgerEntry.createdAt]
      );
      await this._insertAudit(conn, actor, `WALLET_${cleanAction}`, `${cleanAction} ${cleanAmount} for ${user.name}. New balance: ${user.balance}.`);
      await this._bumpSync(conn);
      return { user: sanitizeUserForClient(user), ledgerEntry };
    });
  }

  async submitWalletRequest({ userId, reqType, amount, reference }) {
    const cleanType = reqType === 'WITHDRAW' ? 'WITHDRAW' : 'DEPOSIT';
    const cleanAmount = engine.roundMoney(Number(amount));
    if (!Number.isFinite(cleanAmount) || cleanAmount < 10 || cleanAmount > 500000) {
      throw new Error('Request amount must be between 10 and 500,000.');
    }
    const cleanRef = security.sanitizeText(reference, 100);
    if (cleanRef.length < 3) throw new Error('Please enter payment reference / UTR / UPI ID.');

    return this._withTx(async (conn) => {
      const [rows] = await conn.query('SELECT * FROM users WHERE id = ? FOR UPDATE', [userId]);
      if (!rows.length) throw new Error('User not found.');
      const user = mapUserRow(rows[0]);
      if (user.blocked) throw new Error('Your account is blocked by Admin.');

      if (cleanType === 'WITHDRAW') {
        if (user.balance < cleanAmount) throw new Error(`Insufficient balance. Available: ${user.balance}`);
        user.balance = engine.roundMoney(user.balance - cleanAmount);
        await conn.query('UPDATE users SET balance = ? WHERE id = ?', [user.balance, user.id]);
        await conn.query(
          'INSERT INTO ledger (id, user_id, user_name, type, amount, balance_after, reference_id, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
          [uid('led'), user.id, user.name, 'WITHDRAW_HOLD', -cleanAmount, user.balance, cleanRef, `Withdrawal request hold (${cleanRef})`, nowIso()]
        );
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
      await conn.query(
        'INSERT INTO wallet_requests (id, user_id, user_name, req_type, amount, reference, status, admin_note, created_at, processed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [req.id, req.userId, req.userName, req.reqType, req.amount, req.reference, req.status, req.adminNote, req.createdAt, null]
      );
      await this._insertAudit(conn, user.phone, `WREQ_${cleanType}`, `${user.name} requested ${cleanType} of ${cleanAmount}.`);
      await this._bumpSync(conn);
      return { request: req, balance: user.balance };
    });
  }

  async processWalletRequest({ requestId, decision, adminNote }, actor) {
    return this._withTx(async (conn) => {
      const [rRows] = await conn.query('SELECT * FROM wallet_requests WHERE id = ? FOR UPDATE', [requestId]);
      if (!rRows.length) throw new Error('Wallet request not found.');
      const req = mapWalletReqRow(rRows[0]);
      if (req.status !== 'PENDING') throw new Error('Request is already processed.');

      const [uRows] = await conn.query('SELECT * FROM users WHERE id = ? FOR UPDATE', [req.userId]);
      if (!uRows.length) throw new Error('Associated user not found.');
      const user = mapUserRow(uRows[0]);

      const approve = decision === 'APPROVE';
      const now = nowIso();
      req.status = approve ? 'APPROVED' : 'REJECTED';
      req.adminNote = security.sanitizeText(adminNote || '', 150);
      req.processedAt = now;

      await conn.query(
        'UPDATE wallet_requests SET status = ?, admin_note = ?, processed_at = ? WHERE id = ?',
        [req.status, req.adminNote, now, req.id]
      );

      if (req.reqType === 'DEPOSIT' && approve) {
        user.balance = engine.roundMoney(user.balance + req.amount);
        await conn.query('UPDATE users SET balance = ? WHERE id = ?', [user.balance, user.id]);
        await conn.query(
          'INSERT INTO ledger (id, user_id, user_name, type, amount, balance_after, reference_id, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
          [uid('led'), user.id, user.name, 'DEPOSIT', req.amount, user.balance, req.id, `Deposit approved (${req.reference})`, now]
        );
      } else if (req.reqType === 'WITHDRAW' && !approve) {
        user.balance = engine.roundMoney(user.balance + req.amount);
        await conn.query('UPDATE users SET balance = ? WHERE id = ?', [user.balance, user.id]);
        await conn.query(
          'INSERT INTO ledger (id, user_id, user_name, type, amount, balance_after, reference_id, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
          [uid('led'), user.id, user.name, 'WITHDRAW_REFUND', req.amount, user.balance, req.id, `Withdrawal rejected & refunded (${req.adminNote || req.reference})`, now]
        );
      }

      await this._insertAudit(conn, actor, `WREQ_${req.status}`, `${req.status} ${req.reqType} ${req.amount} for ${user.name}.`);
      await this._bumpSync(conn);
      return { request: req, user: sanitizeUserForClient(user) };
    });
  }

  async placeBets({ marketId, userId, items, enforceLimits = false, allowAfterOpen = false }, actor) {
    if (!Array.isArray(items) || items.length === 0) throw new Error('At least one bet item is required.');
    const normalizedItems = items.map((item) => engine.validateAndNormalizeBet(item));

    return this._withTx(async (conn) => {
      const { config, rates } = await this._getSettings(conn);
      if (enforceLimits && config.maintenanceMode) {
        throw new Error('Matka betting is temporarily paused for maintenance.');
      }

      const [mRows] = await conn.query('SELECT * FROM markets WHERE id = ? FOR UPDATE', [marketId]);
      if (!mRows.length) throw new Error('Market not found.');
      const market = mapMarketRow(mRows[0]);
      if (market.status === 'HOLIDAY' || (!allowAfterOpen && market.status === 'CLOSED')) {
        throw new Error(`Market "${market.name}" is currently ${market.status}.`);
      }
      if (enforceLimits && market.bettingLocked) {
        throw new Error(`Betting is currently locked for "${market.name}" by Admin.`);
      }

      const [uRows] = await conn.query('SELECT * FROM users WHERE id = ? FOR UPDATE', [userId]);
      if (!uRows.length) throw new Error('Player/Agent not found.');
      const user = mapUserRow(uRows[0]);
      if (user.blocked) throw new Error(`Account "${user.name}" is blocked by Admin.`);

      const minLimit = Math.max(Number(config.minBet || 10), Number(user.minBet || 10));
      const maxLimit = Math.min(Number(config.maxBet || 50000), Number(user.maxBet || 50000));

      for (const item of normalizedItems) {
        if (!allowAfterOpen && market.status === 'OPEN_DECLARED' && item.session !== 'CLOSE') {
          throw new Error(`Open result is declared for ${market.name}. Only CLOSE session bets are allowed.`);
        }
        if (enforceLimits) {
          if (item.amount < minLimit) throw new Error(`Minimum bet amount is ${minLimit}.`);
          if (item.amount > maxLimit) throw new Error(`Maximum single bet amount is ${maxLimit}.`);
        }
      }

      const totalStake = normalizedItems.reduce((sum, item) => engine.roundMoney(sum + item.amount), 0);
      if (enforceLimits && user.balance < totalStake) {
        throw new Error(`Insufficient wallet balance. Required: ${totalStake}, Available: ${user.balance}`);
      }

      user.balance = engine.roundMoney(user.balance - totalStake);
      const commissionEarned = user.type === 'AGENT' && user.commissionPct > 0
        ? engine.roundMoney((totalStake * user.commissionPct) / 100)
        : 0;
      if (commissionEarned > 0) user.balance = engine.roundMoney(user.balance + commissionEarned);

      await conn.query('UPDATE users SET balance = ? WHERE id = ?', [user.balance, user.id]);

      const createdAt = nowIso();
      const createdBets = [];
      for (const item of normalizedItems) {
        const rateUsed = Number(rates[item.gameType]);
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
        await conn.query(
          'INSERT INTO bets (id, market_id, user_id, user_name, game_type, session, number, amount, status, payout, rate_used, created_at, settled_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
          [bet.id, bet.marketId, bet.userId, bet.userName, bet.gameType, bet.session, bet.number, bet.amount, bet.status, bet.payout, bet.rateUsed, bet.createdAt, null]
        );
        createdBets.push(bet);
      }

      await conn.query(
        'INSERT INTO ledger (id, user_id, user_name, type, amount, balance_after, reference_id, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [
          uid('led'), user.id, user.name, 'BET_DEBIT', -totalStake,
          commissionEarned > 0 ? engine.roundMoney(user.balance - commissionEarned) : user.balance,
          createdBets[0].id, `${market.name}: ${createdBets.length} bet(s) placed`, createdAt,
        ]
      );
      if (commissionEarned > 0) {
        await conn.query(
          'INSERT INTO ledger (id, user_id, user_name, type, amount, balance_after, reference_id, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
          [uid('led'), user.id, user.name, 'AGENT_COMMISSION', commissionEarned, user.balance, createdBets[0].id, `${user.commissionPct}% Khaiwal commission`, createdAt]
        );
      }

      await this._insertAudit(conn, actor, 'BET_PLACED', `Placed ${createdBets.length} bet(s) (${totalStake}) in ${market.name} for ${user.name}.`);
      await this._bumpSync(conn);
      return { createdBets, totalStake, commissionEarned, userBalance: user.balance };
    });
  }

  async cancelBet(betId, actor) {
    return this._withTx(async (conn) => {
      const [bRows] = await conn.query('SELECT * FROM bets WHERE id = ? FOR UPDATE', [betId]);
      if (!bRows.length) throw new Error('Bet not found.');
      const bet = mapBetRow(bRows[0]);
      if (bet.status !== 'PENDING') throw new Error('Only PENDING bets can be cancelled & refunded.');

      const [uRows] = await conn.query('SELECT * FROM users WHERE id = ? FOR UPDATE', [bet.userId]);
      if (!uRows.length) throw new Error('Player account not found.');
      const user = mapUserRow(uRows[0]);

      const settledAt = nowIso();
      bet.status = 'CANCELLED';
      bet.settledAt = settledAt;
      user.balance = engine.roundMoney(user.balance + bet.amount);

      await conn.query('UPDATE bets SET status = ?, settled_at = ? WHERE id = ?', ['CANCELLED', settledAt, bet.id]);
      await conn.query('UPDATE users SET balance = ? WHERE id = ?', [user.balance, user.id]);
      await conn.query(
        'INSERT INTO ledger (id, user_id, user_name, type, amount, balance_after, reference_id, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [uid('led'), user.id, user.name, 'BET_REFUND', bet.amount, user.balance, bet.id, `Admin cancelled & refunded ${bet.gameType} (${bet.number})`, settledAt]
      );
      await this._insertAudit(conn, actor, 'BET_CANCELLED', `Cancelled & refunded bet ${bet.id} (${bet.amount}) for ${user.name}.`);
      await this._bumpSync(conn);
      return { bet, userBalance: user.balance };
    });
  }

  async previewMarketResult({ marketId, session, panna }) {
    await this.init();
    const { rates } = await this._getSettings();
    const [mRows] = await this.pool.query('SELECT * FROM markets WHERE id = ? LIMIT 1', [marketId]);
    if (!mRows.length) throw new Error('Market not found.');
    const market = mapMarketRow(mRows[0]);

    const cleanSession = String(session || '').toUpperCase();
    if (cleanSession !== 'OPEN' && cleanSession !== 'CLOSE') throw new Error('Session must be OPEN or CLOSE.');
    if (cleanSession === 'OPEN' && market.openPanna) throw new Error(`Open result (${market.openPanna}) is already declared.`);
    if (cleanSession === 'CLOSE' && !market.openPanna) throw new Error('Cannot declare CLOSE before OPEN result.');
    if (cleanSession === 'CLOSE' && market.closePanna) throw new Error(`Close result (${market.closePanna}) is already declared.`);

    const candidateResult = cleanSession === 'OPEN'
      ? engine.computeMarketResultNumbers(panna, null)
      : engine.computeMarketResultNumbers(market.openPanna, panna);

    const [bRows] = await this.pool.query('SELECT * FROM bets WHERE market_id = ? AND status = ?', [marketId, 'PENDING']);
    const simulation = engine.simulateSettlement(bRows.map(mapBetRow), candidateResult, rates, true);
    return { market, session: cleanSession, candidateResult, simulation };
  }

  async declareMarketResult({ marketId, session, panna }, actor) {
    return this._withTx(async (conn) => {
      const { rates } = await this._getSettings(conn);
      const [mRows] = await conn.query('SELECT * FROM markets WHERE id = ? FOR UPDATE', [marketId]);
      if (!mRows.length) throw new Error('Market not found.');
      const market = mapMarketRow(mRows[0]);

      const cleanSession = String(session || '').toUpperCase();
      if (cleanSession !== 'OPEN' && cleanSession !== 'CLOSE') throw new Error('Session must be OPEN or CLOSE.');
      if (cleanSession === 'OPEN' && market.openPanna) throw new Error(`Open result (${market.openPanna}) is already declared.`);
      if (cleanSession === 'CLOSE' && !market.openPanna) throw new Error('Cannot declare CLOSE before OPEN result.');
      if (cleanSession === 'CLOSE' && market.closePanna) throw new Error(`Close result (${market.closePanna}) is already declared.`);

      const candidateResult = cleanSession === 'OPEN'
        ? engine.computeMarketResultNumbers(panna, null)
        : engine.computeMarketResultNumbers(market.openPanna, panna);

      const [bRows] = await conn.query('SELECT * FROM bets WHERE market_id = ? AND status = ? FOR UPDATE', [marketId, 'PENDING']);
      const pendingBets = bRows.map(mapBetRow);
      const simulation = engine.simulateSettlement(pendingBets, candidateResult, rates, true);
      const settledAt = nowIso();
      const evalMap = new Map(simulation.evaluations.map((e) => [e.betId, e]));

      for (const bet of pendingBets) {
        const ev = evalMap.get(bet.id);
        if (!ev) continue;
        await conn.query(
          'UPDATE bets SET status = ?, payout = ?, rate_used = ?, settled_at = ? WHERE id = ?',
          [ev.status, ev.payout, ev.rateUsed, settledAt, bet.id]
        );
        if (ev.status === 'WON' && ev.payout > 0) {
          const [uRows] = await conn.query('SELECT * FROM users WHERE id = ? FOR UPDATE', [bet.userId]);
          if (uRows.length) {
            const newBal = engine.roundMoney(Number(uRows[0].balance) + ev.payout);
            await conn.query('UPDATE users SET balance = ? WHERE id = ?', [newBal, bet.userId]);
            await conn.query(
              'INSERT INTO ledger (id, user_id, user_name, type, amount, balance_after, reference_id, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
              [uid('led'), bet.userId, uRows[0].name, 'WIN_CREDIT', ev.payout, newBal, bet.id, `${market.name} ${bet.gameType} (${bet.number}) WIN`, settledAt]
            );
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

      await conn.query(
        'UPDATE markets SET open_panna = ?, open_ank = ?, close_panna = ?, close_ank = ?, jodi = ?, status = ?, betting_locked = ?, updated_at = ? WHERE id = ?',
        [market.openPanna, market.openAnk, market.closePanna, market.closeAnk, market.jodi, market.status, market.bettingLocked ? 1 : 0, settledAt, market.id]
      );
      await this._insertAudit(
        conn, actor, `RESULT_${cleanSession}`,
        `Declared ${market.name} ${cleanSession}: ${candidateResult.display}. Checked ${simulation.totalChecked} bets, Winners: ${simulation.winningCount}, Payout: ${simulation.totalPayout}.`
      );
      await this._bumpSync(conn);
      return { market, result: candidateResult, settlement: simulation };
    });
  }

  async rollbackMarketResult(marketId, actor) {
    return this._withTx(async (conn) => {
      const [mRows] = await conn.query('SELECT * FROM markets WHERE id = ? FOR UPDATE', [marketId]);
      if (!mRows.length) throw new Error('Market not found.');
      const market = mapMarketRow(mRows[0]);
      if (!market.openPanna) throw new Error('Market has no declared result to roll back.');

      const [bRows] = await conn.query(
        'SELECT * FROM bets WHERE market_id = ? AND status IN (?, ?) FOR UPDATE',
        [marketId, 'WON', 'LOST']
      );
      const rolledAt = nowIso();
      let reversedCount = 0;
      let reversedPayout = 0;

      for (const r of bRows) {
        const bet = mapBetRow(r);
        if (bet.status === 'WON' && bet.payout > 0) {
          const [uRows] = await conn.query('SELECT * FROM users WHERE id = ? FOR UPDATE', [bet.userId]);
          if (uRows.length) {
            const newBal = engine.roundMoney(Number(uRows[0].balance) - bet.payout);
            await conn.query('UPDATE users SET balance = ? WHERE id = ?', [newBal, bet.userId]);
            await conn.query(
              'INSERT INTO ledger (id, user_id, user_name, type, amount, balance_after, reference_id, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
              [uid('led'), bet.userId, uRows[0].name, 'ROLLBACK_DEBIT', -bet.payout, newBal, bet.id, `Rollback ${market.name} result payout`, rolledAt]
            );
          }
          reversedPayout = engine.roundMoney(reversedPayout + bet.payout);
        }
        await conn.query('UPDATE bets SET status = ?, payout = 0, settled_at = NULL WHERE id = ?', ['PENDING', bet.id]);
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

      await conn.query(
        'UPDATE markets SET open_panna = NULL, open_ank = NULL, close_panna = NULL, close_ank = NULL, jodi = NULL, status = ?, betting_locked = 0, updated_at = ? WHERE id = ?',
        ['OPEN', rolledAt, marketId]
      );
      await this._insertAudit(conn, actor, 'RESULT_ROLLBACK', `Rolled back ${market.name} (${prevDisplay}). Reverted ${reversedCount} bets.`);
      await this._bumpSync(conn);
      return { market, reversedCount, reversedPayout };
    });
  }

  async updateRates(newRates, actor) {
    return this._withTx(async (conn) => {
      const { rates } = await this._getSettings(conn);
      const updated = { ...rates };
      for (const key of Object.keys(engine.DEFAULT_RATES)) {
        if (newRates[key] !== undefined) {
          const val = Number(newRates[key]);
          if (!Number.isFinite(val) || val <= 0 || val > 100000) throw new Error(`Invalid rate for ${key}.`);
          updated[key] = engine.roundMoney(val);
        }
      }
      await conn.query(
        'REPLACE INTO app_settings (setting_key, setting_value, updated_at) VALUES (?, ?, ?)',
        ['rates', JSON.stringify(updated), nowIso()]
      );
      await this._insertAudit(conn, actor, 'RATES_UPDATE', 'Updated game payout rates.');
      await this._bumpSync(conn);
      return updated;
    });
  }

  async updateConfig(patch, actor) {
    return this._withTx(async (conn) => {
      const { config } = await this._getSettings(conn);
      const cfg = { ...config };
      if (patch.notice !== undefined) cfg.notice = security.sanitizeText(String(patch.notice), 260);
      if (patch.minBet !== undefined && Number(patch.minBet) >= 1) cfg.minBet = engine.roundMoney(Number(patch.minBet));
      if (patch.maxBet !== undefined && Number(patch.maxBet) >= cfg.minBet) cfg.maxBet = engine.roundMoney(Number(patch.maxBet));
      if (patch.allowRegistration !== undefined) cfg.allowRegistration = Boolean(patch.allowRegistration);
      if (patch.maintenanceMode !== undefined) cfg.maintenanceMode = Boolean(patch.maintenanceMode);
      cfg.syncVersion = Number(cfg.syncVersion || 0) + 1;

      await conn.query(
        'REPLACE INTO app_settings (setting_key, setting_value, updated_at) VALUES (?, ?, ?)',
        ['config', JSON.stringify(cfg), nowIso()]
      );
      await this._insertAudit(conn, actor, 'CONFIG_UPDATE', 'Updated global notice / limits / controls.');
      return cfg;
    });
  }

  async listStaff() {
    await this.init();
    const [rows] = await this.pool.query('SELECT * FROM admins ORDER BY role ASC, username ASC');
    return rows.map((r) => sanitizeStaffForClient({
      id: r.id,
      username: r.username,
      displayName: r.display_name,
      role: r.role,
      blocked: Boolean(r.blocked),
      canDeclareResult: Boolean(r.can_declare_result),
      updatedAt: r.updated_at,
    }));
  }

  async createStaff({ username, displayName, password, role, canDeclareResult }, actor) {
    const cleanUsername = security.sanitizeText(username, 40).toLowerCase().replace(/[^a-z0-9_.-]/g, '');
    if (cleanUsername.length < 3) throw new Error('Username must be at least 3 characters.');
    const cleanDisplay = security.sanitizeText(displayName || cleanUsername.toUpperCase(), 60);
    if (typeof password !== 'string' || password.length < 6) throw new Error('Password must be at least 6 characters.');
    const cleanRole = role === 'ADMIN' ? 'ADMIN' : 'SUBUSER';

    return this._withTx(async (conn) => {
      const [ex] = await conn.query('SELECT id FROM admins WHERE LOWER(username) = LOWER(?)', [cleanUsername]);
      if (ex.length) throw new Error(`Staff username "${cleanUsername}" already exists.`);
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
      await conn.query(
        'INSERT INTO admins (id, username, display_name, role, blocked, can_declare_result, password_hash, token_version, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [staff.id, staff.username, staff.displayName, staff.role, 0, staff.canDeclareResult ? 1 : 0, staff.passwordHash, 1, staff.updatedAt]
      );
      await this._insertAudit(conn, actor, 'STAFF_CREATE', `Created ${cleanRole} "${cleanUsername}".`);
      await this._bumpSync(conn);
      return sanitizeStaffForClient(staff);
    });
  }

  async updateStaff({ staffId, blocked, canDeclareResult, newPassword }, actor) {
    return this._withTx(async (conn) => {
      const [rows] = await conn.query('SELECT * FROM admins WHERE id = ? FOR UPDATE', [staffId]);
      if (!rows.length) throw new Error('Staff account not found.');
      const r = rows[0];
      if (r.id === 'adm_1' && blocked) throw new Error('Cannot block primary Super Admin.');

      let nextBlocked = Boolean(r.blocked);
      let nextCanDeclare = Boolean(r.can_declare_result);
      let nextHash = r.password_hash;
      let nextTv = Number(r.token_version || 1);

      if (blocked !== undefined) {
        nextBlocked = Boolean(blocked);
        if (nextBlocked) nextTv += 1;
      }
      if (canDeclareResult !== undefined && r.role !== 'ADMIN') {
        nextCanDeclare = Boolean(canDeclareResult);
      }
      if (newPassword && String(newPassword).trim()) {
        if (String(newPassword).length < 6) throw new Error('Password must be at least 6 characters.');
        nextHash = security.hashPassword(String(newPassword));
        nextTv += 1;
      }
      const updatedAt = nowIso();
      await conn.query(
        'UPDATE admins SET blocked = ?, can_declare_result = ?, password_hash = ?, token_version = ?, updated_at = ? WHERE id = ?',
        [nextBlocked ? 1 : 0, nextCanDeclare ? 1 : 0, nextHash, nextTv, updatedAt, r.id]
      );
      await this._insertAudit(conn, actor, 'STAFF_UPDATE', `Updated staff ${r.username}.`);
      await this._bumpSync(conn);
      return sanitizeStaffForClient({
        id: r.id,
        username: r.username,
        displayName: r.display_name,
        role: r.role,
        blocked: nextBlocked,
        canDeclareResult: nextCanDeclare,
        updatedAt,
      });
    });
  }

  async findAgentByCodeOrId(codeOrId) {
    await this.init();
    const raw = String(codeOrId || '').trim();
    if (!raw) return null;
    const phoneClean = raw.replace(/\D/g, '') || '__none__';
    const [rows] = await this.pool.query(
      'SELECT * FROM users WHERE id = ? OR LOWER(agent_code) = LOWER(?) OR phone = ? LIMIT 1',
      [raw, raw, phoneClean]
    );
    return rows.length ? sanitizeUserForClient(mapUserRow(rows[0])) : null;
  }

  async listCrmCards({ marketId = '', userId = '', entryDate = '', msgNo = '' } = {}) {
    await this.init();
    const where = ['status <> ?'];
    const params = ['DELETED'];
    if (marketId) { where.push('market_id = ?'); params.push(marketId); }
    if (userId) { where.push('user_id = ?'); params.push(userId); }
    if (entryDate) { where.push('entry_date = ?'); params.push(entryDate); }
    if (msgNo && msgNo !== 'ALL') { where.push('msg_no = ?'); params.push(msgNo); }
    const cleanDate = entryDate || todayDateStr();

    const [
      { config },
      [rows],
      [mRows],
      [mrRows],
    ] = await Promise.all([
      this._getSettings(),
      this.pool.query(`SELECT * FROM crm_cards WHERE ${where.join(' AND ')} ORDER BY created_at DESC LIMIT 300`, params),
      marketId ? this.pool.query('SELECT * FROM markets WHERE id = ? LIMIT 1', [marketId]) : Promise.resolve([[]]),
      marketId ? this.pool.query('SELECT * FROM market_results WHERE market_id = ? AND result_date = ? LIMIT 1', [marketId, cleanDate]) : Promise.resolve([[]]),
    ]);

    const cards = rows.map(mapCardRow);

    const cardNumsMap = new Map();
    if (cards.length > 0) {
      const cardIds = cards.map((c) => c.id);
      const placeholders = cardIds.map(() => '?').join(',');
      const [betRows] = await this.pool.query(
        `SELECT card_id, number FROM bets WHERE card_id IN (${placeholders}) AND status <> ?`,
        [...cardIds, 'CANCELLED']
      );
      for (const br of betRows) {
        if (!cardNumsMap.has(br.card_id)) cardNumsMap.set(br.card_id, []);
        cardNumsMap.get(br.card_id).push(br.number);
      }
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

    let market = mRows.length ? mapMarketRow(mRows[0]) : null;
    if (market) {
      if (mrRows.length) {
        market = {
          ...market,
          openPanna: mrRows[0].open_panna,
          openAnk: mrRows[0].open_ank,
          closePanna: mrRows[0].close_panna,
          closeAnk: mrRows[0].close_ank,
          jodi: mrRows[0].jodi,
        };
      } else if (cleanDate !== todayDateStr()) {
        market = { ...market, openPanna: null, openAnk: null, closePanna: null, closeAnk: null, jodi: null };
      }
    }
    const msgList = Array.from(new Set(cards.map((c) => c.msgNo).filter((v) => v && v !== 'Null')));

    return {
      syncVersion: Number(config.syncVersion || 1),
      cards: enrichedCards,
      msgList,
      totals: { openTotal, closeTotal, grandTotal: engine.roundMoney(openTotal + closeTotal) },
      market,
    };
  }

  async submitCrmCard({ marketId, userId, agentCode, entryDate, msgNo, mode, numberInput, secondNumberInput, amount, pannaFilter, panSession, allowAfterOpen = false }, actor) {
    const expanded = engine.expandCrmEntry({ mode, numberInput, secondNumberInput, amount, pannaFilter, panSession });
    const items = expanded.items;
    const totalAmount = items.reduce((s, i) => engine.roundMoney(s + i.amount), 0);
    const cleanDate = entryDate || todayDateStr();

    return this._withTx(async (conn) => {
      const { rates } = await this._getSettings(conn);
      const [mRows] = await conn.query('SELECT * FROM markets WHERE id = ? FOR UPDATE', [marketId]);
      if (!mRows.length) throw new Error('Market not found.');
      const market = mapMarketRow(mRows[0]);
      if (market.status === 'HOLIDAY' || (!allowAfterOpen && market.status === 'CLOSED')) {
        throw new Error(`Market "${market.name}" is ${market.status}.`);
      }

      const [mrRows] = await conn.query('SELECT open_panna FROM market_results WHERE market_id = ? AND result_date = ? LIMIT 1', [market.id, cleanDate]);
      const openDeclared = (mrRows.length && Boolean(mrRows[0].open_panna)) || (cleanDate === todayDateStr() && market.status === 'OPEN_DECLARED');

      if (!allowAfterOpen) {
        for (const item of items) {
          if (openDeclared && item.session !== 'CLOSE') {
            throw new Error(`Open result already declared for ${market.name}. Enter CLOSE or CLOSE PAN.`);
          }
        }
      }

      const cleanCode = String(agentCode || '').trim();
      const [uRows] = userId
        ? await conn.query('SELECT * FROM users WHERE id = ? FOR UPDATE', [userId])
        : await conn.query('SELECT * FROM users WHERE LOWER(agent_code) = LOWER(?) FOR UPDATE', [cleanCode]);
      if (!uRows.length) throw new Error('Valid Agent ID / Player is required.');
      const user = mapUserRow(uRows[0]);
      if (user.blocked) throw new Error(`Account "${user.name}" is blocked.`);

      // CRM runs on Khata/Udari credit so entries proceed even when balance is low/negative
      user.balance = engine.roundMoney(user.balance - totalAmount);
      await conn.query('UPDATE users SET balance = ? WHERE id = ?', [user.balance, user.id]);

      const createdAt = nowIso();
      const cleanMode = expanded.mode.replace('_', '');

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
        await conn.query(
          'INSERT INTO crm_cards (id, market_id, user_id, agent_code, user_name, entry_date, msg_no, entry_mode, session, display_numbers, amount_per_number, total_amount, item_count, status, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
          [card.id, card.marketId, card.userId, card.agentCode || null, card.userName, card.entryDate, card.msgNo, card.entryMode, card.session, card.displayNumbers, card.amountPerNumber, card.totalAmount, card.itemCount, card.status, card.createdBy, card.createdAt]
        );
        if (!primaryCard) primaryCard = card;

        for (const item of grp.list) {
          const rateUsed = Number(rates[item.gameType]);
          await conn.query(
            'INSERT INTO bets (id, card_id, market_id, user_id, user_name, game_type, session, number, amount, status, payout, rate_used, created_at, settled_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
            [uid('bet'), cardId, market.id, user.id, user.name, item.gameType, item.session, item.number, item.amount, 'PENDING', 0, rateUsed, createdAt, null]
          );
        }
      }

      await conn.query(
        'INSERT INTO ledger (id, user_id, user_name, type, amount, balance_after, reference_id, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [uid('led'), user.id, user.name, 'BET_DEBIT', -totalAmount, user.balance, primaryCard.id, `${market.name} ${cleanMode} (${items.length} nos × ${amount})`, createdAt]
      );
      await this._insertAudit(conn, actor, 'CRM_ENTRY', `${cleanMode} [${primaryCard.displayNumbers}] ₹${amount} (${market.name})`);
      const syncVersion = await this._bumpSync(conn);
      return { card: primaryCard, userBalance: user.balance, syncVersion };
    });
  }

  async editCrmCard({ cardId, numberInput, amount }, actor) {
    return this._withTx(async (conn) => {
      const { rates } = await this._getSettings(conn);
      const [cRows] = await conn.query('SELECT * FROM crm_cards WHERE id = ? AND status <> ? FOR UPDATE', [cardId, 'DELETED']);
      if (!cRows.length) throw new Error('Entry card not found.');
      const card = mapCardRow(cRows[0]);

      const [bRows] = await conn.query('SELECT * FROM bets WHERE card_id = ? FOR UPDATE', [cardId]);
      if (bRows.some((b) => b.status !== 'PENDING')) throw new Error('Cannot edit a card that has already been settled.');

      const [uRows] = await conn.query('SELECT * FROM users WHERE id = ? FOR UPDATE', [card.userId]);
      if (!uRows.length) throw new Error('Agent/User not found.');
      const user = mapUserRow(uRows[0]);

      const newItems = engine.resolveEditedCardItems({
        card,
        existingBets: bRows.map(mapBetRow),
        numberInput,
        amount,
      });

      const newTotal = newItems.reduce((s, i) => engine.roundMoney(s + i.amount), 0);
      const delta = engine.roundMoney(newTotal - card.totalAmount);

      user.balance = engine.roundMoney(user.balance - delta);
      await conn.query('UPDATE users SET balance = ? WHERE id = ?', [user.balance, user.id]);
      await conn.query('DELETE FROM bets WHERE card_id = ?', [cardId]);

      const now = nowIso();
      for (const item of newItems) {
        const rateUsed = Number(rates[item.gameType]);
        await conn.query(
          'INSERT INTO bets (id, card_id, market_id, user_id, user_name, game_type, session, number, amount, status, payout, rate_used, created_at, settled_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
          [uid('bet'), cardId, card.marketId, user.id, user.name, item.gameType, item.session, item.number, item.amount, 'PENDING', 0, rateUsed, now, null]
        );
      }

      card.displayNumbers = (card.entryMode === 'CHOKADA' || card.entryMode === 'JODI')
        ? (numberInput !== undefined ? String(numberInput).trim() : card.displayNumbers)
        : newItems.map((i) => i.number).join(', ');
      card.amountPerNumber = engine.roundMoney(Number(amount !== undefined ? amount : card.amountPerNumber));
      card.totalAmount = newTotal;
      card.itemCount = newItems.length;

      await conn.query(
        'UPDATE crm_cards SET display_numbers = ?, amount_per_number = ?, total_amount = ?, item_count = ? WHERE id = ?',
        [card.displayNumbers, card.amountPerNumber, card.totalAmount, card.itemCount, cardId]
      );
      if (delta !== 0) {
        await conn.query(
          'INSERT INTO ledger (id, user_id, user_name, type, amount, balance_after, reference_id, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
          [uid('led'), user.id, user.name, delta > 0 ? 'BET_DEBIT' : 'BET_REFUND', -delta, user.balance, cardId, `Edited ${card.entryMode} card`, now]
        );
      }
      await this._insertAudit(conn, actor, 'CRM_CARD_EDIT', `Edited card ${cardId}: [${card.displayNumbers}]`);
      const syncVersion = await this._bumpSync(conn);
      return { card, userBalance: user.balance, syncVersion };
    });
  }

  async deleteCrmCard(cardId, actor) {
    return this._withTx(async (conn) => {
      const [cRows] = await conn.query('SELECT * FROM crm_cards WHERE id = ? AND status <> ? FOR UPDATE', [cardId, 'DELETED']);
      if (!cRows.length) throw new Error('Entry card not found.');
      const card = mapCardRow(cRows[0]);

      const [bRows] = await conn.query('SELECT * FROM bets WHERE card_id = ? FOR UPDATE', [cardId]);
      if (bRows.some((b) => b.status === 'WON' || b.status === 'LOST')) throw new Error('Cannot delete a settled card.');

      const now = nowIso();
      let refund = 0;
      for (const b of bRows) {
        if (b.status === 'PENDING') refund = engine.roundMoney(refund + Number(b.amount));
      }
      await conn.query('UPDATE bets SET status = ?, settled_at = ? WHERE card_id = ? AND status = ?', ['CANCELLED', now, cardId, 'PENDING']);
      await conn.query('UPDATE crm_cards SET status = ? WHERE id = ?', ['DELETED', cardId]);

      let userBal = 0;
      const [uRows] = await conn.query('SELECT * FROM users WHERE id = ? FOR UPDATE', [card.userId]);
      if (uRows.length) {
        userBal = engine.roundMoney(Number(uRows[0].balance) + refund);
        if (refund > 0) {
          await conn.query('UPDATE users SET balance = ? WHERE id = ?', [userBal, card.userId]);
          await conn.query(
            'INSERT INTO ledger (id, user_id, user_name, type, amount, balance_after, reference_id, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
            [uid('led'), card.userId, uRows[0].name, 'BET_REFUND', refund, userBal, cardId, `Deleted ${card.entryMode} card (${card.displayNumbers})`, now]
          );
        }
      }
      await this._insertAudit(conn, actor, 'CRM_CARD_DELETE', `Deleted card ${cardId} & refunded ${refund}.`);
      const syncVersion = await this._bumpSync(conn);
      return { refunded: refund, userBalance: userBal, syncVersion };
    });
  }

  async deleteManyCrmCards(cardIds, actor) {
    const ids = Array.isArray(cardIds) ? Array.from(new Set(cardIds.filter(Boolean))) : [];
    if (!ids.length) throw new Error('Select at least one card to delete.');

    return this._withTx(async (conn) => {
      const now = nowIso();
      let deletedCount = 0;
      let totalRefund = 0;

      for (const cardId of ids) {
        const [cRows] = await conn.query('SELECT * FROM crm_cards WHERE id = ? AND status <> ? FOR UPDATE', [cardId, 'DELETED']);
        if (!cRows.length) continue;
        const card = mapCardRow(cRows[0]);

        const [bRows] = await conn.query('SELECT * FROM bets WHERE card_id = ? FOR UPDATE', [cardId]);
        if (bRows.some((b) => b.status === 'WON' || b.status === 'LOST')) {
          throw new Error(`Cannot delete settled card ${card.entryMode} (${card.displayNumbers}).`);
        }

        let refund = 0;
        for (const b of bRows) {
          if (b.status === 'PENDING') refund = engine.roundMoney(refund + Number(b.amount));
        }
        await conn.query('UPDATE bets SET status = ?, settled_at = ? WHERE card_id = ? AND status = ?', ['CANCELLED', now, cardId, 'PENDING']);
        await conn.query('UPDATE crm_cards SET status = ? WHERE id = ?', ['DELETED', cardId]);

        if (refund > 0) {
          const [uRows] = await conn.query('SELECT * FROM users WHERE id = ? FOR UPDATE', [card.userId]);
          if (uRows.length) {
            const userBal = engine.roundMoney(Number(uRows[0].balance) + refund);
            await conn.query('UPDATE users SET balance = ? WHERE id = ?', [userBal, card.userId]);
            await conn.query(
              'INSERT INTO ledger (id, user_id, user_name, type, amount, balance_after, reference_id, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
              [uid('led'), card.userId, uRows[0].name, 'BET_REFUND', refund, userBal, cardId, `Bulk deleted ${card.entryMode} card (${card.displayNumbers})`, now]
            );
          }
        }
        deletedCount += 1;
        totalRefund = engine.roundMoney(totalRefund + refund);
      }

      if (deletedCount === 0) throw new Error('No eligible active cards found to delete.');
      await this._insertAudit(conn, actor, 'CRM_CARDS_BULK_DELETE', `Deleted ${deletedCount} card(s) & refunded ${totalRefund}.`);
      const syncVersion = await this._bumpSync(conn);
      return { deletedCount, refunded: totalRefund, syncVersion };
    });
  }

  async saveMsgBatch({ marketId, userId, entryDate }, actor) {
    return this._withTx(async (conn) => {
      const where = ['status <> ?'];
      const params = ['DELETED'];
      if (marketId) { where.push('market_id = ?'); params.push(marketId); }
      if (userId) { where.push('user_id = ?'); params.push(userId); }
      if (entryDate) { where.push('entry_date = ?'); params.push(entryDate); }

      const [rows] = await conn.query(`SELECT id, msg_no FROM crm_cards WHERE ${where.join(' AND ')} FOR UPDATE`, params);
      const existingNums = rows.map((r) => {
        const m = String(r.msg_no || '').match(/(\d+)/);
        return m ? Number(m[1]) : 0;
      });
      const nextNum = (existingNums.length ? Math.max(...existingNums) : 0) + 1;
      const msgLabel = `MSG #${nextNum}`;
      let updatedCount = 0;
      for (const r of rows) {
        if (!r.msg_no || r.msg_no === 'Null') {
          await conn.query('UPDATE crm_cards SET msg_no = ? WHERE id = ?', [msgLabel, r.id]);
          updatedCount += 1;
        }
      }
      await this._insertAudit(conn, actor, 'SAVE_MSG', `Saved ${updatedCount} card(s) under ${msgLabel}.`);
      const syncVersion = await this._bumpSync(conn);
      return { msgNo: msgLabel, updatedCount, syncVersion };
    });
  }

  async submitCrmBulkPaste({ marketId, userId, agentCode, entryDate, msgNo, text, panSession = 'OPEN', allowAfterOpen = false }, actor) {
    const parsed = engine.parseBulkBetText(text, panSession === 'CLOSE' ? 'CLOSE' : 'OPEN');
    const cleanDate = entryDate || todayDateStr();

    return this._withTx(async (conn) => {
      const { rates } = await this._getSettings(conn);
      const [mRows] = await conn.query('SELECT * FROM markets WHERE id = ? FOR UPDATE', [marketId]);
      if (!mRows.length) throw new Error('Market not found.');
      const market = mapMarketRow(mRows[0]);
      if (market.status === 'HOLIDAY' || (!allowAfterOpen && market.status === 'CLOSED')) {
        throw new Error(`Market "${market.name}" is ${market.status}.`);
      }
      const [mrRows] = await conn.query('SELECT open_panna FROM market_results WHERE market_id = ? AND result_date = ? LIMIT 1', [market.id, cleanDate]);
      const openDeclared = (mrRows.length && Boolean(mrRows[0].open_panna)) || (cleanDate === todayDateStr() && market.status === 'OPEN_DECLARED');
      if (!allowAfterOpen && openDeclared && parsed.some((it) => it.session !== 'CLOSE')) {
        throw new Error(`Open result already declared for ${market.name}. Paste under CLOSE session.`);
      }

      const cleanCode = String(agentCode || '').trim();
      const [uRows] = userId
        ? await conn.query('SELECT * FROM users WHERE id = ? FOR UPDATE', [userId])
        : await conn.query('SELECT * FROM users WHERE LOWER(agent_code) = LOWER(?) FOR UPDATE', [cleanCode]);
      if (!uRows.length) throw new Error('Valid Agent ID / Player is required.');
      const user = mapUserRow(uRows[0]);
      if (user.blocked) throw new Error(`Account "${user.name}" is blocked.`);

      const totalAmount = parsed.reduce((s, i) => engine.roundMoney(s + i.amount), 0);
      user.balance = engine.roundMoney(user.balance - totalAmount);
      await conn.query('UPDATE users SET balance = ? WHERE id = ?', [user.balance, user.id]);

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
      let firstCardId = null;
      let cardCount = 0;
      for (const grp of groupsMap.values()) {
        const cardId = uid('crd');
        if (!firstCardId) firstCardId = cardId;
        cardCount += 1;
        const grpTotal = grp.items.reduce((s, i) => engine.roundMoney(s + i.amount), 0);
        const displayNumbers = grp.items.length > 6
          ? `${grp.items.slice(0, 4).map((i) => i.number).join(', ')} (${grp.items.length} nos)`
          : grp.items.map((i) => i.number).join(', ');
        await conn.query(
          'INSERT INTO crm_cards (id, market_id, user_id, agent_code, user_name, entry_date, msg_no, entry_mode, session, display_numbers, amount_per_number, total_amount, item_count, status, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
          [cardId, market.id, user.id, user.agentCode || null, user.name, cleanDate, msgNo || 'Null', grp.entryMode, grp.session, displayNumbers, grp.amountPerNumber, grpTotal, grp.items.length, 'ACTIVE', actor, createdAt]
        );
        for (const item of grp.items) {
          const rateUsed = Number(rates[item.gameType]);
          await conn.query(
            'INSERT INTO bets (id, card_id, market_id, user_id, user_name, game_type, session, number, amount, status, payout, rate_used, created_at, settled_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
            [uid('bet'), cardId, market.id, user.id, user.name, item.gameType, item.session, item.number, item.amount, 'PENDING', 0, rateUsed, createdAt, null]
          );
        }
      }

      await conn.query(
        'INSERT INTO ledger (id, user_id, user_name, type, amount, balance_after, reference_id, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [uid('led'), user.id, user.name, 'BET_DEBIT', -totalAmount, user.balance, firstCardId, `${market.name} BULK PASTE (${parsed.length} nos)`, createdAt]
      );
      await this._insertAudit(conn, actor, 'CRM_BULK_PASTE', `Pasted ${parsed.length} bets (${cardCount} cards, ₹${totalAmount}) in ${market.name}`);
      const syncVersion = await this._bumpSync(conn);
      return { cardCount, itemCount: parsed.length, totalAmount, userId: user.id, userBalance: user.balance, syncVersion };
    });
  }

  async addPayment({ agentIdOrCode, entryDate, marketId, paymentMedium, transactionHead, transactionType, amount, note }, actor) {
    const cleanAmt = engine.roundMoney(Number(amount));
    if (!Number.isFinite(cleanAmt) || cleanAmt <= 0) throw new Error('Payment amount must be greater than zero.');
    const txType = transactionType === 'DEBIT' ? 'DEBIT' : 'CREDIT';
    const cleanCode = String(agentIdOrCode || '').trim();

    return this._withTx(async (conn) => {
      const [uRows] = await conn.query(
        'SELECT * FROM users WHERE id = ? OR LOWER(agent_code) = LOWER(?) FOR UPDATE',
        [cleanCode, cleanCode]
      );
      if (!uRows.length) throw new Error('Valid Agent ID / Code is required.');
      const user = mapUserRow(uRows[0]);

      let marketName = 'All Markets';
      let finalMarketId = null;
      if (marketId) {
        const [mRows] = await conn.query('SELECT id, name FROM markets WHERE id = ? LIMIT 1', [marketId]);
        if (mRows.length) {
          finalMarketId = mRows[0].id;
          marketName = mRows[0].name;
        }
      }

      user.balance = txType === 'CREDIT'
        ? engine.roundMoney(user.balance + cleanAmt)
        : engine.roundMoney(user.balance - cleanAmt);
      await conn.query('UPDATE users SET balance = ? WHERE id = ?', [user.balance, user.id]);

      const now = nowIso();
      const payment = {
        id: uid('pay'),
        userId: user.id,
        agentCode: user.agentCode || '',
        agentName: user.name,
        entryDate: entryDate || todayDateStr(),
        marketId: finalMarketId,
        marketName,
        paymentMedium: security.sanitizeText(paymentMedium || 'CASH', 32),
        transactionHead: security.sanitizeText(transactionHead || 'COLLECTION', 32),
        transactionType: txType,
        amount: cleanAmt,
        note: security.sanitizeText(note || '', 260),
        createdBy: actor,
        createdAt: now,
      };
      await conn.query(
        'INSERT INTO payments (id, user_id, agent_code, agent_name, entry_date, market_id, market_name, payment_medium, transaction_head, transaction_type, amount, note, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [payment.id, payment.userId, payment.agentCode || null, payment.agentName, payment.entryDate, payment.marketId, payment.marketName, payment.paymentMedium, payment.transactionHead, payment.transactionType, payment.amount, payment.note, payment.createdBy, payment.createdAt]
      );
      await conn.query(
        'INSERT INTO ledger (id, user_id, user_name, type, amount, balance_after, reference_id, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [uid('led'), user.id, user.name, txType === 'CREDIT' ? 'DEPOSIT' : 'WITHDRAW', txType === 'CREDIT' ? cleanAmt : -cleanAmt, user.balance, payment.id, `${payment.paymentMedium} · ${payment.transactionHead}${payment.note ? ` — ${payment.note}` : ''}`, now]
      );
      await this._insertAudit(conn, actor, `PAYMENT_${txType}`, `${txType} ${cleanAmt} via ${payment.paymentMedium} for ${user.name}.`);
      await this._bumpSync(conn);
      return { payment, user: sanitizeUserForClient(user) };
    });
  }

  async listPayments() {
    await this.init();
    const [rows] = await this.pool.query('SELECT * FROM payments ORDER BY created_at DESC LIMIT 200');
    return rows.map(mapPaymentRow);
  }

  async deletePayment({ paymentId }, actor) {
    return this._withTx(async (conn) => {
      const [pRows] = await conn.query('SELECT * FROM payments WHERE id = ? FOR UPDATE', [paymentId]);
      if (!pRows.length) throw new Error('Payment record not found.');
      const removed = mapPaymentRow(pRows[0]);
      await conn.query('DELETE FROM payments WHERE id = ?', [paymentId]);

      let userBalance = 0;
      const [uRows] = await conn.query('SELECT * FROM users WHERE id = ? FOR UPDATE', [removed.userId]);
      if (uRows.length) {
        const delta = removed.transactionType === 'CREDIT' ? -removed.amount : removed.amount;
        userBalance = engine.roundMoney(Number(uRows[0].balance) + delta);
        await conn.query('UPDATE users SET balance = ? WHERE id = ?', [userBalance, removed.userId]);
        await conn.query(
          'INSERT INTO ledger (id, user_id, user_name, type, amount, balance_after, reference_id, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
          [uid('led'), removed.userId, uRows[0].name, 'PAYMENT_REVERT', delta, userBalance, removed.id, `Reverted ${removed.transactionType} ${removed.paymentMedium} (${removed.amount})`, nowIso()]
        );
      }
      await this._insertAudit(conn, actor, 'PAYMENT_DELETE', `Deleted ${removed.transactionType} payment ${removed.amount} for ${removed.agentName}.`);
      const syncVersion = await this._bumpSync(conn);
      return { removed, userBalance, syncVersion };
    });
  }

  async getAgentDailyResult({ agentCode, marketId, entryDate, cutClose = 0 }) {
    await this.init();
    const cleanCode = String(agentCode || '').trim();
    const phoneClean = cleanCode.replace(/\D/g, '') || '__none__';
    const [[uRows], [mRows]] = await Promise.all([
      this.pool.query(
        'SELECT * FROM users WHERE id = ? OR LOWER(agent_code) = LOWER(?) OR phone = ? LIMIT 1',
        [cleanCode, cleanCode, phoneClean]
      ),
      this.pool.query('SELECT * FROM markets WHERE id = ? LIMIT 1', [marketId]),
    ]);
    if (!uRows.length) throw new Error('Enter a valid Agent Code (e.g. 098).');
    if (!mRows.length) throw new Error('Select a Market.');
    const user = mapUserRow(uRows[0]);
    const market = mapMarketRow(mRows[0]);

    const cleanDate = entryDate || todayDateStr();
    const refId = `daily_${market.id}_${cleanDate}`;
    const [
      { rates },
      [mrRows],
      [cRows],
      [bRows],
      [pRows],
      [lRows],
    ] = await Promise.all([
      this._getSettings(),
      this.pool.query('SELECT * FROM market_results WHERE market_id = ? AND result_date = ? LIMIT 1', [market.id, cleanDate]),
      this.pool.query('SELECT id, entry_date FROM crm_cards WHERE user_id = ? AND market_id = ?', [user.id, market.id]),
      this.pool.query('SELECT * FROM bets WHERE user_id = ? AND market_id = ?', [user.id, market.id]),
      this.pool.query('SELECT * FROM payments WHERE user_id = ? AND entry_date = ? AND (market_id IS NULL OR market_id = ?)', [user.id, cleanDate, market.id]),
      this.pool.query('SELECT id, amount FROM ledger WHERE user_id = ? AND reference_id = ? LIMIT 1', [user.id, refId]),
    ]);

    const effectiveMarket = mrRows.length
      ? {
          ...market,
          openPanna: mrRows[0].open_panna,
          openAnk: mrRows[0].open_ank,
          closePanna: mrRows[0].close_panna,
          closeAnk: mrRows[0].close_ank,
          jodi: mrRows[0].jodi,
        }
      : (cleanDate === todayDateStr()
        ? market
        : { ...market, openPanna: null, openAnk: null, closePanna: null, closeAnk: null, jodi: null });

    const cardDateMap = new Map(cRows.map((c) => [c.id, c.entry_date]));
    const matchedBets = bRows.map(mapBetRow).filter((b) => {
      const bDate = (b.cardId && cardDateMap.get(b.cardId)) || String(b.createdAt || '').slice(0, 10);
      return bDate === cleanDate;
    });
    const matchedPayments = pRows.map(mapPaymentRow);

    const alreadyAdded = lRows.length > 0;
    const sheetStake = matchedBets.filter((b) => b.status !== 'CANCELLED').reduce((s, b) => engine.roundMoney(s + b.amount), 0);
    const sheetWonPaid = matchedBets.filter((b) => b.status === 'WON').reduce((s, b) => engine.roundMoney(s + (b.payout || 0)), 0);
    const postedDelta = alreadyAdded ? Number(lRows[0].amount || 0) : 0;
    const openingBalanceBeforeSheet = engine.roundMoney(user.balance - postedDelta + sheetStake - sheetWonPaid);

    const report = engine.computeAgentDailyResult({
      bets: matchedBets,
      payments: matchedPayments,
      market: effectiveMarket,
      user: { ...user, balance: openingBalanceBeforeSheet },
      entryDate: cleanDate,
      rates,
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
    await this.init();
    const [rows] = await this.pool.query('SELECT * FROM market_results ORDER BY result_date DESC, updated_at DESC LIMIT 200');
    return rows.map(mapMarketResultRow);
  }

  async previewDateResult({ marketId, resultDate, openPanna, closePanna, jodi }) {
    await this.init();
    const { rates } = await this._getSettings();
    const [mRows] = await this.pool.query('SELECT * FROM markets WHERE id = ? LIMIT 1', [marketId]);
    if (!mRows.length) throw new Error('Select a valid Market.');
    const market = mapMarketRow(mRows[0]);
    const cleanDate = resultDate || todayDateStr();
    const cleanOpen = String(openPanna || '').trim();
    const cleanClose = String(closePanna || '').trim() || null;
    const cleanJodi = String(jodi || '').trim() || null;

    if (!cleanOpen) throw new Error('Enter 3-digit Open Panna.');
    const computed = engine.computeMarketResultNumbers(cleanOpen, cleanClose, cleanJodi);

    const [cRows] = await this.pool.query('SELECT id, entry_date FROM crm_cards WHERE market_id = ?', [market.id]);
    const cardDateMap = new Map(cRows.map((c) => [c.id, c.entry_date]));
    const [bRows] = await this.pool.query('SELECT * FROM bets WHERE market_id = ? AND status <> ?', [market.id, 'CANCELLED']);
    const matchingBets = bRows.map(mapBetRow).filter((b) => {
      const bDate = (b.cardId && cardDateMap.get(b.cardId)) || String(b.createdAt || '').slice(0, 10);
      return bDate === cleanDate;
    });

    const simulation = engine.simulateSettlement(
      matchingBets,
      { openPanna: computed.openPanna, closePanna: computed.closePanna, jodi: computed.jodi },
      rates,
      false
    );
    const display = `${computed.openPanna}/${computed.closePanna || '***'}(${computed.jodi || `${computed.openAnk}*`})`;
    return { market, resultDate: cleanDate, computed, display, simulation };
  }

  async saveDateResult({ marketId, resultDate, openPanna, closePanna, jodi }, actor) {
    const cleanDate = resultDate || todayDateStr();
    const cleanOpen = String(openPanna || '').trim();
    const cleanClose = String(closePanna || '').trim() || null;
    const cleanJodi = String(jodi || '').trim() || null;
    if (!cleanOpen) throw new Error('Enter 3-digit Open Panna.');
    const computed = engine.computeMarketResultNumbers(cleanOpen, cleanClose, cleanJodi);

    return this._withTx(async (conn) => {
      const { rates } = await this._getSettings(conn);
      const [mRows] = await conn.query('SELECT * FROM markets WHERE id = ? FOR UPDATE', [marketId]);
      if (!mRows.length) throw new Error('Select a valid Market.');
      const market = mapMarketRow(mRows[0]);
      const now = nowIso();

      const [existing] = await conn.query(
        'SELECT * FROM market_results WHERE market_id = ? AND result_date = ? FOR UPDATE',
        [market.id, cleanDate]
      );
      const isUpdate = existing.length > 0;
      let resultEntry;
      if (isUpdate) {
        resultEntry = {
          id: existing[0].id,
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
        await conn.query(
          'UPDATE market_results SET open_panna = ?, open_ank = ?, close_panna = ?, close_ank = ?, jodi = ?, declared_by = ?, updated_at = ? WHERE id = ?',
          [computed.openPanna, computed.openAnk, computed.closePanna, computed.closeAnk, computed.jodi, actor, now, existing[0].id]
        );
      } else {
        resultEntry = {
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
        await conn.query(
          'INSERT INTO market_results (id, market_id, market_name, result_date, open_panna, open_ank, close_panna, close_ank, jodi, declared_by, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
          [resultEntry.id, market.id, market.name, cleanDate, computed.openPanna, computed.openAnk, computed.closePanna, computed.closeAnk, computed.jodi, actor, now]
        );
      }

      if (cleanDate === todayDateStr()) {
        const nextStatus = computed.closePanna ? 'CLOSED' : 'OPEN_DECLARED';
        await conn.query(
          'UPDATE markets SET open_panna = ?, open_ank = ?, close_panna = ?, close_ank = ?, jodi = ?, status = ?, betting_locked = ?, updated_at = ? WHERE id = ?',
          [computed.openPanna, computed.openAnk, computed.closePanna, computed.closeAnk, computed.jodi, nextStatus, computed.closePanna ? 1 : 0, now, market.id]
        );
      }

      const [cRows] = await conn.query('SELECT id, entry_date FROM crm_cards WHERE market_id = ?', [market.id]);
      const cardDateMap = new Map(cRows.map((c) => [c.id, c.entry_date]));

      if (isUpdate) {
        const [settledRows] = await conn.query('SELECT * FROM bets WHERE market_id = ? AND status IN (?, ?) FOR UPDATE', [market.id, 'WON', 'LOST']);
        for (const r of settledRows) {
          const bet = mapBetRow(r);
          const bDate = (bet.cardId && cardDateMap.get(bet.cardId)) || String(bet.createdAt || '').slice(0, 10);
          if (bDate !== cleanDate) continue;
          if (bet.status === 'WON' && bet.payout > 0) {
            const [uRows] = await conn.query('SELECT * FROM users WHERE id = ? FOR UPDATE', [bet.userId]);
            if (uRows.length) {
              const newBal = engine.roundMoney(Number(uRows[0].balance) - bet.payout);
              await conn.query('UPDATE users SET balance = ? WHERE id = ?', [newBal, bet.userId]);
              await conn.query(
                'INSERT INTO ledger (id, user_id, user_name, type, amount, balance_after, reference_id, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
                [uid('led'), bet.userId, uRows[0].name, 'ROLLBACK_DEBIT', -bet.payout, newBal, bet.id, `Re-settle reversal ${market.name} (${cleanDate})`, now]
              );
            }
          }
          await conn.query('UPDATE bets SET status = ?, payout = 0, settled_at = NULL WHERE id = ?', ['PENDING', bet.id]);
        }
      }

      const [bRows] = await conn.query('SELECT * FROM bets WHERE market_id = ? AND status = ? FOR UPDATE', [market.id, 'PENDING']);
      const matchingPending = bRows.map(mapBetRow).filter((b) => {
        const bDate = (b.cardId && cardDateMap.get(b.cardId)) || String(b.createdAt || '').slice(0, 10);
        return bDate === cleanDate;
      });

      const simulation = engine.simulateSettlement(
        matchingPending,
        { openPanna: computed.openPanna, closePanna: computed.closePanna, jodi: computed.jodi },
        rates,
        true
      );
      const evalMap = new Map(simulation.evaluations.map((e) => [e.betId, e]));
      for (const bet of matchingPending) {
        const ev = evalMap.get(bet.id);
        if (!ev) continue;
        await conn.query(
          'UPDATE bets SET status = ?, payout = ?, rate_used = ?, settled_at = ? WHERE id = ?',
          [ev.status, ev.payout, ev.rateUsed, now, bet.id]
        );
        if (ev.status === 'WON' && ev.payout > 0) {
          const [uRows] = await conn.query('SELECT * FROM users WHERE id = ? FOR UPDATE', [bet.userId]);
          if (uRows.length) {
            const newBal = engine.roundMoney(Number(uRows[0].balance) + ev.payout);
            await conn.query('UPDATE users SET balance = ? WHERE id = ?', [newBal, bet.userId]);
            await conn.query(
              'INSERT INTO ledger (id, user_id, user_name, type, amount, balance_after, reference_id, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
              [uid('led'), bet.userId, uRows[0].name, 'WIN_CREDIT', ev.payout, newBal, bet.id, `${market.name} (${cleanDate}) ${bet.gameType} (${bet.number}) WIN`, now]
            );
          }
        }
      }

      const display = `${computed.openPanna}/${computed.closePanna || '***'}(${computed.jodi || `${computed.openAnk}*`})`;
      await this._insertAudit(conn, actor, 'DATE_RESULT_SAVE', `Saved ${market.name} [${cleanDate}]: ${display}.`);
      await this._bumpSync(conn);
      return { resultEntry, display, settlement: simulation };
    });
  }

  async deleteDateResult({ marketId, resultDate }, actor) {
    const cleanDate = resultDate || todayDateStr();
    return this._withTx(async (conn) => {
      const [mrRows] = await conn.query(
        'SELECT * FROM market_results WHERE market_id = ? AND result_date = ? FOR UPDATE',
        [marketId, cleanDate]
      );
      if (!mrRows.length) throw new Error('Result entry not found for that market and date.');
      const removed = mapMarketResultRow(mrRows[0]);
      await conn.query('DELETE FROM market_results WHERE id = ?', [removed.id]);

      const [cRows] = await conn.query('SELECT id, entry_date FROM crm_cards WHERE market_id = ?', [marketId]);
      const cardDateMap = new Map(cRows.map((c) => [c.id, c.entry_date]));
      const [bRows] = await conn.query('SELECT * FROM bets WHERE market_id = ? AND status IN (?, ?) FOR UPDATE', [marketId, 'WON', 'LOST']);
      const now = nowIso();
      let reversedCount = 0;

      for (const r of bRows) {
        const bet = mapBetRow(r);
        const bDate = (bet.cardId && cardDateMap.get(bet.cardId)) || String(bet.createdAt || '').slice(0, 10);
        if (bDate !== cleanDate) continue;
        if (bet.status === 'WON' && bet.payout > 0) {
          const [uRows] = await conn.query('SELECT * FROM users WHERE id = ? FOR UPDATE', [bet.userId]);
          if (uRows.length) {
            const newBal = engine.roundMoney(Number(uRows[0].balance) - bet.payout);
            await conn.query('UPDATE users SET balance = ? WHERE id = ?', [newBal, bet.userId]);
            await conn.query(
              'INSERT INTO ledger (id, user_id, user_name, type, amount, balance_after, reference_id, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
              [uid('led'), bet.userId, uRows[0].name, 'ROLLBACK_DEBIT', -bet.payout, newBal, bet.id, `Rollback ${removed.marketName} (${cleanDate}) result`, now]
            );
          }
        }
        await conn.query('UPDATE bets SET status = ?, payout = 0, settled_at = NULL WHERE id = ?', ['PENDING', bet.id]);
        reversedCount += 1;
      }

      if (cleanDate === todayDateStr()) {
        await conn.query(
          'UPDATE markets SET open_panna = NULL, open_ank = NULL, close_panna = NULL, close_ank = NULL, jodi = NULL, status = ?, betting_locked = 0, updated_at = ? WHERE id = ?',
          ['OPEN', now, marketId]
        );
      }

      await this._insertAudit(conn, actor, 'DATE_RESULT_DELETE', `Deleted result for ${removed.marketName} [${cleanDate}].`);
      await this._bumpSync(conn);
      return { removed, reversedCount };
    });
  }

  async postDailyResultToLedger({ agentCode, marketId, entryDate, cutClose = 0 }, actor) {
    const res = await this.getAgentDailyResult({ agentCode, marketId, entryDate, cutClose });
    if (res.alreadyAdded) {
      throw new Error(`Daily Result for ${res.agent.name} (${res.market.name} · ${res.entryDate}) is already added to ledger.`);
    }
    const refId = `daily_${res.market.id}_${res.entryDate}`;
    return this._withTx(async (conn) => {
      const [uRows] = await conn.query('SELECT * FROM users WHERE id = ? FOR UPDATE', [res.agent.id]);
      if (!uRows.length) throw new Error('Agent not found.');
      const user = mapUserRow(uRows[0]);
      const [dup] = await conn.query('SELECT id FROM ledger WHERE user_id = ? AND reference_id = ? LIMIT 1', [user.id, refId]);
      if (dup.length) throw new Error('Already added to ledger.');

      const netLedgerChange = engine.roundMoney(res.report.grandTotal - user.balance);
      user.balance = res.report.grandTotal;
      await conn.query('UPDATE users SET balance = ? WHERE id = ?', [user.balance, user.id]);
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
      await conn.query(
        'INSERT INTO ledger (id, user_id, user_name, type, amount, balance_after, reference_id, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [ledgerEntry.id, ledgerEntry.userId, ledgerEntry.userName, ledgerEntry.type, ledgerEntry.amount, ledgerEntry.balanceAfter, ledgerEntry.referenceId, ledgerEntry.note, ledgerEntry.createdAt]
      );
      await this._insertAudit(conn, actor, 'DAILY_ADD_LEDGER', `Added Daily Result to ledger: ${res.report.headerText}`);
      await this._bumpSync(conn);
      return { ledgerEntry, user: sanitizeUserForClient(user), report: res.report };
    });
  }

  async revertDailyResultFromLedger({ agentCode, marketId, entryDate }, actor) {
    const cleanCode = String(agentCode || '').trim();
    const phoneClean = cleanCode.replace(/\D/g, '') || '__none__';
    const cleanDate = entryDate || todayDateStr();
    return this._withTx(async (conn) => {
      const [uRows] = await conn.query(
        'SELECT * FROM users WHERE id = ? OR LOWER(agent_code) = LOWER(?) OR phone = ? FOR UPDATE',
        [cleanCode, cleanCode, phoneClean]
      );
      if (!uRows.length) throw new Error('Agent not found.');
      const user = mapUserRow(uRows[0]);
      const [mRows] = await conn.query('SELECT * FROM markets WHERE id = ? LIMIT 1', [marketId]);
      if (!mRows.length) throw new Error('Market not found.');
      const market = mapMarketRow(mRows[0]);

      const refId = `daily_${market.id}_${cleanDate}`;
      const [lRows] = await conn.query('SELECT * FROM ledger WHERE user_id = ? AND reference_id = ? FOR UPDATE', [user.id, refId]);
      if (!lRows.length) throw new Error('Daily Result ledger entry not found.');

      const delta = Number(lRows[0].amount || 0);
      user.balance = engine.roundMoney(user.balance - delta);
      await conn.query('UPDATE users SET balance = ? WHERE id = ?', [user.balance, user.id]);
      await conn.query('DELETE FROM ledger WHERE id = ?', [lRows[0].id]);
      await this._insertAudit(conn, actor, 'DAILY_REVERT_LEDGER', `Reverted Daily Result ledger for ${user.name} (${market.name} · ${cleanDate}).`);
      const syncVersion = await this._bumpSync(conn);
      return { user: sanitizeUserForClient(user), syncVersion };
    });
  }

  async getAllAgentsDailyResult({ marketId, entryDate, cutClose = 0 }) {
    await this.init();
    const [mRows] = await this.pool.query('SELECT * FROM markets WHERE id = ? LIMIT 1', [marketId]);
    if (!mRows.length) throw new Error('Select a Market.');
    const market = mapMarketRow(mRows[0]);
    const cleanDate = entryDate || todayDateStr();
    const refId = `daily_${market.id}_${cleanDate}`;

    const [
      { rates },
      [mrRows],
      [uRows],
      [cRows],
      [bRows],
      [pRows],
      [lRows],
    ] = await Promise.all([
      this._getSettings(),
      this.pool.query('SELECT * FROM market_results WHERE market_id = ? AND result_date = ? LIMIT 1', [market.id, cleanDate]),
      this.pool.query('SELECT * FROM users ORDER BY agent_code ASC, name ASC'),
      this.pool.query('SELECT id, entry_date FROM crm_cards WHERE market_id = ?', [market.id]),
      this.pool.query('SELECT * FROM bets WHERE market_id = ?', [market.id]),
      this.pool.query('SELECT * FROM payments WHERE entry_date = ? AND (market_id IS NULL OR market_id = ?)', [cleanDate, market.id]),
      this.pool.query('SELECT user_id, amount FROM ledger WHERE reference_id = ?', [refId]),
    ]);

    const effectiveMarket = mrRows.length
      ? {
          ...market,
          openPanna: mrRows[0].open_panna,
          openAnk: mrRows[0].open_ank,
          closePanna: mrRows[0].close_panna,
          closeAnk: mrRows[0].close_ank,
          jodi: mrRows[0].jodi,
        }
      : (cleanDate === todayDateStr()
        ? market
        : { ...market, openPanna: null, openAnk: null, closePanna: null, closeAnk: null, jodi: null });

    const cardDateMap = new Map(cRows.map((c) => [c.id, c.entry_date]));
    const allBets = bRows.map(mapBetRow).filter((b) => {
      const bDate = (b.cardId && cardDateMap.get(b.cardId)) || String(b.createdAt || '').slice(0, 10);
      return bDate === cleanDate;
    });
    const allPayments = pRows.map(mapPaymentRow);
    const ledgerByUser = new Map(lRows.map((l) => [l.user_id, Number(l.amount || 0)]));

    const rows = [];
    const totals = { openWork: 0, closeWork: 0, grossWork: 0, commission: 0, netAfterCommission: 0, totalPayment: 0, todayNet: 0, previousBalance: 0, grandTotal: 0 };

    for (const uRow of uRows) {
      const user = mapUserRow(uRow);
      const userBets = allBets.filter((b) => b.userId === user.id);
      const userPayments = allPayments.filter((p) => p.userId === user.id);
      if (user.type !== 'AGENT' && userBets.length === 0 && userPayments.length === 0) continue;

      const alreadyAdded = ledgerByUser.has(user.id);
      const postedDelta = ledgerByUser.get(user.id) || 0;
      const sheetStake = userBets.filter((b) => b.status !== 'CANCELLED').reduce((s, b) => engine.roundMoney(s + b.amount), 0);
      const sheetWonPaid = userBets.filter((b) => b.status === 'WON').reduce((s, b) => engine.roundMoney(s + (b.payout || 0)), 0);
      const openingBal = engine.roundMoney(user.balance - postedDelta + sheetStake - sheetWonPaid);

      const report = engine.computeAgentDailyResult({
        bets: userBets,
        payments: userPayments,
        market: effectiveMarket,
        user: { ...user, balance: openingBal },
        entryDate: cleanDate,
        rates,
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
  MySqlDataStore,
};
