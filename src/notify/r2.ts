import crypto from "node:crypto";

/** Puts files into a Cloudflare R2 bucket: plain HTTPS requests signed the S3 way (AWS Signature V4). */

export interface R2Bucket {
  /** As Cloudflare shows it ("S3 API"): https://<account>.r2.cloudflarestorage.com/<bucket> */
  url: string;
  keyId: string;
  secret: string;
}

/** Only Cloudflare's own hosts, so the server can't be told to send files anywhere else. */
export const R2_URL = /^https:\/\/[0-9a-f]{32}(\.[a-z]+)?\.r2\.cloudflarestorage\.com\/[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/;

const sha256 = (data: string | Buffer) => crypto.createHash("sha256").update(data).digest("hex");
const hmac = (key: string | Buffer, data: string) => crypto.createHmac("sha256", key).update(data).digest();

/** `name` may hold letters, digits and "-._/" only: they go into the signed address as they are. */
export function signR2(method: "PUT" | "DELETE", b: R2Bucket, name: string, body: Buffer, now: number): { url: string; headers: Record<string, string> } {
  const url = new URL(`${b.url}/${name}`);
  const time = new Date(now).toISOString().replace(/[-:]|\.\d{3}/g, "");
  const scope = `${time.slice(0, 8)}/auto/s3/aws4_request`;
  const hash = sha256(body);
  const signed = "host;x-amz-content-sha256;x-amz-date";
  const request = [method, url.pathname, "", `host:${url.host}`, `x-amz-content-sha256:${hash}`, `x-amz-date:${time}`, "", signed, hash].join("\n");
  const key = ["auto", "s3", "aws4_request"].reduce<Buffer>((k, part) => hmac(k, part), hmac(`AWS4${b.secret}`, time.slice(0, 8)));
  const signature = hmac(key, ["AWS4-HMAC-SHA256", time, scope, sha256(request)].join("\n")).toString("hex");
  return {
    url: url.href,
    headers: { "x-amz-content-sha256": hash, "x-amz-date": time, authorization: `AWS4-HMAC-SHA256 Credential=${b.keyId}/${scope}, SignedHeaders=${signed}, Signature=${signature}` },
  };
}

async function call(method: "PUT" | "DELETE", b: R2Bucket, name: string, body: Buffer, fetchImpl: typeof fetch, now: number): Promise<void> {
  const { url, headers } = signR2(method, b, name, body, now);
  const res = await fetchImpl(url, { method, headers, ...(method === "PUT" ? { body: new Uint8Array(body) } : {}), signal: AbortSignal.timeout(120_000) }).catch(() => {
    throw new Error("no answer from this address");
  });
  if (res.ok) return;
  const why = /<Message>([^<]*)<\/Message>/.exec(await res.text().catch(() => ""))?.[1];
  throw new Error(why || `HTTP ${res.status}`);
}

export const putToR2 = (b: R2Bucket, name: string, file: Buffer, fetchImpl: typeof fetch = fetch, now = Date.now()) => call("PUT", b, name, file, fetchImpl, now);
export const deleteFromR2 = (b: R2Bucket, name: string, fetchImpl: typeof fetch = fetch, now = Date.now()) => call("DELETE", b, name, Buffer.alloc(0), fetchImpl, now);
