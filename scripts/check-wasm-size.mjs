#!/usr/bin/env node
/**
 * Reproducible WASM size budget check for the vault-registry contract (#393).
 *
 * Checks the optimized `.wasm` artifact against a hard byte ceiling and logs
 * where the bytes go: a section breakdown parsed directly from the binary plus
 * per-function size hotspots from `twiggy` or `wasm-objdump` when available,
 * with a built-in fallback that reads the WASM name section.
 *
 * Usage:
 *   node scripts/check-wasm-size.mjs
 *   node scripts/check-wasm-size.mjs --wasm contract/target/wasm32v1-none/release/vault_registry.wasm
 *   node scripts/check-wasm-size.mjs --max-bytes 114688
 *   node scripts/check-wasm-size.mjs --top 30
 *
 * Exit codes:
 *   0  artifact is within budget (or is exactly at the ceiling)
 *   1  artifact exceeds the budget
 *   2  usage or artifact error (missing file, invalid WASM header)
 */

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

/** Hard ceiling enforced in CI: 112 KB. */
export const DEFAULT_MAX_BYTES = 114_688;

export const DEFAULT_WASM_PATH = "contract/target/wasm32v1-none/release/vault_registry.wasm";

const SECTION_NAMES = {
  0: "Custom",
  1: "Type",
  2: "Import",
  3: "Function",
  4: "Table",
  5: "Memory",
  6: "Global",
  7: "Export",
  8: "Start",
  9: "Element",
  10: "Code",
  11: "Data",
  12: "DataCount",
};

const KIND_LIMITS = { 4: "table", 5: "memory", 6: "global", 7: "tag" };

function readUleb(bytes, offset) {
  let result = 0;
  let shift = 0;
  let pos = offset;
  while (pos < bytes.length) {
    const byte = bytes[pos];
    pos += 1;
    result |= (byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) {
      return { value: result >>> 0, next: pos };
    }
    shift += 7;
    if (shift > 35) {
      throw new Error("Malformed LEB128 value in WASM binary");
    }
  }
  throw new Error("Unexpected end of WASM binary while reading LEB128");
}

function readName(bytes, offset) {
  const { value: length, next } = readUleb(bytes, offset);
  const end = next + length;
  if (end > bytes.length) {
    throw new Error("Malformed name in WASM binary");
  }
  return {
    value: bytes.subarray(next, end).toString("utf8"),
    next: end,
  };
}

function skipLimits(bytes, offset) {
  const flags = bytes[offset];
  let pos = offset + 1;
  pos = readUleb(bytes, pos).next;
  if (flags & 0x01) {
    pos = readUleb(bytes, pos).next;
  }
  return pos;
}

function skipImportDescriptor(bytes, offset, kind) {
  if (kind === 0) return readUleb(bytes, offset).next; // function type index
  if (kind === 1) return skipLimits(bytes, offset + 1); // table: elemtype + limits
  if (kind === 2) return skipLimits(bytes, offset); // memory: limits
  if (kind === 3) return offset + 2; // global: valtype + mutability
  if (kind === 4) return readUleb(bytes, offset + 1).next; // tag: attribute + type index
  throw new Error(`Unknown WASM import kind ${kind}`);
}

/**
 * Parse a WASM binary enough to report section sizes, function body sizes and
 * (when present) function names from the name custom section.
 */
export function parseWasm(bytes) {
  if (
    bytes.length < 8 ||
    bytes[0] !== 0x00 ||
    bytes[1] !== 0x61 ||
    bytes[2] !== 0x73 ||
    bytes[3] !== 0x6d
  ) {
    throw new Error("Not a WASM binary (bad magic header)");
  }

  const sections = [];
  const functionNames = new Map();
  let importedFunctions = 0;
  let codeBodies = [];
  let offset = 8;

  while (offset < bytes.length) {
    const id = bytes[offset];
    offset += 1;
    const { value: size, next } = readUleb(bytes, offset);
    offset = next;
    const end = offset + size;
    if (end > bytes.length) {
      throw new Error("Truncated WASM section");
    }

    const body = bytes.subarray(offset, end);
    sections.push({ id, name: SECTION_NAMES[id] ?? `Unknown(${id})`, size, offset });

    if (id === 2) {
      const count = readUleb(body, 0).value;
      let pos = readUleb(body, 0).next;
      for (let i = 0; i < count; i += 1) {
        pos = readName(body, pos).next;
        pos = readName(body, pos).next;
        const kind = body[pos];
        pos += 1;
        if (kind === 0) {
          importedFunctions += 1;
        }
        pos = skipImportDescriptor(body, pos, kind);
      }
    } else if (id === 10) {
      const count = readUleb(body, 0).value;
      let pos = readUleb(body, 0).next;
      codeBodies = new Array(count);
      for (let i = 0; i < count; i += 1) {
        const entry = readUleb(body, pos);
        codeBodies[i] = entry.value;
        pos = entry.next + entry.value;
      }
    } else if (id === 0) {
      const sectionName = readName(body, 0);
      if (sectionName.value === "name") {
        let pos = sectionName.next;
        while (pos < body.length) {
          const subsectionId = body[pos];
          pos += 1;
          const sub = readUleb(body, pos);
          pos = sub.next;
          const subEnd = pos + sub.value;
          if (subsectionId === 1) {
            for (const [index, name] of parseFunctionNameMap(body, pos, subEnd)) {
              functionNames.set(index, name);
            }
          }
          pos = subEnd;
        }
      }
    }

    offset = end;
  }

  const functions = codeBodies.map((size, i) => ({
    index: importedFunctions + i,
    name: functionNames.get(importedFunctions + i) ?? null,
    size,
  }));

  return {
    byteLength: bytes.length,
    sections,
    functions,
    importedFunctions,
  };
}

function* parseFunctionNameMap(bytes, start, end) {
  let pos = start;
  const count = readUleb(bytes, pos);
  pos = count.next;
  while (pos < end) {
    const index = readUleb(bytes, pos);
    pos = index.next;
    const name = readName(bytes, pos);
    pos = name.next;
    yield [index.value, name.value];
  }
}

function formatBytes(n) {
  return `${n.toLocaleString("en-US")} bytes`;
}

export function evaluateBudget(size, maxBytes) {
  const headroom = maxBytes - size;
  const ratio = maxBytes > 0 ? size / maxBytes : 1;
  return {
    size,
    maxBytes,
    headroom,
    percentOfBudget: Number((ratio * 100).toFixed(2)),
    ok: headroom >= 0,
  };
}

function runTool(command, args) {
  const result = spawnSync(command, args, { encoding: "utf8" });
  if (result.error || result.status !== 0) {
    return null;
  }
  return result.stdout.trim();
}

function printHotspots(wasmPath, parsed, top) {
  const twiggy = runTool("twiggy", ["top", "-n", String(top), wasmPath]);
  if (twiggy) {
    console.log("\nPer-function hotspots (twiggy top):");
    console.log(twiggy);
    return;
  }

  const objdump = runTool("wasm-objdump", ["-h", wasmPath]);
  if (objdump) {
    console.log("\nSection headers (wasm-objdump -h):");
    console.log(objdump);
  }

  const named = parsed.functions.filter((fn) => fn.name !== null);
  if (named.length > 0) {
    const ranked = [...named].sort((a, b) => b.size - a.size).slice(0, top);
    console.log(`\nLargest functions (from WASM name section, top ${ranked.length}):`);
    for (const fn of ranked) {
      console.log(`  ${String(fn.size).padStart(8)}  ${fn.name}`);
    }
    return;
  }

  if (!objdump) {
    console.log(
      "\nNo per-function tooling found (twiggy, wasm-objdump) and the binary has no name section (stripped build).",
    );
    console.log(
      "Install one for per-function hotspots: cargo install twiggy, or apt-get install wabt.",
    );
  }
}

function parseArgs(argv) {
  const options = {
    wasm: DEFAULT_WASM_PATH,
    maxBytes: Number(process.env.WASM_MAX_BYTES) || DEFAULT_MAX_BYTES,
    top: 20,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const readValue = () => {
      const value = argv[i + 1];
      if (value === undefined) {
        throw new Error(`Missing value for ${arg}`);
      }
      i += 1;
      return value;
    };
    if (arg === "--wasm") {
      options.wasm = readValue();
    } else if (arg === "--max-bytes") {
      options.maxBytes = Number(readValue());
    } else if (arg === "--top") {
      options.top = Number(readValue());
    } else if (arg === "--help" || arg === "-h") {
      options.help = true;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (!Number.isInteger(options.maxBytes) || options.maxBytes <= 0) {
    throw new Error("--max-bytes must be a positive integer");
  }
  if (!Number.isInteger(options.top) || options.top <= 0) {
    throw new Error("--top must be a positive integer");
  }
  return options;
}

function main(argv) {
  let options;
  try {
    options = parseArgs(argv);
  } catch (error) {
    console.error(`Error: ${error.message}`);
    return 2;
  }

  if (options.help) {
    console.log(
      "Usage: node scripts/check-wasm-size.mjs [--wasm <path>] [--max-bytes <n>] [--top <n>]",
    );
    return 0;
  }

  if (!existsSync(options.wasm)) {
    console.error(`Error: WASM artifact not found: ${options.wasm}`);
    console.error("Build it first: cd contract && stellar contract build --optimize");
    return 2;
  }

  const bytes = readFileSync(options.wasm);
  let parsed;
  try {
    parsed = parseWasm(bytes);
  } catch (error) {
    console.error(`Error: cannot parse ${options.wasm}: ${error.message}`);
    return 2;
  }

  const size = statSync(options.wasm).size;
  const budget = evaluateBudget(size, options.maxBytes);

  console.log("WASM size check");
  console.log(`  File:     ${options.wasm}`);
  console.log(`  Size:     ${formatBytes(size)}`);
  console.log(`  Ceiling:  ${formatBytes(options.maxBytes)}`);
  console.log(
    `  Headroom: ${budget.headroom >= 0 ? "" : "-"}${formatBytes(Math.abs(budget.headroom))} (${budget.percentOfBudget}% of ceiling used)`,
  );

  console.log("\nSection breakdown:");
  const rankedSections = [...parsed.sections].sort((a, b) => b.size - a.size);
  for (const section of rankedSections.slice(0, 12)) {
    const pct = size > 0 ? ((section.size / size) * 100).toFixed(1) : "0.0";
    console.log(`  ${String(section.size).padStart(8)}  ${pct.padStart(5)}%  ${section.name}`);
  }

  printHotspots(options.wasm, parsed, options.top);

  if (budget.ok) {
    console.log(`\nResult: PASS — ${size} bytes is within the ${options.maxBytes}-byte ceiling.`);
    return 0;
  }

  console.error(
    `\nResult: FAIL — ${size} bytes exceeds the ${options.maxBytes}-byte ceiling by ${formatBytes(size - options.maxBytes)}.`,
  );
  console.error(
    "Reduce the WASM size, or raise the ceiling in scripts/check-wasm-size.mjs callers (contract-ci.yml, Makefile, docs) with justification.",
  );
  return 1;
}

const isEntrypoint =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isEntrypoint) {
  process.exitCode = main(process.argv.slice(2));
}
