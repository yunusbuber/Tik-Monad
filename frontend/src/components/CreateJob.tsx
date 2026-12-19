import { ChevronDown, Plus, X } from "lucide-react";
import { useMemo, useState } from "react";
import { isAddress, type Address } from "viem";
import { useApp } from "../app-context.tsx";
import { IS_DEPLOYED } from "../lib/config.ts";
import { createJob, friendlyError } from "../lib/contract.ts";
import { L, locale } from "../lib/i18n.ts";
import { allRoles, roleText } from "../lib/wallet.ts";
import { AsyncButton, useToast } from "./ui.tsx";

const COLORS = ["#7C63FF", "#10B981", "#0EA5E9", "#F59E0B", "#EC4899"];
const MON_PRESETS = ["0.1", "0.5", "1", "5"];

interface Row {
  who: string;
  custom: string;
  percent: string;
}

function toLocalInput(d: Date) {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function CreateJob() {
  const { signer, demo, wallet, nameOf, tryPerMon, bumpJobs, goTo } = useApp();
  const toast = useToast();

  // MetaMask-first: with a real wallet, other parties are real people -> start from 0x address inputs.
  const real = signer?.kind === "wallet";
  const [clientWho, setClientWho] = useState(real ? "custom" : "client");
  const [clientCustom, setClientCustom] = useState("");
  const [amount, setAmount] = useState("1");
  const [rows, setRows] = useState<Row[]>([
    { who: real ? "custom" : "w1", custom: "", percent: "30" },
    { who: real ? "custom" : "w2", custom: "", percent: "30" },
  ]);
  const [contractorPct, setContractorPct] = useState("40");
  const [deadline, setDeadline] = useState(() => toLocalInput(new Date(Date.now() + 24 * 3600 * 1000)));
  const [workStart, setWorkStart] = useState(() => toLocalInput(new Date()));
  const [workEnd, setWorkEnd] = useState(() => toLocalInput(new Date(Date.now() + 8 * 3600 * 1000)));
  const [arbiterWho, setArbiterWho] = useState(real ? "custom" : "arbiter");
  const [arbiterCustom, setArbiterCustom] = useState("");
  const [venue, setVenue] = useState({ lat: "38.709600", lng: "35.524500", radius: "300" });

  const resolve = (who: string, custom: string) =>
    who === "custom" ? custom.trim() : who === "wallet" ? (wallet?.address ?? "") : (demo[who]?.address ?? "");

  const options = [
    ...allRoles().map((r) => ({ key: r.key, label: roleText(r).label })),
    ...(wallet ? [{ key: "wallet", label: L("Cüzdanım", "My wallet") }] : []),
    { key: "custom", label: L("0x adresi…", "0x address…") },
  ];

  const stakeholders = useMemo(() => {
    if (!signer) return [];
    return [
      { address: signer.address, percent: Number(contractorPct), label: nameOf(signer.address) },
      ...rows.map((r) => {
        const address = resolve(r.who, r.custom);
        return { address, percent: Number(r.percent), label: address ? nameOf(address) : L("Çalışan", "Worker") };
      }),
    ];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signer, rows, contractorPct, demo, wallet, nameOf]);

  const totalPct = stakeholders.reduce((a, s) => a + (Number.isFinite(s.percent) ? s.percent : 0), 0);
  const clientAddr = resolve(clientWho, clientCustom);
  const arbiterAddr = resolve(arbiterWho, arbiterCustom);

  const problems: string[] = [];
  if (!IS_DEPLOYED) problems.push(L("Kontrat deploy edilmedi", "Contract not deployed"));
  if (!signer) problems.push(L("Hesap seç", "Pick an account"));
  if (!isAddress(clientAddr)) problems.push(L("İşveren adresi geçersiz", "Invalid employer address"));
  if (clientAddr && signer && clientAddr.toLowerCase() === signer.address.toLowerCase())
    problems.push(L("İşveren ve ihaleci aynı olamaz", "Employer and contractor must differ"));
  if (!(Number(amount) > 0)) problems.push(L("Tutar > 0 olmalı", "Amount must be > 0"));
  if (Math.abs(totalPct - 100) > 1e-9) problems.push(L(`Pay toplamı %100 olmalı (şu an %${totalPct})`, `Shares must total 100% (${totalPct}%)`));
  if (stakeholders.some((s) => !(s.percent > 0))) problems.push(L("Her pay > %0 olmalı", "Each share must be > 0%"));
  if (stakeholders.some((s) => !isAddress(s.address))) problems.push(L("Geçersiz çalışan adresi", "Invalid worker address"));
  if (new Set(stakeholders.map((s) => s.address.toLowerCase())).size !== stakeholders.length)
    problems.push(L("Aynı kişi iki kez eklendi", "Duplicate stakeholder"));
  if (!isAddress(arbiterAddr)) problems.push(L("Hakem adresi geçersiz", "Invalid arbiter address"));

  const submit = async () => {
    if (!signer) return;
    try {
      const { jobId, tx } = await createJob(signer, {
        client: clientAddr as Address,
        arbiter: arbiterAddr as Address,
        totalMon: amount,
        shares: stakeholders.map((s) => ({ account: s.address as Address, shareBps: Math.round(s.percent * 100) })),
        deadline: new Date(deadline),
        workStart: new Date(workStart),
        workEnd: new Date(workEnd),
        venue: { lat: Number(venue.lat), lng: Number(venue.lng), radiusM: Number(venue.radius) },
      });
      toast("ok", L(`İş #${jobId} oluşturuldu!`, `Job #${jobId} created!`), {
        hash: tx.hash,
        latencyMs: tx.latencyMs,
        syncUsed: tx.syncUsed,
      });
      bumpJobs();
      goTo("jobs");
    } catch (e) {
      toast("err", friendlyError(e));
    }
  };

  return (
    <div className="page-form">

      <section className="card form-card stack-lg">
        <div className="two-col">
          <label className="field">
            {L("Toplam Tutar (MON)", "Total Amount (MON)")}
            <input className="input-big tabular" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace(",", "."))} />
            <div className="row" style={{ gap: 6 }}>
              {MON_PRESETS.map((v) => (
                <button
                  key={v}
                  type="button"
                  className={`preset-pill ${amount === v ? "active" : ""}`}
                  onClick={() => setAmount(v)}
                >
                  {v} MON
                </button>
              ))}
            </div>
            <span className="small muted">
              ≈ ₺{(Number(amount || 0) * tryPerMon).toLocaleString(locale(), { maximumFractionDigits: 0 })} ·{" "}
              {L("%5 platform komisyonu · ekibe net %95", "5% platform fee · 95% net to team")}
            </span>
          </label>

          <label className="field">
            {L("İşveren", "Employer")}
            <select className="input-big" value={clientWho} onChange={(e) => setClientWho(e.target.value)}>
              {options.map((o) => (
                <option key={o.key} value={o.key}>{o.label}</option>
              ))}
            </select>
            {clientWho === "custom" && <input className="mono" placeholder="0x…" value={clientCustom} onChange={(e) => setClientCustom(e.target.value)} />}
          </label>
        </div>

        {/* Live Share Visualizer */}
        <div className="stack" style={{ gap: 10 }}>
          <div className="row" style={{ justifyContent: "space-between" }}>
            <b className="small">{L("Pay Dağılımı", "Share Split")}</b>
            <span className={`pill tabular ${Math.abs(totalPct - 100) < 1e-9 ? "ok" : "warn"}`}>%{totalPct}</span>
          </div>
          <div className="share-bar live">
            {stakeholders.map((s, idx) => (
              <div
                key={idx}
                className="share-seg"
                style={{
                  width: `${totalPct > 0 ? (Math.max(0, s.percent) / Math.max(totalPct, 100)) * 100 : 0}%`,
                  background: COLORS[idx % COLORS.length],
                }}
              />
            ))}
          </div>

          <div className="stake-list">
            <div className="stake-row me">
              <span className="stake-dot" style={{ background: COLORS[0] }} />
              <div className="stake-name">
                <b>{signer ? nameOf(signer.address) : "—"}</b>
                <span className="mini-tag">{L("ihaleci", "lead")}</span>
              </div>
              <div className="pct-input">
                <input inputMode="decimal" value={contractorPct} onChange={(e) => setContractorPct(e.target.value.replace(",", "."))} />
                <span>%</span>
              </div>
              <span className="stake-val tabular muted small">
                {((Number(amount) * 0.95 * Number(contractorPct)) / 100 || 0).toFixed(2)} MON net
              </span>
            </div>

            {rows.map((r, i) => (
              <div className="stake-row" key={i}>
                <span className="stake-dot" style={{ background: COLORS[(i + 1) % COLORS.length] }} />
                <div className="stack" style={{ gap: 4, flex: 1 }}>
                  <select value={r.who} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, who: e.target.value } : x)))}>
                    {options.map((o) => (
                      <option key={o.key} value={o.key}>{o.label}</option>
                    ))}
                  </select>
                  {r.who === "custom" && (
                    <input className="mono" placeholder="0x…" value={r.custom} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, custom: e.target.value } : x)))} />
                  )}
                </div>
                <div className="pct-input">
                  <input inputMode="decimal" value={r.percent} onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, percent: e.target.value.replace(",", ".") } : x)))} />
                  <span>%</span>
                </div>
                <button type="button" className="icon-btn" onClick={() => setRows(rows.filter((_, j) => j !== i))} aria-label={L("Kaldır", "Remove")}>
                  <X size={15} />
                </button>
              </div>
            ))}
          </div>

          <button type="button" className="btn soft sm btn-pill" style={{ alignSelf: "flex-start" }} onClick={() => setRows([...rows, { who: "custom", custom: "", percent: "0" }])}>
            <Plus size={14} /> {L("Çalışan Ekle", "Add Worker")}
          </button>
        </div>

        {/* Optional advanced settings tucked cleanly */}
        <details className="details-drawer">
          <summary>
            <span>{L("Vardiya, Konum & Hakem (varsayılanlar hazır)", "Shift, Venue & Arbiter (defaults ready)")}</span>
            <ChevronDown size={15} className="chev" />
          </summary>
          <div className="details-body stack">
            <div className="two-col">
              <label className="field">
                {L("Çalışma Başlangıcı", "Shift Start")}
                <input type="datetime-local" value={workStart} onChange={(e) => setWorkStart(e.target.value)} />
              </label>
              <label className="field">
                {L("Çalışma Bitişi", "Shift End")}
                <input type="datetime-local" value={workEnd} onChange={(e) => setWorkEnd(e.target.value)} />
              </label>
            </div>
            <div className="row" style={{ gap: 6 }}>
              {[[L("2 dk (demo)", "2 min (demo)"), 2], [L("4 saat", "4h"), 240], [L("8 saat", "8h"), 480]].map(([l, m]) => (
                <button
                  key={l as string}
                  type="button"
                  className="preset-pill"
                  onClick={() => {
                    const n = Date.now();
                    setWorkStart(toLocalInput(new Date(n)));
                    setWorkEnd(toLocalInput(new Date(n + (m as number) * 60_000)));
                  }}
                >
                  {l}
                </button>
              ))}
            </div>
            <label className="field">
              {L("Son Tarih", "Deadline")}
              <input type="datetime-local" value={deadline} onChange={(e) => setDeadline(e.target.value)} />
            </label>
            <div className="row" style={{ gap: 6 }}>
              <button type="button" className="preset-pill" onClick={() => setVenue({ lat: "38.709600", lng: "35.524500", radius: "300" })}>
                Erciyes Teknopark, Kayseri
              </button>
              <button type="button" className="preset-pill" onClick={() => setVenue({ lat: "41.033900", lng: "28.977200", radius: "300" })}>
                Grand Pera, Beyoğlu
              </button>
            </div>
            <label className="field">
              {L("Hakem", "Arbiter")}
              <select value={arbiterWho} onChange={(e) => setArbiterWho(e.target.value)}>
                {options.map((o) => (
                  <option key={o.key} value={o.key}>{o.label}</option>
                ))}
              </select>
              {arbiterWho === "custom" && <input className="mono" placeholder="0x…" value={arbiterCustom} onChange={(e) => setArbiterCustom(e.target.value)} />}
            </label>
          </div>
        </details>

        {problems.length > 0 && (
          <div className="soft-note warn small">{problems.join(" · ")}</div>
        )}

        <AsyncButton className="btn btn-pill btn-lg btn-block" disabled={problems.length > 0} onClick={submit}>
          {L("İşi Oluştur · JobEscrow Aç", "Create Job · Deploy JobEscrow")}
        </AsyncButton>
      </section>
    </div>
  );
}
