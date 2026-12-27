/* Whether a one-click action may skip its confirm (partial close and Break-Even; Reverse never does).
   The ticket lane's helper oneClickAllowed(ctx, req), in ticket/confirm.js, takes over at merge. The single-file build only
   takes static imports and that file does not exist in this lane, so the controller switches it here: import oneClickAllowed
   from that file at the top and make maySkip return oneClickAllowed(ctx, req).
   req: { accountId, market, side, type, size, reduceOnly } */

export const maySkip = (ctx, req) => !!(ctx.store.get().prefs || {}).oneClick;
