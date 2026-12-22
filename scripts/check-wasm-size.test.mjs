import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { DEFAULT_MAX_BYTES, evaluateBudget, parseWasm } from "./check-wasm-size.mjs";

const SCRIPT = fileURLToPath(new URL("./check-wasm-size.mjs", import.meta.url));

function uleb(value) {
  const out = [];
  let v = value;
  do {
    let byte = v & 0x7f;
    v >>>= 7;
    if (v > 0) byte |= 0x80;
    out.push(byte);
  } while (v > 0);
  return out;
}

function section(id, body) {
  return [id, ...uleb(body.length), ...body];
}

function vec(items) {
  return [...uleb(items.length), ...items.flat()];
}

function str(value) {
  const bytes = [...Buffer.from(value, "utf8")];
  return [...uleb(bytes.length), ...bytes];
}

/** Build a tiny valid WASM module with two named functions and filler bytes. */
function buildWasm({ filler = 0 } = {}) {
  const magic = [0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00];

  // One imported function (module "env", field "log", type 0).
  const importSection = section(2, [...vec([[...str("env"), ...str("log"), 0x00, 0x00]])]);

  // Two defined functions: type indices 0 and 0.
  const functionSection = section(3, vec([[0], [0]]));

  // Bodies: first 3 bytes, second 5 bytes (+ filler data section).
  const codeSection = section(10, [
    ...vec([
      [...uleb(3), 0x00, 0x0b, ...uleb(0)],
      [...uleb(5), 0x00, 0x01, 0x01, 0x0b, ...uleb(0)],
    ]),
  ]);

  const fillerSection = section(0, [...str("padding"), ...new Array(filler).fill(0)]);

  // Name section: function names for defined indices 1 and 2 (imported func is 0).
  const funcNames = [...uleb(2), ...uleb(1), ...str("small_fn"), ...uleb(2), ...str("big_fn")];
  const nameSubsection = [0x01, ...uleb(funcNames.length), ...funcNames];
  const nameSection = section(0, [...str("name"), ...nameSubsection]);

  return Buffer.from([
    ...magic,
    ...importSection,
    ...functionSection,
    ...codeSection,
    ...fillerSection,
    ...nameSection,
  ]);
}

test("parseWasm reports section sizes, function sizes and names", () => {
  const wasm = parseWasm(buildWasm());
  assert.equal(wasm.importedFunctions, 1);
  assert.equal(wasm.functions.length, 2);
  assert.deepEqual(
    wasm.functions.map((fn) => ({ index: fn.index, name: fn.name, size: fn.size })),
    [
      { index: 1, name: "small_fn", size: 3 },
      { index: 2, name: "big_fn", size: 5 },
    ],
  );
  assert.ok(wasm.sections.some((s) => s.name === "Code" && s.size > 0));
  assert.ok(wasm.sections.some((s) => s.name === "Custom"));
});

test("parseWasm rejects non-WASM input", () => {
  assert.throws(() => parseWasm(Buffer.from("not a wasm file")), /bad magic/);
});

test("evaluateBudget reports pass at and under the ceiling, fail over it", () => {
  const atCeiling = evaluateBudget(100, 100);
  assert.equal(atCeiling.ok, true);
  assert.equal(atCeiling.headroom, 0);

  const under = evaluateBudget(64, 100);
  assert.equal(under.ok, true);
  assert.equal(under.percentOfBudget, 64);

  const over = evaluateBudget(101, 100);
  assert.equal(over.ok, false);
  assert.equal(over.headroom, -1);
});

function runCli(args) {
  return spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8" });
}

test("CLI exits 0 when the artifact is within budget", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "wasm-size-"));
  try {
    const wasmPath = path.join(dir, "tiny.wasm");
    writeFileSync(wasmPath, buildWasm());
    const result = runCli(["--wasm", wasmPath, "--max-bytes", "100000"]);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Result: PASS/);
    assert.match(result.stdout, /big_fn/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("CLI exits 1 when the artifact exceeds the budget", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "wasm-size-"));
  try {
    const wasmPath = path.join(dir, "big.wasm");
    writeFileSync(wasmPath, buildWasm({ filler: 500 }));
    const result = runCli(["--wasm", wasmPath, "--max-bytes", "100"]);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Result: FAIL/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("CLI exits 2 when the artifact is missing", () => {
  const result = runCli(["--wasm", "/nonexistent/vault_registry.wasm"]);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /not found/);
});

test("default ceiling is the 112 KB contract budget", () => {
  assert.equal(DEFAULT_MAX_BYTES, 114_688);
});
