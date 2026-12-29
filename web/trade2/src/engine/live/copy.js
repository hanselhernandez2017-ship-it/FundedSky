/* Copy Trading between the trader's own accounts (server/trade/copyapi.js). Every check is the server's; a refusal comes back as
   { ok:false, code, message } (http.js). Group and account ids go to the server as numbers. */
import { api, query } from './http.js';
import { serverId } from './accounts.js';

export function createCopyTrading() {
  const post = (path, body) => api('/api/trade/copy' + path, { method: 'POST', body });
  return {
    copyList: () => api('/api/trade/copy'),
    copyListEnded: () => api('/api/trade/copy?ended=1'),
    copyActivity: (group) => api('/api/trade/copy/activity' + query({ group })),
    /* consent: the line the trader ticks before Start Copying covers every account in the group, also ones added later */
    copyCreate: (leader, followers) => post('/group', { leader: serverId(leader), followers: followers.map(serverId), consent: true }),
    copyAdd: (group, acct) => post('/member', { group, acct: serverId(acct), on: true, consent: true }),
    copyMember: (group, acct, on) => post('/member', { group, acct: serverId(acct), on }),
    copyRemove: (group, acct) => post('/remove', { group, acct: serverId(acct), positions: 'keep' }),
    copyPause: (group, paused) => post('/pause', { group, paused }),
    copyEnd: (group, positions) => post('/end', { group, positions }),
    /* the leader's open positions, for the follower ticket's hedging warning: a plain read that leaves the stream where it is */
    async copyPositions(acct) {
      const r = await api('/api/trade/account' + query({ acct: serverId(acct) }));
      return r && r.ok === false ? r : ((r.sum && r.sum.positions) || []).map((p) => ({ market: p.market, size: +p.sz }));
    }
  };
}
