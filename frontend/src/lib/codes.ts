import { bytesToHex, stringToBytes, type Hex } from "viem";
import { CONTRACT_ADDRESS } from "./config.ts";
import { L } from "./i18n.ts";

/**
 * On-site codes using pure WebCrypto (no Node Buffer dependency):
 * - Code 1 (arrival): 12-char Crockford Base32 (60 bits), typed in person. Moves NO money.
 * - End-of-day QR: 32-byte random hex secret (256 bits), scanned to release full share.
 * Only SHA-256 hashes go on-chain via setCodes().
 */
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
export const CODE_LENGTH = 12;

export const CODE_ARRIVAL = 0;
export const CODE_FINAL = 1;
export const CODES = 2;

export const codeLabel = (k: number) =>
  L(
    ["Kod 1 · varış (elden verilir)", "Gün sonu QR · ödeme"][k],
    ["Code 1 · arrival (given in person)", "End-of-day QR · payment"][k],
  );

const storageKey = (jobId: bigint | number) => `tik.monad.codes.${CONTRACT_ADDRESS}.${jobId}`;
const memory = new Map<string, string[]>();

export function randomArrivalCode(): string {
  const b = new Uint8Array(CODE_LENGTH);
  crypto.getRandomValues(b);
  return Array.from(b, (x) => ALPHABET[x & 31]).join("");
}

export function randomFinalSecret(): string {
  const b = new Uint8Array(32);
  crypto.getRandomValues(b);
  return bytesToHex(b).slice(2);
}

export function normalizeCode(input: string): string | null {
  const s = input
    .toUpperCase()
    .replace(/[^0-9A-Z]/g, "")
    .replace(/O/g, "0")
    .replace(/[IL]/g, "1");
  if (s.length !== CODE_LENGTH) return null;
  return [...s].every((c) => ALPHABET.includes(c)) ? s : null;
}

export const formatCode = (code: string) => code.match(/.{1,4}/g)?.join("-") ?? code;

export const codeHexBytes = (code: string): Hex => bytesToHex(stringToBytes(code));

export async function sha256Hex(bytes: Uint8Array): Promise<Hex> {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const digest = await crypto.subtle.digest("SHA-256", copy);
  return bytesToHex(new Uint8Array(digest));
}

export async function makeCodes(stakeholderCount: number): Promise<{ codes: string[]; commitments: Hex[] }> {
  const codes: string[] = [];
  for (let i = 0; i < stakeholderCount; i++) {
    codes.push(randomArrivalCode(), randomFinalSecret());
  }
  const commitments = await Promise.all(codes.map((c) => sha256Hex(stringToBytes(c))));
  return { codes, commitments };
}

export function saveCodes(jobId: bigint | number, codes: string[]) {
  try {
    localStorage.setItem(storageKey(jobId), JSON.stringify(codes));
  } catch {
    /* ignore */
  }
  memory.set(String(jobId), codes);
}

export function loadCodes(jobId: bigint | number): string[] | null {
  const m = memory.get(String(jobId));
  if (m) return m;
  try {
    const raw = localStorage.getItem(storageKey(jobId));
    return raw ? (JSON.parse(raw) as string[]) : null;
  } catch {
    return null;
  }
}

export const encodeQr = (p: { jobId: bigint; worker: string; secret: string }) =>
  `TIK:${p.jobId}:${p.worker.toLowerCase()}:${p.secret.toLowerCase()}`;

export function decodeQr(text: string): { jobId: bigint; worker: string; secret: string } | null {
  const m = text.trim().match(/^TIK:(\d+):(0x[0-9a-fA-F]{40}):([0-9a-fA-F]{64})$/);
  return m ? { jobId: BigInt(m[1]), worker: m[2].toLowerCase(), secret: m[3].toLowerCase() } : null;
}

export interface LocationReading {
  lat: number;
  lng: number;
  at: number;
  salt: string;
}

export async function commitReading(
  r: Omit<LocationReading, "salt">,
): Promise<{ reading: LocationReading; hash: Hex }> {
  const saltBytes = new Uint8Array(16);
  crypto.getRandomValues(saltBytes);
  const salt = bytesToHex(saltBytes).slice(2);
  const reading = { ...r, salt };
  const payload = stringToBytes(`${r.lat.toFixed(6)},${r.lng.toFixed(6)},${r.at},${salt}`);
  const hash = await sha256Hex(payload);
  return { reading, hash };
}

export function saveReading(jobId: bigint, worker: string, reading: LocationReading) {
  const k = `tik.monad.readings.${CONTRACT_ADDRESS}.${jobId}.${worker.toLowerCase()}`;
  try {
    const list = JSON.parse(localStorage.getItem(k) ?? "[]") as LocationReading[];
    list.push(reading);
    localStorage.setItem(k, JSON.stringify(list));
  } catch {
    /* ignore */
  }
}

export function distanceM(lat1: number, lng1: number, lat2: number, lng2: number) {
  const R = 6_371_000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}
