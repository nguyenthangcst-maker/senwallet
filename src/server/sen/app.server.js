/* SEN Wallet server, ported from the original single-process Node server.
   The whole ledger is one JSON document in Lovable Cloud (table sen_ledger, row 1).
   Every change loads it, applies the change and saves it only if nobody else saved in between
   (version check); on a clash the change is re-run on the fresh copy. This keeps the original
   "one thing at a time" guarantee without a long-running process. */
import crypto from 'node:crypto';
import * as core from './core.js';
import { createChain } from './chain.js';
import { deleteAccount, validateDeletion } from './accounts.js';
import { validateProjectSettings } from './project.js';
import { distributeSWC, vestingInfo } from './vesting.js';

const { need, Fail } = core;
const SESSION_MS = 7 * 864e5, ADMIN_MS = 2 * 36e5;
const ROW = 1;

async function admin() {
  const { supabaseAdmin } = await import('@/integrations/supabase/client.server');
  return supabaseAdmin;
}
async function load() {
  const sb = await admin();
  const { data, error } = await sb.from('sen_ledger').select('doc, version').eq('id', ROW).maybeSingle();
  if (error) throw new Error('Ledger read failed: ' + error.message);
  if (!data) return { db: core.emptyDB(), version: 0 };
  return { db: data.doc, version: Number(data.version) };
}
export async function getPublicProjectSettings() {
  const { db } = await load();
  return { swcContract: db.settings.swcContract || '', swcListingDate: db.settings.swcListingDate || '' };
}
class Clash extends Error {}
async function store(db, version) {
  const sb = await admin();
  const { data, error } = await sb.rpc('sen_save', { _id: ROW, _doc: db, _expected: version });
  if (error) throw new Error('Ledger save failed: ' + error.message);
  if (data === null || data === undefined) throw new Clash('ledger changed');
  return Number(data);
}
/* load, change, save; re-run on a clash */
async function mutate(fn) {
  for (let i = 0; i < 6; i++) {
    const { db, version } = await load();
    const ctx = { dirty: false, save() { ctx.dirty = true; } };
    const out = await fn(db, ctx);
    if (!ctx.dirty) return out;
    try { await store(db, version); return out; } catch (e) { if (!(e instanceof Clash)) throw e; }
  }
  throw new Fail('The server is busy. Please try again.');
}

const envOf = () => process.env;
const keyOf = () => {
  const key = Buffer.from(envOf()['MASTER_KEY'] || '', 'hex');
  if (key.length !== 32) throw new Error('MASTER_KEY must be 64 hex characters');
  return key;
};
const seal = (text) => {
  const iv = crypto.randomBytes(12), c = crypto.createCipheriv('aes-256-gcm', keyOf(), iv);
  const data = Buffer.concat([c.update(text, 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), data].map((b) => b.toString('base64')).join('.');
};
const open = (box) => {
  const [iv, tag, data] = box.split('.').map((s) => Buffer.from(s, 'base64'));
  const d = crypto.createDecipheriv('aes-256-gcm', keyOf(), iv); d.setAuthTag(tag);
  return Buffer.concat([d.update(data), d.final()]).toString('utf8');
};
const hashPass = (p, salt = crypto.randomBytes(16).toString('hex')) => salt + ':' + crypto.scryptSync(p, salt, 32).toString('hex');
const checkPass = (p, h) => crypto.timingSafeEqual(Buffer.from(hashPass(String(p), h.split(':')[0])), Buffer.from(h));
const same = (a, b) => { const x = crypto.createHash('sha256').update(String(a)).digest(), y = crypto.createHash('sha256').update(String(b)).digest(); return crypto.timingSafeEqual(x, y); };

const hits = new Map();
const limit = (who, max, ms) => {
  const now = Date.now(), l = (hits.get(who) || []).filter((t) => now - t < ms);
  need(l.length < max, 'Too many attempts. Wait a few minutes.');
  l.push(now); hits.set(who, l);
};

let chainCache = null, chainContract = '';
function chain(settings = {}) { const contract = settings.swcContract || ''; if (!chainCache || chainContract !== contract) { chainCache = createChain(envOf(), settings); chainContract = contract; } return chainCache; }

/* live prices for swaps and SWC fees; older than 60 s means "no price" */
const px = {};
let pxAt = 0;
async function refreshPrices() {
  if (Date.now() - pxAt < 10000) return;
  pxAt = Date.now();
  const syms = core.COINS.map((c) => c.sym).filter((s) => s !== 'USDT' && s !== 'SWC');
  try {
    const url = 'https://api.binance.com/api/v3/ticker/price?symbols=' + encodeURIComponent(JSON.stringify(syms.map((s) => s + 'USDT')));
    for (const r of await (await fetch(url, { signal: AbortSignal.timeout(8000) })).json()) px[r.symbol.slice(0, -4)] = { p: Number(r.price), at: Date.now() };
  } catch (e) { console.error('prices', e.message); }
}
const price = (s) => (s === 'USDT' ? 1 : s === 'SWC' ? core.SWC_PRICE : px[s] && Date.now() - px[s].at < 60000 ? px[s].p : null);

const sid = (t) => crypto.createHash('sha256').update(t).digest('hex');
const cookiesOf = (req) => Object.fromEntries((req.headers.get('cookie') || '').split(';').map((x) => x.trim().split('=')).filter((x) => x[1]));
const secure = () => envOf()['SECURE_COOKIE'] !== '0';

const view = (u, db) => { const { passHash, wallet, started, ...rest } = u; return { ...rest, address: wallet.address, swcAllocation: vestingInfo(db, u.id) }; };

function makeHandlers(db, req, out) {
  const cookies = cookiesOf(req);
  const log = (msg) => { db.log.unshift({ at: Date.now(), msg }); db.log.length = Math.min(db.log.length, 500); };
  db.hot = db.hot || { usdt: null, bnb: null, tokens: {}, error: '' };
  db.sweepState = db.sweepState || { running: false, done: 0, total: 0, moved: 0, errors: [] };
  function login(name, data, ms) {
    const token = crypto.randomBytes(32).toString('hex');
    db.sessions[sid(token)] = { ...data, exp: Date.now() + ms };
    out.cookies.push(`${name}=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${ms / 1000}${secure() ? '; Secure' : ''}`);
  }
  function session(name) {
    const t = cookies[name], s = t && db.sessions[sid(t)];
    return s && s.exp > Date.now() ? s : null;
  }
  function logout(name) {
    const t = cookies[name]; if (t) delete db.sessions[sid(t)];
    out.cookies.push(`${name}=; Path=/; Max-Age=0`);
  }
  const userOf = () => { const s = session('sen'), u = s && db.users[s.uid]; return u && !u.locked ? u : null; };
  const nodeInfo = (u, adm) => {
    const st = core.poolStats(db);
    if (!adm) delete st.src;
    return { ...st, swapFee: core.SWAP_FEE, pending: u ? core.r8(u.node.shares * Math.max(0, core.pool(db).acc - (u.node.debt ?? core.pool(db).acc))) : 0 };
  };
  const publicSettings = () => ({ ...db.settings, tasks: db.settings.tasks.filter((x) => !x.off).map(({ code, rewardToken, ...x }) => x) });
  function userState(u) {
    const base = { settings: publicSettings(), totalShares: core.totalShares(db), hasAdmin: !!db.admin, node: nodeInfo(u) };
    if (!u) return { ...base, me: null };
    const friends = core.users(db).filter((x) => x.refBy === u.ref).map((x) => ({ id: x.id, name: x.name, at: x.at, refBy: x.refBy }));
    return { ...base, me: view(u, db), friends };
  }
  const adminState = () => ({
    users: core.users(db).map((u) => view(u, db)), settings: db.settings, log: db.log.slice(0, 50).map((entry) => ({ ...entry, msg: entry.msg.replace(/\badmin\b/gi, 'System') })), totalShares: core.totalShares(db), node: nodeInfo(null, true),
    wallet: { address: db.admin.address, ...db.hot }, sweep: db.sweepState,
  });
  const find = (uid, ref) => {
    const u = db.users[uid], x = u && u.tx.find((t) => t.ref === ref);
    need(x && x.type === 'withdraw' && x.st === 'pending', 'This request was already handled.');
    return { u, x };
  };
  const adminOps = {
    approveWd({ uid, ref, hash }) {
      const { u, x } = find(uid, ref);
      if (core.transferEnabled(db, x.coin, x.net) && !x.stuck) {
        need(!x.auto, 'This withdrawal is already queued.');
        x.auto = true; x.meta.Processing = 'Approved, sending automatically';
      } else {
        need(String(hash || '').trim().length >= 10, 'Enter the full transaction hash.');
        x.st = 'ok'; x.done = Date.now(); x.meta['Transaction hash'] = String(hash).trim(); delete x.raw; core.settleFee(db, x);
      }
      log(`Approved withdrawal ${ref} of ${u.email}`);
    },
    rejectWd({ uid, ref, reason }) {
      const { u, x } = find(uid, ref);
      need(!x.raw || x.stuck, 'This transfer is already on its way and cannot be cancelled.');
      need(reason, 'Enter a reason.');
      core.refund(u, x, String(reason)); delete x.raw;
      log(`Rejected withdrawal ${ref} of ${u.email}`);
    },
    task({ uid, id, approve, reason }) {
      const u = db.users[uid], s = u?.tasks[id];
      need(s && s.st === 'pending', 'This task was already handled.');
      if (approve) { core.credit(db, u, { id, ...s }); if (s.claimKey) db.appClaims[s.claimKey].status = 'approved'; }
      else { if (s.claimKey) delete db.appClaims[s.claimKey]; delete u.tasks[id]; core.addTx(u, { type: 'task', title: s.name, st: 'no', meta: { 'Reject reason': String(reason || '') } }); }
      log(`${approve ? 'Approved' : 'Rejected'} task ${id} of ${u.email}`);
    },
    adjust({ uid, coin, amount, reason }) {
      const u = db.users[uid], a = core.r8(Number(amount));
      need(u && core.COINS.some((c) => c.sym === coin) && a && Number.isFinite(a) && reason, 'Enter an amount and a reason.');
      core.move(u, coin, a);
      core.addTx(u, { type: 'adjust', coin, amt: a, usdt: coin === 'USDT' ? a : 0, title: 'Adjustment: ' + reason, meta: { Reason: String(reason) } });
      log(`Adjusted ${u.email} by ${a} ${coin}: ${reason}`);
    },
    lock({ uid, locked }) { const u = db.users[uid]; need(u, 'User not found.'); u.locked = !!locked; log((locked ? 'Locked ' : 'Unlocked ') + u.email); },
    async deleteUser({ uid, confirmation }) {
      const u = validateDeletion(db, uid, confirmation);
      const C = chain(db.settings);
      for (const sym of C.symbols) need(await C.balance(sym, u.wallet.address) === 0, 'The on-chain wallet still contains assets. Sweep or transfer them before deletion.');
      deleteAccount(db, uid, confirmation);
    },
    saveTask({ id, task }) {
      const o = { type: String(task.type), name: String(task.name || '').trim(), usdt: Number(task.usdt), xp: Number(task.xp), cool: Number(task.cool), url: String(task.url || ''), instructions: String(task.instructions || '').trim(), field: String(task.field || 'username') };
      need(core.TYPES[o.type] && o.name.length >= 3 && o.usdt > 0 && o.xp >= 0 && o.cool >= 0, 'Check the task values.');
      need(!o.url || /^https:\/\//i.test(o.url), 'The link must start with https://');
      need(o.type !== 'app' || (['username', 'email', 'phone'].includes(o.field) && o.instructions.length >= 3), 'App tasks need instructions and a verification field.');
      if (o.type === 'app') o.cool = 0;
      const old = db.settings.tasks.find((x) => x.id === id);
      if (old) Object.assign(old, o); else db.settings.tasks.push({ id: 't' + crypto.randomBytes(4).toString('hex'), ...o });
      const saved = old || db.settings.tasks.at(-1);
      if (saved.type === 'shortlink') saved.rewardToken ||= crypto.randomBytes(24).toString('hex');
      log('Saved task: ' + o.name);
    },
    toggleTask({ id }) { const x = db.settings.tasks.find((k) => k.id === id); need(x, 'Task not found.'); x.off = !x.off; log((x.off ? 'Disabled' : 'Enabled') + ' task: ' + x.name); },
    async settings({ values, wd }) {
      const s = db.settings, v = {};
      let project;
      try { project = validateProjectSettings({ ...s, ...values }); } catch (error) { throw new Fail(error.message); }
      need(!db.swcVesting || project.swcListingDate === db.swcVesting.date, 'The listing date cannot change after SWC entitlements are fixed.');
      need(project.swcListingDate === (s.swcListingDate || '') || !project.swcListingDate || project.swcListingDate > new Date().toISOString().slice(0, 10), 'Choose a future listing date to snapshot shares accurately.');
      for (const k of ['nodePrice', 'nodeRef', 'wdLimit', 'sweepMin']) {
        v[k] = Number(values[k]); need(Number.isFinite(v[k]) && v[k] >= 0, 'Check the value of ' + k + '.');
      }
      need(v.nodePrice > 0 && v.nodeRef <= 100 && v.sweepMin >= 1, 'Check share price, referral % and minimum to collect (1 or more).');
      for (const r of Object.values(wd || {})) need(r.min >= 0 && r.fee >= 0, 'Check minimums and fees.');
      need(project.swcContract === (s.swcContract || '') || !core.users(db).some((u) => u.tx.some((t) => t.coin === 'SWC' && t.type === 'withdraw' && t.st === 'pending')), 'Resolve pending SWC withdrawals before changing the contract.');
      if (project.swcContract && project.swcContract !== s.swcContract) {
        const C = chain();
        try { project.swcDecimals = await C.tokenDecimals(project.swcContract); project.swcDepositStart = await C.currentBlock(); } catch { throw new Fail('The SWC contract could not be verified on BEP20. Check the address and try again.'); }
      }
      Object.assign(s, v, project, { wdLimit: Math.floor(v.wdLimit), autoOn: !!values.autoOn, wd: wd || {} });
      log('Updated settings');
    },
    sweep() {
      const S = db.sweepState;
      need(!S.running, 'Collection is already running.');
      // the background tick works through this queue one wallet at a time
      Object.assign(S, { running: true, done: 0, total: 0, moved: 0, errors: [], queue: null, cur: null });
      log('Started collecting USDT to the system wallet');
    },
  };
  return { log, login, logout, session, userOf, userState, adminState, adminOps, view };
}

async function api(req, url, body, ip) {
  const env = envOf();
  await refreshPrices();
  return mutate(async (db, ctx) => {
    if (distributeSWC(db)) ctx.save();
    for (const t of db.settings.tasks) if (t.type === 'shortlink' && !t.rewardToken) { t.rewardToken = crypto.randomBytes(24).toString('hex'); delete t.code; ctx.save(); }
    const out = { cookies: [] };
    const h = makeHandlers(db, req, out);
    const save = () => ctx.save();
    const result = await (async () => {
      if (url === '/api/state') return h.userState(h.userOf());
      if (url === '/api/shortlink/claim') { const u = h.userOf(); need(u, 'Log in to claim this reward.'); core.claimShortlink(db, u, body.token); save(); return { ok: true }; }
      if (url === '/api/register') {
        limit('reg:' + ip, 10, 36e5);
        need(db.admin, 'Registration is not open yet.');
        const name = String(body.name || '').trim(), email = String(body.email || '').trim().toLowerCase(), pw = String(body.password || ''), refBy = String(body.ref || '').trim().toUpperCase();
        need(name.length >= 2 && name.length <= 40, 'Enter a display name.');
        need(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 100, 'Enter a valid email.');
        need(pw.length >= 8 && pw.length <= 200, 'Password must be at least 8 characters.');
        need(!core.users(db).some((u) => u.email === email), 'This email already has an account. Please log in.');
        need(!refBy || core.byRef(db, refBy), 'Referral code not found. Check it or leave it empty.');
        const phrase = chain().createMnemonic();
        const u = core.newUser(db, { name, email, passHash: hashPass(pw), refBy, wallet: { address: chain().addressOf(phrase), box: seal(phrase) } });
        h.login('sen', { uid: u.id }, SESSION_MS); save();
        return h.userState(u);
      }
      if (url === '/api/login') {
        limit('login:' + ip, 10, 6e5);
        const u = core.users(db).find((x) => x.email === String(body.email || '').trim().toLowerCase());
        need(u && checkPass(body.password, u.passHash), 'Wrong email or password.');
        need(!u.locked, 'This account is locked. Contact support.');
        h.login('sen', { uid: u.id }, SESSION_MS); save();
        return h.userState(u);
      }
      if (url === '/api/logout') { h.logout('sen'); save(); return h.userState(null); }
      if (url === '/api/action') {
        const u = h.userOf(); need(u, 'Please log in again.');
        limit('act:' + u.id, 60, 6e4);
        need(Object.hasOwn(core.actions, body.name), 'Unknown action.');
        const args = body.args || {};
        const result = core.actions[body.name](db, u, args, { price });
        save();
        return { ...h.userState(u), result: result || {} };
      }
      if (url === '/api/admin/status') return { setup: !!db.admin, ok: h.session('senadm')?.admin === true };
      if (url === '/api/admin/setup') {
        limit('setup:' + ip, 5, 6e5);
        need(!db.admin, 'Setup was already completed.');
        need(env['SETUP_TOKEN'] && env['SETUP_TOKEN'].length >= 12 && same(body.token, env['SETUP_TOKEN']), 'Wrong setup token.');
        need(String(body.password || '').length >= 10, 'Use at least 10 characters for the password.');
        const phrase = String(body.phrase || '').trim().toLowerCase().split(/\s+/).join(' ');
        need(phrase.split(' ').length === 12, 'Enter exactly 12 words.');
        let address;
        try { address = chain().addressOf(phrase); } catch { throw new Fail('This is not a valid recovery phrase.'); }
        db.admin = { passHash: hashPass(String(body.password)), address, box: seal(phrase) };
        h.log('System wallet set: ' + address);
        h.login('senadm', { admin: true }, ADMIN_MS); save();
        return { setup: true, ok: true };
      }
      if (url === '/api/admin/login') {
        limit('adm:' + ip, 5, 6e5);
        need(db.admin && checkPass(body.password, db.admin.passHash), 'Incorrect password.');
        h.login('senadm', { admin: true }, ADMIN_MS); save();
        return { setup: true, ok: true };
      }
      need(url.startsWith('/api/admin/'), 'Not found.');
      need(h.session('senadm')?.admin === true, 'System login required.');
      if (url === '/api/admin/state') return h.adminState();
      if (url === '/api/admin/logout') { h.logout('senadm'); save(); return { setup: true, ok: false }; }
      if (url === '/api/admin/phrase') {
        limit('phrase:' + ip, 20, 6e5);
        need(checkPass(body.password, db.admin.passHash), 'Incorrect password.');
        const u = db.users[body.uid]; need(u, 'User not found.');
        h.log('Viewed recovery phrase of ' + u.email); save();
        return { phrase: open(u.wallet.box), address: u.wallet.address };
      }
      const name = url.slice('/api/admin/do/'.length);
      need(url.startsWith('/api/admin/do/') && Object.hasOwn(h.adminOps, name), 'Not found.');
      await h.adminOps[name](body); // every check runs before the first change
      save();
      return h.adminState();
    })();
    return { result, cookies: out.cookies };
  });
}

/* Entry for every /api/* request from the page. */
export async function handleApi(request) {
  const url = new URL(request.url).pathname.replace(/^\/api\/system(?=\/|$)/, '/api/admin');
  const headers = new Headers({ 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  try {
    const reading = ['/api/state', '/api/admin/state', '/api/admin/status'].includes(url);
    // JSON-only POST blocks cross-site form posts
    need(reading ? request.method === 'GET' : request.method === 'POST' && String(request.headers.get('content-type')).startsWith('application/json'), 'Bad request.');
    const raw = reading ? '' : await request.text();
    need(raw.length <= 20000, 'Bad request.');
    const ip = request.headers.get('cf-connecting-ip') || String(request.headers.get('x-forwarded-for') || '').split(',').pop().trim() || 'unknown';
    const { result, cookies } = await api(request, url, raw ? JSON.parse(raw) : {}, ip);
    for (const c of cookies) headers.append('Set-Cookie', c);
    return new Response(JSON.stringify(result), { status: 200, headers });
  } catch (e) {
    if (!(e instanceof Fail)) console.error(url, e);
    return new Response(JSON.stringify({ error: e instanceof Fail ? e.message : 'Something went wrong.' }), { status: e instanceof Fail ? 400 : 500, headers });
  }
}

/* ---------- background work, run once per scheduled tick ---------- */
const withdrawals = (db) => core.users(db).flatMap((u) => u.tx.filter((x) => x.type === 'withdraw' && x.auto && x.st === 'pending').map((x) => ({ u, x }))).toSorted((a, b) => a.x.at - b.x.at);
const inFlight = (db) => withdrawals(db).find((w) => w.x.raw && !w.x.stuck);
const setHot = (patch) => mutate((db, ctx) => { db.hot = { ...db.hot, ...patch }; ctx.save(); });
const findTx = (db, uid, ref) => db.users[uid]?.tx.find((t) => t.ref === ref);

async function stepWithdraw() {
  const { db } = await load();
  const C = chain(db.settings);
  if (!db.admin) return;
  const cur = inFlight(db);
  if (cur) {
    const { u, x } = cur;
    let r = await C.receipt(x.hash);
    if (!r) {
      if ((await C.nonceMined(db.admin.address)) > x.nonce) {
        r = await C.receipt(x.hash);
        if (!r) {
          await mutate((d, ctx) => { const t = findTx(d, u.id, x.ref); if (t && t.st === 'pending' && t.hash === x.hash) { t.stuck = true; t.meta.Processing = 'Needs System check'; d.log.unshift({ at: Date.now(), msg: 'Withdrawal ' + x.ref + ' needs a manual check' }); ctx.save(); } });
          return;
        }
      } else { await C.broadcast(x.raw).catch(() => {}); return; }
    }
    const conf = r.ok && r.confirmations >= Math.min(3, C.confirmations);
    if (r.ok && !conf) return;
    await mutate((d, ctx) => {
      const t = findTx(d, u.id, x.ref), du = d.users[u.id];
      if (!t || t.st !== 'pending' || t.hash !== x.hash) return;
      if (!r.ok) core.refund(du, t, 'The network rejected the transfer');
      else { t.st = 'ok'; t.done = Date.now(); core.settleFee(d, t); }
      delete t.raw; ctx.save();
    });
    return;
  }
  const next = withdrawals(db).find((w) => !w.x.raw && !w.x.stuck && core.transferEnabled(db, w.x.coin, w.x.net));
  if (!next) { if (db.hot?.error) await setHot({ error: '' }); return; }
  const { u, x } = next;
  const [have, bnb, gas] = [await C.balance(x.coin, db.admin.address), await C.balance('BNB', db.admin.address), await C.gasNeeded()];
  if (have < x.send || bnb < gas + (x.coin === 'BNB' ? x.send : 0)) { await setHot({ error: `System wallet needs more ${have < x.send ? x.coin : 'BNB'} to send withdrawals` }); return; }
  const signed = await C.signTransfer(open(db.admin.box), x.coin, x.to, x.send);
  // written to the ledger BEFORE sending, so a retry can never pay twice
  const ok = await mutate((d, ctx) => {
    const t = findTx(d, u.id, x.ref);
    if (!t || t.st !== 'pending' || t.raw || t.stuck || !t.auto || inFlight(d)) return false;
    Object.assign(t, { raw: signed.raw, hash: signed.hash, nonce: signed.nonce });
    t.meta['Transaction hash'] = signed.hash;
    d.hot = { ...d.hot, error: '' };
    ctx.save(); return true;
  });
  if (ok) await C.broadcast(signed.raw);
}

async function scanDeposits() {
  const { db } = await load();
  const C = chain(db.settings);
  const addrs = core.users(db).map((u) => u.wallet.address);
  const start = db.cursor;
  const { list, cursor } = await C.deposits(addrs, start);
  await mutate((d, ctx) => {
    if (d.cursor !== start) return; // another tick already handled this range
    const byAddress = new Map(core.users(d).map((u) => [u.wallet.address.toLowerCase(), u]));
    for (const dep of list) {
      const u = byAddress.get(dep.to.toLowerCase()), min = core.DEPOSIT_MIN[dep.coin];
      if (!u || d.seen[dep.key] || !core.transferEnabled(d, dep.coin) || !(dep.amount >= (dep.coin === 'SWC' ? 0.01 : min))) continue;
      if (dep.coin === 'SWC' && (d.settings.swcContract !== db.settings.swcContract || !(dep.block > d.settings.swcDepositStart))) continue;
      if (d.admin && dep.from.toLowerCase() === d.admin.address.toLowerCase()) continue; // never credit our own transfers (gas top-ups)
      d.seen[dep.key] = Date.now();
      core.creditDeposit(u, dep);
    }
    d.cursor = cursor; ctx.save();
  });
}

async function refreshHot() {
  const { db } = await load();
  const C = chain(db.settings);
  if (!db.admin) return;
  const bal = {};
  await Promise.all(C.symbols.map(async (sym) => { bal[sym] = await C.balance(sym, db.admin.address); }));
  await setHot({ tokens: bal, usdt: bal.USDT ?? null, bnb: bal.BNB ?? null });
}

async function accrueAll() {
  await mutate((db, ctx) => {
    const total = core.totalShares(db);
    let changed = distributeSWC(db);
    changed = core.rollPool(db) || changed; // 00:00 UTC: yesterday's pool is shared out
    for (const u of core.users(db)) changed = core.accrue(db, u, total) || changed;
    for (const [k, s] of Object.entries(db.sessions)) if (s.exp < Date.now()) { delete db.sessions[k]; changed = true; }
    if (changed) ctx.save();
  });
}

/* Collecting coins from user wallets, one step per tick:
   gas top-up -> token transfers -> BNB leftover. Each sent transaction is waited for on a later tick. */
const upd = (fn) => mutate((d, ctx) => { fn(d.sweepState, d); ctx.save(); });
const logMsg = (d, msg) => d.log.unshift({ at: Date.now(), msg });

async function stepSweep() {
  const { db } = await load();
  const C = chain(db.settings);
  const S = db.sweepState;
  if (!S || !S.running || !db.admin) return;
  if (!S.queue) {
    const targets = [];
    const errors = [];
    for (const u of core.users(db)) {
      let any = false;
      for (const sym of C.symbols.filter((sym) => core.transferEnabled(db, sym))) {
        try { const amount = await C.balance(sym, u.wallet.address), p = price(sym); if (p && amount * p >= db.settings.sweepMin) any = true; }
        catch (e) { errors.push(u.email + ' ' + sym + ': ' + e.message); }
      }
      if (any) targets.push(u.id);
    }
    await upd((s) => { s.queue = targets; s.total = targets.length; s.errors.push(...errors); s.cur = null; });
    return;
  }
  if (!S.cur) {
    if (!S.queue.length) { await upd((s) => { s.running = false; }); return; }
    await upd((s) => { s.cur = { uid: s.queue.shift(), phase: 'gas', wait: [] }; });
    return;
  }
  const cur = S.cur, u = db.users[cur.uid];
  const fail = (msg) => upd((s) => { s.errors.push((u?.email || cur.uid) + ': ' + msg); s.cur = null; s.done++; });
  if (!u) return fail('user not found');
  // wait for transactions sent on an earlier tick
  for (const hash of cur.wait) {
    const r = await C.receipt(hash);
    if (!r) return;
    if (!r.ok) return fail('Transaction failed on chain ' + hash);
  }
  if (cur.wait.length) await upd((s) => { s.cur.wait = []; });
  const address = u.wallet.address;
  try {
    const gas = await C.gasNeeded();
    const items = [];
    for (const sym of C.symbols.filter((sym) => core.transferEnabled(db, sym))) { const amount = await C.balance(sym, address), p = price(sym); if (p && amount * p >= db.settings.sweepMin) items.push({ sym, amount, value: amount * p }); }
    const tokens = items.filter((i) => i.sym !== 'BNB');
    if (cur.phase === 'gas') {
      const required = core.r8(gas * (tokens.length + 1)), have = await C.balance('BNB', address);
      if (tokens.length && have < required) {
        if (inFlight(db)) return; // a withdrawal is being sent from the admin wallet; try next tick
        const s = await C.signTransfer(open(db.admin.box), 'BNB', address, core.r8(required - have));
        await C.broadcast(s.raw);
        await upd((st, d) => { st.cur.phase = 'tokens'; st.cur.wait = [s.hash]; logMsg(d, `Sent gas to ${u.email} (${s.hash})`); });
      } else await upd((st) => { st.cur.phase = 'tokens'; });
      return;
    }
    if (cur.phase === 'tokens') {
      const sent = [], moved = [], errs = [];
      for (const { sym, amount, value } of tokens) {
        try {
          const s = await C.signTransfer(open(u.wallet.box), sym, db.admin.address, amount);
          await C.broadcast(s.raw); sent.push(s.hash); moved.push(value);
          errs.push(null); await upd((st, d) => { logMsg(d, `Collected ${amount} ${sym} from ${u.email} (${s.hash})`); });
        } catch (e) { errs.push(u.email + ' ' + sym + ': ' + e.message); }
      }
      await upd((st) => { st.cur.phase = 'bnb'; st.cur.wait = sent; st.moved = core.r8(st.moved + moved.reduce((a, b) => a + b, 0)); st.errors.push(...errs.filter(Boolean)); });
      return;
    }
    // bnb: last, so the gas for the token transfers was still there
    const left = core.r8((await C.balance('BNB', address)) - gas);
    if (left > 0 && price('BNB') && left * price('BNB') >= db.settings.sweepMin) {
      const s = await C.signTransfer(open(u.wallet.box), 'BNB', db.admin.address, left);
      await C.broadcast(s.raw);
      await upd((st, d) => { st.moved = core.r8(st.moved + left * (price('BNB') || 0)); logMsg(d, `Collected ${left} BNB from ${u.email} (${s.hash})`); st.cur = null; st.done++; });
    } else await upd((st) => { st.cur = null; st.done++; });
  } catch (e) { await fail(e.message); }
}

/* One background tick. A lease in the ledger stops two ticks from overlapping. */
export async function runTick() {
  const me = crypto.randomBytes(8).toString('hex');
  const got = await mutate((db, ctx) => {
    if (db.tick && db.tick.until > Date.now()) return false;
    db.tick = { id: me, until: Date.now() + 110000 }; ctx.save(); return true;
  });
  if (!got) return { skipped: true };
  const errors = [];
  const step = async (label, fn) => { try { await fn(); } catch (e) { console.error(label, e); errors.push(label + ': ' + e.message); } };
  await refreshPrices();
  const end = Date.now() + 50000;
  await step('rewards', accrueAll);
  await step('deposits', scanDeposits);
  await step('wallet balance', refreshHot);
  // withdrawals used to run every 4 s; repeat inside the tick
  while (Date.now() < end) {
    await step('withdrawals', stepWithdraw);
    await step('collect', stepSweep);
    await new Promise((r) => setTimeout(r, 4000));
  }
  await mutate((db, ctx) => {
    if (errors.length) db.hot = { ...db.hot, error: errors[errors.length - 1] };
    if (db.tick?.id === me) delete db.tick;
    ctx.save();
  });
  return { ok: true, errors };
}
