import {
  BriefcaseBusiness,
  Building2,
  Check,
  CircleAlert,
  Copy,
  Info,
  Languages,
  Scale,
  UserRound,
  Video,
  Wallet,
  Zap,
  type LucideIcon,
} from "lucide-react";
import { createContext, useCallback, useContext, useId, useRef, useState, type ReactNode } from "react";
import { explorerTx } from "../lib/config.ts";
import { L } from "../lib/i18n.ts";

/**
 * True sliced TIK wordmark: bold geometric "TIK" letters physically cut
 * along a top-left → bottom-right diagonal (\) using opposing clipPaths
 * with a clean negative-space gap and subtle offset.
 */
export function TikLogo({
  tone = "light",
  height = 36,
}: {
  tone?: "light" | "dark";
  height?: number;
}) {
  const uid = useId().replace(/:/g, "");
  const topClip = `tik-top-${uid}`;
  const botClip = `tik-bot-${uid}`;
  const topFill = tone === "dark" ? "#FFFDF8" : "#3C315B";
  const botFill = tone === "dark" ? "#AB9FF2" : "#5F49C8";
  const width = Math.round(height * 2.85);

  return (
    <svg
      width={width}
      height={height}
      viewBox="0 0 114 40"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-label="TIK"
      className="tik-logo-svg"
    >
      <defs>
        {/* Diagonal cut from top-left (6,4) to bottom-right (108,35) with clean 3.4px open gap */}
        <clipPath id={topClip}>
          <polygon points="0,0 114,0 114,33.5 0,2.5" />
        </clipPath>
        <clipPath id={botClip}>
          <polygon points="0,6 114,37 114,40 0,40" />
        </clipPath>
      </defs>

      <g clipPath={`url(#${topClip})`} transform="translate(1.8, -1.1)">
        <text
          x="57"
          y="32"
          textAnchor="middle"
          fontFamily="Plus Jakarta Sans, Inter, sans-serif"
          fontWeight="800"
          fontSize="35"
          letterSpacing="5"
          fill={topFill}
        >
          TIK
        </text>
      </g>

      <g clipPath={`url(#${botClip})`} transform="translate(-1.8, 1.1)">
        <text
          x="57"
          y="32"
          textAnchor="middle"
          fontFamily="Plus Jakarta Sans, Inter, sans-serif"
          fontWeight="800"
          fontSize="35"
          letterSpacing="5"
          fill={botFill}
        >
          TIK
        </text>
      </g>
    </svg>
  );
}

/** Compact rounded-square TIK mark with the same true physical diagonal slice */
export function TikMark({ size = 56 }: { size?: number }) {
  const uid = useId().replace(/:/g, "");
  const topClip = `tikm-top-${uid}`;
  const botClip = `tikm-bot-${uid}`;

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
    >
      <defs>
        <clipPath id={topClip}>
          <polygon points="0,0 64,0 64,46 0,14" />
        </clipPath>
        <clipPath id={botClip}>
          <polygon points="0,19 64,51 64,64 0,64" />
        </clipPath>
      </defs>
      <rect width="64" height="64" rx="17" fill="#2A2342" />
      <g clipPath={`url(#${topClip})`} transform="translate(1.4, -1)">
        <text
          x="32"
          y="41"
          textAnchor="middle"
          fontFamily="Plus Jakarta Sans, Inter, sans-serif"
          fontWeight="800"
          fontSize="24"
          letterSpacing="2"
          fill="#FFFDF8"
        >
          TIK
        </text>
      </g>
      <g clipPath={`url(#${botClip})`} transform="translate(-1.4, 1)">
        <text
          x="32"
          y="41"
          textAnchor="middle"
          fontFamily="Plus Jakarta Sans, Inter, sans-serif"
          fontWeight="800"
          fontSize="24"
          letterSpacing="2"
          fill="#AB9FF2"
        >
          TIK
        </text>
      </g>
    </svg>
  );
}

export function CopyButton({ text, title, className = "" }: { text: string; title?: string; className?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className={`copy-btn ${copied ? "copied" : ""} ${className}`}
      title={title ?? L("Kopyala", "Copy")}
      aria-label={title ?? L("Kopyala", "Copy")}
      onClick={(e) => {
        e.stopPropagation();
        navigator.clipboard?.writeText(text).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1400);
        });
      }}
    >
      {copied ? <Check size={13} strokeWidth={2.6} /> : <Copy size={13} />}
    </button>
  );
}

type ToastKind = "info" | "ok" | "err";
interface ToastMeta {
  hash?: string;
  latencyMs?: number;
  syncUsed?: boolean;
}
interface Toast extends ToastMeta {
  id: number;
  kind: ToastKind;
  text: string;
}

const ToastCtx = createContext<(kind: ToastKind, text: string, meta?: ToastMeta) => void>(() => {});

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const push = useCallback((kind: ToastKind, text: string, meta?: ToastMeta) => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t, { id, kind, text, ...meta }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === "err" ? 9000 : 6500);
  }, []);

  const Icon = { ok: Check, err: CircleAlert, info: Info };
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="toasts" role="status" aria-live="polite">
        {toasts.map((t) => {
          const I = Icon[t.kind];
          const link = t.hash ? explorerTx(t.hash) : "";
          return (
            <div key={t.id} className={`toast ${t.kind}`}>
              <I size={15} className="toast-icon" />
              <div className="toast-body">
                <span>{t.text}</span>
                {(t.latencyMs !== undefined || t.hash) && (
                  <div className="toast-meta">
                    {t.latencyMs !== undefined && (
                      <span className="sync-pill">
                        <Zap size={10} /> {t.latencyMs} ms{t.syncUsed ? " · sync" : ""}
                      </span>
                    )}
                    {t.hash &&
                      (link ? (
                        <a href={link} target="_blank" rel="noreferrer">
                          {L("İşlem", "Transaction")} ↗
                        </a>
                      ) : (
                        <span className="mono">{t.hash.slice(0, 10)}…</span>
                      ))}
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </ToastCtx.Provider>
  );
}

export const useToast = () => useContext(ToastCtx);

export function AsyncButton({
  onClick,
  children,
  className = "btn",
  disabled,
  title,
  type = "button",
}: {
  onClick: () => Promise<unknown>;
  children: ReactNode;
  className?: string;
  disabled?: boolean;
  title?: string;
  type?: "button" | "submit";
}) {
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  return (
    <button
      type={type}
      className={className}
      disabled={disabled || busy}
      title={title}
      onClick={async () => {
        if (running.current) return;
        running.current = true;
        setBusy(true);
        try {
          await onClick();
        } finally {
          running.current = false;
          setBusy(false);
        }
      }}
    >
      {busy && <span className="spinner" />}
      {children}
    </button>
  );
}

const ROLE_ICONS: Record<string, LucideIcon> = {
  client: Building2,
  contractor: BriefcaseBusiness,
  w1: Languages,
  w2: Video,
  arbiter: Scale,
  wallet: Wallet,
};

export function RoleIcon({ role, size = 15 }: { role: string | undefined; size?: number }) {
  const I = (role && ROLE_ICONS[role]) || (role ? UserRound : Wallet);
  return <I size={size} strokeWidth={2} aria-hidden="true" />;
}

export function TxChip({ hash, label }: { hash?: string; label?: string }) {
  if (!hash) return null;
  const url = explorerTx(hash);
  const text = label ?? `tx ${hash.slice(0, 8)}…`;
  return url ? (
    <a className="call-chip" href={url} target="_blank" rel="noreferrer">
      <span className="chain-dot" aria-hidden="true" />
      {text} ↗
    </a>
  ) : (
    <span className="call-chip">
      <span className="chain-dot" aria-hidden="true" />
      {text}
    </span>
  );
}
