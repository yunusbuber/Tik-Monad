import { ArrowRight, Check, Plus, RefreshCw, Sparkles, Zap } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { useApp } from "../app-context.tsx";
import { IS_DEPLOYED } from "../lib/config.ts";
import { friendlyError, JobStatus, listJobs, type Job } from "../lib/contract.ts";
import { L } from "../lib/i18n.ts";
import { JobCard } from "./JobCard.tsx";
import { AsyncButton, TikMark } from "./ui.tsx";

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export function Jobs({ dock }: { dock: React.ReactNode }) {
  const { signer, activeKey, selectRole, demo, jobsVersion, goTo, needsSetup, prepareAll, nameOf } = useApp();
  const [jobs, setJobs] = useState<Job[] | null>(null);
  const [onlyMine, setOnlyMine] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!IS_DEPLOYED) {
      setJobs([]);
      return;
    }
    try {
      setJobs(await listJobs());
      setError(null);
    } catch (e) {
      setError(friendlyError(e));
    }
  }, []);

  useEffect(() => {
    load();
    const t = setInterval(load, 8_000);
    return () => clearInterval(t);
  }, [load, jobsVersion]);

  const me = signer?.address.toLowerCase();
  const visible = (jobs ?? []).filter(
    (j) =>
      !onlyMine ||
      (!!me &&
        (same(j.terms.client, me) ||
          same(j.contractor, me) ||
          same(j.terms.arbiter, me) ||
          j.stakeholders.some((s) => same(s.account, me)))),
  );

  // Dynamic single next step wired into the hero pill button
  const latest = jobs?.[0];
  const roleKeyOf = (addr: string) =>
    Object.entries(demo).find(([, s]) => same(s.address, addr))?.[0] ?? null;
  // With MetaMask active the user acts from their own wallet: never silently switch to a demo role.
  const walletMode = activeKey === "wallet";
  const startCreate = () => {
    if (!walletMode) selectRole("contractor");
    goTo("create");
  };

  let heroHint = L(
    "Kısa süreli işlerde para aracıda değil, her işin kendi izole kontratında.",
    "Short-term gig funds stay in an isolated smart contract — never with a middleman.",
  );
  let heroCta = L("Yeni İş Oluştur", "Create a Job");
  let heroAction: () => void = startCreate;
  let heroAsync = false;

  if (needsSetup) {
    heroHint = L(
      "Başlamak için tek tıkla demo hesaplarına native MON yükle.",
      "One click to fund all demo accounts with native MON.",
    );
    heroCta = L("Demo'yu Hazırla", "Set Up Demo");
    heroAction = prepareAll;
    heroAsync = true;
  } else if (latest) {
    if (latest.status === JobStatus.PendingApproval) {
      const pending = latest.stakeholders.find((s) => !s.accepted);
      const pendingKey = pending ? roleKeyOf(pending.account) : null;
      if (!walletMode && pendingKey && activeKey !== pendingKey) {
        heroHint = L(
          `${nameOf(pending!.account)} payını onaylamalı — onay olmadan fonlama kilitlidir.`,
          `${nameOf(pending!.account)} must accept their share before funding unlocks.`,
        );
        heroCta = `${nameOf(pending!.account)} →`;
        heroAction = () => selectRole(pendingKey);
      } else {
        heroHint = L(
          "Aşağıdaki 'Payımı Onayla' butonuna tıkla.",
          "Click 'Accept My Share' on the job card below.",
        );
        heroCta = L("İşe Git", "View Job");
        heroAction = () => document.getElementById("jobs-list")?.scrollIntoView({ behavior: "smooth" });
      }
    } else if (latest.status === JobStatus.Approved) {
      heroHint = L(
        "Tüm paylar onaylandı. İşveren şimdi parayı JobEscrow'a kilitleyebilir.",
        "All shares accepted. Employer can now lock funds in JobEscrow.",
      );
      if (!walletMode && activeKey !== "client") {
        heroCta = L("İşveren'e Geç", "Switch to Employer");
        heroAction = () => selectRole("client");
      } else {
        heroCta = L("Aşağıdan Kilitle", "Lock Funds Below");
        heroAction = () => document.getElementById("jobs-list")?.scrollIntoView({ behavior: "smooth" });
      }
    } else if (latest.status === JobStatus.Funded && latest.commitments.length === 0) {
      heroHint = L(
        "Para kilitlendi! İhaleci şimdi Kod 1 ve Ödeme QR'ını oluştursun.",
        "Funds locked! Contractor can now generate Code 1 & Payment QR.",
      );
      if (!walletMode && activeKey !== "contractor") {
        heroCta = L("İhaleci'ye Geç", "Switch to Contractor");
        heroAction = () => selectRole("contractor");
      } else {
        heroCta = L("Kodları Oluştur", "Create Codes Below");
        heroAction = () => document.getElementById("jobs-list")?.scrollIntoView({ behavior: "smooth" });
      }
    } else if (latest.status === JobStatus.Funded) {
      const unpaid = latest.stakeholders.find((s) => !same(s.account, latest.contractor) && !s.released);
      const wKey = unpaid ? roleKeyOf(unpaid.account) : null;
      heroHint = L(
        "Kodlar hazır! Çalışan Kod 1 ile varışını kanıtlasın, QR ile tam payını alsın.",
        "Codes ready! Worker checks in with Code 1 and claims full payout via QR.",
      );
      if (!walletMode && wKey && activeKey !== wKey) {
        heroCta = `${nameOf(unpaid!.account)} →`;
        heroAction = () => selectRole(wKey);
      } else {
        heroCta = L("Aşağıdan Devam Et", "Continue Below");
        heroAction = () => document.getElementById("jobs-list")?.scrollIntoView({ behavior: "smooth" });
      }
    } else if (latest.status === JobStatus.Completed) {
      heroHint = L(
        "İş tamamlandı! TRY ⇄ MON sekmesinden çekimi simüle edebilirsin.",
        "Job complete! Simulate a withdrawal in TRY ⇄ MON.",
      );
      heroCta = "TRY ⇄ MON →";
      heroAction = () => goTo("ramp");
    }
  }

  const showShowcase = !jobs || jobs.length === 0;

  return (
    <div className="ph-stack-page">
      <section className="ph-hero-stage">
        <div className="ph-hero-content">
          <span className="ph-hero-eyebrow">
            <Zap size={16} fill="currentColor" /> {L("%5 komisyon", "5% fee")}
          </span>
          <h1 className="ph-hero-title">
            {L("İşini bitir,", "Gig payments,")}
            <br />
            {L("tık diye kazan.", "in a tick.")}
          </h1>
          <p className="ph-hero-sub">{heroHint}</p>

          {heroAsync ? (
            <AsyncButton className="ph-hero-cta" onClick={async () => heroAction()}>
              <Sparkles size={17} />
              <span>{heroCta}</span>
            </AsyncButton>
          ) : (
            <button type="button" className="ph-hero-cta" onClick={heroAction}>
              <span>{heroCta}</span>
              <ArrowRight size={17} />
            </button>
          )}
        </div>

        <img className="sky-wallet" src="/flight.svg" alt="" />
      </section>

      {/* Authentic TIK 3-Card Solid-Fill Showcase (#AB9FF2, #1C1C1C, #E9E8EA) */}
      {showShowcase && (
        <section className="ph-bento-3" aria-label={L("Nasıl çalışır", "How it works")}>
          {/* Card 1: Periwinkle */}
          <div className="ph-card-solid ph-c-lav">
            <div className="ph-card-head">
              <span className="ph-step-idx mono">01</span>
              <h3>{L("Payını onayla, güvenle başla.", "Sign your share before funding.")}</h3>
            </div>
            <div className="ph-mini-phone">
              <div className="ph-mini-toast">
                <span className="ph-ok-dot">
                  <Check size={10} strokeWidth={3} />
                </span>
                <span>{L("Çevirmen %30 onayladı", "Interpreter signed 30%")}</span>
              </div>
              <div className="ph-mini-amt tabular">
                1.00 <small>MON</small>
              </div>
              <div className="ph-mini-split">
                <i style={{ width: "40%", background: "#AB9FF2" }} />
                <i style={{ width: "30%", background: "#2DD4A0" }} />
                <i style={{ width: "30%", background: "#60A5FA" }} />
              </div>
              <div className="ph-mini-sub">40% · 30% · 30% · {L("%5 platform", "5% fee")}</div>
            </div>
          </div>

          {/* Card 2: Charcoal */}
          <div className="ph-card-solid ph-c-dark">
            <div className="ph-card-head">
              <span className="ph-step-idx mono dark">02</span>
              <h3>{L("Kod 1 ile gel, QR ile al.", "Check in once, claim via QR.")}</h3>
            </div>
            <div className="ph-flow-preview">
              <div className="ph-code-chip mono">K7M2-QX9F-4B3T</div>
              <div className="ph-mark-wrap">
                <TikMark size={64} />
              </div>
              <div className="ph-qr-chip">
                <Zap size={12} /> {L("Gün Sonu QR · 0.6s", "End-of-Day QR · 0.6s")}
              </div>
            </div>
          </div>

          {/* Card 3: Warm Stone */}
          <div className="ph-card-solid ph-c-stone">
            <div className="ph-card-head">
              <span className="ph-step-idx mono stone">03</span>
              <h3>{L("İş bitince tek tıkla hesabında.", "Settled in one atomic tx.")}</h3>
            </div>
            <div className="ph-receipt-card">
              <div className="ph-receipt-top">
                <span className="mono small muted">{L("ÖDEME MAKBUZU", "PAYOUT RECEIPT")}</span>
                <span className="ph-receipt-badge">
                  <Check size={11} strokeWidth={3} /> {L("Ödendi", "Paid")}
                </span>
              </div>
              <div className="ph-receipt-amt tabular">
                1.00 <small>MON</small>
              </div>
              <div className="ph-receipt-rows">
                <div>
                  <span>{L("İhaleci", "Lead")}</span>
                  <b className="tabular">0.38 MON</b>
                </div>
                <div>
                  <span>{L("Çalışanlar", "Crew")}</span>
                  <b className="tabular">0.57 MON</b>
                </div>
                <div>
                  <span>{L("Platform (%5)", "Platform (5%)")}</span>
                  <b className="tabular" style={{ color: "#3c315b" }}>0.05 MON</b>
                </div>
              </div>
            </div>
          </div>
        </section>
      )}

      {/* Jobs Section */}
      <section id="jobs-list" className="ph-jobs-section">
        {dock}
        <div className="ph-section-head">
          <div className="row" style={{ gap: 10 }}>
            <h2>{L("İşler", "Jobs")}</h2>
            {jobs && <span className="count-pill tabular">{visible.length}</span>}
            <label className="mini-toggle">
              <input type="checkbox" checked={onlyMine} onChange={(e) => setOnlyMine(e.target.checked)} />
              <span>{L("Sadece benimkiler", "Only mine")}</span>
            </label>
          </div>
          <div className="row" style={{ gap: 8 }}>
            <AsyncButton className="btn soft sm btn-pill" onClick={load}>
              <RefreshCw size={13} /> {L("Yenile", "Refresh")}
            </AsyncButton>
            <button
              type="button"
              className="btn btn-pill sm"
              onClick={startCreate}
            >
              <Plus size={14} /> {L("Yeni İş", "New Job")}
            </button>
          </div>
        </div>

        {error && (
          <div className="callout err">
            <span role="alert">{error}</span>
            <button className="btn soft sm btn-pill" onClick={load}>
              {L("Tekrar dene", "Retry")}
            </button>
          </div>
        )}

        {jobs === null && !error && (
          <div className="card empty">{L("Yükleniyor…", "Loading jobs…")}</div>
        )}

        {jobs && visible.length === 0 && (
          <div className="card empty-clean">
            <p className="muted" style={{ margin: 0 }}>
              {L("Henüz aktif iş yok. 2 saniyede ilk işini aç.", "No active jobs yet. Create one in 2 seconds.")}
            </p>
            <button
              type="button"
              className="btn btn-pill"
              onClick={startCreate}
            >
              <Plus size={15} /> {L("İlk İşi Oluştur", "Create First Job")}
            </button>
          </div>
        )}

        <div className="stack-lg">
          {visible.map((j) => (
            <JobCard key={String(j.id)} job={j} onChange={load} />
          ))}
        </div>
      </section>
    </div>
  );
}
