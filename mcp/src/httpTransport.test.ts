import { afterEach, describe, expect, it } from "vitest";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import {
  isAuthorized,
  parseTransportArgs,
  startHttpTransport,
  type RunningHttpServer,
} from "./httpTransport.js";

const TOKEN = "test-token-0123456789";

function buildServer(): Server {
  const server = new Server({ name: "test", version: "0.0.0" }, { capabilities: { tools: {} } });
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: [{ name: "ping", inputSchema: { type: "object", properties: {} } }],
  }));
  server.setRequestHandler(CallToolRequestSchema, async () => ({
    content: [{ type: "text", text: "pong" }],
  }));
  return server;
}

let running: RunningHttpServer | undefined;

afterEach(async () => {
  await running?.close();
  running = undefined;
});

async function start(maxBodyBytes?: number): Promise<RunningHttpServer> {
  running = await startHttpTransport({
    createServer: buildServer,
    authToken: TOKEN,
    port: 0,
    maxBodyBytes,
  });
  return running;
}

const INIT_BODY = {
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: "2025-03-26",
    capabilities: {},
    clientInfo: { name: "test-client", version: "0.0.0" },
  },
};

describe("parseTransportArgs", () => {
  it("defaults to stdio", () => {
    expect(parseTransportArgs([])).toEqual({ kind: "stdio" });
  });

  it("parses http with a port", () => {
    expect(parseTransportArgs(["--transport", "http", "--port", "4000"])).toEqual({
      kind: "http",
      host: "127.0.0.1",
      port: 4000,
    });
  });

  it("rejects unknown transports and bad ports", () => {
    expect(() => parseTransportArgs(["--transport", "carrier-pigeon"])).toThrow(/Unsupported/);
    expect(() => parseTransportArgs(["--transport", "http", "--port", "70000"])).toThrow(/Invalid/);
  });
});

describe("isAuthorized", () => {
  it("accepts only the exact bearer token", () => {
    expect(isAuthorized(`Bearer ${TOKEN}`, TOKEN)).toBe(true);
    expect(isAuthorized(`Bearer ${TOKEN}x`, TOKEN)).toBe(false);
    expect(isAuthorized(TOKEN, TOKEN)).toBe(false);
    expect(isAuthorized(undefined, TOKEN)).toBe(false);
  });
});

describe("startHttpTransport", () => {
  it("refuses a short auth token", async () => {
    await expect(
      startHttpTransport({ createServer: buildServer, authToken: "short", port: 0 }),
    ).rejects.toThrow(/at least 16/);
  });

  it("serves /health without auth", async () => {
    const r = await start();
    const res = await fetch(`http://127.0.0.1:${r.port}/health`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ok", sessions: 0 });
  });

  it("returns 401 on /mcp without a valid bearer token", async () => {
    const r = await start();
    const missing = await fetch(`http://127.0.0.1:${r.port}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(INIT_BODY),
    });
    expect(missing.status).toBe(401);
    const wrong = await fetch(`http://127.0.0.1:${r.port}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer wrong-token-value-xx" },
      body: JSON.stringify(INIT_BODY),
    });
    expect(wrong.status).toBe(401);
  });

  it("rejects oversized bodies with 413", async () => {
    const r = await start(64);
    const res = await fetch(`http://127.0.0.1:${r.port}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${TOKEN}`,
      },
      body: JSON.stringify({ ...INIT_BODY, padding: "x".repeat(200) }),
    });
    expect(res.status).toBe(413);
  });

  it("opens a session on initialize and serves tools/list on it", async () => {
    const r = await start();
    const headers = {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      Authorization: `Bearer ${TOKEN}`,
    };
    const init = await fetch(`http://127.0.0.1:${r.port}/mcp`, {
      method: "POST",
      headers,
      body: JSON.stringify(INIT_BODY),
    });
    expect(init.status).toBe(200);
    const sessionId = init.headers.get("mcp-session-id");
    expect(sessionId).toBeTruthy();
    expect(r.sessionCount()).toBe(1);

    const list = await fetch(`http://127.0.0.1:${r.port}/mcp`, {
      method: "POST",
      headers: {
        ...headers,
        "mcp-session-id": sessionId as string,
        "mcp-protocol-version": "2025-03-26",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }),
    });
    expect(list.status).toBe(200);
    expect(await list.text()).toContain('"name":"ping"');
  });

  it("returns 404 for an unknown session id", async () => {
    const r = await start();
    const res = await fetch(`http://127.0.0.1:${r.port}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        Authorization: `Bearer ${TOKEN}`,
        "mcp-session-id": "does-not-exist",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/list", params: {} }),
    });
    expect(res.status).toBe(404);
  });
});
