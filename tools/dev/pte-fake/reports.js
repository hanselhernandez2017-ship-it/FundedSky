'use strict';
/* v1 read endpoints of the fake engine: effectiveConfig, /stats, /daily and /rules/history, all worked out from the account's own
   fills and journal. POST /_fake/rules adds a rule change to the journal. Test tool only. */
const { dec } = require('./state');

const ALL = ['platform', 'reviewer', 'trader'];
const sum = (list, f) => list.reduce((s, x) => s + Number(f(x) || 0), 0);
const dayOf = (tsUs) => new Date(Math.floor(tsUs / 1000)).toISOString().slice(0, 10);

/* the config with the documented defaults written out (integration guide, "Default rules") */
function effective(a) {
  const c = a.config || {};
  return Object.assign({ drawdownType: 'STATIC', dailyLossAction: 'FAIL_ACCOUNT', payoutsEnabled: false, minTradingDays: 0, inactivityDays: 0,
    newsBlackoutSeconds: 0, stalePriceGuard: false, advancedTrading: false, fundingMode: 'VENUE', breachExecution: 'BOOK', payoutRules: null,
    dailyLossRate: null, maxDrawdownRate: null, profitTargetRate: null, fundedPayout: null, orderPolicy: null }, c,
  { schedule: Object.assign({ timezone: 'UTC', dayStartMinute: 0, flatByMinute: null, weekdaysOnly: false }, c.schedule), rulesVersion: a.rulesVersion || 1 });
}

/* one row per UTC day with anything on it; dates of fills, funding, adjustments, payout approvals and day resets */
function days(a) {
  const by = new Map();
  const of = (tsUs) => {
    const date = dayOf(tsUs);
    if (!by.has(date)) by.set(date, { date, fills: 0, realized: 0, fees: 0, profit: 0, loss: 0, closed: 0, funding: 0, adj: 0, debit: 0 });
    return by.get(date);
  };
  for (const f of a.fills) {
    const d = of(f.tsUs), r = Number(f.realizedPnl) || 0;
    d.fills++; d.realized += r; d.fees += Number(f.fee) || 0;
    if (r > 0) d.profit += r; else d.loss += r;
    if (r) d.closed++;
  }
  for (const e of a.journal) {
    if (e.type === 'FUNDING_APPLIED') of(e.tsUs).funding += Number(e.data.amount) || 0;
    else if (e.type === 'BALANCE_ADJUSTED') of(e.tsUs).adj += Number(e.data.amount) || 0;
    else if (e.type === 'PAYOUT_APPROVED') of(e.tsUs).debit += Number((a.payouts.find((p) => p.payoutId === e.data.payoutId) || {}).profit) || 0;
    else if (e.type === 'DAY_ROLLED') of(e.tsUs);
  }
  return [...by.values()].sort((x, y) => (x.date < y.date ? -1 : 1));
}
const row = (d) => {
  const net = d.realized - d.fees, withFunding = net + d.funding;
  return { date: d.date, fills: d.fills, realizedPnl: dec(d.realized), fees: dec(d.fees), netPnl: dec(net), closingBalance: null,
    grossProfit: dec(d.profit), grossLoss: dec(d.loss), closedTrades: d.closed, funding: dec(d.funding), netPnlWithFunding: dec(withFunding),
    endOfDayBalance: null, balanceAdjustments: dec(d.adj), payoutDebits: dec(d.debit), balanceChange: dec(withFunding + d.adj - d.debit) };
};

function stats(a) {
  const D = days(a), real = a.fills.map((f) => Number(f.realizedPnl) || 0);
  const realized = sum(D, (d) => d.realized), fees = sum(D, (d) => d.fees), funding = sum(D, (d) => d.funding);
  const adj = sum(D, (d) => d.adj), debit = sum(D, (d) => d.debit);
  return { fills: a.fills.length, closedTrades: real.filter((x) => x).length, winningTrades: real.filter((x) => x > 0).length,
    losingTrades: real.filter((x) => x < 0).length, winRate: null, grossProfit: dec(sum(D, (d) => d.profit)), grossLoss: dec(sum(D, (d) => d.loss)),
    profitFactor: null, fees: dec(fees), funding: dec(funding), volume: dec(sum(a.fills, (f) => Number(f.qty) * Number(f.avgPrice))),
    tradingDays: D.filter((d) => d.fills).length, bestDay: null, worstDay: null, maxDrawdown: null, realizedPnl: dec(realized),
    netPnl: dec(realized - fees), netPnlWithFunding: dec(realized - fees + funding), balanceAdjustments: dec(adj), payoutDebits: dec(debit),
    balanceChange: dec(realized - fees + funding + adj - debit) };
}

function mount(route, state) {
  const account = (c) => state.requireAccount(c.params.id, c.claims);
  route('GET', '/v1/accounts/{id}/stats', ALL, (c) => ({ status: 200, body: stats(account(c)) }));
  route('GET', '/v1/accounts/{id}/daily', ALL, (c) => {
    const D = days(account(c)), all = c.query.get('includeInactive') === 'true';
    return { status: 200, body: D.filter((d) => all || d.fills).slice(0, Number(c.query.get('limit')) || 366).map(row) };
  });
  route('GET', '/v1/accounts/{id}/rules/history', ALL, (c) => {
    const after = Number(c.query.get('afterSeq')) || 0;
    return { status: 200, body: account(c).journal.filter((e) => /^RULES_/.test(e.type) && e.sequence > after).slice(0, Number(c.query.get('limit')) || 100) };
  });
  /* { accountId, type?: 'RULES_APPLIED'|'RULES_REJECTED'|..., action?, reason?, actor?, config?, code?, detail? } */
  route('POST', '/_fake/rules', null, (c) => {
    const b = c.body || {}, a = state.requireAccount(b.accountId), type = b.type || 'RULES_APPLIED';
    const data = { requestId: 'r' + (a.journal.length + 1), action: b.action || 'APPLY_NOW', actor: b.actor || 'platform', reason: b.reason || 'test', expectedVersion: a.rulesVersion || 1 };
    if (b.code) data.code = b.code;
    if (b.detail) data.detail = b.detail;
    if (b.config) { data.config = b.config; data.previousConfig = a.config; }
    if (type === 'RULES_APPLIED' && b.config) { a.config = b.config; a.rulesVersion = (a.rulesVersion || 1) + 1; }
    data.rulesVersion = a.rulesVersion || 1;
    state.push(a, type, data);
    return { status: 200, body: { ok: true } };
  });
}

module.exports = { mount, effective, stats, days };
