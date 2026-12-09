import { describe, expect, it } from 'vitest';
import { actions, emptyDB, newUser, totalShares, poolStats } from '../server/sen/core.js';
import { deleteAccount } from '../server/sen/accounts.js';
const setup = () => {
  const db = emptyDB();
  const u = newUser(db, { name: 'User', email: 'user@example.com', passHash: 'hash', refBy: '', wallet: { address: 'address', box: 'encrypted' } });
  u.node.shares = 12;
  return { db, u };
};
describe('Admin account deletion', () => {
  it('removes the account and its sessions, releases shares and allows resale', () => {
    const { db, u } = setup();
    db.sessions.user = { uid: u.id };
    db.sessions.admin = { admin: true };
    const buyer = newUser(db, { name: 'Buyer', email: 'buyer@example.com', passHash: '', refBy: u.ref, wallet: {} });
    buyer.refEarn[u.id] = 3;
    buyer.usdt = 50000;
    expect(totalShares(db)).toBe(12);
    expect(deleteAccount(db, u.id, u.email).released).toBe(12);
    expect(db.users[u.id]).toBeUndefined();
    expect(db.sessions.user).toBeUndefined();
    expect(db.sessions.admin).toEqual({ admin: true });
    expect(buyer.refBy).toBe('');
    expect(buyer.refEarn[u.id]).toBeUndefined();
    expect(poolStats(db).left).toBe(5000);
    actions.buyShares(db, buyer, { count: 5000 });
    expect(totalShares(db)).toBe(5000);
  });
  it('requires exact email confirmation', () => {
    const { db, u } = setup();
    expect(() => deleteAccount(db, u.id, 'wrong')).toThrow('email');
    expect(totalShares(db)).toBe(12);
  });
  it('blocks deletion while money remains', () => {
    const { db, u } = setup();
    u.coins.SWC = 1;
    expect(() => deleteAccount(db, u.id, u.email)).toThrow('số dư');
    expect(db.users[u.id]).toBe(u);
  });
  it('blocks pending or signed transfers', () => {
    const { db, u } = setup();
    u.tx.push({ st: 'pending', type: 'withdraw' });
    expect(() => deleteAccount(db, u.id, u.email)).toThrow('giao dịch');
    u.tx[0] = { st: 'ok', raw: 'signed' };
    expect(() => deleteAccount(db, u.id, u.email)).toThrow('giao dịch');
  });
  it('blocks deletion during wallet collection or background processing', () => {
    const { db, u } = setup();
    db.tick = { id: 'active' };
    expect(() => deleteAccount(db, u.id, u.email)).toThrow('xử lý ví');
  });
  it('preserves unpaid SuperNode rewards', () => {
    const { db, u } = setup();
    u.node.debt = 0;
    db.pool.acc = 1;
    expect(() => deleteAccount(db, u.id, u.email)).toThrow('SuperNode');
    expect(totalShares(db)).toBe(12);
  });
});
