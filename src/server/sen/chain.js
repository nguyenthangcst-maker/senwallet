
/* Everything that touches the blockchain. Uses ethers v6 and NodeReal (https://nodereal.io) for BNB Smart Chain.
   Only BEP20 is supported. SWC is internal and never appears here. */
import { ethers } from 'ethers';

const ABI = [
  'function balanceOf(address) view returns (uint256)',
  'function transfer(address,uint256) returns (bool)',
  'function decimals() view returns (uint8)',
];
const TOPIC = ethers.id('Transfer(address,address,uint256)');

/* BSC mainnet (chain 56) contracts. These are the contracts PancakeSwap lists for each coin
   (pancakeswap/token-list, "pancakeswap-extended"). BNB itself is the native coin.
   TRX is "Tron V2" (6 decimals), the one Binance uses for TRX on BEP20; the older 18-decimals "Tron" token is NOT used.
   STRK is left out on purpose: no official BEP20 contract exists, and lookalike tokens must never be credited.
   decimals are re-checked against the chain at start-up (check()), so a wrong entry stops the server instead of mis-crediting. */
const MAINNET_TOKENS = {
  USDT: { address: '0x55d398326f99059fF775485246999027B3197955', decimals: 18 }, // Binance-Peg BSC-USD
  BTC: { address: '0x7130d2A12B9BCbFAe4f2634d864A1Ee1Ce3Ead9c', decimals: 18 }, // BTCB (Binance-Peg Bitcoin)
  ETH: { address: '0x2170Ed0880ac9A755fd29B2688956BD959F933F8', decimals: 18 }, // Binance-Peg Ethereum
  TRX: { address: '0xCE7de646e7208a4Ef112cb6ed5038FA6cC6b12e3', decimals: 6 }, // Binance-Peg TRON (V2)
  DOGE: { address: '0xbA2aE424d960c26247Dd6c32edC70B295c744C43', decimals: 8 }, // Binance-Peg Dogecoin
  LTC: { address: '0x4338665CBB7B2485A8855A139b75D5e34AB0DB94', decimals: 18 }, // Binance-Peg Litecoin
  SOL: { address: '0x570A5D26f7765Ecb712C0924E4De545B89fD43dF', decimals: 18 }, // Binance-Peg SOL
};

const hex = (n) => '0x' + n.toString(16);
async function inChunks(items, size, fn) {
  for (let i = 0; i < items.length; i += size) await Promise.all(items.slice(i, i + size).map(fn));
}

function createChain(env) {
  const chainId = Number(env.CHAIN_ID || 56);
  const key = String(env.NODEREAL_API_KEY || '').trim();
  const rpc = env.RPC_URL || (key && `https://bsc-${chainId === 97 ? 'testnet' : 'mainnet'}.nodereal.io/v1/${key}`);
  if (!rpc || !chainId) throw new Error('Set NODEREAL_API_KEY (or RPC_URL) and CHAIN_ID');
  const confirmations = Number(env.CONFIRMATIONS || 15);

  let tokens;
  if (chainId === 56) {
    if (env.USDT_ADDRESS && ethers.getAddress(env.USDT_ADDRESS) !== MAINNET_TOKENS.USDT.address) throw new Error('USDT_ADDRESS is not the BSC USDT contract; remove it from .env');
    tokens = Object.fromEntries(Object.entries(MAINNET_TOKENS).map(([s, t]) => [s, { address: ethers.getAddress(t.address), decimals: t.decimals }]));
  } else {
    // test network: there are no real coins, so only the test USDT from .env (plus BNB) is available
    if (!env.USDT_ADDRESS) throw new Error('Set USDT_ADDRESS to a test token for CHAIN_ID ' + chainId);
    tokens = { USDT: { address: ethers.getAddress(env.USDT_ADDRESS), decimals: Number(env.USDT_DECIMALS || 18) } };
  }
  const provider = new ethers.JsonRpcProvider(rpc, chainId, { staticNetwork: true, batchMaxCount: 1 });
  for (const t of Object.values(tokens)) t.contract = new ethers.Contract(t.address, ABI, provider);
  const bySym = (sym) => { const t = tokens[sym]; if (!t) throw new Error('Unsupported coin ' + sym); return t; };
  const byAddress = new Map(Object.entries(tokens).map(([sym, t]) => [t.address.toLowerCase(), sym]));
  const symbols = [...Object.keys(tokens), 'BNB'];
  const dec = (sym) => (sym === 'BNB' ? 18 : bySym(sym).decimals);

  // standard path m/44'/60'/0'/0/0, same as MetaMask and Trust Wallet
  const wallet = (phrase) => ethers.HDNodeWallet.fromPhrase(phrase).connect(provider);
  const units = (sym, n) => ethers.parseUnits(n.toFixed(Math.min(8, dec(sym))), dec(sym));
  // round down to 8 decimals so the ledger never credits more than arrived
  const toNumber = (sym, v) => { const d = dec(sym); return Number(ethers.formatUnits(v - (v % 10n ** BigInt(Math.max(0, d - 8))), d)); };
  const gasPrice = async () => (await provider.getFeeData()).gasPrice;

  async function sign(phrase, request) {
    const w = wallet(phrase);
    const tx = await w.populateTransaction({ ...request, type: 0, gasPrice: await gasPrice() });
    delete tx.from;
    const raw = await w.signTransaction(tx);
    return { raw, hash: ethers.Transaction.from(raw).hash, nonce: tx.nonce };
  }

  /* ----- deposit watching ----- */

  // BEP20 tokens: one eth_getLogs call covers every coin and up to 100 wallets
  async function tokenDeposits(addresses, from, to, list) {
    const contracts = Object.values(tokens).map((t) => t.address);
    for (let i = 0; i < addresses.length; i += 100) {
      const topics = addresses.slice(i, i + 100).map((a) => ethers.zeroPadValue(a, 32));
      const logs = await provider.getLogs({ address: contracts, fromBlock: from, toBlock: to, topics: [TOPIC, null, topics] });
      for (const l of logs) {
        const sym = byAddress.get(l.address.toLowerCase());
        if (!sym || l.topics.length !== 3) continue; // not one of our coins, or an NFT transfer
        list.push({ sym, hash: l.transactionHash, from: ethers.getAddress(ethers.dataSlice(l.topics[1], 12)), to: ethers.getAddress(ethers.dataSlice(l.topics[2], 12)), value: BigInt(l.data) });
      }
    }
  }

  // native BNB: NodeReal Enhanced API nr_getAssetTransfers (plain and contract-sent BNB). Mainnet only.
  async function bnbDeposits(addresses, from, to, list) {
    await inChunks(addresses, 5, async (address) => {
      let pageKey;
      for (let page = 0; page < 20; page++) {
        const res = await provider.send('nr_getAssetTransfers', [{
          category: ['external', 'internal'], fromBlock: hex(from), toBlock: hex(to), toAddress: address,
          order: 'asc', maxCount: '0x3e8', ...(pageKey ? { pageKey } : {}),
        }]);
        for (const t of res.transfers || []) {
          const value = BigInt(t.value || 0);
          if (!(value > 0n) || !t.to || t.to.toLowerCase() !== address.toLowerCase()) continue;
          if (t.receiptsStatus !== undefined && t.receiptsStatus !== null && Number(t.receiptsStatus) === 0) continue; // failed transaction
          list.push({ sym: 'BNB', hash: t.hash, from: ethers.getAddress(t.from), to: ethers.getAddress(t.to), value });
        }
        pageKey = res.pageKey;
        if (!pageKey || !(res.transfers || []).length) break;
      }
    });
  }

  // one credit per (transaction, receiver, coin). USDT keeps the older "hash:receiver" key so nothing is credited twice after an upgrade.
  function group(list) {
    const m = new Map();
    for (const t of list) {
      const k = t.hash.toLowerCase() + ':' + t.to.toLowerCase() + (t.sym === 'USDT' ? '' : ':' + t.sym);
      if (m.has(k)) m.get(k).value += t.value; else m.set(k, { ...t, key: k });
    }
    return [...m.values()].map((t) => ({ key: t.key, coin: t.sym, hash: t.hash, from: t.from, to: t.to, amount: toNumber(t.sym, t.value) }));
  }

  async function deposits(addresses, cursor) {
    const safe = (await provider.getBlockNumber()) - confirmations;
    if (!cursor) return { list: [], cursor: safe };
    const to = Math.min(safe, cursor + 2000);
    if (to <= cursor || !addresses.length) return { list: [], cursor: Math.max(cursor, to) };
    const list = [];
    await tokenDeposits(addresses, cursor + 1, to, list);
    if (chainId === 56) await bnbDeposits(addresses, cursor + 1, to, list);
    return { list: group(list), cursor: to };
  }

  return {
    symbols, confirmations,
    async check() {
      const actual = Number(BigInt(await provider.send('eth_chainId', [])));
      if (actual !== chainId) throw new Error(`RPC is chain ${actual}, CHAIN_ID is ${chainId}`);
      for (const [sym, t] of Object.entries(tokens)) {
        const d = Number(await t.contract.decimals().catch(() => { throw new Error(`${sym}: no BEP20 contract at ${t.address}`); }));
        if (d !== t.decimals) throw new Error(`${sym} has ${d} decimals on chain, expected ${t.decimals}`);
      }
    },
    createMnemonic: () => ethers.Wallet.createRandom().mnemonic.phrase,
    addressOf: (phrase) => wallet(phrase).address, // throws on an invalid phrase
    isAddress: (a) => ethers.isAddress(a),
    balance: async (sym, a) => (sym === 'BNB' ? Number(ethers.formatEther(await provider.getBalance(a))) : toNumber(sym, await bySym(sym).contract.balanceOf(a))),
    // BNB needed for one transfer, with head room
    gasNeeded: async () => Number(ethers.formatEther((await gasPrice()) * 100000n)),
    signTransfer: (phrase, sym, to, amount) => (sym === 'BNB'
      ? sign(phrase, { to, value: ethers.parseEther(amount.toFixed(8)) })
      : sign(phrase, { to: bySym(sym).address, data: bySym(sym).contract.interface.encodeFunctionData('transfer', [to, units(sym, amount)]), value: 0n })),
    async broadcast(raw) { await provider.broadcastTransaction(raw); },
    async receipt(hash) {
      const r = await provider.getTransactionReceipt(hash);
      if (!r) return null;
      return { ok: r.status === 1, confirmations: await r.confirmations() };
    },
    nonceMined: (a) => provider.getTransactionCount(a, 'latest'),
    deposits,
  };
}
export { createChain, MAINNET_TOKENS };
