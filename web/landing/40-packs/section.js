const INIT_packs = { packsSel: 0, packsPhase: 'idle', packsDraw: 0 };
// Stage tint per pack, rarity colors, and a token so a stale open timer never fires after a reset
const packs_TINT = { takeoff: '#4C9BE8', climb: '#3FCB93', jet: '#8E6CF0', strato: '#F5C04E', orbit: '#DCE3EC' };
const packs_RC = ['#9C9693', '#5FD39B', '#7CC4FF', '#B9A2FF', '#F2C46D', '#F2777F'];
let packs_tok = 0;
function S_packs(c) {
  const st = c.st;
  const sel = Math.min(st.packsSel || 0, c.PK.length - 1);
  const pk = c.PK[sel];
  const phase = st.packsPhase || 'idle';
  const pct = (v) => (v === 0 ? '0%' : v < 1 ? v + '%' : (Number.isInteger(v) ? v : v.toFixed(1)) + '%');
  const segs = (odds) => odds.map((v, k) => ({ w: v + '%', col: packs_RC[k] })).filter((s) => s.w !== '0%');
  const tabs = c.PK.map((p, i) => ({
    id: p.id, name: p.short, full: p.name, price: c.n(p.price), g: p.g, on: i === sel ? 'true' : 'false',
    tint: packs_TINT[p.id], cls: 'pk-tab' + (i === sel ? ' on' : ''), segs: segs(p.odds), label: p.name + ', ' + c.n(p.price) + ' credits, ' + p.g.toLowerCase(),
    pick: () => { if (i === sel) return; packs_tok++; c.set({ packsSel: i, packsPhase: 'idle', packsDraw: 0 }); }
  }));
  const odds = c.RN.map((r, k) => {
    const v = pk.odds[k];
    const r1 = v === 0 ? 'Not in this pack' : '1 in ' + c.n(100 / v < 10 ? Math.round(1000 / v) / 10 : Math.round(100 / v)) + ' cards';
    return { name: r, one: r1, pct: pct(v), w: v === 0 ? '0' : 'max(4px, ' + v + '%)', col: packs_RC[k], cls: 'pk-odd' + (v === 0 ? ' zero' : '') };
  });
  const draws = pk.draws[(st.packsDraw || 0) % pk.draws.length];
  const drawn = draws.map((id, i) => {
    const cd = c.CARDS[id]; const rk = c.RN.indexOf(cd.r);
    return { card: cd, cls: 'pk-slot s' + i, col: packs_RC[rk], r: cd.r, name: cd.name };
  });
  const openPack = () => {
    if ((c.st.packsPhase || 'idle') !== 'idle') return;
    const tok = ++packs_tok;
    c.set({ packsPhase: 'shake' });
    setTimeout(() => { if (tok === packs_tok) c.set({ packsPhase: 'open' }); }, 750);
  };
  const again = () => { packs_tok++; c.set({ packsPhase: 'idle', packsDraw: (st.packsDraw || 0) + 1 }); };

  const lp = c.CAT.packLadder;
  const pkOf = (id) => c.PK.find((p) => p.id === id) || {};
  const ladder = lp.tiers.map((t) => {
    const names = t.packs.map((id) => pkOf(id).short);
    const uniq = Array.from(new Set(names));
    const title = t.full ? 'One of Every Pack' : t.packs.length === 1 ? names[0] + ' Pack' : uniq.length === 1 ? t.packs.length + ' ' + names[0] + ' Packs' : names.join(' + ') + ' Packs';
    return { n: t.full ? t.n + '+' : String(t.n), title, sub: t.packs.length * 3 + ' free cards', tint: t.full ? '#7CC4FF' : packs_TINT[t.packs[0]], covers: t.packs.map((id, j, a) => { const o = j - (a.length - 1) / 2; return { id, st: '--o:' + o + ';--a:' + Math.abs(o) + ';z-index:' + (10 - Math.round(Math.abs(o) * 2)) }; }), cls: 'pk-tier' + (t.full ? ' full' : '') + ' n' + t.packs.length };
  });
  // one card per rarity: the usual showcase card, else the first active card of that rarity
  const SHOW = ['c5', 'ucons', 'rreset', 'esplit', 'l50', 'm150'];
  const allCards = Object.keys(c.CARDS).map((k) => c.CARDS[k]);
  const drops = c.RN.map((r, k) => (c.CARDS[SHOW[k]] && c.CARDS[SHOW[k]].r === r ? c.CARDS[SHOW[k]] : allCards.find((cd) => cd.r === r))).filter(Boolean).map((cd) => ({ card: cd, r: cd.r, name: cd.name, col: packs_RC[c.RN.indexOf(cd.r)] }));
  const rarN = new Set(allCards.map((cd) => cd.r)).size;
  const numW = ['no', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];

  const earn = [
    { t: 'Purchases', s: c.n(c.earnRate) + ' credit' + (c.earnRate === 1 ? '' : 's') + ' for every $1 you spend', icon: 'M6 6h15l-1.5 8h-12zM6 6L5 3H2M9 20a1 1 0 1 0 0-.01M18 20a1 1 0 1 0 0-.01' },
    { t: 'Passing an Evaluation', s: 'Credits the day you pass', icon: 'M12 3l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.4 6.8 19.1l1-5.8L3.5 9.2l5.9-.9z' },
    { t: 'Payouts', s: 'Credits every time you get paid', icon: 'M3 7h18v10H3zM12 12a2 2 0 1 0 0-.01M7 7V5h10v2' },
    { t: 'Referrals', s: 'Credits when someone you refer buys', icon: 'M8 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM2 20a6 6 0 0 1 12 0M17 11a3 3 0 1 0 0-6M22 20a6 6 0 0 0-4-5.6' },
    { t: 'Courses', s: '100 credits for every course you finish', icon: 'M3 6l9-3 9 3-9 3zM7 8v5c0 1.7 2.2 3 5 3s5-1.3 5-3V8M21 6v6' }
  ];
  // badges as set in Back Office › Packs › credit bundles; "Best Value" gets the second highlight, any other badge the first
  const bundles = c.CAT.credits.bundles.map((b) => {
    const badge = String(b.badge || ''); const best = /best/i.test(badge);
    return { cr: c.n(b.cr), usd: c.n(b.usd), bonus: b.bonus, hasBonus: b.bonus > 0, noBonus: !(b.bonus > 0),
      badge, hasBadge: !!badge, cls: 'rw-bundle' + (badge ? (best ? ' best' : ' pop') : '') };
  });

  return {
    tabs, odds, drawn, pk: { id: pk.id, name: pk.name, short: pk.short, price: c.n(pk.price), tag: pk.tag, g: pk.g },
    tint: packs_TINT[pk.id], stageCls: 'pk-stage is-' + phase,
    isIdle: phase === 'idle', isShake: phase === 'shake', showPack: phase !== 'open', isOpen: phase === 'open',
    openLabel: 'Open the ' + pk.name, openPack, again, ladder, drops,
    earn, bundles, perDollar: c.n(c.CAT.credits.perDollar),
    cardsLine: 'There are ' + allCards.length + ' cards across ' + (numW[rarN] || rarN) + ' rarities. Here is one from each.',
    rwA: c.CARDS.rreset, rwB: c.CARDS.l50, rwC: c.CARDS.esplit
  };
}
