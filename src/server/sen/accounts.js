import { need, users, rollPool, accrue, totalShares, pool } from './core.js';
import { distributeSWC } from './vesting.js';

/* Caller must authenticate the admin and check the on-chain wallet first. */
export function validateDeletion(db, uid, confirmation) {
  const u = db.users[uid];
  need(u, 'Account not found.');
  need(confirmation === u.email, 'Enter the exact email to confirm deletion.');
  need(!db.sweepState?.running && !db.tick?.id, 'Wait for current wallet processing to finish, then try again.');
  need(!u.tx.some((tx) => tx.st === 'pending' || tx.raw), 'Resolve all pending transactions before deletion.');
  need(!Object.values(u.tasks).some((task) => task.st === 'pending'), 'Resolve pending tasks before deletion.');
  need(u.usdt === 0 && Object.values(u.coins).every((balance) => balance === 0), 'Clear all balances before deleting the account.');
  const projected = structuredClone(db);
  distributeSWC(projected);
  const allocation = db.swcVesting?.allocations[uid] || projected.swcVesting?.allocations[uid];
  need(!allocation || allocation.units === allocation.paidUnits, 'This account has unpaid SWC entitlements. Wait until allocation is complete before deletion.');
  rollPool(projected);
  const p = pool(projected);
  need(!(u.node.shares * (p.acc - (u.node.debt ?? p.acc)) > 0), 'Claim outstanding SuperNode rewards before deletion.');
  return u;
}
export function deleteAccount(db, uid, confirmation) {
  const u = validateDeletion(db, uid, confirmation);
  const released = u.node.shares;
  // Settle the completed day's pool using the old share denominator.
  const total = totalShares(db);
  rollPool(db);
  for (const holder of users(db)) if (holder.id !== uid) accrue(db, holder, total);
  for (const [key, session] of Object.entries(db.sessions)) if (session.uid === uid) delete db.sessions[key];
  for (const other of users(db)) {
    if (other.refBy === u.ref) other.refBy = '';
    delete other.refEarn[uid];
  }
  if (db.swcVesting) delete db.swcVesting.allocations[uid];
  delete db.users[uid];
  // Keep only a non-identifying audit record, not credentials or the recovery phrase.
  db.log.unshift({ at: Date.now(), msg: `Account deleted; returned ${released} shares to the system.` });
  db.log.length = Math.min(db.log.length, 500);
  return { released };
}
