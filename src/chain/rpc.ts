import { countRequest } from "./source-stats.js";
import type { SourceBase } from "./sources.js";

/**
 * JSON-RPC over an ordered list of sources. The first healthy source answers; on an error
 * or 429 that source is paused and the next one is tried. Each source has its own pace
 * (minimum gap between requests) set below what was measured for it.
 */

export interface Endpoint extends SourceBase {
  url: string;
  /**
   * How far back this source keeps logs, seconds. Older ranges come back as an empty list
   * with no error, so they are never sent to it. Unset: full history.
   */
  logDepthSec?: number;
  /** TRON: false when it can't send transactions (no /wallet API next to the JSON-RPC one). */
  native?: boolean;
}

export class RpcError extends Error {
  constructor(
    message: string,
    readonly source: string,
    readonly code?: number,
  ) {
    super(message);
  }
}

interface SourceState {
  nextFreeAt: number;
  pausedUntil: number;
  /** Requests are chained so the pace holds even for concurrent callers. */
  queue: Promise<unknown>;
}

const TIMEOUT_MS = 20_000;
const PAUSE_ON_429_MS = 30_000;
const PAUSE_ON_ERROR_MS = 10_000;

export class RpcPool {
  private readonly state = new Map<string, SourceState>();
  private id = 0;

  constructor(
    readonly endpoints: Endpoint[],
    private readonly opts: { fetchImpl?: typeof fetch; log?: (m: string) => void } = {},
  ) {
    if (!endpoints.length) throw new Error("RpcPool needs at least one endpoint");
    for (const e of endpoints) this.state.set(e.name, { nextFreeAt: 0, pausedUntil: 0, queue: Promise.resolve() });
  }

  /** Calls the first healthy source, falling through the list on failure. */
  async call<T>(
    method: string,
    params: unknown[],
    opts: { exclude?: string; only?: (e: Endpoint) => boolean } = {},
  ): Promise<{ result: T; source: string }> {
    const candidates = this.endpoints.filter((e) => e.name !== opts.exclude && (!opts.only || opts.only(e)));
    if (!candidates.length) throw new RpcError("no other source configured", opts.exclude ?? "");
    const now = Date.now();
    // Healthy sources first, in list order; paused ones only as a last resort.
    const ordered = [
      ...candidates.filter((e) => this.state.get(e.name)!.pausedUntil <= now),
      ...candidates.filter((e) => this.state.get(e.name)!.pausedUntil > now),
    ];
    const errors: string[] = [];
    for (const ep of ordered) {
      try {
        return { result: await this.callOne<T>(ep, method, params), source: ep.name };
      } catch (err) {
        const e = err as RpcError;
        errors.push(`${ep.name}: ${e.message}`);
        // A contract revert is the answer, not a source failure.
        if (e.code === 3) throw e;
      }
    }
    throw new RpcError(`${method} failed on every source: ${errors.join("; ")}`, "all");
  }

  /** Calls one named source only (used for the second-source recheck). */
  async callSource<T>(name: string, method: string, params: unknown[]): Promise<T> {
    const ep = this.endpoints.find((e) => e.name === name);
    if (!ep) throw new RpcError(`unknown source ${name}`, name);
    return this.callOne<T>(ep, method, params);
  }

  private callOne<T>(ep: Endpoint, method: string, params: unknown[]): Promise<T> {
    const st = this.state.get(ep.name)!;
    const run = st.queue.then(async () => {
      const wait = st.nextFreeAt - Date.now();
      if (wait > 0) await sleep(wait);
      st.nextFreeAt = Date.now() + ep.minIntervalMs;
      try {
        const result = await this.request<T>(ep, method, params);
        countRequest(ep.statsKey);
        return result;
      } catch (err) {
        const e = err as RpcError;
        countRequest(ep.statsKey, e.code === 429 ? "429" : e.code === undefined ? (/^HTTP (\d+)/.exec(e.message)?.[1] ?? "network") : undefined);
        // Throttled or unreachable: rest this source. A JSON-RPC error is about the request.
        if (e.code === 429) st.pausedUntil = Date.now() + PAUSE_ON_429_MS;
        else if (e.code === undefined) st.pausedUntil = Date.now() + PAUSE_ON_ERROR_MS;
        throw err;
      }
    });
    st.queue = run.catch(() => undefined);
    return run;
  }

  private async request<T>(ep: Endpoint, method: string, params: unknown[]): Promise<T> {
    const doFetch = this.opts.fetchImpl ?? fetch;
    let res: Response;
    try {
      res = await doFetch(ep.url, {
        method: "POST",
        headers: { "content-type": "application/json", "user-agent": "SudoPay", ...ep.headers },
        redirect: ep.headers ? "manual" : "follow", // a key goes to its own host only
        body: JSON.stringify({ jsonrpc: "2.0", id: ++this.id, method, params }),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (err) {
      throw new RpcError(`network error: ${(err as Error).message}`, ep.name);
    }
    if (res.status === 429) throw new RpcError("rate limited (HTTP 429)", ep.name, 429);
    if (!res.ok) throw new RpcError(`HTTP ${res.status}`, ep.name);
    let body: { result?: T; error?: { code: number; message: string } };
    try {
      body = (await res.json()) as typeof body;
    } catch {
      throw new RpcError("invalid JSON in response", ep.name);
    }
    if (body.error) {
      // Some sources signal throttling as HTTP 200 with a JSON-RPC error.
      const throttled = /rate|limit|too many|exceed.*(request|quota)/i.test(body.error.message);
      throw new RpcError(body.error.message, ep.name, throttled ? 429 : body.error.code);
    }
    if (!("result" in body)) throw new RpcError("response without result", ep.name);
    return body.result as T;
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
