import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import {
  PROMPT_DEFINITIONS,
  PROMPT_REFERENCED_TOOLS,
  getPrompt,
  validatePromptArgs,
} from "./prompts.js";

// Tool names registered in tools.ts. Prompts must only reference these.
const liveToolNames = new Set(
  [
    ...readFileSync(new URL("./tools.ts", import.meta.url), "utf8").matchAll(
      /name: "(mindvault_[a-z_]+)"/g,
    ),
  ].map((m) => m[1]),
);

function mentionedTools(text: string): string[] {
  return [...text.matchAll(/mindvault_[a-z_]+/g)].map((m) => m[0]);
}

const LIBRARY_PROMPTS = ["safe_resource_purchase", "creator_publish_checklist", "incident_triage"];

describe("prompt library", () => {
  it("lists every prompt including the new library entries", () => {
    const names = PROMPT_DEFINITIONS.map((p) => p.name);
    for (const name of ["publish", "buy", ...LIBRARY_PROMPTS]) {
      expect(names).toContain(name);
    }
  });

  it("every tool named in PROMPT_REFERENCED_TOOLS exists in tools.ts", () => {
    const missing = PROMPT_REFERENCED_TOOLS.filter((t) => !liveToolNames.has(t));
    expect(missing).toEqual([]);
  });

  it.each(["publish", "buy", ...LIBRARY_PROMPTS])(
    "prompt %s only references live tool names",
    (name) => {
      const args: Record<string, string> = {
        title: "T",
        price: "1.00",
        externalUrl: "https://example.com",
        resourceId: "res-1",
        incidentId: "mv-abc-123",
        maxPriceUsdc: "2.00",
      };
      const def = PROMPT_DEFINITIONS.find((p) => p.name === name)!;
      const provided = Object.fromEntries(def.arguments.map((a) => [a.name, args[a.name]]));
      const result = getPrompt(name, provided);
      const text = result.messages.map((m) => m.content.text).join("\n");
      const stale = mentionedTools(text).filter((t) => !liveToolNames.has(t));
      expect(stale).toEqual([]);
    },
  );

  describe("strict argument validation", () => {
    it("rejects unknown arguments", () => {
      const errors = validatePromptArgs("buy", { resourceId: "r1", bogus: "x" });
      expect(errors).toContain("Unknown argument: bogus");
    });

    it("rejects a price that is not a decimal USDC amount", () => {
      const errors = validatePromptArgs("creator_publish_checklist", {
        title: "T",
        price: "five dollars",
        externalUrl: "https://example.com",
      });
      expect(errors.some((e) => e.startsWith("Argument price"))).toBe(true);
    });

    it("rejects a non-http(s) externalUrl", () => {
      const errors = validatePromptArgs("publish", {
        title: "T",
        price: "1",
        externalUrl: "javascript:alert(1)",
      });
      expect(errors.some((e) => e.startsWith("Argument externalUrl"))).toBe(true);
    });

    it("rejects a malformed incidentId", () => {
      const errors = validatePromptArgs("incident_triage", { incidentId: "../../etc" });
      expect(errors.some((e) => e.startsWith("Argument incidentId"))).toBe(true);
    });

    it("accepts incident_triage with no arguments", () => {
      expect(validatePromptArgs("incident_triage", {})).toEqual([]);
    });

    it("getPrompt throws on invalid arguments instead of rendering them", () => {
      expect(() =>
        getPrompt("safe_resource_purchase", { resourceId: "r1", maxPriceUsdc: "lots" }),
      ).toThrow(/maxPriceUsdc/);
    });
  });

  describe("safe_resource_purchase", () => {
    it("walks search, provenance, dry-run, then buy, and states the ceiling", () => {
      const result = getPrompt("safe_resource_purchase", {
        resourceId: "res-9",
        maxPriceUsdc: "3.50",
      });
      const assistant = result.messages[1].content.text;
      expect(assistant.indexOf("mindvault_search")).toBeLessThan(
        assistant.indexOf("mindvault_resource_provenance"),
      );
      expect(assistant.indexOf("mindvault_resource_provenance")).toBeLessThan(
        assistant.indexOf("dryRun: true"),
      );
      expect(assistant.indexOf("dryRun: true")).toBeLessThan(assistant.indexOf("**Step 4: Buy**"));
      expect(assistant).toContain("3.50 USDC");
    });
  });

  describe("creator_publish_checklist", () => {
    it("carries the listing values through the publish step", () => {
      const result = getPrompt("creator_publish_checklist", {
        title: "Guide",
        price: "4.00",
        externalUrl: "https://example.com/guide",
      });
      const assistant = result.messages[1].content.text;
      expect(assistant).toContain('title "Guide"');
      expect(assistant).toContain('price "4.00"');
      expect(assistant).toContain("mindvault_publish");
    });
  });

  describe("incident_triage", () => {
    it("includes the incident ID in the support-bundle step when given", () => {
      const result = getPrompt("incident_triage", { incidentId: "mv-lx3k9a2-4f7q" });
      expect(result.messages[1].content.text).toContain('incidentId: "mv-lx3k9a2-4f7q"');
    });
  });
});
