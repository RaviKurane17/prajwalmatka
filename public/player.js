'use strict';

(() => {
  const state = {
    authenticated: false,
    user: null,
    csrfToken: null,
    snapshot: null,
    publicData: null,
    pannas: [],
    syncVersion: 0,
    currentTab: 'play',
    pollTimer: null,
  };

  function el(tag, attrs = {}, children = []) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === 'className') node.className = v;
      else if (k === 'textContent') node.textContent = v;
      else if (k.startsWith('on') && typeof v === 'function') {
        node.addEventListener(k.slice(2).toLowerCase(), v);
      } else if (v !== undefined && v !== null) {
        node.setAttribute(k, String(v));
      }
    }
    const list = Array.isArray(children) ? children : [children];
    for (const child of list) {
      if (child === null || child === undefined) continue;
      if (typeof child === 'string' || typeof child === 'number') {
        node.appendChild(document.createTextNode(String(child)));
      } else {
        node.appendChild(child);
      }
    }
    return node;
  }

  function clearEl(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function fmtMoney(val) {
    const num = Number(val || 0);
    return '₹' + num.toLocaleString('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
  }

  function fmtTime(iso) {
    if (!iso) return '-';
    return new Date(iso).toLocaleString('en-IN', {
      day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit',
    });
  }

  function toast(message, type = 'success') {
    const box = document.getElementById('toast-box');
    const item = el('div', { className: `toast ${type}`, textContent: message });
    box.appendChild(item);
    setTimeout(() => {
      if (item.parentNode) item.parentNode.removeChild(item);
    }, 3600);
  }

  async function api(url, options = {}) {
    const method = (options.method || 'GET').toUpperCase();
    const headers = { ...(options.headers || {}) };
    if (options.body !== undefined) headers['Content-Type'] = 'application/json';
    if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(method) && state.csrfToken) {
      headers['X-CSRF-Token'] = state.csrfToken;
    }

    const res = await fetch(url, {
      method,
      headers,
      credentials: 'same-origin',
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });

    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      if ((res.status === 401 || res.status === 403) && state.authenticated && url.startsWith('/api/player/')) {
        state.authenticated = false;
        showLogin();
      }
      throw new Error(data.error || `Request failed (${res.status})`);
    }
    return data;
  }

  function digitWeight(ch) {
    return ch === '0' ? 10 : Number(ch);
  }

  function analyzeThreeDigits(str) {
    if (!/^[0-9]{3}$/.test(str)) return null;
    const canonical = str.split('').sort((a, b) => digitWeight(a) - digitWeight(b)).join('');
    const [a, b, c] = canonical;
    const type = (a === b && b === c) ? 'TP' : (a === b || b === c || a === c) ? 'DP' : 'SP';
    const ank = String((Number(a) + Number(b) + Number(c)) % 10);
    return { input: str, canonical, isCanonical: str === canonical, type, ank };
  }

  function formatMarketDisplay(m) {
    return `${m.openPanna || 'xxx'} - ${m.jodi || (m.openAnk ? `${m.openAnk}x` : 'xx')} - ${m.closePanna || 'xxx'}`;
  }

  function marketBadge(m) {
    if (m.bettingLocked && m.status !== 'CLOSED') return el('span', { className: 'badge badge-red', textContent: 'LOCKED' });
    if (m.status === 'OPEN') return el('span', { className: 'badge badge-blue', textContent: 'OPEN' });
    if (m.status === 'OPEN_DECLARED') return el('span', { className: 'badge badge-yellow', textContent: 'OPEN DECLARED' });
    if (m.status === 'CLOSED') return el('span', { className: 'badge badge-white', textContent: 'CLOSED' });
    return el('span', { className: 'badge badge-red', textContent: m.status });
  }

  function renderMarketsInto(containerId, markets) {
    const grid = document.getElementById(containerId);
    clearEl(grid);
    for (const m of markets) {
      grid.appendChild(
        el('div', { className: 'market-card' }, [
          el('div', { className: 'market-card-top' }, [
            el('span', { className: 'market-name', textContent: m.name }),
            marketBadge(m),
          ]),
          el('div', { className: 'market-result-box', textContent: formatMarketDisplay(m) }),
          el('div', { className: 'market-meta' }, [
            el('span', { textContent: `Open: ${m.openTime}` }),
            el('span', { textContent: `Close: ${m.closeTime}` }),
          ]),
        ])
      );
    }
  }

  function updateNoticeBar(barId, config) {
    const bar = document.getElementById(barId);
    if (!config) return;
    if (config.maintenanceMode) {
      bar.classList.remove('hidden');
      bar.textContent = 'Notice: Betting is currently paused by Admin for maintenance.';
    } else if (config.notice) {
      bar.classList.remove('hidden');
      bar.textContent = `Notice: ${config.notice}`;
    } else {
      bar.classList.add('hidden');
    }
  }

  function showLogin() {
    document.getElementById('player-login-view').classList.remove('hidden');
    document.getElementById('player-app-shell').classList.add('hidden');
  }

  function showApp() {
    document.getElementById('player-login-view').classList.add('hidden');
    document.getElementById('player-app-shell').classList.remove('hidden');
  }

  async function refreshPublic() {
    const pub = await api('/api/public/bootstrap');
    state.publicData = pub;
    state.syncVersion = pub.syncVersion;
    document.getElementById('public-db-badge').textContent = pub.dbMode === 'MYSQL' ? 'DB: MySQL Live' : 'DB: Local JSON';
    updateNoticeBar('public-notice-bar', pub.config);
    renderMarketsInto('public-markets-grid', pub.markets);
  }

  async function refreshPlayerSnapshot() {
    const snap = await api('/api/player/snapshot');
    state.snapshot = snap;
    state.user = snap.user;
    state.syncVersion = snap.syncVersion;

    document.getElementById('player-wallet-pill').textContent = `Wallet: ${fmtMoney(snap.user.balance)}`;
    document.getElementById('player-name-pill').textContent = `${snap.user.name} (${snap.user.phone})`;
    const minB = Math.max(snap.config.minBet, snap.user.minBet);
    const maxB = Math.min(snap.config.maxBet, snap.user.maxBet);
    document.getElementById('player-limits-badge').textContent = `Min ${fmtMoney(minB)} · Max ${fmtMoney(maxB)}`;

    updateNoticeBar('player-notice-bar', snap.config);
    renderMarketsInto('player-markets-grid', snap.markets);

    // Populate market dropdown (preserve selection)
    const sel = document.getElementById('pb-market');
    const prev = sel.value;
    clearEl(sel);
    sel.appendChild(el('option', { value: '', textContent: '-- Select Market --' }));
    for (const m of snap.markets) {
      sel.appendChild(el('option', {
        value: m.id,
        textContent: `${m.name} (${m.bettingLocked ? 'LOCKED' : m.status})`,
      }));
    }
    if (prev && Array.from(sel.options).some((o) => o.value === prev)) sel.value = prev;
    else sel.value = '';

    // My Bids table
    const bBody = document.getElementById('player-bids-body');
    clearEl(bBody);
    if (snap.bets.length === 0) {
      bBody.appendChild(el('tr', {}, el('td', { colSpan: 9, className: 'muted', textContent: 'No bids placed yet.' })));
    } else {
      for (const b of snap.bets) {
        const badgeCls = b.status === 'WON' ? 'badge-blue'
          : b.status === 'LOST' ? 'badge-red'
            : b.status === 'CANCELLED' ? 'badge-white'
              : 'badge-yellow';
        bBody.appendChild(
          el('tr', {}, [
            el('td', { textContent: fmtTime(b.createdAt) }),
            el('td', { textContent: b.marketName }),
            el('td', { textContent: b.gameType }),
            el('td', { textContent: b.session }),
            el('td', {}, el('code', { textContent: b.number })),
            el('td', { textContent: fmtMoney(b.amount) }),
            el('td', { textContent: `${b.rateUsed}x` }),
            el('td', {}, el('span', { className: `badge ${badgeCls}`, textContent: b.status })),
            el('td', { className: b.payout > 0 ? 'text-blue' : '', textContent: fmtMoney(b.payout) }),
          ])
        );
      }
    }

    // Wallet Requests table
    const wBody = document.getElementById('player-wreq-body');
    clearEl(wBody);
    if (snap.walletRequests.length === 0) {
      wBody.appendChild(el('tr', {}, el('td', { colSpan: 5, className: 'muted', textContent: 'No deposit/withdraw requests yet.' })));
    } else {
      for (const r of snap.walletRequests) {
        const badgeCls = r.status === 'APPROVED' ? 'badge-blue' : r.status === 'REJECTED' ? 'badge-red' : 'badge-yellow';
        wBody.appendChild(
          el('tr', {}, [
            el('td', { textContent: fmtTime(r.createdAt) }),
            el('td', { textContent: r.reqType }),
            el('td', { textContent: fmtMoney(r.amount) }),
            el('td', { textContent: r.reference }),
            el('td', {}, el('span', { className: `badge ${badgeCls}`, textContent: r.status })),
          ])
        );
      }
    }

    // Ledger table
    const lBody = document.getElementById('player-ledger-body');
    clearEl(lBody);
    for (const l of snap.ledger) {
      const isCredit = l.amount >= 0;
      lBody.appendChild(
        el('tr', {}, [
          el('td', { textContent: fmtTime(l.createdAt) }),
          el('td', {}, el('span', { className: isCredit ? 'badge badge-blue' : 'badge badge-red', textContent: l.type })),
          el('td', { className: isCredit ? 'text-blue' : 'text-red', textContent: (isCredit ? '+' : '') + fmtMoney(l.amount) }),
          el('td', { textContent: fmtMoney(l.balanceAfter) }),
          el('td', { textContent: l.note }),
        ])
      );
    }

    // Rates grid
    const rGrid = document.getElementById('player-rates-grid');
    clearEl(rGrid);
    const rateLabels = [
      ['SINGLE', 'Single Ank (0-9)'],
      ['JODI', 'Jodi (00-99)'],
      ['SP', 'Single Panna'],
      ['DP', 'Double Panna'],
      ['TP', 'Triple Panna'],
      ['HALF_SANGAM', 'Half Sangam'],
      ['FULL_SANGAM', 'Full Sangam'],
    ];
    for (const [k, label] of rateLabels) {
      const rate = Number(snap.rates[k] || 0);
      rGrid.appendChild(
        el('div', { className: 'kpi-card' }, [
          el('div', { className: 'kpi-label', textContent: label }),
          el('div', { className: 'kpi-value', textContent: `10 ka ${rate * 10} (${rate}x)` }),
        ])
      );
    }

    updateBetHint();
  }

  async function loadPannaChart() {
    if (state.pannas.length === 0) {
      const res = await api('/api/pannas');
      state.pannas = res.pannas;
    }
    const grid = document.getElementById('player-panna-grid');
    if (grid.childElementCount > 0) return;
    for (const ank of ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0']) {
      const group = state.pannas.filter((p) => p.ank === ank);
      grid.appendChild(
        el('div', { className: 'panna-group-card' }, [
          el('div', { className: 'panna-group-head', textContent: `Ank ${ank} (${group.length})` }),
          el('div', { className: 'panna-chips' }, group.map((p) =>
            el('span', { className: `panna-chip ${p.type}`, textContent: p.panna })
          )),
        ])
      );
    }
  }

  function updateBetHint() {
    const type = document.getElementById('pb-type').value;
    const sess = document.getElementById('pb-session');
    if (type === 'JODI' || type === 'HALF_SANGAM' || type === 'FULL_SANGAM') sess.value = 'FULL';
    else if (sess.value === 'FULL') sess.value = 'OPEN';

    const numVal = document.getElementById('pb-number').value.trim();
    const amt = Number(document.getElementById('pb-amount').value || 0);
    const rates = state.snapshot?.rates || {};
    const rate = Number(rates[type] || 0);

    let extra = '';
    if ((type === 'SP' || type === 'DP' || type === 'TP') && /^[0-9]{3}$/.test(numVal)) {
      const info = analyzeThreeDigits(numVal);
      if (info) {
        extra = info.isCanonical
          ? ` | ${info.type} Ank ${info.ank}`
          : ` | Sort order: ${info.canonical} (${info.type})`;
      }
    }
    document.getElementById('pb-hint').textContent = amt > 0
      ? `Rate: ${rate}x | Potential Win: ${fmtMoney(amt * rate)}${extra}`
      : `Rate for ${type}: ${rate}x${extra}`;
  }

  function startRealtimeSync() {
    if (state.pollTimer) clearInterval(state.pollTimer);
    state.pollTimer = setInterval(async () => {
      if (document.hidden) return;
      try {
        const res = await fetch('/api/sync', { credentials: 'same-origin' });
        if (!res.ok) return;
        const sync = await res.json();
        if (Number(sync.syncVersion) !== Number(state.syncVersion)) {
          if (state.authenticated) {
            await refreshPlayerSnapshot();
          } else {
            await refreshPublic();
          }
        }
      } catch { /* ignore transient network blip */ }
    }, 3000);
  }

  function bindEvents() {
    document.getElementById('tab-signin-btn').addEventListener('click', () => {
      document.getElementById('tab-signin-btn').classList.add('active');
      document.getElementById('tab-signup-btn').classList.remove('active');
      document.getElementById('player-login-form').classList.remove('hidden');
      document.getElementById('player-register-form').classList.add('hidden');
    });

    document.getElementById('tab-signup-btn').addEventListener('click', () => {
      document.getElementById('tab-signup-btn').classList.add('active');
      document.getElementById('tab-signin-btn').classList.remove('active');
      document.getElementById('player-register-form').classList.remove('hidden');
      document.getElementById('player-login-form').classList.add('hidden');
    });

    document.getElementById('fill-player-demo-btn').addEventListener('click', () => {
      document.getElementById('pl-login-phone').value = '9876543210';
      document.getElementById('pl-login-pass').value = 'Player@123';
    });

    document.getElementById('player-login-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const res = await api('/api/player/login', {
          method: 'POST',
          body: {
            phone: document.getElementById('pl-login-phone').value,
            password: document.getElementById('pl-login-pass').value,
          },
        });
        state.authenticated = true;
        state.user = res.user;
        state.csrfToken = res.csrfToken;
        showApp();
        await refreshPlayerSnapshot();
        toast('Welcome back!');
      } catch (err) {
        toast(err.message, 'error');
      }
    });

    document.getElementById('player-register-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const res = await api('/api/player/register', {
          method: 'POST',
          body: {
            name: document.getElementById('pl-reg-name').value,
            phone: document.getElementById('pl-reg-phone').value,
            password: document.getElementById('pl-reg-pass').value,
          },
        });
        state.authenticated = true;
        state.user = res.user;
        state.csrfToken = res.csrfToken;
        showApp();
        await refreshPlayerSnapshot();
        toast('Account created! Submit a Deposit Request to add points.');
      } catch (err) {
        toast(err.message, 'error');
      }
    });

    document.getElementById('player-logout-btn').addEventListener('click', async () => {
      try {
        await api('/api/player/logout', { method: 'POST' });
      } catch { /* ignore */ }
      state.authenticated = false;
      state.csrfToken = null;
      showLogin();
      await refreshPublic();
      toast('Signed out.', 'info');
    });

    document.querySelectorAll('.nav-btn').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const tab = btn.dataset.tab;
        state.currentTab = tab;
        document.querySelectorAll('.nav-btn').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
        document.querySelectorAll('.tab-panel').forEach((p) => p.classList.toggle('active', p.id === `tab-${tab}`));
        if (tab === 'rates') await loadPannaChart();
      });
    });

    document.getElementById('player-refresh-btn').addEventListener('click', async () => {
      await refreshPlayerSnapshot();
      toast('Live data synced.');
    });

    document.getElementById('pb-type').addEventListener('change', updateBetHint);
    document.getElementById('pb-number').addEventListener('input', updateBetHint);
    document.getElementById('pb-amount').addEventListener('input', updateBetHint);

    document.getElementById('player-bet-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const res = await api('/api/player/bets', {
          method: 'POST',
          body: {
            marketId: document.getElementById('pb-market').value,
            gameType: document.getElementById('pb-type').value,
            session: document.getElementById('pb-session').value,
            number: document.getElementById('pb-number').value.trim(),
            amount: Number(document.getElementById('pb-amount').value),
          },
        });
        document.getElementById('pb-number').value = '';
        await refreshPlayerSnapshot();
        toast(`Bet placed! Total stake: ${fmtMoney(res.totalStake)}`);
      } catch (err) {
        toast(err.message, 'error');
      }
    });

    document.getElementById('player-wreq-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await api('/api/player/wallet-request', {
          method: 'POST',
          body: {
            reqType: document.getElementById('pw-type').value,
            amount: Number(document.getElementById('pw-amount').value),
            reference: document.getElementById('pw-ref').value.trim(),
          },
        });
        document.getElementById('pw-amount').value = '';
        document.getElementById('pw-ref').value = '';
        await refreshPlayerSnapshot();
        toast('Wallet request submitted for Admin approval.');
      } catch (err) {
        toast(err.message, 'error');
      }
    });
  }

  async function init() {
    bindEvents();
    try {
      const me = await api('/api/player/me');
      if (me.authenticated) {
        state.authenticated = true;
        state.user = me.user;
        state.csrfToken = me.csrfToken;
        showApp();
        await refreshPlayerSnapshot();
      } else {
        showLogin();
        await refreshPublic();
      }
    } catch {
      showLogin();
      await refreshPublic().catch(() => {});
    }
    startRealtimeSync();
  }

  init();
})();
