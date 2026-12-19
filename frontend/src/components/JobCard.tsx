import {
  Bell,
  Check,
  ChevronDown,
  Circle,
  Gavel,
  KeyRound,
  Lock,
  MapPin,
  QrCode,
  ScanLine,
  TriangleAlert,
  Users,
} from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import type { Address } from "viem";
import { useApp } from "../app-context.tsx";
import { cameraMessage, cameraSupport, requestCameraAccess } from "../lib/camera.ts";
import type { Signer, TxResult } from "../lib/chain.ts";
import {
  CODE_ARRIVAL,
  CODE_FINAL,
  CODE_LENGTH,
  CODES,
  commitReading,
  decodeQr,
  distanceM,
  encodeQr,
  formatCode,
  loadCodes,
  makeCodes,
  normalizeCode,
  saveCodes,
  saveReading,
} from "../lib/codes.ts";
import { CONTRACT_ADDRESS, explorerAddress, FEE_PERCENT, FEE_RECIPIENT } from "../lib/config.ts";
import {
  acceptJob,
  ALERT_LEFT_AREA,
  ALERT_REPORTED_ABSENT,
  arbiterConfirmArrival,
  arbiterRelease,
  checkIn,
  claimPayment,
  completeJob,
  confirmPresenceAll,
  depositJob,
  friendlyError,
  fromE6,
  fromUnits,
  getEscrowMilestones,
  JobStatus,
  netShareOf,
  presenceWindow,
  refundJob,
  releaseJob,
  resolveDisputeToClient,
  setCodes,
  shareOf,
  statusLabel,
  submitLocation,
  type EscrowMilestone,
  type Job,
  type Stakeholder,
} from "../lib/contract.ts";
import { invalidateActivity, jobActivity, type Activity } from "../lib/events.ts";
import { L, locale } from "../lib/i18n.ts";
import { Modal, QrImage, QrScanner } from "./Qr.tsx";
import { AsyncButton, CopyButton, TxChip, useToast } from "./ui.tsx";

const COLORS = ["#7C63FF", "#10B981", "#0EA5E9", "#F59E0B", "#EC4899", "#8B5CF6"];
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const clock = (ms: number) => new Date(ms).toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" });
const mmss = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;
};
const lastAlert = (job: Job, worker: string, kind: number) =>
  [...job.alerts].reverse().find((a) => same(a.worker, worker) && a.kind === kind);

function useActivity(job: Job) {
  const sig = `${job.status}|${job.commitments.length}|${job.stakeholders
    .map((s) => `${s.accepted}${s.arrived}${s.checks}${s.released}${s.disputed}`)
    .join(",")}|${job.alerts.length}|${job.locations.length}|${job.clientRefundApproved}${job.contractorRefundApproved}`;
  const [list, setList] = useState<Activity[] | null>(null);
  useEffect(() => {
    let off = false;
    jobActivity(job.id).then((l) => !off && setList(l));
    return () => {
      off = true;
    };
  }, [job.id, sig]);
  return list;
}

function useRun(onChange: () => Promise<void>) {
  const toast = useToast();
  const { refreshBalances } = useApp();
  return async (label: string, fn: () => Promise<TxResult>) => {
    try {
      const tx = await fn();
      toast("ok", label, { hash: tx.hash, latencyMs: tx.latencyMs, syncUsed: tx.syncUsed });
      invalidateActivity();
      await Promise.all([onChange(), refreshBalances()]);
      return true;
    } catch (e) {
      toast("err", friendlyError(e));
      return false;
    }
  };
}

async function askFieldPermissions() {
  try {
    if (typeof Notification !== "undefined" && Notification.permission === "default") {
      await Notification.requestPermission();
    }
  } catch {
    /* ignore */
  }
  await requestCameraAccess();
}

export function JobCard({ job, onChange }: { job: Job; onChange: () => Promise<void> }) {
  const { signer, nameOf, tryPerMon, balances, goTo } = useApp();
  const run = useRun(onChange);
  const activity = useActivity(job);
  const t = job.terms;
  const me = signer?.address ?? "";
  const isClient = !!me && same(me, t.client);
  const isContractor = !!me && same(me, job.contractor);
  const isArbiter = !!me && same(me, t.arbiter);
  const myStake = job.stakeholders.find((s) => !!me && same(s.account, me));
  const isWorker = !!myStake && !isContractor;
  const deadline = new Date(Number(t.deadline) * 1000);
  const deadlinePassed = Date.now() >= deadline.getTime();
  const total = fromUnits(t.totalAmount);
  const accepted = job.stakeholders.filter((s) => s.accepted).length;
  const venue = { lat: fromE6(t.venueLatE6), lng: fromE6(t.venueLngE6) };

  const currentStep =
    job.status === JobStatus.PendingApproval
      ? 1
      : job.status === JobStatus.Approved
        ? 2
        : job.status === JobStatus.Funded
          ? 3
          : 4;

  const clientMon = isClient && balances ? Number(balances.mon) : null;
  const insufficient = clientMon !== null && clientMon < Number(fromUnits(t.totalAmount, 6));
  const escrowLink = explorerAddress(job.escrow);
  const tikLink = explorerAddress(CONTRACT_ADDRESS);

  const STEPS = [
    L("Tanımlandı", "Created"),
    `${L("Onay", "Approved")} (${accepted}/${job.stakeholders.length})`,
    "Escrow",
    L("Ödendi", "Paid"),
  ];

  return (
    <article className="card job-card">
      {/* Top Row: ID, Status, Total Amount */}
      <div className="job-top">
        <div>
          <div className="row" style={{ gap: 8 }}>
            <span className="job-id mono">#{String(job.id)}</span>
            <span
              className={`pill ${
                job.status === JobStatus.Completed
                  ? "ok"
                  : job.status === JobStatus.Refunded
                    ? "err"
                    : job.status === JobStatus.Funded
                      ? "purple"
                      : "warn"
              }`}
            >
              {statusLabel(job.status)}
            </span>
          </div>
          <div className="job-price tabular">
            {total} <small>MON</small>
            <span className="job-fiat">
              ≈ ₺{(Number(total) * tryPerMon).toLocaleString(locale(), { maximumFractionDigits: 0 })}
            </span>
          </div>
        </div>

        <div className="job-escrow-chip">
          <span className="k">JobEscrow</span>
          <span className="row" style={{ gap: 4 }}>
            {escrowLink ? (
              <a href={escrowLink} target="_blank" rel="noreferrer" className="mono small">
                {job.escrow.slice(0, 6)}…{job.escrow.slice(-4)} ↗
              </a>
            ) : (
              <span className="mono small">
                {job.escrow.slice(0, 6)}…{job.escrow.slice(-4)}
              </span>
            )}
            <CopyButton text={job.escrow} />
          </span>
        </div>
      </div>

      {/* Slim proportional share bar */}
      <div className="share-bar">
        {job.stakeholders.map((s, idx) => (
          <div
            key={s.account}
            className="share-seg"
            style={{ width: `${s.shareBps / 100}%`, background: COLORS[idx % COLORS.length] }}
            title={`${nameOf(s.account)}: ${s.shareBps / 100}%`}
          />
        ))}
      </div>

      {/* Sleek 4-step milestone stepper */}
      {job.status !== JobStatus.Refunded && (
        <div className="progress-row">
          {STEPS.map((label, i) => {
            const state = i < currentStep ? "done" : i === currentStep ? "now" : "";
            return (
              <div key={label} className={`prog-step ${state}`}>
                <div className="prog-node-row">
                  <span className="prog-node">
                    {i < currentStep ? <Check size={10} strokeWidth={3.2} /> : <span className="prog-num">{i + 1}</span>}
                  </span>
                  <div className="prog-bar" />
                </div>
                <span className="prog-lbl">{label}</span>
              </div>
            );
          })}
        </div>
      )}

      {/* Primary Role Action Area — ONE obvious action */}
      {signer && job.status === JobStatus.PendingApproval && myStake && !myStake.accepted && (
        <div className="action-zone">
          <AsyncButton
            className="btn btn-pill btn-ok btn-block"
            onClick={() =>
              run(L("Payını onayladın!", "Share accepted!"), async () => {
                await askFieldPermissions();
                return acceptJob(signer, job.id);
              })
            }
          >
            <Check size={16} /> {L("Payımı Onayla", "Accept My Share")} · %{myStake.shareBps / 100}
          </AsyncButton>
        </div>
      )}

      {job.status === JobStatus.PendingApproval && isClient && (
        <div className="soft-note">
          <Lock size={15} />
          <span>
            {L(
              "Çalışanların tamamı onaylamadan fonlama kontratta kilitli (NotAllAccepted).",
              "Funding is locked on-chain (NotAllAccepted) until all workers accept.",
            )}
          </span>
        </div>
      )}

      {signer && job.status === JobStatus.Approved && isClient && (
        <div className="action-zone">
          <AsyncButton
            className="btn btn-pill btn-block"
            disabled={insufficient}
            onClick={() =>
              run(L(`${total} MON JobEscrow'a kilitlendi!`, `${total} MON locked in JobEscrow!`), () =>
                depositJob(signer, job),
              )
            }
          >
            <Lock size={15} /> {L(`${total} MON'u JobEscrow'a Kilitle`, `Lock ${total} MON in JobEscrow`)}
          </AsyncButton>
          {insufficient && (
            <button type="button" className="btn soft btn-pill sm" onClick={() => goTo("ramp")}>
              {L("Bakiye yetersiz · TRY ⇄ MON yükle →", "Insufficient balance · Top up →")}
            </button>
          )}
        </div>
      )}

      {signer && job.status === JobStatus.Funded && isContractor && (
        <ContractorPanel job={job} signer={signer} run={run} />
      )}
      {signer && job.status === JobStatus.Funded && isWorker && myStake && (
        <WorkerPanel job={job} me={myStake} signer={signer} run={run} />
      )}
      {signer && job.status === JobStatus.Funded && isArbiter && job.locations.length > 0 && (
        <ArbiterPanel job={job} signer={signer} run={run} />
      )}
      {signer && isArbiter && job.stakeholders.some((s) => s.disputed) && (
        <DisputePanel job={job} signer={signer} run={run} />
      )}

      {signer && job.status === JobStatus.Funded && isClient && (
        <div className="action-zone">
          <AsyncButton
            className="btn btn-pill btn-ok btn-block"
            onClick={() =>
              run(L("İş kapandı, herkes tek işlemde ödendi!", "Job closed atomically!"), () =>
                completeJob(signer, job.id),
              )
            }
          >
            <Check size={16} /> {L("İşi Kapat · Herkese Öde", "Close Job · Pay Everyone")}
          </AsyncButton>
        </div>
      )}

      {signer && job.status === JobStatus.Funded && deadlinePassed && (
        <div className="action-zone">
          <AsyncButton
            className="btn soft btn-pill btn-block"
            onClick={() => run(L("Son tarih dağıtımı yapıldı", "Deadline payout executed"), () => releaseJob(signer, job.id))}
          >
            {L("Son tarih doldu · Dağıtımı Başlat", "Deadline passed · Execute Payout")}
          </AsyncButton>
        </div>
      )}

      {job.status === JobStatus.Completed && myStake && myStake.released && (
        <div className="soft-note ok">
          <Check size={15} />
          <span>
            {L(
              `${fromUnits(myStake.paid)} MON hesabında (%${FEE_PERCENT} komisyon düşüldü).`,
              `${fromUnits(myStake.paid)} MON received (${FEE_PERCENT}% fee applied).`,
            )}
          </span>
          <div className="spacer" />
          <button type="button" className="btn soft sm btn-pill" onClick={() => goTo("ramp")}>
            {L("IBAN'a çek →", "Withdraw →")}
          </button>
        </div>
      )}

      {/* Clean Stakeholder Rows */}
      <div className="stake-list">
        {job.stakeholders.map((s, idx) => {
          const contractorRow = same(s.account, job.contractor);
          const color = COLORS[idx % COLORS.length];
          const status = s.released
            ? { cls: "ok", text: L("Ödendi", "Paid"), icon: <Check size={11} strokeWidth={3} /> }
            : s.disputed
              ? { cls: "err", text: L("Hakemde", "Disputed"), icon: <Gavel size={11} /> }
              : s.arrived
                ? { cls: "purple", text: L("Geldi", "Arrived"), icon: <Check size={11} strokeWidth={3} /> }
                : !s.accepted
                  ? { cls: "warn", text: L("Onay bekliyor", "Pending"), icon: <Circle size={9} /> }
                  : { cls: "", text: L("Bekliyor", "Ready"), icon: <Circle size={9} /> };

          return (
            <div key={s.account} className={`stake-row ${me && same(s.account, me) ? "me" : ""}`}>
              <span className="stake-dot" style={{ background: color }} />
              <div className="stake-name">
                <b>{nameOf(s.account)}</b>
                {contractorRow && <span className="mini-tag">{L("ihaleci", "lead")}</span>}
              </div>
              <span className={`pill ${status.cls}`}>
                {status.icon} {status.text}
              </span>
              <span className="stake-val tabular">
                <b>{fromUnits(shareOf(job, s))}</b> <span className="muted small">MON</span>
                <span className="muted small" style={{ marginLeft: 6 }}>%{s.shareBps / 100}</span>
              </span>
            </div>
          );
        })}
      </div>

      {/* Everything secondary tucked neatly inside ONE collapsible drawer */}
      <details className="details-drawer">
        <summary>
          <span>{L("Detaylar · Konum, Kontrat & Zincir Kaydı", "Details · Location, Contract & Record")}</span>
          <ChevronDown size={15} className="chev" />
        </summary>
        <div className="details-body">
          <div className="meta-line small muted">
            <span>
              {L("Vardiya", "Shift")} <b>{clock(Number(t.workStart) * 1000)}–{clock(Number(t.workEnd) * 1000)}</b>
            </span>
            <span>·</span>
            <span>
              {L("Son tarih", "Deadline")} <b>{deadline.toLocaleString(locale(), { dateStyle: "short", timeStyle: "short" })}</b>
            </span>
            <span>·</span>
            <span>
              {L("Hakem", "Arbiter")} <b>{nameOf(t.arbiter)}</b>
            </span>
            <span>·</span>
            <a
              href={`https://www.openstreetmap.org/?mlat=${venue.lat}&mlon=${venue.lng}#map=16/${venue.lat}/${venue.lng}`}
              target="_blank"
              rel="noreferrer"
            >
              {L("Harita", "Map")} ({t.radiusM} m)
            </a>
            <span>·</span>
            <span className="mono">
              {L(`%${FEE_PERCENT} komisyon`, `${FEE_PERCENT}% fee`)} → {FEE_RECIPIENT.slice(0, 6)}…{FEE_RECIPIENT.slice(-4)}
            </span>
            <span>·</span>
            {tikLink ? (
              <a href={tikLink} target="_blank" rel="noreferrer" className="mono">
                Tik {CONTRACT_ADDRESS.slice(0, 6)}… ↗
              </a>
            ) : (
              <span className="mono">Tik {CONTRACT_ADDRESS.slice(0, 6)}…</span>
            )}
          </div>

          {signer && job.status === JobStatus.Funded && isWorker && myStake && !myStake.released && (
            <LocationStrip job={job} me={myStake} signer={signer} run={run} venue={venue} />
          )}

          {signer && job.status === JobStatus.Funded && (isClient || isContractor) && (
            <div className="row">
              <AsyncButton
                className="btn soft sm btn-pill"
                onClick={() =>
                  run(L("İptal onayı kaydedildi (2 taraf onaylayınca uygulanır)", "Refund consent recorded (needs 2 signatures)"), () =>
                    refundJob(signer, job.id),
                  )
                }
              >
                {L("Karşılıklı İptal", "Mutual Refund")}
                {job.clientRefundApproved || job.contractorRefundApproved ? " (1/2)" : ""}
              </AsyncButton>
            </div>
          )}

          <div className="log-list">
            {(activity ?? []).length === 0 ? (
              <span className="small muted">{L("Henüz event yok.", "No events in recent blocks.")}</span>
            ) : (
              (activity ?? []).map((a, i) => (
                <div key={`${a.txHash}-${i}`} className="log-row small">
                  <span className="mono log-blk">#{String(a.blockNumber)}</span>
                  <span>{describeEvent(a, nameOf)}</span>
                  <div className="spacer" />
                  <TxChip hash={a.txHash} />
                </div>
              ))
            )}
          </div>
        </div>
      </details>
    </article>
  );
}

function describeEvent(a: Activity, nameOf: (addr: string) => string): string {
  const who = a.worker ? nameOf(a.worker) : "";
  const amount = typeof a.data.amount === "bigint" ? `${fromUnits(a.data.amount)} MON` : "";
  switch (a.kind) {
    case "JobCreated":
      return L("İş oluşturuldu · JobEscrow açıldı", "Job created · JobEscrow deployed");
    case "JobAccepted":
      return L(`${who} payını onayladı`, `${who} accepted share`);
    case "JobFunded":
      return L(`${amount} kilitlendi`, `${amount} locked`);
    case "CodesSet":
      return L("Saha kod hash'leri yazıldı", "Code hashes stored");
    case "CheckedIn":
      return L(`${who} Kod 1 ile geldi`, `${who} checked in`);
    case "PaymentReleased": {
      const feeText = typeof a.data.fee === "bigint" && a.data.fee > 0n ? ` (+${fromUnits(a.data.fee)} fee)` : "";
      return L(`${who} · ${amount} ödendi${feeText}`, `${who} · ${amount} paid${feeText}`);
    }
    case "PresenceChecked":
      return a.data.present ? L(`Kod 2 · ${who} çalışıyor`, `Code 2 · ${who} present`) : L(`Kod 2 · ${who} yok bildirildi`, `Code 2 · ${who} absent`);
    case "LocationSubmitted":
      return L(`${who} konum · ${a.data.distanceM} m`, `${who} location · ${a.data.distanceM} m`);
    case "AlertRaised":
      return Number(a.data.kind) === ALERT_LEFT_AREA ? L(`Uyarı · ${who} alandan çıktı`, `Alert · ${who} left venue`) : L(`Uyarı · ${who} yok`, `Alert · ${who} absent`);
    case "JobClosed":
      return Number(a.data.status) === JobStatus.Refunded ? L("İş iptal edildi", "Job refunded") : L("İş kapandı", "Job closed");
    default:
      return a.kind;
  }
}

function ContractorPanel({ job, signer, run }: { job: Job; signer: Signer; run: ReturnType<typeof useRun> }) {
  const { nameOf } = useApp();
  const codes = loadCodes(job.id);
  const [open, setOpen] = useState<{ idx: number; kind: number } | null>(null);
  const workers = job.stakeholders.map((s, idx) => ({ s, idx })).filter(({ s }) => !same(s.account, job.contractor));
  const openItem = open && workers.find((w) => w.idx === open.idx);
  const ready = job.commitments.length > 0;

  const { from, to } = presenceWindow(job);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, []);
  const windowOpen = now >= from && now < to;
  const roster = workers.filter(({ s }) => !s.released && !s.disputed);
  const answered = roster.length > 0 && roster.every(({ s }) => s.checks > 0 || !!lastAlert(job, s.account, ALERT_REPORTED_ABSENT));
  const [absent, setAbsent] = useState<string[]>([]);

  const create = async () => {
    const { codes: fresh, commitments } = await makeCodes(job.stakeholders.length);
    saveCodes(job.id, fresh);
    await run(L("Saha kodları hazır!", "On-site codes ready!"), () => setCodes(signer, job.id, commitments));
  };

  if (!ready) {
    return (
      <div className="action-zone">
        <AsyncButton className="btn btn-pill btn-block" onClick={create}>
          <KeyRound size={15} /> {L("Saha Kodlarını Oluştur (Kod 1 & QR)", "Create On-Site Codes (Code 1 & QR)")}
        </AsyncButton>
      </div>
    );
  }

  return (
    <div className="action-box">
      {!codes && (
        <AsyncButton className="btn soft sm btn-pill" onClick={create}>
          {L("Kodları bu cihazda yenile", "Recreate codes on this device")}
        </AsyncButton>
      )}

      {windowOpen && !answered && (
        <div className="soft-note warn stack" style={{ width: "100%", alignItems: "stretch" }}>
          <div className="row">
            <Bell size={15} /> <b>{L("Kod 2 Yoklama", "Code 2 Roll Call")}</b>
            <div className="spacer" />
            <span className="pill warn mono">{mmss(to - now)}</span>
          </div>
          {roster.map(({ s }) => (
            <label key={s.account} className="row small" style={{ gap: 6 }}>
              <input
                type="checkbox"
                checked={absent.includes(s.account)}
                onChange={(e) => setAbsent((prev) => (e.target.checked ? [...prev, s.account] : prev.filter((a) => a !== s.account)))}
              />
              <span><b>{nameOf(s.account)}</b> {L("çalışmıyor", "absent")}</span>
            </label>
          ))}
          <AsyncButton
            className="btn btn-pill sm"
            onClick={() => run(L("Yoklama kaydedildi", "Roll call saved"), () => confirmPresenceAll(signer, job.id, absent as Address[]))}
          >
            <Users size={14} /> {absent.length === 0 ? L("Hepsi çalışıyor", "Everyone working") : L(`${absent.length} kişiyi bildir`, `Report ${absent.length}`)}
          </AsyncButton>
        </div>
      )}

      {workers.map(({ s, idx }) => {
        const left = lastAlert(job, s.account, ALERT_LEFT_AREA);
        return (
          <div key={s.account} className="row" style={{ justifyContent: "space-between", gap: 8 }}>
            <span style={{ fontWeight: 600, fontSize: 14 }}>{nameOf(s.account)}</span>
            <div className="row" style={{ gap: 6 }}>
              {left && !s.released && (
                <span className="pill warn">
                  <TriangleAlert size={11} /> {left.distanceM} m
                </span>
              )}
              <button type="button" className="btn soft sm btn-pill" disabled={!codes || s.arrived} onClick={() => setOpen({ idx, kind: CODE_ARRIVAL })}>
                <KeyRound size={13} /> {s.arrived ? L("Geldi", "Arrived") : L("Kod 1", "Code 1")}
              </button>
              <button type="button" className="btn sm btn-pill" disabled={!codes || s.released || s.disputed} onClick={() => setOpen({ idx, kind: CODE_FINAL })}>
                <QrCode size={13} /> {s.released ? L("Ödendi", "Paid") : L("Ödeme QR", "Pay QR")}
              </button>
            </div>
          </div>
        );
      })}

      {open && openItem && codes && open.kind === CODE_ARRIVAL && (
        <Modal title={`${L("Kod 1", "Code 1")} · ${nameOf(openItem.s.account)}`} onClose={() => setOpen(null)}>
          <div className="code-box">
            <div className="code-big">{formatCode(codes[openItem.idx * CODES + CODE_ARRIVAL])}</div>
            <CopyButton text={formatCode(codes[openItem.idx * CODES + CODE_ARRIVAL])} className="code-copy" />
          </div>
          <p className="small muted" style={{ textAlign: "center", margin: 0 }}>
            {L("Varış kanıtıdır, para ödemez.", "Arrival proof only — moves no money.")}
          </p>
        </Modal>
      )}

      {open && openItem && codes && open.kind === CODE_FINAL && (
        <Modal title={`${L("Ödeme QR", "Payment QR")} · ${nameOf(openItem.s.account)}`} onClose={() => setOpen(null)}>
          {(() => {
            const payload = encodeQr({ jobId: job.id, worker: openItem.s.account, secret: codes[openItem.idx * CODES + CODE_FINAL] });
            return (
              <>
                <QrImage text={payload} />
                <div className="qr-copy-row">
                  <span className="mono small truncate">{payload}</span>
                  <CopyButton text={payload} />
                </div>
                <p className="small muted" style={{ textAlign: "center", margin: 0 }}>
                  {L(
                    `Okutulunca ${fromUnits(netShareOf(shareOf(job, openItem.s)))} MON net anında ödenir (%${FEE_PERCENT} platform).`,
                    `Scanning releases ${fromUnits(netShareOf(shareOf(job, openItem.s)))} MON net instantly (${FEE_PERCENT}% fee).`,
                  )}
                </p>
              </>
            );
          })()}
        </Modal>
      )}
    </div>
  );
}

function WorkerPanel({ job, me, signer, run }: { job: Job; me: Stakeholder; signer: Signer; run: ReturnType<typeof useRun> }) {
  const toast = useToast();
  const [scanning, setScanning] = useState(false);
  const [typed, setTyped] = useState("");
  const idx = job.stakeholders.findIndex((s) => same(s.account, me.account));
  const camSupport = cameraSupport();
  const demoCodes = loadCodes(job.id);
  const absent = lastAlert(job, me.account, ALERT_REPORTED_ABSENT);

  const applyTyped = async () => {
    const code = normalizeCode(typed);
    if (!code) return toast("err", L(`Kod ${CODE_LENGTH} karakter olmalı`, `Code must be ${CODE_LENGTH} characters`));
    if (await run(L("Kod 1 doğrulandı!", "Code 1 verified!"), () => checkIn(signer, job.id, code))) setTyped("");
  };

  const applyQr = async (text: string) => {
    const p = decodeQr(text);
    if (!p) return toast("err", L("Geçersiz TIK QR", "Invalid TIK QR"));
    if (p.jobId !== job.id) return toast("err", L(`Bu QR başka işe ait (#${p.jobId})`, `QR belongs to job #${p.jobId}`));
    if (!same(p.worker, me.account)) return toast("err", L("Bu QR başka çalışan için", "QR issued for another worker"));
    setScanning(false);
    await run(L("Tam payın hesabına geçti!", "Full share paid!"), () => claimPayment(signer, job.id, p.secret));
  };

  if (me.released || me.disputed) return null;

  return (
    <div className="action-box">
      {absent && (
        <div className="soft-note err small">
          <Bell size={14} /> {L("İhaleci Kod 2 yoklamasında çalışmadığını bildirdi.", "Contractor reported you absent in Code 2.")}
        </div>
      )}

      {!me.arrived ? (
        <>
          <div className="row" style={{ flexWrap: "nowrap" }}>
            <input
              className="code-input"
              style={{ flex: 1 }}
              placeholder={L("Kod 1 (ör. K7M2-QX9F-4B3T)", "Code 1 (e.g. K7M2-QX9F-4B3T)")}
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && typed && applyTyped()}
            />
            <AsyncButton className="btn btn-pill" disabled={!typed} onClick={applyTyped}>
              {L("Onayla", "Confirm")}
            </AsyncButton>
          </div>
          {demoCodes && (
            <button type="button" className="link-btn small" onClick={() => setTyped(formatCode(demoCodes[idx * CODES + CODE_ARRIVAL]))}>
              {L("Demo: Kod 1'i otomatik doldur", "Demo: auto-fill Code 1")}
            </button>
          )}
        </>
      ) : (
        <div className="stack" style={{ gap: 8 }}>
          {camSupport !== "ok" && <div className="soft-note warn small">{cameraMessage(camSupport)}</div>}
          <button type="button" className="btn btn-pill btn-block" onClick={() => setScanning(true)}>
            <ScanLine size={16} />{" "}
            {L(
              `Gün Sonu QR Okut · ${fromUnits(netShareOf(shareOf(job, me)))} MON Net Al`,
              `Scan QR · Claim ${fromUnits(netShareOf(shareOf(job, me)))} MON Net`,
            )}
          </button>
          {demoCodes && (
            <AsyncButton
              className="btn soft sm btn-pill"
              onClick={() => applyQr(encodeQr({ jobId: job.id, worker: me.account, secret: demoCodes[idx * CODES + CODE_FINAL] }))}
            >
              {L("Demo: Ödeme QR'ını şimdi kullan", "Demo: claim with QR now")}
            </AsyncButton>
          )}
        </div>
      )}

      {scanning && (
        <Modal title={L("Ödeme QR'ını Okut", "Scan Payment QR")} onClose={() => setScanning(false)}>
          <QrScanner onResult={applyQr} />
        </Modal>
      )}
    </div>
  );
}

function LocationStrip({
  job,
  me,
  signer,
  run,
  venue,
}: {
  job: Job;
  me: Stakeholder;
  signer: Signer;
  run: ReturnType<typeof useRun>;
  venue: { lat: number; lng: number };
}) {
  const toast = useToast();
  const [pos, setPos] = useState<{ lat: number; lng: number } | null>(null);
  const dist = pos ? Math.round(distanceM(pos.lat, pos.lng, venue.lat, venue.lng)) : null;

  return (
    <div className="loc-box">
      <div className="row" style={{ gap: 6 }}>
        <MapPin size={14} className="violet-ico" />
        <b className="small">{L("Konum Kanıtı (sadece mesafe + hash)", "Location Proof (distance + hash only)")}</b>
      </div>
      <div className="row" style={{ gap: 6 }}>
        <button
          type="button"
          className="btn soft sm btn-pill"
          onClick={() =>
            navigator.geolocation.getCurrentPosition(
              (p) => setPos({ lat: p.coords.latitude, lng: p.coords.longitude }),
              (e) => toast("err", friendlyError(e)),
            )
          }
        >
          {L("Konumumu Al", "Get Location")}
        </button>
        <button type="button" className="btn soft sm btn-pill" onClick={() => setPos({ lat: venue.lat + 0.0003, lng: venue.lng + 0.0002 })}>
          {L("Demo: ~40 m", "Demo: ~40 m")}
        </button>
        <AsyncButton
          className="btn soft sm btn-pill"
          onClick={() =>
            run(L("Alandan çıkış bildirildi (650 m)", "Left-venue proof recorded (650 m)"), async () => {
              const { reading, hash } = await commitReading({ lat: venue.lat + 0.0058, lng: venue.lng, at: Date.now() });
              saveReading(job.id, me.account, reading);
              return submitLocation(signer, job.id, 650, hash);
            })
          }
        >
          {L("Demo: Alandan Çık", "Demo: Leave Venue")}
        </AsyncButton>
        {pos && dist !== null && (
          <AsyncButton
            className="btn sm btn-pill"
            onClick={() =>
              run(L(`Konum gönderildi (${dist} m)`, `Location sent (${dist} m)`), async () => {
                const { reading, hash } = await commitReading({ lat: pos.lat, lng: pos.lng, at: Date.now() });
                saveReading(job.id, me.account, reading);
                return submitLocation(signer, job.id, dist, hash);
              })
            }
          >
            {L(`Gönder (${dist} m)`, `Submit (${dist} m)`)}
          </AsyncButton>
        )}
      </div>
    </div>
  );
}

function ArbiterPanel({ job, signer, run }: { job: Job; signer: Signer; run: ReturnType<typeof useRun> }) {
  const { nameOf } = useApp();
  const workers = job.stakeholders.filter((s) => !same(s.account, job.contractor));
  return (
    <div className="action-box">
      {workers.map((s) => {
        const proofs = job.locations.filter((l) => same(l.worker, s.account));
        if (!proofs.length) return null;
        const last = proofs[proofs.length - 1];
        return (
          <div key={s.account} className="row" style={{ justifyContent: "space-between" }}>
            <span className="small">
              <b>{nameOf(s.account)}</b> · {last.distanceM} m
            </span>
            <div className="row" style={{ gap: 6 }}>
              {!s.arrived && (
                <AsyncButton className="btn sm btn-pill" onClick={() => run(L("Geldi işaretlendi", "Marked arrived"), () => arbiterConfirmArrival(signer, job.id, s.account))}>
                  {L("Geldi İşaretle", "Mark Arrived")}
                </AsyncButton>
              )}
              {!s.released && !s.disputed && (
                <AsyncButton className="btn soft sm btn-pill" onClick={() => run(L("Pay serbest bırakıldı", "Share released"), () => arbiterRelease(signer, job.id, s.account))}>
                  {L("Payı Öde", "Release")}
                </AsyncButton>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function DisputePanel({ job, signer, run }: { job: Job; signer: Signer; run: ReturnType<typeof useRun> }) {
  const { nameOf } = useApp();
  const [milestones, setMilestones] = useState<EscrowMilestone[] | null>(null);
  const load = useCallback(() => getEscrowMilestones(job.escrow).then(setMilestones).catch(() => setMilestones(null)), [job.escrow]);
  useEffect(() => {
    load();
  }, [load, job]);

  const open = (milestones ?? []).map((m, index) => ({ m, index })).filter(({ m }) => m.disputed && !m.resolved && !m.released);
  if (open.length === 0) return null;

  return (
    <div className="action-box">
      {open.map(({ m, index }) => (
        <div key={index} className="row" style={{ justifyContent: "space-between" }}>
          <span className="small">
            <Gavel size={13} /> <b>{nameOf(m.receiver)}</b> · {fromUnits(m.amount)} MON
          </span>
          <AsyncButton
            className="btn sm btn-pill"
            onClick={async () => {
              await run(L("İşverene iade edildi", "Refunded to employer"), () => resolveDisputeToClient(signer, job, index));
              await load();
            }}
          >
            {L("İşverene İade Et", "Refund Employer")}
          </AsyncButton>
        </div>
      ))}
    </div>
  );
}
