import { decodeEventLog, type Address, type Hex } from "viem";
import { TIK_ABI } from "./abi.ts";
import { publicClient } from "./chain.ts";
import { CONTRACT_ADDRESS, IS_DEPLOYED } from "./config.ts";

export interface Activity {
  kind: string;
  jobId: bigint;
  worker?: Address;
  data: Record<string, unknown>;
  txHash: Hex;
  blockNumber: bigint;
}

let cache: { at: number; p: Promise<Activity[]> } | null = null;
const FRESH_MS = 6_000;
// Monad Testnet public RPC caps eth_getLogs block range; keep chunks small & safe.
const CHUNK_SIZE = 900n;
const MAX_CHUNKS = 5;

export function invalidateActivity() {
  cache = null;
}

export function allActivity(force = false): Promise<Activity[]> {
  if (!IS_DEPLOYED) return Promise.resolve([]);
  if (!force && cache && Date.now() - cache.at < FRESH_MS) return cache.p;
  const p = fetchLogs().catch(() => [] as Activity[]);
  cache = { at: Date.now(), p };
  return p;
}

export async function jobActivity(jobId: bigint, force = false): Promise<Activity[]> {
  return (await allActivity(force)).filter((a) => a.jobId === jobId);
}

async function fetchLogs(): Promise<Activity[]> {
  const latest = await publicClient.getBlockNumber();
  const out: Activity[] = [];

  for (let i = 0; i < MAX_CHUNKS; i++) {
    const toBlock = latest - BigInt(i) * CHUNK_SIZE;
    if (toBlock < 0n) break;
    const fromBlock = toBlock > CHUNK_SIZE ? toBlock - CHUNK_SIZE + 1n : 0n;

    try {
      const logs = await publicClient.getLogs({
        address: CONTRACT_ADDRESS,
        fromBlock,
        toBlock,
      });
      for (const log of logs) {
        try {
          const decoded = decodeEventLog({
            abi: TIK_ABI,
            data: log.data,
            topics: log.topics,
          });
          const args = (decoded.args ?? {}) as Record<string, unknown>;
          const jobId = typeof args.jobId === "bigint" ? args.jobId : undefined;
          if (jobId === undefined) continue;
          out.push({
            kind: decoded.eventName,
            jobId,
            worker: typeof args.worker === "string" ? (args.worker as Address) : undefined,
            data: args,
            txHash: log.transactionHash,
            blockNumber: log.blockNumber,
          });
        } catch {
          /* skip unknown logs */
        }
      }
    } catch {
      /* ignore chunk error and stop looking further back */
      break;
    }
    if (fromBlock === 0n) break;
  }

  out.sort((a, b) => (a.blockNumber === b.blockNumber ? 0 : a.blockNumber < b.blockNumber ? -1 : 1));
  return out;
}
