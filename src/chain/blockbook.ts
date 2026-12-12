/**
 * A Blockbook v2 server answering like an Esplora one: only the paths SudoPay asks for.
 * Litecoin has a single public Esplora, so its second source speaks Blockbook.
 */

interface BlockbookTx {
  txid: string;
  confirmations: number;
  blockHeight?: number;
  vin?: { addresses?: string[] }[];
  vout: { n: number; hex?: string; value: string }[];
}

type Get = (url: string) => Promise<Response>;

export async function blockbookGet(base: string, path: string, get: Get): Promise<Response> {
  const api = `${base}/api/v2`;
  const ask = async <T>(p: string, convert: (data: T) => BodyInit | null): Promise<Response> => {
    const res = await get(`${api}${p}`);
    if (res.status === 400) {
      // Blockbook says "not found" with a 400.
      const { error } = (await res.json().catch(() => ({}))) as { error?: string };
      return new Response(null, { status: /not found/i.test(error ?? "") ? 404 : 400 });
    }
    if (!res.ok) return res;
    const body = convert((await res.json()) as T);
    return new Response(body, { status: body === null ? 404 : 200 });
  };

  if (path === "/blocks/tip/height") {
    return ask<{ blockbook: { bestHeight: number } }>("", (d) => String(d.blockbook.bestHeight));
  }
  if (path === "/fee-estimates") {
    // Coins per 1000 bytes -> satoshi per byte.
    return ask<{ result: string }>("/estimatefee/6", (d) => JSON.stringify({ "6": Math.max(1, Number(d.result) * 1e5) }));
  }
  const [, kind, id, rest] = /^\/(block-height|block|tx|address)\/([^/]+)(\/.*)?$/.exec(path) ?? [];
  if (kind === "block-height") return ask<{ blockHash: string }>(`/block-index/${id}`, (d) => d.blockHash || null);
  if (kind === "block" && rest === "/raw") {
    return ask<{ hex: string }>(`/rawblock/${id}`, (d) => new Uint8Array(Buffer.from(d.hex, "hex")));
  }
  if (kind === "block" && !rest) {
    return ask<{ time: number }>(`/block/${id}?pageSize=1`, (d) => JSON.stringify({ timestamp: d.time }));
  }
  if (kind === "tx" && !rest) return ask<BlockbookTx>(`/tx/${id}`, (d) => JSON.stringify(toEsplora(d)));
  if (kind === "address" && rest === "/txs/mempool") {
    // Unconfirmed transactions come first in the list.
    return ask<{ transactions?: BlockbookTx[] }>(`/address/${id}?details=txs&pageSize=50`, (d) =>
      JSON.stringify((d.transactions ?? []).filter((t) => t.confirmations === 0).map(toEsplora)),
    );
  }
  if (kind === "address" && !rest) {
    return ask<{ totalReceived: string; totalSent: string; txs: number }>(`/address/${id}?details=basic`, (d) =>
      JSON.stringify({ chain_stats: { funded_txo_sum: Number(d.totalReceived), spent_txo_sum: Number(d.totalSent), tx_count: d.txs } }),
    );
  }
  throw new Error(`no Blockbook equivalent for ${path}`);
}

function toEsplora(t: BlockbookTx) {
  const confirmed = t.confirmations > 0;
  return {
    txid: t.txid,
    status: confirmed ? { confirmed, block_height: t.blockHeight } : { confirmed },
    vin: (t.vin ?? []).map((i) => ({ prevout: { scriptpubkey_address: i.addresses?.[0] } })),
    vout: [...t.vout].sort((a, b) => a.n - b.n).map((o) => ({ scriptpubkey: o.hex ?? "", value: Number(o.value) })),
  };
}
