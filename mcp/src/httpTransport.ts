/**
 * Streamable HTTP transport for the MindVault MCP server (#417).
 *
 * Lets remote agents and cloud orchestrators reach the server without spawning
 * a local stdio subprocess. The default stdio transport is unchanged; this
 * module is used only when `--transport http` is passed.
 *
 * Security model:
 * - Binds to `127.0.0.1` unless a host is passed explicitly.
 * - Every `/mcp` request requires `Authorization: Bearer <MCP_HTTP_AUTH_TOKEN>`
 *   and gets `401` otherwise. The token is compared in constant time.
 * - Request bodies are capped (`MAX_HTTP_BODY_BYTES`) and rejected with `413`.
 * - Each MCP session gets its own `Server` and transport, so cancellation and
 *   progress notifications stay scoped to the session that issued them.
 *
 * Endpoints:
 * - `GET /health` — unauthenticated liveness probe; reports the session count.
 * - `POST /mcp` — JSON-RPC requests. The first request must be `initialize`.
 * - `GET /mcp` — server-to-client SSE stream for an existing session.
 * - `DELETE /mcp` — ends a session.
 */

import { randomUUID, timingSafeEqual } from "node:crypto";
import {
  createServer as createHttpServer,
  type IncomingMessage,
  type Server as HttpServer,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";

import type { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";

export const DEFAULT_HTTP_HOST = "127.0.0.1";
export const DEFAULT_HTTP_PORT = 3100;
export const MAX_HTTP_BODY_BYTES = 1024 * 1024;
export const MIN_HTTP_AUTH_TOKEN_LENGTH = 16;
export const MCP_PATH = "/mcp";
export const HEALTH_PATH = "/health";
const SESSION_HEADER = "mcp-session-id";

export type TransportMode = { kind: "stdio" } | { kind: "http"; host: string; port: number };

/**
 * Parses `--transport stdio|http` and `--port <n>` from argv. Unknown flags
 * are ignored so existing invocations keep working. Stdio is the default.
 */
export function parseTransportArgs(argv: readonly string[]): TransportMode {
  let transport = "stdio";
  let portArg: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--transport") {
      transport = argv[++i] ?? "";
    } else if (arg.startsWith("--transport=")) {
      transport = arg.slice("--transport=".length);
    } else if (arg === "--port") {
      portArg = argv[++i];
    } else if (arg.startsWith("--port=")) {
      portArg = arg.slice("--port=".length);
    }
  }

  if (transport === "stdio") return { kind: "stdio" };
  if (transport !== "http") {
    throw new Error(`Unsupported --transport "${transport}"; expected "stdio" or "http".`);
  }

  const port = Number(portArg ?? DEFAULT_HTTP_PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid --port "${portArg}"; expected an integer from 1 to 65535.`);
  }
  return { kind: "http", host: DEFAULT_HTTP_HOST, port };
}

/** Constant-time check of a `Bearer <token>` Authorization header. */
export function isAuthorized(header: string | undefined, expectedToken: string): boolean {
  if (!header || !header.startsWith("Bearer ")) return false;
  const given = Buffer.from(header.slice("Bearer ".length).trim(), "utf8");
  const expected = Buffer.from(expectedToken, "utf8");
  if (given.length !== expected.length) return false;
  return timingSafeEqual(given, expected);
}

export interface HttpTransportOptions {
  /** Builds a fresh MCP server; called once per session. */
  createServer: () => Server;
  /** Bearer token required on `/mcp`. Must be at least 16 characters. */
  authToken: string;
  host?: string;
  port: number;
  maxBodyBytes?: number;
  /** Receives human-readable log lines. Defaults to silent. */
  log?: (message: string) => void;
}

export interface RunningHttpServer {
  /** Port actually bound (useful when `port` is 0 in tests). */
  readonly port: number;
  readonly url: string;
  sessionCount(): number;
  /** Closes every session, then the listener. Safe to call more than once. */
  close(): Promise<void>;
}

interface SessionEntry {
  transport: StreamableHTTPServerTransport;
  server: Server;
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(code);
  }
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  if (res.headersSent) {
    res.end();
    return;
  }
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}

async function readJsonBody(req: IncomingMessage, limit: number): Promise<unknown> {
  const declared = Number(req.headers["content-length"]);
  if (Number.isFinite(declared) && declared > limit) {
    throw new HttpError(413, "payload_too_large");
  }

  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > limit) {
      throw new HttpError(413, "payload_too_large");
    }
    chunks.push(buf);
  }

  const text = Buffer.concat(chunks).toString("utf8");
  if (text.length === 0) return undefined;
  try {
    return JSON.parse(text);
  } catch {
    throw new HttpError(400, "invalid_json");
  }
}

/**
 * Starts the HTTP listener. Resolves once the socket is bound. Throws if the
 * auth token is too short or the port is already in use.
 */
export async function startHttpTransport(
  options: HttpTransportOptions,
): Promise<RunningHttpServer> {
  if (options.authToken.length < MIN_HTTP_AUTH_TOKEN_LENGTH) {
    throw new Error(
      `MCP_HTTP_AUTH_TOKEN must be at least ${MIN_HTTP_AUTH_TOKEN_LENGTH} characters to run the HTTP transport.`,
    );
  }

  const host = options.host ?? DEFAULT_HTTP_HOST;
  const maxBodyBytes = options.maxBodyBytes ?? MAX_HTTP_BODY_BYTES;
  const log = options.log ?? (() => {});
  const sessions = new Map<string, SessionEntry>();

  async function openSession(req: IncomingMessage, res: ServerResponse, body: unknown) {
    const server = options.createServer();
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      onsessioninitialized: (id: string) => {
        sessions.set(id, { transport, server });
        log(`session opened ${id}`);
      },
    });
    // Set before connect: Protocol.connect chains onto an existing onclose.
    transport.onclose = () => {
      const id = transport.sessionId;
      if (id && sessions.delete(id)) {
        log(`session closed ${id}`);
      }
    };
    await server.connect(transport);
    await transport.handleRequest(req, res, body);
  }

  async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://localhost");

    if (req.method === "GET" && url.pathname === HEALTH_PATH) {
      sendJson(res, 200, { status: "ok", sessions: sessions.size });
      return;
    }
    if (url.pathname !== MCP_PATH) {
      sendJson(res, 404, { error: "not_found" });
      return;
    }
    if (!isAuthorized(req.headers.authorization, options.authToken)) {
      res.setHeader("WWW-Authenticate", 'Bearer realm="mindvault-mcp"');
      sendJson(res, 401, { error: "unauthorized" });
      return;
    }
    if (req.method !== "GET" && req.method !== "POST" && req.method !== "DELETE") {
      res.setHeader("Allow", "GET, POST, DELETE");
      sendJson(res, 405, { error: "method_not_allowed" });
      return;
    }

    let body: unknown;
    if (req.method === "POST") {
      try {
        body = await readJsonBody(req, maxBodyBytes);
      } catch (error) {
        if (error instanceof HttpError) {
          if (error.status === 413) req.destroy();
          sendJson(res, error.status, { error: error.code });
          return;
        }
        throw error;
      }
    }

    const sessionId = req.headers[SESSION_HEADER];
    if (typeof sessionId === "string" && sessionId.length > 0) {
      const entry = sessions.get(sessionId);
      if (!entry) {
        sendJson(res, 404, { error: "session_not_found" });
        return;
      }
      await entry.transport.handleRequest(req, res, body);
      return;
    }

    if (req.method === "POST" && isInitializeRequest(body)) {
      await openSession(req, res, body);
      return;
    }
    sendJson(res, 400, { error: "missing_session" });
  }

  const httpServer: HttpServer = createHttpServer((req, res) => {
    route(req, res).catch((error: unknown) => {
      log(`request failed: ${error instanceof Error ? error.message : "unknown error"}`);
      sendJson(res, 500, { error: "internal_error" });
    });
  });

  await new Promise<void>((resolve, reject) => {
    httpServer.once("error", reject);
    httpServer.listen(options.port, host, () => {
      httpServer.off("error", reject);
      resolve();
    });
  });

  const address = httpServer.address() as AddressInfo;
  let closed = false;

  return {
    port: address.port,
    url: `http://${host}:${address.port}${MCP_PATH}`,
    sessionCount: () => sessions.size,
    async close() {
      if (closed) return;
      closed = true;
      const entries = [...sessions.values()];
      sessions.clear();
      await Promise.allSettled(
        entries.map(async ({ transport, server }) => {
          await transport.close();
          await server.close();
        }),
      );
      await new Promise<void>((resolve) => {
        httpServer.close(() => resolve());
        httpServer.closeAllConnections();
      });
      log("http transport stopped");
    },
  };
}
