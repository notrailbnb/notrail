// BSC MAINNET FORK test (chainId 56). Run:  npm run test:fork   (= npx hardhat test test-fork/router.fork.js)
// Optional: BSC_FORK_RPC=<rpc> BSC_FORK_BLOCK=<n>, and FOUR_TOKEN / FLAP_TOKEN / FLAP_TAX_TOKEN / V2_TOKEN / V2_TAX_TOKEN to pin coins.
// Nothing is broadcast: hardhat forks the chain locally; bags are fresh random wallets funded with hardhat_setBalance.
//
// What it proves, per venue, with REAL four.meme / flap.sh / PancakeSwap state:
//   a fresh EOA ("bag") calls NotrailRouter.buy once → tokens land in the bag, fee lands in the treasury, router keeps nothing;
//   the bag approves + calls sell(…, to) once → BNB (minus fee) lands at `to`, fee in the treasury, router keeps nothing.
// Gas per step is printed and collected into a table at the end (README "how much BNB a bag needs").
const { expect } = require("chai");
const { ethers, network } = require("hardhat");
const { BSC, ROLES } = require("../scripts/lib/bsc");

const E = ethers.parseEther;
const fmt = (w) => ethers.formatEther(w);
const VENUE = { FourMeme: 0, Flap: 1, PancakeV2: 2 };
const LIVE_RPC = process.env.BSC_LOGS_RPC || process.env.BSC_FORK_RPC || "https://bsc-rpc.publicnode.com";
// a four.meme coin that graduated to PancakeSwap V2 (LiquidityAdded at block 140798769), used when no fresher one is found
const FOUR_GRADUATED_FALLBACK = "0x610ff73ca3e9348ba45ae9f26eaa173b178effff";

const ERC20 = [
  "function balanceOf(address) view returns (uint256)",
  "function approve(address,uint256) returns (bool)",
  "function allowance(address,address) view returns (uint256)",
  "function symbol() view returns (string)",
];
const HELPER = [
  "function getTokenInfo(address) view returns (uint256 version,address tokenManager,address quote,uint256 lastPrice,uint256 tradingFeeRate,uint256 minTradingFee,uint256 launchTime,uint256 offers,uint256 maxOffers,uint256 funds,uint256 maxFunds,bool liquidityAdded)",
];
const PORTAL = ["function getTokenV8(address) view returns (uint256[18])"];
const HELPER_TRADE = [
  "function buyWithEth(uint256 origin,address token,address to,uint256 funds,uint256 minAmount) payable",
  "function sellForEth(uint256 origin,address token,uint256 amount,uint256 minFunds,uint256 feeRate,address feeRecipient)",
];
const FOUR_TM = ["function buyTokenAMAP(address token,uint256 funds,uint256 minAmount) payable", "function sellToken(address token,uint256 amount)"];
const V2F = ["function getPair(address,address) view returns (address)"];
const PAIR = ["function getReserves() view returns (uint112,uint112,uint32)", "function token0() view returns (address)"];
const V2R = ["function WETH() view returns (address)", "function factory() view returns (address)"];

const topic = (s) => ethers.id(s);
const GAS = []; // rows for the summary table

async function discover(live) {
  const head = (await live.getBlockNumber()) - 5; // load-balanced RPCs: stay a few blocks behind the head
  const span = 4000;
  const helper = new ethers.Contract(BSC.FOUR_HELPER3, HELPER, live);
  const portal = new ethers.Contract(BSC.FLAP_PORTAL, PORTAL, live);
  const v2f = new ethers.Contract(BSC.PANCAKE_V2_FACTORY, V2F, live);
  const out = {};

  // publicnode only serves ~8k blocks of logs without a token: shrink the window instead of failing
  const getLogs = live.getLogs.bind(live);
  live.getLogs = async (f) => {
    for (;;) {
      try { return await getLogs(f); } catch (e) {
        if (f.toBlock - f.fromBlock < 500) throw e;
        f = { ...f, fromBlock: f.toBlock - Math.floor((f.toBlock - f.fromBlock) / 2) };
      }
    }
  };
  const count = (logs, pick) => {
    const c = {};
    for (const l of logs) c[pick(l)] = (c[pick(l)] || 0) + 1;
    return Object.entries(c).sort((a, b) => b[1] - a[1]).map((x) => x[0]);
  };

  // four.meme: busiest BNB-quoted coin still on its curve, not close to graduating
  if (process.env.FOUR_TOKEN) out.four = process.env.FOUR_TOKEN;
  else {
    const logs = await live.getLogs({ address: BSC.FOUR_TOKEN_MANAGER, topics: [topic("TokenPurchase(address,address,uint256,uint256,uint256,uint256,uint256,uint256)")], fromBlock: head - span, toBlock: head });
    for (const tok of count(logs, (l) => "0x" + l.data.slice(26, 66))) {
      const i = await helper.getTokenInfo(tok);
      if (i.quote === ethers.ZeroAddress && !i.liquidityAdded && i.funds * 10n < i.maxFunds * 8n && i.funds > E("0.3")) { out.four = tok; break; }
    }
  }
  // four.meme coin quoted in USDT (not BNB): the router's four.meme venue cannot buy it; the bag trades it via Helper3 directly
  if (process.env.FOUR_USDT_TOKEN) out.fourUsdt = process.env.FOUR_USDT_TOKEN;
  else {
    const logs = await live.getLogs({ address: BSC.FOUR_TOKEN_MANAGER, topics: [topic("TokenPurchase(address,address,uint256,uint256,uint256,uint256,uint256,uint256)")], fromBlock: head - 2 * span, toBlock: head });
    for (const tok of count(logs, (l) => "0x" + l.data.slice(26, 66))) {
      const i = await helper.getTokenInfo(tok);
      if (i.quote.toLowerCase() === BSC.USDT.toLowerCase() && !i.liquidityAdded && i.funds * 10n < i.maxFunds * 8n) { out.fourUsdt = tok; break; }
    }
  }
  // flap: busiest BNB-quoted curve coin; plus one with a buy/sell tax if the first has none
  const flapLogs = await live.getLogs({ address: BSC.FLAP_PORTAL, topics: [topic("TokenBought(uint256,address,address,uint256,uint256,uint256,uint256)")], fromBlock: head - span, toBlock: head });
  const flapRanked = count(flapLogs, (l) => "0x" + l.data.slice(90, 130));
  for (const tok of flapRanked) {
    const s = await portal.getTokenV8(tok);
    if (s[0] !== 1n || s[9] !== 0n || s[15] > E("0.85") || s[1] < E("0.5")) continue;
    if (!out.flap && s[12] === 0n && s[13] === 0n) out.flap = tok;
    if (!out.flapTax && (s[12] > 0n || s[13] > 0n)) out.flapTax = tok;
    if (out.flap && out.flapTax) break;
  }
  if (process.env.FLAP_TOKEN) out.flap = process.env.FLAP_TOKEN;
  if (process.env.FLAP_TAX_TOKEN) out.flapTax = process.env.FLAP_TAX_TOKEN;

  // PancakeSwap V2: a graduated coin with a real WBNB pair. Graduated flap coins carry their tax onto the DEX (fee-on-transfer).
  const deepPair = async (tok) => {
    const pair = await v2f.getPair(tok, BSC.WBNB);
    if (pair === ethers.ZeroAddress) return false;
    const p = new ethers.Contract(pair, PAIR, live);
    const [r0, r1] = await p.getReserves();
    const wbnbRes = (await p.token0()).toLowerCase() === BSC.WBNB.toLowerCase() ? r0 : r1;
    return wbnbRes > E("2");
  };
  if (process.env.V2_TOKEN) out.v2 = process.env.V2_TOKEN;
  else if (await deepPair(FOUR_GRADUATED_FALLBACK)) out.v2 = FOUR_GRADUATED_FALLBACK;
  if (process.env.V2_TAX_TOKEN) out.v2Tax = process.env.V2_TAX_TOKEN;
  else {
    const l = await live.getLogs({ address: BSC.FLAP_PORTAL, topics: [topic("LaunchedToDEX(address,address,uint256,uint256)")], fromBlock: head - 8000, toBlock: head });
    for (const x of l.reverse()) {
      const tok = "0x" + x.data.slice(26, 66);
      const s = await portal.getTokenV8(tok);
      if (s[9] === 0n && (s[12] > 0n || s[13] > 0n) && (await deepPair(tok))) { out.v2Tax = tok; break; }
    }
  }
  return out;
}

describe("BSC fork: NotrailRouter against live four.meme / flap.sh / PancakeSwap V2", function () {
  this.timeout(1_800_000);
  let router, routerAddr, coins, gasPrice;
  const treasury = ROLES.treasury;

  async function freshBag(bnb = "1") {
    const w = ethers.Wallet.createRandom().connect(ethers.provider);
    await network.provider.send("hardhat_setBalance", [w.address, ethers.toQuantity(E(bnb))]);
    return w;
  }
  const bal = (a) => ethers.provider.getBalance(a);

  /** one buy + approve + sell round trip from a fresh bag; returns gas numbers */
  async function roundTrip(label, venue, token, buyBnb = "0.05") {
    const bag = await freshBag();
    const t = new ethers.Contract(token, ERC20, bag);
    const sym = await t.symbol().catch(() => "?");
    const value = E(buyBnb);
    const fee = (value * 30n) / 10_000n;

    // BUY
    const tr0 = await bal(treasury);
    const rcB = await (await router.connect(bag).buy(venue, token, 1n, { value })).wait();
    const ev = rcB.logs.map((l) => { try { return router.interface.parseLog(l); } catch { return null; } }).find((x) => x && x.name === "Bought");
    const got = await t.balanceOf(bag.address);
    const feePaid = (await bal(treasury)) - tr0;
    expect(got).to.be.gt(0n);
    expect(ev.args.tokensOut).to.equal(got);
    expect(feePaid).to.equal(ev.args.fee);
    expect(feePaid).to.be.lte(fee).and.gte(fee - 1n); // fee shrinks only by a venue's rounding refund
    expect(await bal(routerAddr)).to.equal(0n);
    expect(await t.balanceOf(routerAddr)).to.equal(0n);

    // APPROVE + SELL everything to a separate address (stands in for a NEAR Intents deposit address)
    const to = ethers.Wallet.createRandom().address;
    const rcA = await (await t.approve(routerAddr, got)).wait();
    const tr1 = await bal(treasury);
    const rcS = await (await router.connect(bag).sell(venue, token, got, 1n, to)).wait();
    const evS = rcS.logs.map((l) => { try { return router.interface.parseLog(l); } catch { return null; } }).find((x) => x && x.name === "Sold");
    const out = await bal(to);
    const sellFee = (await bal(treasury)) - tr1;
    expect(out).to.be.gt(0n);
    expect(evS.args.bnbOut).to.equal(out);
    expect(sellFee).to.equal(evS.args.fee);
    expect(sellFee).to.equal(((out + sellFee) * 30n) / 10_000n);
    expect(await t.balanceOf(bag.address)).to.equal(0n);
    expect(await bal(routerAddr)).to.equal(0n);
    expect(await t.balanceOf(routerAddr)).to.equal(0n);
    expect(await t.allowance(routerAddr, venue === 0 ? BSC.FOUR_TOKEN_MANAGER : venue === 1 ? BSC.FLAP_PORTAL : BSC.PANCAKE_V2_ROUTER)).to.equal(0n);

    const row = { label, token, sym, buy: rcB.gasUsed, approve: rcA.gasUsed, sell: rcS.gasUsed, bnbIn: value, bnbBack: out, fees: feePaid + sellFee };
    GAS.push(row);
    console.log(`      ${label} $${sym} ${token}: buy ${fmt(value)} → ${ethers.formatUnits(got, 18)} tokens (fee ${fmt(feePaid)}), sell → ${fmt(out)} BNB to recipient (fee ${fmt(sellFee)}); gas buy ${rcB.gasUsed} / approve ${rcA.gasUsed} / sell ${rcS.gasUsed}`);
    return row;
  }

  before(async function () {
    const net = await ethers.provider.getNetwork();
    if (net.chainId !== 56n) this.skip();
    // eth_call AT the fork block is "historical" for hardhat and needs a hardfork table it does not have for BSC;
    // one local block on top makes every later call/tx run on local state.
    await network.provider.send("hardhat_mine", ["0x1"]);
    const blk = await ethers.provider.getBlock("latest");
    GAS.forkBlock = blk.number - 1;
    console.log(`      fork block ${blk.number} (${new Date(Number(blk.timestamp) * 1000).toISOString()})`);
    const live = new ethers.JsonRpcProvider(LIVE_RPC, 56, { staticNetwork: true });
    gasPrice = (await live.getFeeData()).gasPrice;
    coins = await discover(live);
    live.destroy();
    console.log("      coins", coins);

    const v2r = new ethers.Contract(BSC.PANCAKE_V2_ROUTER, V2R, ethers.provider);
    expect((await v2r.WETH()).toLowerCase()).to.equal(BSC.WBNB.toLowerCase());
    expect((await v2r.factory()).toLowerCase()).to.equal(BSC.PANCAKE_V2_FACTORY.toLowerCase());

    // deploy from the REAL notrail deployer address (impersonated on the fork, no key used) with the real roles
    const depAddr = process.env.NOTRAIL_DEPLOYER || ROLES.deployer;
    await network.provider.request({ method: "hardhat_impersonateAccount", params: [depAddr] });
    await network.provider.send("hardhat_setBalance", [depAddr, ethers.toQuantity(E("1"))]);
    const dep = await ethers.getSigner(depAddr);
    const F = await ethers.getContractFactory("NotrailRouter", dep);
    router = await F.deploy(ROLES.owner, ROLES.treasury, ROLES.feeBps, BSC.FOUR_TOKEN_MANAGER, BSC.FLAP_PORTAL, BSC.PANCAKE_V2_ROUTER);
    const rc = await router.deploymentTransaction().wait();
    routerAddr = await router.getAddress();
    console.log(`      NotrailRouter deployed on the fork at ${routerAddr}, gas ${rc.gasUsed} (≈ ${fmt(rc.gasUsed * gasPrice)} BNB at live ${ethers.formatUnits(gasPrice, "gwei")} gwei)`);
    GAS.deploy = rc.gasUsed;
    expect(await router.owner()).to.equal(ROLES.owner);
    expect(await router.wbnb()).to.equal(ethers.getAddress(BSC.WBNB));
  });

  it("four.meme curve coin: buy (tokens straight to the bag) + sell (router pulls, sells on the curve, pays `to`)", async function () {
    if (!coins.four) this.skip();
    await roundTrip("four.meme curve", VENUE.FourMeme, coins.four);
  });

  it("four.meme: same coin bought directly from an EOA (baseline gas, no router)", async function () {
    if (!coins.four) this.skip();
    const bag = await freshBag();
    const tm = new ethers.Contract(BSC.FOUR_TOKEN_MANAGER, FOUR_TM, bag);
    const t = new ethers.Contract(coins.four, ERC20, bag);
    const rcB = await (await tm.buyTokenAMAP(coins.four, E("0.05"), 0, { value: E("0.05") })).wait();
    const got = await t.balanceOf(bag.address);
    const rcA = await (await t.approve(BSC.FOUR_TOKEN_MANAGER, got)).wait();
    const rcS = await (await tm.sellToken(coins.four, got)).wait();
    GAS.push({ label: "four.meme direct (no router, no fee)", token: coins.four, sym: await t.symbol(), buy: rcB.gasUsed, approve: rcA.gasUsed, sell: rcS.gasUsed });
    console.log(`      direct: buy ${rcB.gasUsed} / approve ${rcA.gasUsed} / sell ${rcS.gasUsed}`);
  });

  it("four.meme USDT-quoted coin: router refuses it (BNB-quoted only); the bag trades it directly through Helper3", async function () {
    if (!coins.fourUsdt) this.skip();
    const bag = await freshBag();
    await expect(router.connect(bag).buy(VENUE.FourMeme, coins.fourUsdt, 1n, { value: E("0.02") })).to.be.reverted;
    const h = new ethers.Contract(BSC.FOUR_HELPER3, HELPER_TRADE, bag);
    const t = new ethers.Contract(coins.fourUsdt, ERC20, bag);
    const rcB = await (await h.buyWithEth(0, coins.fourUsdt, bag.address, E("0.05"), 0, { value: E("0.05") })).wait();
    const got = await t.balanceOf(bag.address);
    expect(got).to.be.gt(0n);
    // Helper3 sells msg.sender's coins through the TokenManager: the approval must go to the TokenManager, not to Helper3
    const rcA = await (await t.approve(BSC.FOUR_TOKEN_MANAGER, got)).wait();
    const b0 = await bal(bag.address);
    const rcS = await (await h.sellForEth(0, coins.fourUsdt, got, 0, 0, ethers.ZeroAddress)).wait();
    const back = (await bal(bag.address)) - b0 + rcS.gasUsed * rcS.gasPrice;
    expect(back).to.be.gt(0n);
    expect(await t.balanceOf(bag.address)).to.equal(0n);
    GAS.push({ label: "four.meme USDT-quoted, direct via Helper3 (no router, no fee)", token: coins.fourUsdt, sym: await t.symbol(), buy: rcB.gasUsed, approve: rcA.gasUsed, sell: rcS.gasUsed });
    console.log(`      Helper3 direct: buy 0.05 BNB → sell back ${fmt(back)} BNB; gas buy ${rcB.gasUsed} / approve ${rcA.gasUsed} / sell ${rcS.gasUsed}`);
  });

  it("flap.sh curve coin (no tax): buy + sell through the Portal", async function () {
    if (!coins.flap) this.skip();
    await roundTrip("flap curve", VENUE.Flap, coins.flap);
  });

  it("flap.sh curve coin WITH buy/sell tax: buy + sell through the Portal", async function () {
    if (!coins.flapTax) this.skip();
    await roundTrip("flap curve (taxed)", VENUE.Flap, coins.flapTax);
  });

  it("PancakeSwap V2 graduated coin (four.meme graduate, plain ERC-20): buy + sell", async function () {
    if (!coins.v2) this.skip();
    await roundTrip("PancakeSwap V2", VENUE.PancakeV2, coins.v2);
  });

  it("PancakeSwap V2 graduated flap coin with a transfer tax (fee-on-transfer path): buy + sell", async function () {
    if (!coins.v2Tax) this.skip();
    await roundTrip("PancakeSwap V2 (tax token)", VENUE.PancakeV2, coins.v2Tax);
  });

  it("slippage guard: buy with an impossible minOut reverts and the bag keeps its BNB", async function () {
    const tok = coins.four || coins.flap;
    const venue = coins.four ? VENUE.FourMeme : VENUE.Flap;
    const bag = await freshBag();
    await expect(router.connect(bag).buy(venue, tok, ethers.MaxUint256 / 2n, { value: E("0.01") })).to.be.reverted;
    expect(await bal(routerAddr)).to.equal(0n);
  });

  it("owner pause blocks buys but a bag can still sell on every venue", async function () {
    const pairs = [[VENUE.FourMeme, coins.four], [VENUE.Flap, coins.flap || coins.flapTax], [VENUE.PancakeV2, coins.v2 || coins.v2Tax]].filter((x) => x[1]);
    const bags = [];
    for (const [v, tok] of pairs) {
      const bag = await freshBag();
      await (await router.connect(bag).buy(v, tok, 1n, { value: E("0.02") })).wait();
      bags.push([v, tok, bag]);
    }
    await network.provider.request({ method: "hardhat_impersonateAccount", params: [ROLES.owner] });
    await network.provider.send("hardhat_setBalance", [ROLES.owner, ethers.toQuantity(E("1"))]);
    const owner = await ethers.getSigner(ROLES.owner);
    await (await router.connect(owner).setBuysPaused(true)).wait();
    try {
      for (const [v, tok, bag] of bags) {
        await expect(router.connect(bag).buy(v, tok, 1n, { value: E("0.01") })).to.be.revertedWithCustomError(router, "BuysArePaused");
        const t = new ethers.Contract(tok, ERC20, bag);
        const amt = await t.balanceOf(bag.address);
        await (await t.approve(routerAddr, amt)).wait();
        const to = ethers.Wallet.createRandom().address;
        await (await router.connect(bag).sell(v, tok, amt, 1n, to)).wait();
        expect(await bal(to)).to.be.gt(0n);
      }
    } finally {
      await (await router.connect(owner).setBuysPaused(false)).wait();
    }
  });

  after(function () {
    if (!GAS.length) return;
    const gp = gasPrice || 0n;
    console.log(`\n      GAS SUMMARY (live gasPrice ${ethers.formatUnits(gp, "gwei")} gwei; deploy ${GAS.deploy} gas ≈ ${fmt((GAS.deploy || 0n) * gp)} BNB)`);
    console.log("      path | buy | approve | sell | total | BNB at live price");
    for (const r of GAS) {
      const tot = r.buy + r.approve + r.sell;
      console.log(`      ${r.label} ($${r.sym}) | ${r.buy} | ${r.approve} | ${r.sell} | ${tot} | ${fmt(tot * gp)}`);
    }
    // machine-readable copy for the web / engine ("how much BNB a bag needs")
    const rep = {
      measuredAt: new Date().toISOString(),
      forkBlock: GAS.forkBlock,
      liveGasPriceGwei: ethers.formatUnits(gp, "gwei"),
      deployGas: String(GAS.deploy || 0n),
      paths: GAS.map((r) => ({ label: r.label, token: r.token, symbol: r.sym, buy: Number(r.buy), approve: Number(r.approve), sell: Number(r.sell) })),
    };
    require("fs").writeFileSync(require("path").join(__dirname, "gas-report.json"), JSON.stringify(rep, null, 2));
    console.log("      wrote test-fork/gas-report.json");
  });
});
