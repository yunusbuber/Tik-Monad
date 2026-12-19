import { L } from "./i18n.ts";

export type CameraProblem = "insecure" | "unsupported" | "denied" | "notfound" | "busy" | "unknown";
export type CameraState = "granted" | "denied" | "prompt" | "unknown" | CameraProblem;

export class CameraUnavailable extends Error {
  readonly problem: CameraProblem;
  constructor(problem: CameraProblem) {
    super(cameraMessage(problem));
    this.name = "CameraUnavailable";
    this.problem = problem;
  }
}

export function cameraSupport(): "ok" | "insecure" | "unsupported" {
  if (typeof navigator === "undefined") return "unsupported";
  const md = (navigator as Navigator & { mediaDevices?: MediaDevices }).mediaDevices;
  if (md && typeof md.getUserMedia === "function") return "ok";
  if (typeof window !== "undefined" && window.isSecureContext === false) return "insecure";
  return "unsupported";
}

export async function cameraPermission(): Promise<CameraState> {
  const support = cameraSupport();
  if (support !== "ok") return support;
  try {
    const status = await navigator.permissions.query({ name: "camera" as PermissionName });
    return status.state as CameraState;
  } catch {
    return "unknown";
  }
}

export interface CameraDevice {
  deviceId: string;
  label: string;
}

export async function listCameras(): Promise<CameraDevice[]> {
  if (cameraSupport() !== "ok") return [];
  const devices = await navigator.mediaDevices.enumerateDevices();
  return devices
    .filter((d) => d.kind === "videoinput")
    .map((d, i) => ({ deviceId: d.deviceId, label: d.label || `${L("Kamera", "Camera")} ${i + 1}` }));
}

export async function openCamera(opts: { deviceId?: string } = {}): Promise<MediaStream> {
  const support = cameraSupport();
  if (support !== "ok") throw new CameraUnavailable(support);
  const video: MediaTrackConstraints = opts.deviceId
    ? { deviceId: { exact: opts.deviceId } }
    : { facingMode: { ideal: "environment" } };
  video.width = { ideal: 1280 };
  video.height = { ideal: 720 };
  return navigator.mediaDevices.getUserMedia({ video, audio: false });
}

export function stopStream(stream: MediaStream | null | undefined) {
  stream?.getTracks().forEach((t) => t.stop());
}

export async function requestCameraAccess(): Promise<CameraState> {
  const support = cameraSupport();
  if (support !== "ok") return support;
  if ((await cameraPermission()) === "granted") return "granted";
  let stream: MediaStream | null = null;
  try {
    stream = await openCamera();
    return "granted";
  } catch (e) {
    return cameraProblem(e);
  } finally {
    stopStream(stream);
  }
}

export function cameraProblem(e: unknown): CameraProblem {
  if (e instanceof CameraUnavailable) return e.problem;
  const name = (e as { name?: string })?.name ?? "";
  switch (name) {
    case "NotAllowedError":
    case "PermissionDeniedError":
    case "SecurityError":
      return "denied";
    case "NotFoundError":
    case "DevicesNotFoundError":
    case "OverconstrainedError":
      return "notfound";
    case "NotReadableError":
    case "TrackStartError":
      return "busy";
    default:
      return "unknown";
  }
}

export function cameraMessage(p: CameraProblem): string {
  switch (p) {
    case "denied":
      return L(
        "Kamera izni verilmedi. Adres çubuğundaki kilit simgesinden kamerayı açıp tekrar dene.",
        "Camera permission was denied. Allow it from the lock icon in the address bar and try again.",
      );
    case "notfound":
      return L("Bu cihazda kamera bulunamadı.", "No camera was found on this device.");
    case "busy":
      return L(
        "Kamera başka bir uygulamada açık. Onu kapatıp tekrar dene.",
        "The camera is in use by another app. Close it and try again.",
      );
    case "insecure":
      return L(
        "Sayfa güvenli olmayan bir adresten açıldı. Tarayıcılar kamerayı yalnızca https ya da localhost üzerinde açar.",
        "This page was opened over an insecure address. Browsers only allow the camera on https or localhost.",
      );
    case "unsupported":
      return L("Bu tarayıcı kamera erişimini desteklemiyor.", "This browser does not support camera access.");
    default:
      return L("Kamera açılamadı.", "Could not open the camera.");
  }
}
