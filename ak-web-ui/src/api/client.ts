/* ArknightsCS Web GM — Offline HTTP Client & Formatting Utilities */

export interface ApiOptions {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  body?: unknown;
  headers?: Record<string, string>;
  signal?: AbortSignal;
}

/**
 * Format FastAPI validation errors (422 array of {loc, msg}) and plain error details cleanly.
 */
export function formatApiErrorDetail(rawDetail: unknown, fallback = "Request failed"): string {
  if (rawDetail == null || rawDetail === "") return fallback;
  if (typeof rawDetail === "string") return rawDetail;
  if (Array.isArray(rawDetail)) {
    const parts = rawDetail
      .map((item) => {
        if (typeof item === "string") return item;
        if (item && typeof item === "object") {
          const obj = item as { loc?: unknown[]; msg?: string; message?: string };
          const loc = Array.isArray(obj.loc)
            ? obj.loc.filter((seg) => seg !== "body").join(".")
            : "";
          const msg = obj.msg || obj.message || JSON.stringify(obj);
          return loc ? `${loc}: ${msg}` : String(msg);
        }
        return String(item);
      })
      .filter(Boolean);
    return parts.length ? parts.join("; ") : fallback;
  }
  if (typeof rawDetail === "object") {
    const obj = rawDetail as { msg?: string; message?: string };
    return obj.msg || obj.message || JSON.stringify(obj);
  }
  return String(rawDetail);
}

export class ApiError extends Error {
  status: number;
  data: unknown;

  constructor(message: string, status: number, data: unknown = null) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.data = data;
  }
}

export async function api<T = any>(path: string, opts: ApiOptions = {}): Promise<T> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...(opts.headers ?? {}),
  };
  const fetchOpts: RequestInit = {
    method: opts.method ?? "GET",
    headers,
    signal: opts.signal,
  };
  if (opts.body !== undefined) {
    fetchOpts.body = typeof opts.body === "string" ? opts.body : JSON.stringify(opts.body);
  }

  const resp = await fetch(path, fetchOpts);
  const contentType = resp.headers.get("content-type") || "";
  const rawText = await resp.text().catch(() => "");
  let data: any = null;
  let parseFailed = false;

  if (resp.status === 204 || rawText.length === 0) {
    data = {};
  } else {
    try {
      data = JSON.parse(rawText);
    } catch {
      parseFailed = true;
    }
  }

  if (!resp.ok) {
    const rawDetail =
      data && typeof data === "object"
        ? (data.detail ?? data.error ?? data.message)
        : rawText || undefined;
    const detail = formatApiErrorDetail(rawDetail, `HTTP ${resp.status}`);
    throw new ApiError(detail, resp.status, data);
  }

  if (parseFailed) {
    const preview = rawText.trim().slice(0, 120);
    throw new Error(
      `服务端返回了非法的 JSON 响应 (${contentType || "unknown"})${preview ? `: ${preview}` : ""}`,
    );
  }

  return (data ?? {}) as T;
}

export function qp(params: Record<string, string | number | boolean | null | undefined>): string {
  const sp = new URLSearchParams();
  Object.entries(params).forEach(([k, v]) => {
    if (v !== undefined && v !== null && v !== "") {
      sp.set(k, String(v));
    }
  });
  const s = sp.toString();
  return s ? `?${s}` : "";
}

export function fmtTime(ts?: number | null): string {
  if (!ts) return "--";
  const d = new Date(ts * 1000);
  return d.toLocaleString("zh-CN", { hour12: false });
}

export function fmtBytes(bytes?: number | null): string {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n < 0) return "--";
  if (n < 1024) return `${Math.round(n)} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

export function safeNum(val: unknown, fallback: number): number {
  const n = Number(val);
  return Number.isFinite(n) ? n : fallback;
}

export function fmtNum(val: unknown, digits = 0): string {
  const n = Number(val);
  if (!Number.isFinite(n)) return "--";
  if (digits === 0) return String(Math.round(n));
  return String(Number(n.toFixed(digits)));
}

export function normalizeStars(item: { stars?: number; rarity?: string | number } | null | undefined): number {
  if (!item) return 3;
  if (typeof item.stars === "number" && item.stars >= 1) return item.stars;
  const r = item.rarity;
  if (typeof r === "string") {
    const m = r.match(/TIER_(\d)/i);
    if (m) return parseInt(m[1], 10);
    const n = parseInt(r, 10);
    if (!Number.isNaN(n)) return n <= 2 ? n + 1 : n;
  }
  if (typeof r === "number") {
    return r <= 2 ? r + 1 : r;
  }
  return 3;
}

export function clampStars(val: unknown): number {
  return Math.max(0, Math.min(6, Number(val) || 0));
}

export function downloadJson(filename: string, data: unknown): void {
  const text = typeof data === "string" ? data : JSON.stringify(data, null, 2);
  const blob = new Blob([text], { type: "application/json;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function readFileAsText(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(new Error("读取文件失败"));
    reader.readAsText(file);
  });
}

export function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(new Error("读取图片失败"));
    reader.readAsDataURL(file);
  });
}
