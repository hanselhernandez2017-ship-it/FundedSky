/* The toast after ONE take profit level (TP1-3) is cancelled, from Open Orders or the chart. No Undo there: putting a price back
   on the position would replace every other level with one whole-position take profit. size is what that level still had to close. */
export function levelCancelled(order, size, base, verb) {
  const step = order.leg.no === 1 && order.then && !(order.filled > 0) ? ' The stop loss change set for after TP1 will not happen.' : '';
  return { title: 'Take Profit ' + order.leg.no + ' ' + verb, body: size + ' ' + base + ' now has no take profit. Your other levels and your stop loss stay as they are.' + step };
}
