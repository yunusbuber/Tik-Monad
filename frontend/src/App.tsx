import { RefreshCw, Sparkles, Wallet } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { AppCtx, type AppState, type Tab, type Telemetry } from "./app-context.tsx";
import { CreateJob } from "./components/CreateJob.tsx";
import { Jobs } from "./components/Jobs.tsx";
import { Ramp } from "./components/Ramp.tsx";
import { AsyncButton, CopyButton, RoleIcon, TikLogo, TikMark, useToast } from "./components/ui.tsx";
import {
  connectEvmWallet,
  getBalances,
  onWalletAccountChange,
  restoreEvmWallet,
  sendGasTo,
  setTxTelemetryHandler,
  shortAddr,
  type Balances,
  type Signer,
} from "./lib/chain.ts";
import { CONTRACT_ADDRESS, explorerAddress, IS_LOCAL } from "./lib/config.ts";
import { friendlyError } from "./lib/contract.ts";
import { getLang, L, setLang, subscribeLang } from "./lib/i18n.ts";
import { TRY_PER_MON } from "./lib/ramp.ts";
import { allRoles, loadDemoSigners, roleText } from "./lib/wallet.ts";

const LS_ACTIVE = "tik.monad.active";

export default function App() {
  const lang = useSyncExternalStore(subscribeLang, getLang);
  return <AppInner key={lang} />;
}

function AppInner() {
  const lang = getLang();
  const toast = useToast();
  const [demo] = useState(loadDemoSigners);
  const roles = allRoles();
  const [wallet, setWallet] = useState<Signer | null>(null);
  const [activeKey, setActiveKey] = useState<string>(() => {
    try {
      return localStorage.getItem(LS_ACTIVE) ?? "contractor";
    } catch {
      return "contractor";
    }
  });
  const [tab, setTab] = useState<Tab>("jobs");
  useEffect(() => { if (tab !== "jobs") window.scrollTo(0, 0); }, [tab]);
  const [balances, setBalances] = useState<Balances | null>(null);
  const [lastTelemetry, setLastTelemetry] = useState<Telemetry | null>(null);
  const [jobsVersion, setJobsVersion] = useState(0);
  const [setupMsg, setSetupMsg] = useState<string | null>(null);
  const setupRunning = useRef(false);

  useEffect(() => {
    setTxTelemetryHandler((info) => setLastTelemetry(info));
    return () => setTxTelemetryHandler(null);
  }, []);

  // MetaMask-first: restore an already-connected account on load and follow account switches,
  // so each person (employer, contractor, worker) acts from their own wallet.
  useEffect(() => {
    let alive = true;
    restoreEvmWallet().then((w) => {
      if (!alive || !w) return;
      setWallet(w);
      setActiveKey("wallet");
    });
    const off = onWalletAccountChange((w) => {
      setWallet(w);
      if (w) {
        setActiveKey("wallet");
        try { localStorage.setItem(LS_ACTIVE, "wallet"); } catch { /* ignore */ }
        toast("ok", `${L("Cüzdan değişti", "Wallet switched")}: ${shortAddr(w.address)}`);
      }
    });
    return () => {
      alive = false;
      off();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const signer: Signer | null = activeKey === "wallet" ? wallet : (demo[activeKey] ?? null);

  const selectRole = useCallback((key: string) => {
    setActiveKey(key);
    try {
      localStorage.setItem(LS_ACTIVE, key);
    } catch {
      /* ignore */
    }
  }, []);

  const refreshBalances = useCallback(async () => {
    if (!signer) return setBalances(null);
    try {
      setBalances(await getBalances(signer.address));
    } catch {
      setBalances(null);
    }
  }, [signer]);

  useEffect(() => {
    setBalances(null);
    refreshBalances();
  }, [refreshBalances]);

  const nameOf = useCallback(
    (address: string) => {
      const lower = address.toLowerCase();
      const role = roles.find((r) => demo[r.key]?.address.toLowerCase() === lower);
      if (role) return roleText(role).label;
      if (wallet && wallet.address.toLowerCase() === lower) return L("Cüzdanım", "My wallet");
      return shortAddr(address);
    },
    [demo, wallet, roles],
  );

  const prepareAll = useCallback(async () => {
    if (setupRunning.current) return;
    setupRunning.current = true;
    const entries = Object.entries(demo);
    try {
      let fundedCount = 0;
      for (const [i, [key, s]] of entries.entries()) {
        setSetupMsg(`${i + 1}/${entries.length} · ${nameOf(s.address)}`);
        const bal = await getBalances(s.address);
        const isClientRole = key === "client";
        const minThreshold = isClientRole
          ? IS_LOCAL
            ? 2_000_000_000_000_000_000n
            : 200_000_000_000_000_000n
          : IS_LOCAL
            ? 200_000_000_000_000_000n
            : 50_000_000_000_000_000n;
        const fundAmt = isClientRole ? (IS_LOCAL ? "10" : "0.5") : IS_LOCAL ? "1" : "0.1";
        if (bal.rawMon < minThreshold) {
          const tx = await sendGasTo(s.address, fundAmt, wallet);
          if (tx) fundedCount++;
        } else {
          fundedCount++;
        }
      }
      if (fundedCount === 0) {
        toast(
          "err",
          L(
            "MON göndermek için MetaMask bağla veya .env içine VITE_SPONSOR_KEY ekle.",
            "Connect MetaMask (or set VITE_SPONSOR_KEY) to fund demo accounts with MON.",
          ),
        );
        return;
      }

      toast(
        "ok",
        L(
          IS_LOCAL
            ? "Hazır! İşverene 10 MON, diğer rollere 1 MON yüklendi."
            : "Hazır! Demo hesaplarına test MON yüklendi.",
          IS_LOCAL
            ? "Ready! Employer funded with 10 MON, other roles with 1 MON."
            : "Ready! Demo accounts funded with test MON.",
        ),
      );
    } catch (e) {
      toast("err", friendlyError(e));
    } finally {
      setupRunning.current = false;
      setSetupMsg(null);
      await refreshBalances();
    }
  }, [demo, wallet, nameOf, toast, refreshBalances]);

  // "Set Up Demo" funds local demo roles; a real MetaMask wallet gets MON from the faucet instead.
  const needsSetup = signer?.kind === "demo" && balances !== null && balances.rawMon === 0n;

  const ctx: AppState = useMemo(
    () => ({
      signer,
      activeKey,
      selectRole,
      demo,
      wallet,
      balances,
      refreshBalances,
      prepareAll,
      setupMsg,
      needsSetup,
      tryPerMon: TRY_PER_MON,
      nameOf,
      lastTelemetry,
      jobsVersion,
      bumpJobs: () => setJobsVersion((v) => v + 1),
      goTo: setTab,
    }),
    [signer, activeKey, selectRole, demo, wallet, balances, refreshBalances, prepareAll, setupMsg, needsSetup, nameOf, lastTelemetry, jobsVersion],
  );

  const contractLink = explorerAddress(CONTRACT_ADDRESS);

  const dock = (
      <div className="ph-dock-wrap">
        <div className="ph-capsule">
          <div className="ph-cap-roles" role="radiogroup" aria-label={L("Aktif rol", "Active role")}>
            {roles.map((r) => {
              const active = activeKey === r.key;
              return (
                <button
                  key={r.key}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  className={`ph-seg-btn ${active ? "active" : ""}`}
                  onClick={() => selectRole(r.key)}
                >
                  <RoleIcon role={r.key} size={13} />
                  <span>{roleText(r).label}</span>
                </button>
              );
            })}
          </div>

          <span className="ph-cap-divider" aria-hidden="true" />

          {wallet ? (
            <button
              type="button"
              className={`ph-seg-btn ${activeKey === "wallet" ? "active" : ""}`}
              onClick={() => selectRole("wallet")}
            >
              <Wallet size={13} />
              <span className="mono">{shortAddr(wallet.address)}</span>
            </button>
          ) : (
            <AsyncButton
              className="ph-seg-btn wallet"
              onClick={async () => {
                try {
                  const w = await connectEvmWallet();
                  setWallet(w);
                  selectRole("wallet");
                  toast("ok", `${L("Bağlandı", "Connected")}: ${shortAddr(w.address)}`);
                } catch (e) {
                  toast("err", friendlyError(e));
                }
              }}
            >
              <Wallet size={13} />
              <span>MetaMask</span>
            </AsyncButton>
          )}

          <div className="spacer" />

          <div className="ph-cap-meta">
            {setupMsg ? (
              <span className="row" style={{ gap: 6, fontSize: 12 }}>
                <span className="spinner" /> {setupMsg}
              </span>
            ) : (
              <>
                {signer && (
                  <span className="mono small muted">{shortAddr(signer.address)}</span>
                )}
                {signer && <CopyButton text={signer.address} title={shortAddr(signer.address)} />}
                <AsyncButton className="icon-btn" onClick={refreshBalances} title={L("Yenile", "Refresh")}>
                  <RefreshCw size={13} />
                </AsyncButton>
              </>
            )}
          </div>
        </div>
      </div>
  );

  return (
    <AppCtx.Provider value={ctx}>
      {/* Floating Phantom-style Navbar */}
      <header className="ph-nav-wrap sky-nav">
        <nav className="ph-nav">
          <button type="button" className="ph-brand" onClick={() => { setTab("jobs"); window.scrollTo(0, 0); }} aria-label="TIK home">
            <TikLogo tone="light" height={34} />
          </button>

          <div className="ph-nav-pill" role="tablist">
            {(
              [
                ["jobs", L("İşler", "Jobs")],
                ["create", L("Yeni İş", "New Job")],
                ["ramp", "TRY ⇄ MON"],
              ] as [Tab, string][]
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                role="tab"
                aria-selected={tab === k}
                className={`ph-nav-item ${tab === k ? "active" : ""}`}
                onClick={() => {
                  setTab(k);
                  if (k === "jobs") requestAnimationFrame(() => document.getElementById("jobs-list")?.scrollIntoView());
                  else window.scrollTo(0, 0);
                }}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="ph-nav-right">
            <button
              type="button"
              className="ph-circle-btn mono"
              onClick={() => setLang(lang === "en" ? "tr" : "en")}
              title={L("Switch to English", "Türkçe'ye geç")}
            >
              {lang === "en" ? "TR" : "EN"}
            </button>

            {needsSetup ? (
              <AsyncButton className="ph-cta-pill" onClick={prepareAll}>
                <Sparkles size={14} />
                <span>{L("Demo'yu Hazırla", "Set Up Demo")}</span>
              </AsyncButton>
            ) : (
              <button type="button" className="ph-cta-pill tabular" onClick={() => setTab("ramp")}>
                {balances ? `${Number(balances.mon).toFixed(2)} MON` : "TIK"}
              </button>
            )}
          </div>
        </nav>
      </header>

      <main className="ph-main">
        {tab !== "jobs" && (
          <>
            <div className="tool-heading">
              <h1>{tab === "create" ? L("Yeni iş oluştur", "Create a job") : "TRY ⇄ MON"}</h1>
              <p>{tab === "create"
                ? L("Payları belirle, tek tıkla iş sözleşmeni oluştur.", "Set each share and create your escrow in one click.")
                : L("Demo modunda TL ve IBAN işlemleri simüle edilir.", "Demo mode simulates TRY payments and bank transfers.")}</p>
            </div>
            {dock}
          </>
        )}
        {tab === "jobs" && <Jobs dock={dock} />}
        {tab === "create" && <CreateJob />}
        {tab === "ramp" && <Ramp />}
      </main>

      <footer className="ph-footer">
        <TikMark size={24} />
        <span className="ph-foot-brand">TIK</span>
        <span className="dot">·</span>
        <span>{L("İzole JobEscrow · %5 komisyon", "Isolated JobEscrow · 5% fee")}</span>
        {contractLink && (
          <>
            <span className="dot">·</span>
            <a href={contractLink} target="_blank" rel="noreferrer" className="mono">
              {L("Kontrat", "Contract")} ↗
            </a>
          </>
        )}
      </footer>
    </AppCtx.Provider>
  );
}
