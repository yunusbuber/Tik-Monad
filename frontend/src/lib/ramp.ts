import type { Address } from "viem";
import { CONTRACT_ADDRESS } from "./config.ts";

export const TRY_PER_MON = 120;
export const SPREAD_BPS = 25; // 0.25%
export const BURN_ADDRESS = "0x000000000000000000000000000000000000dEaD" as Address;

export interface RampTx {
  id: string;
  direction: "deposit" | "withdraw";
  account: string;
  amountIn: string;
  amountOut: string;
  txHash: string;
  at: string;
  iban?: string;
}

const LS_KEY = () => `tik.monad.ramp.${CONTRACT_ADDRESS}`;

export function loadRampHistory(account: string): RampTx[] {
  try {
    const all = JSON.parse(localStorage.getItem(LS_KEY()) ?? "[]") as RampTx[];
    return all.filter((x) => x.account.toLowerCase() === account.toLowerCase());
  } catch {
    return [];
  }
}

export function saveRampTx(tx: RampTx) {
  try {
    const all = JSON.parse(localStorage.getItem(LS_KEY()) ?? "[]") as RampTx[];
    all.unshift(tx);
    localStorage.setItem(LS_KEY(), JSON.stringify(all.slice(0, 50)));
  } catch {
    /* ignore */
  }
}

export function quoteTryToMon(tryAmount: number) {
  const grossMon = tryAmount / TRY_PER_MON;
  const feeTry = (tryAmount * SPREAD_BPS) / 10_000;
  const netMon = grossMon * (1 - SPREAD_BPS / 10_000);
  return { netMon, feeTry, rate: TRY_PER_MON };
}

export function quoteMonToTry(monAmount: number) {
  const feeMon = (monAmount * SPREAD_BPS) / 10_000;
  const netTry = (monAmount - feeMon) * TRY_PER_MON;
  return { netTry, feeMon, rate: TRY_PER_MON };
}

export function isValidTrIban(input: string): boolean {
  const clean = input.replace(/\s+/g, "").toUpperCase();
  if (!/^TR\d{24}$/.test(clean)) return false;
  const rearranged = clean.slice(4) + clean.slice(0, 4);
  const digits = rearranged.replace(/[A-Z]/g, (c) => String(c.charCodeAt(0) - 55));
  let mod = 0;
  for (let i = 0; i < digits.length; i++) {
    mod = (mod * 10 + Number(digits[i])) % 97;
  }
  return mod === 1;
}

export function sampleTestIban(): string {
  return "TR33 0006 1005 1978 6457 8413 26";
}
