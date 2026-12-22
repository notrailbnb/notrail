// Local unit tests for NotrailRouter with mock venues (no network). Run: npm test
const { expect } = require("chai");
const { ethers } = require("hardhat");
const { loadFixture } = require("@nomicfoundation/hardhat-toolbox/network-helpers");

const E = ethers.parseEther;
const V = { Four: 0, Flap: 1, V2: 2 };
const bal = (a) => ethers.provider.getBalance(a.address || a.target || a);

async function deploy() {
  const [owner, treasury, bag, other, to] = await ethers.getSigners();
  const T = await ethers.getContractFactory("MockToken");
  const wbnb = await T.deploy("WBNB");
  const token = await T.deploy("MEME");
  const four = await (await ethers.getContractFactory("MockFourTM")).deploy();
  const flap = await (await ethers.getContractFactory("MockFlapPortal")).deploy();
  const v2 = await (await ethers.getContractFactory("MockV2Router")).deploy(await wbnb.getAddress());
  for (const v of [four, flap, v2]) await owner.sendTransaction({ to: await v.getAddress(), value: E("100") }); // venue BNB liquidity
  const R = await ethers.getContractFactory("NotrailRouter");
  const router = await R.deploy(owner.address, treasury.address, 30, await four.getAddress(), await flap.getAddress(), await v2.getAddress());
  return { owner, treasury, bag, other, to, wbnb, token, four, flap, v2, router, R };
}

describe("NotrailRouter (unit, mock venues)", function () {
  describe("constructor", function () {
    it("stores venues, WBNB from the Pancake router, owner, treasury, fee", async function () {
      const { router, owner, treasury, four, flap, v2, wbnb } = await loadFixture(deploy);
      expect(await router.owner()).to.equal(owner.address);
      expect(await router.treasury()).to.equal(treasury.address);
      expect(await router.feeBps()).to.equal(30n);
      expect(await router.MAX_FEE_BPS()).to.equal(100n);
      expect(await router.fourTokenManager()).to.equal(await four.getAddress());
      expect(await router.flapPortal()).to.equal(await flap.getAddress());
      expect(await router.pancakeV2Router()).to.equal(await v2.getAddress());
      expect(await router.wbnb()).to.equal(await wbnb.getAddress());
      expect(await router.buysPaused()).to.equal(false);
    });
    it("rejects a fee above the cap and zero addresses", async function () {
      const { R, owner, treasury, four, flap, v2 } = await loadFixture(deploy);
      const a = [await four.getAddress(), await flap.getAddress(), await v2.getAddress()];
      await expect(R.deploy(owner.address, treasury.address, 101, ...a)).to.be.revertedWithCustomError(R, "FeeTooHigh");
      await expect(R.deploy(owner.address, ethers.ZeroAddress, 30, ...a)).to.be.revertedWithCustomError(R, "ZeroAddress");
      await expect(R.deploy(owner.address, treasury.address, 30, ethers.ZeroAddress, a[1], a[2])).to.be.revertedWithCustomError(R, "ZeroAddress");
      await expect(R.deploy(ethers.ZeroAddress, treasury.address, 30, ...a)).to.be.revertedWithCustomError(R, "OwnableInvalidOwner");
      expect(await (await R.deploy(owner.address, treasury.address, 100, ...a)).feeBps()).to.equal(100n);
    });
  });

  describe("buy", function () {
    for (const [name, venue] of Object.entries(V)) {
      it(`${name}: takes 0.30 % to the treasury, buys with the rest, tokens to msg.sender, router keeps nothing`, async function () {
        const { router, token, bag, treasury } = await loadFixture(deploy);
        const value = E("1");
        const fee = (value * 30n) / 10_000n;
        const t0 = await bal(treasury);
        await expect(router.connect(bag).buy(venue, token, 1, { value }))
          .to.emit(router, "Bought")
          .withArgs(venue, await token.getAddress(), value - fee, (value - fee) * 1000n, fee);
        expect((await bal(treasury)) - t0).to.equal(fee);
        expect(await token.balanceOf(bag.address)).to.equal((value - fee) * 1000n);
        expect(await bal(router)).to.equal(0n);
        expect(await token.balanceOf(router)).to.equal(0n);
      });
    }
    it("buyFor delivers to an explicit recipient", async function () {
      const { router, token, bag, to } = await loadFixture(deploy);
      await router.connect(bag).buyFor(V.Flap, token, 1, to.address, { value: E("1") });
      expect(await token.balanceOf(to.address)).to.equal(E("0.997") * 1000n);
      expect(await token.balanceOf(bag.address)).to.equal(0n);
    });
    it("enforces minOut on what the recipient actually receives (transfer tax counts)", async function () {
      const { router, token, bag } = await loadFixture(deploy);
      await token.setTax(500); // 5 % on the router → bag hop (flap path)
      const net = E("0.997") * 1000n;
      await expect(router.connect(bag).buy(V.Flap, token, net, { value: E("1") })).to.be.revertedWithCustomError(router, "TooLittleReceived");
      await router.connect(bag).buy(V.Flap, token, (net * 95n) / 100n, { value: E("1") });
      expect(await token.balanceOf(bag.address)).to.equal((net * 95n) / 100n);
    });
    it("venue slippage checks also apply (four.meme Slippage)", async function () {
      const { router, token, bag } = await loadFixture(deploy);
      await expect(router.connect(bag).buy(V.Four, token, E("10000"), { value: E("1") })).to.be.revertedWith("Slippage");
    });
    it("refunds BNB the venue hands back to the payer and scales the fee down to what was spent", async function () {
      const { router, token, bag, to, treasury, four } = await loadFixture(deploy);
      const value = E("1");
      const fee = (value * 30n) / 10_000n;
      const net = value - fee;
      const refund = E("0.5");
      await four.setRefund(refund);
      const spent = net - refund;
      const feeAdj = (fee * spent) / net;
      const t0 = await bal(treasury);
      const b0 = await bal(bag);
      const rc = await (await router.connect(bag).buyFor(V.Four, token, 1, to.address, { value })).wait();
      expect((await bal(treasury)) - t0).to.equal(feeAdj);
      expect(b0 - (await bal(bag)) - rc.gasUsed * rc.gasPrice).to.equal(spent + feeAdj);
      expect(await bal(router)).to.equal(0n);
      await expect(rc).to.emit(router, "Bought").withArgs(V.Four, await token.getAddress(), spent, spent * 1000n, feeAdj);
    });
    it("rejects zero value, zero/self recipient, zero/WBNB/non-contract token", async function () {
      const { router, token, bag, wbnb, other } = await loadFixture(deploy);
      await expect(router.connect(bag).buy(V.V2, token, 0)).to.be.revertedWithCustomError(router, "ZeroAmount");
      await expect(router.connect(bag).buyFor(V.V2, token, 0, ethers.ZeroAddress, { value: 1n })).to.be.revertedWithCustomError(router, "BadRecipient");
      await expect(router.connect(bag).buyFor(V.V2, token, 0, router, { value: 1n })).to.be.revertedWithCustomError(router, "BadRecipient");
      await expect(router.connect(bag).buy(V.V2, ethers.ZeroAddress, 0, { value: 1n })).to.be.revertedWithCustomError(router, "BadToken");
      await expect(router.connect(bag).buy(V.V2, wbnb, 0, { value: 1n })).to.be.revertedWithCustomError(router, "BadToken");
      await expect(router.connect(bag).buy(V.V2, other.address, 0, { value: 1n })).to.be.revertedWithCustomError(router, "BadToken");
    });
    it("zero fee: everything goes to the venue, treasury gets nothing", async function () {
      const { router, owner, token, bag, treasury } = await loadFixture(deploy);
      await router.connect(owner).setFeeBps(0);
      const t0 = await bal(treasury);
      await router.connect(bag).buy(V.V2, token, 1, { value: E("1") });
      expect(await bal(treasury)).to.equal(t0);
      expect(await token.balanceOf(bag.address)).to.equal(E("1000"));
    });
  });

  async function holding(venue = V.Flap) {
    const f = await loadFixture(deploy);
    await f.router.connect(f.bag).buy(venue, f.token, 1, { value: E("1") });
    f.held = await f.token.balanceOf(f.bag.address);
    await f.token.connect(f.bag).approve(f.router, ethers.MaxUint256);
    return f;
  }

  describe("sell", function () {
    for (const [name, venue] of Object.entries(V)) {
      it(`${name}: pulls tokens, sells, fee to treasury, BNB to \`to\`, router keeps nothing, approval reset`, async function () {
        const { router, token, bag, to, treasury, held, four, flap, v2 } = await holding(venue);
        const gross = held / 1000n;
        const fee = (gross * 30n) / 10_000n;
        const t0 = await bal(treasury);
        const r0 = await bal(to);
        await expect(router.connect(bag).sell(venue, token, held, gross - fee, to.address))
          .to.emit(router, "Sold")
          .withArgs(venue, await token.getAddress(), held, gross - fee, fee);
        expect((await bal(to)) - r0).to.equal(gross - fee);
        expect((await bal(treasury)) - t0).to.equal(fee);
        expect(await token.balanceOf(bag.address)).to.equal(0n);
        expect(await token.balanceOf(router)).to.equal(0n);
        expect(await bal(router)).to.equal(0n);
        const spender = [four, flap, v2][venue];
        expect(await token.allowance(router, spender)).to.equal(0n);
      });
    }
    it("minOut is checked after the fee", async function () {
      const { router, token, bag, to, held } = await holding();
      const gross = held / 1000n;
      const fee = (gross * 30n) / 10_000n;
      await expect(router.connect(bag).sell(V.Flap, token, held, gross - fee + 1n, to.address)).to.be.revertedWithCustomError(router, "TooLittleReceived");
    });
    it("taxed token: sells what actually arrived (tax hits bag→router and router→pair)", async function () {
      const { router, token, bag, to, held } = await holding(V.V2);
      await token.setTax(1000); // 10 % on every transfer
      const arrived = held - held / 10n; // at the router
      const atPair = arrived - arrived / 10n; // at the venue
      const gross = atPair / 1000n;
      const fee = (gross * 30n) / 10_000n;
      await expect(router.connect(bag).sell(V.V2, token, held, 0, to.address)).to.emit(router, "Sold").withArgs(V.V2, await token.getAddress(), arrived, gross - fee, fee);
      expect(await token.balanceOf(router)).to.equal(0n);
    });
    it("a venue that takes only part of the tokens: the rest goes back to the seller", async function () {
      const { router, token, bag, to, held, flap } = await holding();
      await flap.setTakeBps(6000);
      const taken = (held * 6000n) / 10_000n;
      await expect(router.connect(bag).sell(V.Flap, token, held, 0, to.address)).to.emit(router, "Sold").withArgs(V.Flap, await token.getAddress(), taken, taken / 1000n - ((taken / 1000n) * 30n) / 10_000n, ((taken / 1000n) * 30n) / 10_000n);
      expect(await token.balanceOf(bag.address)).to.equal(held - taken);
      expect(await token.balanceOf(router)).to.equal(0n);
      expect(await token.allowance(router, flap)).to.equal(0n);
    });
    it("without approval the sell reverts", async function () {
      const { router, token, bag, to } = await loadFixture(deploy);
      await router.connect(bag).buy(V.Flap, token, 1, { value: E("1") });
      await expect(router.connect(bag).sell(V.Flap, token, 1000n, 0, to.address)).to.be.revertedWithCustomError(token, "ERC20InsufficientAllowance");
    });
    it("rejects zero amount and zero/self recipient", async function () {
      const { router, token, bag } = await holding();
      await expect(router.connect(bag).sell(V.Flap, token, 0, 0, bag.address)).to.be.revertedWithCustomError(router, "ZeroAmount");
      await expect(router.connect(bag).sell(V.Flap, token, 1000, 0, ethers.ZeroAddress)).to.be.revertedWithCustomError(router, "BadRecipient");
      await expect(router.connect(bag).sell(V.Flap, token, 1000, 0, router)).to.be.revertedWithCustomError(router, "BadRecipient");
    });
    it("a recipient that refuses BNB makes the sell revert (nothing is lost)", async function () {
      const { router, token, bag } = await loadFixture(deploy);
      const rr = await (await ethers.getContractFactory("RejectingRecipient")).deploy();
      await router.connect(bag).buyFor(V.Four, token, 1, rr, { value: E("1") });
      await expect(rr.approveAndSell(router, token, 1000n * 1000n)).to.be.revertedWithCustomError(router, "BnbTransferFailed");
    });
    it("sellWithPermit: one transaction, no prior approve; a front-run permit does not block it", async function () {
      const { router, token, bag, to } = await loadFixture(deploy);
      await router.connect(bag).buy(V.Flap, token, 1, { value: E("1") });
      const amt = await token.balanceOf(bag.address);
      const { chainId } = await ethers.provider.getNetwork();
      const deadline = (await ethers.provider.getBlock("latest")).timestamp + 3600;
      const sig = ethers.Signature.from(
        await bag.signTypedData(
          { name: "MEME", version: "1", chainId, verifyingContract: await token.getAddress() },
          { Permit: [{ name: "owner", type: "address" }, { name: "spender", type: "address" }, { name: "value", type: "uint256" }, { name: "nonce", type: "uint256" }, { name: "deadline", type: "uint256" }] },
          { owner: bag.address, spender: await router.getAddress(), value: amt, nonce: 0, deadline }
        )
      );
      // somebody submits the permit first: the router's try/catch swallows the duplicate and the sell still works
      await token.permit(bag.address, router, amt, deadline, sig.v, sig.r, sig.s);
      const r0 = await bal(to);
      await router.connect(bag).sellWithPermit(V.Flap, token, amt, 1, to.address, deadline, sig.v, sig.r, sig.s);
      expect(await bal(to)).to.be.gt(r0);
      expect(await token.balanceOf(bag.address)).to.equal(0n);
    });
  });

  describe("pause semantics", function () {
    it("owner pauses buys; sells keep working on every venue; unpause restores buys", async function () {
      const f = await loadFixture(deploy);
      for (const v of Object.values(V)) await f.router.connect(f.bag).buy(v, f.token, 1, { value: E("1") });
      await f.token.connect(f.bag).approve(f.router, ethers.MaxUint256);
      await expect(f.router.connect(f.owner).setBuysPaused(true)).to.emit(f.router, "BuysPaused").withArgs(true);
      for (const v of Object.values(V)) {
        await expect(f.router.connect(f.bag).buy(v, f.token, 1, { value: E("1") })).to.be.revertedWithCustomError(f.router, "BuysArePaused");
        await expect(f.router.connect(f.bag).buyFor(v, f.token, 1, f.to.address, { value: E("1") })).to.be.revertedWithCustomError(f.router, "BuysArePaused");
        await f.router.connect(f.bag).sell(v, f.token, E("100"), 1, f.to.address);
      }
      await f.router.connect(f.owner).setBuysPaused(false);
      await f.router.connect(f.bag).buy(V.Four, f.token, 1, { value: E("1") });
    });
    it("a treasury that rejects BNB cannot block sells (fee is waived) or buys (fee refunded)", async function () {
      const f = await holding();
      const rt = await (await ethers.getContractFactory("RejectingTreasury")).deploy();
      await f.router.connect(f.owner).setTreasury(rt);
      const gross = f.held / 1000n;
      const r0 = await bal(f.to);
      await expect(f.router.connect(f.bag).sell(V.Flap, f.token, f.held, gross, f.to.address)).to.emit(f.router, "Sold").withArgs(V.Flap, await f.token.getAddress(), f.held, gross, 0);
      expect((await bal(f.to)) - r0).to.equal(gross);
      const b0 = await bal(f.bag);
      const rc = await (await f.router.connect(f.bag).buy(V.V2, f.token, 1, { value: E("1") })).wait();
      expect(b0 - (await bal(f.bag)) - rc.gasUsed * rc.gasPrice).to.equal(E("0.997")); // fee came back
      expect(await bal(f.router)).to.equal(0n);
    });
    it("a gas-burning treasury is capped (FEE_GAS) and cannot block sells", async function () {
      const f = await holding();
      const gt = await (await ethers.getContractFactory("GasBurningTreasury")).deploy();
      await f.router.connect(f.owner).setTreasury(gt);
      const rc = await (await f.router.connect(f.bag).sell(V.Flap, f.token, f.held, 1, f.to.address)).wait();
      expect(rc.gasUsed).to.be.lt(400_000n);
    });
  });

  describe("access control", function () {
    it("only the owner can set fee / treasury / pause", async function () {
      const { router, other } = await loadFixture(deploy);
      await expect(router.connect(other).setFeeBps(10)).to.be.revertedWithCustomError(router, "OwnableUnauthorizedAccount");
      await expect(router.connect(other).setTreasury(other.address)).to.be.revertedWithCustomError(router, "OwnableUnauthorizedAccount");
      await expect(router.connect(other).setBuysPaused(true)).to.be.revertedWithCustomError(router, "OwnableUnauthorizedAccount");
      await expect(router.connect(other).transferOwnership(other.address)).to.be.revertedWithCustomError(router, "OwnableUnauthorizedAccount");
    });
    it("fee is capped at MAX_FEE_BPS = 100", async function () {
      const { router, owner } = await loadFixture(deploy);
      await expect(router.connect(owner).setFeeBps(101)).to.be.revertedWithCustomError(router, "FeeTooHigh");
      await expect(router.connect(owner).setFeeBps(100)).to.emit(router, "FeeBpsChanged").withArgs(100);
      expect(await router.feeBps()).to.equal(100n);
    });
    it("treasury cannot be zero; change emits", async function () {
      const { router, owner, other } = await loadFixture(deploy);
      await expect(router.connect(owner).setTreasury(ethers.ZeroAddress)).to.be.revertedWithCustomError(router, "ZeroAddress");
      await expect(router.connect(owner).setTreasury(other.address)).to.emit(router, "TreasuryChanged").withArgs(other.address);
    });
    it("ownership moves in two steps", async function () {
      const { router, owner, other } = await loadFixture(deploy);
      await router.connect(owner).transferOwnership(other.address);
      expect(await router.owner()).to.equal(owner.address);
      expect(await router.pendingOwner()).to.equal(other.address);
      await router.connect(other).acceptOwnership();
      expect(await router.owner()).to.equal(other.address);
      await expect(router.connect(owner).setFeeBps(0)).to.be.revertedWithCustomError(router, "OwnableUnauthorizedAccount");
    });
  });

  describe("safety", function () {
    it("plain BNB sends are refused (no deposits, no custody)", async function () {
      const { router, other } = await loadFixture(deploy);
      await expect(other.sendTransaction({ to: router, value: 1n })).to.be.revertedWithCustomError(router, "UnexpectedSender");
    });
    it("re-entering sell from a token hook during a buy reverts", async function () {
      const { router, token, bag } = await loadFixture(deploy);
      await token.setReenter(router, 1);
      await expect(router.connect(bag).buy(V.Four, token, 1, { value: E("1") })).to.be.revertedWithCustomError(router, "ReentrancyGuardReentrantCall");
    });
    it("re-entering buy from a token hook during a sell reverts", async function () {
      const { router, token, bag, to } = await holding();
      await token.setReenter(router, 2);
      await expect(router.connect(bag).sell(V.Flap, token, 1000n, 0, to.address)).to.be.revertedWithCustomError(router, "ReentrancyGuardReentrantCall");
    });
    it("has no function that can move a user's tokens or the router's BNB other than buy/sell", async function () {
      const { router } = await loadFixture(deploy);
      const names = router.interface.fragments.filter((f) => f.type === "function" && !["view", "pure"].includes(f.stateMutability)).map((f) => f.name).sort();
      expect(names).to.deep.equal(["acceptOwnership", "buy", "buyFor", "renounceOwnership", "sell", "sellWithPermit", "setBuysPaused", "setFeeBps", "setTreasury", "transferOwnership"]);
    });
  });
});
