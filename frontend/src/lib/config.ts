import type { Address, Hex } from "viem";
import deployments from "./deployments.json";

const viteEnv = (import.meta as { env?: Record<string, string | undefined> }).env ?? {};

export const MONAD_TESTNET_CHAIN_ID = 10143;
export const HARDHAT_CHAIN_ID = 31337;

const envChainId = viteEnv.VITE_CHAIN_ID ? Number(viteEnv.VITE_CHAIN_ID) : undefined;
export const CHAIN_ID: number =
  envChainId && Number.isFinite(envChainId) ? envChainId : deployments.chainId || MONAD_TESTNET_CHAIN_ID;

export const IS_LOCAL = CHAIN_ID === HARDHAT_CHAIN_ID;

export const NETWORK_NAME = IS_LOCAL ? "Hardhat Local" : "Monad Testnet";

export const RPC_URL =
  viteEnv.VITE_RPC_URL || (IS_LOCAL ? "http://127.0.0.1:8545" : "https://monad-testnet.drpc.org");

export const EXPLORER_URL = IS_LOCAL ? "" : "https://testnet.monadvision.com";

export const CONTRACT_ADDRESS = (
  viteEnv.VITE_CONTRACT_ADDRESS ||
  deployments.tikAddress ||
  "0x0000000000000000000000000000000000000000"
) as Address;

export const SPONSOR_KEY = (viteEnv.VITE_SPONSOR_KEY?.trim() || "") as Hex | "";

export const IS_DEPLOYED = CONTRACT_ADDRESS !== "0x0000000000000000000000000000000000000000";

export const CURRENCY = "MON";
export const MON_DECIMALS = 18;
export const PRESENCE_WINDOW_SECS = 15 * 60;

export const FEE_BPS = (deployments as { feeBps?: number }).feeBps ?? 500;
export const FEE_PERCENT = FEE_BPS / 100;
export const FEE_RECIPIENT = (
  (deployments as { feeRecipient?: string }).feeRecipient || "0xB5eA74Cf4E0F47582D43945384Ac6567e0690F20"
) as Address;

export const explorerTx = (hash: string) =>
  EXPLORER_URL ? `${EXPLORER_URL}/tx/${hash}` : "";

export const explorerAddress = (address: string) =>
  EXPLORER_URL ? `${EXPLORER_URL}/address/${address}` : "";
