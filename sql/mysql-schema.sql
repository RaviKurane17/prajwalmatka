-- Matka Admin & Player Management System — MySQL 8+ / TiDB Cloud Schema

CREATE TABLE IF NOT EXISTS admins (
  id VARCHAR(40) PRIMARY KEY,
  username VARCHAR(60) NOT NULL UNIQUE,
  display_name VARCHAR(80) NOT NULL,
  role VARCHAR(20) NOT NULL DEFAULT 'ADMIN',
  password_hash VARCHAR(255) NOT NULL,
  token_version INT NOT NULL DEFAULT 1,
  updated_at VARCHAR(40) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS app_settings (
  setting_key VARCHAR(40) PRIMARY KEY,
  setting_value LONGTEXT NOT NULL,
  updated_at VARCHAR(40) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS markets (
  id VARCHAR(40) PRIMARY KEY,
  name VARCHAR(80) NOT NULL UNIQUE,
  open_time VARCHAR(10) NOT NULL,
  close_time VARCHAR(10) NOT NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'OPEN',
  betting_locked TINYINT(1) NOT NULL DEFAULT 0,
  open_panna VARCHAR(3) NULL,
  open_ank VARCHAR(1) NULL,
  close_panna VARCHAR(3) NULL,
  close_ank VARCHAR(1) NULL,
  jodi VARCHAR(2) NULL,
  updated_at VARCHAR(40) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS users (
  id VARCHAR(40) PRIMARY KEY,
  name VARCHAR(80) NOT NULL,
  phone VARCHAR(20) NOT NULL UNIQUE,
  password_hash VARCHAR(255) NOT NULL,
  type VARCHAR(16) NOT NULL DEFAULT 'PLAYER',
  commission_pct DECIMAL(5,2) NOT NULL DEFAULT 0.00,
  balance DECIMAL(14,2) NOT NULL DEFAULT 0.00,
  min_bet DECIMAL(12,2) NOT NULL DEFAULT 10.00,
  max_bet DECIMAL(12,2) NOT NULL DEFAULT 50000.00,
  blocked TINYINT(1) NOT NULL DEFAULT 0,
  token_version INT NOT NULL DEFAULT 1,
  created_at VARCHAR(40) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS bets (
  id VARCHAR(40) PRIMARY KEY,
  market_id VARCHAR(40) NOT NULL,
  user_id VARCHAR(40) NOT NULL,
  user_name VARCHAR(80) NOT NULL,
  game_type VARCHAR(24) NOT NULL,
  session VARCHAR(12) NOT NULL,
  number VARCHAR(16) NOT NULL,
  amount DECIMAL(12,2) NOT NULL,
  status VARCHAR(16) NOT NULL DEFAULT 'PENDING',
  payout DECIMAL(14,2) NOT NULL DEFAULT 0.00,
  rate_used DECIMAL(10,2) NOT NULL,
  created_at VARCHAR(40) NOT NULL,
  settled_at VARCHAR(40) NULL,
  INDEX idx_bets_market_status (market_id, status),
  INDEX idx_bets_user_created (user_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS wallet_requests (
  id VARCHAR(40) PRIMARY KEY,
  user_id VARCHAR(40) NOT NULL,
  user_name VARCHAR(80) NOT NULL,
  req_type VARCHAR(16) NOT NULL,
  amount DECIMAL(12,2) NOT NULL,
  reference VARCHAR(120) NOT NULL,
  status VARCHAR(16) NOT NULL DEFAULT 'PENDING',
  admin_note VARCHAR(200) NULL,
  created_at VARCHAR(40) NOT NULL,
  processed_at VARCHAR(40) NULL,
  INDEX idx_wreq_status (status, created_at),
  INDEX idx_wreq_user (user_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS ledger (
  id VARCHAR(40) PRIMARY KEY,
  user_id VARCHAR(40) NOT NULL,
  user_name VARCHAR(80) NOT NULL,
  type VARCHAR(30) NOT NULL,
  amount DECIMAL(14,2) NOT NULL,
  balance_after DECIMAL(14,2) NOT NULL,
  reference_id VARCHAR(60) NOT NULL,
  note VARCHAR(255) NOT NULL,
  created_at VARCHAR(40) NOT NULL,
  INDEX idx_ledger_user (user_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS audit_logs (
  id VARCHAR(40) PRIMARY KEY,
  actor VARCHAR(80) NOT NULL,
  action VARCHAR(40) NOT NULL,
  details VARCHAR(320) NOT NULL,
  created_at VARCHAR(40) NOT NULL,
  INDEX idx_audit_created (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
