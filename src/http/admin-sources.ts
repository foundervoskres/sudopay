import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { checkReauth, getOwner } from "../auth/owner.js";
import { builtinChain, isTestnet, sendsTron, toEndpoint, type TokenChain } from "../chain/chains.js";
import type { Endpoint } from "../chain/rpc.js";
import { checkSource, keyHeader, pingSources, type Ping } from "../chain/source-check.js";
import { countingSince, sourceStats } from "../chain/source-stats.js";
import { customSources, listSources, saveSources, sourcesRev } from "../chain/sources.js";
import { toEsploraSource, utxoChain, type EsploraSource } from "../chain/utxo-sources.js";
import type { DB } from "../db/index.js";
import { NETWORK_IDS, type NetworkId } from "../money/networks.js";
import { ApiError } from "./errors.js";

/** Admin API for the blockchain sources of each network. Changes need the password or the 2FA code. */

const Network = z.enum(NETWORK_IDS as [NetworkId, ...NetworkId[]]);
const NewSource = z.object({ network: Network, url: z.string().trim().min(1).max(500), key: z.string().trim().max(200).optional() });
const PING_CACHE_MS = 30_000;

type Source = Endpoint | EsploraSource;
const isToken = (n: NetworkId): n is TokenChain["network"] => n === "usdt_trc20" || n === "usdt_bep20";
const urlOf = (s: Source) => ("url" in s ? s.url : s.base);

export function registerSources(app: FastifyInstance, db: DB): void {
  const reauth = async (body: unknown) => {
    const b = z.object({ password: z.string().max(256).optional(), code: z.string().max(10).optional() }).parse(body ?? {});
    if (!(await checkReauth(db, b))) throw new ApiError(403, "reauth_failed", getOwner(db)?.totpSecret ? "Wrong 2FA code" : "Wrong password");
  };
  const builtin = (n: NetworkId): Source[] => (isToken(n) ? builtinChain(n, isTestnet(db)).endpoints : (utxoChain(n, isTestnet(db))?.sources ?? []));
  const list = (n: NetworkId) => listSources<Source>(db, n, isTestnet(db), builtin(n), isToken(n) ? toEndpoint : toEsploraSource);
  const readable = () => NETWORK_IDS.filter((n) => builtin(n).length);
  /** A payment is confirmed only after a second source agrees, so two must stay on where there are two. */
  const minOn = (n: NetworkId) => Math.min(2, builtin(n).length);

  const toApi = (n: NetworkId) => ({
    network: n,
    min_on: minOn(n),
    changed: customSources(db, n, isTestnet(db)).length > 0 || list(n).some((x, i) => !x.on || x.source.name !== builtin(n)[i]?.name),
    sources: list(n).map(({ source: s, on, custom }) => ({
      name: s.name,
      custom,
      on,
      ...shown(urlOf(s), s.headers),
      /** Days of transfers it keeps; null: everything, or not a question for this network. */
      history_days: "logDepthSec" in s && s.logDepthSec ? Math.round((s.logDepthSec / 86_400) * 10) / 10 : null,
      ...(n === "usdt_trc20" ? { sends: sendsTron(s as Endpoint) } : {}),
      ...sourceStats(s.statsKey!),
    })),
  });

  app.get("/sources", async () => ({ testnet: isTestnet(db), counting_since: countingSince, networks: readable().map(toApi) }));

  let pinged: { key: string; at: number; result: Promise<Record<string, Record<string, Ping>>> } | null = null;
  app.get("/sources/ping", async () => {
    const key = [isTestnet(db), ...readable().map((n) => sourcesRev(db, n, isTestnet(db)))].join();
    if (pinged?.key !== key || Date.now() - pinged.at > PING_CACHE_MS) {
      const all = readable().map(async (n) => [n, await pingSources(n, list(n).filter((x) => x.on).map((x) => x.source))] as const);
      pinged = { key, at: Date.now(), result: Promise.all(all).then((r) => Object.fromEntries(r)) };
    }
    return { networks: await pinged.result };
  });

  const parseNew = (body: unknown) => {
    const b = NewSource.parse(body);
    if (!builtin(b.network).length) throw new ApiError(400, "network_unavailable", "This network is not read in the current mode");
    let url: URL;
    try {
      url = new URL(b.url);
    } catch {
      throw new ApiError(400, "invalid_url", "Not a web address");
    }
    if (!/^https?:$/.test(url.protocol) || url.username || url.password) throw new ApiError(400, "invalid_url", "The address must start with https:// or http:// and have no login in it");
    const header = b.key ? keyHeader(b.url) : null;
    if (b.key && !header) throw new ApiError(400, "key_in_url", "This provider takes the key as part of the address");
    return { network: b.network, url: b.url, host: url.hostname, headers: header ? { [header]: b.key! } : undefined };
  };

  /** Tries it without saving. Takes up to half a minute. */
  app.post("/sources/check", async (req) => {
    const n = parseNew(req.body);
    const r = await checkSource(n.network, isTestnet(db), n.url, n.headers);
    return { ok: r.ok, checks: r.checks };
  });

  /** Checks again and adds it first in the list, or last. */
  app.post("/sources", async (req) => {
    await reauth(req.body);
    const first = z.object({ first: z.boolean().default(true) }).parse(req.body).first;
    const n = parseNew(req.body);
    const testnet = isTestnet(db);
    const r = await checkSource(n.network, testnet, n.url, n.headers);
    if (!r.ok) throw new ApiError(400, "source_failed", "The source did not pass the check");
    const now = list(n.network);
    const same = (s: Source) => urlOf(s) === r.source.url && JSON.stringify(s.headers) === JSON.stringify(r.source.headers);
    if (now.some((x) => same(x.source))) throw new ApiError(409, "source_exists", "This source is in the list already");
    const names = now.map((x) => x.source.name);
    let name = n.host;
    for (let i = 2; names.includes(name); i++) name = `${n.host} ${i}`;
    saveSources(db, n.network, testnet, {
      custom: [...customSources(db, n.network, testnet), { name, ...r.source }],
      order: first ? [name, ...names] : [...names, name],
      off: now.filter((x) => !x.on).map((x) => x.source.name),
    });
    return toApi(n.network);
  });

  /** The whole list as the owner left it: order, on or off; an own source left out is deleted. */
  app.put("/sources/:network", async (req) => {
    await reauth(req.body);
    const network = Network.parse((req.params as { network: string }).network);
    const b = z
      .union([z.object({ reset: z.literal(true) }), z.object({ sources: z.array(z.object({ name: z.string(), on: z.boolean() })).min(1).max(50) })])
      .parse(req.body);
    const testnet = isTestnet(db);
    if ("reset" in b) {
      saveSources(db, network, testnet, null);
      return toApi(network);
    }
    const now = list(network);
    const names = b.sources.map((s) => s.name);
    const known = new Set(now.map((x) => x.source.name));
    if (new Set(names).size !== names.length || names.some((n) => !known.has(n)) || now.some((x) => !x.custom && !names.includes(x.source.name))) {
      throw new ApiError(409, "sources_changed", "The list has changed, reload the page");
    }
    const on = now.filter((x) => b.sources.some((s) => s.on && s.name === x.source.name)).map((x) => x.source);
    if (on.length < minOn(network)) throw new ApiError(400, "too_few_sources", `Keep at least ${minOn(network)} sources on`);
    if (network === "usdt_trc20" && !on.some((s) => sendsTron(s as Endpoint))) {
      throw new ApiError(400, "no_sending_source", "Keep at least one source that can send transactions, or USDT can't be collected");
    }
    saveSources(db, network, testnet, {
      custom: customSources(db, network, testnet).filter((c) => names.includes(c.name)),
      order: names,
      off: b.sources.filter((s) => !s.on).map((s) => s.name),
    });
    return toApi(network);
  });
}

/** The address without its secrets: a long piece of the path or the query is most likely a key. */
function shown(url: string, headers?: Record<string, string>): { address: string; key: string | null } {
  const u = new URL(url);
  let key: string | null = Object.values(headers ?? {})[0] ?? null;
  const path = u.pathname
    .split("/")
    .map((p) => (p.length >= 16 ? ((key = p), "…") : p))
    .join("/");
  for (const v of u.searchParams.values()) key = v;
  return { address: `${u.host}${path === "/" ? "" : path}`, key: key ? `••••${key.length > 8 ? key.slice(-4) : ""}` : null };
}
