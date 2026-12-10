import { need, users, rollPool, accrue, totalShares, pool } from './core.js';
import { distributeSWC } from './vesting.js';

/* Caller must authenticate the admin and check the on-chain wallet first. */
export function validateDeletion(db, uid, confirmation) {
  const u = db.users[uid];
  need(u, 'Không tìm thấy tài khoản.');
  need(confirmation === u.email, 'Nhập chính xác email để xác nhận xóa.');
  need(!db.sweepState?.running && !db.tick?.id, 'Đợi lượt xử lý ví hiện tại kết thúc rồi thử lại.');
  need(!u.tx.some((tx) => tx.st === 'pending' || tx.raw), 'Xử lý tất cả giao dịch đang chờ trước khi xóa.');
  need(!Object.values(u.tasks).some((task) => task.st === 'pending'), 'Xử lý các nhiệm vụ đang chờ trước khi xóa.');
  need(u.usdt === 0 && Object.values(u.coins).every((balance) => balance === 0), 'Xử lý hết số dư trước khi xóa tài khoản.');
  const projected = structuredClone(db);
  distributeSWC(projected);
  const allocation = db.swcVesting?.allocations[uid] || projected.swcVesting?.allocations[uid];
  need(!allocation || allocation.units === allocation.paidUnits, 'Tài khoản còn quyền nhận SWC đã chốt. Chờ phân bổ hoàn tất trước khi xóa.');
  rollPool(projected);
  const p = pool(projected);
  need(!(u.node.shares * (p.acc - (u.node.debt ?? p.acc)) > 0), 'Thanh toán thưởng SuperNode chưa nhận trước khi xóa.');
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
  db.log.unshift({ at: Date.now(), msg: `Đã xóa tài khoản; trả lại ${released} shares vào hệ thống.` });
  db.log.length = Math.min(db.log.length, 500);
  return { released };
}
