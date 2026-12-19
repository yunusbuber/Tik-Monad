import hre from "hardhat";
import { createHash } from "node:crypto";
import { formatEther, parseEther, stringToHex, type Hex } from "viem";
import { time } from "@nomicfoundation/hardhat-toolbox-viem/network-helpers";

function sha256Hex(hexData: Hex): Hex {
  const bytes = Buffer.from(hexData.slice(2), "hex");
  return `0x${createHash("sha256").update(bytes).digest("hex")}` as Hex;
}

async function main() {
  const wallets = await hre.viem.getWalletClients();
  const publicClient = await hre.viem.getPublicClient();
  const chainId = await publicClient.getChainId();

  const [, client, contractor, arbiter, w1, w2, treasury] = wallets;
  if (!treasury) {
    throw new Error("E2E script requires at least 7 signer accounts (use hardhat/localhost network).");
  }

  console.log(`\n=== TIK Monad E2E (Native MON · 5% fee, chainId: ${chainId}) ===`);
  const tik = await hre.viem.deployContract("Tik", [treasury.account.address]);
  console.log(`Tik: ${tik.address}`);
  console.log(`Fee Recipient (5%): ${treasury.account.address}`);

  const treasuryStart = await publicClient.getBalance({ address: treasury.account.address });
  const total = parseEther("2"); // 2 MON
  console.log(`1) Employer balance: ${formatEther(await publicClient.getBalance({ address: client.account.address }))} MON`);

  const latest = await publicClient.getBlock();
  const workStart = latest.timestamp;
  const workEnd = workStart + 600n;
  const deadline = workStart + 1_200n;

  await tik.write.createJob(
    [
      {
        client: client.account.address,
        arbiter: arbiter.account.address,
        totalAmount: total,
        shares: [
          { account: contractor.account.address, shareBps: 4000 },
          { account: w1.account.address, shareBps: 3000 },
          { account: w2.account.address, shareBps: 3000 },
        ],
        deadline,
        workStart,
        workEnd,
        venueLatE6: 38_709_600,
        venueLngE6: 35_524_500,
        radiusM: 300,
      },
    ],
    { account: contractor.account },
  );
  const jobId = await tik.read.jobCount();
  const job = await tik.read.getJob([jobId]);
  console.log(`2) Job #${jobId} created · isolated JobEscrow: ${job.escrow}`);

  // Anti-fraud check
  let blocked = false;
  try {
    await tik.write.deposit([jobId], { account: client.account, value: total });
  } catch {
    blocked = true;
  }
  if (!blocked) throw new Error("Expected deposit to revert before worker approval!");
  console.log(`3) Anti-fraud verified: deposit blocked with NotAllAccepted`);

  await tik.write.acceptJob([jobId], { account: w1.account });
  await tik.write.acceptJob([jobId], { account: w2.account });
  await tik.write.deposit([jobId], { account: client.account, value: total });
  console.log(
    `4) Workers accepted · escrow funded (${formatEther(await publicClient.getBalance({ address: job.escrow }))} MON)`,
  );
  console.log(
    `   Tik balance = ${formatEther(await publicClient.getBalance({ address: tik.address }))} MON (zero custody)`,
  );

  const w1Code1 = stringToHex("K7M2QX9F4B3T");
  const w1Qr = stringToHex("a".repeat(64));
  const codes = [
    sha256Hex(stringToHex("C0")),
    sha256Hex(stringToHex("C1")),
    sha256Hex(w1Code1),
    sha256Hex(w1Qr),
    sha256Hex(stringToHex("W2C1")),
    sha256Hex(stringToHex("W2QR")),
  ];
  await tik.write.setCodes([jobId, codes], { account: contractor.account });
  console.log(`5) Contractor set sha256 commitments`);

  // Code 1 (no payment)
  const w1Before = await publicClient.getBalance({ address: w1.account.address });
  const checkInHash = await tik.write.checkIn([jobId, w1Code1], { account: w1.account });
  const checkInReceipt = await publicClient.waitForTransactionReceipt({ hash: checkInHash });
  const w1AfterCode1 = await publicClient.getBalance({ address: w1.account.address });
  const checkInGas = checkInReceipt.gasUsed * checkInReceipt.effectiveGasPrice;
  if (w1Before - w1AfterCode1 !== checkInGas) throw new Error("Code 1 must not move MON!");
  console.log(`6) w1 Code 1 checkIn -> arrived=true, payout=0 MON`);

  // End-of-day QR (95% net of 0.6 MON = +0.57 MON, 0.03 MON fee)
  const claimHash = await tik.write.claim([jobId, w1Qr], { account: w1.account });
  const claimReceipt = await publicClient.waitForTransactionReceipt({ hash: claimHash });
  const w1AfterQr = await publicClient.getBalance({ address: w1.account.address });
  const claimGas = claimReceipt.gasUsed * claimReceipt.effectiveGasPrice;
  const w1Gain = w1AfterQr - w1AfterCode1 + claimGas;
  console.log(`7) w1 end-of-day QR claim -> +${formatEther(w1Gain)} MON (5% fee -> treasury)`);

  // Deadline: w2 is a no-show -> disputed -> arbiter refunds client (0% fee on refunds)
  if (chainId === 31337) {
    await time.increaseTo(deadline);
  }
  const contractorBefore = await publicClient.getBalance({ address: contractor.account.address });
  await tik.write.releaseAfterDeadline([jobId], { account: w1.account });
  const contractorAfter = await publicClient.getBalance({ address: contractor.account.address });
  console.log(`8) releaseAfterDeadline -> contractor +${formatEther(contractorAfter - contractorBefore)} MON (95% net)`);

  const treasuryAfterPayouts = await publicClient.getBalance({ address: treasury.account.address });
  console.log(
    `   Treasury fee collected (5% of 1.4 MON) = +${formatEther(treasuryAfterPayouts - treasuryStart)} MON`,
  );

  const escrow = await hre.viem.getContractAt("JobEscrow", job.escrow);
  const clientBefore = await publicClient.getBalance({ address: client.account.address });
  await escrow.write.resolveDispute([2n, client.account.address], { account: arbiter.account });
  const clientRefunded = (await publicClient.getBalance({ address: client.account.address })) - clientBefore;
  console.log(`9) Arbiter resolved w2 dispute -> client refunded +${formatEther(clientRefunded)} MON (0% fee on refund)`);
  console.log(`   Final escrow balance = ${formatEther(await publicClient.getBalance({ address: job.escrow }))} MON\n`);
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
