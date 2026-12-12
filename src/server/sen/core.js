
/* The ledger. Balances, rewards and rules live here only; the browser just asks. */
import crypto from 'node:crypto';

const LEVELS = [{ n: 'Bronze', xp: 0, b: 0, ref: 3 }, { n: 'Silver', xp: 300, b: 5, ref: 3 }, { n: 'Gold', xp: 1200, b: 10, ref: 4 }, { n: 'Platinum', xp: 4000, b: 15, ref: 5 }, { n: 'Diamond', xp: 10000, b: 25, ref: 5 }];
const SWC_PRICE = 0.1, DIA_SWC = 1, NODE_BONUS = 0.2, DAY = 864e5;
// SuperNode: 5000 shares in total. Every day's profit flows into one pool that is split equally between the shares sold.
const MAX_SHARES = 5000, SWAP_FEE = 0.01, TASK_POOL_MULT = 2;
// Only BEP20 (BNB Smart Chain) is supported. Contract addresses live in chain.js.
const NETS = { bep: { label: 'BEP20 (BSC)', re: /^0x[a-fA-F0-9]{40}$/ } };
const c = (sym, dp, nets) => ({ sym, dp, nets });
const n = (net, min, fee) => ({ n: net, min, fee });
// SWC networks are enabled dynamically by the saved contract. STRK has no official BEP20 contract, so it has no network either.
const COINS = [c('USDT', 4, [n('bep', 0, 0.01)]), c('TRX', 2, [n('bep', 10, 1)]), c('BNB', 5, [n('bep', 0.01, 0.0005)]), c('DOGE', 2, [n('bep', 20, 4)]), c('ETH', 6, [n('bep', 0.005, 0.002)]), c('BTC', 8, [n('bep', 0.0005, 0.0002)]), c('SOL', 4, [n('bep', 0.05, 0.01)]), c('LTC', 6, [n('bep', 0.05, 0.001)]), c('STRK', 4, []), c('SWC', 2, [])];
// smallest deposit that is credited (anything below is treated as dust and ignored)
const DEPOSIT_MIN = { USDT: 0.01, TRX: 1, BNB: 0.0001, DOGE: 1, ETH: 0.0001, BTC: 0.00001, SOL: 0.001, LTC: 0.001 };
const hasBep = (sym) => !!coinOf(sym)?.nets.some((x) => x.n === 'bep');
const TYPES = { shortlink: 'Shortlink', youtube: 'YouTube', facebook: 'Facebook', telegram: 'Telegram', x: 'X', app: 'App' };
const t = (id, type, name, usdt, xp, cool, code) => ({ id, type, name, usdt, xp, cool, code: code || '', url: '' });
const rnd = () => 'SEN-' + crypto.randomBytes(3).toString('hex').toUpperCase();
function defaultTasks() {
  return [t('sl1', 'shortlink', 'Shortlink A: bypass the short link', 0.003, 8, DAY, rnd()), t('sl2', 'shortlink', 'Shortlink B: bypass the short link', 0.0035, 8, DAY, rnd()), t('sl3', 'shortlink', 'Shortlink C: bypass the short link', 0.004, 10, DAY, rnd()), t('yt1', 'youtube', 'Watch the video and subscribe to SEN Official', 0.01, 25, 0), t('yt2', 'youtube', 'Watch the tutorial on withdrawing USDT', 0.006, 15, DAY), t('fb1', 'facebook', 'Follow the SEN Wallet Facebook page', 0.008, 20, 0), t('fb2', 'facebook', 'Like and share the pinned Facebook post', 0.007, 15, DAY), t('tg1', 'telegram', 'Join the SEN News Telegram channel', 0.008, 20, 0), t('tg2', 'telegram', 'Join the SEN Community Telegram group', 0.008, 20, 0), t('x1', 'x', 'Follow SEN Wallet on X', 0.008, 20, 0), t('x2', 'x', 'Repost the pinned post on X', 0.009, 20, DAY)];
}
// day = pool being filled today (UTC day, so it closes at 00:00 UTC = 07:00 Vietnam); hold = money waiting because no share was sold
function newPool() { return { acc: 0, hold: 0, total: 0, src: { task: 0, swap: 0, withdraw: 0 }, day: { k: '', v: 0 }, last: { k: '', v: 0, ps: 0 }, hist: [] }; }
function emptyDB() {
  return {
    users: {}, sessions: {}, log: [], seen: {}, cursor: 0, admin: null, pool: newPool(),
    settings: { nodePrice: 10, nodeRef: 3.5, wdLimit: 3, wd: {}, tasks: defaultTasks(), autoOn: true, sweepMin: 5 },
  };
}

class Fail extends Error {}
const need = (ok, msg) => { if (!ok) throw new Fail(msg); };
const r8 = (v) => Math.round(v * 1e8) / 1e8;
// calendar day in Vietnam (UTC+7)
const dayKey = (at = Date.now()) => new Date(at + 7 * 36e5).toISOString().slice(0, 10);
const coinOf = (s) => COINS.find((x) => x.sym === s);
const users = (db) => Object.values(db.users);
const lvl = (u) => LEVELS.reduce((a, l, i) => (u.xp >= l.xp ? i : a), 0);
const byRef = (db, code) => (code ? users(db).find((u) => u.ref === code) : null);
const bal = (u, s) => (s === 'USDT' ? u.usdt : u.coins[s] || 0);
function move(u, s, d) {
  const v = r8(bal(u, s) + d);
  need(v >= 0, 'Insufficient ' + s + ' balance.');
  if (s === 'USDT') u.usdt = v; else u.coins[s] = v;
}
function addTx(u, o) {
  const tx = { id: Date.now() + Math.random(), at: Date.now(), ref: 'SEN' + Date.now().toString(36).toUpperCase() + crypto.randomBytes(2).toString('hex').toUpperCase(), usdt: 0, dia: 0, st: 'ok', meta: {}, ...o };
  u.tx.unshift(tx);
  for (let i = u.tx.length - 1; i >= 0 && u.tx.length > 300; i--) if (u.tx[i].st !== 'pending') u.tx.splice(i, 1);
  return tx;
}
function netRule(db, sym, net) {
  const base = sym === 'SWC' && db.settings.swcContract && net === 'bep' ? { n: 'bep', min: 0.01, fee: 0.1 } : coinOf(sym)?.nets.find((x) => x.n === net);
  need(base, 'Unknown network.');
  return db.settings.wd[sym + ':' + net] || base;
}

function newUser(db, { name, email, passHash, refBy, wallet }) {
  let id, ref;
  do { id = crypto.randomBytes(8).toString('hex'); ref = 'SEN' + id.slice(0, 6).toUpperCase(); } while (db.users[id] || byRef(db, ref));
  return (db.users[id] = { id, name, email, passHash, at: Date.now(), refBy, ref, usdt: 0, coins: {}, diamonds: 0, diaFrac: 0, refEarn: {}, xp: 0, tasks: {}, linked: {}, tx: [], checkin: { last: '', streak: 0 }, node: { shares: 0, payout: 'usdt', t: 0, eu: 0, es: 0 }, wallet });
}

/* kind: task = commission + Diamonds, node = purchase bonus, reward = Diamonds only */
function payReferrer(db, u, kind, amount) {
  const r = byRef(db, u.refBy);
  if (!r || r.id === u.id || r.locked || !(amount > 0)) return;
  const pct = kind === 'node' ? db.settings.nodeRef : kind === 'task' ? LEVELS[lvl(r)].ref : 0;
  const com = r8((amount * pct) / 100);
  let dia = 0;
  if (kind !== 'node') { r.diaFrac += amount; dia = Math.floor(r.diaFrac + 1e-9); r.diaFrac -= dia; r.diamonds += dia; }
  if (com > 0) { move(r, 'USDT', com); r.refEarn[u.id] = r8((r.refEarn[u.id] || 0) + com); }
  if (kind !== 'reward' && (com > 0 || dia)) addTx(r, { type: 'ref', title: (kind === 'node' ? pct + '% bonus: ' + u.name + ' bought shares' : 'Commission: ' + u.name + ' finished a task'), usdt: com, dia, meta: { Friend: u.name, Rate: pct + '%', Base: amount.toFixed(4) + ' USDT' } });
}
function credit(db, u, task) {
  const l = LEVELS[lvl(u)], amt = r8(task.usdt * (1 + l.b / 100));
  move(u, 'USDT', amt); u.xp += task.xp; u.tasks[task.id] = { st: 'done', at: Date.now() };
  addTx(u, { type: 'task', title: task.name, usdt: amt, meta: { Task: task.name, Platform: TYPES[task.type], 'Level bonus': '+' + l.b + '%', 'XP earned': '+' + task.xp } });
  payReferrer(db, u, 'task', amt);
  // a task earns the platform TASK_POOL_MULT times what it pays out (0.01 USDT reward -> 0.02 USDT into the pool)
  poolAdd(db, task.usdt * TASK_POOL_MULT, 'task');
}

const totalShares = (db) => users(db).reduce((a, u) => a + u.node.shares, 0);
const pool = (db) => db.pool || (db.pool = newPool());

/* Money enters today's pool in USDT value (task profit, swap fees, withdrawal fees). The pool of a UTC day is shared
   equally by the shares sold at 00:00 UTC (07:00 Vietnam) the next day: acc is "USDT paid per share, ever".
   A buyer starts at the current acc, so nobody is paid for days that were already shared. With no shares sold the money waits in hold. */
const utcDay = (at = Date.now()) => new Date(at).toISOString().slice(0, 10);
function rollPool(db, now = Date.now()) {
  const P = pool(db), k = utcDay(now);
  if (!P.day.k) { P.day = { k, v: 0 }; return false; }
  if (P.day.k === k) return false;
  const sold = totalShares(db), amount = r8(P.day.v + P.hold);
  if (amount > 0 && sold > 0) {
    const ps = amount / sold;
    P.acc += ps; P.hold = 0; P.last = { k: P.day.k, v: amount, ps };
    P.hist.push(P.last); if (P.hist.length > 365) P.hist.shift();
  } else P.hold = amount;
  P.day = { k, v: 0 };
  return true;
}
function poolAdd(db, amount, src, now = Date.now()) {
  const v = r8(amount);
  if (!(v > 0)) return;
  rollPool(db, now);
  const P = pool(db);
  P.total = r8(P.total + v); P.src[src] = r8((P.src[src] || 0) + v); P.day.v = r8(P.day.v + v);
}
/* Trailing 365 closed UTC days; missing daily records contribute zero, never a yesterday-only estimate. */
function poolStats(db, now = Date.now()) {
  const P = pool(db), sold = totalShares(db), price = db.settings.nodePrice;
  const today = r8((P.day.k === utcDay(now) ? P.day.v : 0) + P.hold), est = sold > 0 ? today / sold : 0;
  const apy = (ps) => (ps * 365 / price) * 100;
  const cutoff = utcDay(now - 365 * DAY);
  const average = P.hist.filter((h) => h.k >= cutoff && h.k < utcDay(now)).reduce((sum, h) => sum + h.ps, 0) / 365;
  return { cap: MAX_SHARES, sold, left: MAX_SHARES - sold, total: P.total, today, perShareToday: est, perShareLast: P.last.ps, apy: apy(average), src: P.src, nextPayout: Math.floor(now / DAY + 1) * DAY };
}
function accrue(db, u, total = totalShares(db), now = Date.now()) {
  const N = u.node, P = pool(db);
  if (!N.shares || u.locked) { N.debt = P.acc; N.t = 0; return false; }
  if (N.debt === undefined) { N.debt = P.acc; N.t = now; return true; }
  const r = r8(N.shares * (P.acc - N.debt));
  if (!(r > 0)) return false;
  N.debt = P.acc; N.t = now;
  const swc = N.payout === 'swc', amt = r8(swc ? (r * (1 + NODE_BONUS)) / SWC_PRICE : r);
  if (!amt) return true;
  const sym = swc ? 'SWC' : 'USDT';
  move(u, sym, amt);
  if (swc) N.es = r8(N.es + amt); else N.eu = r8(N.eu + amt);
  const k = dayKey(now);
  const row = u.tx.slice(0, 20).find((x) => x.type === 'node-r' && x.k === k && x.coin === sym);
  if (row) { row.amt = r8(row.amt + amt); if (!swc) row.usdt = row.amt; row.at = now; }
  else addTx(u, { type: 'node-r', k, coin: sym, amt, usdt: swc ? 0 : amt, title: 'SuperNode rewards' + (swc ? ' (+20% in SWC)' : ''), meta: { Day: k } });
  payReferrer(db, u, 'reward', r);
  return true;
}


export function transferEnabled(db, sym, net = 'bep') {
  return net === 'bep' && (sym === 'USDT' || (sym === 'SWC' && !!db.settings.swcContract));
}
export function normalizeVerification(field, input) {
  const text = String(input || '').trim();
  need(['username', 'email', 'phone'].includes(field), 'Unknown verification field.');
  const value = field === 'phone' ? text.replace(/[\s()+.-]/g, '') : text.toLowerCase();
  need(value.length >= 3 && value.length <= 100, 'Enter valid verification information.');
  if (field === 'email') need(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value), 'Enter a valid email.');
  if (field === 'phone') need(/^\d{7,15}$/.test(value), 'Enter a valid phone number with country code.');
  return value;
}
export function claimShortlink(db, u, token) {
  const task = db.settings.tasks.find((t) => t.type === 'shortlink' && !t.off && t.rewardToken === token);
  need(task, 'Reward link is not available.');
  const previous = u.tasks[task.id];
  need(!previous || (previous.st === 'done' && task.cool && Date.now() >= previous.at + task.cool), 'This task has already been claimed or is not open yet.');
  need(u.started?.id === task.id && Date.now() - u.started.at >= 8000, 'Start the shortlink task first and complete its steps.');
  u.started = null;
  credit(db, u, task);
}

/* ----- things a user can ask for ----- */
const actions = {
  checkin(db, u) {
    const today = dayKey();
    need(u.checkin.last !== today, 'Already checked in today.');
    u.checkin.streak = u.checkin.last === dayKey(Date.now() - DAY) ? u.checkin.streak + 1 : 1;
    u.checkin.last = today; u.xp += 5;
    addTx(u, { type: 'checkin', title: 'Daily check-in, day ' + u.checkin.streak });
  },
  link(db, u, { type, handle }) {
    need(TYPES[type] && type !== 'shortlink' && type !== 'app', 'Unknown platform.');
    const v = String(handle || '').trim();
    if (!v) delete u.linked[type]; else { need(v.length >= 3 && v.length <= 60, 'Enter a valid username.'); u.linked[type] = v; }
  },
  startTask(db, u, { id }) {
    const task = db.settings.tasks.find((x) => x.id === id && !x.off && x.type === 'shortlink');
    need(task, 'Task not available.');
    need(task.url, 'This shortlink has not been configured yet.');
    const previous = u.tasks[id];
    need(!previous || (previous.st === 'done' && task.cool && Date.now() >= previous.at + task.cool), 'This task is not open yet.');
    u.started = { id, at: Date.now() };
  },
  task(db, u, { id, verification }) {
    const task = db.settings.tasks.find((x) => x.id === id && !x.off);
    need(task, 'Task not available.');
    const s = u.tasks[id];
    need(!s || (s.st === 'done' && task.cool && Date.now() >= s.at + task.cool), 'This task is not open yet.');
    if (task.type === 'shortlink') {
      throw new Fail('Complete this task through its reward link.');
    } else if (task.type === 'app') {
      const value = normalizeVerification(task.field, verification);
      db.appClaims ||= {};
      const key = crypto.createHash('sha256').update(task.id + ':' + task.field + ':' + value).digest('hex');
      need(!db.appClaims[key], 'This information has already been submitted for this task.');
      db.appClaims[key] = { uid: u.id, taskId: id, status: 'pending' };
      u.tasks[id] = { st: 'pending', at: Date.now(), name: task.name, type: task.type, usdt: task.usdt, xp: task.xp, field: task.field, verification: value, claimKey: key };
    } else {
      need(u.linked[task.type], 'Link your account first.');
      u.tasks[id] = { st: 'pending', at: Date.now(), name: task.name, type: task.type, usdt: task.usdt, xp: task.xp };
    }
  },
  exchange(db, u, { amount }) {
    const k = Number(amount);
    need(Number.isInteger(k) && k >= 10, 'Minimum exchange is 10 Diamonds.');
    need(k <= u.diamonds, 'Not enough Diamonds.');
    u.diamonds -= k; move(u, 'SWC', k * DIA_SWC);
    addTx(u, { type: 'exchange', coin: 'SWC', amt: k * DIA_SWC, dia: -k, title: 'Exchanged ' + k + ' Diamonds to SWC' });
  },
  buyShares(db, u, { count }) {
    const k = Number(count), price = db.settings.nodePrice;
    need(Number.isInteger(k) && k >= 1, 'Enter at least 1 share.');
    const left = MAX_SHARES - totalShares(db);
    need(k <= left, left > 0 ? 'Only ' + left + ' share' + (left > 1 ? 's' : '') + ' left.' : 'All ' + MAX_SHARES + ' shares are sold.');
    accrue(db, u);
    move(u, 'USDT', -k * price);
    if (!u.node.shares) u.node.t = Date.now();
    u.node.shares += k;
    addTx(u, { type: 'node', title: 'Bought ' + k + ' SuperNode share' + (k > 1 ? 's' : ''), usdt: -k * price, meta: { Shares: k, 'Price per share': price + ' USDT' } });
    payReferrer(db, u, 'node', k * price);
  },
  payout(db, u, { value }) { need(value === 'usdt' || value === 'swc', 'Unknown payout.'); accrue(db, u); u.node.payout = value; },
  prefs(db, u, { feeSwc, hideZero }) { if (feeSwc !== undefined) u.feeSwc = !!feeSwc; if (hideZero !== undefined) u.hideZero = !!hideZero; },
  // price(sym) comes from the server's own feed, never from the browser
  swap(db, u, { from, to, amount }, { price }) {
    const a = r8(Number(amount)), T = coinOf(to);
    need(coinOf(from) && T && from !== to && from !== 'SWC' && to !== 'SWC', 'This pair cannot be swapped.');
    need(a > 0 && a <= bal(u, from), 'Insufficient ' + from + ' balance.');
    const pf = price(from), pt = price(to);
    need(pf && pt, 'Prices are not available right now. Try again shortly.');
    // 1% fee, taken from what is sold and paid into the SuperNode pool
    const fee = r8(a * SWAP_FEE), k = 10 ** T.dp, got = Math.floor(((a - fee) * pf * k) / pt) / k;
    need(got > 0, 'Amount too small.');
    move(u, from, -a); move(u, to, got);
    poolAdd(db, fee * pf, 'swap');
    const meta = { Pair: from + ' → ' + to, Sold: a + ' ' + from, Bought: got + ' ' + to, Rate: '1 ' + from + ' = ' + (pf / pt).toFixed(6) + ' ' + to, Fee: fee + ' ' + from + ' (' + SWAP_FEE * 100 + '%)' };
    const first = addTx(u, { type: 'swap', coin: from, amt: -a, usdt: from === 'USDT' ? -a : 0, title: 'Swap ' + from + ' to ' + to, meta });
    addTx(u, { type: 'swap', coin: to, amt: got, usdt: to === 'USDT' ? got : 0, title: 'Swap ' + from + ' to ' + to, meta, rel: first.ref });
    return { got, fee };
  },
  withdraw(db, u, { coin, net, address, amount, feeSwc }, { price }) {
    need(transferEnabled(db, coin, net), 'Deposits and withdrawals are only available for USDT and enabled SWC on BEP20.');
    const rule = netRule(db, coin, net), N = NETS[net], a = r8(Number(amount)), to = String(address || '').trim(), s = db.settings;
    need(N.re.test(to), 'Invalid address for ' + N.label + '.');
    if (coin === 'SWC') { const factor = 10 ** Math.min(8, s.swcDecimals ?? 18); need(Math.abs(a * factor - Math.round(a * factor)) < 0.000001, 'Amount exceeds SWC token precision.'); }
    need(a > 0 && a >= rule.min, 'Minimum withdrawal is ' + rule.min + ' ' + coin + '.');
    need(feeSwc || a > rule.fee, 'Amount must be greater than the fee.');
    need(a <= bal(u, coin), 'Insufficient balance.');
    need(!users(db).some((x) => x.wallet.address.toLowerCase() === to.toLowerCase()) && db.admin.address.toLowerCase() !== to.toLowerCase(), 'You cannot withdraw to an address that belongs to this platform.');
    const used = u.wd?.d === dayKey() ? u.wd.n : 0;
    need(used < s.wdLimit, 'Daily limit reached: ' + s.wdLimit + ' withdrawals per day.');
    const p = price(coin); need(p, 'Prices are not available right now. Try again shortly.');
    let swFee = 0;
    if (feeSwc) {
      swFee = r8((rule.fee * p) / SWC_PRICE);
      need(swFee <= bal(u, 'SWC'), 'Insufficient SWC for the fee.');
    }
    const got = r8(feeSwc ? a : a - rule.fee);
    // value in USDT: limits are in USDT whatever the coin; the fee (also in USDT value) goes to the pool once the transfer is done
    // the fee (in USDT value) goes to the pool once the transfer is done. No limit on the amount.
    const feeVal = r8(swFee ? swFee * SWC_PRICE : rule.fee * p);
    // only USDT on BEP20 is sent by the system; every other coin is sent by the admin by hand
    const auto = net === 'bep' && !!s.autoOn;
    move(u, coin, -a);
    if (swFee) move(u, 'SWC', -swFee);
    u.wd = { d: dayKey(), n: used + 1 };
    const tx = addTx(u, { type: 'withdraw', coin, net, auto, send: got, feeVal, to, amt: -a, usdt: coin === 'USDT' ? -a : 0, st: 'pending', title: 'Withdraw ' + coin + ' to ' + N.label, meta: { Network: N.label, Address: to, Amount: a + ' ' + coin, Fee: swFee ? swFee + ' SWC' : rule.fee + ' ' + coin, 'You receive': got + ' ' + coin, Processing: auto ? 'Automatic' : 'Manual review' } });
    if (swFee) addTx(u, { type: 'fee', coin: 'SWC', amt: -swFee, title: 'Withdrawal fee (paid in SWC)', rel: tx.ref });
    return { auto, got };
  },
};

function refund(u, tx, reason) {
  tx.st = 'no'; tx.done = Date.now(); tx.meta['Reject reason'] = reason;
  move(u, tx.coin, -tx.amt);
  for (const f of u.tx) if (f.type === 'fee' && f.rel === tx.ref && f.st === 'ok') { move(u, f.coin, -f.amt); f.st = 'no'; }
  if (u.wd?.d === dayKey(tx.at) && u.wd.n > 0) u.wd.n--;
}
// the withdrawal fee reaches the pool only when the transfer is really done, so a refund never has to take it back
function settleFee(db, tx) {
  if (tx.feePooled || !(tx.feeVal > 0)) return;
  tx.feePooled = true;
  poolAdd(db, tx.feeVal, 'withdraw');
}
function creditDeposit(u, d) {
  const sym = d.coin || 'USDT';
  addTx(u, { type: 'deposit', coin: sym, amt: d.amount, usdt: sym === 'USDT' ? d.amount : 0, title: 'Deposit ' + sym + ' on BEP20 (BSC)', meta: { Network: NETS.bep.label, TxID: d.hash, From: d.from } });
  move(u, sym, d.amount);
}

export { LEVELS, COINS, NETS, TYPES, SWC_PRICE, MAX_SHARES, SWAP_FEE, TASK_POOL_MULT, DEPOSIT_MIN, hasBep, pool, rollPool, poolAdd, poolStats, settleFee, Fail, need, r8, dayKey, users, byRef, lvl, addTx, move, bal, newUser, emptyDB, actions, accrue, totalShares, credit, refund, creditDeposit };
