import hre from "hardhat";
import fs from "node:fs";
import path from "node:path";

const DEFAULT_FEE_RECIPIENT = "0xB5eA74Cf4E0F47582D43945384Ac6567e0690F20";
const FEE_BPS = 500;

async function main() {
  const [deployer] = await hre.viem.getWalletClients();
  const publicClient = await hre.viem.getPublicClient();
  const chainId = await publicClient.getChainId();
  const network = hre.network.name;

  const feeRecipient = (process.env.FEE_RECIPIENT?.trim() || DEFAULT_FEE_RECIPIENT) as `0x${string}`;

  console.log(`Deploying TIK to ${network} (chainId: ${chainId})`);
  console.log(`Deployer: ${deployer.account.address}`);
  console.log(`Fee Recipient (5%): ${feeRecipient}`);

  // Monad charges the gas limit (not gas used) and some RPCs reject auto-estimation,
  // so pin an explicit limit on testnet (~3.85M used + margin).
  const tik = await hre.viem.deployContract("Tik", [feeRecipient], chainId === 10143 ? { gas: 4_300_000n } : {});
  console.log(`Tik deployed at:  ${tik.address}`);

  const deployment = {
    chainId,
    network,
    tikAddress: tik.address,
    feeRecipient,
    feeBps: FEE_BPS,
    deployer: deployer.account.address,
    deployedAt: new Date().toISOString(),
  };

  const outPath = path.resolve(__dirname, "../../frontend/src/lib/deployments.json");
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(deployment, null, 2) + "\n", "utf8");
  console.log(`Wrote deployment manifest -> ${outPath}`);

  if (chainId === 10143) {
    console.log(`MonadVision Tik:  https://testnet.monadvision.com/address/${tik.address}`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
