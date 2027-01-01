// GET requests only. Never copy error messages, request URLs, headers or response bodies to CI.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export function retryAt(value: string | null, now = Date.now()) {
  // Respect both Retry-After forms. Without a server hint, wait for a later slot.
  const until = value && /^\d+$/.test(value.trim()) ? now + Number(value) * 1000 : Date.parse(value || "");
  return Number.isSafeInteger(until) && until > now ? until : now + 6 * 3600_000;
}

export const hosts = {
  address: "dapi.kakao.com",
  keyword: "dapi.kakao.com",
  category: "dapi.kakao.com",
  walk: "dapi.kakao.com",
  rating: "place-api.map.kakao.com",
  search: "m.place.naver.com",
  home: "m.place.naver.com",
  menu: "m.place.naver.com",
} as const;
type Operation = keyof typeof hosts;

export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const codes = new Set([
  "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT", "UND_ERR_SOCKET",
  "ENOTFOUND", "EAI_AGAIN", "ETIMEDOUT", "ECONNRESET", "ECONNREFUSED", "EHOSTUNREACH", "ENETUNREACH",
  "EPIPE", "EACCES", "EPROTO", "ERR_TLS_CERT_ALTNAME_INVALID", "CERT_HAS_EXPIRED",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE", "UNABLE_TO_GET_ISSUER_CERT_LOCALLY", "SELF_SIGNED_CERT_IN_CHAIN",
]);

// Node fetch often reports only "fetch failed". Underlying errors can be nested or aggregated.
export function networkCode(error: unknown, depth = 0): string {
  if (!error || typeof error !== "object" || depth > 4) return "NETWORK_ERROR";
  const e = error as { code?: unknown; name?: string; cause?: unknown; errors?: unknown[] };
  if (e.name === "TimeoutError" || e.name === "AbortError") return "REQUEST_TIMEOUT";
  if (typeof e.code === "string" && codes.has(e.code)) return e.code;
  for (const err of [e.cause, ...(Array.isArray(e.errors) ? e.errors : [])]) {
    const code = networkCode(err, depth + 1);
    if (code !== "NETWORK_ERROR") return code;
  }
  return "NETWORK_ERROR";
}

export class MapError extends Error {
  readonly code: string;
  readonly operation: Operation;
  constructor(op: Operation, code: string) {
    super(hosts[op] + " " + op + " " + code);
    this.code = code;
    this.operation = op;
  }
}

type State = { failures: number; stopped?: string; next: number };
const transient = new Set(["NETWORK_ERROR", "REQUEST_TIMEOUT", "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT", "UND_ERR_SOCKET", "EAI_AGAIN",
  "ETIMEDOUT", "ECONNRESET", "ECONNREFUSED", "EPIPE", "HTTP_408", "EMPTY_BODY"]);

export class MapHttp {
  private states = new Map<string, State>();
  private delays = new Map<string, number>([
    [hosts.walk, 200], [hosts.rating, 1000], [hosts.search, 3000],
  ]);
  private timeoutMs: number;
  private wait: typeof sleep;
  private stateFile?: string;

  private cooldowns(): Record<string, number> {
    if (!this.stateFile || !existsSync(this.stateFile)) return {};
    const values = JSON.parse(readFileSync(this.stateFile, "utf8"));
    return Object.fromEntries([...new Set(Object.values(hosts))]
      .filter((host) => Number.isSafeInteger(values[host]) && values[host] > Date.now())
      .map((host) => [host, values[host]]));
  }

  private defer(host: string, until: number) {
    if (!this.stateFile) return;
    const state = this.cooldowns();
    state[host] = Math.max(state[host] ?? 0, until);
    mkdirSync(dirname(this.stateFile), { recursive: true });
    writeFileSync(this.stateFile + ".tmp", JSON.stringify(state));
    renameSync(this.stateFile + ".tmp", this.stateFile);
  }

  constructor(timeoutMs = 12000, wait = sleep, file = process.env.LUNCH_MAP_COOLDOWN) {
    this.stateFile = file;
    this.timeoutMs = timeoutMs;
    this.wait = wait;
  }

  setDelay(host: string, ms: number) { this.delays.set(host, ms); }

  stopped(op: Operation) { return this.states.get(hosts[op])?.stopped; }

  // All lookups in a run are serial. Stop a broken host, not the other data sources.
  async get(op: Operation, url: string, headers: Record<string, string>): Promise<string> {
    const host = hosts[op];
    if (new URL(url).origin !== "https://" + host) throw new Error("Unexpected map service");
    const state: State = this.states.get(host) ?? { failures: 0, next: 0 };
    this.states.set(host, state);
    if (!state.stopped && this.cooldowns()[host]) {
      state.stopped = "HTTP_429";
      console.warn("::warning::" + host + " Retry-After 대기 중 · 요청 생략");
    }
    if (state.stopped) throw new MapError(op, "SKIPPED");

    for (let attempt = 1; ; attempt++) {
      const delay = Math.max(state.next - Date.now(), attempt === 1 ? 0 : 1000);
      if (delay > 0) await this.wait(delay);
      const start = Date.now();
      const signal = AbortSignal.timeout(this.timeoutMs);
      let code: string;
      let quotaUntil = 0;
      try {
        const res = await fetch(url, { headers, signal, redirect: "error" });
        if (res.ok) {
          const body = await res.text();
          if (body.trim()) {
            state.failures = 0;
            return body;
          }
          code = "EMPTY_BODY";
        } else {
          code = "HTTP_" + res.status;
          if (res.status === 429) quotaUntil = retryAt(res.headers.get("retry-after"));
          await res.body?.cancel().catch(() => {});
        }
      } catch (err) {
        code = signal.aborted ? "REQUEST_TIMEOUT" : networkCode(err);
      } finally {
        state.next = Date.now() + (this.delays.get(host) ?? 0);
      }

      if (quotaUntil) this.defer(host, quotaUntil);
      const retry = attempt === 1 && (transient.has(code) || /^HTTP_5\d\d$/.test(code));
      const err = new MapError(op, code);
      console.warn("[map] " + err.message + " attempt=" + attempt + " elapsedMs=" + (Date.now() - start)
        + " timeoutMs=" + this.timeoutMs + " retry=" + retry);
      if (retry) continue;
      state.failures++;
      if (state.failures >= 3 || ["HTTP_401", "HTTP_403", "HTTP_429"].includes(code)) {
        state.stopped = code;
        console.warn("::warning::" + host + " 요청 중단 · " + code + " · 연속 실패 " + state.failures + "회");
      }
      throw err;
    }
  }
}

export const mapHttp = new MapHttp();
