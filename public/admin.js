'use strict';

(() => {
  const state = {
    authenticated: false,
    user: null,
    csrfToken: null,
    dashboard: null,
    users: [],
    staff: [],
    rates: {},
    pannas: [],
    crmData: { cards: [], msgList: [], totals: { openTotal: 0, closeTotal: 0, grandTotal: 0 }, market: null },
    payments: [],
    syncVersion: 0,
    currentTab: 'dashboard',
    activeMode: 'OPEN_PAN',
    pannaFilter: '',
    numberChips: [],
    selectedCardIds: new Set(),
    lastSelectedCardIdx: -1,
    crmAgentDebounce: null,
    syncInFlight: false,
    pollTimer: null,
    lastExposure: null,
    lastDailyReport: null,
  };

  function copyTextToClipboard(text, okMsg = 'Copied to clipboard.') {
    if (!text) return;
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(
        () => toast(okMsg),
        () => window.prompt('Copy text below:', text)
      );
    } else {
      window.prompt('Copy text below:', text);
    }
  }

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

  function todayStr() {
    return new Date().toISOString().slice(0, 10);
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

  function openDrawer() {
    document.getElementById('drawer-backdrop').classList.remove('hidden');
    document.getElementById('drawer-menu').classList.remove('hidden');
  }

  function closeDrawer() {
    document.getElementById('drawer-backdrop').classList.add('hidden');
    document.getElementById('drawer-menu').classList.add('hidden');
  }

  function showLogin() {
    closeDrawer();
    document.getElementById('login-view').classList.remove('hidden');
    document.getElementById('app-shell').classList.add('hidden');
  }

  function showApp() {
    document.getElementById('login-view').classList.add('hidden');
    document.getElementById('app-shell').classList.remove('hidden');
    const label = state.user.displayName || state.user.username.toUpperCase();
    document.getElementById('admin-badge').textContent = `${label} (${state.user.role})`;
    document.getElementById('drawer-user-label').textContent = label;

    const subSection = document.getElementById('subuser-admin-section');
    if (subSection) {
      subSection.classList.toggle('hidden', state.user.role !== 'ADMIN');
    }
    const navMarkets = document.getElementById('nav-markets-btn');
    if (navMarkets) {
      navMarkets.classList.toggle('hidden', !(state.user.role === 'ADMIN' || state.user.canDeclareResult));
    }
  }

  function formatMarketDisplay(m) {
    if (!m) return '* - ** - *';
    return `${m.openPanna || '*'} - ${m.jodi || (m.openAnk ? `${m.openAnk}*` : '**')} - ${m.closePanna || '*'}`;
  }

  function statusBadge(status) {
    if (status === 'OPEN') return el('span', { className: 'badge badge-blue', textContent: 'OPEN' });
    if (status === 'OPEN_DECLARED') return el('span', { className: 'badge badge-yellow', textContent: 'OPEN DECLARED' });
    if (status === 'CLOSED') return el('span', { className: 'badge badge-white', textContent: 'SETTLED' });
    return el('span', { className: 'badge badge-red', textContent: status });
  }

  function lookupAgentByCode(code) {
    const clean = String(code || '').trim().toLowerCase();
    if (!clean) return null;
    return state.users.find(
      (u) => (u.agentCode && u.agentCode.toLowerCase() === clean) || u.phone === clean || u.id === clean
    ) || null;
  }

  function syncAgentCodeInputs() {
    const dl = document.getElementById('agent-code-list');
    clearEl(dl);
    for (const u of state.users) {
      dl.appendChild(el('option', {
        value: u.agentCode || u.phone,
        label: `${u.name} (${fmtMoney(u.balance)})`,
      }));
    }

    const crmCode = document.getElementById('crm-agent-code').value;
    const foundCrm = lookupAgentByCode(crmCode);
    document.getElementById('crm-agent-name').value = foundCrm
      ? `${foundCrm.name} (${foundCrm.balance < 0 ? `Udari: ${fmtMoney(foundCrm.balance)}` : `Bal: ${fmtMoney(foundCrm.balance)}`})`
      : '';

    const payCode = document.getElementById('pay-agent-code').value;
    const foundPay = lookupAgentByCode(payCode);
    document.getElementById('pay-agent-name').value = foundPay ? foundPay.name : '';

    const drCode = document.getElementById('dr-agent-code').value;
    const foundDr = lookupAgentByCode(drCode);
    document.getElementById('dr-agent-name').value = foundDr ? foundDr.name : '';
  }

  function populateDropdowns() {
    const markets = state.dashboard?.markets || [];
    for (const id of ['crm-market', 'dr-market', 'res-market', 'exp-market', 'pay-market']) {
      const sel = document.getElementById(id);
      const prev = sel.value;
      clearEl(sel);
      sel.appendChild(el('option', {
        value: '',
        textContent: id === 'pay-market' ? '-- Select Market (All) --' : '-- Select Market --',
      }));
      for (const m of markets) {
        sel.appendChild(el('option', { value: m.id, textContent: m.name }));
      }
      if (prev && Array.from(sel.options).some((o) => o.value === prev)) {
        sel.value = prev;
      } else {
        sel.value = '';
      }
    }
  }

  async function refreshCrmWorkspace() {
    const marketId = document.getElementById('crm-market').value;
    const entryDate = document.getElementById('crm-date').value || todayStr();
    const agentCode = document.getElementById('crm-agent-code').value.trim();
    const agent = lookupAgentByCode(agentCode);
    const msgNo = document.getElementById('crm-msg-no').value || 'ALL';

    if (!marketId && !agent) {
      state.crmData = { cards: [], msgList: [], totals: { openTotal: 0, closeTotal: 0, grandTotal: 0 }, market: null };
      document.getElementById('crm-open-msg').value = '0';
      document.getElementById('crm-close-msg').value = '0';
      document.getElementById('sum-open').textContent = fmtMoney(0);
      document.getElementById('sum-close').textContent = fmtMoney(0);
      document.getElementById('sum-total').textContent = fmtMoney(0);
      document.getElementById('sum-result').textContent = formatMarketDisplay(null);
      renderCrmCards();
      return;
    }

    const params = new URLSearchParams();
    if (marketId) params.set('marketId', marketId);
    if (agent) params.set('userId', agent.id);
    if (entryDate) params.set('entryDate', entryDate);
    if (msgNo) params.set('msgNo', msgNo);

    const data = await api(`/api/crm/cards?${params.toString()}`);
    state.crmData = data;

    // Update MSG NO dropdown dynamically while preserving current selection
    const msgSel = document.getElementById('crm-msg-no');
    const prevMsg = msgSel.value;
    clearEl(msgSel);
    msgSel.appendChild(el('option', { value: 'ALL', textContent: 'All Msgs' }));
    msgSel.appendChild(el('option', { value: 'Null', textContent: 'Null (Unsaved)' }));
    for (const mName of data.msgList || []) {
      msgSel.appendChild(el('option', { value: mName, textContent: mName }));
    }
    if (Array.from(msgSel.options).some((o) => o.value === prevMsg)) msgSel.value = prevMsg;

    document.getElementById('crm-open-msg').value = String(data.totals.openTotal || 0);
    document.getElementById('crm-close-msg').value = String(data.totals.closeTotal || 0);
    document.getElementById('sum-open').textContent = fmtMoney(data.totals.openTotal);
    document.getElementById('sum-close').textContent = fmtMoney(data.totals.closeTotal);
    document.getElementById('sum-total').textContent = fmtMoney(data.totals.grandTotal);
    document.getElementById('sum-result').textContent = formatMarketDisplay(data.market);

    renderCrmCards();
  }

  function updateSelectedCardsBar() {
    const cards = state.crmData.cards || [];
    const activeIds = new Set(cards.map((c) => c.id));
    for (const id of Array.from(state.selectedCardIds)) {
      if (!activeIds.has(id)) state.selectedCardIds.delete(id);
    }
    const selCards = cards.filter((c) => state.selectedCardIds.has(c.id));
    const selTotal = selCards.reduce((s, c) => s + Number(c.totalAmount || 0), 0);
    const info = document.getElementById('crm-selected-info');
    const delBtn = document.getElementById('crm-del-selected-btn');
    const allBtn = document.getElementById('crm-select-all-btn');

    if (selCards.length > 0) {
      info.classList.remove('hidden');
      info.textContent = `✓ Selected: ${selCards.length} (${fmtMoney(selTotal)})`;
      delBtn.classList.remove('hidden');
      delBtn.textContent = `Delete Selected (${selCards.length})`;
      allBtn.textContent = selCards.length === cards.length ? 'Clear Sel' : 'Select All';
    } else {
      info.classList.add('hidden');
      delBtn.classList.add('hidden');
      allBtn.textContent = 'Select All';
    }
  }

  function getCardHeaderClass(entryMode, session) {
    if (session === 'CLOSE' || entryMode === 'CLOSE' || entryMode === 'CLOSEPAN') return 'close';
    if (entryMode === 'OPEN') return 'open';
    if (entryMode === 'CYCLE') return 'cycle';
    if (entryMode === 'CHOKADA') return 'chokada';
    if (entryMode === 'JODI' || entryMode === 'BERIZ' || entryMode === 'FARAK') return 'jodi';
    return 'pan';
  }

  function renderCrmCards() {
    const grid = document.getElementById('crm-cards-grid');
    clearEl(grid);
    const cards = state.crmData.cards || [];
    const grouped = document.getElementById('crm-grouped-toggle').checked;

    if (cards.length === 0) {
      grid.appendChild(
        el('div', {
          className: 'card',
          style: 'grid-column: 1 / -1; text-align:center;',
          textContent: 'No entries for this Agent / Market / Date yet. Enter numbers above and click SUBMIT.',
        })
      );
      updateSelectedCardsBar();
      return;
    }

    if (grouped) {
      updateSelectedCardsBar();
      const buckets = new Map();
      for (const c of cards) {
        const key = `${c.entryMode}|${c.session}|${c.amountPerNumber}`;
        const existing = buckets.get(key) || {
          entryMode: c.entryMode,
          session: c.session,
          amountPerNumber: c.amountPerNumber,
          numbers: [],
          totalAmount: 0,
          count: 0,
        };
        existing.numbers.push(c.displayNumbers);
        existing.totalAmount += c.totalAmount;
        existing.count += 1;
        buckets.set(key, existing);
      }

      for (const g of buckets.values()) {
        const hdrCls = getCardHeaderClass(g.entryMode, g.session);
        grid.appendChild(
          el('div', { className: 'crm-ticket-card' }, [
            el('div', { className: `crm-card-head ${hdrCls}`, textContent: `${g.entryMode} (${g.count} cards)` }),
            el('div', { className: 'crm-card-body' }, [
              el('div', { className: 'crm-card-nums', textContent: g.numbers.join(', ') }),
              el('div', { className: 'crm-card-amt', textContent: `${fmtMoney(g.amountPerNumber)} · Sum ${fmtMoney(g.totalAmount)}` }),
            ]),
          ])
        );
      }
      return;
    }

    function formatCompactCardText(c) {
      const raw = String(c.displayNumbers || '');
      const parts = raw.split(',').map((s) => s.trim()).filter(Boolean);
      if (parts.length > 6) {
        if (c.entryMode === 'RUNNINGPAN') {
          return `${parts[0]} - ${parts[parts.length - 1]}`;
        }
        return `${parts.slice(0, 4).join(', ')}... (${parts.length})`;
      }
      return raw;
    }

    for (let idx = 0; idx < cards.length; idx++) {
      const c = cards[idx];
      const hdrCls = getCardHeaderClass(c.entryMode, c.session);
      const compactText = formatCompactCardText(c);
      const isVerified = state.selectedCardIds.has(c.id);
      const cardNode = el('div', {
        className: `crm-ticket-card${isVerified ? ' verified' : ''}`,
        title: 'Click to verify (green) or unselect · Shift+Click for range select',
        onClick: (ev) => {
          if (ev.shiftKey && state.lastSelectedCardIdx >= 0 && state.lastSelectedCardIdx < cards.length) {
            const start = Math.min(state.lastSelectedCardIdx, idx);
            const end = Math.max(state.lastSelectedCardIdx, idx);
            const targetState = !state.selectedCardIds.has(c.id);
            for (let k = start; k <= end; k++) {
              if (targetState) state.selectedCardIds.add(cards[k].id);
              else state.selectedCardIds.delete(cards[k].id);
            }
          } else {
            if (state.selectedCardIds.has(c.id)) state.selectedCardIds.delete(c.id);
            else state.selectedCardIds.add(c.id);
          }
          state.lastSelectedCardIdx = idx;
          renderCrmCards();
        },
      }, [
        el('div', { className: `crm-card-head ${hdrCls}`, textContent: `${isVerified ? '✓ ' : ''}${c.entryMode}` }),
        el('div', { className: 'crm-card-body', title: c.displayNumbers }, [
          el('div', { className: 'crm-card-nums', textContent: compactText }),
          el('div', { className: 'crm-card-amt', textContent: fmtMoney(c.amountPerNumber) }),
        ]),
        el('div', { className: 'crm-card-actions' }, [
          el('button', {
            type: 'button',
            className: 'icon-btn repeat',
            title: 'Repeat / Copy to Input',
            textContent: '♻',
            onClick: (ev) => {
              ev.stopPropagation();
              const modeMap = {
                OPENPAN: 'OPEN_PAN',
                CLOSEPAN: 'CLOSE_PAN',
                RUNNINGPAN: 'RUNNING_PAN',
                SARALPAN: 'SARAL_PAN',
                ULTAPAN: 'ULTA_PAN',
              };
              const targetMode = modeMap[c.entryMode] || c.entryMode;
              selectEntryMode(targetMode);
              if (c.session === 'CLOSE' || c.session === 'OPEN') {
                document.getElementById('crm-pan-session').value = c.session;
              }

              const rangeMatch = compactText.match(/^([0-9]{3})\s*-\s*([0-9]{3})$/);
              const sangamMatch = String(c.displayNumbers || '').trim().match(/^([0-9]{1,3})\s*-\s*([0-9]{1,3})$/);
              if (targetMode === 'RUNNING_PAN' && rangeMatch) {
                document.getElementById('crm-number').value = rangeMatch[1];
                document.getElementById('crm-number-2').value = rangeMatch[2];
              } else if (targetMode === 'SANGAM' && sangamMatch) {
                document.getElementById('crm-number').value = sangamMatch[1];
                document.getElementById('crm-number-2').value = sangamMatch[2];
              } else if (targetMode === 'SARAL_PAN' || targetMode === 'ULTA_PAN') {
                document.getElementById('dual-left-num').value = c.displayNumbers;
                document.getElementById('dual-left-amt').value = String(c.amountPerNumber);
              } else if (getAutoBoxLength() > 0) {
                const nums = String(c.fullNumbers || c.displayNumbers || '').split(/[\s,;]+/).filter(Boolean);
                state.numberChips = nums;
                renderNumberChips();
              } else {
                document.getElementById('crm-number').value = c.displayNumbers;
              }
              document.getElementById('crm-amount').value = String(c.amountPerNumber);
              updateExpandPreview();
              document.getElementById('crm-amount').focus();
              toast(`Copied ${c.entryMode} (${compactText}) to entry bar.`, 'info');
            },
          }),
          el('button', {
            type: 'button',
            className: 'icon-btn edit',
            title: 'Edit Numbers / Amount',
            textContent: '✎',
            onClick: (ev) => {
              ev.stopPropagation();
              openCardEditModal(c);
            },
          }),
          el('button', {
            type: 'button',
            className: 'icon-btn del',
            title: 'Delete & Refund',
            textContent: '🗑',
            onClick: async (ev) => {
              ev.stopPropagation();
              if (!window.confirm(`Delete ${c.entryMode} (${c.displayNumbers}) and refund ${fmtMoney(c.totalAmount)}?`)) return;
              try {
                const res = await api('/api/crm/cards/delete', {
                  method: 'POST',
                  body: { cardId: c.id },
                });
                state.selectedCardIds.delete(c.id);
                toast(`Deleted card & refunded ${fmtMoney(res.refunded)}.`);
                await applyCrmMutation(c.userId, res.userBalance, res.syncVersion);
              } catch (err) {
                toast(err.message, 'error');
              }
            },
          }),
        ]),
      ]);
      grid.appendChild(cardNode);
    }
    updateSelectedCardsBar();
  }

  async function applyCrmMutation(userId, newBalance, syncVersion) {
    if (syncVersion !== undefined && syncVersion !== null) {
      state.syncVersion = Number(syncVersion);
    }
    if (userId && newBalance !== undefined && newBalance !== null) {
      const target = state.users.find((u) => u.id === userId);
      if (target) target.balance = Number(newBalance);
      syncAgentCodeInputs();
    }
    await refreshCrmWorkspace();
  }

  async function refreshAllData() {
    const [dash, usersRes] = await Promise.all([api('/api/dashboard'), api('/api/users')]);
    state.dashboard = dash;
    state.rates = dash.rates;
    state.users = usersRes.users;
    state.syncVersion = dash.syncVersion;

    const dbLabel = dash.dbMode === 'MYSQL' ? 'DB: TiDB / MySQL' : 'DB: Local JSON';
    document.getElementById('db-mode-badge').textContent = dbLabel;
    document.getElementById('sec-db-mode').textContent = dash.dbMode === 'MYSQL'
      ? 'TiDB / MySQL (ACID Transactions Active)'
      : 'Local JSON Demo (Set MYSQL_URL for TiDB Cloud)';

    populateDropdowns();
    syncAgentCodeInputs();
    renderMarketsBoard();
    renderRatesForm();
    renderConfigForm();
    await refreshCrmWorkspace();

    if (state.currentTab === 'add-payment') await loadPayments();
    else if (state.currentTab === 'markets') await loadDateResults();
    else if (state.currentTab === 'exposure') {
      await loadExposure();
      await loadLiveBets();
    }
    else if (state.currentTab === 'users') await renderUsersAndStaff();
    else if (state.currentTab === 'rates') await loadAuditAndChart();
  }

  async function loadDateResults() {
    const res = await api('/api/market-results');
    const tbody = document.getElementById('date-results-table-body');
    clearEl(tbody);
    if (!res.results || res.results.length === 0) {
      tbody.appendChild(el('tr', {}, el('td', { colSpan: 8, className: 'muted', textContent: 'No results added yet.' })));
      return;
    }
    for (const r of res.results) {
      const display = `${r.openPanna || '***'}/${r.closePanna || '***'}(${r.jodi || (r.openAnk ? `${r.openAnk}*` : '**')})`;
      const btns = el('div', { className: 'btn-row' }, [
        el('button', {
          type: 'button',
          className: 'btn btn-blue btn-sm',
          textContent: 'Edit',
          onClick: () => {
            document.getElementById('res-market').value = r.marketId;
            document.getElementById('res-date').value = r.resultDate;
            document.getElementById('res-open-panna').value = r.openPanna || '';
            document.getElementById('res-jodi').value = r.jodi || '';
            document.getElementById('res-close-panna').value = r.closePanna || '';
            updateResultFormatPreview();
          },
        }),
        el('button', {
          type: 'button',
          className: 'btn btn-red btn-sm',
          textContent: 'Delete',
          onClick: async () => {
            if (!window.confirm(`Delete ${r.marketName} (${r.resultDate}) result ${display} and revert settled bets?`)) return;
            try {
              const del = await api('/api/market-results/delete', {
                method: 'POST',
                body: { marketId: r.marketId, resultDate: r.resultDate },
              });
              toast(`Deleted ${display}. Reverted ${del.reversedCount} bets.`);
              await refreshAllData();
              await loadDateResults();
            } catch (err) { toast(err.message, 'error'); }
          },
        }),
      ]);
      tbody.appendChild(el('tr', {}, [
        el('td', { textContent: r.resultDate }),
        el('td', { textContent: r.marketName }),
        el('td', {}, el('code', { textContent: display })),
        el('td', { textContent: r.openAnk || '-' }),
        el('td', { textContent: r.closeAnk || '-' }),
        el('td', { textContent: r.jodi || '-' }),
        el('td', { textContent: r.declaredBy }),
        el('td', {}, btns),
      ]));
    }
  }

  function updateResultFormatPreview(autoFillJodi = false) {
    const op = document.getElementById('res-open-panna').value.trim();
    const cp = document.getElementById('res-close-panna').value.trim();
    const jodiInput = document.getElementById('res-jodi');
    const helper = document.getElementById('res-panna-helper');

    const opInfo = analyzeThreeDigits(op);
    const cpInfo = analyzeThreeDigits(cp);
    if (autoFillJodi && opInfo && cpInfo) {
      jodiInput.value = `${opInfo.ank}${cpInfo.ank}`;
    } else if (autoFillJodi && opInfo && !cp && !jodiInput.dataset.manual) {
      jodiInput.value = '';
    }

    const jodiVal = jodiInput.value.trim();
    if (!opInfo && !cpInfo && !jodiVal) {
      helper.textContent = 'Result Preview: ***/***(**) — Enter Open Panna, Jodi, and Close Panna.';
      return;
    }

    const opStr = opInfo ? opInfo.canonical : '***';
    const cpStr = cpInfo ? cpInfo.canonical : '***';
    const jodiStr = /^[0-9]{2}$/.test(jodiVal)
      ? jodiVal
      : (opInfo && cpInfo ? `${opInfo.ank}${cpInfo.ank}` : `${opInfo ? opInfo.ank : '*'}${cpInfo ? cpInfo.ank : '*'}`);
    const warn = (opInfo && !opInfo.isCanonical) || (cpInfo && !cpInfo.isCanonical)
      ? ' (Will auto-check Matka canonical order 1..9,0)'
      : '';
    helper.textContent = `Result Preview: ${opStr}/${cpStr}(${jodiStr})${warn}`;
  }

  function renderMarketsBoard() {
    const tbody = document.getElementById('markets-table-body');
    clearEl(tbody);
    for (const m of state.dashboard.markets) {
      const btnRow = el('div', { className: 'btn-row' });
      if (m.status !== 'CLOSED' && m.status !== 'HOLIDAY') {
        btnRow.appendChild(
          el('button', {
            type: 'button',
            className: m.bettingLocked ? 'btn btn-blue btn-sm' : 'btn btn-yellow btn-sm',
            textContent: m.bettingLocked ? 'Unlock' : 'Lock',
            onClick: async () => {
              try {
                await api('/api/markets/lock', { method: 'POST', body: { marketId: m.id, locked: !m.bettingLocked } });
                toast(`${m.name} betting ${!m.bettingLocked ? 'locked' : 'unlocked'}.`);
                await refreshAllData();
              } catch (err) { toast(err.message, 'error'); }
            },
          })
        );
      }
      if (m.status !== 'CLOSED') {
        const isHol = m.status === 'HOLIDAY';
        btnRow.appendChild(
          el('button', {
            type: 'button',
            className: 'btn btn-outline btn-sm',
            textContent: isHol ? 'Reopen' : 'Holiday',
            onClick: async () => {
              try {
                await api('/api/markets/holiday', { method: 'POST', body: { marketId: m.id, isHoliday: !isHol } });
                toast(`${m.name} updated.`);
                await refreshAllData();
              } catch (err) { toast(err.message, 'error'); }
            },
          })
        );
      }
      if (m.status !== 'CLOSED' && state.user.role === 'ADMIN') {
        btnRow.appendChild(
          el('button', {
            type: 'button',
            className: 'btn btn-outline btn-sm',
            textContent: 'Edit',
            onClick: () => openMarketEditModal(m),
          })
        );
      }
      if (m.openPanna && state.user.role === 'ADMIN') {
        btnRow.appendChild(
          el('button', {
            type: 'button',
            className: 'btn btn-red btn-sm',
            textContent: 'Rollback',
            onClick: async () => {
              if (!window.confirm(`Rollback result for ${m.name}?`)) return;
              try {
                const res = await api('/api/results/rollback', { method: 'POST', body: { marketId: m.id } });
                toast(`Rolled back ${m.name}: ${res.reversedCount} bets reset.`);
                await refreshAllData();
              } catch (err) { toast(err.message, 'error'); }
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

  function renderPaymentsTable() {
    const tbody = document.getElementById('payments-table-body');
    clearEl(tbody);
    const agentFilter = (document.getElementById('pay-filter-agent')?.value || '').trim().toLowerCase();
    const dateFilter = document.getElementById('pay-filter-date')?.value || '';
    const filtered = (state.payments || []).filter((p) => {
      if (dateFilter && p.entryDate !== dateFilter) return false;
      if (agentFilter) {
        const hay = `${p.agentCode || ''} ${p.agentName || ''} ${p.note || ''}`.toLowerCase();
        if (!hay.includes(agentFilter)) return false;
      }
      return true;
    });
    if (filtered.length === 0) {
      tbody.appendChild(el('tr', {}, el('td', { colSpan: 11, className: 'muted', textContent: 'No matching payment entries.' })));
      return;
    }
    for (const p of filtered) {
      const isCredit = p.transactionType === 'CREDIT';
      const actTd = el('td');
      if (state.user && state.user.role === 'ADMIN') {
        actTd.appendChild(el('button', {
          type: 'button',
          className: 'btn btn-red btn-sm',
          textContent: 'Delete',
          onClick: async () => {
            if (!window.confirm(`Delete ${p.transactionType} ${fmtMoney(p.amount)} for ${p.agentName} and reverse balance?`)) return;
            try {
              const del = await api('/api/payments/delete', { method: 'POST', body: { paymentId: p.id } });
              if (del.syncVersion !== undefined) state.syncVersion = Number(del.syncVersion);
              toast(`Payment reversed. New balance: ${fmtMoney(del.userBalance)}`);
              await refreshAllData();
            } catch (err) { toast(err.message, 'error'); }
          },
        }));
      } else {
        actTd.textContent = '-';
      }
      tbody.appendChild(
        el('tr', {}, [
          el('td', { textContent: p.entryDate }),
          el('td', {}, el('code', { textContent: p.agentCode || '-' })),
          el('td', { textContent: p.agentName }),
          el('td', { textContent: p.marketName }),
          el('td', { textContent: p.paymentMedium }),
          el('td', { textContent: p.transactionHead }),
          el('td', {}, el('span', { className: isCredit ? 'badge badge-blue' : 'badge badge-red', textContent: p.transactionType })),
          el('td', { className: isCredit ? 'text-blue' : 'text-red', textContent: fmtMoney(p.amount) }),
          el('td', { textContent: p.createdBy }),
          el('td', { textContent: p.note || '-' }),
          actTd,
        ])
      );
    }
  }

  async function loadPayments() {
    const res = await api('/api/payments');
    state.payments = res.payments || [];
    renderPaymentsTable();
  }

  async function loadExposure() {
    const marketId = document.getElementById('exp-market').value;
    if (!marketId) {
      state.lastExposure = null;
      clearEl(document.getElementById('exposure-summary-strip'));
      clearEl(document.getElementById('exp-ank-body'));
      clearEl(document.getElementById('exp-panna-risk-body'));
      clearEl(document.getElementById('jodi-matrix'));
      return;
    }
    const session = document.getElementById('exp-session').value;
    const ankCap = document.getElementById('exp-ank-cap').value || 0;
    const jodiCap = document.getElementById('exp-jodi-cap').value || 0;
    const pannaCap = document.getElementById('exp-panna-cap').value || 0;
    const data = await api(`/api/exposure?${new URLSearchParams({ marketId, session, ankCap, jodiCap, pannaCap }).toString()}`);
    const exp = data.exposure;
    state.lastExposure = { market: data.market, exp };

    const strip = document.getElementById('exposure-summary-strip');
    clearEl(strip);
    for (const it of [
      { label: `${exp.session} Single Coll.`, value: fmtMoney(exp.totals.totalSingleCollection), cls: '' },
      { label: `${exp.session} Panna Coll.`, value: fmtMoney(exp.totals.totalPannaCollection), cls: '' },
      { label: 'Jodi Collection', value: fmtMoney(exp.totals.totalJodiCollection), cls: '' },
      { label: 'Pending Pool', value: fmtMoney(exp.totals.grandPendingCollection), cls: 'yellow' },
      { label: 'Total Cut (Pass)', value: fmtMoney(exp.cuttingSummary?.totalCutAmount || 0), cls: (exp.cuttingSummary?.totalCutAmount || 0) > 0 ? 'red' : '' },
      {
        label: 'Worst Panna Scenario',
        value: exp.maxSessionLossOutcome ? `${exp.maxSessionLossOutcome.panna} (${fmtMoney(exp.maxSessionLossOutcome.netProfit)})` : '-',
        cls: exp.maxSessionLossOutcome && exp.maxSessionLossOutcome.netProfit < 0 ? 'red' : '',
      },
    ]) {
      strip.appendChild(el('div', { className: `kpi-card ${it.cls}` }, [
        el('div', { className: 'kpi-label', textContent: it.label }),
        el('div', { className: 'kpi-value', textContent: it.value }),
      ]));
    }

    const ankBody = document.getElementById('exp-ank-body');
    clearEl(ankBody);
    for (const row of exp.ankAnalysis) {
      ankBody.appendChild(el('tr', { className: row.netProfitSingleOnly < 0 ? 'row-danger' : row.cutAmount > 0 ? 'row-warn' : '' }, [
        el('td', {}, el('strong', { textContent: row.digit })),
        el('td', { textContent: fmtMoney(row.stake) }),
        el('td', { textContent: fmtMoney(row.potentialPayout) }),
        el('td', { className: row.netProfitSingleOnly < 0 ? 'text-red' : 'text-blue', textContent: fmtMoney(row.netProfitSingleOnly) }),
        el('td', { className: row.cutAmount > 0 ? 'text-red' : '', textContent: fmtMoney(row.cutAmount) }),
        el('td', { textContent: fmtMoney(row.retainedStake) }),
      ]));
    }

    const pannaBody = document.getElementById('exp-panna-risk-body');
    clearEl(pannaBody);
    for (const p of exp.highestRiskOutcomes) {
      pannaBody.appendChild(el('tr', { className: p.netProfit < 0 ? 'row-danger' : p.cutAmount > 0 ? 'row-warn' : '' }, [
        el('td', {}, el('code', { textContent: p.panna })),
        el('td', { textContent: p.type }),
        el('td', { textContent: p.ank }),
        el('td', { textContent: fmtMoney(p.pannaStake) }),
        el('td', { className: p.cutAmount > 0 ? 'text-red' : '', textContent: fmtMoney(p.cutAmount || 0) }),
        el('td', { textContent: fmtMoney(p.totalPayout) }),
        el('td', { className: p.netProfit < 0 ? 'text-red' : 'text-blue', textContent: fmtMoney(p.netProfit) }),
      ]));
    }

    const matrix = document.getElementById('jodi-matrix');
    clearEl(matrix);
    for (const j of exp.jodiAnalysis) {
      let cellCls = 'jodi-cell';
      if (j.stake > 0) cellCls += j.netProfit < 0 ? ' danger' : j.cutAmount > 0 ? ' warn' : ' active';
      matrix.appendChild(el('div', {
        className: cellCls,
        title: `Jodi ${j.jodi} | Stake: ${fmtMoney(j.stake)} | Cut: ${fmtMoney(j.cutAmount)}`,
      }, [
        el('div', { className: 'jodi-num', textContent: j.jodi }),
        el('div', { className: 'jodi-amt', textContent: j.stake > 0 ? fmtMoney(j.stake) : '-' }),
      ]));
    }
  }

  async function loadLiveBets() {
    const marketId = document.getElementById('exp-market').value || '';
    const status = document.getElementById('bets-filter-status').value || '';
    const params = new URLSearchParams();
    if (marketId) params.set('marketId', marketId);
    if (status) params.set('status', status);
    const data = await api(`/api/bets?${params.toString()}`);
    const tbody = document.getElementById('live-bets-body');
    clearEl(tbody);
    if (!data.bets || data.bets.length === 0) {
      tbody.appendChild(el('tr', {}, el('td', { colSpan: 10, className: 'muted', textContent: 'No bets found.' })));
      return;
    }
    for (const b of data.bets.slice(0, 100)) {
      const badgeCls = b.status === 'WON' ? 'badge-blue'
        : b.status === 'LOST' ? 'badge-red'
          : b.status === 'CANCELLED' ? 'badge-white'
            : 'badge-yellow';
      const actCell = el('td');
      if (b.status === 'PENDING') {
        actCell.appendChild(el('button', {
          type: 'button',
          className: 'btn btn-red btn-sm',
          textContent: 'Cancel',
          onClick: async () => {
            if (!window.confirm(`Cancel & refund ${b.gameType} (${b.number}) ${fmtMoney(b.amount)} for ${b.userName}?`)) return;
            try {
              await api('/api/bets/cancel', { method: 'POST', body: { betId: b.id } });
              toast('Bet cancelled & refunded.');
              await refreshAllData();
            } catch (err) { toast(err.message, 'error'); }
          },
        }));
      } else {
        actCell.textContent = '-';
      }
      tbody.appendChild(el('tr', {}, [
        el('td', { textContent: fmtTime(b.createdAt) }),
        el('td', { textContent: b.userName }),
        el('td', { textContent: b.marketName }),
        el('td', { textContent: b.gameType }),
        el('td', { textContent: b.session }),
        el('td', {}, el('code', { textContent: b.number })),
        el('td', { textContent: fmtMoney(b.amount) }),
        el('td', {}, el('span', { className: `badge ${badgeCls}`, textContent: b.status })),
        el('td', { className: b.payout > 0 ? 'text-blue' : '', textContent: fmtMoney(b.payout) }),
        actCell,
      ]));
    }
  }

  function openCardEditModal(card) {
    document.getElementById('edit-card-id').value = card.id;
    document.getElementById('edit-card-mode').textContent = `${card.entryMode} · ${card.session}`;
    document.getElementById('edit-card-numbers').value = card.fullNumbers || card.displayNumbers;
    document.getElementById('edit-card-amount').value = String(card.amountPerNumber);
    document.getElementById('card-edit-modal').classList.remove('hidden');
  }

  function openUserWalletModal(u) {
    document.getElementById('user-modal-title').textContent = `Wallet +/- · ${u.name} (${fmtMoney(u.balance)})`;
    document.getElementById('uw-user-id').value = u.id;
    document.getElementById('uw-amount').value = '';
    document.getElementById('uw-note').value = '';
    document.getElementById('user-wallet-form').classList.remove('hidden');
    document.getElementById('user-edit-form').classList.add('hidden');
    document.getElementById('user-action-modal').classList.remove('hidden');
  }

  function openUserEditModal(u) {
    document.getElementById('user-modal-title').textContent = `Controls · ${u.name}`;
    document.getElementById('ue-user-id').value = u.id;
    document.getElementById('ue-code').value = u.agentCode || '';
    document.getElementById('ue-name').value = u.name || '';
    document.getElementById('ue-min-bet').value = String(u.minBet);
    document.getElementById('ue-max-bet').value = String(u.maxBet);
    document.getElementById('ue-comm').value = String(u.commissionPct || 0);
    document.getElementById('ue-comm-wrap').classList.toggle('hidden', u.type !== 'AGENT');
    document.getElementById('ue-pass').value = '';
    document.getElementById('user-wallet-form').classList.add('hidden');
    document.getElementById('user-edit-form').classList.remove('hidden');
    document.getElementById('user-action-modal').classList.remove('hidden');
  }

  function openMarketEditModal(m) {
    document.getElementById('mkt-edit-id').value = m.id;
    document.getElementById('mkt-edit-name').value = m.name;
    document.getElementById('mkt-edit-open').value = m.openTime;
    document.getElementById('mkt-edit-close-time').value = m.closeTime;
    document.getElementById('market-edit-modal').classList.remove('hidden');
  }

  function renderLedgerTable(rows) {
    const lBody = document.getElementById('ledger-table-body');
    clearEl(lBody);
    if (!rows || rows.length === 0) {
      lBody.appendChild(el('tr', {}, el('td', { colSpan: 6, className: 'muted', textContent: 'No ledger transactions found.' })));
      return;
    }
    for (const l of rows) {
      const isC = l.amount >= 0;
      lBody.appendChild(el('tr', {}, [
        el('td', { textContent: fmtTime(l.createdAt) }),
        el('td', { textContent: l.userName }),
        el('td', {}, el('span', { className: isC ? 'badge badge-blue' : 'badge badge-red', textContent: l.type })),
        el('td', { className: isC ? 'text-blue' : 'text-red', textContent: (isC ? '+' : '') + fmtMoney(l.amount) }),
        el('td', { textContent: fmtMoney(l.balanceAfter) }),
        el('td', { textContent: l.note }),
      ]));
    }
  }

  async function loadLedgerOnly() {
    const userId = document.getElementById('ledger-filter-user')?.value || '';
    const res = await api(`/api/ledger${userId ? `?userId=${encodeURIComponent(userId)}` : ''}`);
    renderLedgerTable(res.ledger);
  }

  async function renderUsersAndStaff() {
    const ledgerUserSel = document.getElementById('ledger-filter-user');
    const prevLedUser = ledgerUserSel ? ledgerUserSel.value : '';
    if (ledgerUserSel) {
      clearEl(ledgerUserSel);
      ledgerUserSel.appendChild(el('option', { value: '', textContent: 'All Agents & Players' }));
      for (const u of state.users) {
        ledgerUserSel.appendChild(el('option', { value: u.id, textContent: `${u.agentCode || u.phone} — ${u.name}` }));
      }
      if (prevLedUser && Array.from(ledgerUserSel.options).some((o) => o.value === prevLedUser)) {
        ledgerUserSel.value = prevLedUser;
      }
    }
    const ledUrl = prevLedUser ? `/api/ledger?userId=${encodeURIComponent(prevLedUser)}` : '/api/ledger';
    const reqs = [api('/api/wallet-requests'), api(ledUrl)];
    if (state.user.role === 'ADMIN') reqs.push(api('/api/staff'));
    const [wreqRes, ledgerRes, staffRes] = await Promise.all(reqs);

    if (staffRes) {
      const sBody = document.getElementById('staff-table-body');
      clearEl(sBody);
      for (const st of staffRes.staff) {
        const ctrl = el('div', { className: 'btn-row' });
        if (st.id !== 'adm_1') {
          ctrl.appendChild(el('button', {
            type: 'button',
            className: st.blocked ? 'btn btn-blue btn-sm' : 'btn btn-red btn-sm',
            textContent: st.blocked ? 'Unblock' : 'Block',
            onClick: async () => {
              try {
                await api('/api/staff/update', { method: 'POST', body: { staffId: st.id, blocked: !st.blocked } });
                toast(`${st.displayName} ${!st.blocked ? 'blocked' : 'unblocked'}.`);
                await renderUsersAndStaff();
              } catch (err) { toast(err.message, 'error'); }
            },
          }));
          if (st.role === 'SUBUSER') {
            ctrl.appendChild(el('button', {
              type: 'button',
              className: 'btn btn-yellow btn-sm',
              textContent: st.canDeclareResult ? 'Revoke Result' : 'Allow Result',
              onClick: async () => {
                try {
                  await api('/api/staff/update', { method: 'POST', body: { staffId: st.id, canDeclareResult: !st.canDeclareResult } });
                  toast(`Updated result permission for ${st.displayName}.`);
                  await renderUsersAndStaff();
                } catch (err) { toast(err.message, 'error'); }
              },
            }));
          }
        }
        sBody.appendChild(el('tr', { className: st.blocked ? 'row-danger' : '' }, [
          el('td', {}, el('code', { textContent: st.username })),
          el('td', { textContent: st.displayName }),
          el('td', {}, el('span', { className: st.role === 'ADMIN' ? 'badge badge-blue' : 'badge badge-yellow', textContent: st.role })),
          el('td', { textContent: st.canDeclareResult ? 'Yes' : 'No' }),
          el('td', {}, el('span', { className: st.blocked ? 'badge badge-red' : 'badge badge-blue', textContent: st.blocked ? 'BLOCKED' : 'ACTIVE' })),
          el('td', {}, ctrl),
        ]));
      }
    }

    // Wallet Requests Queue
    const wBody = document.getElementById('wreq-table-body');
    clearEl(wBody);
    for (const r of wreqRes.requests) {
      const act = el('td');
      if (r.status === 'PENDING') {
        act.appendChild(el('div', { className: 'btn-row' }, [
          el('button', {
            type: 'button',
            className: 'btn btn-blue btn-sm',
            textContent: 'Approve',
            onClick: async () => {
              try {
                await api('/api/wallet-requests/process', { method: 'POST', body: { requestId: r.id, decision: 'APPROVE' } });
                toast(`Approved ${fmtMoney(r.amount)} for ${r.userName}.`);
                await refreshAllData();
              } catch (err) { toast(err.message, 'error'); }
            },
          }),
          el('button', {
            type: 'button',
            className: 'btn btn-red btn-sm',
            textContent: 'Reject',
            onClick: async () => {
              try {
                await api('/api/wallet-requests/process', { method: 'POST', body: { requestId: r.id, decision: 'REJECT' } });
                toast(`Rejected request for ${r.userName}.`);
                await refreshAllData();
              } catch (err) { toast(err.message, 'error'); }
            },
          }),
        ]));
      } else {
        act.textContent = fmtTime(r.processedAt);
      }
      wBody.appendChild(el('tr', { className: r.status === 'PENDING' ? 'row-warn' : '' }, [
        el('td', { textContent: r.userName }),
        el('td', { textContent: r.reqType }),
        el('td', { textContent: fmtMoney(r.amount) }),
        el('td', { textContent: r.reference }),
        el('td', {}, el('span', { className: r.status === 'APPROVED' ? 'badge badge-blue' : r.status === 'REJECTED' ? 'badge badge-red' : 'badge badge-yellow', textContent: r.status })),
        act,
      ]));
    }

    // Agents / Users table
    const uBody = document.getElementById('users-table-body');
    clearEl(uBody);
    for (const u of state.users) {
      const ctrl = el('div', { className: 'btn-row' }, [
        el('button', {
          type: 'button',
          className: u.blocked ? 'btn btn-blue btn-sm' : 'btn btn-red btn-sm',
          textContent: u.blocked ? 'Unblock' : 'Block',
          onClick: async () => {
            try {
              await api('/api/users/control', { method: 'POST', body: { userId: u.id, blocked: !u.blocked } });
              toast(`${u.name} ${!u.blocked ? 'blocked' : 'unblocked'}.`);
              await refreshAllData();
            } catch (err) { toast(err.message, 'error'); }
          },
        }),
        el('button', {
          type: 'button',
          className: 'btn btn-blue btn-sm',
          textContent: 'Wallet +/-',
          onClick: () => openUserWalletModal(u),
        }),
        el('button', {
          type: 'button',
          className: 'btn btn-yellow btn-sm',
          textContent: 'Controls',
          onClick: () => openUserEditModal(u),
        }),
      ]);
      uBody.appendChild(el('tr', { className: u.blocked ? 'row-danger' : '' }, [
        el('td', {}, el('code', { textContent: u.agentCode || '-' })),
        el('td', { textContent: u.name }),
        el('td', { textContent: u.phone }),
        el('td', { textContent: `${u.type}${u.commissionPct ? ` (${u.commissionPct}%)` : ''}` }),
        el('td', {
          className: u.balance < 0 ? 'text-red' : 'text-blue',
          textContent: u.balance < 0 ? `${fmtMoney(u.balance)} (Udari)` : fmtMoney(u.balance),
        }),
        el('td', { textContent: `${fmtMoney(u.minBet)} - ${fmtMoney(u.maxBet)}` }),
        el('td', {}, el('span', { className: u.blocked ? 'badge badge-red' : 'badge badge-blue', textContent: u.blocked ? 'BLOCKED' : 'ACTIVE' })),
        el('td', {}, ctrl),
      ]));
    }

    renderLedgerTable(ledgerRes.ledger);
  }

  function renderRatesForm() {
    for (const key of ['SINGLE', 'JODI', 'SP', 'DP', 'TP', 'HALF_SANGAM', 'FULL_SANGAM']) {
      const input = document.getElementById(`rate-${key}`);
      if (input && state.rates[key] !== undefined) input.value = state.rates[key];
    }
  }

  function renderConfigForm() {
    const cfg = state.dashboard?.config;
    if (!cfg) return;
    document.getElementById('cfg-notice').value = cfg.notice || '';
    document.getElementById('cfg-min-bet').value = String(cfg.minBet || 10);
    document.getElementById('cfg-max-bet').value = String(cfg.maxBet || 50000);
    document.getElementById('cfg-allow-reg').value = cfg.allowRegistration ? 'true' : 'false';
    document.getElementById('cfg-maint').value = cfg.maintenanceMode ? 'true' : 'false';
  }

  async function loadAuditAndChart() {
    if (state.pannas.length === 0) {
      const res = await api('/api/pannas');
      state.pannas = res.pannas;
    }
    const grid = document.getElementById('panna-chart-grid');
    if (grid.childElementCount === 0) {
      for (const ank of ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0']) {
        const group = state.pannas.filter((p) => p.ank === ank);
        grid.appendChild(el('div', { className: 'panna-group-card' }, [
          el('div', { className: 'panna-group-head', textContent: `Ank ${ank} (${group.length})` }),
          el('div', { className: 'panna-chips' }, group.map((p) =>
            el('span', { className: `panna-chip ${p.type}`, textContent: p.panna })
          )),
        ]));
      }
    }

    const audit = await api('/api/audit');
    const tbody = document.getElementById('audit-table-body');
    clearEl(tbody);
    for (const row of audit.auditLogs) {
      tbody.appendChild(el('tr', {}, [
        el('td', { textContent: fmtTime(row.createdAt) }),
        el('td', { textContent: row.actor }),
        el('td', {}, el('span', { className: 'badge badge-blue', textContent: row.action })),
        el('td', { textContent: row.details }),
      ]));
    }
  }

  function fmtDec(val) {
    return Number(val || 0).toFixed(2);
  }

  async function loadDailyResultReport() {
    const agentCode = document.getElementById('dr-agent-code').value.trim();
    const marketId = document.getElementById('dr-market').value;
    const entryDate = document.getElementById('dr-date').value || todayStr();
    const cutClose = Number(document.getElementById('dr-cut-close').value || 0);
    if (!agentCode) throw new Error('Enter Agent Code (or click All Agents for full market report).');

    const params = new URLSearchParams({ agentCode, marketId, date: entryDate, cutClose: String(cutClose) });
    const res = await api(`/api/daily-result?${params.toString()}`);
    const r = res.report;
    state.lastDailyReport = res;

    document.getElementById('dr-all-wrap').classList.add('hidden');
    document.getElementById('dr-report-wrap').classList.remove('hidden');
    document.getElementById('dr-report-header').textContent = r.headerText;

    // 1. Left Table: पेमेंट
    const pBody = document.getElementById('dr-payment-body');
    clearEl(pBody);
    if (r.paymentRows.length === 0) {
      pBody.appendChild(el('tr', {}, [
        el('td', { textContent: 'पेमेंट नाही' }),
        el('td', { textContent: '0.00' }),
      ]));
    } else {
      for (const row of r.paymentRows) {
        pBody.appendChild(el('tr', {}, [
          el('td', { textContent: row.label }),
          el('td', { textContent: `(${row.winningStake}) - ${fmtDec(row.payout)}` }),
        ]));
      }
    }
    pBody.appendChild(el('tr', {}, [
      el('td', {}, el('strong', { textContent: 'एकूण' })),
      el('td', {}, el('strong', { textContent: fmtDec(r.totalPayment) })),
    ]));

    // 2. Middle Table: एकूण
    const tBody = document.getElementById('dr-total-body');
    clearEl(tBody);
    const middleRows = [
      ['ओपन काम', fmtDec(r.openWork), ''],
      ['क्लोज काम', fmtDec(r.closeWork), ''],
      ['एकूण', fmtDec(r.grossWork), ''],
      ['कट क्लोज', fmtDec(r.cutClose), ''],
      [`कमीशन (${r.commissionPct}%)`, fmtDec(r.commission), ''],
      ['एकूण', fmtDec(r.netAfterCommission), ''],
      ['पेमेंट', fmtDec(r.totalPayment), ''],
      [r.todayNetLabel, fmtDec(r.todayNet), r.todayNet >= 0 ? 'dr-val-blue' : 'dr-val-red'],
      ['मागील पेमेंट', fmtDec(r.previousBalance), r.previousBalance >= 0 ? 'dr-val-blue' : 'dr-val-red'],
      [r.grandTotalLabel, fmtDec(r.grandTotal), r.grandTotal >= 0 ? 'dr-val-blue' : 'dr-val-red'],
    ];
    for (const [label, val, cls] of middleRows) {
      tBody.appendChild(el('tr', {}, [
        el('td', { textContent: label }),
        el('td', { className: cls, textContent: val }),
      ]));
    }

    const addCell = el('td');
    if (res.alreadyAdded) {
      const wrap = el('div', { className: 'btn-row', style: 'gap:6px; align-items:center;' }, [
        el('span', { className: 'badge badge-blue', textContent: 'Added' }),
      ]);
      if (state.user && state.user.role === 'ADMIN') {
        wrap.appendChild(el('button', {
          type: 'button',
          className: 'btn btn-red btn-sm',
          textContent: 'Undo',
          onClick: async () => {
            if (!window.confirm(`Revert posted Daily Result from ${res.agent.name}'s Ledger?`)) return;
            try {
              const rev = await api('/api/daily-result/revert-ledger', {
                method: 'POST',
                body: { agentCode, marketId, entryDate },
              });
              if (rev.syncVersion !== undefined) state.syncVersion = Number(rev.syncVersion);
              toast(`Reverted Daily Result from ${res.agent.name}'s Ledger.`);
              await refreshAllData();
              await loadDailyResultReport();
            } catch (err) { toast(err.message, 'error'); }
          },
        }));
      }
      addCell.appendChild(wrap);
    } else {
      addCell.appendChild(el('button', {
        type: 'button',
        className: 'btn btn-blue btn-sm',
        textContent: '+ Add',
        onClick: async () => {
          try {
            await api('/api/daily-result/add-to-ledger', {
              method: 'POST',
              body: { agentCode, marketId, entryDate, cutClose },
            });
            toast(`Added Daily Result (${fmtDec(r.todayNet)}) to ${res.agent.name}'s Ledger!`);
            await refreshAllData();
            await loadDailyResultReport();
          } catch (err) { toast(err.message, 'error'); }
        },
      }));
    }
    tBody.appendChild(el('tr', {}, [
      el('td', { textContent: 'ADD TO LEDGER' }),
      addCell,
    ]));

    // 3. Right Table: इतर पेमेंट
    const oBody = document.getElementById('dr-other-body');
    clearEl(oBody);
    oBody.appendChild(el('tr', {}, [
      el('td', { textContent: 'मा.आ. पेमेंट येणे' }),
      el('td', { textContent: fmtDec(r.otherPaymentsNet) }),
    ]));
    for (const p of r.otherPayments) {
      oBody.appendChild(el('tr', {}, [
        el('td', { textContent: `${p.paymentMedium} (${p.transactionHead})` }),
        el('td', {
          className: p.transactionType === 'CREDIT' ? 'dr-val-blue' : 'dr-val-red',
          textContent: `${p.transactionType === 'DEBIT' ? '-' : '+'}${fmtDec(p.amount)}`,
        }),
      ]));
    }
  }

  async function loadAllAgentsDailyResult() {
    const marketId = document.getElementById('dr-market').value;
    const entryDate = document.getElementById('dr-date').value || todayStr();
    const cutClose = Number(document.getElementById('dr-cut-close').value || 0);
    if (!marketId) throw new Error('Select a Market first.');

    const params = new URLSearchParams({ marketId, date: entryDate, cutClose: String(cutClose) });
    const res = await api(`/api/daily-result/all-agents?${params.toString()}`);

    document.getElementById('dr-report-wrap').classList.add('hidden');
    document.getElementById('dr-all-wrap').classList.remove('hidden');
    const m = res.market;
    const disp = `${m.openPanna || '***'}/${m.closePanna || '***'}(${m.jodi || (m.openAnk ? `${m.openAnk}*` : '**')})`;
    document.getElementById('dr-all-header').textContent = `ALL AGENTS HISHOB — ${m.name.toUpperCase()} — ${disp} — DATE: ${res.entryDate}`;

    const tbody = document.getElementById('dr-all-body');
    clearEl(tbody);
    for (const row of res.rows) {
      const tr = el('tr', {
        style: 'cursor:pointer;',
        title: `Click to open ${row.agentName}'s 3-table Hishob`,
        onClick: async () => {
          document.getElementById('dr-agent-code').value = row.agentCode;
          syncAgentCodeInputs();
          await loadDailyResultReport();
        },
      }, [
        el('td', {}, el('code', { textContent: row.agentCode })),
        el('td', { textContent: row.agentName }),
        el('td', { textContent: fmtDec(row.openWork) }),
        el('td', { textContent: fmtDec(row.closeWork) }),
        el('td', { textContent: fmtDec(row.grossWork) }),
        el('td', { textContent: fmtDec(row.commission) }),
        el('td', { textContent: fmtDec(row.netAfterCommission) }),
        el('td', { textContent: fmtDec(row.totalPayment) }),
        el('td', { className: row.todayNet >= 0 ? 'dr-val-blue' : 'dr-val-red', textContent: fmtDec(row.todayNet) }),
        el('td', { className: row.previousBalance >= 0 ? 'dr-val-blue' : 'dr-val-red', textContent: fmtDec(row.previousBalance) }),
        el('td', { className: row.grandTotal >= 0 ? 'dr-val-blue' : 'dr-val-red', textContent: fmtDec(row.grandTotal) }),
        el('td', {}, el('span', { className: row.alreadyAdded ? 'badge badge-blue' : 'badge badge-white', textContent: row.alreadyAdded ? 'Added' : 'Pending' })),
      ]);
      tbody.appendChild(tr);
    }

    const t = res.totals;
    tbody.appendChild(el('tr', { style: 'background:#f1f5f9; font-weight:700;' }, [
      el('td', { textContent: 'TOTAL' }),
      el('td', { textContent: `${res.rows.length} Agents` }),
      el('td', { textContent: fmtDec(t.openWork) }),
      el('td', { textContent: fmtDec(t.closeWork) }),
      el('td', { textContent: fmtDec(t.grossWork) }),
      el('td', { textContent: fmtDec(t.commission) }),
      el('td', { textContent: fmtDec(t.netAfterCommission) }),
      el('td', { textContent: fmtDec(t.totalPayment) }),
      el('td', { className: t.todayNet >= 0 ? 'dr-val-blue' : 'dr-val-red', textContent: fmtDec(t.todayNet) }),
      el('td', { className: t.previousBalance >= 0 ? 'dr-val-blue' : 'dr-val-red', textContent: fmtDec(t.previousBalance) }),
      el('td', { className: t.grandTotal >= 0 ? 'dr-val-blue' : 'dr-val-red', textContent: fmtDec(t.grandTotal) }),
      el('td', { textContent: '-' }),
    ]));
  }

  async function switchTab(tabName) {
    state.currentTab = tabName;
    closeDrawer();
    document.querySelectorAll('.drawer-btn[data-tab]').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tab === tabName);
    });
    document.querySelectorAll('.tab-panel').forEach((panel) => {
      panel.classList.toggle('active', panel.id === `tab-${tabName}`);
    });

    try {
      if (tabName === 'dashboard') await refreshCrmWorkspace();
      else if (tabName === 'daily-result') {
        if (!document.getElementById('dr-report-wrap').classList.contains('hidden')) {
          await loadDailyResultReport();
        }
      }
      else if (tabName === 'add-payment') await loadPayments();
      else if (tabName === 'markets') await loadDateResults();
      else if (tabName === 'exposure') {
        await loadExposure();
        await loadLiveBets();
      }
      else if (tabName === 'users') await renderUsersAndStaff();
      else if (tabName === 'rates') await loadAuditAndChart();
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  function getAutoBoxLength() {
    const m = state.activeMode;
    if (m === 'OPEN' || m === 'CLOSE' || m === 'BERIZ' || m === 'FARAK') return 1;
    if (m === 'JODI' || m === 'CHOKADA') return 2;
    if (m === 'CUT') return 3;
    if (m === 'OPEN_PAN' || m === 'CLOSE_PAN') return state.pannaFilter ? 0 : 3;
    return 0;
  }

  function renderNumberChips() {
    const list = document.getElementById('crm-row-list');
    clearEl(list);
    if (state.numberChips.length === 0) {
      list.classList.add('hidden');
      return;
    }
    list.classList.remove('hidden');
    state.numberChips.forEach((num, idx) => {
      list.appendChild(
        el('div', { className: 'num-row-item' }, [
          el('span', { textContent: num }),
          el('button', {
            type: 'button',
            className: 'num-row-del-btn',
            title: `Remove ${num}`,
            textContent: '-',
            onClick: () => {
              state.numberChips.splice(idx, 1);
              renderNumberChips();
              updateExpandPreview();
              document.getElementById('crm-number').focus();
            },
          }),
        ])
      );
    });
  }

  function selectEntryMode(mode) {
    const pill = document.querySelector(`.mode-pill[data-mode="${mode}"]`);
    if (!pill) return;
    state.activeMode = mode;
    state.numberChips = [];
    document.getElementById('crm-number').value = '';
    document.getElementById('crm-number-2').value = '';
    renderNumberChips();
    document.querySelectorAll('.mode-pill').forEach((p) => p.classList.toggle('active', p === pill));
    const radio = pill.querySelector('input[type="radio"]');
    if (radio) radio.checked = true;
    syncModeUi();
    updateExpandPreview();
    if (state.activeMode === 'ULTA_PAN' || state.activeMode === 'SARAL_PAN') {
      document.getElementById('dual-left-num').focus();
    } else {
      document.getElementById('crm-number').focus();
    }
  }

  function syncModeUi() {
    const m = state.activeMode;
    const isDual = m === 'ULTA_PAN' || m === 'SARAL_PAN';
    const isRunning = m === 'RUNNING_PAN';
    const isCycle = m === 'CYCLE';
    const isSangam = m === 'SANGAM';
    const isMotor = m === 'MOTOR';

    document.getElementById('crm-standard-inputs').classList.toggle('hidden', isDual);
    document.getElementById('crm-dual-inputs').classList.toggle('hidden', !isDual);

    if (isDual) {
      state.numberChips = [];
      renderNumberChips();
      const leftLabel = m === 'ULTA_PAN' ? 'GUNULE' : 'SARAL-PAN';
      const rightLabel = m === 'ULTA_PAN' ? 'ULTA-PAN' : 'GUNULE';
      document.getElementById('dual-left-num-label').textContent = leftLabel;
      document.getElementById('dual-left-foot-num').textContent = leftLabel;
      document.getElementById('dual-right-num-label').textContent = rightLabel;
      document.getElementById('dual-right-foot-num').textContent = rightLabel;
      document.getElementById('dual-left-num').placeholder = leftLabel;
      document.getElementById('dual-right-num').placeholder = rightLabel;
    } else {
      const wrap2 = document.getElementById('crm-number2-wrap');
      const num1 = document.getElementById('crm-number');
      const num2 = document.getElementById('crm-number-2');
      const num1Label = document.getElementById('crm-num1-label');
      const num2Label = document.getElementById('crm-num2-label');
      const num2Sub = document.getElementById('crm-num2-sub');

      wrap2.classList.toggle('hidden', !isRunning && !isCycle && !isSangam);
      if (isRunning) {
        num1Label.textContent = 'ENTER NUMBER';
        num1.setAttribute('maxlength', '3');
        num1.placeholder = 'Start Panna (3 digits)';
        num2Label.textContent = 'ENTER ANOTHER NUMBER';
        num2.setAttribute('maxlength', '3');
        num2.placeholder = 'Number 2 (3 digits)';
        num2Sub.textContent = 'END PANNA (SMALL → BIGGER)';
      } else if (isCycle) {
        num1Label.textContent = 'NUMBER';
        num1.setAttribute('maxlength', '9');
        num1.placeholder = 'Open Cycle (2-9 digits)';
        num2Label.textContent = 'CLOSE NO.';
        num2.setAttribute('maxlength', '9');
        num2.placeholder = 'Close No. (2-9 digits, optional)';
        num2Sub.textContent = 'CLOSE NO. (2-9 DIGITS)';
      } else if (isSangam) {
        num1Label.textContent = 'OPEN (Ank / Panna)';
        num1.setAttribute('maxlength', '3');
        num1.placeholder = '1 digit or 3-digit Panna';
        num2Label.textContent = 'CLOSE (Ank / Panna)';
        num2.setAttribute('maxlength', '3');
        num2.placeholder = '1 digit or 3-digit Panna';
        num2Sub.textContent = '1+3 / 3+1 HALF SANGAM · 3+3 FULL';
      } else if (isMotor) {
        num1Label.textContent = 'MOTOR DIGITS (3-10)';
        num1.setAttribute('maxlength', '10');
        num1.placeholder = 'e.g. 12345 (select SP/DP/TP)';
        num2.value = '';
      } else {
        num1Label.textContent = 'ENTER NUMBER';
        const autoLen = getAutoBoxLength();
        if (autoLen > 0) {
          num1.setAttribute('maxlength', String(autoLen));
          num1.placeholder = `Type ${autoLen}-digit no. (auto-adds next)`;
        } else {
          num1.removeAttribute('maxlength');
          num1.placeholder = 'Enter Ank or 3-digit Panna';
        }
        num2.value = '';
      }
    }

    const sessSel = document.getElementById('crm-pan-session');
    if (m === 'CLOSE_PAN' || m === 'CLOSE') {
      sessSel.value = 'CLOSE';
    } else {
      sessSel.value = 'OPEN';
    }
  }

  function updateExpandPreview() {
    const box = document.getElementById('crm-expand-preview');
    const m = state.activeMode;
    const sessTxt = document.getElementById('crm-pan-session').value;
    const filterTxt = state.pannaFilter ? ` [${state.pannaFilter}]` : '';

    if (m === 'ULTA_PAN' || m === 'SARAL_PAN') {
      const lNum = document.getElementById('dual-left-num').value.trim();
      const lAmt = Number(document.getElementById('dual-left-amt').value || 0);
      const rNum = document.getElementById('dual-right-num').value.trim();
      const rAmt = Number(document.getElementById('dual-right-amt').value || 0);
      if (!lNum && !rNum) {
        box.classList.add('hidden');
        return;
      }
      const lLabel = m === 'ULTA_PAN' ? 'GUNULE' : 'SARAL-PAN';
      const rLabel = m === 'ULTA_PAN' ? 'ULTA-PAN' : 'GUNULE';
      const parts = [];
      if (lNum) parts.push(`${lLabel}: ${lNum}${lAmt > 0 ? ` @ ${fmtMoney(lAmt)}` : ''}`);
      if (rNum) parts.push(`${rLabel}: ${rNum}${rAmt > 0 ? ` @ ${fmtMoney(rAmt)}` : ''}`);
      box.classList.remove('hidden');
      box.textContent = `Mode: ${m.replace('_', ' ')} (${sessTxt}) | ${parts.join('  +  ')}`;
      return;
    }

    const typed = document.getElementById('crm-number').value.trim();
    const combinedNum = [...state.numberChips, typed].filter(Boolean).join(', ');
    const num2 = document.getElementById('crm-number-2').value.trim();
    const amt = Number(document.getElementById('crm-amount').value || 0);
    if (!combinedNum && !num2 && m !== 'RUNNING_PAN') {
      box.classList.add('hidden');
      return;
    }

    if (m === 'RUNNING_PAN') {
      if (/^[0-9]{3}$/.test(typed) && /^[0-9]{3}$/.test(num2)) {
        const p1 = analyzeThreeDigits(typed).canonical;
        const p2 = analyzeThreeDigits(num2).canonical;
        box.classList.remove('hidden');
        box.textContent = `Mode: RUNNING PAN (${sessTxt})${filterTxt} | Range: ${p1} → ${p2}${amt > 0 ? ` @ ${fmtMoney(amt)} per Panna` : ' | Enter Amount'}`;
        return;
      }
      if (/^[0-9]{3}$/.test(typed) && !num2) {
        box.classList.remove('hidden');
        box.textContent = `Mode: RUNNING PAN (${sessTxt}) | Start: ${analyzeThreeDigits(typed).canonical} → Enter 3 digits in Number 2`;
        return;
      }
    }

    if (m === 'CYCLE') {
      box.classList.remove('hidden');
      box.textContent = `Mode: CYCLE | Open No: ${typed || '-'} | Close No: ${num2 || '-'}${amt > 0 ? ` @ ${fmtMoney(amt)} per Panna` : ' | Enter Amount'}`;
      return;
    }

    if (m === 'SANGAM') {
      box.classList.remove('hidden');
      box.textContent = `Mode: SANGAM (FULL) | ${typed || '*'} - ${num2 || '*'}${amt > 0 ? ` @ ${fmtMoney(amt)}` : ' | Enter Amount'}`;
      return;
    }

    if (m === 'MOTOR') {
      box.classList.remove('hidden');
      box.textContent = `Mode: MOTOR (${sessTxt}) [${state.pannaFilter || 'SP'}] | Digits: ${typed || '-'}${amt > 0 ? ` @ ${fmtMoney(amt)} per Panna` : ' | Enter Amount'}`;
      return;
    }

    box.classList.remove('hidden');
    if (m === 'CHOKADA' || m === 'JODI') {
      const tokens = combinedNum ? combinedNum.split(/[\s,;]+/).filter(Boolean) : [];
      const total4x = amt > 0 ? amt * 4 * Math.max(1, tokens.length) : 0;
      const modeName = m === 'CHOKADA' ? 'CHOKADA' : 'JODI';
      box.textContent = amt > 0
        ? `Mode: ${modeName} (${sessTxt}) | Numbers: [${combinedNum}] | Total: ${fmtMoney(total4x)} (4x × ${fmtMoney(amt)})`
        : `Mode: ${modeName} (${sessTxt}) | Numbers: [${combinedNum}] — Enter Amount (4x)`;
      return;
    }
    box.textContent = amt > 0
      ? `Mode: ${m.replace('_', ' ')} (${sessTxt})${filterTxt} | Numbers: [${combinedNum || 'ALL'}] @ ${fmtMoney(amt)} per number`
      : `Mode: ${m.replace('_', ' ')} (${sessTxt})${filterTxt} | Numbers: [${combinedNum}] — Enter Amount or keep typing next number`;
  }

  function startRealtimeSync() {
    if (state.pollTimer) clearInterval(state.pollTimer);
    state.pollTimer = setInterval(async () => {
      if (!state.authenticated || document.hidden || state.syncInFlight) return;
      state.syncInFlight = true;
      try {
        const res = await fetch('/api/sync', { credentials: 'same-origin' });
        if (!res.ok) return;
        const sync = await res.json();
        if (Number(sync.syncVersion) !== Number(state.syncVersion)) {
          await refreshAllData();
        }
      } catch { /* ignore */ } finally {
        state.syncInFlight = false;
      }
    }, 6000);
  }

  function bindEvents() {
    document.getElementById('crm-date').value = todayStr();
    document.getElementById('pay-date').value = todayStr();
    document.getElementById('dr-date').value = todayStr();
    document.getElementById('res-date').value = todayStr();
    syncModeUi();

    document.getElementById('menu-open-btn').addEventListener('click', openDrawer);
    document.getElementById('menu-close-btn').addEventListener('click', closeDrawer);
    document.getElementById('drawer-backdrop').addEventListener('click', closeDrawer);

    document.querySelectorAll('.drawer-btn[data-tab]').forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });

    document.getElementById('fill-demo-btn').addEventListener('click', () => {
      document.getElementById('login-username').value = 'admin';
      document.getElementById('login-password').value = 'Admin@123';
    });

    document.getElementById('fill-subuser-btn').addEventListener('click', () => {
      document.getElementById('login-username').value = 'sidhu';
      document.getElementById('login-password').value = 'Sidhu@123';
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
        toast(`Welcome ${res.user.displayName}!`);
      } catch (err) { toast(err.message, 'error'); }
    });

    document.getElementById('logout-btn').addEventListener('click', async () => {
      try { await api('/api/auth/logout', { method: 'POST' }); } catch { /* ignore */ }
      state.authenticated = false;
      state.csrfToken = null;
      showLogin();
      toast('Logged out.', 'info');
    });

    // CRM Context lookup (debounced to keep typing crisp and avoid redundant DB queries)
    document.getElementById('crm-agent-code').addEventListener('input', () => {
      syncAgentCodeInputs();
      if (state.crmAgentDebounce) clearTimeout(state.crmAgentDebounce);
      state.crmAgentDebounce = setTimeout(() => {
        refreshCrmWorkspace().catch(() => {});
      }, 180);
    });
    document.getElementById('crm-market').addEventListener('change', () => refreshCrmWorkspace().catch(() => {}));
    document.getElementById('crm-date').addEventListener('change', () => refreshCrmWorkspace().catch(() => {}));
    document.getElementById('crm-msg-no').addEventListener('change', () => refreshCrmWorkspace().catch(() => {}));
    document.getElementById('crm-grouped-toggle').addEventListener('change', renderCrmCards);

    document.getElementById('crm-select-all-btn').addEventListener('click', () => {
      const cards = state.crmData.cards || [];
      if (cards.length === 0) return;
      if (state.selectedCardIds.size === cards.length) {
        state.selectedCardIds.clear();
      } else {
        for (const c of cards) state.selectedCardIds.add(c.id);
      }
      renderCrmCards();
    });

    document.getElementById('crm-del-selected-btn').addEventListener('click', async () => {
      const ids = Array.from(state.selectedCardIds);
      if (ids.length === 0) return;
      const cards = state.crmData.cards || [];
      const selTotal = cards.filter((c) => state.selectedCardIds.has(c.id)).reduce((s, c) => s + Number(c.totalAmount || 0), 0);
      if (!window.confirm(`Delete ${ids.length} selected card(s) and refund ${fmtMoney(selTotal)}?`)) return;
      try {
        const res = await api('/api/crm/cards/delete-many', {
          method: 'POST',
          body: { cardIds: ids },
        });
        state.selectedCardIds.clear();
        if (res.syncVersion !== undefined) state.syncVersion = Number(res.syncVersion);
        toast(`Deleted ${res.deletedCount} card(s) & refunded ${fmtMoney(res.refunded)}.`);
        const [usersRes] = await Promise.all([api('/api/users'), refreshCrmWorkspace()]);
        state.users = usersRes.users;
        syncAgentCodeInputs();
      } catch (err) { toast(err.message, 'error'); }
    });

    document.getElementById('pay-agent-code').addEventListener('input', syncAgentCodeInputs);
    document.getElementById('dr-agent-code').addEventListener('input', syncAgentCodeInputs);

    document.getElementById('dr-filter-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await loadDailyResultReport();
      } catch (err) { toast(err.message, 'error'); }
    });

    document.getElementById('dr-all-agents-btn').addEventListener('click', async () => {
      try {
        await loadAllAgentsDailyResult();
      } catch (err) { toast(err.message, 'error'); }
    });

    document.getElementById('dr-copy-patti-btn').addEventListener('click', () => {
      const res = state.lastDailyReport;
      if (!res || document.getElementById('dr-report-wrap').classList.contains('hidden')) {
        toast('Load an Agent Daily Result first.', 'error');
        return;
      }
      const r = res.report;
      const lines = [
        `*${r.headerText}*`,
        `Open: ${fmtDec(r.openWork)} | Close: ${fmtDec(r.closeWork)} | Total: ${fmtDec(r.grossWork)}`,
        ...(r.cutClose > 0 ? [`Cut Close: ${fmtDec(r.cutClose)}`] : []),
        `Comm (${r.commissionPct}%): ${fmtDec(r.commission)} | Net: ${fmtDec(r.netAfterCommission)}`,
        `Payment (Win): ${fmtDec(r.totalPayment)}`,
        ...r.paymentRows.map((p) => `  • ${p.label}: (${p.winningStake}) - ${fmtDec(p.payout)}`),
        `${r.todayNetLabel}: ${fmtDec(r.todayNet)}`,
        `Prev Bal: ${fmtDec(r.previousBalance)}`,
        `*${r.grandTotalLabel}: ${fmtDec(r.grandTotal)}*`,
      ];
      copyTextToClipboard(lines.join('\n'), 'Copied Patti slip to clipboard!');
    });

    document.getElementById('dr-refresh-btn').addEventListener('click', async () => {
      try {
        await refreshAllData();
        if (!document.getElementById('dr-all-wrap').classList.contains('hidden')) {
          await loadAllAgentsDailyResult();
        } else if (document.getElementById('dr-agent-code').value.trim()) {
          await loadDailyResultReport();
        }
        toast('Daily Result refreshed.');
      } catch (err) { toast(err.message, 'error'); }
    });

    document.getElementById('pay-filter-agent').addEventListener('input', renderPaymentsTable);
    document.getElementById('pay-filter-date').addEventListener('change', renderPaymentsTable);
    document.getElementById('pay-filter-clear').addEventListener('click', () => {
      document.getElementById('pay-filter-agent').value = '';
      document.getElementById('pay-filter-date').value = '';
      renderPaymentsTable();
    });

    document.getElementById('ledger-filter-user').addEventListener('change', () => loadLedgerOnly().catch((err) => toast(err.message, 'error')));
    document.getElementById('ledger-reload-btn').addEventListener('click', () => loadLedgerOnly().catch((err) => toast(err.message, 'error')));

    // 13 Mode Radio Pills + Motor/Sangam
    document.querySelectorAll('.mode-pill').forEach((pill) => {
      pill.addEventListener('click', () => selectEntryMode(pill.dataset.mode));
    });

    // Global Keyboard Shortcuts & Arrow/Enter Navigation across CRM
    const MODE_SHORTCUTS = {
      o: 'OPEN',
      j: 'JODI',
      h: 'CHOKADA',
      y: 'CYCLE',
      t: 'CUT',
      r: 'RUNNING_PAN',
      s: 'SARAL_PAN',
      u: 'ULTA_PAN',
      b: 'BERIZ',
      f: 'FARAK',
      p: 'OPEN_PAN',
      l: 'CLOSE_PAN',
      c: 'CLOSE',
      m: 'MOTOR',
      k: 'SANGAM',
    };
    const NUMERIC_INPUT_IDS = new Set([
      'crm-number', 'crm-number-2', 'crm-amount',
      'dual-left-num', 'dual-left-amt', 'dual-right-num', 'dual-right-amt',
    ]);

    function getNavOrder() {
      const isDual = state.activeMode === 'ULTA_PAN' || state.activeMode === 'SARAL_PAN';
      const hasNum2 = state.activeMode === 'RUNNING_PAN' || state.activeMode === 'CYCLE' || state.activeMode === 'SANGAM';
      const topBar = ['crm-agent-code', 'crm-market', 'crm-date', 'crm-msg-no'];
      if (isDual) {
        return [...topBar, 'dual-left-num', 'dual-left-amt', 'dual-right-num', 'dual-right-amt', 'crm-submit-btn', 'crm-save-msg-btn'];
      }
      return hasNum2
        ? [...topBar, 'crm-number', 'crm-number-2', 'crm-amount', 'crm-submit-btn', 'crm-save-msg-btn']
        : [...topBar, 'crm-number', 'crm-amount', 'crm-submit-btn', 'crm-save-msg-btn'];
    }

    function moveFocusRelative(step) {
      const order = getNavOrder();
      const activeId = document.activeElement?.id || '';
      const idx = order.indexOf(activeId);
      if (idx === -1) return;
      const nextIdx = (idx + step + order.length) % order.length;
      const target = document.getElementById(order[nextIdx]);
      if (target) {
        target.focus();
        if (target.select && target.tagName === 'INPUT' && target.type !== 'date') target.select();
      }
    }

    document.addEventListener('keydown', (e) => {
      if (!state.authenticated) return;

      if (e.key === 'Escape') {
        closeDrawer();
        document.getElementById('card-edit-modal').classList.add('hidden');
        document.getElementById('user-action-modal').classList.add('hidden');
        document.getElementById('bulk-paste-modal').classList.add('hidden');
        document.getElementById('market-edit-modal').classList.add('hidden');
        return;
      }

      if (!document.getElementById('card-edit-modal').classList.contains('hidden')) return;
      if (!document.getElementById('user-action-modal').classList.contains('hidden')) return;
      if (!document.getElementById('bulk-paste-modal').classList.contains('hidden')) return;
      if (!document.getElementById('market-edit-modal').classList.contains('hidden')) return;

      const key = String(e.key || '').toLowerCase();
      const hasCtrl = e.ctrlKey || e.metaKey;

      // Ctrl+Q or Alt+Q -> focus Agent ID from anywhere
      if ((hasCtrl || e.altKey) && key === 'q') {
        e.preventDefault();
        if (state.currentTab !== 'dashboard') switchTab('dashboard');
        const ag = document.getElementById('crm-agent-code');
        if (ag) { ag.focus(); ag.select(); }
        return;
      }

      if (state.currentTab !== 'dashboard') return;

      // Ctrl+S -> Save Msg
      if (hasCtrl && !e.altKey && key === 's') {
        e.preventDefault();
        document.getElementById('crm-save-msg-btn').click();
        return;
      }

      // Ctrl+B -> Open Bulk Paste Msg Modal
      if (hasCtrl && !e.altKey && key === 'b') {
        e.preventDefault();
        document.getElementById('crm-paste-msg-btn').click();
        return;
      }

      // Ctrl+D -> Clear Numbers
      if (hasCtrl && !e.altKey && key === 'd') {
        e.preventDefault();
        document.getElementById('crm-clear-num-btn').click();
        return;
      }

      const active = document.activeElement;
      const activeId = active?.id || '';
      const tag = (active?.tagName || '').toLowerCase();

      // Forward / Backward Arrow Keys between CRM controls
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        const order = getNavOrder();
        if (order.includes(activeId)) {
          let atBoundary = true;
          if (tag === 'input' && active.type === 'text') {
            try {
              const s = active.selectionStart ?? 0;
              const end = active.selectionEnd ?? 0;
              const len = (active.value || '').length;
              atBoundary = e.key === 'ArrowRight' ? (end >= len) : (s === 0);
            } catch { atBoundary = true; }
          } else if (tag === 'input' && active.type === 'number') {
            atBoundary = !active.value || e.altKey;
          }
          if (atBoundary) {
            e.preventDefault();
            moveFocusRelative(e.key === 'ArrowRight' ? 1 : -1);
            return;
          }
        }
      }

      // Alt+1/2/3 -> SP/DP/TP sub-filter
      if (e.altKey && !hasCtrl && ['1', '2', '3'].includes(key)) {
        e.preventDefault();
        const pf = key === '1' ? 'SP' : key === '2' ? 'DP' : 'TP';
        const btn = document.querySelector(`.sub-pill[data-pfilter="${pf}"]`);
        if (btn) btn.click();
        return;
      }

      // G -> Toggle Grouped View, A -> Toggle Open/Close Session
      const isBareShortcutContext = !hasCtrl && !e.altKey && (
        NUMERIC_INPUT_IDS.has(activeId) || !['input', 'textarea', 'select'].includes(tag)
      );
      if ((key === 'g' && (isBareShortcutContext || e.altKey)) && !hasCtrl) {
        e.preventDefault();
        const chk = document.getElementById('crm-grouped-toggle');
        chk.checked = !chk.checked;
        renderCrmCards();
        return;
      }
      if ((key === 'a' && (isBareShortcutContext || e.altKey)) && !hasCtrl) {
        e.preventDefault();
        const sel = document.getElementById('crm-pan-session');
        sel.value = sel.value === 'OPEN' ? 'CLOSE' : 'OPEN';
        updateExpandPreview();
        return;
      }

      // Delete key clears rows when inside empty numeric field
      if (e.key === 'Delete' && NUMERIC_INPUT_IDS.has(activeId) && !active.value) {
        e.preventDefault();
        document.getElementById('crm-clear-num-btn').click();
        return;
      }

      // Mode switch shortcuts (O, J/Ctrl+J, H, Y, T, R, S, U, B, F, P, L, C)
      const targetMode = MODE_SHORTCUTS[key];
      if (!targetMode) return;
      const isCtrlJ = hasCtrl && key === 'j';
      const isAltCombo = e.altKey && !hasCtrl;
      if (isCtrlJ || isAltCombo || isBareShortcutContext) {
        e.preventDefault();
        selectEntryMode(targetMode);
      }
    });

    // Enter navigation for top context inputs & dual-pair boxes
    document.getElementById('crm-agent-code').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        const mkt = document.getElementById('crm-market');
        if (!mkt.value) { mkt.focus(); return; }
        if (state.activeMode === 'ULTA_PAN' || state.activeMode === 'SARAL_PAN') {
          document.getElementById('dual-left-num').focus();
        } else {
          document.getElementById('crm-number').focus();
        }
      }
    });
    ['crm-market', 'crm-date', 'crm-msg-no'].forEach((id) => {
      document.getElementById(id).addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          if (state.activeMode === 'ULTA_PAN' || state.activeMode === 'SARAL_PAN') {
            document.getElementById('dual-left-num').focus();
          } else {
            document.getElementById('crm-number').focus();
          }
        }
      });
    });
    document.getElementById('dual-left-num').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); document.getElementById('dual-left-amt').focus(); }
    });
    document.getElementById('dual-left-amt').addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && document.getElementById('dual-right-num').value.trim()) {
        e.preventDefault();
        document.getElementById('dual-right-amt').focus();
      }
    });
    document.getElementById('dual-right-num').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); document.getElementById('dual-right-amt').focus(); }
    });

    // SP / DP / TP Sub-pills
    document.querySelectorAll('.sub-pill').forEach((btn) => {
      btn.addEventListener('click', () => {
        const pf = btn.dataset.pfilter;
        state.pannaFilter = state.pannaFilter === pf ? '' : pf;
        document.querySelectorAll('.sub-pill').forEach((b) => b.classList.toggle('active', b.dataset.pfilter === state.pannaFilter));
        syncModeUi();
        updateExpandPreview();
      });
    });

    document.getElementById('crm-pan-session').addEventListener('change', updateExpandPreview);

    document.getElementById('crm-clear-num-btn').addEventListener('click', () => {
      state.numberChips = [];
      renderNumberChips();
      document.getElementById('crm-number').value = '';
      document.getElementById('crm-number-2').value = '';
      updateExpandPreview();
      document.getElementById('crm-number').focus();
    });

    document.getElementById('dual-left-del').addEventListener('click', () => {
      document.getElementById('dual-left-num').value = '';
      document.getElementById('dual-left-amt').value = '';
      updateExpandPreview();
      document.getElementById('dual-left-num').focus();
    });

    document.getElementById('dual-right-del').addEventListener('click', () => {
      document.getElementById('dual-right-num').value = '';
      document.getElementById('dual-right-amt').value = '';
      updateExpandPreview();
      document.getElementById('dual-right-num').focus();
    });

    ['dual-left-num', 'dual-left-amt', 'dual-right-num', 'dual-right-amt'].forEach((id) => {
      document.getElementById(id).addEventListener('input', updateExpandPreview);
    });

    document.getElementById('crm-number').addEventListener('input', (e) => {
      const m = state.activeMode;
      if (m === 'RUNNING_PAN') {
        const digitsOnly = e.target.value.replace(/\D/g, '').slice(0, 3);
        if (e.target.value !== digitsOnly) e.target.value = digitsOnly;
        updateExpandPreview();
        if (digitsOnly.length === 3) {
          document.getElementById('crm-number-2').focus();
        }
        return;
      }
      if (m === 'CYCLE' || m === 'MOTOR') {
        const digitsOnly = e.target.value.replace(/\D/g, '').slice(0, m === 'MOTOR' ? 10 : 9);
        if (e.target.value !== digitsOnly) e.target.value = digitsOnly;
        updateExpandPreview();
        return;
      }
      if (m === 'SANGAM') {
        const digitsOnly = e.target.value.replace(/\D/g, '').slice(0, 3);
        if (e.target.value !== digitsOnly) e.target.value = digitsOnly;
        updateExpandPreview();
        if (digitsOnly.length === 3) {
          document.getElementById('crm-number-2').focus();
        }
        return;
      }
      const autoLen = getAutoBoxLength();
      if (autoLen > 0) {
        const digitsOnly = e.target.value.replace(/\D/g, '');
        if (digitsOnly.length >= autoLen) {
          const chipVal = digitsOnly.slice(0, autoLen);
          state.numberChips.push(chipVal);
          e.target.value = digitsOnly.slice(autoLen);
          renderNumberChips();
        } else if (e.target.value !== digitsOnly) {
          e.target.value = digitsOnly;
        }
      }
      updateExpandPreview();
    });

    document.getElementById('crm-number').addEventListener('keydown', (e) => {
      if (e.key === 'Backspace' && !e.target.value && state.numberChips.length > 0) {
        state.numberChips.pop();
        renderNumberChips();
        updateExpandPreview();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        if (state.activeMode === 'CYCLE' || state.activeMode === 'RUNNING_PAN' || state.activeMode === 'SANGAM') {
          const num2 = document.getElementById('crm-number-2');
          if (!num2.value) { num2.focus(); return; }
        }
        document.getElementById('crm-amount').focus();
      }
    });

    document.getElementById('crm-number-2').addEventListener('input', (e) => {
      const isCycle = state.activeMode === 'CYCLE';
      const isSangam = state.activeMode === 'SANGAM';
      const targetLen = isCycle ? 9 : 3;
      const digitsOnly = e.target.value.replace(/\D/g, '').slice(0, targetLen);
      if (e.target.value !== digitsOnly) e.target.value = digitsOnly;
      updateExpandPreview();
      if (!isCycle && !isSangam && digitsOnly.length === 3) {
        document.getElementById('crm-amount').focus();
      } else if (isSangam && digitsOnly.length === 3) {
        document.getElementById('crm-amount').focus();
      }
    });

    document.getElementById('crm-number-2').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        document.getElementById('crm-amount').focus();
      }
    });

    document.getElementById('crm-amount').addEventListener('input', updateExpandPreview);

    document.getElementById('crm-entry-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const agentCode = document.getElementById('crm-agent-code').value.trim();
        const agent = lookupAgentByCode(agentCode);
        const msgSel = document.getElementById('crm-msg-no').value;
        const panSession = document.getElementById('crm-pan-session').value;
        const marketId = document.getElementById('crm-market').value;
        const entryDate = document.getElementById('crm-date').value || todayStr();
        const msgNo = msgSel === 'ALL' ? 'Null' : msgSel;

        if (state.activeMode === 'ULTA_PAN' || state.activeMode === 'SARAL_PAN') {
          const lNum = document.getElementById('dual-left-num').value.trim();
          const lAmt = Number(document.getElementById('dual-left-amt').value || 0);
          const rNum = document.getElementById('dual-right-num').value.trim();
          const rAmt = Number(document.getElementById('dual-right-amt').value || 0);
          if (!lNum && !rNum) throw new Error('Enter at least one number pair to submit.');

          const leftMode = state.activeMode === 'ULTA_PAN' ? 'GUNULE' : 'SARAL_PAN';
          const rightMode = state.activeMode === 'ULTA_PAN' ? 'ULTA_PAN' : 'GUNULE';
          let submittedCount = 0;
          let lastRes = null;

          if (lNum) {
            lastRes = await api('/api/crm/cards', {
              method: 'POST',
              body: { marketId, userId: agent ? agent.id : '', agentCode, entryDate, msgNo, mode: leftMode, numberInput: lNum, amount: lAmt, pannaFilter: state.pannaFilter, panSession },
            });
            submittedCount += 1;
          }
          if (rNum) {
            lastRes = await api('/api/crm/cards', {
              method: 'POST',
              body: { marketId, userId: agent ? agent.id : '', agentCode, entryDate, msgNo, mode: rightMode, numberInput: rNum, amount: rAmt, pannaFilter: state.pannaFilter, panSession },
            });
            submittedCount += 1;
          }
          document.getElementById('dual-left-num').value = '';
          document.getElementById('dual-left-amt').value = '';
          document.getElementById('dual-right-num').value = '';
          document.getElementById('dual-right-amt').value = '';
          updateExpandPreview();
          toast(`Submitted ${submittedCount} entry card(s).`);
          await applyCrmMutation(lastRes?.card?.userId, lastRes?.userBalance, lastRes?.syncVersion);
          document.getElementById('dual-left-num').focus();
          return;
        }

        const typed = document.getElementById('crm-number').value.trim();
        const numberInput = [...state.numberChips, typed].filter(Boolean).join(', ');
        const res = await api('/api/crm/cards', {
          method: 'POST',
          body: {
            marketId,
            userId: agent ? agent.id : '',
            agentCode,
            entryDate,
            msgNo,
            mode: state.activeMode,
            numberInput,
            secondNumberInput: document.getElementById('crm-number-2').value.trim(),
            amount: Number(document.getElementById('crm-amount').value),
            pannaFilter: state.pannaFilter,
            panSession,
          },
        });
        state.numberChips = [];
        renderNumberChips();
        document.getElementById('crm-number').value = '';
        document.getElementById('crm-number-2').value = '';
        document.getElementById('crm-amount').value = '';
        updateExpandPreview();
        toast(`Added ${res.card.entryMode} (${res.card.itemCount} no.) · Total ${fmtMoney(res.card.totalAmount)}`);
        await applyCrmMutation(res.card.userId, res.userBalance, res.syncVersion);
        document.getElementById('crm-number').focus();
      } catch (err) { toast(err.message, 'error'); }
    });

    document.getElementById('crm-save-msg-btn').addEventListener('click', async () => {
      try {
        const agent = lookupAgentByCode(document.getElementById('crm-agent-code').value);
        const res = await api('/api/crm/save-msg', {
          method: 'POST',
          body: {
            marketId: document.getElementById('crm-market').value,
            userId: agent ? agent.id : '',
            entryDate: document.getElementById('crm-date').value || todayStr(),
          },
        });
        if (res.syncVersion !== undefined) state.syncVersion = Number(res.syncVersion);
        toast(`Saved ${res.updatedCount} card(s) under ${res.msgNo}`);
        await refreshCrmWorkspace();
      } catch (err) { toast(err.message, 'error'); }
    });

    // ADD PAYMENT (/entry-payment)
    document.getElementById('add-payment-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const res = await api('/api/payments', {
          method: 'POST',
          body: {
            agentIdOrCode: document.getElementById('pay-agent-code').value.trim(),
            entryDate: document.getElementById('pay-date').value,
            marketId: document.getElementById('pay-market').value,
            paymentMedium: document.getElementById('pay-medium').value,
            transactionHead: document.getElementById('pay-head').value,
            transactionType: document.getElementById('pay-tx-type').value,
            amount: Number(document.getElementById('pay-amount').value),
            note: document.getElementById('pay-note').value,
          },
        });
        document.getElementById('pay-amount').value = '';
        document.getElementById('pay-note').value = '';
        toast(`Payment ${res.payment.transactionType} ${fmtMoney(res.payment.amount)} saved! Balance: ${fmtMoney(res.user.balance)}`);
        await refreshAllData();
        await loadPayments();
      } catch (err) { toast(err.message, 'error'); }
    });

    // ADD RESULT (***/***(**) by Market & Date)
    document.getElementById('dr-print-btn').addEventListener('click', () => {
      window.print();
    });

    document.getElementById('refresh-dashboard-btn').addEventListener('click', async () => {
      await refreshAllData();
      toast('Synced.');
    });

    document.getElementById('refresh-results-btn').addEventListener('click', async () => {
      await refreshAllData();
      toast('Results synced.');
    });

    document.getElementById('res-preview-btn').addEventListener('click', async () => {
      const marketId = document.getElementById('res-market').value;
      const resultDate = document.getElementById('res-date').value || todayStr();
      const openPanna = document.getElementById('res-open-panna').value.trim();
      const jodi = document.getElementById('res-jodi').value.trim();
      const closePanna = document.getElementById('res-close-panna').value.trim();
      const box = document.getElementById('res-preview-box');
      try {
        const res = await api('/api/market-results/preview', {
          method: 'POST',
          body: { marketId, resultDate, openPanna, closePanna, jodi },
        });
        const s = res.simulation;
        box.classList.remove('hidden');
        box.textContent = `Preview ${res.display}: Checking ${s.totalChecked} bet(s) · Collection ${fmtMoney(s.totalCollection)} · Winners: ${s.winningCount} · Payout: ${fmtMoney(s.totalPayout)} · Net House P/L: ${fmtMoney(s.netHouseProfit)}`;
      } catch (err) {
        box.classList.add('hidden');
        toast(err.message, 'error');
      }
    });

    document.getElementById('res-open-panna').addEventListener('input', (e) => {
      const clean = e.target.value.replace(/\D/g, '').slice(0, 3);
      if (e.target.value !== clean) e.target.value = clean;
      updateResultFormatPreview(true);
      if (clean.length === 3) {
        document.getElementById('res-jodi').focus();
      }
    });

    document.getElementById('res-jodi').addEventListener('input', (e) => {
      const clean = e.target.value.replace(/\D/g, '').slice(0, 2);
      if (e.target.value !== clean) e.target.value = clean;
      e.target.dataset.manual = clean ? '1' : '';
      updateResultFormatPreview(false);
      if (clean.length === 2) {
        document.getElementById('res-close-panna').focus();
      }
    });

    document.getElementById('res-close-panna').addEventListener('input', (e) => {
      const clean = e.target.value.replace(/\D/g, '').slice(0, 3);
      if (e.target.value !== clean) e.target.value = clean;
      if (clean.length === 3) document.getElementById('res-jodi').dataset.manual = '';
      updateResultFormatPreview(true);
    });

    document.getElementById('res-clear-btn').addEventListener('click', () => {
      document.getElementById('res-open-panna').value = '';
      document.getElementById('res-jodi').value = '';
      document.getElementById('res-jodi').dataset.manual = '';
      document.getElementById('res-close-panna').value = '';
      document.getElementById('res-preview-box').classList.add('hidden');
      updateResultFormatPreview(false);
      document.getElementById('res-open-panna').focus();
    });

    document.getElementById('result-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const marketId = document.getElementById('res-market').value;
      const resultDate = document.getElementById('res-date').value || todayStr();
      const openPanna = document.getElementById('res-open-panna').value.trim();
      const jodi = document.getElementById('res-jodi').value.trim();
      const closePanna = document.getElementById('res-close-panna').value.trim();
      try {
        const res = await api('/api/market-results', {
          method: 'POST',
          body: { marketId, resultDate, openPanna, closePanna, jodi },
        });
        toast(`Saved Result ${res.display} | Settled ${res.settlement.totalChecked} bets (Payout ${fmtMoney(res.settlement.totalPayout)})`);
        document.getElementById('res-open-panna').value = '';
        document.getElementById('res-jodi').value = '';
        document.getElementById('res-jodi').dataset.manual = '';
        document.getElementById('res-close-panna').value = '';
        document.getElementById('res-preview-box').classList.add('hidden');
        updateResultFormatPreview(false);
        await refreshAllData();
        await loadDateResults();
      } catch (err) { toast(err.message, 'error'); }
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
      } catch (err) { toast(err.message, 'error'); }
    });

    document.getElementById('calc-exposure-btn').addEventListener('click', async () => {
      await loadExposure();
      await loadLiveBets();
    });

    document.getElementById('copy-cutting-slip-btn').addEventListener('click', () => {
      if (!state.lastExposure || !state.lastExposure.exp) {
        toast('Select a Market and click Recalculate Load first.', 'error');
        return;
      }
      const { market, exp } = state.lastExposure;
      const cs = exp.cuttingSummary || {};
      const lines = [`PASSING / CUTTING SLIP — ${market.name.toUpperCase()} (${exp.session})`];
      if (cs.ankCuts && cs.ankCuts.length) {
        lines.push('ANK: ' + cs.ankCuts.map((a) => `${a.digit}=${a.cutAmount}`).join(', '));
      }
      if (cs.jodiCuts && cs.jodiCuts.length) {
        lines.push('JODI: ' + cs.jodiCuts.map((j) => `${j.jodi}=${j.cutAmount}`).join(', '));
      }
      if (cs.pannaCuts && cs.pannaCuts.length) {
        lines.push('PANNA: ' + cs.pannaCuts.map((p) => `${p.panna}=${p.cutAmount}`).join(', '));
      }
      if (lines.length === 1) {
        toast('No numbers exceed the retention caps.', 'info');
        return;
      }
      lines.push(`Total Cut: ${fmtMoney(cs.totalCutAmount || 0)}`);
      copyTextToClipboard(lines.join('\n'), 'Cutting / Passing Slip copied!');
    });

    // Bulk Paste Modal events
    document.getElementById('crm-paste-msg-btn').addEventListener('click', () => {
      document.getElementById('bulk-paste-text').value = '';
      document.getElementById('bulk-paste-preview').classList.add('hidden');
      document.getElementById('bulk-paste-modal').classList.remove('hidden');
      document.getElementById('bulk-paste-text').focus();
    });
    document.getElementById('bulk-paste-close').addEventListener('click', () => {
      document.getElementById('bulk-paste-modal').classList.add('hidden');
    });
    document.getElementById('bulk-paste-cancel').addEventListener('click', () => {
      document.getElementById('bulk-paste-modal').classList.add('hidden');
    });
    document.getElementById('bulk-paste-preview-btn').addEventListener('click', async () => {
      const box = document.getElementById('bulk-paste-preview');
      try {
        const res = await api('/api/bets/parse-bulk', {
          method: 'POST',
          body: {
            text: document.getElementById('bulk-paste-text').value,
            defaultSession: document.getElementById('bulk-paste-session').value,
          },
        });
        box.classList.remove('hidden');
        box.textContent = `Parsed ${res.items.length} bet(s) · Total Stake: ${fmtMoney(res.totalStake)}`;
      } catch (err) {
        box.classList.add('hidden');
        toast(err.message, 'error');
      }
    });
    document.getElementById('bulk-paste-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const agentCode = document.getElementById('crm-agent-code').value.trim();
        const agent = lookupAgentByCode(agentCode);
        const msgSel = document.getElementById('crm-msg-no').value;
        const msgNo = msgSel === 'ALL' ? 'Null' : msgSel;
        const res = await api('/api/crm/bulk-paste', {
          method: 'POST',
          body: {
            marketId: document.getElementById('crm-market').value,
            userId: agent ? agent.id : '',
            agentCode,
            entryDate: document.getElementById('crm-date').value || todayStr(),
            msgNo,
            panSession: document.getElementById('bulk-paste-session').value,
            text: document.getElementById('bulk-paste-text').value,
          },
        });
        document.getElementById('bulk-paste-modal').classList.add('hidden');
        toast(`Pasted ${res.itemCount} bet(s) in ${res.cardCount} card(s) · Total ${fmtMoney(res.totalAmount)}`);
        await applyCrmMutation(res.userId, res.userBalance, res.syncVersion);
      } catch (err) { toast(err.message, 'error'); }
    });

    // Market Edit Modal events
    document.getElementById('mkt-edit-close').addEventListener('click', () => {
      document.getElementById('market-edit-modal').classList.add('hidden');
    });
    document.getElementById('mkt-edit-cancel').addEventListener('click', () => {
      document.getElementById('market-edit-modal').classList.add('hidden');
    });
    document.getElementById('market-edit-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await api('/api/markets/update', {
          method: 'POST',
          body: {
            marketId: document.getElementById('mkt-edit-id').value,
            name: document.getElementById('mkt-edit-name').value.trim(),
            openTime: document.getElementById('mkt-edit-open').value,
            closeTime: document.getElementById('mkt-edit-close-time').value,
          },
        });
        document.getElementById('market-edit-modal').classList.add('hidden');
        toast('Market timing updated.');
        await refreshAllData();
      } catch (err) { toast(err.message, 'error'); }
    });

    document.getElementById('bets-reload-btn').addEventListener('click', loadLiveBets);
    document.getElementById('bets-filter-status').addEventListener('change', loadLiveBets);

    // Edit Card Modal events
    document.getElementById('edit-card-close').addEventListener('click', () => {
      document.getElementById('card-edit-modal').classList.add('hidden');
    });
    document.getElementById('edit-card-cancel').addEventListener('click', () => {
      document.getElementById('card-edit-modal').classList.add('hidden');
    });
    document.getElementById('card-edit-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const res = await api('/api/crm/cards', {
          method: 'PUT',
          body: {
            cardId: document.getElementById('edit-card-id').value,
            numberInput: document.getElementById('edit-card-numbers').value.trim(),
            amount: Number(document.getElementById('edit-card-amount').value),
          },
        });
        document.getElementById('card-edit-modal').classList.add('hidden');
        toast('Card updated & wallet adjusted.');
        await applyCrmMutation(res.card?.userId, res.userBalance, res.syncVersion);
      } catch (err) { toast(err.message, 'error'); }
    });

    // User Modal events
    document.getElementById('user-modal-close').addEventListener('click', () => {
      document.getElementById('user-action-modal').classList.add('hidden');
    });
    document.getElementById('user-wallet-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const res = await api('/api/users/wallet', {
          method: 'POST',
          body: {
            userId: document.getElementById('uw-user-id').value,
            action: document.getElementById('uw-action').value,
            amount: Number(document.getElementById('uw-amount').value),
            note: document.getElementById('uw-note').value.trim(),
          },
        });
        document.getElementById('user-action-modal').classList.add('hidden');
        toast(`Wallet updated! New balance: ${fmtMoney(res.user.balance)}`);
        await refreshAllData();
      } catch (err) { toast(err.message, 'error'); }
    });
    document.getElementById('user-edit-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        const payload = {
          userId: document.getElementById('ue-user-id').value,
          agentCode: document.getElementById('ue-code').value.trim(),
          name: document.getElementById('ue-name').value.trim(),
          minBet: Number(document.getElementById('ue-min-bet').value),
          maxBet: Number(document.getElementById('ue-max-bet').value),
          commissionPct: Number(document.getElementById('ue-comm').value || 0),
        };
        const pass = document.getElementById('ue-pass').value.trim();
        if (pass) payload.newPassword = pass;
        await api('/api/users/control', { method: 'POST', body: payload });
        document.getElementById('user-action-modal').classList.add('hidden');
        toast('Account controls updated.');
        await refreshAllData();
      } catch (err) { toast(err.message, 'error'); }
    });

    // Config & Quick Panna Checker
    document.getElementById('config-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await api('/api/config', {
          method: 'PUT',
          body: {
            notice: document.getElementById('cfg-notice').value.trim(),
            minBet: Number(document.getElementById('cfg-min-bet').value),
            maxBet: Number(document.getElementById('cfg-max-bet').value),
            allowRegistration: document.getElementById('cfg-allow-reg').value === 'true',
            maintenanceMode: document.getElementById('cfg-maint').value === 'true',
          },
        });
        toast('Portal controls saved.');
        await refreshAllData();
      } catch (err) { toast(err.message, 'error'); }
    });

    document.getElementById('panna-check-input').addEventListener('input', (e) => {
      const clean = e.target.value.replace(/\D/g, '').slice(0, 3);
      if (e.target.value !== clean) e.target.value = clean;
      const out = document.getElementById('panna-check-output');
      if (clean.length < 3) {
        out.textContent = 'Enter 3 digits to view canonical Panna, Ank, and SP/DP/TP classification.';
        return;
      }
      const info = analyzeThreeDigits(clean);
      out.textContent = info.isCanonical
        ? `Canonical Panna: ${info.canonical} | Type: ${info.type} | Ank: ${info.ank}`
        : `Input "${clean}" is NOT canonical. Matka canonical order (1..9,0): ${info.canonical} | Type: ${info.type} | Ank: ${info.ank}`;
    });

    document.getElementById('create-staff-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await api('/api/staff', {
          method: 'POST',
          body: {
            username: document.getElementById('stf-username').value,
            displayName: document.getElementById('stf-display').value,
            password: document.getElementById('stf-pass').value,
            role: 'SUBUSER',
            canDeclareResult: document.getElementById('stf-declare').value === 'true',
          },
        });
        document.getElementById('stf-username').value = '';
        document.getElementById('stf-display').value = '';
        toast('Sub-User created.');
        await renderUsersAndStaff();
      } catch (err) { toast(err.message, 'error'); }
    });

    document.getElementById('create-user-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await api('/api/users', {
          method: 'POST',
          body: {
            agentCode: document.getElementById('usr-code').value.trim(),
            name: document.getElementById('usr-name').value,
            phone: document.getElementById('usr-phone').value,
            password: document.getElementById('usr-pass').value,
            type: document.getElementById('usr-type').value,
            commissionPct: Number(document.getElementById('usr-comm').value || 0),
            initialBalance: Number(document.getElementById('usr-balance').value || 0),
            maxBet: Number(document.getElementById('usr-max-bet').value || 50000),
          },
        });
        document.getElementById('usr-code').value = '';
        document.getElementById('usr-name').value = '';
        document.getElementById('usr-phone').value = '';
        toast('Agent / Player created.');
        await refreshAllData();
      } catch (err) { toast(err.message, 'error'); }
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
      } catch (err) { toast(err.message, 'error'); }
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
      } catch (err) { toast(err.message, 'error'); }
    });

    document.getElementById('reset-demo-btn').addEventListener('click', async () => {
      if (!window.confirm('Reset all demo data?')) return;
      try {
        await api('/api/demo/reset', { method: 'POST' });
        await refreshAllData();
        toast('Demo data reset.');
      } catch (err) { toast(err.message, 'error'); }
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
