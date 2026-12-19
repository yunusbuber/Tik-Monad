import { formatEther, parseEther, type Address, type Hex } from "viem";
import { JOB_ESCROW_ABI, TIK_ABI } from "./abi.ts";
import { publicClient, sendContractTx, type Signer, type TxResult } from "./chain.ts";
import { codeHexBytes } from "./codes.ts";
import { CONTRACT_ADDRESS, FEE_BPS, IS_DEPLOYED, PRESENCE_WINDOW_SECS } from "./config.ts";
import { L } from "./i18n.ts";

export const JobStatus = {
  PendingApproval: 0,
  Approved: 1,
  Funded: 2,
  Completed: 3,
  Refunded: 4,
} as const;

export const ALERT_REPORTED_ABSENT = 1;
export const ALERT_LEFT_AREA = 2;

export const statusLabel = (s: number) =>
  L(
    ["Çalışan onayı bekleniyor", "Onaylandı · Fonlama bekleniyor", "Escrow'da · iş sürüyor", "Kapandı", "İptal edildi"][s] ??
      "Bilinmiyor",
    ["Waiting for worker approval", "Approved · awaiting funding", "In JobEscrow · in progress", "Closed", "Cancelled"][s] ??
      "Unknown",
  );

export interface Stakeholder {
  account: Address;
  shareBps: number;
  accepted: boolean;
  arrived: boolean;
  released: boolean;
  disputed: boolean;
  checks: number;
  amount: bigint;
  paid: bigint;
}

export interface LocationProof {
  worker: Address;
  distanceM: number;
  timestamp: bigint;
  readingHash: Hex;
}

export interface Alert {
  worker: Address;
  kind: number;
  distanceM: number;
  timestamp: number;
}

export interface JobTerms {
  client: Address;
  arbiter: Address;
  totalAmount: bigint;
  deadline: bigint;
  workStart: bigint;
  workEnd: bigint;
  venueLatE6: number;
  venueLngE6: number;
  radiusM: number;
}

export interface Job {
  id: bigint;
  contractor: Address;
  escrow: Address;
  status: number;
  clientRefundApproved: boolean;
  contractorRefundApproved: boolean;
  terms: JobTerms;
  stakeholders: Stakeholder[];
  commitments: Hex[];
  locations: LocationProof[];
  alerts: Alert[];
}

export interface EscrowMilestone {
  receiver: Address;
  amount: bigint;
  released: boolean;
  disputed: boolean;
  resolved: boolean;
  label: string;
}

const ERRORS: Record<string, [string, string]> = {
  JobNotFound: ["İş bulunamadı", "Job not found"],
  InvalidShares: ["Paylar geçersiz (toplam %100 olmalı, her pay > 0)", "Invalid shares (must total 100%, each > 0)"],
  NotAllAccepted: ["Tüm çalışanlar henüz payını onaylamadı", "Not every worker has accepted their share yet"],
  Unauthorized: ["Bu işlem için yetkin yok", "Not authorized for this action"],
  InvalidStatus: ["Bu işlem işin mevcut durumunda yapılamaz", "Not allowed in the job's current state"],
  InvalidAmount: ["Tutar eşleşmiyor veya sıfırdan büyük olmalı", "Amount mismatch or must be greater than zero"],
  NotStakeholder: ["Bu adres bu işte paydaş değil", "This address is not a stakeholder in this job"],
  DuplicateStakeholder: ["Aynı adres iki kez eklenmiş", "Duplicate stakeholder address"],
  InvalidDeadline: ["Son tarih gelecekte olmalı", "Deadline must be in the future"],
  DeadlineNotReached: ["Son tarih henüz gelmedi", "Deadline has not passed yet"],
  AlreadyArrived: ["Bu çalışan zaten gelmiş olarak işaretlendi", "Worker is already marked as arrived"],
  InvalidArbiter: ["Hakem; işveren, ihaleci veya çalışan olamaz", "Arbiter cannot be employer, contractor, or a worker"],
  InvalidCommitments: ["Kod hash'leri eksik (her paydaş için 2 hash)", "Missing code commitments (2 hashes per stakeholder)"],
  InvalidCode: ["Kod geçersiz: bu çalışan için üretilmemiş", "Invalid code: not issued for this worker"],
  AlreadyReleased: ["Bu payın ödemesi zaten yapıldı", "This share has already been settled"],
  TooManyStakeholders: ["En fazla 50 paydaş desteklenir", "At most 50 stakeholders supported"],
  CodesNotSet: ["İhaleci henüz saha kodlarını oluşturmadı", "Contractor has not created on-site codes yet"],
  PresenceWindowClosed: [
    "Kod 2 yoklama penceresi açık değil (çalışma ortasında 15 dk)",
    "Code 2 roll-call window is closed (15 min at shift midpoint)",
  ],
  InvalidWorkHours: [
    "Çalışma saatleri geçersiz: başlangıç < bitiş <= son tarih",
    "Invalid working hours: start < end <= deadline",
  ],
  OnlyArbiter: ["Yalnızca hakem dispute çözebilir", "Only the arbiter can resolve disputes"],
  InsufficientBalance: ["Yetersiz bakiye", "Insufficient balance"],
  InvalidFeeRecipient: ["Komisyon adresi geçersiz (sıfır adres olamaz)", "Invalid fee recipient (cannot be zero address)"],
};

export function friendlyError(e: unknown): string {
  const msg = e instanceof Error ? e.message : String(e);
  for (const [name, pair] of Object.entries(ERRORS)) {
    if (msg.includes(name)) return L(pair[0], pair[1]);
  }
  if (/HTTP request failed|failed to fetch|network request failed|request timed out|fetch failed/i.test(msg))
    return L("Monad ağına ulaşılamadı. Lütfen tekrar dene.", "Couldn’t reach the Monad network. Please try again.");
  if (/rejected|denied|User rejected/i.test(msg)) return L("İşlem cüzdanda reddedildi", "Transaction was rejected");
  if (/gas için MON yok|has no MON for gas|yeterli MON yok|Not enough MON/.test(msg)) return msg;
  if (/insufficient funds|insufficient balance|exceeds balance/i.test(msg))
    return L("Yeterli MON bakiyesi yok (TRY ⇄ MON sekmesinden veya faucet'ten yükle)", "Insufficient MON balance (top up via TRY ⇄ MON or faucet)");
  if (/geolocation/i.test(msg)) return L("Konum izni verilmedi", "Location permission was denied");
  return msg.length > 220 ? msg.slice(0, 220) + "…" : msg;
}

export const toE6 = (deg: number) => Math.round(deg * 1e6);
export const fromE6 = (v: number) => v / 1e6;
export const toUnits = (amount: string): bigint => parseEther(amount.trim() || "0");
export const fromUnits = (v: bigint, digits = 2): string => {
  const raw = formatEther(v);
  const [w, f = ""] = raw.split(".");
  return digits === 0 ? w : `${w}.${(f + "0".repeat(digits)).slice(0, digits)}`;
};

export const shareOf = (job: Job, s: Stakeholder) => s.amount || (job.terms.totalAmount * BigInt(s.shareBps)) / 10_000n;
export const feeOf = (gross: bigint): bigint => (gross * BigInt(FEE_BPS)) / 10_000n;
export const netShareOf = (gross: bigint): bigint => gross - feeOf(gross);

export function presenceWindow(job: Job) {
  const start = Number(job.terms.workStart);
  const end = Number(job.terms.workEnd);
  const mid = start + Math.floor((end - start) / 2);
  return { from: mid * 1000, to: (mid + PRESENCE_WINDOW_SECS) * 1000 };
}

export async function listJobs(): Promise<Job[]> {
  if (!IS_DEPLOYED) return [];
  const count = (await publicClient.readContract({
    address: CONTRACT_ADDRESS,
    abi: TIK_ABI,
    functionName: "jobCount",
  })) as bigint;
  const n = Number(count);
  if (n === 0) return [];
  const ids = Array.from({ length: n }, (_, i) => BigInt(n - i));
  const raw = await Promise.all(
    ids.map((id) =>
      publicClient.readContract({
        address: CONTRACT_ADDRESS,
        abi: TIK_ABI,
        functionName: "getJob",
        args: [id],
      }),
    ),
  );
  return raw as unknown as Job[];
}

export async function createJob(
  signer: Signer,
  p: {
    client: Address;
    arbiter: Address;
    totalMon: string;
    shares: { account: Address; shareBps: number }[];
    deadline: Date;
    workStart: Date;
    workEnd: Date;
    venue: { lat: number; lng: number; radiusM: number };
  },
): Promise<{ jobId: bigint; tx: TxResult }> {
  const terms = {
    client: p.client,
    arbiter: p.arbiter,
    totalAmount: toUnits(p.totalMon),
    shares: p.shares,
    deadline: BigInt(Math.floor(p.deadline.getTime() / 1000)),
    workStart: BigInt(Math.floor(p.workStart.getTime() / 1000)),
    workEnd: BigInt(Math.floor(p.workEnd.getTime() / 1000)),
    venueLatE6: toE6(p.venue.lat),
    venueLngE6: toE6(p.venue.lng),
    radiusM: Math.round(p.venue.radiusM),
  };
  const tx = await sendContractTx(signer, {
    address: CONTRACT_ADDRESS,
    abi: TIK_ABI,
    functionName: "createJob",
    args: [terms],
  });
  const count = (await publicClient.readContract({
    address: CONTRACT_ADDRESS,
    abi: TIK_ABI,
    functionName: "jobCount",
  })) as bigint;
  return { jobId: count, tx };
}

export const acceptJob = (signer: Signer, jobId: bigint) =>
  sendContractTx(signer, { address: CONTRACT_ADDRESS, abi: TIK_ABI, functionName: "acceptJob", args: [jobId] });

export async function depositJob(signer: Signer, job: Job): Promise<TxResult> {
  return sendContractTx(signer, {
    address: CONTRACT_ADDRESS,
    abi: TIK_ABI,
    functionName: "deposit",
    args: [job.id],
    value: job.terms.totalAmount,
  });
}

export const setCodes = (signer: Signer, jobId: bigint, commitments: Hex[]) =>
  sendContractTx(signer, {
    address: CONTRACT_ADDRESS,
    abi: TIK_ABI,
    functionName: "setCodes",
    args: [jobId, commitments],
  });

export const checkIn = (signer: Signer, jobId: bigint, code: string) =>
  sendContractTx(signer, {
    address: CONTRACT_ADDRESS,
    abi: TIK_ABI,
    functionName: "checkIn",
    args: [jobId, codeHexBytes(code)],
  });

export const claimPayment = (signer: Signer, jobId: bigint, secret: string) =>
  sendContractTx(signer, {
    address: CONTRACT_ADDRESS,
    abi: TIK_ABI,
    functionName: "claim",
    args: [jobId, codeHexBytes(secret)],
  });

export const confirmPresenceAll = (signer: Signer, jobId: bigint, absent: Address[]) =>
  sendContractTx(signer, {
    address: CONTRACT_ADDRESS,
    abi: TIK_ABI,
    functionName: "confirmPresenceAll",
    args: [jobId, absent],
  });

export const submitLocation = (signer: Signer, jobId: bigint, distanceM: number, readingHash: Hex) =>
  sendContractTx(signer, {
    address: CONTRACT_ADDRESS,
    abi: TIK_ABI,
    functionName: "submitLocation",
    args: [jobId, distanceM, readingHash],
  });

export const arbiterConfirmArrival = (signer: Signer, jobId: bigint, worker: Address) =>
  sendContractTx(signer, {
    address: CONTRACT_ADDRESS,
    abi: TIK_ABI,
    functionName: "arbiterConfirmArrival",
    args: [jobId, worker],
  });

export const arbiterRelease = (signer: Signer, jobId: bigint, worker: Address) =>
  sendContractTx(signer, {
    address: CONTRACT_ADDRESS,
    abi: TIK_ABI,
    functionName: "arbiterRelease",
    args: [jobId, worker],
  });

export const completeJob = (signer: Signer, jobId: bigint) =>
  sendContractTx(signer, {
    address: CONTRACT_ADDRESS,
    abi: TIK_ABI,
    functionName: "completeAndSplit",
    args: [jobId],
  });

export const releaseJob = (signer: Signer, jobId: bigint) =>
  sendContractTx(signer, {
    address: CONTRACT_ADDRESS,
    abi: TIK_ABI,
    functionName: "releaseAfterDeadline",
    args: [jobId],
  });

export const refundJob = (signer: Signer, jobId: bigint) =>
  sendContractTx(signer, {
    address: CONTRACT_ADDRESS,
    abi: TIK_ABI,
    functionName: "refund",
    args: [jobId],
  });

export async function getEscrowMilestones(escrow: Address): Promise<EscrowMilestone[]> {
  return (await publicClient.readContract({
    address: escrow,
    abi: JOB_ESCROW_ABI,
    functionName: "getMilestones",
  })) as unknown as EscrowMilestone[];
}

export const resolveDisputeToClient = (signer: Signer, job: Job, milestoneIndex: number) =>
  sendContractTx(signer, {
    address: job.escrow,
    abi: JOB_ESCROW_ABI,
    functionName: "resolveDispute",
    args: [BigInt(milestoneIndex), job.terms.client],
  });
