/**
 * Record / replay cassettes for outbound HTTP and JSON-RPC (#430).
 *
 * `MCP_FIXTURE_MODE` selects one of:
 *
 * - `record`: performs real requests through the given fetch, redacts the
 *   request and response, and appends them to the cassette file.
 * - `replay`: answers each request from the cassette and never touches the
 *   network. A request with no recorded match throws `CASSETTE_MISS`, so CI
 *   fails loudly instead of quietly calling a live endpoint.
 *
 * Matching is deterministic. A request is keyed by HTTP method, normalized
 * path with sorted query parameters, and a canonical body. For JSON-RPC the
 * body key is `{ method, params }` with sorted object keys, so the `id` field
 * and key order do not affect matching. Matching is done on the redacted
 * request, so a recording and a later replay produce the same key even when a
 * signature or key in the body differs.
 *
 * Redaction runs before anything is written: secret-named JSON fields are
 * replaced, and the shared `redactSecrets` patterns are applied to every string.
 * Secret-bearing headers are never recorded.
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "fs";
import { dirname } from "path";
import { redactSecrets } from "./redaction.js";

export type FixtureMode = "record" | "replay";

export const FIXTURE_MODE_ENV = "MCP_FIXTURE_MODE";
export const FIXTURE_FILE_ENV = "MCP_FIXTURE_FILE";
export const CASSETTE_VERSION = 1;

/** JSON object keys whose values are always replaced before recording. */
const SENSITIVE_KEY =
  /^(signedxdr|signedtxxdr|signature|signatures|secret|secretkey|seed|mnemonic|privatekey|apikey|api_key|authorization|token|accesstoken|auth_token|password)$/i;

/** Response headers that are safe to keep. Everything else is dropped. */
const RECORDED_HEADERS = ["content-type"];

export interface CassetteEntry {
  /** Canonical match key (method, normalized path, canonical body). */
  key: string;
  request: { method: string; path: string; body: string | null };
  response: { status: number; headers: Record<string, string>; body: string };
}

export interface Cassette {
  version: number;
  entries: CassetteEntry[];
}

export class CassetteMissingError extends Error {
  readonly code = "CASSETTE_MISS";
  constructor(key: string, file: string) {
    super(
      `CASSETTE_MISS: no recorded response for ${key.split("\n")[0]} in ${file}. ` +
        "Replay mode makes no network calls; re-record the fixture with MCP_FIXTURE_MODE=record.",
    );
  }
}

/** Read the mode from env. Unset returns null. Any other value throws. */
export function resolveFixtureMode(env: NodeJS.ProcessEnv = process.env): FixtureMode | null {
  const raw = env[FIXTURE_MODE_ENV]?.trim();
  if (!raw) return null;
  if (raw === "record" || raw === "replay") return raw;
  throw new Error(`${FIXTURE_MODE_ENV} must be "record" or "replay" (got "${raw}").`);
}

/** Deterministic JSON: object keys sorted at every level. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    const parts = Object.keys(obj)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`);
    return `{${parts.join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/** Replace secret-named fields and apply the shared string redaction everywhere. */
export function redactValue(value: unknown): unknown {
  if (typeof value === "string") return redactSecrets(value);
  if (Array.isArray(value)) return value.map(redactValue);
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SENSITIVE_KEY.test(k) ? "[REDACTED]" : redactValue(v);
    }
    return out;
  }
  return value;
}

/** Redact a raw body. JSON bodies keep their structure; other bodies are scrubbed as text. */
export function redactBody(body: string | null): string | null {
  if (body === null) return null;
  try {
    return JSON.stringify(redactValue(JSON.parse(body)));
  } catch {
    return redactSecrets(body);
  }
}

/** Method, normalized path, and canonical (redacted) body. */
export function requestKey(method: string, url: string, body: string | null): string {
  const parsed = new URL(url);
  const params = [...parsed.searchParams.entries()].sort(([a], [b]) => a.localeCompare(b));
  const query = params.length
    ? `?${params.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join("&")}`
    : "";
  const path = (parsed.pathname.replace(/\/+$/, "") || "/") + query;

  let canonicalBody = "";
  if (body !== null) {
    try {
      const parsedBody = JSON.parse(body) as Record<string, unknown>;
      // JSON-RPC: the id is per-call noise, so only method and params identify the call.
      canonicalBody =
        parsedBody &&
        typeof parsedBody === "object" &&
        "method" in parsedBody &&
        "jsonrpc" in parsedBody
          ? canonicalJson({ method: parsedBody.method, params: parsedBody.params ?? null })
          : canonicalJson(parsedBody);
    } catch {
      canonicalBody = body;
    }
  }
  return `${method.toUpperCase()} ${path}\n${canonicalBody}`;
}

/** Body text of a request. Only string bodies are keyed; other body types are not used by the server. */
function readBodyText(init: RequestInit | undefined): string | null {
  if (init?.body === undefined || init.body === null) return null;
  return typeof init.body === "string" ? init.body : String(init.body);
}

function urlOf(input: RequestInfo | URL): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

function methodOf(input: RequestInfo | URL, init: RequestInit | undefined): string {
  return (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
}

function loadCassette(file: string): Cassette {
  if (!existsSync(file)) {
    throw new Error(
      `Replay cassette not found: ${file}. Record it first with MCP_FIXTURE_MODE=record.`,
    );
  }
  const parsed = JSON.parse(readFileSync(file, "utf-8")) as Cassette;
  if (parsed.version !== CASSETTE_VERSION || !Array.isArray(parsed.entries)) {
    throw new Error(
      `Cassette ${file} has an unsupported format (expected version ${CASSETTE_VERSION}).`,
    );
  }
  return parsed;
}

function writeCassette(file: string, cassette: Cassette): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  writeFileSync(tmp, `${JSON.stringify(cassette, null, 2)}\n`);
  renameSync(tmp, file);
}

export interface CassetteFetchOptions {
  mode: FixtureMode;
  file: string;
  /** The real network fetch. Used in record mode only; replay never calls it. */
  realFetch: typeof fetch;
}

/** Build a fetch that records or replays according to `mode`. */
export function createCassetteFetch(opts: CassetteFetchOptions): typeof fetch {
  if (opts.mode === "record") {
    const cassette: Cassette = existsSync(opts.file)
      ? loadCassette(opts.file)
      : { version: CASSETTE_VERSION, entries: [] };
    return async (input, init) => {
      const method = methodOf(input, init);
      const url = urlOf(input);
      const body = redactBody(readBodyText(init));
      const response = await opts.realFetch(input, init);
      const text = await response.clone().text();
      const headers: Record<string, string> = {};
      for (const name of RECORDED_HEADERS) {
        const value = response.headers.get(name);
        if (value) headers[name] = value;
      }
      const entry: CassetteEntry = {
        key: requestKey(method, url, body),
        request: { method, path: new URL(url).pathname, body },
        response: { status: response.status, headers, body: redactBody(text) ?? "" },
      };
      cassette.entries.push(entry);
      writeCassette(opts.file, cassette);
      return response;
    };
  }

  // Replay: the cassette is loaded once. A key recorded several times is served
  // in recorded order, then the last recording repeats.
  const cassette = loadCassette(opts.file);
  const byKey = new Map<string, CassetteEntry[]>();
  for (const entry of cassette.entries) {
    const list = byKey.get(entry.key) ?? [];
    list.push(entry);
    byKey.set(entry.key, list);
  }
  const cursor = new Map<string, number>();

  return async (input, init) => {
    const method = methodOf(input, init);
    const url = urlOf(input);
    const body = redactBody(readBodyText(init));
    const key = requestKey(method, url, body);
    const matches = byKey.get(key);
    if (!matches || matches.length === 0) {
      throw new CassetteMissingError(key, opts.file);
    }
    const index = Math.min(cursor.get(key) ?? 0, matches.length - 1);
    cursor.set(key, index + 1);
    const entry = matches[index]!;
    return new Response(entry.response.body, {
      status: entry.response.status,
      headers: entry.response.headers,
    });
  };
}

/** Resolve the fixture fetch from env, or return null when no fixture mode is set. */
export function fixtureFetchFromEnv(
  realFetch: typeof fetch,
  env: NodeJS.ProcessEnv = process.env,
): typeof fetch | null {
  const mode = resolveFixtureMode(env);
  if (mode === null) return null;
  const file = env[FIXTURE_FILE_ENV]?.trim();
  if (!file) {
    throw new Error(
      `${FIXTURE_FILE_ENV} must name the cassette file when ${FIXTURE_MODE_ENV} is set.`,
    );
  }
  return createCassetteFetch({ mode, file, realFetch });
}
