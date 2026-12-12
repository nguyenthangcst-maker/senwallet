import { afterEach, describe, expect, it, vi } from 'vitest';
import { actions, claimShortlink, emptyDB, newUser, normalizeVerification, poolStats, rollPool, transferEnabled } from '../server/sen/core.js';
const DAY = 86400000;
function setup() {
  const db = emptyDB();
  db.admin = { address: '0x' + '1'.repeat(40) };
  const u = newUser(db, { name: 'User', email: 'user@example.com', passHash: '', refBy: '', wallet: { address: '0x' + '2'.repeat(40) } });
  return { db, u };
}
afterEach(() => vi.useRealTimers());
describe('Global transfer policy', () => {
  it('opens only USDT BEP20 before a SWC contract is saved', () => {
    const { db } = setup();
    expect(transferEnabled(db, 'USDT')).toBe(true);
    for (const sym of ['BNB', 'TRX', 'DOGE', 'ETH', 'BTC', 'SOL', 'LTC', 'STRK', 'SWC']) expect(transferEnabled(db, sym)).toBe(false);
    expect(transferEnabled(db, 'USDT', 'erc')).toBe(false);
  });
  it('rejects disabled coin withdrawals on the server without changing balances', () => {
    const { db, u } = setup(); u.coins.BNB = 5;
    expect(() => actions.withdraw(db, u, { coin: 'BNB', net: 'bep', amount: 1, address: '0x' + '3'.repeat(40) }, { price: () => 1 })).toThrow();
    expect(u.coins.BNB).toBe(5); expect(u.tx).toHaveLength(0);
  });
  it('automatically enables SWC BEP20 withdrawals when a contract is configured', () => {
    const { db, u } = setup(); db.settings.swcContract = '0x' + '4'.repeat(40); u.coins.SWC = 10;
    expect(transferEnabled(db, 'SWC')).toBe(true);
    const result = actions.withdraw(db, u, { coin: 'SWC', net: 'bep', amount: 1, address: '0x' + '3'.repeat(40) }, { price: () => 0.1 });
    expect(result).toEqual({ auto: true, got: 0.9 }); expect(u.coins.SWC).toBe(9); expect(u.tx[0].coin).toBe('SWC');
  });
});
describe('365-day average APY', () => {
  it('uses all 365 closed days, excludes today and older days, and zero-fills missing days', () => {
    const { db, u } = setup(); u.node.shares = 1;
    const now = Date.parse('2026-12-11T12:00:00Z');
    db.pool.hist = [{ k: '2025-12-10', ps: 999 }, { k: '2025-12-11', ps: 1 }, { k: '2026-12-09', ps: 2 }, { k: '2026-12-10', ps: 3 }, { k: '2026-12-11', ps: 999 }];
    db.pool.last = { ps: 1000 }; db.pool.day = { k: '2026-12-11', v: 1000 };
    expect(poolStats(db, now).apy).toBeCloseTo(60); // (1+2+3)/365 * 365 / 10 * 100
  });
  it('retains up to 365 daily payouts rather than the former 90', () => {
    const { db, u } = setup(); u.node.shares = 1;
    db.pool.hist = Array.from({ length: 365 }, (_, i) => ({ k: new Date(Date.parse('2025-12-10') + i * DAY).toISOString().slice(0, 10), ps: 1 }));
    db.pool.day = { k: '2026-12-10', v: 1 };
    rollPool(db, Date.parse('2026-12-11'));
    expect(db.pool.hist).toHaveLength(365); expect(db.pool.hist.at(-1).k).toBe('2026-12-10');
  });
});
describe('Reward URL shortlinks', () => {
  it('credits a started signed-in task through its reward token once', () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-11T12:00:00Z'));
    const { db, u } = setup(); db.settings.tasks = [{ id: 'short', type: 'shortlink', rewardToken: 'secret', url: 'https://short.example', name: 'Shortlink', usdt: 1, xp: 5, cool: 0 }];
    expect(() => claimShortlink(db, u, 'secret')).toThrow();
    actions.startTask(db, u, { id: 'short' }); vi.advanceTimersByTime(8000);
    claimShortlink(db, u, 'secret');
    expect(u.usdt).toBe(1); expect(u.tasks.short.st).toBe('done');
    expect(() => claimShortlink(db, u, 'secret')).toThrow(); expect(u.usdt).toBe(1);
    expect(() => actions.task(db, u, { id: 'short', code: 'old-code' })).toThrow();
  });
});
describe('App verification', () => {
  it('reserves normalized identities per task, but allows the same identity for another app', () => {
    const { db, u } = setup();
    const b = newUser(db, { name: 'Other', email: 'other@example.com', passHash: '', refBy: '', wallet: {} });
    db.settings.tasks = ['one', 'two'].map((id) => ({ id, type: 'app', name: 'Register app', field: 'email', usdt: 1, xp: 10, cool: 0 }));
    actions.task(db, u, { id: 'one', verification: 'USER@EXAMPLE.COM' });
    expect(() => actions.task(db, b, { id: 'one', verification: ' user@example.com ' })).toThrow();
    actions.task(db, b, { id: 'two', verification: 'user@example.com' });
    expect(b.tasks.two.st).toBe('pending'); expect(Object.keys(db.appClaims)).toHaveLength(2);
  });
  it('normalizes usernames and phone formatting and rejects malformed information', () => {
    expect(normalizeVerification('username', ' Alice ')).toBe('alice');
    expect(normalizeVerification('phone', '+1 (202) 555-0100')).toBe('12025550100');
    expect(() => normalizeVerification('email', 'not-an-email')).toThrow();
    expect(() => normalizeVerification('phone', 'abc123')).toThrow();
  });
});
