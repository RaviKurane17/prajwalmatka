'use strict';

(() => {
  const state = {
    authenticated: false,
    user: null,
    csrfToken: null,
    dashboard: null,
    users: [],
    rates: {},
    pannas: [],
    syncVersion: 0,
    currentTab: 'dashboard',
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
      if (res.status === 401 && state.authenticated) {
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

  function showLogin() {
    document.getElementById('login-view').classList.remove('hidden');
    document.getElementById('app-shell').classList.add('hidden');
  }

  function showApp() {
    document.getElementById('login-view').classList.add('hidden');
    document.getElementById('app-shell').classList.remove('hidden');
    document.getElementById('admin-badge').textContent = `${state.user.username} (${state.user.role})`;
  }

  function formatMarketDisplay(m) {
    return `${m.openPanna || 'xxx'} - ${m.jodi || (m.openAnk ? `${m.openAnk}x` : 'xx')} - ${m.closePanna || 'xxx'}`;
  }

  function statusBadge(status) {
    if (status === 'OPEN') return el('span', { className: 'badge badge-blue', textContent: 'OPEN' });
    if (status === 'OPEN_DECLARED') return el('span', { className: 'badge badge-yellow', textContent: 'OPEN DECLARED' });
    if (status === 'CLOSED') return el('span', { className: 'badge badge-white', textContent: 'SETTLED' });
    return el('span', { className: 'badge badge-red', textContent: status });
  }

  function populateDropdowns() {
    const markets = state.dashboard?.markets || [];
    const users = state.users || [];

    for (const id of ['res-market', 'bet-market', 'bulk-market', 'exp-market', 'filter-bet-market']) {
      const sel = document.getElementById(id);
      const prev = sel.value;
      clearEl(sel);
      if (id === 'filter-bet-market') sel.appendChild(el('option', { value: '', textContent: 'All Markets' }));
      for (const m of markets) {
        sel.appendChild(el('option', { value: m.id, textContent: `${m.name} (${m.status})` }));
      }
      if (prev && Array.from(sel.options).some((o) => o.value === prev)) sel.value = prev;
    }

    for (const id of ['bet-user', 'bulk-user', 'wal-user']) {
      const sel = document.getElementById(id);
      const prev = sel.value;
      clearEl(sel);
      for (const u of users) {
        sel.appendChild(el('option', {
          value: u.id,
          textContent: `${u.name} [${u.type}${u.blocked ? '·BLOCKED' : ''}] (${fmtMoney(u.balance)})`,
        }));
      }
      if (prev && Array.from(sel.options).some((o) => o.value === prev)) sel.value = prev;
    }
  }

  async function refreshAllData() {
    const [dash, usersRes] = await Promise.all([api('/api/dashboard'), api('/api/users')]);
    state.dashboard = dash;
    state.rates = dash.rates;
    state.users = usersRes.users;
    state.syncVersion = dash.syncVersion;

    const dbLabel = dash.dbMode === 'MYSQL' ? 'DB: MySQL Live' : 'DB: Local JSON';
    document.getElementById('db-mode-badge').textContent = dbLabel;
    document.getElementById('sec-db-mode').textContent = dash.dbMode === 'MYSQL'
      ? 'MySQL (ACID Transactions Enabled)'
      : 'Local JSON Demo (Set MYSQL_URL / MYSQL_HOST for MySQL)';

    populateDropdowns();
    renderDashboard();
    renderConfigForm();
    renderMarketsTable();
    await renderUsersWalletAndLedger();
    renderRatesForm();
  }

  function renderConfigForm() {
    const cfg = state.dashboard?.config;
    if (!cfg) return;
    document.getElementById('cfg-notice').value = cfg.notice || '';
    document.getElementById('cfg-min-bet').value = cfg.minBet ?? 10;
    document.getElementById('cfg-max-bet').value = cfg.maxBet ?? 50000;
    document.getElementById('cfg-reg').value = String(Boolean(cfg.allowRegistration));
    document.getElementById('cfg-maint').value = String(Boolean(cfg.maintenanceMode));
  }

  function renderDashboard() {
    const s = state.dashboard.summary;
    const kpiBox = document.getElementById('dashboard-kpis');
    clearEl(kpiBox);

    const kpis = [
      { label: 'Total Collection', value: fmtMoney(s.totalCollection), cls: '' },
      { label: 'Total Winning Payout', value: fmtMoney(s.totalPayout), cls: 'red' },
      { label: 'Net House P/L', value: fmtMoney(s.netHouseProfit), cls: s.netHouseProfit >= 0 ? '' : 'red' },
      { label: 'Pending Exposure Stake', value: `${fmtMoney(s.pendingVolume)} (${s.pendingCount})`, cls: 'yellow' },
      { label: 'Wallet Requests Pending', value: `${s.pendingWalletRequests} req(s)`, cls: s.pendingWalletRequests > 0 ? 'red' : '' },
      { label: 'Users Wallet Pool', value: `${fmtMoney(s.totalPlayerBalances)} (${s.totalUsers} accts)`, cls: '' },
    ];

    for (const k of kpis) {
      kpiBox.appendChild(
        el('div', { className: `kpi-card ${k.cls}` }, [
          el('div', { className: 'kpi-label', textContent: k.label }),
          el('div', { className: 'kpi-value', textContent: k.value }),
        ])
      );
    }

    const mGrid = document.getElementById('dashboard-markets');
    clearEl(mGrid);
    for (const m of state.dashboard.markets) {
      mGrid.appendChild(
        el('div', { className: 'market-card' }, [
          el('div', { className: 'market-card-top' }, [
            el('span', { className: 'market-name', textContent: m.name }),
            statusBadge(m.status),
          ]),
          el('div', { className: 'market-result-box', textContent: formatMarketDisplay(m) }),
          el('div', { className: 'market-meta' }, [
            el('span', { textContent: `Open ${m.openTime} · Close ${m.closeTime}` }),
            el('span', { textContent: m.bettingLocked ? 'LOCKED' : `${m.stats.pendingCount} pending` }),
          ]),
          el('div', { className: 'market-meta' }, [
            el('span', { textContent: `Coll: ${fmtMoney(m.stats.collection)}` }),
            el('span', {
              className: m.stats.netProfit >= 0 ? 'text-blue' : 'text-red',
              textContent: `Net: ${fmtMoney(m.stats.netProfit)}`,
            }),
          ]),
        ])
      );
    }
  }

  function renderMarketsTable() {
    const tbody = document.getElementById('markets-table-body');
    clearEl(tbody);
    for (const m of state.dashboard.markets) {
      const btnRow = el('div', { className: 'btn-row' });

      if (m.status !== 'CLOSED' && m.status !== 'HOLIDAY') {
        btnRow.appendChild(
          el('button', {
            type: 'button',
            className: m.bettingLocked ? 'btn btn-blue btn-sm' : 'btn btn-yellow btn-sm',
            textContent: m.bettingLocked ? 'Unlock Bets' : 'Lock Bets',
            onClick: async () => {
              try {
                await api('/api/markets/lock', {
                  method: 'POST',
                  body: { marketId: m.id, locked: !m.bettingLocked },
                });
                toast(`${m.name} betting ${!m.bettingLocked ? 'locked' : 'unlocked'}.`);
                await refreshAllData();
              } catch (err) {
                toast(err.message, 'error');
              }
            },
          })
        );
      }

      if (m.status !== 'CLOSED') {
        const isHoliday = m.status === 'HOLIDAY';
        btnRow.appendChild(
          el('button', {
            type: 'button',
            className: 'btn btn-outline btn-sm',
            textContent: isHoliday ? 'Reopen' : 'Holiday',
            onClick: async () => {
              try {
                await api('/api/markets/holiday', {
                  method: 'POST',
                  body: { marketId: m.id, isHoliday: !isHoliday },
                });
                toast(`${m.name} status updated.`);
                await refreshAllData();
              } catch (err) {
                toast(err.message, 'error');
              }
            },
          })
        );
      }

      if (m.openPanna) {
        btnRow.appendChild(
          el('button', {
            type: 'button',
            className: 'btn btn-red btn-sm',
            textContent: 'Rollback',
            onClick: async () => {
              if (!window.confirm(`Rollback declared result for ${m.name}? Winning payouts will be reversed.`)) return;
              try {
                const res = await api('/api/results/rollback', { method: 'POST', body: { marketId: m.id } });
                toast(`Rolled back ${m.name}: ${res.reversedCount} bets reset.`);
                document.getElementById('result-preview-box').classList.add('hidden');
                await refreshAllData();
              } catch (err) {
                toast(err.message, 'error');
              }
            },
          })
        );
      }

      tbody.appendChild(
        el('tr', {}, [
          el('td', { textContent: m.name }),
          el('td', { textContent: `${m.openTime} - ${m.closeTime}` }),
          el('td', {}, el('code', { textContent: formatMarketDisplay(m) })),
          el('td', {}, statusBadge(m.status)),
          el('td', {}, el('span', { className: m.bettingLocked ? 'badge badge-red' : 'badge badge-blue', textContent: m.bettingLocked ? 'LOCKED' : 'OPEN' })),
          el('td', { textContent: fmtMoney(m.stats.collection) }),
          el('td', { textContent: fmtMoney(m.stats.payout) }),
          el('td', { className: m.stats.netProfit >= 0 ? 'text-blue' : 'text-red', textContent: fmtMoney(m.stats.netProfit) }),
          el('td', {}, btnRow),
        ])
      );
    }
  }

  async function loadBetsTable() {
    const marketId = document.getElementById('filter-bet-market').value;
    const status = document.getElementById('filter-bet-status').value;
    const params = new URLSearchParams();
    if (marketId) params.set('marketId', marketId);
    if (status) params.set('status', status);

    const data = await api(`/api/bets?${params.toString()}`);
    const tbody = document.getElementById('bets-table-body');
    clearEl(tbody);

    if (data.bets.length === 0) {
      tbody.appendChild(el('tr', {}, el('td', { colSpan: 11, className: 'muted', textContent: 'No bets matching filter.' })));
      return;
    }

    for (const b of data.bets) {
      const badgeCls = b.status === 'WON' ? 'badge-blue'
        : b.status === 'LOST' ? 'badge-red'
          : b.status === 'CANCELLED' ? 'badge-white'
            : 'badge-yellow';

      const ctrlCell = el('td');
      if (b.status === 'PENDING') {
        ctrlCell.appendChild(
          el('button', {
            type: 'button',
            className: 'btn btn-red btn-sm',
            textContent: 'Cancel & Refund',
            onClick: async () => {
              if (!window.confirm(`Cancel bet ${b.gameType} (${b.number}) for ${b.userName} and refund ${fmtMoney(b.amount)}?`)) return;
              try {
                await api('/api/bets/cancel', { method: 'POST', body: { betId: b.id } });
                toast(`Bet refunded to ${b.userName}.`);
                await refreshAllData();
                await loadBetsTable();
              } catch (err) {
                toast(err.message, 'error');
              }
            },
          })
        );
      } else {
        ctrlCell.textContent = '-';
      }

      tbody.appendChild(
        el('tr', {}, [
          el('td', { textContent: fmtTime(b.createdAt) }),
          el('td', { textContent: b.marketName }),
          el('td', { textContent: b.userName }),
          el('td', { textContent: b.gameType }),
          el('td', { textContent: b.session }),
          el('td', {}, el('code', { textContent: b.number })),
          el('td', { textContent: fmtMoney(b.amount) }),
          el('td', { textContent: `${b.rateUsed}x` }),
          el('td', {}, el('span', { className: `badge ${badgeCls}`, textContent: b.status })),
          el('td', { className: b.payout > 0 ? 'text-blue' : '', textContent: fmtMoney(b.payout) }),
          ctrlCell,
        ])
      );
    }
  }

  async function loadExposure() {
    const marketId = document.getElementById('exp-market').value;
    const session = document.getElementById('exp-session').value;
    const ankCap = document.getElementById('exp-ank-cap').value || 0;
    const jodiCap = document.getElementById('exp-jodi-cap').value || 0;

    const params = new URLSearchParams({ marketId, session, ankCap, jodiCap });
    const data = await api(`/api/exposure?${params.toString()}`);
    const exp = data.exposure;

    const strip = document.getElementById('exposure-summary-strip');
    clearEl(strip);
    const items = [
      { label: `${exp.session} Single Coll.`, value: fmtMoney(exp.totals.totalSingleCollection), cls: '' },
      { label: `${exp.session} Panna Coll.`, value: fmtMoney(exp.totals.totalPannaCollection), cls: '' },
      { label: 'Jodi Collection', value: fmtMoney(exp.totals.totalJodiCollection), cls: '' },
      { label: 'Total Pending Pool', value: fmtMoney(exp.totals.grandPendingCollection), cls: 'yellow' },
      {
        label: 'Worst Panna Scenario',
        value: exp.maxSessionLossOutcome
          ? `${exp.maxSessionLossOutcome.panna} (${fmtMoney(exp.maxSessionLossOutcome.netProfit)})`
          : '-',
        cls: exp.maxSessionLossOutcome && exp.maxSessionLossOutcome.netProfit < 0 ? 'red' : '',
      },
    ];
    for (const it of items) {
      strip.appendChild(
        el('div', { className: `kpi-card ${it.cls}` }, [
          el('div', { className: 'kpi-label', textContent: it.label }),
          el('div', { className: 'kpi-value', textContent: it.value }),
        ])
      );
    }

    const ankBody = document.getElementById('exp-ank-body');
    clearEl(ankBody);
    for (const row of exp.ankAnalysis) {
      const trCls = row.netProfitSingleOnly < 0 ? 'row-danger' : row.cutAmount > 0 ? 'row-warn' : '';
      ankBody.appendChild(
        el('tr', { className: trCls }, [
          el('td', {}, el('strong', { textContent: row.digit })),
          el('td', { textContent: fmtMoney(row.stake) }),
          el('td', { textContent: fmtMoney(row.potentialPayout) }),
          el('td', { className: row.netProfitSingleOnly < 0 ? 'text-red' : 'text-blue', textContent: fmtMoney(row.netProfitSingleOnly) }),
          el('td', { className: row.cutAmount > 0 ? 'text-red' : '', textContent: fmtMoney(row.cutAmount) }),
          el('td', { textContent: fmtMoney(row.retainedStake) }),
        ])
      );
    }

    const pannaBody = document.getElementById('exp-panna-risk-body');
    clearEl(pannaBody);
    for (const p of exp.highestRiskOutcomes) {
      pannaBody.appendChild(
        el('tr', { className: p.netProfit < 0 ? 'row-danger' : '' }, [
          el('td', {}, el('code', { textContent: p.panna })),
          el('td', { textContent: p.type }),
          el('td', { textContent: p.ank }),
          el('td', { textContent: fmtMoney(p.pannaStake) }),
          el('td', { textContent: fmtMoney(p.totalPayout) }),
          el('td', { className: p.netProfit < 0 ? 'text-red' : 'text-blue', textContent: fmtMoney(p.netProfit) }),
        ])
      );
    }

    const matrix = document.getElementById('jodi-matrix');
    clearEl(matrix);
    for (const j of exp.jodiAnalysis) {
      let cellCls = 'jodi-cell';
      if (j.stake > 0) {
        if (j.netProfit < 0) cellCls += ' danger';
        else if (j.cutAmount > 0) cellCls += ' warn';
        else cellCls += ' active';
      }
      matrix.appendChild(
        el('div', {
          className: cellCls,
          title: `Jodi ${j.jodi} | Stake: ${fmtMoney(j.stake)} | Payout: ${fmtMoney(j.potentialPayout)} | Cut: ${fmtMoney(j.cutAmount)}`,
        }, [
          el('div', { className: 'jodi-num', textContent: j.jodi }),
          el('div', { className: 'jodi-amt', textContent: j.stake > 0 ? fmtMoney(j.stake) : '-' }),
        ])
      );
    }
  }

  async function renderUsersWalletAndLedger() {
    const [wreqRes, ledgerRes] = await Promise.all([
      api('/api/wallet-requests'),
      api('/api/ledger'),
    ]);

    // Wallet Requests Queue
    const wBody = document.getElementById('wreq-table-body');
    clearEl(wBody);
    if (wreqRes.requests.length === 0) {
      wBody.appendChild(el('tr', {}, el('td', { colSpan: 7, className: 'muted', textContent: 'No wallet requests.' })));
    } else {
      for (const r of wreqRes.requests) {
        const badgeCls = r.status === 'APPROVED' ? 'badge-blue' : r.status === 'REJECTED' ? 'badge-red' : 'badge-yellow';
        const actCell = el('td');
        if (r.status === 'PENDING') {
          actCell.appendChild(
            el('div', { className: 'btn-row' }, [
              el('button', {
                type: 'button',
                className: 'btn btn-blue btn-sm',
                textContent: 'Approve',
                onClick: async () => {
                  try {
                    await api('/api/wallet-requests/process', {
                      method: 'POST',
                      body: { requestId: r.id, decision: 'APPROVE' },
                    });
                    toast(`Approved ${r.reqType} of ${fmtMoney(r.amount)} for ${r.userName}.`);
                    await refreshAllData();
                  } catch (err) {
                    toast(err.message, 'error');
                  }
                },
              }),
              el('button', {
                type: 'button',
                className: 'btn btn-red btn-sm',
                textContent: 'Reject',
                onClick: async () => {
                  try {
                    await api('/api/wallet-requests/process', {
                      method: 'POST',
                      body: { requestId: r.id, decision: 'REJECT', adminNote: 'Rejected by Admin' },
                    });
                    toast(`Rejected ${r.reqType} for ${r.userName}.`);
                    await refreshAllData();
                  } catch (err) {
                    toast(err.message, 'error');
                  }
                },
              }),
            ])
          );
        } else {
          actCell.textContent = r.processedAt ? fmtTime(r.processedAt) : '-';
        }

        wBody.appendChild(
          el('tr', { className: r.status === 'PENDING' ? 'row-warn' : '' }, [
            el('td', { textContent: fmtTime(r.createdAt) }),
            el('td', { textContent: r.userName }),
            el('td', {}, el('span', { className: r.reqType === 'DEPOSIT' ? 'badge badge-blue' : 'badge badge-yellow', textContent: r.reqType })),
            el('td', { textContent: fmtMoney(r.amount) }),
            el('td', { textContent: r.reference }),
            el('td', {}, el('span', { className: `badge ${badgeCls}`, textContent: r.status })),
            actCell,
          ])
        );
      }
    }

    // Users Control Table
    const uBody = document.getElementById('users-table-body');
    clearEl(uBody);
    for (const u of state.users) {
      const ctrlRow = el('div', { className: 'btn-row' }, [
        el('button', {
          type: 'button',
          className: u.blocked ? 'btn btn-blue btn-sm' : 'btn btn-red btn-sm',
          textContent: u.blocked ? 'Unblock' : 'Block',
          onClick: async () => {
            try {
              await api('/api/users/control', {
                method: 'POST',
                body: { userId: u.id, blocked: !u.blocked },
              });
              toast(`${u.name} ${!u.blocked ? 'blocked' : 'unblocked'}.`);
              await refreshAllData();
            } catch (err) {
              toast(err.message, 'error');
            }
          },
        }),
        el('button', {
          type: 'button',
          className: 'btn btn-yellow btn-sm',
          textContent: 'Set Max Bet',
          onClick: async () => {
            const nextMax = window.prompt(`Enter Max Bet Limit (₹) for ${u.name}:`, String(u.maxBet));
            if (nextMax === null) return;
            try {
              await api('/api/users/control', {
                method: 'POST',
                body: { userId: u.id, maxBet: Number(nextMax) },
              });
              toast(`Updated Max Bet for ${u.name}.`);
              await refreshAllData();
            } catch (err) {
              toast(err.message, 'error');
            }
          },
        }),
        el('button', {
          type: 'button',
          className: 'btn btn-outline btn-sm',
          textContent: 'Reset Pass',
          onClick: async () => {
            const newPass = window.prompt(`Enter new password (min 6 chars) for ${u.name} (${u.phone}):`, 'Player@123');
            if (!newPass) return;
            try {
              await api('/api/users/control', {
                method: 'POST',
                body: { userId: u.id, newPassword: newPass },
              });
              toast(`Password reset for ${u.name}.`);
              await refreshAllData();
            } catch (err) {
              toast(err.message, 'error');
            }
          },
        }),
      ]);

      uBody.appendChild(
        el('tr', { className: u.blocked ? 'row-danger' : '' }, [
          el('td', { textContent: u.name }),
          el('td', { textContent: u.phone }),
          el('td', {}, el('span', { className: u.type === 'AGENT' ? 'badge badge-yellow' : 'badge badge-blue', textContent: `${u.type}${u.commissionPct ? ` (${u.commissionPct}%)` : ''}` })),
          el('td', { className: 'text-blue', textContent: fmtMoney(u.balance) }),
          el('td', { textContent: `${fmtMoney(u.minBet)} / ${fmtMoney(u.maxBet)}` }),
          el('td', {}, el('span', { className: u.blocked ? 'badge badge-red' : 'badge badge-blue', textContent: u.blocked ? 'BLOCKED' : 'ACTIVE' })),
          el('td', {}, ctrlRow),
        ])
      );
    }

    // Ledger Table
    const lBody = document.getElementById('ledger-table-body');
    clearEl(lBody);
    for (const l of ledgerRes.ledger) {
      const isCredit = l.amount >= 0;
      lBody.appendChild(
        el('tr', {}, [
          el('td', { textContent: fmtTime(l.createdAt) }),
          el('td', { textContent: l.userName }),
          el('td', {}, el('span', { className: isCredit ? 'badge badge-blue' : 'badge badge-red', textContent: l.type })),
          el('td', { className: isCredit ? 'text-blue' : 'text-red', textContent: (isCredit ? '+' : '') + fmtMoney(l.amount) }),
          el('td', { textContent: fmtMoney(l.balanceAfter) }),
          el('td', { textContent: l.note }),
        ])
      );
    }
  }

  function renderRatesForm() {
    for (const key of ['SINGLE', 'JODI', 'SP', 'DP', 'TP', 'HALF_SANGAM', 'FULL_SANGAM']) {
      const input = document.getElementById(`rate-${key}`);
      if (input && state.rates[key] !== undefined) input.value = state.rates[key];
    }
  }

  async function loadPannaChart() {
    if (state.pannas.length === 0) {
      const res = await api('/api/pannas');
      state.pannas = res.pannas;
    }
    const grid = document.getElementById('panna-chart-grid');
    if (grid.childElementCount > 0) return;
    for (const ank of ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0']) {
      const group = state.pannas.filter((p) => p.ank === ank);
      grid.appendChild(
        el('div', { className: 'panna-group-card' }, [
          el('div', { className: 'panna-group-head', textContent: `Ank ${ank} (${group.length} Pannas)` }),
          el('div', { className: 'panna-chips' }, group.map((p) =>
            el('span', { className: `panna-chip ${p.type}`, textContent: p.panna })
          )),
        ])
      );
    }
  }

  async function loadAuditLog() {
    const res = await api('/api/audit');
    const tbody = document.getElementById('audit-table-body');
    clearEl(tbody);
    for (const row of res.auditLogs) {
      tbody.appendChild(
        el('tr', {}, [
          el('td', { textContent: fmtTime(row.createdAt) }),
          el('td', { textContent: row.actor }),
          el('td', {}, el('span', { className: 'badge badge-blue', textContent: row.action })),
          el('td', { textContent: row.details }),
        ])
      );
    }
  }

  async function switchTab(tabName) {
    state.currentTab = tabName;
    document.querySelectorAll('.nav-btn').forEach((btn) => btn.classList.toggle('active', btn.dataset.tab === tabName));
    document.querySelectorAll('.tab-panel').forEach((panel) => panel.classList.toggle('active', panel.id === `tab-${tabName}`));

    try {
      if (tabName === 'bets') await loadBetsTable();
      else if (tabName === 'exposure') await loadExposure();
      else if (tabName === 'users') await renderUsersWalletAndLedger();
      else if (tabName === 'rates') await loadPannaChart();
      else if (tabName === 'security') await loadAuditLog();
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  function renderResultPreview(preview) {
    const box = document.getElementById('result-preview-box');
    clearEl(box);
    box.classList.remove('hidden');

    const { candidateResult, simulation } = preview;
    box.appendChild(
      el('div', {}, [
        el('strong', { textContent: `Result Preview: ${candidateResult.display}` }),
        el('div', {
          className: 'muted',
          textContent: `Bets Checked: ${simulation.totalChecked} | Winners: ${simulation.winningCount} | Collection: ${fmtMoney(simulation.totalCollection)} | Payout: ${fmtMoney(simulation.totalPayout)}`,
        }),
        el('div', {
          className: simulation.netHouseProfit >= 0 ? 'text-blue' : 'text-red',
          textContent: `Projected Net House P/L: ${fmtMoney(simulation.netHouseProfit)}`,
        }),
      ])
    );

    if (simulation.winners.length > 0) {
      const list = el('ul', { style: 'margin: 6px 0 0 18px; padding: 0;' });
      for (const w of simulation.winners.slice(0, 10)) {
        list.appendChild(
          el('li', { textContent: `${w.userName}: ${w.gameType} (${w.number}) Stake ${fmtMoney(w.amount)} × ${w.rate} = ${fmtMoney(w.payout)}` })
        );
      }
      box.appendChild(list);
    }
  }

  function startRealtimeSync() {
    if (state.pollTimer) clearInterval(state.pollTimer);
    state.pollTimer = setInterval(async () => {
      if (!state.authenticated || document.hidden) return;
      try {
        const res = await fetch('/api/sync', { credentials: 'same-origin' });
        if (!res.ok) return;
        const sync = await res.json();
        if (Number(sync.syncVersion) !== Number(state.syncVersion)) {
          await refreshAllData();
          if (state.currentTab === 'bets') await loadBetsTable();
          else if (state.currentTab === 'exposure') await loadExposure();
          else if (state.currentTab === 'security') await loadAuditLog();
        }
      } catch { /* ignore */ }
    }, 3000);
  }

  function bindEvents() {
    document.getElementById('fill-demo-btn').addEventListener('click', () => {
      document.getElementById('login-username').value = 'admin';
      document.getElementById('login-password').value = 'Admin@123';
    });

    document.getElementById('login-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const res = await api('/api/auth/login', {
          method: 'POST',
          body: {
            username: document.getElementById('login-username').value,
            password: document.getElementById('login-password').value,
          },
        });
        state.authenticated = true;
        state.user = res.user;
        state.csrfToken = res.csrfToken;
        showApp();
        await refreshAllData();
        toast('Signed in to Admin Control.');
      } catch (err) {
        toast(err.message, 'error');
      }
    });

    document.getElementById('logout-btn').addEventListener('click', async () => {
      try { await api('/api/auth/logout', { method: 'POST' }); } catch { /* ignore */ }
      state.authenticated = false;
      state.csrfToken = null;
      showLogin();
      toast('Logged out.', 'info');
    });

    document.getElementById('reset-demo-btn').addEventListener('click', async () => {
      if (!window.confirm('Reset all markets, bets, players, and ledger back to initial demo data?')) return;
      try {
        await api('/api/demo/reset', { method: 'POST' });
        await refreshAllData();
        if (state.currentTab === 'bets') await loadBetsTable();
        if (state.currentTab === 'exposure') await loadExposure();
        toast('Demo data reset successfully.');
      } catch (err) {
        toast(err.message, 'error');
      }
    });

    document.querySelectorAll('.nav-btn').forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });

    document.getElementById('refresh-dashboard-btn').addEventListener('click', async () => {
      await refreshAllData();
      toast('Synced with database.');
    });

    document.getElementById('global-config-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await api('/api/config', {
          method: 'PUT',
          body: {
            notice: document.getElementById('cfg-notice').value,
            minBet: Number(document.getElementById('cfg-min-bet').value),
            maxBet: Number(document.getElementById('cfg-max-bet').value),
            allowRegistration: document.getElementById('cfg-reg').value === 'true',
            maintenanceMode: document.getElementById('cfg-maint').value === 'true',
          },
        });
        toast('Global controls & notice updated live for all users!');
        await refreshAllData();
      } catch (err) {
        toast(err.message, 'error');
      }
    });

    document.getElementById('res-panna').addEventListener('input', (e) => {
      const val = e.target.value.trim();
      const helper = document.getElementById('res-panna-helper');
      const info = analyzeThreeDigits(val);
      if (!info) {
        helper.textContent = 'Enter 3 digits to auto-calculate Ank & Panna type.';
        return;
      }
      helper.textContent = info.isCanonical
        ? `Valid ${info.type} Panna | Ank = ${info.ank}`
        : `Non-canonical order! Matka sorted Panna is ${info.canonical} (${info.type}, Ank = ${info.ank})`;
    });

    document.getElementById('preview-result-btn').addEventListener('click', async () => {
      try {
        const preview = await api('/api/results/preview', {
          method: 'POST',
          body: {
            marketId: document.getElementById('res-market').value,
            session: document.getElementById('res-session').value,
            panna: document.getElementById('res-panna').value.trim(),
          },
        });
        renderResultPreview(preview);
      } catch (err) {
        toast(err.message, 'error');
      }
    });

    document.getElementById('result-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const marketId = document.getElementById('res-market').value;
      const session = document.getElementById('res-session').value;
      const panna = document.getElementById('res-panna').value.trim();
      if (!window.confirm(`Declare ${session} Panna ${panna} and settle all user bets?`)) return;
      try {
        const res = await api('/api/results/declare', {
          method: 'POST',
          body: { marketId, session, panna },
        });
        toast(`Settled ${res.result.display} | Net P/L: ${fmtMoney(res.settlement.netHouseProfit)}`);
        document.getElementById('result-preview-box').classList.add('hidden');
        document.getElementById('res-panna').value = '';
        await refreshAllData();
      } catch (err) {
        toast(err.message, 'error');
      }
    });

    document.getElementById('create-market-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await api('/api/markets', {
          method: 'POST',
          body: {
            name: document.getElementById('mkt-name').value,
            openTime: document.getElementById('mkt-open').value,
            closeTime: document.getElementById('mkt-close').value,
          },
        });
        document.getElementById('mkt-name').value = '';
        toast('Market created.');
        await refreshAllData();
      } catch (err) {
        toast(err.message, 'error');
      }
    });

    function updateBetHint() {
      const type = document.getElementById('bet-type').value;
      const sessionSel = document.getElementById('bet-session');
      if (type === 'JODI' || type === 'HALF_SANGAM' || type === 'FULL_SANGAM') sessionSel.value = 'FULL';
      else if (sessionSel.value === 'FULL') sessionSel.value = 'OPEN';
      const amt = Number(document.getElementById('bet-amount').value || 0);
      const rate = Number(state.rates[type] || 0);
      document.getElementById('bet-calc-hint').textContent = amt > 0
        ? `Rate: ${rate}x | Potential Win Payout: ${fmtMoney(amt * rate)}`
        : `Rate for ${type}: ${rate}x`;
    }

    document.getElementById('bet-type').addEventListener('change', updateBetHint);
    document.getElementById('bet-amount').addEventListener('input', updateBetHint);

    document.getElementById('single-bet-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const res = await api('/api/bets', {
          method: 'POST',
          body: {
            marketId: document.getElementById('bet-market').value,
            userId: document.getElementById('bet-user').value,
            gameType: document.getElementById('bet-type').value,
            session: document.getElementById('bet-session').value,
            number: document.getElementById('bet-number').value.trim(),
            amount: Number(document.getElementById('bet-amount').value),
          },
        });
        toast(`Bet placed (${fmtMoney(res.totalStake)}).`);
        document.getElementById('bet-number').value = '';
        await refreshAllData();
        await loadBetsTable();
      } catch (err) {
        toast(err.message, 'error');
      }
    });

    document.getElementById('bulk-preview-btn').addEventListener('click', async () => {
      try {
        const res = await api('/api/bets/parse-bulk', {
          method: 'POST',
          body: {
            text: document.getElementById('bulk-text').value,
            defaultSession: document.getElementById('bulk-session').value,
          },
        });
        const box = document.getElementById('bulk-preview-box');
        box.classList.remove('hidden');
        box.textContent = `Parsed ${res.items.length} valid bet(s) | Total: ${fmtMoney(res.totalStake)} — ${res.items.map((i) => `${i.gameType}(${i.number})=${i.amount}`).join(', ')}`;
      } catch (err) {
        toast(err.message, 'error');
      }
    });

    document.getElementById('bulk-bet-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const parsed = await api('/api/bets/parse-bulk', {
          method: 'POST',
          body: {
            text: document.getElementById('bulk-text').value,
            defaultSession: document.getElementById('bulk-session').value,
          },
        });
        const res = await api('/api/bets', {
          method: 'POST',
          body: {
            marketId: document.getElementById('bulk-market').value,
            userId: document.getElementById('bulk-user').value,
            items: parsed.items,
          },
        });
        toast(`Placed ${res.createdBets.length} bulk bets (${fmtMoney(res.totalStake)}).`);
        document.getElementById('bulk-text').value = '';
        document.getElementById('bulk-preview-box').classList.add('hidden');
        await refreshAllData();
        await loadBetsTable();
      } catch (err) {
        toast(err.message, 'error');
      }
    });

    document.getElementById('filter-bets-btn').addEventListener('click', loadBetsTable);
    document.getElementById('calc-exposure-btn').addEventListener('click', loadExposure);

    document.getElementById('create-user-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await api('/api/users', {
          method: 'POST',
          body: {
            name: document.getElementById('usr-name').value,
            phone: document.getElementById('usr-phone').value,
            password: document.getElementById('usr-pass').value,
            type: document.getElementById('usr-type').value,
            commissionPct: Number(document.getElementById('usr-comm').value || 0),
            initialBalance: Number(document.getElementById('usr-balance').value || 0),
            maxBet: Number(document.getElementById('usr-max-bet').value || 50000),
          },
        });
        document.getElementById('usr-name').value = '';
        document.getElementById('usr-phone').value = '';
        toast('Account created.');
        await refreshAllData();
      } catch (err) {
        toast(err.message, 'error');
      }
    });

    document.getElementById('wallet-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await api('/api/users/wallet', {
          method: 'POST',
          body: {
            userId: document.getElementById('wal-user').value,
            action: document.getElementById('wal-action').value,
            amount: Number(document.getElementById('wal-amount').value),
            note: document.getElementById('wal-note').value,
          },
        });
        document.getElementById('wal-amount').value = '';
        document.getElementById('wal-note').value = '';
        toast('Wallet updated.');
        await refreshAllData();
      } catch (err) {
        toast(err.message, 'error');
      }
    });

    document.getElementById('rates-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const rates = {};
        for (const key of ['SINGLE', 'JODI', 'SP', 'DP', 'TP', 'HALF_SANGAM', 'FULL_SANGAM']) {
          rates[key] = Number(document.getElementById(`rate-${key}`).value);
        }
        await api('/api/rates', { method: 'PUT', body: { rates } });
        toast('Payout rates saved.');
        await refreshAllData();
      } catch (err) {
        toast(err.message, 'error');
      }
    });

    document.getElementById('panna-calc-input').addEventListener('input', (e) => {
      const val = e.target.value.trim();
      const out = document.getElementById('panna-calc-output');
      const info = analyzeThreeDigits(val);
      if (!info) {
        out.textContent = 'Enter exactly 3 digits (0-9) to compute Canonical Panna, Type, and Ank.';
        return;
      }
      out.textContent = `Input: ${info.input} → Canonical Panna: ${info.canonical} (${info.isCanonical ? 'Already Canonical' : 'Reordered 1..9,0'}) | Type: ${info.type} | Ank: ${info.ank}`;
    });

    document.getElementById('change-password-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const res = await api('/api/auth/change-password', {
          method: 'POST',
          body: {
            currentPassword: document.getElementById('sec-cur-pass').value,
            newPassword: document.getElementById('sec-new-pass').value,
          },
        });
        if (res.csrfToken) state.csrfToken = res.csrfToken;
        document.getElementById('sec-cur-pass').value = '';
        document.getElementById('sec-new-pass').value = '';
        toast(res.message || 'Password updated.');
        await loadAuditLog();
      } catch (err) {
        toast(err.message, 'error');
      }
    });
  }

  async function init() {
    bindEvents();
    try {
      const me = await api('/api/auth/me');
      if (me.authenticated) {
        state.authenticated = true;
        state.user = me.user;
        state.csrfToken = me.csrfToken;
        showApp();
        await refreshAllData();
      } else {
        showLogin();
      }
    } catch {
      showLogin();
    }
    startRealtimeSync();
  }

  init();
})();
