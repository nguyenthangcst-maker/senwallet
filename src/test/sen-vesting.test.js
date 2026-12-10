import { describe, expect, it } from 'vitest';
import { emptyDB, newUser } from '../server/sen/core.js';
import { distributeSWC, vestingInfo } from '../server/sen/vesting.js';
import { deleteAccount } from '../server/sen/accounts.js';
const DAY = 86400000;
function setup(date = '2027-03-01') {
  const db = emptyDB(); db.settings.swcListingDate = date;
  const holder = (name, shares) => {
    const u = newUser(db, { name, email: name + '@example.com', passHash: '', refBy: '', wallet: {} });
    u.node.shares = shares; return u;
  };
  const a = holder('A', 2), b = holder('B', 3);
  const start = Date.parse(date + 'T00:00:00Z');
  return { db, a, b, start, holder };
}
describe('Fixed listing-date SWC allocation', () => {
  it('does not allocate until a listing date exists and arrives', () => {
    const { db, start } = setup();
    expect(distributeSWC(db, start - 1)).toBe(false);
    db.settings.swcListingDate = '';
    expect(distributeSWC(db, start + DAY)).toBe(false);
    expect(db.swcVesting).toBeUndefined();
  });
  it('uses shares sold at listing, not the 5000-share capacity', () => {
    const { db, a, b, start } = setup();
    distributeSWC(db, start);
    expect(vestingInfo(db, a.id).total).toBe(110000);
    expect(vestingInfo(db, b.id).total).toBe(165000);
    expect(a.coins.SWC || 0).toBe(0);
    a.node.shares = 20;
    const late = newUser(db, { name: 'Late', email: 'late@example.com', passHash: '', refBy: '', wallet: {} });
    late.node.shares = 100;
    distributeSWC(db, start + DAY);
    expect(vestingInfo(db, a.id).total).toBe(110000);
    expect(vestingInfo(db, late.id)).toBeNull();
  });
  it('pays daily, catches up missed days, and never pays twice', () => {
    const { db, a, start } = setup();
    distributeSWC(db, start + DAY);
    expect(a.coins.SWC).toBe(300.54644808); // 110000 / 366 days, truncated to 8 decimals
    expect(distributeSWC(db, start + DAY)).toBe(false);
    distributeSWC(db, start + 3 * DAY);
    expect(a.coins.SWC).toBe(901.63934426);
    expect(vestingInfo(db, a.id).paid).toBe(a.coins.SWC);
  });
  it('completes the whole 55% pool exactly after 12 calendar months', () => {
    const { db, a, b, start } = setup();
    distributeSWC(db, start);
    expect(db.swcVesting.days).toBe(366);
    distributeSWC(db, Date.parse('2028-03-01T00:00:00Z'));
    expect(a.coins.SWC).toBe(110000);
    expect(b.coins.SWC).toBe(165000);
    expect(a.coins.SWC + b.coins.SWC).toBe(275000);
    expect(distributeSWC(db, Date.parse('2030-01-01T00:00:00Z'))).toBe(false);
  });
  it('keeps the pool exact when shares produce repeating fractions', () => {
    const { db, a, b, start, holder } = setup(); a.node.shares = 1; b.node.shares = 1;
    const c = holder('C', 1);
    distributeSWC(db, start);
    expect(Object.values(db.swcVesting.allocations).reduce((sum, part) => sum + part.units, 0)).toBe(27500000000000);
    distributeSWC(db, db.swcVesting.end);
    expect(Math.round((a.coins.SWC + b.coins.SWC + c.coins.SWC) * 1e8)).toBe(27500000000000);
  });
  it('does not give the pool to late buyers when zero shares were sold at listing', () => {
    const { db, a, b, start } = setup(); a.node.shares = 0; b.node.shares = 0;
    distributeSWC(db, start); a.node.shares = 1;
    distributeSWC(db, start + DAY);
    expect(vestingInfo(db, a.id)).toBeNull();
    expect(a.coins.SWC || 0).toBe(0);
  });
  it('preserves fixed SWC rights against account deletion', () => {
    const { db, a, start } = setup('2027-03-01');
    distributeSWC(db, start);
    expect(() => deleteAccount(db, a.id, a.email)).toThrow('quyền nhận SWC');
    expect(db.users[a.id]).toBe(a);
  });
  it('keeps an unpaid entitlement even after its scheduled end', () => {
    const { db, a, start } = setup();
    distributeSWC(db, start);
    db.swcVesting.start = Date.parse('2020-03-01T00:00:00Z');
    expect(() => deleteAccount(db, a.id, a.email)).toThrow('quyền nhận SWC');
    expect(db.users[a.id]).toBe(a);
  });
});
