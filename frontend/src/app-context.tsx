import { createContext, useContext } from "react";
import type { Balances, Signer } from "./lib/chain.ts";

export type Tab = "jobs" | "create" | "ramp";

export interface Telemetry {
  latencyMs: number;
  syncUsed: boolean;
  hash: string;
}

export interface AppState {
  signer: Signer | null;
  activeKey: string;
  selectRole: (key: string) => void;
  demo: Record<string, Signer>;
  wallet: Signer | null;
  balances: Balances | null;
  refreshBalances: () => Promise<void>;
  prepareAll: () => Promise<void>;
  setupMsg: string | null;
  needsSetup: boolean;
  tryPerMon: number;
  nameOf: (address: string) => string;
  lastTelemetry: Telemetry | null;
  jobsVersion: number;
  bumpJobs: () => void;
  goTo: (tab: Tab) => void;
}

export const AppCtx = createContext<AppState>(null as unknown as AppState);
export const useApp = () => useContext(AppCtx);
