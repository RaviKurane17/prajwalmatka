'use strict';

const path = require('node:path');
const os = require('node:os');
const { JsonDataStore } = require('./store');
const { MySqlDataStore } = require('./store-mysql');

function hasMySqlConfig() {
  return Boolean(
    process.env.MYSQL_URL ||
    process.env.DATABASE_URL ||
    process.env.MYSQL_HOST
  );
}

let cachedStore = null;

function getDataStore(options = {}) {
  if (options.store) return options.store;
  if (cachedStore && !options.dbPath) return cachedStore;

  let store;
  if (hasMySqlConfig() && !options.forceJson) {
    store = new MySqlDataStore(MySqlDataStore.buildPoolConfigFromEnv());
  } else {
    const defaultPath = process.env.VERCEL
      ? path.join(os.tmpdir(), 'matka-db.json')
      : path.join(__dirname, '..', 'data', 'db.json');
    store = new JsonDataStore(options.dbPath || defaultPath);
  }

  if (!options.dbPath && !options.forceJson) {
    cachedStore = store;
  }
  return store;
}

module.exports = {
  getDataStore,
  hasMySqlConfig,
};
