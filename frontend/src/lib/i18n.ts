export type Lang = "tr" | "en";

const LS_LANG = "tik.monad.lang";

function initial(): Lang {
  try {
    const saved = localStorage.getItem(LS_LANG);
    if (saved === "tr" || saved === "en") return saved;
  } catch {
    /* ignore */
  }
  return "en";
}

let current: Lang = initial();
const listeners = new Set<() => void>();

export const getLang = () => current;

export function setLang(l: Lang) {
  current = l;
  try {
    localStorage.setItem(LS_LANG, l);
  } catch {
    /* ignore */
  }
  if (typeof document !== "undefined") document.documentElement.lang = l;
  listeners.forEach((f) => f());
}

export function subscribeLang(f: () => void) {
  listeners.add(f);
  return () => listeners.delete(f);
}

export const L = (tr: string, en: string) => (current === "en" ? en : tr);
export const locale = () => (current === "en" ? "en-GB" : "tr-TR");

if (typeof document !== "undefined") document.documentElement.lang = current;
