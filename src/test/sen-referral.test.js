import { describe, expect, it } from 'vitest';
import { actions, emptyDB, newUser } from '../server/sen/core.js';

describe('SuperNode share referral bonus', () => {
  it('pays the referrer 3.5% of the share purchase value in USDT', () => {
    const db = emptyDB();
    const referrer = newUser(db, { name: 'Referrer', email: 'referrer@example.com', passHash: '', refBy: '', wallet: {} });
    const buyer = newUser(db, { name: 'Buyer', email: 'buyer@example.com', passHash: '', refBy: referrer.ref, wallet: {} });
    buyer.usdt = 100;

    actions.buyShares(db, buyer, { count: 10 });

    expect(db.settings.nodeRef).toBe(3.5);
    expect(buyer.usdt).toBe(0);
    expect(buyer.node.shares).toBe(10);
    expect(referrer.usdt).toBe(3.5);
    expect(referrer.refEarn[buyer.id]).toBe(3.5);
  });
});