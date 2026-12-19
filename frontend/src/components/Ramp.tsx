import { ArrowDownLeft, ArrowUpRight, ExternalLink } from "lucide-react";
import { useEffect, useState } from "react";
import { useApp } from "../app-context.tsx";
import { sendGasTo, sendNative, shortAddr } from "../lib/chain.ts";
import { explorerTx, IS_LOCAL, SPONSOR_KEY } from "../lib/config.ts";
import { friendlyError } from "../lib/contract.ts";
import { L, locale } from "../lib/i18n.ts";
import {
  BURN_ADDRESS,
  isValidTrIban,
  loadRampHistory,
  quoteMonToTry,
  quoteTryToMon,
  sampleTestIban,
  saveRampTx,
  type RampTx,
} from "../lib/ramp.ts";
import { AsyncButton, CopyButton, useToast } from "./ui.tsx";

const TRY_PRESETS = ["120", "300", "600", "1200"];

export function Ramp() {
  const { signer, wallet, balances, refreshBalances } = useApp();
  const toast = useToast();
  const [tryInput, setTryInput] = useState("600");
  const [monInput, setMonInput] = useState("");
  const [iban, setIban] = useState(sampleTestIban);
  const [history, setHistory] = useState<RampTx[]>([]);

  useEffect(() => {
    setHistory(signer ? loadRampHistory(signer.address) : []);
  }, [signer]);

  if (!signer) return <div className="card empty">{L("Önce bir rol seç.", "Pick a role first.")}</div>;

  const depNum = Number(tryInput);
  const depQuote = depNum > 0 ? quoteTryToMon(depNum) : null;
  const wNum = Number(monInput);
  const wQuote = wNum > 0 ? quoteMonToTry(wNum) : null;
  const ibanOk = isValidTrIban(iban);
  const tooMuch = balances ? wNum > Number(balances.mon) : false;
  // MetaMask can fund a demo role, but never "top up" itself (that would just send MON to itself).
  const canSponsorTopUp = IS_LOCAL || Boolean(SPONSOR_KEY) || (wallet?.kind === "wallet" && signer.kind === "demo");

  const doDeposit = async () => {
    if (!depQuote || !canSponsorTopUp) return;
    try {
      const amountStr = depQuote.netMon.toFixed(4);
      const hash = await sendGasTo(signer.address, amountStr, wallet);
      if (!hash) {
        toast(
          "err",
          L(
            "Test MON almak için MetaMask bağla veya faucet kullan.",
            "Connect MetaMask or use the faucet to get test MON.",
          ),
        );
        return;
      }
      saveRampTx({
        id: `${Date.now()}`,
        direction: "deposit",
        account: signer.address,
        amountIn: `${depNum.toFixed(2)} TRY`,
        amountOut: `${amountStr} MON`,
        txHash: hash,
        at: new Date().toISOString(),
      });
      setHistory(loadRampHistory(signer.address));
      await refreshBalances();
      toast("ok", L(`${amountStr} MON yüklendi!`, `${amountStr} MON funded!`), { hash });
    } catch (e) {
      toast("err", friendlyError(e));
    }
  };

  const doWithdraw = async () => {
    if (!wQuote || !ibanOk || tooMuch) return;
    try {
      const tx = await sendNative(signer, BURN_ADDRESS, monInput);
      saveRampTx({
        id: `${Date.now()}`,
        direction: "withdraw",
        account: signer.address,
        amountIn: `${wNum.toFixed(4)} MON`,
        amountOut: `₺${wQuote.netTry.toFixed(2)}`,
        txHash: tx.hash,
        at: new Date().toISOString(),
        iban: iban.replace(/\s+/g, "").toUpperCase(),
      });
      setHistory(loadRampHistory(signer.address));
      setMonInput("");
      await refreshBalances();
      toast("ok", L(`₺${wQuote.netTry.toFixed(2)} çekim simülasyonu tamamlandı.`, `₺${wQuote.netTry.toFixed(2)} simulated withdrawal complete.`), {
        hash: tx.hash,
        latencyMs: tx.latencyMs,
        syncUsed: tx.syncUsed,
      });
    } catch (e) {
      toast("err", friendlyError(e));
    }
  };

  return (
    <div className="page-wide">

      <div className="two-col">
        <section className="card stack">
          <div className="row">
            <span className="ico-circle ok">
              <ArrowDownLeft size={17} />
            </span>
            <h3 style={{ margin: 0 }}>{L("TL Yatır → MON", "TRY → MON")}</h3>
          </div>

          <label className="field">
            <input
              className="input-big tabular"
              inputMode="decimal"
              value={tryInput}
              onChange={(e) => setTryInput(e.target.value.replace(",", "."))}
            />
            <div className="row" style={{ gap: 6 }}>
              {TRY_PRESETS.map((v) => (
                <button
                  key={v}
                  type="button"
                  className={`preset-pill ${tryInput === v ? "active" : ""}`}
                  onClick={() => setTryInput(v)}
                >
                  ₺{Number(v).toLocaleString(locale())}
                </button>
              ))}
            </div>
          </label>

          {depQuote && (
            <div className="quote-line">
              <span>{L("Alacağın", "Simulated payout")}</span>
              <b className="tabular">{depQuote.netMon.toFixed(4)} MON</b>
            </div>
          )}

          {canSponsorTopUp ? (
            <AsyncButton className="btn btn-pill btn-lg btn-block" disabled={!depQuote} onClick={doDeposit}>
              {L("Anında MON Yükle", "Fund Native MON")}
            </AsyncButton>
          ) : (
            <div className="stack" style={{ gap: 8 }}>
              <div className="soft-note small">
                <span className="mono">{shortAddr(signer.address)}</span>
                <CopyButton text={signer.address} title={signer.address} />
                <div className="spacer" />
                <span>{L("Adresini kopyalayıp faucet'ten MON al", "Copy address to request test MON")}</span>
              </div>
              <a
                href="https://faucet.monad.xyz"
                target="_blank"
                rel="noreferrer"
                className="btn btn-pill btn-lg btn-block"
                style={{ justifyContent: "center", textDecoration: "none" }}
              >
                {L("Test MON al", "Get test MON")} <ExternalLink size={15} />
              </a>
            </div>
          )}

          {!IS_LOCAL && canSponsorTopUp && (
            <a
              href="https://faucet.monad.xyz"
              target="_blank"
              rel="noreferrer"
              className="link-btn small"
              style={{ alignSelf: "center" }}
            >
              {L("veya ücretsiz test MON al ↗", "or get free test MON ↗")}
            </a>
          )}
        </section>

        <section className="card stack">
          <div className="row">
            <span className="ico-circle purple">
              <ArrowUpRight size={17} />
            </span>
            <h3 style={{ margin: 0 }}>{L("MON → IBAN", "MON → TRY")}</h3>
          </div>

          <label className="field">
            <div className="row" style={{ flexWrap: "nowrap" }}>
              <input
                className="input-big tabular"
                style={{ flex: 1 }}
                inputMode="decimal"
                placeholder="0.00"
                value={monInput}
                onChange={(e) => setMonInput(e.target.value.replace(",", "."))}
              />
              <button
                type="button"
                className="btn soft sm btn-pill"
                disabled={!balances || Number(balances.mon) <= 0.01}
                onClick={() => setMonInput(Math.max(0, Number(balances?.mon ?? 0) - 0.01).toFixed(4))}
              >
                MAX
              </button>
            </div>
            <input className="mono" value={iban} onChange={(e) => setIban(e.target.value)} />
            {!ibanOk && (
              <span className="small" style={{ color: "var(--err)" }}>
                {L("Geçerli TR IBAN gir", "Enter a valid TR IBAN")}
              </span>
            )}
            {tooMuch && (
              <span className="small" style={{ color: "var(--err)" }}>
                {L("Yetersiz bakiye", "Insufficient balance")}
              </span>
            )}
          </label>

          {wQuote && (
            <div className="quote-line">
              <span>{L("Simüle edilen tutar", "You get")}</span>
              <b className="tabular">
                ₺{wQuote.netTry.toLocaleString(locale(), { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
              </b>
            </div>
          )}

          <small>{L("MON yakım adresine gönderilir. IBAN’a para aktarılmaz. Örnek IBAN kullan.", "MON is sent to a burn address. No bank transfer occurs. Use a sample IBAN.")}</small>
          <AsyncButton className="btn btn-pill btn-lg btn-block" disabled={!wQuote || !ibanOk || tooMuch} onClick={doWithdraw}>
            {L("Çekimi Simüle Et", "Simulate Withdrawal")}
          </AsyncButton>
        </section>
      </div>

      {history.length > 0 && (
        <section className="card" style={{ marginTop: 18 }}>
          <h3 style={{ margin: "0 0 12px" }}>{L("Son İşlemler", "Recent Activity")}</h3>
          <div className="log-list">
            {history.map((h) => {
              const link = explorerTx(h.txHash);
              return (
                <div key={h.id} className="log-row small">
                  <span className={`pill ${h.direction === "deposit" ? "ok" : "purple"}`}>
                    {h.direction === "deposit" ? "TRY → MON" : "MON → TRY"}
                  </span>
                  <span className="tabular">
                    {h.amountIn} → <b>{h.amountOut}</b>
                  </span>
                  <div className="spacer" />
                  {link ? (
                    <a href={link} target="_blank" rel="noreferrer" className="mono">
                      {h.txHash.slice(0, 8)}… ↗
                    </a>
                  ) : (
                    <span className="mono muted">{h.txHash.slice(0, 8)}…</span>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
}
