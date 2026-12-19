import { loadFixture, time } from "@nomicfoundation/hardhat-toolbox-viem/network-helpers";
import { expect } from "chai";
import hre from "hardhat";
import { createHash } from "node:crypto";
import { getAddress, parseEther, stringToHex, toHex, zeroAddress, type Address, type Hex } from "viem";

const CODES = 2;
const CODE_ARRIVAL = 0;
const CODE_FINAL = 1;
const ALERT_REPORTED_ABSENT = 1;
const ALERT_LEFT_AREA = 2;
const FEE_BPS = 500n; // 5%
const TOTAL = parseEther("1"); // 1 MON
const CONTRACTOR_SHARE = parseEther("0.5"); // 50%
const W1_SHARE = parseEther("0.32"); // 32%
const W2_SHARE = parseEther("0.18"); // 18%

const feeOf = (amt: bigint) => (amt * FEE_BPS) / 10_000n;
const netOf = (amt: bigint) => amt - feeOf(amt);

function makeCode(stakeholderIdx: number, kind: number, tag = 0): Hex {
  return stringToHex(`S${stakeholderIdx}-K${kind}-T${tag}-SECRET`);
}

function sha256Hex(hexData: Hex): Hex {
  const bytes = Buffer.from(hexData.slice(2), "hex");
  return `0x${createHash("sha256").update(bytes).digest("hex")}` as Hex;
}

function buildCommitments(count: number, tag = 0): Hex[] {
  const out: Hex[] = [];
  for (let i = 0; i < count; i++) {
    for (let k = 0; k < CODES; k++) {
      out.push(sha256Hex(makeCode(i, k, tag)));
    }
  }
  return out;
}

describe("TIK (Monad EVM · Native MON · 5% Fee)", function () {
  async function deployFixture() {
    const [deployer, client, contractor, arbiter, w1, w2, stranger, treasury] = await hre.viem.getWalletClients();
    const publicClient = await hre.viem.getPublicClient();

    const tik = await hre.viem.deployContract("Tik", [treasury.account.address]);

    const now = BigInt(await time.latest());
    const workStart = now;
    const workEnd = now + 800n;
    const deadline = now + 1_200n;
    const presenceAt = workStart + (workEnd - workStart) / 2n;

    function makeTerms(amount = TOTAL, overrides: Record<string, unknown> = {}) {
      return {
        client: client.account.address,
        arbiter: arbiter.account.address,
        totalAmount: amount,
        shares: [
          { account: contractor.account.address, shareBps: 5000 },
          { account: w1.account.address, shareBps: 3200 },
          { account: w2.account.address, shareBps: 1800 },
        ],
        deadline,
        workStart,
        workEnd,
        venueLatE6: 38_709_600,
        venueLngE6: 35_524_500,
        radiusM: 300,
        ...overrides,
      };
    }

    async function balanceOf(address: Address) {
      return publicClient.getBalance({ address });
    }

    async function gasCostOf(hash: Hex) {
      const receipt = await publicClient.waitForTransactionReceipt({ hash });
      return receipt.gasUsed * receipt.effectiveGasPrice;
    }

    async function createApprovedJob(amount = TOTAL) {
      await tik.write.createJob([makeTerms(amount)], { account: contractor.account });
      const jobId = await tik.read.jobCount();
      await tik.write.acceptJob([jobId], { account: w1.account });
      await tik.write.acceptJob([jobId], { account: w2.account });
      return jobId;
    }

    async function createFundedJob(amount = TOTAL) {
      const jobId = await createApprovedJob(amount);
      await tik.write.deposit([jobId], { account: client.account, value: amount });
      await tik.write.setCodes([jobId, buildCommitments(3)], { account: contractor.account });
      return jobId;
    }

    async function escrowAt(address: Hex) {
      return hre.viem.getContractAt("JobEscrow", address);
    }

    return {
      deployer,
      client,
      contractor,
      arbiter,
      w1,
      w2,
      stranger,
      treasury,
      publicClient,
      tik,
      workStart,
      workEnd,
      deadline,
      presenceAt,
      balanceOf,
      gasCostOf,
      makeTerms,
      createApprovedJob,
      createFundedJob,
      escrowAt,
    };
  }

  it("creates one isolated JobEscrow milestone per stakeholder", async () => {
    const f = await loadFixture(deployFixture);
    await f.tik.write.createJob([f.makeTerms()], { account: f.contractor.account });
    const jobId = await f.tik.read.jobCount();
    const job = await f.tik.read.getJob([jobId]);
    const escrow = await f.escrowAt(job.escrow);
    const milestones = await escrow.read.getMilestones();

    expect(milestones.length).to.equal(3);
    expect(getAddress(await escrow.read.controller())).to.equal(getAddress(f.tik.address));
    expect(getAddress(await escrow.read.client())).to.equal(getAddress(f.client.account.address));
    expect(getAddress(await escrow.read.arbiter())).to.equal(getAddress(f.arbiter.account.address));
    expect(getAddress(await escrow.read.feeRecipient())).to.equal(getAddress(f.treasury.account.address));
    expect(await escrow.read.feeBps()).to.equal(500);
    expect(milestones[0].amount).to.equal(CONTRACTOR_SHARE);
    expect(getAddress(milestones[0].receiver)).to.equal(getAddress(f.contractor.account.address));
    expect(milestones[1].amount).to.equal(W1_SHARE);
    expect(getAddress(milestones[1].receiver)).to.equal(getAddress(f.w1.account.address));
    expect(milestones[2].amount).to.equal(W2_SHARE);
    expect(getAddress(milestones[2].receiver)).to.equal(getAddress(f.w2.account.address));
  });

  it("routes 5% platform fee on payouts and lets owner rotate feeRecipient", async () => {
    const f = await loadFixture(deployFixture);
    expect(await f.tik.read.FEE_BPS()).to.equal(500);
    expect(getAddress(await f.tik.read.feeRecipient())).to.equal(getAddress(f.treasury.account.address));

    await expect(
      f.tik.write.setFeeRecipient([f.stranger.account.address], { account: f.stranger.account }),
    ).to.be.rejectedWith("Unauthorized");

    await expect(
      f.tik.write.setFeeRecipient([zeroAddress], { account: f.deployer.account }),
    ).to.be.rejectedWith("InvalidFeeRecipient");

    await f.tik.write.setFeeRecipient([f.stranger.account.address], { account: f.deployer.account });
    expect(getAddress(await f.tik.read.feeRecipient())).to.equal(getAddress(f.stranger.account.address));

    const jobId = await f.createFundedJob();
    const job = await f.tik.read.getJob([jobId]);
    const escrow = await f.escrowAt(job.escrow);
    expect(getAddress(await escrow.read.feeRecipient())).to.equal(getAddress(f.stranger.account.address));

    const newRecipientBefore = await f.balanceOf(f.stranger.account.address);
    await f.tik.write.completeAndSplit([jobId], { account: f.client.account });
    expect((await f.balanceOf(f.stranger.account.address)) - newRecipientBefore).to.equal(feeOf(TOTAL));
  });

  it("anti-fraud: deposit reverts until every worker accepts their own share", async () => {
    const f = await loadFixture(deployFixture);
    await f.tik.write.createJob([f.makeTerms()], { account: f.contractor.account });
    const jobId = await f.tik.read.jobCount();
    const job = await f.tik.read.getJob([jobId]);
    expect(job.status).to.equal(0); // PendingApproval

    await expect(
      f.tik.write.deposit([jobId], { account: f.client.account, value: TOTAL }),
    ).to.be.rejectedWith("NotAllAccepted");

    await f.tik.write.acceptJob([jobId], { account: f.w1.account });
    expect((await f.tik.read.getJob([jobId])).status).to.equal(0);
    await expect(
      f.tik.write.deposit([jobId], { account: f.client.account, value: TOTAL }),
    ).to.be.rejectedWith("NotAllAccepted");

    await f.tik.write.acceptJob([jobId], { account: f.w2.account });
    expect((await f.tik.read.getJob([jobId])).status).to.equal(1); // Approved

    await f.tik.write.deposit([jobId], { account: f.client.account, value: TOTAL });
    expect((await f.tik.read.getJob([jobId])).status).to.equal(2); // Funded
    expect(await f.balanceOf(job.escrow)).to.equal(TOTAL);
    expect(await f.balanceOf(f.tik.address)).to.equal(0n);
  });

  it("deposit reverts with InvalidAmount when msg.value does not match totalAmount", async () => {
    const f = await loadFixture(deployFixture);
    const jobId = await f.createApprovedJob();

    await expect(
      f.tik.write.deposit([jobId], { account: f.client.account, value: TOTAL - 1n }),
    ).to.be.rejectedWith("InvalidAmount");
    await expect(
      f.tik.write.deposit([jobId], { account: f.client.account, value: TOTAL + 1n }),
    ).to.be.rejectedWith("InvalidAmount");
    await expect(
      f.tik.write.deposit([jobId], { account: f.client.account, value: 0n }),
    ).to.be.rejectedWith("InvalidAmount");
  });

  it("stranger cannot accept and contractor cannot accept for workers", async () => {
    const f = await loadFixture(deployFixture);
    await f.tik.write.createJob([f.makeTerms()], { account: f.contractor.account });
    const jobId = await f.tik.read.jobCount();

    await expect(f.tik.write.acceptJob([jobId], { account: f.stranger.account })).to.be.rejectedWith("NotStakeholder");
    await f.tik.write.acceptJob([jobId], { account: f.contractor.account });
    expect((await f.tik.read.getJob([jobId])).status).to.equal(0);
  });

  it("happy path pays everyone atomically in ONE transaction with 5% fee to treasury", async () => {
    const f = await loadFixture(deployFixture);
    const jobId = await f.createFundedJob();
    const job = await f.tik.read.getJob([jobId]);

    expect(await f.balanceOf(job.escrow)).to.equal(TOTAL);
    expect(await f.balanceOf(f.tik.address)).to.equal(0n);

    const contBefore = await f.balanceOf(f.contractor.account.address);
    const w1Before = await f.balanceOf(f.w1.account.address);
    const w2Before = await f.balanceOf(f.w2.account.address);
    const treasuryBefore = await f.balanceOf(f.treasury.account.address);

    await f.tik.write.completeAndSplit([jobId], { account: f.client.account });

    expect((await f.balanceOf(f.contractor.account.address)) - contBefore).to.equal(netOf(CONTRACTOR_SHARE));
    expect((await f.balanceOf(f.w1.account.address)) - w1Before).to.equal(netOf(W1_SHARE));
    expect((await f.balanceOf(f.w2.account.address)) - w2Before).to.equal(netOf(W2_SHARE));
    expect((await f.balanceOf(f.treasury.account.address)) - treasuryBefore).to.equal(feeOf(TOTAL));
    expect(await f.balanceOf(job.escrow)).to.equal(0n);
    expect((await f.tik.read.getJob([jobId])).status).to.equal(3); // Completed
  });

  it("Code 1 proves arrival without moving money and rejects replay", async () => {
    const f = await loadFixture(deployFixture);
    const jobId = await f.createFundedJob();

    const w1Before = await f.balanceOf(f.w1.account.address);
    const hash = await f.tik.write.checkIn([jobId, makeCode(1, CODE_ARRIVAL)], { account: f.w1.account });
    const gas = await f.gasCostOf(hash);
    const w1After = await f.balanceOf(f.w1.account.address);

    const job = await f.tik.read.getJob([jobId]);
    expect(job.stakeholders[1].arrived).to.equal(true);
    expect(job.stakeholders[1].released).to.equal(false);
    expect(job.stakeholders[1].paid).to.equal(0n);
    expect(w1Before - w1After).to.equal(gas);

    await expect(f.tik.write.checkIn([jobId, makeCode(1, CODE_ARRIVAL)], { account: f.w1.account })).to.be.rejectedWith(
      "AlreadyArrived",
    );
  });

  it("End-of-day QR releases net share once (5% fee) and prevents double payment on close", async () => {
    const f = await loadFixture(deployFixture);
    const jobId = await f.createFundedJob();

    await f.tik.write.checkIn([jobId, makeCode(1, CODE_ARRIVAL)], { account: f.w1.account });
    const w1BeforeClaim = await f.balanceOf(f.w1.account.address);
    const treasuryBeforeClaim = await f.balanceOf(f.treasury.account.address);
    const hash = await f.tik.write.claim([jobId, makeCode(1, CODE_FINAL)], { account: f.w1.account });
    const gas = await f.gasCostOf(hash);
    const w1AfterClaim = await f.balanceOf(f.w1.account.address);

    expect(w1AfterClaim - w1BeforeClaim + gas).to.equal(netOf(W1_SHARE));
    expect((await f.balanceOf(f.treasury.account.address)) - treasuryBeforeClaim).to.equal(feeOf(W1_SHARE));

    await expect(f.tik.write.claim([jobId, makeCode(1, CODE_FINAL)], { account: f.w1.account })).to.be.rejectedWith(
      "AlreadyReleased",
    );

    const w1BeforeClose = await f.balanceOf(f.w1.account.address);
    const contBefore = await f.balanceOf(f.contractor.account.address);
    const w2Before = await f.balanceOf(f.w2.account.address);
    const treasuryBeforeClose = await f.balanceOf(f.treasury.account.address);
    await f.tik.write.completeAndSplit([jobId], { account: f.client.account });

    expect(await f.balanceOf(f.w1.account.address)).to.equal(w1BeforeClose);
    expect((await f.balanceOf(f.contractor.account.address)) - contBefore).to.equal(netOf(CONTRACTOR_SHARE));
    expect((await f.balanceOf(f.w2.account.address)) - w2Before).to.equal(netOf(W2_SHARE));
    expect((await f.balanceOf(f.treasury.account.address)) - treasuryBeforeClose).to.equal(
      feeOf(CONTRACTOR_SHARE) + feeOf(W2_SHARE),
    );
  });

  it("End-of-day QR alone also marks worker arrived", async () => {
    const f = await loadFixture(deployFixture);
    const jobId = await f.createFundedJob();

    const w2Before = await f.balanceOf(f.w2.account.address);
    const hash = await f.tik.write.claim([jobId, makeCode(2, CODE_FINAL)], { account: f.w2.account });
    const gas = await f.gasCostOf(hash);
    const w2After = await f.balanceOf(f.w2.account.address);

    const w2 = (await f.tik.read.getJob([jobId])).stakeholders[2];
    expect(w2.arrived).to.equal(true);
    expect(w2.released).to.equal(true);
    expect(w2After - w2Before + gas).to.equal(netOf(W2_SHARE));
  });

  it("rejects wrong, foreign, or swapped codes", async () => {
    const f = await loadFixture(deployFixture);
    const jobId = await f.createFundedJob();

    await expect(f.tik.write.checkIn([jobId, stringToHex("WRONG")], { account: f.w1.account })).to.be.rejectedWith(
      "InvalidCode",
    );
    await expect(
      f.tik.write.checkIn([jobId, makeCode(2, CODE_ARRIVAL)], { account: f.w1.account }),
    ).to.be.rejectedWith("InvalidCode");
    await expect(f.tik.write.checkIn([jobId, makeCode(1, CODE_FINAL)], { account: f.w1.account })).to.be.rejectedWith(
      "InvalidCode",
    );
    await expect(f.tik.write.claim([jobId, makeCode(1, CODE_ARRIVAL)], { account: f.w1.account })).to.be.rejectedWith(
      "InvalidCode",
    );
  });

  it("codes must be set by contractor and support safe rotation without touching paid shares", async () => {
    const f = await loadFixture(deployFixture);
    const jobId = await f.createApprovedJob();
    await f.tik.write.deposit([jobId], { account: f.client.account, value: TOTAL });

    await expect(
      f.tik.write.checkIn([jobId, makeCode(1, CODE_ARRIVAL)], { account: f.w1.account }),
    ).to.be.rejectedWith("CodesNotSet");

    await expect(
      f.tik.write.setCodes([jobId, buildCommitments(3)], { account: f.client.account }),
    ).to.be.rejectedWith("Unauthorized");

    await expect(
      f.tik.write.setCodes([jobId, buildCommitments(3).slice(0, 5)], { account: f.contractor.account }),
    ).to.be.rejectedWith("InvalidCommitments");

    await f.tik.write.setCodes([jobId, buildCommitments(3, 0)], { account: f.contractor.account });
    const w1Before = await f.balanceOf(f.w1.account.address);
    const hash = await f.tik.write.claim([jobId, makeCode(1, CODE_FINAL, 0)], { account: f.w1.account });
    const gas = await f.gasCostOf(hash);
    const w1After = await f.balanceOf(f.w1.account.address);

    await f.tik.write.setCodes([jobId, buildCommitments(3, 9)], { account: f.contractor.account });
    await expect(
      f.tik.write.checkIn([jobId, makeCode(2, CODE_ARRIVAL, 0)], { account: f.w2.account }),
    ).to.be.rejectedWith("InvalidCode");
    await f.tik.write.checkIn([jobId, makeCode(2, CODE_ARRIVAL, 9)], { account: f.w2.account });
    expect((await f.tik.read.getJob([jobId])).stakeholders[2].arrived).to.equal(true);
    expect(w1After - w1Before + gas).to.equal(netOf(W1_SHARE));
  });

  it("Code 2 roll call enforces midpoint window, flags only absent workers, and moves no money", async () => {
    const f = await loadFixture(deployFixture);
    const jobId = await f.createFundedJob();
    await f.tik.write.checkIn([jobId, makeCode(1, CODE_ARRIVAL)], { account: f.w1.account });
    await f.tik.write.checkIn([jobId, makeCode(2, CODE_ARRIVAL)], { account: f.w2.account });

    await expect(
      f.tik.write.confirmPresence([jobId, f.w1.account.address, true], { account: f.contractor.account }),
    ).to.be.rejectedWith("PresenceWindowClosed");

    await time.increaseTo(f.presenceAt);

    await expect(
      f.tik.write.confirmPresenceAll([jobId, [f.stranger.account.address]], { account: f.contractor.account }),
    ).to.be.rejectedWith("NotStakeholder");
    await expect(
      f.tik.write.confirmPresence([jobId, f.contractor.account.address, true], { account: f.contractor.account }),
    ).to.be.rejectedWith("NotStakeholder");

    const w1Before = await f.balanceOf(f.w1.account.address);
    const w2Before = await f.balanceOf(f.w2.account.address);
    await f.tik.write.confirmPresenceAll([jobId, [f.w2.account.address]], { account: f.contractor.account });
    const job = await f.tik.read.getJob([jobId]);
    expect(job.alerts.length).to.equal(1);
    expect(job.alerts[0].kind).to.equal(ALERT_REPORTED_ABSENT);
    expect(getAddress(job.alerts[0].worker)).to.equal(getAddress(f.w2.account.address));
    expect(job.stakeholders[1].checks).to.equal(1);
    expect(job.stakeholders[2].checks).to.equal(0);
    expect(await f.balanceOf(f.w1.account.address)).to.equal(w1Before);
    expect(await f.balanceOf(f.w2.account.address)).to.equal(w2Before);

    await time.increaseTo(f.presenceAt + 900n);
    await expect(
      f.tik.write.confirmPresence([jobId, f.w1.account.address, true], { account: f.contractor.account }),
    ).to.be.rejectedWith("PresenceWindowClosed");
  });

  it("submitLocation raises alert only outside radius and stores only distance + hash", async () => {
    const f = await loadFixture(deployFixture);
    const jobId = await f.createFundedJob();
    const readingHash = sha256Hex(toHex("38.7096,35.5245,1000,salt"));

    await f.tik.write.submitLocation([jobId, 120, readingHash], { account: f.w1.account });
    expect((await f.tik.read.getJob([jobId])).alerts.length).to.equal(0);

    await f.tik.write.submitLocation([jobId, 850, readingHash], { account: f.w1.account });
    const job = await f.tik.read.getJob([jobId]);
    expect(job.locations.length).to.equal(2);
    expect(job.alerts.length).to.equal(1);
    expect(job.alerts[0].kind).to.equal(ALERT_LEFT_AREA);
    expect(job.alerts[0].distanceM).to.equal(850);
  });

  it("arbiter can confirm arrival on location proof (no payment) or release directly", async () => {
    const f = await loadFixture(deployFixture);
    const jobId = await f.createFundedJob();
    const readingHash = sha256Hex(toHex("proof"));

    const w1Before = await f.balanceOf(f.w1.account.address);
    const locHash = await f.tik.write.submitLocation([jobId, 37, readingHash], { account: f.w1.account });
    const locGas = await f.gasCostOf(locHash);
    await f.tik.write.arbiterConfirmArrival([jobId, f.w1.account.address], { account: f.arbiter.account });
    expect((await f.tik.read.getJob([jobId])).stakeholders[1].arrived).to.equal(true);
    expect(w1Before - (await f.balanceOf(f.w1.account.address))).to.equal(locGas);

    const w2Before = await f.balanceOf(f.w2.account.address);
    await f.tik.write.arbiterRelease([jobId, f.w2.account.address], { account: f.arbiter.account });
    expect((await f.balanceOf(f.w2.account.address)) - w2Before).to.equal(netOf(W2_SHARE));

    const w1BeforeDeadline = await f.balanceOf(f.w1.account.address);
    const contBefore = await f.balanceOf(f.contractor.account.address);
    await time.increaseTo(f.deadline);
    await f.tik.write.releaseAfterDeadline([jobId], { account: f.stranger.account });
    expect((await f.balanceOf(f.w1.account.address)) - w1BeforeDeadline).to.equal(netOf(W1_SHARE));
    expect((await f.balanceOf(f.contractor.account.address)) - contBefore).to.equal(netOf(CONTRACTOR_SHARE));
  });

  it("deadline pays arrived workers (5% fee), disputes no-shows, and refunds client (0% fee)", async () => {
    const f = await loadFixture(deployFixture);
    const jobId = await f.createFundedJob();
    const jobBefore = await f.tik.read.getJob([jobId]);

    await f.tik.write.checkIn([jobId, makeCode(1, CODE_ARRIVAL)], { account: f.w1.account });
    await expect(f.tik.write.releaseAfterDeadline([jobId], { account: f.stranger.account })).to.be.rejectedWith(
      "DeadlineNotReached",
    );

    const w1Before = await f.balanceOf(f.w1.account.address);
    const contBefore = await f.balanceOf(f.contractor.account.address);
    const w2Before = await f.balanceOf(f.w2.account.address);
    const treasuryBefore = await f.balanceOf(f.treasury.account.address);

    await time.increaseTo(f.deadline);
    await f.tik.write.releaseAfterDeadline([jobId], { account: f.stranger.account });

    expect((await f.balanceOf(f.w1.account.address)) - w1Before).to.equal(netOf(W1_SHARE));
    expect((await f.balanceOf(f.contractor.account.address)) - contBefore).to.equal(netOf(CONTRACTOR_SHARE));
    expect(await f.balanceOf(f.w2.account.address)).to.equal(w2Before);
    expect((await f.balanceOf(f.treasury.account.address)) - treasuryBefore).to.equal(
      feeOf(W1_SHARE) + feeOf(CONTRACTOR_SHARE),
    );

    const escrow = await f.escrowAt(jobBefore.escrow);
    const ms = await escrow.read.getMilestones();
    expect(ms[2].disputed).to.equal(true);

    const clientBefore = await f.balanceOf(f.client.account.address);
    const treasuryBeforeRefund = await f.balanceOf(f.treasury.account.address);
    await escrow.write.resolveDispute([2n, f.client.account.address], { account: f.arbiter.account });
    const clientAfter = await f.balanceOf(f.client.account.address);

    expect(clientAfter - clientBefore).to.equal(W2_SHARE); // 0% fee on refund!
    expect(await f.balanceOf(f.treasury.account.address)).to.equal(treasuryBeforeRefund);
    expect(await f.balanceOf(jobBefore.escrow)).to.equal(0n);
  });

  it("mutual refund requires both client and contractor and preserves paid shares", async () => {
    const f = await loadFixture(deployFixture);
    const jobId = await f.createFundedJob();
    const w1Before = await f.balanceOf(f.w1.account.address);
    const hash = await f.tik.write.claim([jobId, makeCode(1, CODE_FINAL)], { account: f.w1.account });
    const gas = await f.gasCostOf(hash);
    const w1After = await f.balanceOf(f.w1.account.address);

    await f.tik.write.refund([jobId], { account: f.client.account });
    let job = await f.tik.read.getJob([jobId]);
    expect(job.status).to.equal(2); // still Funded
    expect(job.clientRefundApproved).to.equal(true);
    expect(job.contractorRefundApproved).to.equal(false);

    await f.tik.write.refund([jobId], { account: f.contractor.account });
    job = await f.tik.read.getJob([jobId]);
    expect(job.status).to.equal(4); // Refunded

    const escrow = await f.escrowAt(job.escrow);
    const ms = await escrow.read.getMilestones();
    expect(ms[0].disputed).to.equal(true);
    expect(ms[1].released).to.equal(true);
    expect(ms[1].disputed).to.equal(false);
    expect(ms[2].disputed).to.equal(true);
    expect(w1After - w1Before + gas).to.equal(netOf(W1_SHARE));
  });

  it("rejects invalid jobs, assigns rounding dust to contractor, and blocks post-close actions", async () => {
    const f = await loadFixture(deployFixture);

    await expect(
      f.tik.write.createJob(
        [f.makeTerms(TOTAL, { shares: [{ account: f.contractor.account.address, shareBps: 5000 }] })],
        { account: f.contractor.account },
      ),
    ).to.be.rejectedWith("InvalidShares");

    await expect(
      f.tik.write.createJob(
        [
          f.makeTerms(TOTAL, {
            shares: [
              { account: f.w1.account.address, shareBps: 5000 },
              { account: f.w1.account.address, shareBps: 5000 },
            ],
          }),
        ],
        { account: f.contractor.account },
      ),
    ).to.be.rejectedWith("DuplicateStakeholder");

    await expect(
      f.tik.write.createJob([f.makeTerms(0n)], { account: f.contractor.account }),
    ).to.be.rejectedWith("InvalidAmount");

    await expect(
      f.tik.write.createJob([f.makeTerms(TOTAL, { deadline: 100n })], { account: f.contractor.account }),
    ).to.be.rejectedWith("InvalidDeadline");

    await expect(
      f.tik.write.createJob([f.makeTerms(TOTAL, { arbiter: f.client.account.address })], {
        account: f.contractor.account,
      }),
    ).to.be.rejectedWith("InvalidArbiter");

    await expect(
      f.tik.write.createJob([f.makeTerms(TOTAL, { arbiter: zeroAddress })], { account: f.contractor.account }),
    ).to.be.rejectedWith("InvalidArbiter");

    await expect(
      f.tik.write.createJob([f.makeTerms(TOTAL, { workStart: f.workEnd, workEnd: f.workStart })], {
        account: f.contractor.account,
      }),
    ).to.be.rejectedWith("InvalidWorkHours");

    await expect(
      f.tik.write.createJob([f.makeTerms(TOTAL, { workEnd: f.deadline + 10n })], {
        account: f.contractor.account,
      }),
    ).to.be.rejectedWith("InvalidWorkHours");

    // Dust goes to contractor
    await f.tik.write.createJob([f.makeTerms(1_000_001n)], { account: f.contractor.account });
    const dustId = await f.tik.read.jobCount();
    const dustJob = await f.tik.read.getJob([dustId]);
    expect(dustJob.stakeholders[0].amount).to.equal(500_001n);
    const sum = dustJob.stakeholders.reduce((acc, s) => acc + s.amount, 0n);
    expect(sum).to.equal(1_000_001n);

    // Block post-close actions
    const jobId = await f.createFundedJob();
    await f.tik.write.completeAndSplit([jobId], { account: f.client.account });
    await expect(f.tik.write.completeAndSplit([jobId], { account: f.client.account })).to.be.rejectedWith(
      "InvalidStatus",
    );
    await expect(f.tik.write.refund([jobId], { account: f.client.account })).to.be.rejectedWith("InvalidStatus");
    await expect(
      f.tik.write.checkIn([jobId, makeCode(1, CODE_ARRIVAL)], { account: f.w1.account }),
    ).to.be.rejectedWith("InvalidStatus");
    await expect(f.tik.write.claim([jobId, makeCode(1, CODE_FINAL)], { account: f.w1.account })).to.be.rejectedWith(
      "InvalidStatus",
    );
  });
});
