/**
 * MCP prompts capability for MindVault.
 *
 * Provides guided workflows that agents can follow step-by-step: publish, buy,
 * safe resource purchase, creator publish checklist, and incident triage.
 * Every prompt references only tools that exist in the current tool list; the
 * test suite enforces this against `tools.ts` (see `PROMPT_REFERENCED_TOOLS`).
 */

export interface PromptArgument {
  name: string;
  description: string;
  required: boolean;
}

export interface PromptDefinition {
  name: string;
  description: string;
  arguments: PromptArgument[];
}

export const PROMPT_DEFINITIONS: PromptDefinition[] = [
  {
    name: "publish",
    description:
      "Guided workflow for publishing a resource to MindVault. Walks through wallet setup, publisher registration, and the publish flow with verification.",
    arguments: [
      {
        name: "title",
        description: "Resource title (1–256 characters).",
        required: true,
      },
      {
        name: "price",
        description: "Price in USDC as a decimal string, e.g. '5.00'.",
        required: true,
      },
      {
        name: "externalUrl",
        description: "Public http(s) URL buyers receive after payment.",
        required: true,
      },
      {
        name: "description",
        description: "Optional detailed description (max 2048 characters).",
        required: false,
      },
    ],
  },
  {
    name: "buy",
    description:
      "Guided workflow for purchasing a resource from MindVault. Walks through wallet setup, balance check, and the buy flow with x402 payment.",
    arguments: [
      {
        name: "resourceId",
        description: "The resource ID to buy (from mindvault_browse or mindvault_search).",
        required: true,
      },
    ],
  },
  {
    name: "safe_resource_purchase",
    description:
      "Buy a resource only after searching for it, inspecting its provenance, dry-running the purchase, and checking the wallet can cover it.",
    arguments: [
      {
        name: "resourceId",
        description: "The resource ID to buy.",
        required: true,
      },
      {
        name: "maxPriceUsdc",
        description:
          "Optional ceiling in USDC as a decimal string. The purchase stops if the quoted price is higher.",
        required: false,
      },
    ],
  },
  {
    name: "creator_publish_checklist",
    description:
      "Checklist for a creator publishing a resource: compute the metadata hash, verify wallet funds and the external URL, fill the publish template, then publish and confirm status.",
    arguments: [
      {
        name: "title",
        description: "Resource title (1–256 characters).",
        required: true,
      },
      {
        name: "price",
        description: "Price in USDC as a decimal string, e.g. '5.00'.",
        required: true,
      },
      {
        name: "externalUrl",
        description: "Public http(s) URL buyers receive after payment.",
        required: true,
      },
      {
        name: "description",
        description: "Optional detailed description (max 2048 characters).",
        required: false,
      },
    ],
  },
  {
    name: "incident_triage",
    description:
      "Triage a MindVault problem: check dependency health, pull the diagnostic and audit context, then export a redacted support bundle for the incident.",
    arguments: [
      {
        name: "incidentId",
        description:
          "Optional correlation ID reported by a failed tool call (mv-…). Omit to triage without a specific incident.",
        required: false,
      },
    ],
  },
];

/**
 * Every `mindvault_*` tool name that a prompt body mentions. Tests check each
 * name against the live tool list so a renamed or removed tool fails CI.
 */
export const PROMPT_REFERENCED_TOOLS: readonly string[] = [
  "mindvault_setup_wallet",
  "mindvault_wallet_info",
  "mindvault_wallet_balances",
  "mindvault_register",
  "mindvault_publish",
  "mindvault_publish_status",
  "mindvault_preview",
  "mindvault_browse",
  "mindvault_search",
  "mindvault_resource_provenance",
  "mindvault_buy",
  "mindvault_purchase_history",
  "mindvault_registry_health",
  "mindvault_debug_bundle",
  "mindvault_support_bundle",
];

// ── Argument validation ──────────────────────────────────────────────────────

/** Decimal USDC amount, up to 7 fractional digits (Stellar precision). */
const PRICE_PATTERN = /^\d{1,12}(\.\d{1,7})?$/;
/** Correlation IDs look like `mv-lx3k9a2-4f7q`. */
const INCIDENT_PATTERN = /^mv-[a-z0-9-]+$/i;
/** Resource IDs are opaque registry identifiers; keep to a safe character set. */
const RESOURCE_ID_PATTERN = /^[A-Za-z0-9_.:-]{1,128}$/;

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

/** Per-argument rules, shared by every prompt that takes the argument. */
const ARGUMENT_RULES: Record<string, (value: string) => string | null> = {
  title: (v) => (v.trim().length < 1 || v.length > 256 ? "must be 1–256 characters" : null),
  price: (v) => (PRICE_PATTERN.test(v) ? null : "must be a decimal USDC amount, e.g. '5.00'"),
  maxPriceUsdc: (v) =>
    PRICE_PATTERN.test(v) ? null : "must be a decimal USDC amount, e.g. '5.00'",
  externalUrl: (v) =>
    isHttpUrl(v) && v.length <= 2048 ? null : "must be an http(s) URL of at most 2048 characters",
  description: (v) => (v.length <= 2048 ? null : "must be at most 2048 characters"),
  resourceId: (v) =>
    RESOURCE_ID_PATTERN.test(v)
      ? null
      : "must be 1–128 characters from letters, digits, '_', '.', ':' or '-'",
  incidentId: (v) => (INCIDENT_PATTERN.test(v) ? null : "must look like mv-xxxx-xxxx"),
};

/** Shared text for the publish-shaped prompts (publish and creator checklist). */
function publishArgumentLines(args: Record<string, string | undefined>): string[] {
  const title = args.title ?? "<title>";
  const price = args.price ?? "<price>";
  const externalUrl = args.externalUrl ?? "<url>";
  const description = args.description ?? "";
  return [
    `Title: ${title}`,
    `Price: ${price} USDC`,
    `URL: ${externalUrl}`,
    description ? `Description: ${description}` : "",
  ].filter(Boolean);
}

/**
 * Validate prompt arguments against `PROMPT_DEFINITIONS`, strictly: missing
 * required arguments, unknown arguments, and values that break a rule are all
 * reported. Returns an array of error messages (empty when valid).
 */
export function validatePromptArgs(name: string, args: Record<string, unknown>): string[] {
  const def = PROMPT_DEFINITIONS.find((p) => p.name === name);
  if (!def) return [`Unknown prompt: ${name}`];

  const issues: string[] = [];
  const declared = new Set(def.arguments.map((a) => a.name));

  for (const key of Object.keys(args)) {
    if (args[key] !== undefined && !declared.has(key)) {
      issues.push(`Unknown argument: ${key}`);
    }
  }

  for (const param of def.arguments) {
    const val = args[param.name];
    const missing =
      val === undefined || val === null || (typeof val === "string" && val.trim() === "");
    if (missing) {
      if (param.required) issues.push(`Missing required argument: ${param.name}`);
      continue;
    }
    if (typeof val !== "string") {
      issues.push(`Argument ${param.name} must be a string`);
      continue;
    }
    const rule = ARGUMENT_RULES[param.name];
    const problem = rule ? rule(val) : null;
    if (problem) issues.push(`Argument ${param.name} ${problem}`);
  }
  return issues;
}

// ── Prompt bodies ────────────────────────────────────────────────────────────

type PromptResult = {
  description: string;
  messages: Array<{ role: string; content: { type: string; text: string } }>;
};

function textMessage(role: string, text: string) {
  return { role, content: { type: "text", text } };
}

/**
 * Resolve a prompt by name with argument substitution.
 * Returns the prompt messages for the agent to follow. Arguments are validated
 * first; invalid or unknown arguments throw.
 */
export function getPrompt(name: string, args: Record<string, string | undefined>): PromptResult {
  const problems = validatePromptArgs(name, args);
  if (problems.length > 0) {
    throw new Error(problems.join("; "));
  }

  const resourceId = args.resourceId ?? "<resourceId>";

  switch (name) {
    case "publish": {
      const description = args.description ?? "";
      return {
        description: "Guided publish workflow for MindVault",
        messages: [
          textMessage(
            "user",
            [
              `I want to publish a resource to MindVault.`,
              ...publishArgumentLines(args),
              ``,
              `Please walk me through the publish process step by step.`,
            ].join("\n"),
          ),
          textMessage(
            "assistant",
            [
              `I'll help you publish to MindVault. Here's the step-by-step process:`,
              ``,
              `**Step 1: Set up a wallet**`,
              `First, we need a Stellar wallet to receive payments. Run:`,
              `\`mindvault_setup_wallet\``,
              `This creates a sponsored Stellar account and persists it.`,
              ``,
              `**Step 2: Check wallet balance**`,
              `Verify the wallet has USDC for the verification fee (~$0.10):`,
              `\`mindvault_wallet_info\``,
              `If USDC balance is zero, fund the wallet address shown.`,
              ``,
              `**Step 3: Register as a publisher**`,
              `\`mindvault_register\` with your name and email.`,
              `This registers you on the MindVault API and stores the API key.`,
              ``,
              `**Step 4: Publish the resource**`,
              `\`mindvault_publish\` with:`,
              `  - title: "${args.title}"`,
              `  - price: "${args.price}"`,
              `  - externalUrl: "${args.externalUrl}"`,
              description ? `  - description: "${description}"` : null,
              ``,
              `The publish call will:`,
              `1. Create the resource record on the API`,
              `2. Pay the verification fee via x402 (~$0.10 USDC)`,
              `3. If verified, register on-chain automatically`,
              ``,
              `**Step 5: Check publish status**`,
              `After publishing, check verification and on-chain status:`,
              `\`mindvault_publish_status\` with the resource ID from step 4.`,
              ``,
              `**Step 6: Verify listing**`,
              `Confirm the resource appears in the catalog:`,
              `\`mindvault_browse\` or \`mindvault_search\``,
            ]
              .filter((line) => line !== null)
              .join("\n"),
          ),
        ],
      };
    }

    case "buy":
      return {
        description: "Guided buy workflow for MindVault",
        messages: [
          textMessage(
            "user",
            `I want to buy resource "${resourceId}" from MindVault. Walk me through the process.`,
          ),
          textMessage(
            "assistant",
            [
              `I'll help you buy that resource. Here's the process:`,
              ``,
              `**Step 1: Set up a wallet**`,
              `If you don't have one yet:`,
              `\`mindvault_setup_wallet\``,
              ``,
              `**Step 2: Check your balance**`,
              `\`mindvault_wallet_info\``,
              `Make sure you have enough USDC to cover the resource price.`,
              `If balance is insufficient, fund the wallet address shown.`,
              ``,
              `**Step 3: Preview the resource**`,
              `Before buying, check what you're getting:`,
              `\`mindvault_preview\` with resourceId: "${resourceId}"`,
              `This shows title, description, price, and verification status.`,
              ``,
              `**Step 4: Buy the resource**`,
              `\`mindvault_buy\` with resourceId: "${resourceId}"`,
              `This pays via x402 and returns the access URL.`,
              ``,
              `**Step 5: Access your purchase**`,
              `After a successful buy, the response includes the access URL.`,
              `You can also check your purchase history:`,
              `\`mindvault_purchase_history\``,
            ].join("\n"),
          ),
        ],
      };

    case "safe_resource_purchase": {
      const ceiling = args.maxPriceUsdc
        ? `Do not pay more than ${args.maxPriceUsdc} USDC for this resource.`
        : `No price ceiling was given; stop and ask before paying if the quote looks unexpectedly high.`;
      return {
        description: "Search, inspect, dry-run, then buy a resource",
        messages: [
          textMessage(
            "user",
            [
              `I want to buy resource "${resourceId}" from MindVault, but only after checking it.`,
              args.maxPriceUsdc ? `Maximum price: ${args.maxPriceUsdc} USDC` : "",
              ``,
              `Please follow the safe purchase steps in order.`,
            ]
              .filter((line) => line !== "")
              .join("\n"),
          ),
          textMessage(
            "assistant",
            [
              `I'll buy it in four checked stages. ${ceiling}`,
              ``,
              `**Step 1: Find the resource**`,
              `\`mindvault_search\` or \`mindvault_browse\` to confirm resource "${resourceId}" is listed.`,
              ``,
              `**Step 2: Inspect provenance**`,
              `\`mindvault_resource_provenance\` with resourceId: "${resourceId}".`,
              `Confirm the creator, verification status, and on-chain record match what you expect.`,
              ``,
              `**Step 3: Check funds and dry-run**`,
              `\`mindvault_wallet_balances\` to confirm the wallet covers the price.`,
              `\`mindvault_buy\` with resourceId: "${resourceId}" and dryRun: true to get the quote without paying.`,
              `If the quote is above the ceiling, stop and report it.`,
              ``,
              `**Step 4: Buy**`,
              `Only after steps 1–3 pass, run \`mindvault_buy\` with resourceId: "${resourceId}".`,
              `Then confirm the purchase in \`mindvault_purchase_history\`.`,
            ].join("\n"),
          ),
        ],
      };
    }

    case "creator_publish_checklist": {
      const lines = publishArgumentLines(args);
      return {
        description: "Creator checklist: hash, verify, template, publish",
        messages: [
          textMessage(
            "user",
            [
              `I'm a creator and want a checklist before publishing to MindVault.`,
              ...lines,
              ``,
              `Walk me through it with verification at each step.`,
            ].join("\n"),
          ),
          textMessage(
            "assistant",
            [
              `Here's the checklist. Do each step before moving on.`,
              ``,
              `**Step 1: Validate the metadata**`,
              `\`mindvault_publish\` with dryRun: true and the title, price, and URL above.`,
              `This checks the inputs without creating a resource or paying the verification fee.`,
              `Record the exact values it accepts so you can confirm later that the listing matches them.`,
              ``,
              `**Step 2: Verify funds and the URL**`,
              `\`mindvault_wallet_info\` to confirm the wallet holds USDC for the ~$0.10 verification fee.`,
              `Open the external URL yourself and confirm it is the content you are selling.`,
              ``,
              `**Step 3: Fill the publish template**`,
              `Use exactly these values: title "${args.title}", price "${args.price}", externalUrl "${args.externalUrl}"${args.description ? `, description "${args.description}"` : ""}.`,
              `\`mindvault_preview\` checks the listing before you commit.`,
              ``,
              `**Step 4: Publish**`,
              `\`mindvault_publish\` with those values. If you are registering as a publisher for the first time, run \`mindvault_register\` first.`,
              ``,
              `**Step 5: Confirm status**`,
              `\`mindvault_publish_status\` with the returned resource ID until verification and on-chain registration are complete.`,
              `\`mindvault_browse\` should then list the resource.`,
            ].join("\n"),
          ),
        ],
      };
    }

    case "incident_triage": {
      const incident = args.incidentId;
      return {
        description: "Triage a MindVault incident",
        messages: [
          textMessage(
            "user",
            incident
              ? `MindVault is misbehaving. The failing call reported correlation ID ${incident}. Help me triage it.`
              : `MindVault is misbehaving. Help me triage it.`,
          ),
          textMessage(
            "assistant",
            [
              `I'll triage this in three passes, starting with what is reachable.`,
              ``,
              `**Step 1: Dependency health**`,
              `\`mindvault_registry_health\` reports the MindVault API, Horizon, Soroban RPC endpoints, and the registry contract.`,
              `Note any endpoint marked unhealthy or in a cooling-down state.`,
              ``,
              `**Step 2: Diagnostic and audit context**`,
              `\`mindvault_debug_bundle\` includes the resolved configuration, metrics, and the tail of the audit log.`,
              `Secrets are redacted; check that nothing sensitive is about to be shared.`,
              ``,
              incident
                ? `**Step 3: Support bundle for ${incident}**\n\`mindvault_support_bundle\` with incidentId: "${incident}" exports only the audit entries for that incident.`
                : `**Step 3: Support bundle (when you have an incident ID)**\n\`mindvault_support_bundle\` with the \`mv-…\` ID from the failed call exports only that incident's entries.`,
              ``,
              `Share the support bundle, not the raw logs, when you ask for help.`,
            ].join("\n"),
          ),
        ],
      };
    }

    default:
      // Unreachable: validatePromptArgs already rejects unknown prompts.
      throw new Error(
        `Unknown prompt: ${name}. Available prompts: ${PROMPT_DEFINITIONS.map((p) => p.name).join(", ")}.`,
      );
  }
}
