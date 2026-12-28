/* Risk Settings (personal risk controls) on the live server: server/trade/personalapi.js. Optional engine methods (not in
   ENGINE.md's METHODS; the UI shows Risk Settings only when the engine has getRiskSettings):

     getRiskSettings(accountId)                     -> the server's personal view (see below) or { available: false }
     setRiskSettings(accountId, { lossLimit?, profitLock?, maxTrades? })   number sets, null removes, missing keeps
                                                    -> { ok: true, changes, hit, personal } or a refusal { ok: false, code, message }
     cancelRiskPending(accountId, field?)           -> { ok: true, personal } | refusal
     lockMeOut(accountId, { duration: '1h' | '4h' | 'day', closePositions })   -> { ok: true, personal } | refusal

   The personal view (also on every account state as account.personal): { available, lossLimit, profitLock, maxTrades, pending,
   pendingAt, locked, lock: { why, title, until, msg }, out, dayLock, flatPending, hits, trades, base, today, lossLine, lossLeft,
   profitLeft, firm: { lossCap, capWhy, dll, maxRoom }, resetsAt }. The server applies stricter values at once and looser ones at
   the next 00:00 UTC; the account's own state arrives on the stream right after a change. */
import { api, query } from './http.js';
import { serverId } from './accounts.js';

const ok = (r) => (r && r.ok === false ? r : Object.assign({ ok: true }, r));

export function createRiskSettings() {
  return {
    async getRiskSettings(accountId) {
      const r = await api('/api/trade/personal' + query({ acct: serverId(accountId) }));
      return r && r.ok === false ? r : r.personal;
    },
    async setRiskSettings(accountId, input = {}) {
      const body = { acct: serverId(accountId) };
      for (const k of ['lossLimit', 'profitLock', 'maxTrades']) if (Object.prototype.hasOwnProperty.call(input, k)) body[k] = input[k];
      return ok(await api('/api/trade/personal', { method: 'POST', body }));
    },
    async cancelRiskPending(accountId, field) {
      return ok(await api('/api/trade/personal/cancel', { method: 'POST', body: { acct: serverId(accountId), field: field || null } }));
    },
    async lockMeOut(accountId, { duration, closePositions = false } = {}) {
      return ok(await api('/api/trade/personal/lock', { method: 'POST', body: { acct: serverId(accountId), duration, closePositions: closePositions === true, confirm: 'LOCK' } }));
    }
  };
}
