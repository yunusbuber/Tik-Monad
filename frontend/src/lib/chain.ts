import {
  createPublicClient,
  createWalletClient,
  custom,
  defineChain,
  encodeFunctionData,
  formatEther,
  http,
  parseEther,
  type Abi,
  type Address,
  type Chain,
  type Hex,
  type TransactionReceipt,
} from "viem";
import { privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import {
  CHAIN_ID,
  HARDHAT_CHAIN_ID,
  IS_LOCAL,
  MONAD_TESTNET_CHAIN_ID,
  NETWORK_NAME,
  RPC_URL,
  SPONSOR_KEY,
} from "./config.ts";
import { L } from "./i18n.ts";

export interface TxResult {
  hash: Hex;
  receipt: TransactionReceipt;
  latencyMs: number;
  syncUsed: boolean;
}

export interface Signer {
  address: Address;
  label: string;
  kind: "demo" | "wallet";
  account?: PrivateKeyAccount;
}

export function getActiveChain(): Chain {
  if (IS_LOCAL) {
    return defineChain({
      id: HARDHAT_CHAIN_ID,
      name: "Hardhat Local",
      nativeCurrency: { name: "Monad", symbol: "MON", decimals: 18 },
      rpcUrls: { default: { http: [RPC_URL] } },
    });
  }
  return defineChain({
    id: MONAD_TESTNET_CHAIN_ID,
    name: "Monad Testnet",
    nativeCurrency: { name: "Monad", symbol: "MON", decimals: 18 },
    rpcUrls: { default: { http: [RPC_URL] } },
    blockExplorers: {
      default: { name: "MonadVision", url: "https://testnet.monadvision.com" },
    },
    testnet: true,
  });
}

export const publicClient = createPublicClient({
  chain: getActiveChain(),
  transport: http(RPC_URL),
});

let lastSyncCallback: ((info: { latencyMs: number; syncUsed: boolean; hash: Hex }) => void) | null = null;
export function setTxTelemetryHandler(
  cb: ((info: { latencyMs: number; syncUsed: boolean; hash: Hex }) => void) | null,
) {
  lastSyncCallback = cb;
}

function getInjectedProvider(): { request: (args: { method: string; params?: unknown[] }) => Promise<unknown> } | null {
  if (typeof window === "undefined") return null;
  const eth = (
    window as unknown as {
      ethereum?: { request: (args: { method: string; params?: unknown[] }) => Promise<unknown> };
    }
  ).ethereum;
  return eth ?? null;
}

export async function ensureWalletChain() {
  const provider = getInjectedProvider();
  if (!provider) throw new Error(L("MetaMask veya EVM cüzdanı bulunamadı", "No EVM wallet (e.g. MetaMask) detected"));
  const hexChainId = `0x${CHAIN_ID.toString(16)}`;
  try {
    await provider.request({ method: "wallet_switchEthereumChain", params: [{ chainId: hexChainId }] });
  } catch (err: unknown) {
    const code = (err as { code?: number })?.code;
    if (code === 4902) {
      await provider.request({
        method: "wallet_addEthereumChain",
        params: [
          {
            chainId: hexChainId,
            chainName: NETWORK_NAME,
            nativeCurrency: {
              name: "Monad",
              symbol: "MON",
              decimals: 18,
            },
            rpcUrls: [RPC_URL],
            blockExplorerUrls: IS_LOCAL ? undefined : ["https://testnet.monadvision.com"],
          },
        ],
      });
    } else {
      throw err;
    }
  }
}

const walletSigner = (address: string): Signer => ({ address: address as Address, label: "My wallet", kind: "wallet" });

/** Silently restores an already-authorized MetaMask account (no popup). */
export async function restoreEvmWallet(): Promise<Signer | null> {
  const provider = getInjectedProvider();
  if (!provider) return null;
  try {
    const accounts = (await provider.request({ method: "eth_accounts" })) as string[];
    return accounts.length ? walletSigner(accounts[0]) : null;
  } catch {
    return null;
  }
}

/** Calls back when the user switches (or disconnects) the MetaMask account. Returns an unsubscribe fn. */
export function onWalletAccountChange(cb: (signer: Signer | null) => void): () => void {
  const eth = getInjectedProvider() as
    | { on?: (e: string, h: (a: string[]) => void) => void; removeListener?: (e: string, h: (a: string[]) => void) => void }
    | null;
  if (!eth?.on) return () => {};
  const handler = (accounts: string[]) => cb(accounts.length ? walletSigner(accounts[0]) : null);
  eth.on("accountsChanged", handler);
  return () => eth.removeListener?.("accountsChanged", handler);
}

export async function connectEvmWallet(): Promise<Signer> {
  const provider = getInjectedProvider();
  if (!provider) throw new Error(L("MetaMask veya EVM cüzdanı bulunamadı", "No EVM wallet (e.g. MetaMask) detected"));
  await ensureWalletChain();
  const accounts = (await provider.request({ method: "eth_requestAccounts" })) as string[];
  if (!accounts.length) throw new Error(L("Cüzdan hesabı seçilmedi", "No wallet account selected"));
  return {
    address: accounts[0] as Address,
    label: "My wallet",
    kind: "wallet",
  };
}

/**
 * Sends a contract write transaction.
 * For local demo signers, attempts Monad's native `eth_sendRawTransactionSync` RPC first
 * to get the full receipt synchronously (~0.6s on Monad Testnet).
 * Gracefully falls back to standard `sendRawTransaction` + `waitForTransactionReceipt`.
 */
export async function sendContractTx(
  signer: Signer,
  params: { address: Address; abi: Abi; functionName: string; args?: readonly unknown[]; value?: bigint },
): Promise<TxResult> {
  const chain = getActiveChain();
  const data = encodeFunctionData({
    abi: params.abi,
    functionName: params.functionName,
    args: params.args ?? [],
  });

  const t0 = performance.now();

  if (signer.kind === "demo" && signer.account) {
    const value = params.value ?? 0n;
    if (value > 0n) await ensureDemoGas(signer, value);

    // Simulate first for crisp revert reasons before sending
    await publicClient.simulateContract({
      account: signer.account,
      address: params.address,
      abi: params.abi,
      functionName: params.functionName,
      args: params.args ?? [],
      value: params.value,
    });

    // Monad RPCs reject eth_estimateGas that carries fee fields unless the sender is well funded,
    // and viem's prepareTransactionRequest sends them. Estimate without fees, then pin gas + fees.
    const gas = ((await estimateGasNoFees(signer.address, params.address, data, value)) * 12n) / 10n;
    const fees = await publicClient.estimateFeesPerGas();
    // Demo roles (e.g. a worker) may hold 0 MON; top them up from another demo role first.
    await ensureDemoGas(signer, gas * fees.maxFeePerGas + value);

    const walletClient = createWalletClient({
      account: signer.account,
      chain,
      transport: http(RPC_URL),
    });

    const prepared = await walletClient.prepareTransactionRequest({
      account: signer.account,
      to: params.address,
      data,
      value: params.value,
      gas,
      maxFeePerGas: fees.maxFeePerGas,
      maxPriorityFeePerGas: fees.maxPriorityFeePerGas,
    });
    const signedRaw = await walletClient.signTransaction(prepared);

    // Attempt Monad's eth_sendRawTransactionSync for instant synchronous receipt
    try {
      const receipt = (await publicClient.request({
        method: "eth_sendRawTransactionSync" as "eth_getTransactionReceipt",
        params: [signedRaw] as unknown as [Hex],
      })) as unknown as TransactionReceipt;

      if (receipt && receipt.transactionHash) {
        const latencyMs = Math.round(performance.now() - t0);
        const result: TxResult = {
          hash: receipt.transactionHash,
          receipt,
          latencyMs,
          syncUsed: true,
        };
        lastSyncCallback?.(result);
        return result;
      }
    } catch {
      // RPC does not support eth_sendRawTransactionSync (e.g. Hardhat local) -> standard path
    }

    const hash = await publicClient.sendRawTransaction({ serializedTransaction: signedRaw });
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    const latencyMs = Math.round(performance.now() - t0);
    if (receipt.status === "reverted") {
      throw new Error(`Transaction reverted (${hash})`);
    }
    const result: TxResult = { hash, receipt, latencyMs, syncUsed: false };
    lastSyncCallback?.(result);
    return result;
  }

  // External browser wallet (MetaMask / EIP-1193)
  const provider = getInjectedProvider();
  if (!provider) throw new Error(L("Cüzdan bağlantısı bulunamadı", "Wallet provider not found"));
  await ensureWalletChain();

  await publicClient.simulateContract({
    account: signer.address,
    address: params.address,
    abi: params.abi,
    functionName: params.functionName,
    args: params.args ?? [],
    value: params.value,
  });

  // Pin the gas limit ourselves: MetaMask's own estimate goes through the same Monad RPC check
  // that rejects fee-carrying estimates from low-balance accounts.
  const value = params.value ?? 0n;
  const gas = ((await estimateGasNoFees(signer.address, params.address, data, value)) * 12n) / 10n;
  const fees = await publicClient.estimateFeesPerGas();
  const balance = await publicClient.getBalance({ address: signer.address });
  if (balance < gas * fees.maxFeePerGas + value) {
    throw new Error(
      L(
        `Cüzdanında yeterli MON yok: bu işlem için ~${Number(formatEther(gas * fees.maxFeePerGas + value)).toFixed(3)} MON gerekli. Faucet'ten MON al.`,
        `Not enough MON in your wallet: this needs ~${Number(formatEther(gas * fees.maxFeePerGas + value)).toFixed(3)} MON. Get MON from the faucet.`,
      ),
    );
  }

  const walletClient = createWalletClient({
    account: signer.address,
    chain,
    transport: custom(provider),
  });

  const hash = await walletClient.sendTransaction({
    account: signer.address,
    to: params.address,
    data,
    value: params.value,
    chain,
    gas,
    maxFeePerGas: fees.maxFeePerGas,
    maxPriorityFeePerGas: fees.maxPriorityFeePerGas,
  });
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  const latencyMs = Math.round(performance.now() - t0);
  if (receipt.status === "reverted") {
    throw new Error(`Transaction reverted (${hash})`);
  }
  const result: TxResult = { hash, receipt, latencyMs, syncUsed: false };
  lastSyncCallback?.(result);
  return result;
}

/**
 * Sends a native MON transfer (used for TRY off-ramp withdrawal demo).
 */
export async function sendNative(signer: Signer, to: Address, amountMon: string): Promise<TxResult> {
  const chain = getActiveChain();
  const value = parseEther(amountMon.trim() || "0");
  const t0 = performance.now();

  if (signer.kind === "demo" && signer.account) {
    const walletClient = createWalletClient({
      account: signer.account,
      chain,
      transport: http(RPC_URL),
    });
    const fees = await publicClient.estimateFeesPerGas();
    const prepared = await walletClient.prepareTransactionRequest({
      account: signer.account,
      to,
      value,
      gas: TRANSFER_GAS,
      maxFeePerGas: fees.maxFeePerGas,
      maxPriorityFeePerGas: fees.maxPriorityFeePerGas,
    });
    const signedRaw = await walletClient.signTransaction(prepared);

    try {
      const receipt = (await publicClient.request({
        method: "eth_sendRawTransactionSync" as "eth_getTransactionReceipt",
        params: [signedRaw] as unknown as [Hex],
      })) as unknown as TransactionReceipt;

      if (receipt && receipt.transactionHash) {
        const latencyMs = Math.round(performance.now() - t0);
        const result: TxResult = {
          hash: receipt.transactionHash,
          receipt,
          latencyMs,
          syncUsed: true,
        };
        lastSyncCallback?.(result);
        return result;
      }
    } catch {
      // Fallback to standard RPC
    }

    const hash = await publicClient.sendRawTransaction({ serializedTransaction: signedRaw });
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    const latencyMs = Math.round(performance.now() - t0);
    if (receipt.status === "reverted") {
      throw new Error(`Transaction reverted (${hash})`);
    }
    const result: TxResult = { hash, receipt, latencyMs, syncUsed: false };
    lastSyncCallback?.(result);
    return result;
  }

  const provider = getInjectedProvider();
  if (!provider) throw new Error(L("Cüzdan bağlantısı bulunamadı", "Wallet provider not found"));
  await ensureWalletChain();

  const walletClient = createWalletClient({
    account: signer.address,
    chain,
    transport: custom(provider),
  });
  const hash = await walletClient.sendTransaction({
    account: signer.address,
    to,
    value,
    chain,
    gas: TRANSFER_GAS,
  });
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  const latencyMs = Math.round(performance.now() - t0);
  if (receipt.status === "reverted") {
    throw new Error(`Transaction reverted (${hash})`);
  }
  const result: TxResult = { hash, receipt, latencyMs, syncUsed: false };
  lastSyncCallback?.(result);
  return result;
}

export interface Balances {
  mon: string;
  rawMon: bigint;
}

export async function getBalances(address: Address): Promise<Balances> {
  const rawMon = await publicClient.getBalance({ address });
  return {
    mon: formatEther(rawMon),
    rawMon,
  };
}

// Well-known Hardhat account #0 key ONLY used when running against local Hardhat (chainId 31337)
const LOCAL_HARDHAT_FUNDER_KEY =
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80" as Hex;

export async function sendGasTo(to: Address, amountMon: string, connectedWallet?: Signer | null): Promise<Hex | null> {
  const value = parseEther(amountMon);
  const chain = getActiveChain();

  // 1) Local Hardhat auto-fund or configured testnet sponsor key
  const sponsorKey = IS_LOCAL ? LOCAL_HARDHAT_FUNDER_KEY : SPONSOR_KEY;
  if (sponsorKey) {
    const normalizedKey = (sponsorKey.startsWith("0x") ? sponsorKey : `0x${sponsorKey}`) as Hex;
    const sponsorAcc = privateKeyToAccount(normalizedKey);
    const wc = createWalletClient({ account: sponsorAcc, chain, transport: http(RPC_URL) });
    const hash = await wc.sendTransaction({ to, value, chain, gas: TRANSFER_GAS });
    await publicClient.waitForTransactionReceipt({ hash });
    return hash;
  }

  // 2) Connected MetaMask wallet funds demo accounts with testnet MON
  if (connectedWallet && connectedWallet.kind === "wallet") {
    const provider = getInjectedProvider();
    if (!provider) return null;
    await ensureWalletChain();
    const wc = createWalletClient({ account: connectedWallet.address, chain, transport: custom(provider) });
    const hash = await wc.sendTransaction({ account: connectedWallet.address, to, value, chain, gas: TRANSFER_GAS });
    await publicClient.waitForTransactionReceipt({ hash });
    return hash;
  }

  return null;
}

const TRANSFER_GAS = 21_000n;
// Extra MON sent on a top-up so a role can make a few more calls without another top-up.
const GAS_TOPUP = parseEther("0.1");
const DONOR_RESERVE = parseEther("0.01");

/** eth_estimateGas without fee fields (Monad RPCs reject fee-carrying estimates from low balances). */
async function estimateGasNoFees(from: Address, to: Address, data: Hex, value: bigint): Promise<bigint> {
  const tx: Record<string, string> = { from, to, data };
  if (value > 0n) tx.value = `0x${value.toString(16)}`;
  const gas = await publicClient.request({ method: "eth_estimateGas", params: [tx as never] });
  return BigInt(gas as string);
}

/**
 * Ensures a demo signer holds at least `need` wei (gas limit × fee + value; Monad charges the
 * full gas limit). If not, tops it up from the sponsor key (local Hardhat / VITE_SPONSOR_KEY)
 * or else from the richest other demo role in this browser.
 */
async function ensureDemoGas(signer: Signer, need: bigint): Promise<void> {
  const balance = await publicClient.getBalance({ address: signer.address });
  if (balance >= need) return;
  const topUp = need - balance + GAS_TOPUP;
  const chain = getActiveChain();

  const sponsorKey = IS_LOCAL ? LOCAL_HARDHAT_FUNDER_KEY : SPONSOR_KEY;
  let donor: PrivateKeyAccount | undefined;
  if (sponsorKey) {
    donor = privateKeyToAccount((sponsorKey.startsWith("0x") ? sponsorKey : `0x${sponsorKey}`) as Hex);
  } else {
    const { loadDemoSigners } = await import("./wallet.ts");
    const others = Object.values(loadDemoSigners()).filter(
      (s) => s.account && s.address.toLowerCase() !== signer.address.toLowerCase(),
    );
    const balances = await Promise.all(others.map((s) => publicClient.getBalance({ address: s.address })));
    let best = -1;
    balances.forEach((b, i) => {
      if (b >= topUp + DONOR_RESERVE && (best < 0 || b > balances[best])) best = i;
    });
    if (best >= 0) donor = others[best].account;
  }

  if (!donor) {
    throw new Error(
      L(
        `${signer.label} cüzdanında gas için MON yok ve otomatik yükleme yapılacak bakiye bulunamadı. Faucet'ten ${shortAddr(signer.address)} adresine MON gönder.`,
        `${signer.label} has no MON for gas and no funded account to top it up from. Send MON to ${shortAddr(signer.address)} from the faucet.`,
      ),
    );
  }

  const wc = createWalletClient({ account: donor, chain, transport: http(RPC_URL) });
  const hash = await wc.sendTransaction({ to: signer.address, value: topUp, chain, gas: TRANSFER_GAS });
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  // Monad consensus checks sender balance against state a few blocks behind execution:
  // sending right after the top-up is rejected with "insufficient balance", so wait ~4 blocks.
  const ready = receipt.blockNumber + 4n;
  for (let i = 0; i < 40 && (await publicClient.getBlockNumber({ cacheTime: 0 })) < ready; i++) {
    await new Promise((r) => setTimeout(r, 300));
  }
}

export const shortAddr = (a: string) => (a.length > 12 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a);
