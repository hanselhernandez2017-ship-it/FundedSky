/* Whether a quick position action may skip its confirm: ticket/confirm.js oneClickAllowed, the same gate as every order
   (One-Click on for this account; closes and reduce-only orders have no size cap and no repeat block). Reverse never asks here:
   it always confirms (confirmOrder with forceConfirm). req: { accountId, market, side, type, size, reduceOnly } */

import { oneClickAllowed } from '../ticket/confirm.js';

export const maySkip = (ctx, req, position) => oneClickAllowed(ctx, req, { position }).skip;
