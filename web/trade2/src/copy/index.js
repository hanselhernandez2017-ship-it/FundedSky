/* AREA: copy. Copy Trading between the trader's own accounts: the panel (panel.js: set up, edit, stop), the chip by the account
   selector (chip.js), the ticket notes (ticket.js), the account list badges (pills.js), the Order History column (history.js),
   the result wording (reasons.js) and the shared state and notices (state.js). Owner-changeable wording: text.js. */
import { mountChip } from './chip.js';
import { openCopy } from './panel.js';
import { hasCopy, startCopy as start } from './state.js';

export const MOUNTS = { 'copy-chip': mountChip };

export function startCopy(ctx) {
  if (!hasCopy(ctx)) return;
  ctx.openCopy = () => openCopy(ctx);
  start(ctx);
}
