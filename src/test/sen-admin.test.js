import crypto from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyDB, newUser } from '../server/sen/core.js';
const state = vi.hoisted(() => ({ db: null, version: 1, balance: 0, saves: 0 }));
vi.mock('../integrations/supabase/client.server', () => ({ supabaseAdmin: {
  from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { doc: structuredClone(state.db), version: state.version }, error: null }) }) }) }),
  rpc: async (_name, args) => {
    if (args._expected !== state.version) return { data: null, error: null };
    state.db = structuredClone(args._doc); state.version++; state.saves++;
    return { data: state.version, error: null };
  },
} }));
vi.mock('../server/sen/chain.js', () => ({ createChain: () => ({ symbols: ['BNB', 'USDT'], balance: async () => state.balance, tokenDecimals: async () => 18, currentBlock: async () => 1000 }) }));
import { handleApi } from '../server/sen/app.server.js';
const token = 'test-admin-session';
function request(name, body, authenticated = true) {
  return new Request('https://wallet.example/api/admin/do/' + name, { method: 'POST', headers: {
    'content-type': 'application/json', ...(authenticated ? { cookie: 'senadm=' + token } : {}),
  }, body: JSON.stringify(body) });
}
beforeEach(() => {
  state.db = emptyDB(); state.version = 1; state.balance = 0; state.saves = 0;
  state.db.admin = { address: 'admin' };
  state.db.sessions[crypto.createHash('sha256').update(token).digest('hex')] = { admin: true, exp: Date.now() + 100000 };
  vi.stubGlobal('fetch', async () => ({ json: async () => [] }));
});
describe('Admin deletion and settings API', () => {
  it('rejects an unsigned-in deletion without saving', async () => {
    const response = await handleApi(request('deleteUser', { uid: 'any' }, false));
    expect(response.status).toBe(400);
    expect(state.saves).toBe(0);
  });
  it('rejects a user session even when supplied as the admin cookie', async () => {
    state.db.sessions[crypto.createHash('sha256').update(token).digest('hex')] = { uid: 'user', exp: Date.now() + 100000 };
    const response = await handleApi(request('deleteUser', { uid: 'any' }));
    expect(response.status).toBe(400);
    expect(state.saves).toBe(0);
  });
  it('saves account removal and freed shares atomically', async () => {
    const u = newUser(state.db, { name: 'Test', email: 'test@example.com', passHash: '', refBy: '', wallet: { address: 'wallet' } });
    u.node.shares = 20;
    const response = await handleApi(request('deleteUser', { uid: u.id, confirmation: u.email }));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.users).toEqual([]);
    expect(body.node.left).toBe(5000);
    expect(state.db.users[u.id]).toBeUndefined();
    expect(state.saves).toBe(1);
  });
  it('keeps the account when the chain wallet still has funds', async () => {
    const u = newUser(state.db, { name: 'Test', email: 'test@example.com', passHash: '', refBy: '', wallet: { address: 'wallet' } });
    state.balance = 0.01;
    const response = await handleApi(request('deleteUser', { uid: u.id, confirmation: u.email }));
    expect(response.status).toBe(400);
    expect(state.db.users[u.id]).toBeDefined();
    expect(state.saves).toBe(0);
  });
  it('saves the public contract and listing date through the versioned ledger', async () => {
    const contract = '0x' + '1'.repeat(40);
    const response = await handleApi(request('settings', { values: { ...state.db.settings, swcContract: contract, swcListingDate: '2027-03-01' }, wd: {} }));
    expect(response.status).toBe(200);
    expect(state.db.settings.swcContract).toBe(contract);
    expect(state.db.settings.swcDecimals).toBe(18);
    expect(state.db.settings.swcDepositStart).toBe(1000);
    expect(state.db.settings.swcListingDate).toBe('2027-03-01');
    expect(state.saves).toBe(1);
  });
  it('does not allow admin to change a listing date after shares are fixed', async () => {
    state.db.settings.swcListingDate = '2027-03-01';
    state.db.swcVesting = { date: '2027-03-01', start: Date.parse('2027-03-01T00:00:00Z'), days: 366, allocations: {} };
    const response = await handleApi(request('settings', { values: { ...state.db.settings, swcListingDate: '2027-04-01' }, wd: {} }));
    expect(response.status).toBe(400);
    expect(state.db.settings.swcListingDate).toBe('2027-03-01');
    expect(state.saves).toBe(0);
  });
});

function walletUser(name) {
  const u = newUser(state.db, { name, email: name + '@example.com', passHash: '', refBy: '', wallet: { address: '0x' + '2'.repeat(40) } });
  const cookie = 'session-' + name;
  state.db.sessions[crypto.createHash('sha256').update(cookie).digest('hex')] = { uid: u.id, exp: Date.now() + 100000 };
  return { u, cookie };
}
function userAction(cookie, name, args) {
  return handleApi(new Request('https://wallet.example/api/action', { method: 'POST', headers: { 'content-type': 'application/json', cookie: 'sen=' + cookie }, body: JSON.stringify({ name, args }) }));
}
describe('App task verification API', () => {
  beforeEach(() => { state.db.settings.tasks = [{ id: 'app1', type: 'app', name: 'Create app account', field: 'email', instructions: 'Create an account', usdt: 1, xp: 10, cool: 0 }]; });
  it('reserves pending identities, pays once on approval, and blocks later claims', async () => {
    const a = walletUser('first'), b = walletUser('second');
    expect((await userAction(a.cookie, 'task', { id: 'app1', verification: 'Example@site.com' })).status).toBe(200);
    expect((await userAction(b.cookie, 'task', { id: 'app1', verification: ' example@site.com ' })).status).toBe(400);
    expect((await handleApi(request('task', { uid: a.u.id, id: 'app1', approve: true }))).status).toBe(200);
    expect(state.db.users[a.u.id].usdt).toBe(1);
    expect((await handleApi(request('task', { uid: a.u.id, id: 'app1', approve: true }))).status).toBe(400);
    expect((await userAction(b.cookie, 'task', { id: 'app1', verification: 'example@site.com' })).status).toBe(400);
    expect(state.db.users[a.u.id].usdt).toBe(1);
  });
  it('releases a rejected identity for a new verified submission', async () => {
    const a = walletUser('first'), b = walletUser('second');
    await userAction(a.cookie, 'task', { id: 'app1', verification: 'example@site.com' });
    expect((await handleApi(request('task', { uid: a.u.id, id: 'app1', approve: false, reason: 'Not found' }))).status).toBe(200);
    expect((await userAction(b.cookie, 'task', { id: 'app1', verification: 'example@site.com' })).status).toBe(200);
    expect(state.db.users[a.u.id].usdt).toBe(0);
  });
  it('creates App tasks with the chosen method and verification field', async () => {
    const response = await handleApi(request('saveTask', { task: { type: 'app', name: 'Install app', usdt: 2, xp: 10, cool: 86400000, instructions: 'Register and complete setup', field: 'phone', url: 'https://app.example' } }));
    expect(response.status).toBe(200);
    const task = state.db.settings.tasks.at(-1);
    expect(task.field).toBe('phone'); expect(task.cool).toBe(0); expect(task.instructions).toBe('Register and complete setup');
  });
});
describe('Shortlink rewards and System API', () => {
  it('generates a private reward token and hides it from public task state', async () => {
    expect((await handleApi(request('saveTask', { task: { type: 'shortlink', name: 'Short link', usdt: 1, xp: 10, cool: 0, url: 'https://short.example' } }))).status).toBe(200);
    const task = state.db.settings.tasks.at(-1);
    expect(task.rewardToken).toMatch(/^[a-f0-9]{48}$/);
    const response = await handleApi(new Request('https://wallet.example/api/state'));
    const body = await response.json();
    expect(body.settings.tasks.at(-1).rewardToken).toBeUndefined();
  });
  it('requires a user session at the reward claim endpoint', async () => {
    const response = await handleApi(new Request('https://wallet.example/api/shortlink/claim', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: 'unknown' }) }));
    expect(response.status).toBe(400);
  });
  it('serves System API using the existing authenticated session', async () => {
    const response = await handleApi(new Request('https://wallet.example/api/system/state', { headers: { cookie: 'senadm=' + token } }));
    expect(response.status).toBe(200);
  });
});
