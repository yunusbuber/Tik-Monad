import type { Address, Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import type { Signer } from "./chain.ts";
import { getLang } from "./i18n.ts";

export interface DemoRole {
  key: string;
  tr: { label: string; hint: string };
  en: { label: string; hint: string };
  custom?: boolean;
}

export const DEMO_ROLES: DemoRole[] = [
  {
    key: "client",
    tr: { label: "İşveren", hint: "Parayı escrow'a kilitler, işi kapatır" },
    en: { label: "Employer", hint: "Locks money in escrow, closes the job" },
  },
  {
    key: "contractor",
    tr: { label: "İhaleci", hint: "İşi tanımlar, sahada kodları verir" },
    en: { label: "Contractor", hint: "Defines the job, hands out on-site codes" },
  },
  {
    key: "w1",
    tr: { label: "İtalyanca Çevirmen", hint: "Kodu girer, QR ile payını alır" },
    en: { label: "Italian Interpreter", hint: "Enters Code 1, gets paid by QR" },
  },
  {
    key: "w2",
    tr: { label: "Kameraman", hint: "Kodu girer, QR ile payını alır" },
    en: { label: "Camera Operator", hint: "Enters Code 1, gets paid by QR" },
  },
  {
    key: "arbiter",
    tr: { label: "Hakem", hint: "Anlaşmazlıkta karar verir" },
    en: { label: "Arbiter", hint: "Decides disputes" },
  },
];

export const roleText = (r: DemoRole) => (getLang() === "en" ? r.en : r.tr);

const LS_KEY = "tik.monad.demo.v1";
const LS_CUSTOM = "tik.monad.roles.v1";

export function loadCustomRoles(): DemoRole[] {
  try {
    const list = JSON.parse(localStorage.getItem(LS_CUSTOM) ?? "[]") as { key: string; label: string }[];
    return list.map(customRole);
  } catch {
    return [];
  }
}

function customRole({ key, label }: { key: string; label: string }): DemoRole {
  return {
    key,
    tr: { label, hint: "Kodu girer, QR ile payını alır" },
    en: { label, hint: "Enters Code 1, gets paid by QR" },
    custom: true,
  };
}

function saveCustomRoles(roles: DemoRole[]) {
  try {
    localStorage.setItem(LS_CUSTOM, JSON.stringify(roles.map((r) => ({ key: r.key, label: r.tr.label }))));
  } catch {
    /* ignore */
  }
}

export function addCustomRole(label: string): DemoRole {
  const role = customRole({ key: `c${Date.now().toString(36)}`, label: label.trim() });
  saveCustomRoles([...loadCustomRoles(), role]);
  return role;
}

export function removeCustomRole(key: string) {
  saveCustomRoles(loadCustomRoles().filter((r) => r.key !== key));
}

export const allRoles = () => [...DEMO_ROLES, ...loadCustomRoles()];

export function loadDemoSigners(): Record<string, Signer> {
  let keys: Record<string, string> = {};
  try {
    keys = JSON.parse(localStorage.getItem(LS_KEY) ?? "{}");
  } catch {
    keys = {};
  }
  let changed = false;
  const out: Record<string, Signer> = {};
  for (const r of allRoles()) {
    let pk = keys[r.key] as Hex | undefined;
    if (!pk || !/^0x[0-9a-fA-F]{64}$/.test(pk)) {
      pk = generatePrivateKey();
      keys[r.key] = pk;
      changed = true;
    }
    const account = privateKeyToAccount(pk);
    out[r.key] = {
      address: account.address as Address,
      label: r.tr.label,
      kind: "demo",
      account,
    };
  }
  if (changed) {
    try {
      localStorage.setItem(LS_KEY, JSON.stringify(keys));
    } catch {
      /* ignore */
    }
  }
  return out;
}
