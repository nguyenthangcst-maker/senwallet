import { addTx, move, users } from './core.js';
const DAY = 86400000, UNITS = 100000000, POOL_UNITS = 275000 * UNITS;
function anniversary(start) {
  const date = new Date(start), year = date.getUTCFullYear() + 1, month = date.getUTCMonth();
  const day = Math.min(date.getUTCDate(), new Date(Date.UTC(year, month + 1, 0)).getUTCDate());
  return Date.UTC(year, month, day);
}
/* Freeze ownership before any post-listing purchase/deletion; allocate integer units exactly. */
export function distributeSWC(db, now = Date.now()) {
  const start = Date.parse((db.settings.swcListingDate || '') + 'T00:00:00Z');
  if (!Number.isFinite(start) || now < start) return false;
  let changed = false;
  if (!db.swcVesting) {
    const holders = users(db).filter((u) => u.node.shares > 0);
    const sold = holders.reduce((sum, u) => sum + u.node.shares, 0);
    const parts = holders.map((u) => {
      const numerator = BigInt(POOL_UNITS) * BigInt(u.node.shares);
      return { uid: u.id, shares: u.node.shares, units: Number(numerator / BigInt(sold)), remainder: Number(numerator % BigInt(sold)) };
    }).toSorted((a, b) => b.remainder - a.remainder || a.uid.localeCompare(b.uid));
    let extra = sold ? POOL_UNITS - parts.reduce((sum, part) => sum + part.units, 0) : 0;
    const allocations = {};
    for (const part of parts) {
      if (extra > 0) { part.units++; extra--; }
      allocations[part.uid] = { shares: part.shares, units: part.units, paidUnits: 0 };
    }
    db.swcVesting = { date: db.settings.swcListingDate, start, end: anniversary(start), days: (anniversary(start) - start) / DAY, totalShares: sold, allocations };
    changed = true;
  }
  const v = db.swcVesting;
  const elapsed = Math.max(0, Math.min(v.days, Math.floor((now - v.start) / DAY)));
  for (const [uid, allocation] of Object.entries(v.allocations)) {
    const u = db.users[uid];
    if (!u) continue;
    const due = Number(BigInt(allocation.units) * BigInt(elapsed) / BigInt(v.days));
    const delta = due - allocation.paidUnits;
    if (delta <= 0) continue;
    move(u, 'SWC', delta / UNITS);
    allocation.paidUnits = due;
    addTx(u, { type: 'swc-vesting', coin: 'SWC', amt: delta / UNITS, title: 'Phân bổ SWC cho shares đã chốt', meta: { 'Ngày chốt': v.date, Shares: allocation.shares, 'Tổng shares đã chốt': v.totalShares, 'Ngày đã phân bổ': elapsed + '/' + v.days } });
    changed = true;
  }
  return changed;
}
export function vestingInfo(db, uid) {
  const v = db.swcVesting, a = v?.allocations[uid];
  return a ? { date: v.date, end: new Date(v.end).toISOString().slice(0, 10), shares: a.shares, totalShares: v.totalShares, total: a.units / UNITS, paid: a.paidUnits / UNITS, remaining: (a.units - a.paidUnits) / UNITS } : null;
}
