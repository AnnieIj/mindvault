#!/usr/bin/env node
/**
 * MindVault MCP Server
 * Exposes vault tools to AI agents via the Model Context Protocol.
 */

// Must be imported first — before any SDK or server module initializes — so
// console.log/info/warn and stray stdout writes cannot corrupt JSON-RPC framing (#436).
import "./stdioGuard.js";
import { installStdioGuard } from "./stdioGuard.js";

import {
  checkContractBindings,
  createRegistryClient,
  getNetworkPreset,
  getAttestationHash,
  Errors as RegistryErrors,
  listResources,
  type Resource,
} from "@mindvault/registry-client";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { parseTransportArgs, startHttpTransport } from "./httpTransport.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  ListPromptsRequestSchema,
  GetPromptRequestSchema,
  ListResourcesRequestSchema,
  ReadResourceRequestSchema,
  type Resource as McpResource,
} from "@modelcontextprotocol/sdk/types.js";
import { listCatalogResources, readCatalogResource } from "./catalogResources.js";
import {
  MCP_TOOL_CAPABILITY_VERSION,
  SERVER_METADATA_URI,
  readServerMetadata,
  serverMetadataResource,
} from "./serverMetadataResource.js";
import { PROMPT_DEFINITIONS, getPrompt } from "./prompts.js";
import { createProgressEmitter, scopeProgressToRequest } from "./progress.js";
import { truncateResponse } from "./truncation.js";
import { applyPreviewLimits, serializePreview } from "./previewLimits.js";
import { resolvePurchaseIdempotencyKey } from "./purchaseIdempotencyKey.js";
import { createEd25519Signer } from "@x402/stellar";
import { ExactStellarScheme } from "@x402/stellar/exact/client";
import { wrapFetchWithPayment, x402Client } from "@x402/fetch";
import { Client as DynamicContractClient } from "@stellar/stellar-sdk/contract";
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "fs";
import { homedir } from "os";
import { join } from "path";
import { cacheStalenessNotice } from "./cacheStaleness.js";
import { buildConfig, resolveConfig } from "./config.js";
import {
  assertContractPreflightReady,
  checkContractPreflight,
  skippedContractPreflight,
} from "./contractPreflight.js";
import {
  assertMainnetMutationAllowed,
  formatMainnetBanner,
  formatMainnetDiagnostics,
  mainnetAllowedFromEnv,
} from "./mainnetGuardrails.js";
import {
  assertPaidOperationConfirmed,
  formatPaidConfirmationDiagnostics,
} from "./paidOperations.js";
import { assertToolAllowedInReadOnlyMode } from "./readOnlyMode.js";
import {
  createMetricsRecorder,
  measureTool,
  metricsEnabledFromEnv,
  metricsExportLine,
  metricsExportToConsoleEnabled,
  normalizeMetricsExportFormat,
  resolveToolDurationBudget,
  serializeMetricsExport,
  type MetricsExportFormat,
} from "./metrics.js";
import { RpcFailover, resolveFailoverConfig } from "./rpcFailover.js";
import {
  createMockFetch,
  mockEnabledFromEnv,
  mockRegistryCount,
  mockRegistryLookup,
  mockRegistryList,
  mockUpdateMetadata,
  mockSetPrice,
  mockTransferOwnership,
  mockAcceptTransfer,
  mockCancelTransfer,
  mockSetListed,
  mockSetTags,
} from "./mock.js";
import { listPurchases, purchaseHistoryTool, recordPurchase } from "./purchaseHistory.js";
import {
  CATALOG_SUMMARY_URI,
  RECEIPTS_RECENT_URI,
  RECENT_RECEIPTS_LIMIT,
  RESOURCE_TEMPLATE_URI,
  WALLET_ACTIVE_URI,
  catalogSummaryView,
  parseMindvaultUri,
  recentReceiptsView,
  walletView,
} from "./resourceUris.js";
import { ResourceWatchRegistry, resolveResourceWatchMs } from "./resourceWatch.js";
import { mapHttpError, mcpError } from "./errorMapping.js";
import {
  ErrorCode,
  ListResourceTemplatesRequestSchema,
  McpError,
  SubscribeRequestSchema,
  UnsubscribeRequestSchema,
  type TextResourceContents,
} from "@modelcontextprotocol/sdk/types.js";
import { listPurchases, purchaseHistoryTool, recordPurchase } from "./purchaseHistory.js";
import {
  PURCHASE_RECONCILE_OUTPUT_SCHEMA,
  reconcilePurchases,
  type OnChainAnchorState,
  type ServerPayment,
} from "./purchaseReconcile.js";
import { assertSpendPolicy, isVerifiedStatus, policyStatus } from "./spendPolicy.js";
import {
  cancellableSleep,
  canceledToolResult,
  isToolCanceled,
  runCancellable,
} from "./toolCancellation.js";
import { Mutex } from "./mutex.js";
import { withStateFileLock } from "./stateFileLock.js";
import { buildIntegrityCheck, type IntegrityCheck } from "./integrityCheck.js";
import { fixtureFetchFromEnv } from "./fixtureCassette.js";
import { exportReceiptsTool } from "./receipts.js";
import { debugBundleTool } from "./debugBundle.js";
import { supportBundleTool } from "./supportBundle.js";
import { compareCatalogsTool } from "./catalogCompare.js";
import { applyCatalogCursor, attachNextCatalogCursor, nextCatalogCursor } from "./catalogCursor.js";
import { exportReceiptsToolWithTimeout } from "./receipts.js";
import { normalizeToolResult, outcomeText, type ToolOutcome } from "./toolResult.js";
import { advertisedTools, outputSchemaFor } from "./toolSurface.js";
import { dryRunPublish, dryRunBuy, type DryRunPublishLive } from "./dryRun.js";
import { initAuditLogging, logToolError, logToolStart, logToolSuccess } from "./auditLog.js";
import { REGISTRY_LIST_DEFAULT_LIMIT, REGISTRY_LIST_DEFAULT_START } from "./registryPagination.js";
import {
  flag,
  optionalInt,
  optionalString,
  optionalStringArray,
  requiredString,
  requiredTagArray,
  TOOL_ARGUMENT_SPECS,
  TOOLS_WITHOUT_ARG_VALIDATION,
  UnknownToolError,
  requiredStringArray,
  validateToolArgs,
  assertNoUnknownArguments,
  type ValidatedArgs,
} from "./validation.js";
import {
  DEFAULT_PROFILE,
  isValidProfileName,
  migrateState,
  STATE_VERSION,
  type AgentWallet,
  type ProfileState,
  type WalletProfile,
} from "./profiles.js";
import {
  buildPublishStatusSnapshot,
  fetchPublishStatusPair,
  normalizeIntervalMs,
  normalizeTimeoutMs,
  normalizeWaitFlag,
  pollPublishStatus,
  type PublishProgressReporter,
  type PublishStatusFetch,
} from "./publishStatus.js";
import {
  normalizeIntervalMs as normalizeResourceIntervalMs,
  normalizeTimeoutMs as normalizeResourceTimeoutMs,
  normalizeWaitFlag as normalizeResourceWaitFlag,
  subscribeResource,
  type ResourceProgressReporter,
  type ResourceSubscriptionSnapshot,
} from "./resourceSubscriptionTool.js";
import { type ApiResponse } from "./apiResponse.js";
import { safeErrorMessage, safeLog } from "./redaction.js";
import {
  attachCorrelationId,
  correlationHeaders,
  currentCorrelationId,
  withNewCorrelationId,
} from "./correlation.js";
import { attachTraceContext, traceSuffix, withTracedSpan } from "./tracing.js";
import {
  evaluatePortfolioHealth,
  formatPortfolioHealthReport,
  type HorizonAccountLookupResult,
  type HorizonAccountRecord,
} from "./portfolioHealth.js";
import {
  assertAutoPaymentWithinCeiling,
  assertTransactionFeeWithinCeiling,
  DEFAULT_MAX_AUTO_PAY_USDC,
  recomputePaymentCeilingAfterPriceChange,
} from "./paymentCeiling.js";
import {
  listPendingPurchaseAttempts,
  lookupPurchaseStatus,
  trackPurchaseAttempt,
} from "./purchaseStatusLookup.js";
import {
  compareUsdc,
  normalizeUsdcBalance,
  stroopsToUsdc,
  trimUsdc,
  usdcToStroops as toStroops,
} from "./usdcAmount.js";
import { signMutatingHeaders } from "./requestSignature.js";
import {
  exportStateFile,
  restoreState,
  checkStatePermissions,
  quarantineStateFile,
  previewPersistedStateMigration,
  persistStateWithMigrationBackup,
  exportSelectiveState,
  importSelectiveState,
} from "./stateBackup.js";
import {
  createPassphraseSecretStore,
  profilesForDisk,
  unlockProfiles,
  WalletPassphraseRequiredError,
  WalletUnlockError,
  type SecretStore,
} from "./secretStore.js";
import { provenanceChain, recordResourceHistory, resourceChangeLog } from "./resourceHistory.js";
import { logger } from "./logger.js";
import {
  buildSettlementSnapshot,
  estimateSettlementSteps,
  normalizeSettlementIntervalMs,
  normalizeSettlementTimeoutMs,
  normalizeSettlementWaitFlag,
  normalizeSettlementWaitPolicy,
  pollSettlement,
  isTransactionSettled,
  type SettlementSnapshot,
  type TransactionLookup,
} from "./settlement.js";
import { publisherTerms } from "./tools/state.js";
import { batchCatalogLookupOutcome, previewMetadataHashOutcome } from "./tools/registry.js";
import { mockVerifyAttestation } from "./mock.js";
import { formatResetPreview, isResetConfirmed, type ResetScope } from "./resetGuard.js";
import { verifyInstall, formatVerifyInstall } from "./verifyInstall.js";
import {
  describeTimeouts,
  fetchWithTimeout,
  resolveTimeouts,
  resolveUserAgent,
  withTimeout,
  type TimeoutService,
} from "./httpTimeout.js";
import { resolveToolTimeouts, timeoutForTool } from "./toolTimeoutOverrides.js";
import { assertTimeoutsWithinDeadline, resolveTransportDeadline } from "./timeoutBounds.js";
import {
  isAmbiguousOutcome,
  resolveRegistrationOutcome,
  uncertainPublishOutcome,
} from "./publishRetryPolicy.js";
import {
  describeRetryPolicy,
  formatRetryLog,
  isIdempotentMethod,
  isRetryableStatus,
  retryAfterDelay,
  retryPolicyFromEnv,
  withRetry,
  type RetryAttemptInfo,
} from "./retry.js";
import {
  mapHttpError,
  mapRegistryError,
  mapTransportError,
  mappedErrorOf,
  mcpError,
  troubleshootingHint,
  throwHttpError,
  isTimeoutError,
  type CredentialContext,
  type ErrorSource,
} from "./errorMapping.js";
import {
  mapSponsoredHttpFailure,
  mapSponsoredTransportFailure,
  sanitizeServiceUrl,
  SPONSORED_CREATE_PATH,
} from "./sponsoredDiagnostics.js";
import {
  describeMetadataPointerHash,
  normalizeMetadataPointer,
  parseMetadataHash,
} from "./metadataHash.js";
export { normalizeMetadataPointer };
import {
  checkWalletIntegrity,
  sponsoredWalletIntegrityError,
  unownedWalletNote,
  type DerivePublicKey,
} from "./sponsoredWallet.js";
import {
  applyPublishTemplate,
  KNOWN_RESOURCE_TYPES,
  type KnownResourceType,
} from "./publishTemplate.js";
import {
  applyCatalogSort,
  applyClientCatalogFilters,
  buildCatalogQueryString,
  describeCatalogFilters,
  parseCatalogFilters,
  type CatalogFilters,
} from "./catalogFilters.js";
import {
  catalogCacheLabel,
  type CatalogFallbackReason,
  getCatalogSnapshot,
  getPreviewSnapshot,
  recordPreviewSnapshot,
  revalidateCatalogCache,
} from "./catalogCache.js";
import { resolveCacheBypass, withBypassNotice } from "./catalogCacheBypass.js";
import { buildCatalogCacheScope, setCatalogCacheScopeProvider } from "./catalogCacheScope.js";
import {
  publishBatch,
  type BatchPublishItem,
  acceptTransfer,
  cancelTransfer,
} from "./tools/publish.js";
export { acceptTransfer, cancelTransfer };
import { buyLease, leaseStatus } from "./tools/leases.js";
import { buyLease, leaseList, leaseQuote, leaseRenew, leaseStatus } from "./tools/leases.js";
import { refundInspect, refundRecord } from "./tools/refunds.js";
import { adminNominationCancel, governanceStatus, pauseSchedule } from "./tools/governance.js";
import { subscribeResource } from "./resourceSubscriptionTool.js";

// ── Config ────────────────────────────────────────────────────────────────────

// Network, URL, and contract-id resolution lives in ./config.ts as a pure,
// unit-tested function so the config path no longer runs as an untestable
// top-level side effect. The named aliases below keep the rest of this file
// unchanged.
const initialConfig = buildConfig(process.env);
let STELLAR_NETWORK = initialConfig.stellarNetwork;
let networkPreset = initialConfig.networkPreset;
let NETWORK = initialConfig.x402Network;
const BASE_URL = initialConfig.baseUrl;
let REGISTRY_CONTRACT_ID = initialConfig.registryContractId;
let REGISTRY_NETWORK_PASSPHRASE = initialConfig.registryNetworkPassphrase;
const SPONSORED_ACCOUNT_URL = initialConfig.sponsoredAccountUrl;
let HORIZON_URL = initialConfig.horizonUrl;
let SOROBAN_RPC_URL = initialConfig.sorobanRpcUrl;
const PLATFORM_WALLET_ADDRESS = initialConfig.platformWalletAddress;

function applyNetworkConfig(network: "testnet" | "mainnet"): void {
  process.env.STELLAR_NETWORK = network;
  const next = buildConfig(process.env);
  STELLAR_NETWORK = next.stellarNetwork;
  networkPreset = next.networkPreset;
  NETWORK = next.x402Network;
  REGISTRY_CONTRACT_ID = next.registryContractId;
  REGISTRY_NETWORK_PASSPHRASE = next.registryNetworkPassphrase;
  HORIZON_URL = next.horizonUrl;
  SOROBAN_RPC_URL = next.sorobanRpcUrl;
}

// Startup diagnostics: collect every configuration problem in one pass so the
// operator sees the full list (with exact variable names and expected values)
// instead of fixing them one failed launch at a time. `resolveConfig` returns
// the validation result rather than exiting; the fail-fast decision stays here.
// Warnings are printed but non-fatal; any error stops the server. Skipped under
// tests and in mock mode so unit runs and offline local development never exit.
if (!process.env.VITEST && !mockEnabledFromEnv(process.env)) {
  const startup = resolveConfig(process.env);
  if (startup.report) console.error(startup.report);
  if (!startup.ok) process.exit(1);
}

const metrics = createMetricsRecorder(
  metricsEnabledFromEnv(process.env),
  resolveToolDurationBudget(process.env),
);

// Soroban endpoint health (#423). Shared across diagnostics so breaker state and
// latency samples persist for the life of the server process.
const rpcFailover = new RpcFailover(resolveFailoverConfig(process.env, SOROBAN_RPC_URL));

initAuditLogging(process.env);

const MOCK = mockEnabledFromEnv(process.env);
function _isMock(): boolean {
  return mockEnabledFromEnv(process.env);
}
export function _setMockMode(on: boolean): void {
  if (on) process.env.MINDVAULT_MOCK = "1";
  else delete process.env.MINDVAULT_MOCK;
}
const liveFetch: typeof fetch = (input, init) => fetch(input as RequestInfo | URL, init);
// MCP_FIXTURE_MODE=record|replay routes HTTP and JSON-RPC through a cassette (#430).
// Mock mode takes precedence and ignores the fixture mode.
const httpFetch: typeof fetch = MOCK
  ? createMockFetch(() => currentWallet()?.publicKey)
  : (fixtureFetchFromEnv(liveFetch) ?? liveFetch);

const TIMEOUTS = resolveTimeouts(process.env);
const TOOL_TIMEOUTS = resolveToolTimeouts(process.env).overrides;
assertTimeoutsWithinDeadline(TIMEOUTS, TOOL_TIMEOUTS, resolveTransportDeadline(process.env));

const RETRY_POLICY = retryPolicyFromEnv(process.env);

const USER_AGENT = resolveUserAgent(process.env);

const logRetry = process.env.VITEST
  ? undefined
  : (info: RetryAttemptInfo) => logger.info(`MindVault MCP: ${formatRetryLog(info)}`);

function httpRetryOptions(label: string) {
  return {
    policy: RETRY_POLICY,
    label,
    shouldRetryResult: (res: Response) => isRetryableStatus(res.status),
    describeResult: (res: Response) => `HTTP ${res.status}`,
    delayFromResult: (res: Response) =>
      retryAfterDelay(res.headers?.get?.("retry-after"), RETRY_POLICY),
    onRetry: logRetry,
  };
}

function sorobanRpcFetch(init: RequestInit, label: string): Promise<Response> {
  const initWithUA: RequestInit = {
    ...init,
    headers: {
      "User-Agent": USER_AGENT,
      ...correlationHeaders(init.headers as Record<string, string> | undefined),
      ...(init.headers as Record<string, string> | undefined),
    },
  };
  return withRetry(
    () => fetchWithTimeout(httpFetch, SOROBAN_RPC_URL, initWithUA, "soroban", TIMEOUTS.soroban),
    httpRetryOptions(label),
  );
}

// ── State persistence ─────────────────────────────────────────────────────────

const STATE_DIR = join(homedir(), ".mindvault");
const STATE_FILE = join(STATE_DIR, "state.json");
/** Cross-process lock guarding read-modify-write of STATE_FILE (#427). */
const STATE_LOCK_FILE = join(STATE_DIR, "state.lock");

let profiles: Record<string, WalletProfile> = {};
let activeProfileName: string = DEFAULT_PROFILE;
/**
 * Store for sealing wallet secrets, present only while the vault is unlocked
 * (#418). Null means locked: secrets are not in memory and new wallets cannot
 * be created.
 */
let walletStore: SecretStore | null = null;

/** Passphrase from the environment, used for startup unlock when set. */
function envWalletPassphrase(): string | undefined {
  const value = process.env.MINDVAULT_WALLET_PASSPHRASE;
  return value && value.length > 0 ? value : undefined;
}

function assertWalletVaultReady(): void {
  if (!walletStore) throw new WalletPassphraseRequiredError();
}
const pendingWalletImportApprovals = new Map<
  string,
  { address: string; network: "testnet" | "mainnet"; expiresAt: number }
>();
const WALLET_IMPORT_APPROVAL_TTL_MS = 5 * 60 * 1000;

function activeProfile(): WalletProfile {
  return (profiles[activeProfileName] ??= {});
}

function bindActiveProfileToNetwork(): void {
  activeProfile().network ??= NETWORK as "testnet" | "mainnet";
}

function currentWallet(): AgentWallet | null {
  return profiles[activeProfileName]?.wallet ?? null;
}

function currentApiKey(): string | null {
  return profiles[activeProfileName]?.apiKey ?? null;
}

export function _setAgentWallet(w: AgentWallet | null): void {
  if (w) {
    activeProfile().wallet = w;
    bindActiveProfileToNetwork();
  } else delete activeProfile().wallet;
}
export function _setAgentApiKey(k: string | null): void {
  if (k) activeProfile().apiKey = k;
  else delete activeProfile().apiKey;
}
export function _resetProfiles(): void {
  profiles = {};
  activeProfileName = DEFAULT_PROFILE;
}

function applyRestoredState(state: ProfileState): void {
  persistStateWithMigrationBackup(state);
  profiles = state.profiles;
  activeProfileName = state.activeProfile;
}

export function backupState(passphrase: string, confirm: unknown = false): string {
  if (!isResetConfirmed(confirm)) {
    return [
      "Backup NOT performed — confirmation required.",
      "This will export every wallet secret key and publisher API key in encrypted form.",
      "To proceed, call mindvault_backup_state again with confirm: true.",
    ].join("\n");
  }
  const path = exportStateFile(passphrase);
  return [
    "Encrypted state backup written.",
    `File: ${path}`,
    "The file is mode 0600 and contains no plaintext secrets.",
    "Restore with mindvault_restore_state using the file contents as blob and the same passphrase.",
  ].join("\n");
}

export function restoreStateTool(blob: string, passphrase: string): string {
  return restoreState(blob, passphrase, applyRestoredState, {
    expectedNetwork: NETWORK,
  });
}

function currentProfileState(): ProfileState {
  return {
    version: STATE_VERSION,
    activeProfile: activeProfileName,
    profiles: persistableProfiles(),
  };
}

export function previewStateMigrationTool(): string {
  return previewPersistedStateMigration();
}

export function applyStateMigrationTool(confirm: unknown = false): string {
  if (!isResetConfirmed(confirm)) {
    return [
      previewPersistedStateMigration(),
      "",
      "Migration NOT applied — confirmation required.",
      "To proceed, call mindvault_apply_state_migration again with confirm: true.",
    ].join("\n");
  }
  const backupPath = persistStateWithMigrationBackup(currentProfileState());
  if (!backupPath) return "No state migration is pending; state was not changed.";
  return [
    `State migration applied: legacy single-wallet -> profile schema v${STATE_VERSION}.`,
    `Recovery backup: ${backupPath} (mode 0600).`,
  ].join("\n");
}

export function exportSelectiveStateTool(): string {
  return exportSelectiveState(currentProfileState());
}

export function importSelectiveStateTool(blob: string): string {
  const updated = importSelectiveState(blob, currentProfileState());
  const backupPath = persistStateWithMigrationBackup(updated);
  profiles = updated.profiles;
  activeProfileName = updated.activeProfile;
  return [
    `Selective state imported: ${Object.keys(updated.profiles).length} profile(s), active "${updated.activeProfile}".`,
    "Wallet secret keys and publisher API keys were not imported or overwritten.",
    backupPath ? `Legacy state backup: ${backupPath}.` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

function quarantineCorruptState(reason: string, detail: string): void {
  try {
    const quarantined = quarantineStateFile(STATE_FILE);
    console.error(
      `MindVault MCP: state file ${STATE_FILE} ${reason} and was quarantined to ${quarantined}; ` +
        `starting fresh.${detail ? ` ${detail}` : ""}`,
    );
  } catch (err) {
    console.error(
      `MindVault MCP: state file ${STATE_FILE} ${reason}; starting fresh ` +
        `(could not quarantine the file: ${safeErrorMessage(err)}).`,
    );
  }
}

function loadState(): void {
  if (!existsSync(STATE_FILE)) return;

  let raw: string;
  try {
    raw = readFileSync(STATE_FILE, "utf-8");
  } catch (err) {
    quarantineCorruptState("could not be read", safeErrorMessage(err));
    return;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    quarantineCorruptState("is not valid JSON", safeErrorMessage(err));
    return;
  }

  const { state } = migrateState(parsed);

  if (Object.keys(state.profiles).length === 0) {
    quarantineCorruptState("did not contain a recognisable profile", "");
    return;
  }

  profiles = state.profiles;
  activeProfileName = state.activeProfile;

  const passphrase = envWalletPassphrase();
  if (passphrase && Object.values(profiles).some((p) => p.sealedWallet && !p.wallet)) {
    try {
      const store = createPassphraseSecretStore(passphrase);
      profiles = unlockProfiles(profiles, store);
      walletStore = store;
    } catch (err) {
      // Wrong passphrase: the sealed entries stay exactly as they are on disk.
      console.error(
        `MindVault MCP: could not unlock wallets with MINDVAULT_WALLET_PASSPHRASE: ${
          err instanceof WalletUnlockError ? err.message : safeErrorMessage(err)
        }`,
      );
    }
  }
}

function persistableProfiles(): Record<string, WalletProfile> {
  const out: Record<string, WalletProfile> = {};
  for (const [name, profile] of Object.entries(profiles)) {
    if (profile.wallet || profile.sealedWallet || profile.apiKey || name === activeProfileName) {
      out[name] = profile;
    }
  }
  return out;
}

/**
 * Persist the profile state, reporting whether the write landed.
 *
 * A failed write stays non-fatal — losing the state file must not take the
 * server down mid-session — but callers that just told the agent its wallet is
 * safe on disk need to know when it is not (#839). Callers that do not care can
 * keep ignoring the result.
 */
function saveState(): boolean {
  try {
    const state: ProfileState = {
      version: STATE_VERSION,
      activeProfile: activeProfileName,
      profiles: profilesForDisk(persistableProfiles(), walletStore),
    };
    persistStateWithMigrationBackup(state);
    return true;
  } catch (err) {
    console.error("MindVault MCP: failed to persist state:", safeErrorMessage(err));
    return false;
  }
}

function currentResetScope(all: boolean): ResetScope {
  return {
    all,
    activeProfile: activeProfileName,
    profileNames: Object.keys(profiles),
    hasWallet: !!currentWallet(),
    hasApiKey: !!currentApiKey(),
    stateFile: STATE_FILE,
  };
}

export function resetState(all: boolean, confirm: unknown = false): string {
  if (!isResetConfirmed(confirm)) return formatResetPreview(currentResetScope(all));

  if (all) {
    profiles = {};
    activeProfileName = DEFAULT_PROFILE;
    try {
      if (existsSync(STATE_FILE)) unlinkSync(STATE_FILE);
    } catch (err) {
      return `All profiles cleared from memory. Warning: could not delete state file (${STATE_FILE}): ${err}`;
    }
    return `Reset complete. All profiles removed from memory and disk.\nState file: ${STATE_FILE}`;
  }

  const name = activeProfileName;
  delete profiles[name];
  saveState();
  return [
    `Profile "${name}" cleared (wallet and publisher API key removed).`,
    `Remaining profiles: ${Object.keys(profiles).length}.`,
    `State file: ${STATE_FILE}`,
  ].join("\n");
}

function checkStatePermissionsTool(): string {
  const result = checkStatePermissions();
  const lines = [
    `State file: ${STATE_FILE}`,
    `Exists: ${result.exists}`,
    result.mode ? `Current mode: ${result.mode}` : null,
    `Expected mode: ${result.expectedMode}`,
    `Safe: ${result.isSafe ? "yes" : "no"}`,
    "",
    result.message,
  ].filter((l): l is string => l !== null);
  return lines.join("\n");
}

interface DependencyStatus {
  name: string;
  ok: boolean;
  message: string;
}

async function checkDependency(
  name: string,
  url: string,
  init?: RequestInit,
): Promise<DependencyStatus> {
  const initWithUA: RequestInit = {
    ...init,
    headers: {
      "User-Agent": USER_AGENT,
      ...correlationHeaders(init?.headers as Record<string, string> | undefined),
      ...(init?.headers as Record<string, string> | undefined),
    },
  };
  try {
    const res = await withRetry(
      () => fetchWithTimeout(httpFetch, url, initWithUA, "http", TIMEOUTS.http),
      httpRetryOptions(`health:${name}`),
    );
    if (res.ok) {
      return { name, ok: true, message: `Reachable (HTTP ${res.status})` };
    }
    return { name, ok: false, message: `Returned HTTP ${res.status}` };
  } catch (err) {
    return { name, ok: false, message: `Unreachable: ${safeErrorMessage(err)}` };
  }
}

async function registryHealth(): Promise<string> {
  const deps: DependencyStatus[] = [];

  deps.push(await checkDependency("MindVault API", `${BASE_URL}/resources`));
  deps.push(await checkDependency("Horizon", `${HORIZON_URL}`));
  // Probe every configured Soroban endpoint (one when no failover list is set).
  // Each probe feeds the failover breaker and the metrics recorder, so the
  // health report reflects what the server actually observed (#423).
  const sorobanEndpoints = rpcFailover.endpoints;
  const sorobanBody = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getNetwork", params: {} });
  const sorobanProbes = await Promise.all(
    sorobanEndpoints.map(async (endpoint) => {
      const started = Date.now();
      const status = await checkDependency(
        sorobanEndpoints.length > 1 ? `Soroban RPC ${endpoint}` : "Soroban RPC",
        endpoint,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: sorobanBody,
        },
      );
      const elapsed = Date.now() - started;
      if (status.ok) rpcFailover.recordSuccess(endpoint, elapsed);
      else rpcFailover.recordFailure(endpoint);
      metrics.recordRpcAttempt(endpoint, elapsed, status.ok);
      return status;
    }),
  );
  deps.push(...sorobanProbes);

  if (REGISTRY_CONTRACT_ID) {
    deps.push({
      name: "Registry contract",
      ok: true,
      message: `Contract ID: ${REGISTRY_CONTRACT_ID}`,
    });
  } else {
    deps.push({
      name: "Registry contract",
      ok: false,
      message: "VAULT_REGISTRY_CONTRACT_ID is not set.",
    });
  }

  const expectedNetwork = networkPreset.x402Network;
  const currentNetwork = NETWORK;
  if (currentNetwork === expectedNetwork) {
    deps.push({
      name: "x402 network",
      ok: true,
      message: `Aligned: ${currentNetwork}`,
    });
  } else {
    deps.push({
      name: "x402 network",
      ok: false,
      message: `Mismatch: expected ${expectedNetwork}, got ${currentNetwork}.`,
    });
  }

  const allOk = deps.every((d) => d.ok);
  const lines = deps.map((d) => {
    const icon = d.ok ? "✓" : "✗";
    return `${icon} ${d.name}: ${d.message}`;
  });
  lines.unshift(allOk ? "All dependencies healthy." : "Some dependencies are unhealthy.", "");
  if (sorobanEndpoints.length > 1) {
    lines.push("", "Soroban RPC endpoints (failover order):");
    for (const h of rpcFailover.healthSnapshot()) {
      const latency = h.ewmaLatencyMs === null ? "n/a" : `${Math.round(h.ewmaLatencyMs)}ms`;
      lines.push(
        `  ${h.endpoint}: state=${h.state}, latency(ewma)=${latency}, ` +
          `errors=${h.failures}/${h.requests}`,
      );
    }
  }
  return lines.join("\n");
}

// ── #882: Catalog cache pre-warm ─────────────────────────────────────────────
// browseOutcome() already records a fresh snapshot into catalogCache.ts on
// every successful call and falls back to the last snapshot on a transport
// failure — but on a genuine cold boot there is no snapshot yet, so the very
// first failure has nothing to fall back to. This proactively triggers one
// browse at MCP startup (and on demand via mindvault_prewarm_catalog) so that
// if the API is unreachable early in a session, the fallback it serves is a
// fresh one rather than none at all.
async function prewarmCatalogCacheInContext(): Promise<string> {
  const startedAt = Date.now();
  try {
    const url = `${BASE_URL}/resources`;
    const result = await revalidateCatalogCache({
      fetcher: () => rawJsonFetchOnce(url),
      policy: RETRY_POLICY,
      label: "GET /resources",
      onRetry: logRetry,
    });
    if (!result.revalidated) {
      if (result.error !== undefined) {
        const source = sourceForUrl(url);
        throw mcpError(
          mapTransportError({ operation: SERVICE_OPERATION[source], source, error: result.error }),
        );
      }
      const res = result.response!;
      throw mcpError(
        mapHttpError({
          operation: "Catalog pre-warm failed",
          source: "api",
          status: res.status,
          data: res.data,
        }),
      );
    }
    const elapsedMs = Date.now() - startedAt;
    return `Catalog pre-warmed: ${result.resources.length} resource(s) cached in ${elapsedMs}ms.`;
  } catch (err) {
    return `Catalog pre-warm failed: ${safeErrorMessage(err)}`;
  }
}

export async function prewarmCatalogCache(): Promise<string> {
  if (currentCorrelationId()) return prewarmCatalogCacheInContext();
  return withNewCorrelationId(() => prewarmCatalogCacheInContext());
}

// ── #878: Mainnet session banner ─────────────────────────────────────────────
// formatMainnetDiagnostics/formatPaidConfirmationDiagnostics are compact
// one-liners meant for repeated diagnostic output. This is the fuller,
// session-level version: a plain-language explanation of the active network
// and the paid-operation confirmation policy together, meant to be read once
// when an agent session starts, before it attempts any paid or destructive
// operation.
export function mainnetBanner(): string {
  const banner = formatMainnetBanner({
    stellarNetwork: STELLAR_NETWORK,
    x402Network: NETWORK,
    registryContractId: REGISTRY_CONTRACT_ID,
    allowMainnetEnv: mainnetAllowedFromEnv(),
  });
  return [banner, "", formatPaidConfirmationDiagnostics()].join("\n");
}

const API_MUTATION_TOOLS = new Set([
  "mindvault_register",
  "mindvault_publish",
  "mindvault_rotate_publisher_key",
]);

async function assertApiReachableFor(toolName: string): Promise<void> {
  const dep = await checkDependency("MindVault API", `${BASE_URL}/resources`);
  if (dep.ok) return;
  throw mcpError({
    source: "api",
    category: "network",
    summary: `${toolName} was not attempted because the MindVault API is not reachable (${dep.message}).`,
    action:
      "Check network connectivity to the MindVault API and retry; if it stays down the mutation cannot succeed, so defer it.",
  });
}

async function importWallet(args: {
  secretKey?: string;
  profile?: string;
  persist?: boolean;
  network?: "testnet" | "mainnet";
  confirmAddress?: string;
}): Promise<ToolOutcome> {
  const target = resolveProfileName(args.profile);
  const persist = args.persist === true;
  const selectedNetwork = args.network ?? profiles[target]?.network ?? STELLAR_NETWORK;

  let secretKey = args.secretKey;
  if (!secretKey) {
    secretKey = process.env.MINDVAULT_AGENT_SECRET;
  }
  if (!secretKey) {
    throw new Error(
      "No secret key provided. Pass secretKey or set MINDVAULT_AGENT_SECRET in the environment.",
    );
  }

  if (!/^S[A-Z2-7]{55}$/.test(secretKey)) {
    throw new Error("Invalid Stellar secret key. Must be S followed by 55 base32 characters.");
  }

  let publicKey: string;
  try {
    const { Keypair } = await import("@stellar/stellar-sdk");
    const keypair = Keypair.fromSecret(secretKey);
    publicKey = keypair.publicKey();
  } catch {
    throw new Error("Invalid Stellar secret key; unable to derive a public address.");
  }

  if (persist) {
    if (!args.profile || !args.network) {
      throw new Error(
        "Wallet not persisted. Confirm the preview by passing the exact profile, network, and confirmAddress.",
      );
    }
    if (selectedNetwork !== STELLAR_NETWORK) {
      throw new Error(
        `Wallet not persisted. The selected network (${selectedNetwork}) does not match the configured Stellar network (${STELLAR_NETWORK}).`,
      );
    }
    const profileNetwork = profiles[target]?.network;
    if (profileNetwork && profileNetwork !== selectedNetwork) {
      throw new Error(
        `Wallet not persisted. Profile "${target}" is already bound to ${profileNetwork}.`,
      );
    }
    if (args.confirmAddress !== publicKey) {
      throw new Error(
        "Wallet not persisted. confirmAddress must exactly match the derived address.",
      );
    }
    const approval = pendingWalletImportApprovals.get(target);
    if (
      !approval ||
      approval.expiresAt <= Date.now() ||
      approval.address !== publicKey ||
      approval.network !== selectedNetwork
    ) {
      pendingWalletImportApprovals.delete(target);
      throw new Error(
        "Wallet not persisted. Verify the address first, then confirm it within five minutes.",
      );
    }
    activeProfileName = target;
    activeProfile().wallet = { publicKey, secretKey };
    activeProfile().network = selectedNetwork;
    saveState();
    pendingWalletImportApprovals.delete(target);
    return {
      text: [
        `Wallet imported.`,
        `Profile: ${target}`,
        `Network: ${selectedNetwork}`,
        `Address: ${publicKey}`,
        `Wallet persisted to ${STATE_FILE} (mode 0600).`,
      ].join("\n"),
      structured: {
        profile: target,
        address: publicKey,
        network: selectedNetwork,
        persisted: true,
      },
    };
  }

  pendingWalletImportApprovals.set(target, {
    address: publicKey,
    network: selectedNetwork,
    expiresAt: Date.now() + WALLET_IMPORT_APPROVAL_TTL_MS,
  });

  return {
    text: [
      `Wallet verified (not persisted).`,
      `Profile: ${target}`,
      `Network: ${selectedNetwork}`,
      `Address: ${publicKey}`,
      `To persist, call again with persist: true, profile: "${target}", network: "${selectedNetwork}", and confirmAddress: "${publicKey}".`,
    ].join("\n"),
    structured: { profile: target, address: publicKey, network: selectedNetwork, persisted: false },
  };
}

async function rotatePublisherKey(profileArg?: string): Promise<string> {
  const target = resolveProfileName(profileArg);
  const wallet = requireWallet();
  const oldApiKey = profiles[target]?.apiKey;
  if (!oldApiKey) {
    throw new Error(`No publisher API key in profile "${target}". Run mindvault_register first.`);
  }

  const res = await jsonFetch(`${BASE_URL}/publishers/rotate-key`, {
    method: "POST",
    headers: { "x-api-key": oldApiKey },
  });

  if (!res.ok) {
    throwHttpError({
      operation: "Failed to rotate publisher API key",
      source: "api",
      status: res.status,
      data: res.data,
      credential: publisherCredential(target),
    });
  }

  const newApiKey = res.data.apiKey;
  if (typeof newApiKey !== "string" || newApiKey.length === 0) {
    throw new Error("Server returned an empty API key. Contact support.");
  }

  if (!profiles[target]) profiles[target] = {};
  profiles[target].apiKey = newApiKey;
  if (target === activeProfileName) {
    // already active
  } else {
    activeProfileName = target;
  }
  saveState();

  return [
    `Publisher API key rotated.`,
    `Profile: ${target}`,
    `Publisher ID: ${res.data.id ?? "(unknown)"}`,
    `New key persisted to ${STATE_FILE} (not shown).`,
    `The old key has been invalidated server-side.`,
  ].join("\n");
}

function resolveProfileName(name: unknown): string {
  if (name === undefined || name === null || name === "") return activeProfileName;
  if (!isValidProfileName(name)) {
    throw new Error(
      `Invalid profile name. Use 1–64 characters from letters, digits, dot, dash, or underscore.`,
    );
  }
  return name;
}

loadState();

// ── Helpers ───────────────────────────────────────────────────────────────────

function sourceForUrl(url: string): ErrorSource {
  if (url.startsWith(SPONSORED_ACCOUNT_URL)) return "sponsored";
  if (url.startsWith(HORIZON_URL)) return "horizon";
  if (url.startsWith(SOROBAN_RPC_URL)) return "soroban";
  return "api";
}

function timeoutServiceForUrl(url: string): TimeoutService {
  if (url.startsWith(HORIZON_URL)) return "horizon";
  if (url.startsWith(SOROBAN_RPC_URL)) return "soroban";
  return "http";
}

const SERVICE_OPERATION: Record<ErrorSource, string> = {
  api: "MindVault API request failed",
  horizon: "Horizon request failed",
  soroban: "Soroban RPC request failed",
  sponsored: "Sponsored-account request failed",
  x402: "x402 payment request failed",
  registry: "Registry request failed",
};

async function parseApiResponse(res: Response): Promise<ApiResponse<any>> {
  const responseHeaders: Record<string, string> = {};
  res.headers.forEach((value, key) => {
    responseHeaders[key.toLowerCase()] = value;
  });
  const text = await res.text();
  try {
    return { ok: res.ok, status: res.status, data: JSON.parse(text), headers: responseHeaders };
  } catch {
    return { ok: res.ok, status: res.status, data: text, headers: responseHeaders };
  }
}

/** Single-attempt JSON fetch throwing raw transport errors for callers managing retry (e.g. catalog revalidation). */
async function rawJsonFetchOnce(url: string, init?: RequestInit): Promise<ApiResponse<any>> {
  const method = (init?.method ?? "GET").toUpperCase();
  const body =
    typeof init?.body === "string" ? init.body : init?.body ? JSON.stringify(init.body) : undefined;
  const baseHeaders: Record<string, string> = {
    "Content-Type": "application/json",
    "User-Agent": USER_AGENT,
    ...correlationHeaders(init?.headers as Record<string, string> | undefined),
    ...(init?.headers as Record<string, string> | undefined),
  };
  const headers = signMutatingHeaders(url, method, baseHeaders, body);
  const service = timeoutServiceForUrl(url);
  const res = await fetchWithTimeout(
    httpFetch,
    url,
    { ...init, method, body: body ?? init?.body, headers },
    service,
    TIMEOUTS[service],
  );
  return parseApiResponse(res);
}

async function jsonFetch(url: string, init?: RequestInit): Promise<ApiResponse<any>> {
  const method = (init?.method ?? "GET").toUpperCase();
  const body =
    typeof init?.body === "string" ? init.body : init?.body ? JSON.stringify(init.body) : undefined;
  const baseHeaders: Record<string, string> = {
    "Content-Type": "application/json",
    "User-Agent": USER_AGENT,
    ...correlationHeaders(init?.headers as Record<string, string> | undefined),
    ...(init?.headers as Record<string, string> | undefined),
  };
  const headers = signMutatingHeaders(url, method, baseHeaders, body);

  let res: Response;
  try {
    const service = timeoutServiceForUrl(url);
    const call = () =>
      fetchWithTimeout(
        httpFetch,
        url,
        { ...init, method, body: body ?? init?.body, headers },
        service,
        TIMEOUTS[service],
      );
    res = isIdempotentMethod(method)
      ? await withRetry(call, httpRetryOptions(`${method} ${new URL(url).pathname}`))
      : await call();
  } catch (err) {
    const source = sourceForUrl(url);
    throw mcpError(mapTransportError({ operation: SERVICE_OPERATION[source], source, error: err }));
  }

  return parseApiResponse(res);
}

function requireWallet(): AgentWallet {
  const wallet = currentWallet();
  if (!wallet) {
    if (profiles[activeProfileName]?.sealedWallet) {
      throw new Error(
        `Wallet in profile "${activeProfileName}" is locked. Call mindvault_wallet_unlock or set MINDVAULT_WALLET_PASSPHRASE.`,
      );
    }
    throw new Error(
      `No wallet in profile "${activeProfileName}". Run mindvault_setup_wallet first.`,
    );
  }
  return wallet;
}

function publisherCredential(profile: string = activeProfileName): CredentialContext {
  return { kind: "publisher_api_key", profile };
}

function requireApiKey(): string {
  const apiKey = currentApiKey();
  if (!apiKey) {
    throw new Error(
      `Not registered in profile "${activeProfileName}". Run mindvault_register first.`,
    );
  }
  return apiKey;
}

interface ProfileSnapshot {
  readonly profileName: string;
  readonly wallet: Readonly<AgentWallet>;
  readonly network: `${string}:${string}`;
  readonly apiKey?: string;
  readonly baseUrl: string;
}

function captureProfileSnapshot(): ProfileSnapshot {
  const wallet = requireWallet();
  return {
    profileName: activeProfileName,
    wallet: { publicKey: wallet.publicKey, secretKey: wallet.secretKey },
    network: NETWORK as `${string}:${string}`,
    apiKey: currentApiKey() ?? undefined,
    baseUrl: BASE_URL,
  };
}

function makePaidFetch(
  wallet: AgentWallet,
  network: `${string}:${string}` = NETWORK as `${string}:${string}`,
) {
  const signer = createEd25519Signer(wallet.secretKey, network);
  const scheme = new ExactStellarScheme(signer);
  const client = new x402Client().register(network, scheme);
  return wrapFetchWithPayment(withTimeout(httpFetch, "payment", TIMEOUTS.payment), client);
}

interface BalanceDetails {
  status: "missing" | "no-trustline" | "zero" | "funded";
  xlmBalance: string;
  xlmReserve: string;
  xlmAvailable: string;
  usdcBalance: string;
  message?: string;
}

async function getBalanceDetails(publicKey: string): Promise<BalanceDetails> {
  let res: Response;
  try {
    res = await withRetry(
      () =>
        fetchWithTimeout(
          httpFetch,
          `${HORIZON_URL}/accounts/${publicKey}`,
          { headers: { "User-Agent": USER_AGENT, ...correlationHeaders() } },
          "horizon",
          TIMEOUTS.horizon,
        ),
      httpRetryOptions("GET horizon /accounts"),
    );
  } catch (err) {
    throw mcpError(
      mapTransportError({
        operation: "Horizon request failed",
        source: "horizon",
        error: err,
      }),
    );
  }

  if (res.status === 404) {
    return {
      status: "missing",
      xlmBalance: "0",
      xlmReserve: "0",
      xlmAvailable: "0",
      usdcBalance: "0",
      message: `Account ${publicKey} does not exist. Fund it with at least 1 XLM to activate.`,
    };
  }

  if (!res.ok) {
    throwHttpError({
      operation: `Horizon error ${res.status}`,
      source: "horizon",
      status: res.status,
      data: await res.text().catch(() => null),
    });
  }

  const data: any = await res.json();
  const balances: any[] = data.balances ?? [];

  const xlmBalance = balances.find((b: any) => b.asset_type === "native");
  const xlm = xlmBalance?.balance ?? "0";

  const subentryCount = data.subentry_count ?? 0;
  const baseReserve = 0.5;
  const entryReserve = 0.5;
  const reserve = baseReserve + subentryCount * entryReserve;
  const available = Math.max(0, parseFloat(xlm) - reserve);

  const usdcIssuer = getNetworkPreset(STELLAR_NETWORK).usdcClassicIssuer;
  const usdcBalance = balances.find(
    (b: any) =>
      b.asset_type === "credit_alphanum4" &&
      b.asset_code === "USDC" &&
      b.asset_issuer === usdcIssuer,
  );

  if (!usdcBalance) {
    return {
      status: "no-trustline",
      xlmBalance: xlm,
      xlmReserve: reserve.toFixed(1),
      xlmAvailable: available.toFixed(7),
      usdcBalance: "0",
      message: `USDC trustline not found. Add a USDC trustline to receive payments.`,
    };
  }

  // Horizon sends a decimal string; the balance is tagged with that encoding
  // and normalized once, so the number this status is decided from can never be
  // a stroop count read as decimal USDC (#838).
  const usdc = usdcBalance.balance ?? "0";
  const normalized = normalizeUsdcBalance({ source: "horizon", balance: usdc });

  if (normalized === null) {
    return {
      status: "zero",
      xlmBalance: xlm,
      xlmReserve: reserve.toFixed(1),
      xlmAvailable: available.toFixed(7),
      usdcBalance: "0",
      message:
        `Horizon reported a USDC balance this server could not read ("${String(usdc).slice(0, 32)}"), ` +
        `so it is treated as zero rather than guessed at. Re-run mindvault_wallet_info; if it persists, the Horizon endpoint is returning an unexpected balance format.`,
    };
  }

  if (toStroops(normalized) === 0n) {
    return {
      status: "zero",
      xlmBalance: xlm,
      xlmReserve: reserve.toFixed(1),
      xlmAvailable: available.toFixed(7),
      usdcBalance: usdc,
      message: `USDC balance is zero. Fund the account to use x402 payments.`,
    };
  }

  return {
    status: "funded",
    xlmBalance: xlm,
    xlmReserve: reserve.toFixed(1),
    xlmAvailable: available.toFixed(7),
    usdcBalance: usdc,
  };
}

async function getUsdcBalance(publicKey: string): Promise<string> {
  try {
    const details = await getBalanceDetails(publicKey);
    return details.usdcBalance;
  } catch {
    return "0";
  }
}

async function getAccountBalances(
  publicKey: string,
): Promise<{ usdc: string; native: string; funded: boolean }> {
  const res = await withRetry(
    () =>
      fetchWithTimeout(
        httpFetch,
        `${HORIZON_URL}/accounts/${publicKey}`,
        { headers: { "User-Agent": USER_AGENT } },
        "horizon",
        TIMEOUTS.horizon,
      ),
    httpRetryOptions("GET horizon /accounts"),
  );
  if (!res.ok) return { usdc: "0", native: "0", funded: false };
  const data: any = await res.json();
  const balances: any[] = data.balances ?? [];
  const usdcIssuer = getNetworkPreset(STELLAR_NETWORK).usdcClassicIssuer;
  const usdc = balances.find(
    (b: any) =>
      b.asset_type === "credit_alphanum4" &&
      b.asset_code === "USDC" &&
      b.asset_issuer === usdcIssuer,
  );
  const native = balances.find((b) => b.asset_type === "native");
  return { usdc: usdc?.balance ?? "0", native: native?.balance ?? "0", funded: true };
}

function formatResource(r: any): string {
  const tags = Array.isArray(r.tags) && r.tags.length > 0 ? `\n  Tags: ${r.tags.join(", ")}` : "";
  if (tags) {
    return `[${r.id}] ${r.title} - $${r.price} USDC\n  ${r.description ?? ""}${tags}\n  ${r.accessUrl}`;
  }
  return `[${r.id}] ${r.title} — $${r.price} USDC\n  ${r.description ?? ""}\n  ${r.accessUrl}`;
}

function catalogItemStructured(r: any): {
  id: string | null;
  title: string | null;
  price: string | number | null;
  description: string | null;
  accessUrl: string | null;
  tags: string[];
} {
  return {
    id: r?.id ?? null,
    title: r?.title ?? null,
    price: r?.price ?? null,
    description: r?.description ?? null,
    accessUrl: r?.accessUrl ?? null,
    tags: Array.isArray(r?.tags) ? r.tags.filter((tag: unknown) => typeof tag === "string") : [],
  };
}

function catalogOutcome(items: any[], body: string, notice: string | null): ToolOutcome {
  const full = notice ? `${body}\n\n${notice}` : body;
  const text = truncateResponse(full);
  return {
    text,
    structured: {
      items: items.map(catalogItemStructured),
      notice,
      truncated: text !== full,
    },
  };
}

export type SearchFilters = CatalogFilters;

async function insufficientFundsMessage(
  wallet: AgentWallet,
  amountNeeded: string | number,
  action: string,
): Promise<string | null> {
  const need = typeof amountNeeded === "number" ? amountNeeded : parseFloat(amountNeeded);
  if (!Number.isFinite(need)) return null;
  const balance = await getUsdcBalance(wallet.publicKey);

  // Compared in stroops rather than floats, so the decision to spend never
  // depends on binary rounding, and an amount that cannot be parsed blocks the
  // payment instead of reading as "enough" (#838).
  const needAmount = need.toFixed(7);
  const comparison = compareUsdc(balance, needAmount);
  if (comparison === null) {
    return [
      `Cannot confirm the USDC balance before paying to ${action}.`,
      `Amount needed: ${trimUsdc(needAmount)} USDC`,
      `Reported balance: "${String(balance).slice(0, 32)}" could not be read as a USDC amount.`,
      `No payment was submitted. Check the wallet with mindvault_wallet_info and retry.`,
    ].join("\n");
  }
  if (comparison >= 0) return null;

  const shortfallStroops = (toStroops(needAmount) ?? 0n) - (toStroops(balance) ?? 0n);
  return [
    `Insufficient USDC to ${action}.`,
    `Amount needed: ${trimUsdc(needAmount)} USDC`,
    `Current balance: ${trimUsdc(balance)} USDC`,
    `Shortfall: ${trimUsdc(stroopsToUsdc(shortfallStroops))} USDC`,
    `Fund ${wallet.publicKey} with the shortfall and retry.`,
  ].join("\n");
}

export async function txStatus(
  txHash: string,
  options: { wait?: unknown; timeoutMs?: unknown; intervalMs?: unknown } = {},
  onProgress?: (progress: number, total?: number, message?: string) => Promise<void>,
): Promise<string> {
  const hash = (txHash ?? "").trim();
  if (!hash) return "Provide a transaction hash to look up.";
  const wait = normalizeSettlementWaitFlag(options.wait);
  const timeoutMs = normalizeSettlementTimeoutMs(options.timeoutMs);
  const intervalMs = normalizeSettlementIntervalMs(options.intervalMs);
  if (wait) {
    try {
      const result = await pollSettlement({
        txHash: hash,
        wait: true,
        timeoutMs,
        intervalMs,
        fetchTransaction: fetchTransactionLookup,
        onProgress,
        sleep: sleepMs,
      });
      const settled = isTransactionSettled(result.tx.status);
      return JSON.stringify(
        {
          status: result.tx.status,
          hash,
          found: result.tx.found,
          ledger: result.tx.ledger,
          ledgerCloseTime: result.tx.ledgerCloseTime,
          settled,
          timedOut: result.timedOut,
          attempts: result.attempts,
          retryable: !settled,
          message: result.timedOut
            ? `Timed out while watching ${hash}; check it again with mindvault_tx_status.`
            : settled
              ? `Transaction reached ${result.tx.status}.`
              : `Transaction is ${result.tx.status}; check it again with mindvault_tx_status.`,
        },
        null,
        2,
      );
    } catch (err) {
      if (isToolCanceled(err)) throw err;
      return JSON.stringify(
        {
          status: "LOOKUP_FAILED",
          hash,
          found: false,
          settled: false,
          timedOut: false,
          attempts: 1,
          retryable: true,
          message: `Could not check transaction ${hash} because the Soroban RPC lookup failed. Retry mindvault_tx_status with this hash.`,
        },
        null,
        2,
      );
    }
  }
  const res = await sorobanRpcFetch(
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "getTransaction",
        params: { hash },
      }),
    },
    "POST soroban getTransaction",
  );
  if (!res.ok)
    throwHttpError({
      operation: `Soroban RPC error: ${res.status}`,
      source: "soroban",
      status: res.status,
      data: await res.text().catch(() => null),
    });
  const data: any = await res.json();
  if (data.error)
    throw mcpError(
      mapRegistryError({
        operation: "RPC error",
        message: JSON.stringify(data.error),
        source: "soroban",
      }),
    );
  const tx = data.result;
  if (tx.status === "NOT_FOUND") {
    return JSON.stringify(
      {
        status: "NOT_FOUND",
        hash,
        message:
          "Transaction not found on the configured Soroban RPC. It may be unconfirmed, on a different network, or outside the RPC's retention window.",
        oldestLedger: tx.oldestLedger,
        latestLedger: tx.latestLedger,
      },
      null,
      2,
    );
  }
  return JSON.stringify(
    {
      status: tx.status,
      hash,
      ledger: tx.ledger,
      ledgerCloseTime: tx.createdAt ? new Date(tx.createdAt * 1000).toISOString() : null,
      applicationOrder: tx.applicationOrder,
      feeBump: tx.feeBump,
      envelopeXdr: tx.envelopeXdr,
      resultXdr: tx.resultXdr,
      resultMetaXdr: tx.resultMetaXdr,
    },
    null,
    2,
  );
}

/**
 * One `getTransaction` round trip shaped for settlement polling (#888). The
 * non-terminal statuses (`NOT_FOUND`, `IN_PROGRESS`, `UNKNOWN`) come back as-is
 * so the poller can decide when a wait window is exhausted.
 */
async function fetchTransactionLookup(txHash: string): Promise<TransactionLookup> {
  const res = await sorobanRpcFetch(
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "getTransaction",
        params: { hash: txHash },
      }),
    },
    "POST soroban getTransaction",
  );
  if (!res.ok)
    throwHttpError({
      operation: `Soroban RPC error: ${res.status}`,
      source: "soroban",
      status: res.status,
      data: await res.text().catch(() => null),
    });
  const data: any = await res.json();
  if (data.error)
    throw mcpError(
      mapRegistryError({
        operation: "RPC error",
        message: JSON.stringify(data.error),
        source: "soroban",
      }),
    );
  const tx = data.result;
  const status = typeof tx?.status === "string" ? tx.status : "UNKNOWN";
  return {
    hash: txHash,
    found: status !== "NOT_FOUND",
    status,
    ledger: typeof tx?.ledger === "number" ? tx.ledger : null,
    ledgerCloseTime:
      typeof tx?.createdAt === "number" ? new Date(tx.createdAt * 1000).toISOString() : null,
  };
}

// ── Tool handlers ─────────────────────────────────────────────────────────────

function hasPublicErrorDetail(data: unknown): boolean {
  if (typeof data === "string") return data.trim().length > 0;
  if (!data || typeof data !== "object") return false;
  const obj = data as Record<string, unknown>;
  return ["error", "message", "detail", "reason"].some((key) => {
    const value = obj[key];
    return typeof value === "string" && value.trim().length > 0;
  });
}

function sponsoredAccountErrorData(status: number, data: unknown): unknown {
  if (status >= 500 && !hasPublicErrorDetail(data)) {
    return { message: "internal service error" };
  }
  return data;
}

/**
 * Stellar key derivation for the wallet integrity checks, loaded on demand.
 *
 * The SDK import is deferred — as `mindvault_import_wallet` already does — so
 * the full Stellar SDK stays off the server's startup path.
 */
async function stellarDerivePublicKey(): Promise<DerivePublicKey> {
  const { Keypair } = await import("@stellar/stellar-sdk");
  return (secretKey: string) => Keypair.fromSecret(secretKey).publicKey();
}

async function setupWallet(profileArg?: string): Promise<ToolOutcome> {
  assertWalletVaultReady();
  const target = resolveProfileName(profileArg);
  const operation = "mindvault_setup_wallet failed to create wallet";

  let res: Awaited<ReturnType<typeof jsonFetch>>;
  try {
    res = await jsonFetch(`${SPONSORED_ACCOUNT_URL}${SPONSORED_CREATE_PATH}`, { method: "POST" });
  } catch (err) {
    const mapped = mappedErrorOf(err);
    if (!mapped) throw err;
    throw mcpError(
      mapSponsoredTransportFailure({ operation, serviceUrl: SPONSORED_ACCOUNT_URL, mapped }),
    );
  }

  if (!res.ok) {
    throw mcpError(
      mapSponsoredHttpFailure({
        operation,
        serviceUrl: SPONSORED_ACCOUNT_URL,
        status: res.status,
        data: res.data,
        headers: res.headers,
      }),
    );
  }
  // A 200 is not proof the service completed: a half-finished creation can
  // answer with an address whose secret is missing or belongs to a different
  // account. Persisting that gives the agent a funded address it cannot sign
  // for, which every later tool then reports as a healthy wallet (#839).
  const integrity = checkWalletIntegrity(res.data ?? {}, await stellarDerivePublicKey());
  if (!integrity.ok) {
    throw sponsoredWalletIntegrityError(integrity, sanitizeServiceUrl(SPONSORED_ACCOUNT_URL));
  }

  activeProfileName = target;
  activeProfile().wallet = { publicKey: integrity.publicKey, secretKey: integrity.secretKey };
  const persisted = saveState();
  const text = [
    `Wallet created.`,
    `Profile: ${target}`,
    `Address: ${integrity.publicKey}`,
    persisted
      ? `Wallet persisted to ${STATE_FILE} (mode 0600).`
      : `⚠ Wallet held in memory only — writing ${STATE_FILE} failed, so it is lost when this server stops. ` +
        `Back it up now with mindvault_backup_state, then fix the state directory's permissions.`,
  ].join("\n");
  return {
    text,
    structured: { profile: target, address: integrity.publicKey, persisted },
  };
}

async function repairSponsoredAccount(secretKey: string, profileArg?: string): Promise<string> {
  assertWalletVaultReady();
  const target = resolveProfileName(profileArg);
  const { Keypair } = await import("@stellar/stellar-sdk");
  const publicKey = Keypair.fromSecret(secretKey).publicKey();
  const details = await getBalanceDetails(publicKey);

  if (details.status === "missing") {
    throw new Error(
      `Sponsored-account repair stopped: ${publicKey} does not exist on the configured Stellar network. Retry mindvault_setup_wallet; no local key was changed.`,
    );
  }

  activeProfileName = target;
  activeProfile().wallet = { publicKey, secretKey };
  const persisted = saveState();
  return JSON.stringify(
    {
      status: "repaired",
      profile: target,
      address: publicKey,
      accountStatus: details.status,
      xlmBalance: details.xlmBalance,
      usdcBalance: details.usdcBalance,
      persisted,
      message: !persisted
        ? "Wallet key restored in memory, but persisting to disk failed; back up state with mindvault_backup_state."
        : details.status === "no-trustline"
          ? "Wallet key restored, but the sponsored account still needs a USDC trustline."
          : "Wallet key restored after confirming the sponsored account on Horizon.",
    },
    null,
    2,
  );
}

async function walletInfoOutcome(): Promise<ToolOutcome> {
  const wallet = requireWallet();
  const details = await getBalanceDetails(wallet.publicKey);
  const publisherRegistered = !!currentApiKey();

  // A stored keypair can name an address this agent cannot sign for — a
  // half-completed sponsored creation, a hand-edited state file, a restored
  // backup from another profile. The balance below is real either way, so say
  // plainly when it is not spendable rather than letting it read as funds (#839).
  const integrity = checkWalletIntegrity(wallet, await stellarDerivePublicKey());
  const ownsAddress = integrity.ok;

  const lines = [
    `Profile: ${activeProfileName}`,
    `Address: ${wallet.publicKey}`,
    `XLM Balance: ${details.xlmBalance}`,
    `XLM Reserved: ${details.xlmReserve} (base + subentries)`,
    `XLM Available: ${details.xlmAvailable}`,
    `USDC Balance: ${details.usdcBalance}`,
    `USDC Status: ${details.status}`,
    `Publisher registered: ${publisherRegistered ? "yes" : "no"}`,
  ];

  if (!ownsAddress) {
    lines.push(`⚠ Keystore: ${unownedWalletNote(integrity)}`);
  }

  if (details.message) {
    lines.push(`Note: ${details.message}`);
  }

  return {
    text: lines.join("\n"),
    structured: {
      profile: activeProfileName,
      address: wallet.publicKey,
      xlmBalance: details.xlmBalance,
      xlmReserve: details.xlmReserve,
      xlmAvailable: details.xlmAvailable,
      usdcBalance: details.usdcBalance,
      usdcStatus: details.status,
      publisherRegistered,
      /** False when the stored secret does not derive this address (#839). */
      ownsAddress,
      note: details.message ?? null,
    },
  };
}

export async function walletInfo(): Promise<string> {
  return outcomeText(await walletInfoOutcome());
}

// ── Wallet balances (#889) ───────────────────────────────────────────────────

const STELLAR_PUBLIC_KEY_PATTERN = /^G[A-Z2-7]{55}$/;

interface WalletBalanceRow {
  profile?: string;
  active?: boolean;
  publisherRegistered?: boolean;
  ownsAddress?: boolean;
  address: string;
  details: BalanceDetails | null;
  note: string | null;
}

async function loadBalanceRow(input: {
  address: string;
  profile?: string;
  active?: boolean;
  publisherRegistered?: boolean;
}): Promise<WalletBalanceRow> {
  if (!input.address || !STELLAR_PUBLIC_KEY_PATTERN.test(input.address)) {
    return {
      ...input,
      address: input.address,
      details: null,
      note: "Address does not look like a Stellar public key (G…, 56 chars).",
    };
  }
  try {
    return {
      ...input,
      address: input.address,
      details: await getBalanceDetails(input.address),
      note: null,
    };
  } catch (err) {
    return {
      ...input,
      address: input.address,
      details: null,
      note: `Balance lookup failed: ${safeErrorMessage(err)}`,
    };
  }
}

function trimDecimalZeros(value: string): string {
  if (!value.includes(".")) return value;
  return value.replace(/0+$/, "").replace(/\.$/, "");
}

function sumBalances(values: string[]): string {
  const total = values.reduce((sum, value) => sum + (parseFloat(value) || 0), 0);
  return trimDecimalZeros(total.toFixed(7));
}

function balanceRowStructured(row: WalletBalanceRow): Record<string, unknown> {
  return {
    profile: row.profile ?? null,
    address: row.address,
    network: STELLAR_NETWORK,
    active: row.active ?? null,
    publisherRegistered: row.publisherRegistered ?? null,
    xlmBalance: row.details?.xlmBalance ?? null,
    xlmReserve: row.details?.xlmReserve ?? null,
    xlmAvailable: row.details?.xlmAvailable ?? null,
    usdcBalance: row.details?.usdcBalance ?? null,
    usdcStatus: row.details?.status ?? null,
    note: row.note,
  };
}

const MAX_PENDING_SPEND_PRICE_LOOKUPS = 25;

async function estimatePendingSpend(profile: string): Promise<{
  amountUsdc: string | null;
  attemptCount: number;
  pricedAttemptCount: number;
}> {
  const attempts = listPendingPurchaseAttempts(profile);
  if (attempts.length === 0) {
    return { amountUsdc: "0", attemptCount: 0, pricedAttemptCount: 0 };
  }

  const considered = attempts.slice(0, MAX_PENDING_SPEND_PRICE_LOOKUPS);
  const resourceIds = [...new Set(considered.map((attempt) => attempt.resourceId))];
  const prices = new Map<string, bigint | null>();
  await Promise.all(
    resourceIds.map(async (resourceId) => {
      try {
        const response = await jsonFetch(
          `${BASE_URL}/resources/${encodeURIComponent(resourceId)}/meta`,
        );
        const price = response.ok ? response.data?.price : null;
        prices.set(resourceId, typeof price === "string" ? toStroops(price) : null);
      } catch {
        prices.set(resourceId, null);
      }
    }),
  );

  let totalStroops = 0n;
  let pricedAttemptCount = 0;
  for (const attempt of considered) {
    const price = prices.get(attempt.resourceId);
    if (price === null || price === undefined) continue;
    totalStroops += price;
    pricedAttemptCount += 1;
  }

  const complete = attempts.length === considered.length && pricedAttemptCount === attempts.length;
  return {
    amountUsdc: complete ? stroopsToUsdc(totalStroops) : null,
    attemptCount: attempts.length,
    pricedAttemptCount,
  };
}

/**
 * Balances for every agent wallet plus the platform wallet (from
 * PLATFORM_WALLET_ADDRESS, when configured). One wallet failing to load does
 * not fail the tool: its row carries a note and the rest of the list stands.
 */
async function walletBalancesOutcome(): Promise<ToolOutcome> {
  const agentNames = Object.entries(profiles)
    .filter(([, profile]) => !!profile.wallet?.publicKey)
    .map(([name]) => name)
    .sort();

  const derivePublicKey = agentNames.length > 0 ? await stellarDerivePublicKey() : null;

  const agents = await Promise.all(
    agentNames.map(async (name) => {
      const wallet = profiles[name].wallet;
      const integrity =
        wallet && derivePublicKey ? checkWalletIntegrity(wallet, derivePublicKey) : null;
      const row = await loadBalanceRow({
        address: wallet?.publicKey ?? "",
        profile: name,
        active: name === activeProfileName,
        publisherRegistered: profiles[name].apiKey != null,
      });
      if (integrity && !integrity.ok) {
        const ownershipNote = unownedWalletNote(integrity);
        row.ownsAddress = false;
        row.note = row.note ? `${row.note} ${ownershipNote}` : ownershipNote;
      } else if (integrity?.ok) {
        row.ownsAddress = true;
      }
      return row;
    }),
  );

  const platformAddress = PLATFORM_WALLET_ADDRESS?.trim() || null;
  const platform = platformAddress ? await loadBalanceRow({ address: platformAddress }) : null;
  const spendEstimate = await estimatePendingSpend(activeProfileName);
  const activeWallet = agents.find((row) => row.profile === activeProfileName);
  const activeSpendableUsdc =
    activeWallet?.ownsAddress === false ? null : (activeWallet?.details?.usdcBalance ?? null);
  const configuredAutoPayCeilingUsdc =
    process.env.MINDVAULT_MAX_AUTO_PAY_USDC?.trim() || DEFAULT_MAX_AUTO_PAY_USDC;

  // Exclude unowned keystore addresses from spendable totals so a stale funded
  // address from a half-completed sponsored creation never reads as available (#218).
  const spendableRows = [
    ...agents.filter((row) => row.ownsAddress !== false),
    ...(platform ? [platform] : []),
  ];
  const usdcTotal = sumBalances(
    spendableRows.filter((row) => row.details?.usdcBalance).map((row) => row.details!.usdcBalance),
  );
  const xlmTotal = sumBalances(
    spendableRows.filter((row) => row.details?.xlmBalance).map((row) => row.details!.xlmBalance),
  );

  const lines: Array<string | null> = ["Wallet balances", `Horizon: ${HORIZON_URL}`];

  if (platform) {
    const d = platform.details;
    lines.push(
      `Platform (PLATFORM_WALLET_ADDRESS): ${platform.address}`,
      d
        ? `  XLM ${d.xlmBalance} (available ${d.xlmAvailable}) · USDC ${d.usdcBalance} (${d.status})`
        : `  ${platform.note ?? "unavailable"}`,
    );
  } else {
    lines.push("Platform wallet: not configured (set PLATFORM_WALLET_ADDRESS).");
  }

  lines.push(
    agents.length > 0 ? `Agent wallets (${agents.length}):` : "Agent wallets: none configured.",
  );
  for (const row of agents) {
    const active = row.active ? " [active]" : "";
    if (row.details) {
      lines.push(
        `  - ${row.profile}${active}: ${row.address}`,
        `      XLM ${row.details.xlmBalance} (available ${row.details.xlmAvailable}) · USDC ${row.details.usdcBalance} (${row.details.status})`,
        row.note ? `      Note: ${row.note}` : null,
      );
    } else {
      lines.push(`  - ${row.profile}${active}: ${row.address} — ${row.note ?? "unavailable"}`);
    }
  }
  lines.push(`Totals (unique wallets): USDC ${usdcTotal} · XLM ${xlmTotal}`);
  lines.push(
    `Spend summary (${activeProfileName}, ${STELLAR_NETWORK}, USDC): balance ${activeSpendableUsdc ?? "unavailable"}; estimated pending spend ${spendEstimate.amountUsdc ?? "unavailable"}; automatic payment ceiling ${configuredAutoPayCeilingUsdc}.`,
  );
  if (spendEstimate.attemptCount > 0) {
    lines.push(
      `Pending spend is an estimate from current listing prices (${spendEstimate.pricedAttemptCount}/${spendEstimate.attemptCount} purchase attempts priced); an incomplete estimate is unavailable rather than understated.`,
    );
  }
  lines.push(
    "Publisher payout target on the server is PAY_TO; this list mirrors the agent wallets and PLATFORM_WALLET_ADDRESS.",
  );

  return {
    text: lines.filter((line) => line !== null).join("\n"),
    structured: {
      source: "horizon",
      requestedAt: new Date().toISOString(),
      platform: platform
        ? {
            configured: true,
            ...balanceRowStructured(platform),
          }
        : null,
      agents: agents.map((row) => balanceRowStructured(row)),
      count: agents.length,
      statistics: { network: STELLAR_NETWORK, totalUsdc: usdcTotal, totalXlm: xlmTotal },
      spendSummary: {
        profile: activeProfileName,
        network: STELLAR_NETWORK,
        asset: "USDC",
        currentBalanceUsdc: activeSpendableUsdc,
        estimatedPendingSpendUsdc: spendEstimate.amountUsdc,
        pendingPurchaseCount: spendEstimate.attemptCount,
        pricedPendingPurchaseCount: spendEstimate.pricedAttemptCount,
        configuredAutoPayCeilingUsdc,
        estimateBasis: "current public resource prices for pending idempotent purchase attempts",
      },
      message:
        agents.length > 0
          ? `Listed ${agents.length} agent wallet(s).`
          : "No agent wallets configured.",
    },
  };
}

// ── Portfolio health & XLM reserve runway monitor (#434) ─────────────────────

async function fetchHorizonAccountForPortfolio(
  publicKey: string,
): Promise<HorizonAccountLookupResult> {
  const res = await withRetry(
    () =>
      fetchWithTimeout(
        httpFetch,
        `${HORIZON_URL}/accounts/${encodeURIComponent(publicKey)}`,
        { headers: { "User-Agent": USER_AGENT, ...correlationHeaders() } },
        "horizon",
        TIMEOUTS.horizon,
      ),
    httpRetryOptions("GET horizon /accounts (portfolio health)"),
  );

  if (res.status === 404) {
    return { exists: false };
  }

  if (!res.ok) {
    throwHttpError({
      operation: `Horizon error ${res.status}`,
      source: "horizon",
      status: res.status,
      data: await res.text().catch(() => null),
    });
  }

  const account = (await res.json()) as HorizonAccountRecord;
  return { exists: true, account };
}

async function portfolioHealthOutcome(args: {
  minSpendableXlm?: string;
  minUsdcBalance?: string;
  maxConcurrency?: number;
  profiles?: string[];
}): Promise<ToolOutcome> {
  const usdcIssuer = getNetworkPreset(STELLAR_NETWORK).usdcClassicIssuer;
  const report = await evaluatePortfolioHealth({
    profiles,
    activeProfile: activeProfileName,
    network: STELLAR_NETWORK,
    horizonUrl: HORIZON_URL,
    usdcIssuer,
    filterProfiles: args.profiles,
    minSpendableXlm: args.minSpendableXlm,
    minUsdcBalance: args.minUsdcBalance,
    maxConcurrency: args.maxConcurrency,
    fetchAccount: fetchHorizonAccountForPortfolio,
  });

  return {
    text: formatPortfolioHealthReport(report),
    structured: report as unknown as Record<string, unknown>,
  };
}

export async function portfolioHealth(
  args: {
    minSpendableXlm?: string;
    minUsdcBalance?: string;
    maxConcurrency?: number;
    profiles?: string[];
  } = {},
): Promise<string> {
  return outcomeText(await portfolioHealthOutcome(args));
}

// ── Server endpoints (#890) ──────────────────────────────────────────────────

const HTTP_METHOD_ORDER = ["get", "post", "put", "patch", "delete"];

function methodIndex(method: string): number {
  const index = HTTP_METHOD_ORDER.indexOf(method);
  return index === -1 ? HTTP_METHOD_ORDER.length : index;
}

/**
 * Surface the MindVault HTTP API's endpoints from its published OpenAPI spec
 * (`${BASE_URL}/openapi.json`), so an agent can discover what the server
 * exposes without guessing paths. Read-only and network-only.
 */
async function serverEndpointsOutcome(): Promise<ToolOutcome> {
  const res = await jsonFetch(`${BASE_URL}/openapi.json`);
  if (!res.ok)
    throwHttpError({
      operation: "OpenAPI spec fetch failed",
      source: "api",
      status: res.status,
      data: res.data,
    });
  const spec =
    res.data && typeof res.data === "object" && !Array.isArray(res.data)
      ? (res.data as Record<string, any>)
      : null;
  const paths =
    spec?.paths && typeof spec.paths === "object" ? (spec.paths as Record<string, any>) : {};

  const operations: Array<{
    method: string;
    path: string;
    operationId: string | null;
    tags: string[];
    summary: string | null;
  }> = [];
  for (const [path, item] of Object.entries(paths)) {
    if (!item || typeof item !== "object") continue;
    for (const [method, op] of Object.entries(item as Record<string, unknown>)) {
      if (typeof op !== "object" || op === null) continue;
      const operation = op as Record<string, unknown>;
      operations.push({
        method: method.toUpperCase(),
        path,
        operationId: typeof operation.operationId === "string" ? operation.operationId : null,
        tags: Array.isArray(operation.tags)
          ? (operation.tags as unknown[]).filter((tag): tag is string => typeof tag === "string")
          : [],
        summary: typeof operation.summary === "string" ? operation.summary : null,
      });
    }
  }
  operations.sort(
    (a, b) =>
      a.path.localeCompare(b.path) ||
      methodIndex(a.method.toLowerCase()) - methodIndex(b.method.toLowerCase()),
  );

  const info =
    spec && typeof spec.info === "object" ? (spec.info as Record<string, unknown>) : null;
  const serverName = info && typeof info.title === "string" ? info.title : null;
  const openapiVersion =
    typeof spec?.openapi === "string"
      ? spec.openapi
      : typeof spec?.swagger === "string"
        ? spec.swagger
        : null;

  const uniquePaths = [...new Set(operations.map((op) => op.path))].sort((a, b) =>
    a.localeCompare(b),
  );

  return {
    text: [
      "Server endpoints",
      `Base URL: ${BASE_URL}`,
      `Source: OpenAPI spec (${openapiVersion ?? "unknown"})${serverName ? ` — ${serverName}` : ""}`,
      `Endpoints: ${operations.length}`,
      ...operations.map((op) => {
        const id = op.operationId ? ` (${op.operationId})` : "";
        const summary = op.summary ? ` — ${op.summary}` : "";
        const tags = op.tags.length > 0 ? ` [${op.tags.join(", ")}]` : "";
        return `  ${op.method.padEnd(6)} ${op.path}${tags}${id}${summary}`;
      }),
      operations.length === 0 ? "No parseable operations found in the published spec." : null,
      "Reflects the deployment configured by MINDVAULT_URL; for discovery only.",
    ]
      .filter((line): line is string => line !== null)
      .join("\n"),
    structured: {
      source: "openapi",
      baseUrl: BASE_URL,
      openapi: openapiVersion,
      server: info,
      endpointCount: operations.length,
      operations,
      paths: uniquePaths,
      message:
        operations.length > 0
          ? `Discovered ${operations.length} endpoint(s) across ${uniquePaths.length} path(s) from ${BASE_URL}/openapi.json.`
          : "No operations could be parsed from the published OpenAPI spec.",
    },
  };
}

/** Switch the active profile, creating it if new. */
/**
 * Seal and forget the wallet secrets in memory (#418). The sealed form is
 * written first; if that write throws, the vault stays unlocked.
 */
function walletLockOutcome(): ToolOutcome {
  if (!walletStore) {
    return "The wallet vault is already locked, or no passphrase is set. Set MINDVAULT_WALLET_PASSPHRASE or call mindvault_wallet_unlock first.";
  }
  const sealedProfiles = profilesForDisk(profiles, walletStore);
  persistStateWithMigrationBackup({
    version: STATE_VERSION,
    activeProfile: activeProfileName,
    profiles: sealedProfiles,
  });
  profiles = sealedProfiles;
  walletStore = null;
  return "Wallet vault locked. Wallet secrets are sealed on disk and cleared from memory.";
}

/**
 * Decrypt the sealed wallets with `passphrase`, or MINDVAULT_WALLET_PASSPHRASE
 * when none is given. A wrong passphrase returns WALLET_UNLOCK_FAILED and
 * changes nothing in memory or on disk.
 */
function walletUnlockOutcome(passphraseArg?: string): ToolOutcome {
  const passphrase = passphraseArg ?? envWalletPassphrase();
  if (!passphrase) throw new WalletPassphraseRequiredError();
  const store = createPassphraseSecretStore(passphrase);
  try {
    profiles = unlockProfiles(profiles, store);
  } catch (err) {
    if (err instanceof WalletUnlockError) {
      return { text: err.message, structured: { code: "WALLET_UNLOCK_FAILED" } };
    }
    throw err;
  }
  walletStore = store;
  // Persisting now converts any legacy plaintext wallet to the sealed form.
  saveState();
  return "Wallet vault unlocked.";
}

function useProfileOutcome(nameArg: string): ToolOutcome {
  if (!isValidProfileName(nameArg)) {
    throw new Error(
      `Invalid profile name. Use 1–64 characters from letters, digits, dot, dash, or underscore.`,
    );
  }
  activeProfileName = nameArg;
  const profile = activeProfile();
  saveState();
  if (profile.wallet) {
    return {
      text: [
        `Active profile: ${nameArg}`,
        `Address: ${profile.wallet.publicKey}`,
        `Publisher registered: ${profile.apiKey ? "yes" : "no"}`,
      ].join("\n"),
      structured: {
        profile: nameArg,
        address: profile.wallet.publicKey,
        publisherRegistered: !!profile.apiKey,
      },
    };
  }
  return {
    text: `Active profile: ${nameArg}\nNo wallet in this profile yet. Run mindvault_setup_wallet to create one.`,
    structured: { profile: nameArg, address: null, publisherRegistered: null },
  };
}

export function useProfile(nameArg: string): string {
  return outcomeText(useProfileOutcome(nameArg));
}

export function switchNetworkProfile(name: string, network: "testnet" | "mainnet"): string {
  if (!isValidProfileName(name)) throw new Error("Invalid profile name.");
  activeProfileName = name;
  activeProfile().network = network;
  applyNetworkConfig(network);
  saveState();
  const verification = verifyInstall({ ...process.env, STELLAR_NETWORK: network });
  return JSON.stringify(
    { profile: name, network, verification: { ok: verification.ok, checks: verification.checks } },
    null,
    2,
  );
}

/** List every named profile, marking the active one. Secrets are never shown. */
function listProfilesOutcome(): ToolOutcome {
  const names = Object.keys(profiles).sort();
  const structured = {
    active: activeProfileName,
    profiles: names.map((name) => ({
      name,
      address: profiles[name].wallet?.publicKey ?? profiles[name].sealedWallet?.publicKey ?? null,
      publisherRegistered: !!profiles[name].apiKey,
      active: name === activeProfileName,
    })),
  };
  if (names.length === 0) {
    return {
      text: `No profiles yet. Run mindvault_setup_wallet to create one (default profile: "${DEFAULT_PROFILE}").`,
      structured,
    };
  }
  const lines = names.map((name) => {
    const profile = profiles[name];
    const marker = name === activeProfileName ? "*" : " ";
    const address = profile.wallet ? profile.wallet.publicKey : "(no wallet)";
    const registered = profile.apiKey ? ", registered" : "";
    return `${marker} ${name} — ${address}${registered}`;
  });
  return { text: [`Profiles (* = active):`, ...lines].join("\n"), structured };
}

export function listProfiles(): string {
  return outcomeText(listProfilesOutcome());
}

/**
 * Whether a failed catalog read should fall back to the offline snapshot (#837).
 *
 * The cache exists for one situation: the catalog could not answer. A transport
 * failure is that situation, and so is a transient server or throttling status
 * once the retry layer has exhausted its attempts — `jsonFetch` already replays
 * idempotent GETs on 408/425/429/5xx, so reaching this point means the gateway
 * stayed broken.
 *
 * Everything else is the service answering, and answering about *this request*:
 * a 400 on a malformed filter, a 404, a 401. Serving a snapshot for those hides
 * a fixable client error behind stale data labelled "API unreachable", and the
 * agent repeats the bad request against a cache that will never reflect it. So
 * those propagate.
 */
function catalogFallbackFor(err: unknown): CatalogFallbackReason | null {
  const mapped = mappedErrorOf(err);
  if (!mapped) return { kind: "unreachable" };
  if (mapped.status === undefined) {
    // Transport-level: classified as network or timeout, never a status.
    return mapped.category === "network" || mapped.category === "timeout"
      ? { kind: "unreachable" }
      : null;
  }
  return isRetryableStatus(mapped.status) ? { kind: "status", status: mapped.status } : null;
}

// Snapshots are isolated per profile, network id, registry contract and API
// origin, so a profile or network switch cannot surface another context's data (#85).
setCatalogCacheScopeProvider(() =>
  buildCatalogCacheScope({
    profile: activeProfileName,
    networkId: String(NETWORK),
    contractId: REGISTRY_CONTRACT_ID,
    apiUrl: BASE_URL,
  }),
);

/** Resolve a failed catalog read to a snapshot, or rethrow when it must surface. */
function catalogSnapshotFor(err: unknown): { resources: unknown[]; notice: string } | null {
  const reason = catalogFallbackFor(err);
  if (!reason) return null;
  const snapshot = getCatalogSnapshot();
  if (!snapshot) return null;
  return {
    resources: snapshot.resources,
    notice: catalogCacheLabel(snapshot.savedAtMs, Date.now(), reason),
  };
}

/**
 * Revalidate a catalog GET under bounded retry/backoff and fall back to the
 * offline snapshot only after retries are exhausted on a retryable gateway or
 * transport failure (#220, #837).
 */
async function fetchCatalogWithRevalidation(
  url: string,
  operation: string,
  bypassCache: boolean,
): Promise<{ raw: any[]; notice: string | null }> {
  const result = await revalidateCatalogCache({
    fetcher: () => rawJsonFetchOnce(url),
    policy: RETRY_POLICY,
    label: `GET ${new URL(url).pathname}`,
    onRetry: logRetry,
  });

  if (result.revalidated) {
    return {
      raw: result.resources,
      notice: withBypassNotice(cacheStalenessNotice(result.response.headers), bypassCache),
    };
  }

  if (result.error !== undefined) {
    const source = sourceForUrl(url);
    const err = mcpError(
      mapTransportError({ operation: SERVICE_OPERATION[source], source, error: result.error }),
    );
    const fallback = bypassCache ? null : catalogSnapshotFor(err);
    if (!fallback) throw err;
    return {
      raw: Array.isArray(fallback.resources) ? (fallback.resources as any[]) : [],
      notice: fallback.notice,
    };
  }

  const res = result.response!;
  const err = mcpError(
    mapHttpError({ operation, source: "api", status: res.status, data: res.data }),
  );
  if (!bypassCache && result.snapshot && result.reason) {
    return {
      raw: Array.isArray(result.snapshot.resources) ? (result.snapshot.resources as any[]) : [],
      notice: catalogCacheLabel(result.snapshot.savedAtMs, Date.now(), result.reason),
    };
  }
  throw err;
}

async function browseOutcome(
  filters: CatalogFilters = {},
  bypassCache = false,
): Promise<ToolOutcome> {
  const resumed = applyCatalogCursor(filters, NETWORK);
  if (!resumed.ok) return resumed.error;
  filters = resumed.filters;
  const qs = buildCatalogQueryString(filters);
  const url = qs ? `${BASE_URL}/resources?${qs}` : `${BASE_URL}/resources`;
  const { raw, notice } = await fetchCatalogWithRevalidation(url, "Browse failed", bypassCache);
  const items: any[] = applyCatalogSort(applyClientCatalogFilters(raw, filters), filters.sort);
  const body =
    items.length === 0
      ? filters.query ||
        filters.minPrice ||
        filters.maxPrice ||
        filters.verificationStatus ||
        filters.resourceType ||
        filters.owner ||
        filters.tags?.length ||
        filters.listed !== undefined
        ? `No resources match ${describeCatalogFilters(filters)}.`
        : "No resources listed yet."
      : items.map(formatResource).join("\n\n");
  return attachNextCatalogCursor(
    catalogOutcome(items, body, notice),
    items.length > 0 ? nextCatalogCursor(filters, raw.length, NETWORK) : null,
  );
}

export async function browse(filters: CatalogFilters = {}): Promise<string> {
  return outcomeText(await browseOutcome(filters));
}

async function searchOutcome(
  filtersOrQuery: string | CatalogFilters,
  bypassCache = false,
): Promise<ToolOutcome> {
  const filters: CatalogFilters =
    typeof filtersOrQuery === "string" ? { query: filtersOrQuery } : filtersOrQuery;

  const hasCriteria = Boolean(
    filters.query?.trim() ||
    filters.minPrice ||
    filters.maxPrice ||
    filters.verificationStatus ||
    filters.resourceType ||
    filters.owner ||
    filters.sort ||
    filters.limit !== undefined ||
    filters.offset !== undefined ||
    (filters.tags && filters.tags.length > 0) ||
    filters.listed !== undefined,
  );
  if (!hasCriteria) {
    return catalogOutcome([], "Provide a search query or at least one catalog filter.", null);
  }

  const qs = buildCatalogQueryString(filters);
  const url = qs ? `${BASE_URL}/resources?${qs}` : `${BASE_URL}/resources`;
  const { raw, notice } = await fetchCatalogWithRevalidation(url, "Search failed", bypassCache);

  // Client-side keyword / tags / listed / skipped for unit-test compatibility
  // and parity with fields the public catalog schema does not accept.
  const items = applyCatalogSort(applyClientCatalogFilters(raw, filters), filters.sort);

  if (items.length === 0) {
    return catalogOutcome([], `No resources match ${describeCatalogFilters(filters)}.`, notice);
  }
  return catalogOutcome(items, items.map(formatResource).join("\n\n"), notice);
}

export async function search(filtersOrQuery: string | CatalogFilters): Promise<string> {
  return outcomeText(await searchOutcome(filtersOrQuery));
}

/**
 * Fetch one resource's public metadata, recording a snapshot on success and
 * falling back to the last snapshot on transport failure (#556). A
 * reachable-but-error response is surfaced verbatim — the cache only covers the
 * unreachable case.
 */
async function previewData(
  resourceId: string,
  bypassCache = false,
): Promise<{ r: any; label: string | null }> {
  try {
    const res = await jsonFetch(`${BASE_URL}/resources/${resourceId}/meta`);
    if (!res.ok)
      throwHttpError({
        operation: "Preview failed",
        source: "api",
        status: res.status,
        data: res.data,
      });
    recordPreviewSnapshot(resourceId, res.data);
    return { r: res.data, label: null };
  } catch (err) {
    // Same rule as browse/search: a snapshot answers for a catalog that could
    // not answer, never for a 404 on an id the agent got wrong (#837).
    const reason = bypassCache ? null : catalogFallbackFor(err);
    const snap = reason ? getPreviewSnapshot(resourceId) : null;
    if (!snap || !reason) throw err;
    return { r: snap.meta as any, label: catalogCacheLabel(snap.savedAtMs, Date.now(), reason) };
  }
}

export async function preview(resourceId: string, bypassCache = false): Promise<string> {
  const { r, label } = await previewData(resourceId, bypassCache);
  // Publisher-supplied title/description are unbounded at the source, so cap
  // them before serializing rather than truncating the JSON afterwards (#582).
  const out: Record<string, unknown> = applyPreviewLimits({
    id: r.id,
    title: r.title,
    description: r.description,
    price: `$${r.price} USDC`,
    type: r.resourceType,
    verificationStatus: r.verificationStatus,
    accessUrl: r.accessUrl,
  });
  if (label) out.offlineCache = label;
  else if (bypassCache) out.cache = "bypassed";
  return serializePreview(out);
}

async function fetchPublishStatusData(resourceId: string): Promise<PublishStatusFetch> {
  return fetchPublishStatusPair(
    resourceId,
    () => jsonFetch(`${BASE_URL}/resources/${resourceId}/meta`),
    () => jsonFetch(`${BASE_URL}/resources/${resourceId}/verification`),
  );
}

function sleepMs(ms: number): Promise<void> {
  return cancellableSleep(ms);
}

export async function publishStatus(
  args: {
    resourceId?: string;
    wait?: unknown;
    timeoutMs?: unknown;
    intervalMs?: unknown;
  },
  onProgress?: PublishProgressReporter,
): Promise<string> {
  const resourceId = (args.resourceId ?? "").trim();
  if (!resourceId) {
    throw new Error(
      "resourceId is required. Pass the id returned by mindvault_publish (e.g. 'cm7x8y9z').",
    );
  }

  const wait = normalizeWaitFlag(args.wait);
  const timeoutMs = normalizeTimeoutMs(args.timeoutMs);
  const intervalMs = normalizeIntervalMs(args.intervalMs);

  const { data, attempts, timedOut } = await pollPublishStatus({
    resourceId,
    wait,
    timeoutMs,
    intervalMs,
    fetchStatus: fetchPublishStatusData,
    onProgress,
    sleep: sleepMs,
  });

  const snapshot = buildPublishStatusSnapshot(resourceId, data, {
    polled: wait,
    attempts,
    timedOut,
  });
  return JSON.stringify(snapshot, null, 2);
}

export async function subscribeResourceHandler(
  args: {
    resourceId?: string;
    wait?: unknown;
    timeoutMs?: unknown;
    intervalMs?: unknown;
  },
  onProgress?: ResourceProgressReporter,
  onResourceUpdated?: (uri: string) => Promise<void> | void,
): Promise<string> {
  const resourceId = (args.resourceId ?? "").trim();
  if (!resourceId) {
    throw new Error(
      "resourceId is required. Pass the id from mindvault_browse, mindvault_search, or mindvault_preview (e.g. 'cm7x8y9z').",
    );
  }

  const wait = normalizeResourceWaitFlag(args.wait);
  const timeoutMs = normalizeResourceTimeoutMs(args.timeoutMs);
  const intervalMs = normalizeResourceIntervalMs(args.intervalMs);

  const snapshot: ResourceSubscriptionSnapshot = await subscribeResource(
    {
      resourceId,
      wait,
      timeoutMs,
      intervalMs,
      sleep: sleepMs,
      onResourceUpdated,
    },
    onProgress,
  );

  return JSON.stringify(snapshot, null, 2);
}

async function register(name: string, email: string, walletAddress?: string): Promise<string> {
  const wallet = requireWallet();
  const res = await jsonFetch(`${BASE_URL}/publishers`, {
    method: "POST",
    body: JSON.stringify({ name, email, walletAddress: walletAddress ?? wallet.publicKey }),
  });
  if (!res.ok)
    throwHttpError({
      operation: "Register failed",
      source: "api",
      status: res.status,
      data: res.data,
    });
  activeProfile().apiKey = res.data.apiKey;
  saveState();
  return `Registered as publisher.\nProfile: ${activeProfileName}\nID: ${res.data.id}\nAPI key persisted to ${STATE_FILE} (not shown). Run mindvault_reset to revoke.`;
}

async function publish(
  args: {
    title: string;
    description?: string;
    price: string;
    externalUrl: string;
    dryRun?: boolean;
  },
  onProgress?: (progress: number, total?: number, message?: string) => Promise<void>,
): Promise<string> {
  if (args.dryRun) {
    // Read live /agent/status and wallet balance for the dry run (best-effort).
    // We do NOT call the paid /verify-content endpoint in a dry run.
    const live: DryRunPublishLive = {};
    try {
      const statusRes = await jsonFetch(`${BASE_URL}/agent/status`);
      if (statusRes.ok && statusRes.data?.agent?.pricePerVerification != null) {
        live.verificationFee = statusRes.data.agent.pricePerVerification;
      }
    } catch (err) {
      live.readError = safeErrorMessage(err);
    }
    const wallet = activeProfile().wallet;
    if (wallet) {
      try {
        const bal = await getBalanceDetails(wallet.publicKey);
        live.usdcBalance = bal.usdcBalance;
      } catch (err) {
        live.readError = live.readError
          ? `${live.readError}; ${safeErrorMessage(err)}`
          : safeErrorMessage(err);
      }
    }
    return JSON.stringify(
      dryRunPublish(args, NETWORK, BASE_URL, !!wallet, !!currentApiKey(), live),
      null,
      2,
    );
  }

  await requireCompatibleRegistry();
  const snapshot = captureProfileSnapshot();
  const apiKey = snapshot.apiKey ?? requireApiKey();

  await onProgress?.(1, 3, "Creating resource");
  let createRes: ApiResponse<any>;
  try {
    createRes = await jsonFetch(`${snapshot.baseUrl}/resources`, {
      method: "POST",
      headers: { "x-api-key": apiKey },
      body: JSON.stringify({
        title: args.title,
        description: args.description,
        price: args.price,
        externalUrl: args.externalUrl,
      }),
    });
  } catch (err) {
    // The server may have created the resource even though the response was lost.
    if (isAmbiguousOutcome(err)) return uncertainPublishOutcome(args.title, args.externalUrl);
    throw err;
  }
  if (!createRes.ok)
    throwHttpError({
      operation: "Publish failed",
      source: "api",
      status: createRes.status,
      data: createRes.data,
      credential: publisherCredential(snapshot.profileName),
    });
  const resource = createRes.data;

  const statusRes = await jsonFetch(`${snapshot.baseUrl}/agent/status`);
  const verificationPrice = statusRes.ok ? statusRes.data?.agent?.pricePerVerification : null;
  if (verificationPrice != null) {
    const shortMsg = await insufficientFundsMessage(
      snapshot.wallet,
      verificationPrice,
      "pay the content verification fee",
    );
    if (shortMsg) {
      return `${shortMsg}\n(Resource created with id ${resource.id}; verify it later once funded.)`;
    }
  }

  await onProgress?.(2, 3, "Verifying content");
  const paidFetch = makePaidFetch(snapshot.wallet, snapshot.network);

  const verifyRes = await paidFetch(`${snapshot.baseUrl}/verify-content`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      content: `Title: ${args.title}\nDescription: ${args.description ?? ""}\nURL: ${args.externalUrl}`,
      resourceId: resource.id,
    }),
  });
  metrics.recordPayment(verifyRes.ok);

  const verifyData = await verifyRes.json().catch(() => null);

  if (!verifyRes.ok) {
    return (
      `Resource created (id: ${resource.id}) but verification payment failed.\n` +
      `Status: ${verifyRes.status}\n${JSON.stringify(verifyData)}`
    );
  }

  const isOriginal: boolean = verifyData?.isOriginal ?? false;
  const flags: string[] = verifyData?.flags ?? [];

  if (!isOriginal) {
    return [
      `Resource created but rejected by verification.`,
      `ID: ${resource.id}`,
      `Verification: rejected ✗`,
      flags.length ? `Flags: ${flags.join("; ")}` : null,
    ]
      .filter(Boolean)
      .join("\n");
  }

  await onProgress?.(3, 3, "Registering on-chain");
  let registerRes: ApiResponse<any>;
  try {
    registerRes = await jsonFetch(`${BASE_URL}/resources/${resource.id}/register`, {
      method: "POST",
      headers: { "x-api-key": apiKey },
    });
  } catch (err) {
    if (isAmbiguousOutcome(err)) {
      return resolveRegistrationOutcome(resource.id, (id) =>
        jsonFetch(`${BASE_URL}/resources/${id}`),
      );
    }
    throw err;
  }

  const onchainStatus: string = registerRes.ok
    ? (registerRes.data.onchainStatus ?? "registered")
    : "failed";
  const onchainTxHash: string | null = registerRes.ok
    ? (registerRes.data.onchainTxHash ?? null)
    : (((registerRes.data as Record<string, any>)?.txHash as string | undefined) ?? null);

  const failureGuidance: string[] = [];
  if (!registerRes.ok) {
    const data = (registerRes.data ?? {}) as Record<string, any>;
    const retryEndpoint =
      typeof data.retryEndpoint === "string"
        ? data.retryEndpoint
        : `POST ${BASE_URL}/resources/${resource.id}/register`;
    failureGuidance.push(
      `Registration failed — the resource is still listed and purchasable.`,
      typeof data.message === "string" ? data.message : `Detail: ${data.detail ?? "unknown error"}`,
      `Retry endpoint: ${retryEndpoint} (send your x-api-key; no body re-runs server-side registration).`,
    );
    if (typeof data.txStatusUrl === "string") {
      failureGuidance.push(`Transaction status: ${data.txStatusUrl}`);
    } else if (onchainTxHash) {
      failureGuidance.push(`Check transaction ${onchainTxHash} with mindvault_tx_status.`);
    }
    if (Array.isArray(data.nextSteps)) {
      failureGuidance.push("Next steps:", ...data.nextSteps.map((s: string) => `  - ${s}`));
    }
  }

  const summary = {
    before: {
      id: null,
      title: null,
      price: null,
      accessUrl: null,
      verificationStatus: null,
      onchainStatus: null,
    },
    after: {
      id: resource.id,
      title: resource.title,
      price: resource.price,
      accessUrl: resource.accessUrl,
      verificationStatus: "approved",
      onchainStatus,
    },
    changedFields: ["id", "title", "price", "accessUrl", "verificationStatus", "onchainStatus"],
    txHash: onchainTxHash,
    failureGuidance: failureGuidance.length > 0 ? failureGuidance : null,
  };

  recordResourceHistory({
    resourceId: resource.id,
    kind: "created",
    actor: currentWallet()?.publicKey,
    value: resource.price,
    txHash: onchainTxHash,
    network: NETWORK,
  });

  return JSON.stringify(summary, null, 2);
}

/**
 * Check delivered content against the on-chain hash anchor (#429). Never
 * throws: a mismatch or a failed lookup is reported in the result, and the
 * caller still records the payment receipt.
 */
async function verifyDeliveredContent(
  resourceId: string,
  delivered: string,
  enabled: boolean,
): Promise<IntegrityCheck> {
  if (!enabled || _isMock()) {
    return buildIntegrityCheck({ delivered, expectedRaw: null, verifyIntegrity: enabled });
  }
  let anchor: string | null = null;
  let lookupError: string | null = null;
  try {
    anchor = await getAttestationHash({
      contractId: REGISTRY_CONTRACT_ID,
      rpcUrl: SOROBAN_RPC_URL,
      networkPassphrase: REGISTRY_NETWORK_PASSPHRASE,
      resourceId,
    });
  } catch (err) {
    lookupError = safeErrorMessage(err);
  }
  const check = buildIntegrityCheck({ delivered, expectedRaw: anchor, verifyIntegrity: true });
  if (lookupError !== null && check.status === "unanchored") {
    return {
      ...check,
      message: `Could not read the on-chain hash for "${resourceId}" (${lookupError}); the delivered content was not verified.`,
    };
  }
  return check;
}

export async function buy(
  resourceId: string,
  dryRun?: boolean,
  estimatedPrice?: string | null,
  onProgress?: (progress: number, total?: number, message?: string) => Promise<void>,
  maxAutoPayUsdc?: string,
  wait?: unknown,
  timeoutMs?: unknown,
  intervalMs?: unknown,
  idempotencyKey?: string,
  waitPolicy?: unknown,
  verifyIntegrity?: boolean,
): Promise<string> {
  if (dryRun) {
    const initialDryRun = dryRunBuy(
      resourceId,
      NETWORK,
      BASE_URL,
      !!activeProfile().wallet,
      estimatedPrice ?? null,
    );
    if (!initialDryRun.validation.resourceId.valid) {
      return JSON.stringify(initialDryRun, null, 2);
    }

    const meta = await jsonFetch(`${BASE_URL}/resources/${resourceId}/meta`);
    if (!meta.ok || meta.data?.price == null) {
      throw new Error(
        "Automatic payment blocked because the resource price could not be determined; no x402 payment was submitted.",
      );
    }
    const previewPrice = String(meta.data.price);
    const approvedPrice = estimatedPrice ?? previewPrice;
    assertAutoPaymentWithinCeiling({ price: approvedPrice, maxAutoPayUsdc });
    assertSpendPolicy(
      {
        resourceId,
        priceUsdc: approvedPrice,
        creator: meta.data?.creator ?? null,
        verified: isVerifiedStatus(meta.data?.verificationStatus),
      },
      { profile: activeProfileName },
    );
    return JSON.stringify(
      dryRunBuy(resourceId, NETWORK, BASE_URL, !!activeProfile().wallet, previewPrice),
      null,
      2,
    );
  }

  const snapshot = captureProfileSnapshot();

  await onProgress?.(1, 4, "Validating resource");
  const meta = await jsonFetch(`${snapshot.baseUrl}/resources/${resourceId}/meta`);
  if (!meta.ok || meta.data?.price == null) {
    throw new Error(
      "Automatic payment blocked because the resource price could not be determined; no x402 payment was submitted.",
    );
  }

  const previewPrice = String(meta.data.price);
  const approvedPrice = estimatedPrice ?? previewPrice;
  assertAutoPaymentWithinCeiling({ price: approvedPrice, maxAutoPayUsdc });
  const policyCandidate = {
    resourceId,
    creator: meta.data?.creator ?? null,
    verified: isVerifiedStatus(meta.data?.verificationStatus),
  };
  assertSpendPolicy(
    { ...policyCandidate, priceUsdc: approvedPrice },
    { profile: snapshot.profileName },
  );

  let challengePrice = previewPrice;
  try {
    const probe = await jsonFetch(`${snapshot.baseUrl}/resources/${resourceId}`);
    if (probe.status === 402 && probe.data) {
      const challenged =
        probe.data?.accepts?.price ?? probe.data?.price ?? probe.headers?.["x-price"];
      if (challenged != null) {
        challengePrice = String(challenged);
      }
    }
  } catch {
    // Ignore probe errors; paidFetch will handle payment errors
  }

  const priceCheck = recomputePaymentCeilingAfterPriceChange({
    resourceId,
    approvedPrice,
    challengedPrice: challengePrice,
    maxAutoPayUsdc,
  });
  if (priceCheck.priceChanged && priceCheck.confirmation) {
    return JSON.stringify(priceCheck.confirmation, null, 2);
  }
  // The challenge can raise the price after the first check, so judge the
  // price that will actually be signed.
  assertSpendPolicy(
    { ...policyCandidate, priceUsdc: challengePrice },
    { profile: snapshot.profileName },
  );

  const shortMsg = await insufficientFundsMessage(
    snapshot.wallet,
    challengePrice,
    `buy "${meta.data.title ?? resourceId}"`,
  );
  if (shortMsg) return shortMsg;

  const beforeState = meta.ok
    ? {
        id: meta.data.id,
        title: meta.data.title,
        price: meta.data.price,
        accessUrl: meta.data.accessUrl,
        purchased: false,
      }
    : null;

  const paidFetch = makePaidFetch(snapshot.wallet, snapshot.network);
  let res: Response;
  try {
    await onProgress?.(2, 4, "Submitting payment");
    // Same intent -> same key, so a retry after a lost response is recognised (#73).
    const purchaseKey = resolvePurchaseIdempotencyKey(
      {
        network: snapshot.network,
        payer: snapshot.wallet.publicKey,
        resourceId,
      },
      idempotencyKey,
    );
    res = await paidFetch(`${snapshot.baseUrl}/resources/${resourceId}`, {
      headers: { "Idempotency-Key": purchaseKey },
    });
  } catch (err) {
    metrics.recordPayment(false);
    throw mcpError(mapTransportError({ operation: "Buy failed", source: "x402", error: err }));
  }
  metrics.recordPayment(res.ok);
  if (!res.ok) {
    const text = await res.text();
    throwHttpError({
      operation: `Buy failed [${res.status}]`,
      source: "x402",
      status: res.status,
      data: text,
    });
  }
  const deliveredText = await res.text();
  const afterData = JSON.parse(deliveredText);
  const integrityCheck = await verifyDeliveredContent(
    resourceId,
    deliveredText,
    verifyIntegrity !== false,
  );
  if (integrityCheck.status === "mismatch") {
    const alert = `Integrity mismatch for "${resourceId}": ${integrityCheck.message} expected ${integrityCheck.expectedHash}, got ${integrityCheck.actualHash}.`;
    logger.error(`MindVault MCP: ${alert}`);
    logToolError("mindvault_buy", 0, new Error(alert), {
      resourceId,
      errorCategory: "integrity_mismatch",
    });
  }
  const txHash = afterData.txHash || null;
  const receipt =
    afterData.receipt && typeof afterData.receipt === "object" ? afterData.receipt : null;
  const amount =
    (receipt?.amount != null ? String(receipt.amount) : null) ??
    (meta.ok && meta.data?.price != null ? String(meta.data.price) : null) ??
    (afterData.price != null ? String(afterData.price) : "");
  const title =
    (typeof afterData.title === "string" && afterData.title) ||
    (meta.ok && typeof meta.data?.title === "string" ? meta.data.title : undefined);

  await onProgress?.(3, 4, "Recording purchase");
  try {
    recordPurchase({
      resourceId,
      amount,
      network: snapshot.network,
      profile: snapshot.profileName,
      txHash,
      receiptRef: receipt?.paymentId != null ? String(receipt.paymentId) : null,
      ...(title ? { title } : {}),
    });
    recordResourceHistory({
      resourceId,
      kind: "purchased",
      actor: snapshot.wallet.publicKey,
      recipient: receipt?.paidTo != null ? String(receipt.paidTo) : undefined,
      amount,
      txHash,
      network: snapshot.network,
    });
  } catch (err) {
    logger.error("MindVault MCP: failed to persist purchase receipt:", safeErrorMessage(err));
  }

  // Settlement confirmation (#888): when the caller passes wait: true we poll
  // the payment transaction until it settles or the deadline passes. The
  // progress counter continues after step 3 and stays monotonic while the
  // poller reports; without wait the counter is untouched and the summary
  // simply carries an un-polled settlement block.
  const waitForSettlement = normalizeSettlementWaitPolicy(wait, waitPolicy);
  const settleTimeoutMs = normalizeSettlementTimeoutMs(timeoutMs);
  const settleIntervalMs = normalizeSettlementIntervalMs(intervalMs);
  let settlement: SettlementSnapshot = buildSettlementSnapshot({
    txHash,
    wait: waitForSettlement,
    skipped: waitForSettlement && !txHash,
    result: null,
  });
  let settleProgressEmitted = 0;
  let settleProgressTotal = 0;

  if (waitForSettlement && txHash) {
    const settleSteps = estimateSettlementSteps(true, settleTimeoutMs, settleIntervalMs);
    settleProgressTotal = settleSteps;
    await onProgress?.(4, 4 + settleSteps, "Waiting for payment settlement");
    try {
      const result = await pollSettlement({
        txHash,
        wait: true,
        timeoutMs: settleTimeoutMs,
        intervalMs: settleIntervalMs,
        fetchTransaction: fetchTransactionLookup,
        onProgress: async (p, total, message) => {
          settleProgressEmitted = p;
          settleProgressTotal = total ?? settleSteps;
          await onProgress?.(4 + p, 4 + (total ?? settleSteps), message);
        },
        sleep: sleepMs,
      });
      settlement = buildSettlementSnapshot({
        txHash,
        wait: true,
        skipped: false,
        result,
      });
    } catch {
      settlement = {
        polled: true,
        txHash,
        status: "LOOKUP_FAILED",
        settled: false,
        success: false,
        timedOut: false,
        attempts: 1,
        skipped: false,
        retryable: true,
        message: `Payment was submitted, but its status could not be checked. Retry mindvault_tx_status with transaction hash ${txHash}.`,
      };
    }
  }

  const summary = {
    before: beforeState,
    after: {
      ...afterData,
      purchased: true,
    },
    changedFields: beforeState ? ["purchased"] : ["id", "title", "price", "accessUrl", "purchased"],
    txHash,
    settlement,
    integrityCheck,
  };

  await onProgress?.(4 + settleProgressEmitted, 4 + settleProgressTotal, "Done");

  return JSON.stringify(summary, null, 2);
}

export async function registerOnchain(
  resourceId: string,
  onProgress?: (progress: number, total?: number, message?: string) => Promise<void>,
): Promise<string> {
  const wallet = requireWallet();
  const apiKey = requireApiKey();
  if (!resourceId) throw new Error("resourceId is required.");

  await requireCompatibleRegistry();
  await onProgress?.(1, 3, "Preparing transaction");
  const prep = await jsonFetch(`${BASE_URL}/resources/${resourceId}/register/prepare`, {
    headers: { "x-api-key": apiKey },
  });
  if (!prep.ok) {
    const mapped = mapHttpError({
      operation: `Could not prepare on-chain registration for "${resourceId}" [${prep.status}]`,
      source: "api",
      status: prep.status,
      data: prep.data,
      credential: publisherCredential(),
    });
    const specific = [
      prep.status === 400 ? "The resource must be verified before it can be registered." : null,
      prep.status === 409
        ? "The resource is already registered on-chain — no action needed."
        : null,
    ].filter(Boolean);
    throw mcpError({
      ...mapped,
      action: [...specific, mapped.action].join(" "),
    });
  }

  const { unsignedXdr, networkPassphrase } = prep.data ?? {};
  if (!unsignedXdr) {
    throw new Error(
      `register/prepare did not return an unsigned transaction: ${JSON.stringify(prep.data)}`,
    );
  }

  await onProgress?.(2, 3, "Signing transaction");
  const { Keypair, Transaction } = await import("@stellar/stellar-sdk");
  const passphrase = networkPassphrase ?? REGISTRY_NETWORK_PASSPHRASE;
  const tx = new Transaction(unsignedXdr, passphrase);
  assertTransactionFeeWithinCeiling({ feeStroops: tx.fee });
  tx.sign(Keypair.fromSecret(wallet.secretKey));
  const signedXdr = tx.toXDR();

  await onProgress?.(3, 3, "Submitting transaction");
  let submit: ApiResponse<any>;
  try {
    submit = await jsonFetch(`${BASE_URL}/resources/${resourceId}/register`, {
      method: "POST",
      headers: { "x-api-key": apiKey },
      body: JSON.stringify({ signedXdr }),
    });
  } catch (err) {
    if (isAmbiguousOutcome(err)) {
      return resolveRegistrationOutcome(resourceId, (id) =>
        jsonFetch(`${BASE_URL}/resources/${id}`),
      );
    }
    throw err;
  }
  if (!submit.ok) {
    const txHash =
      submit.data && typeof submit.data === "object"
        ? (submit.data as Record<string, any>).txHash
        : undefined;
    const mapped = mapHttpError({
      operation: `On-chain registration failed for "${resourceId}" [${submit.status}]`,
      source: "api",
      status: submit.status,
      data: submit.data,
      credential: publisherCredential(),
    });
    throw mcpError({
      ...mapped,
      action: [
        "The resource remains listed and purchasable.",
        "Ensure the agent wallet is funded for fees and retry.",
        txHash ? `Tx hash: ${txHash} (check with mindvault_tx_status).` : null,
      ]
        .filter(Boolean)
        .join(" "),
    });
  }

  const summary = {
    before: {
      id: resourceId,
      onchainStatus: null,
      txHash: null,
    },
    after: {
      id: resourceId,
      onchainStatus: submit.data.onchainStatus ?? "registered",
      txHash: submit.data.txHash ?? null,
    },
    changedFields: ["onchainStatus", "txHash"],
    txHash: submit.data.txHash ?? null,
  };

  return JSON.stringify(summary, null, 2);
}

async function agentStatus(): Promise<string> {
  const res = await jsonFetch(`${BASE_URL}/agent/status`);
  if (!res.ok)
    throwHttpError({
      operation: "Agent status failed",
      source: "api",
      status: res.status,
      data: res.data,
    });
  return JSON.stringify(res.data, null, 2);
}

/**
 * Decimal USDC for an on-chain stroop amount, throwing on an amount the shared
 * converter will not accept. The registry contract takes stroops, so a price
 * that cannot be expressed exactly must stop here rather than be rounded into
 * a transaction (#838).
 */
export function usdcToStroops(usdc: string): bigint {
  const stroops = toStroops(usdc);
  if (stroops === null) {
    throw new Error(
      `Invalid USDC amount "${usdc}". Use a non-negative decimal with at most 7 decimal places, e.g. "5.00".`,
    );
  }
  return stroops;
}

export async function updateMetadata(resourceId: string, metadata: string): Promise<string> {
  const wallet = requireWallet();

  // Normalize the metadata pointer before submitting so that equivalent
  // HTTP(S) URLs always produce the same on-chain value, matching the
  // normalization applied at publish time (server/src/utils/crypto.ts
  // `hashLinkResource`/`normalizeUrl`).  Non-URL pointers (ipfs://, ar://,
  // sha256:, 0x…) are passed through unchanged.
  const normalizedMetadata = normalizeMetadataPointer(metadata);

  if (_isMock()) return mockUpdateMetadata(resourceId, normalizedMetadata);

  const client = createRegistryClient({
    contractId: REGISTRY_CONTRACT_ID,
    rpcUrl: SOROBAN_RPC_URL,
    networkPassphrase: REGISTRY_NETWORK_PASSPHRASE,
    publicKey: wallet.publicKey,
  });

  let tx: Awaited<ReturnType<typeof client.update_metadata>>;
  try {
    tx = await client.update_metadata({ id: resourceId, metadata: normalizedMetadata });
  } catch (err: any) {
    if (isTimeoutError(err)) {
      throw mcpError(
        mapTransportError({
          operation: `Update metadata failed for resource "${resourceId}"`,
          source: "soroban",
          error: err,
        }),
      );
    }
    throw mcpError(
      mapRegistryError({
        operation: `Update metadata failed for resource "${resourceId}"`,
        message: err?.message || String(err),
      }),
    );
  }

  const result = tx.result;
  if (result.isErr()) {
    const err = result.unwrapErr();
    const notFound = err.message === RegistryErrors[2].message;
    throw mcpError(
      mapRegistryError({
        operation: `Update metadata failed for resource "${resourceId}"`,
        message: err.message,
        notFound,
      }),
    );
  }

  const { Keypair } = await import("@stellar/stellar-sdk");
  const keypair = Keypair.fromSecret(wallet.secretKey);
  let sentTx;
  try {
    sentTx = await tx.signAndSend({
      signTransaction: async (xdr: string) => {
        const { Transaction } = await import("@stellar/stellar-sdk");
        const stellarTx = new Transaction(xdr, REGISTRY_NETWORK_PASSPHRASE);
        stellarTx.sign(keypair);
        return { signedTxXdr: stellarTx.toXDR() };
      },
    });
  } catch (err: any) {
    throw mcpError(
      mapRegistryError({
        operation: `Update metadata submission failed for resource "${resourceId}"`,
        message: err?.message || String(err),
      }),
    );
  }

  const txHash = sentTx?.sendTransactionResponse?.hash ?? null;
  recordResourceHistory({
    resourceId,
    kind: "metadata",
    actor: wallet.publicKey,
    value: metadata,
    txHash,
    network: NETWORK,
  });
  return JSON.stringify(
    {
      status: "success",
      resourceId,
      metadata,
      txHash,
    },
    null,
    2,
  );
}

export async function setPrice(resourceId: string, price: string): Promise<string> {
  const wallet = requireWallet();
  if (_isMock()) return mockSetPrice(resourceId, price);

  const stroops = usdcToStroops(price);

  const client = createRegistryClient({
    contractId: REGISTRY_CONTRACT_ID,
    rpcUrl: SOROBAN_RPC_URL,
    networkPassphrase: REGISTRY_NETWORK_PASSPHRASE,
    publicKey: wallet.publicKey,
  });

  let tx: Awaited<ReturnType<typeof client.set_price>>;
  try {
    tx = await client.set_price({ id: resourceId, new_price: stroops });
  } catch (err: any) {
    if (isTimeoutError(err)) {
      throw mcpError(
        mapTransportError({
          operation: `Set price failed for resource "${resourceId}"`,
          source: "soroban",
          error: err,
        }),
      );
    }
    throw mcpError(
      mapRegistryError({
        operation: `Set price failed for resource "${resourceId}"`,
        message: err?.message || String(err),
      }),
    );
  }

  const result = tx.result;
  if (result.isErr()) {
    const err = result.unwrapErr();
    const notFound = err.message === RegistryErrors[2].message;
    throw mcpError(
      mapRegistryError({
        operation: `Set price failed for resource "${resourceId}"`,
        message: err.message,
        notFound,
      }),
    );
  }

  const { Keypair } = await import("@stellar/stellar-sdk");
  const keypair = Keypair.fromSecret(wallet.secretKey);
  let sentTx;
  try {
    sentTx = await tx.signAndSend({
      signTransaction: async (xdr: string) => {
        const { Transaction } = await import("@stellar/stellar-sdk");
        const stellarTx = new Transaction(xdr, REGISTRY_NETWORK_PASSPHRASE);
        stellarTx.sign(keypair);
        return { signedTxXdr: stellarTx.toXDR() };
      },
    });
  } catch (err: any) {
    throw mcpError(
      mapRegistryError({
        operation: `Set price submission failed for resource "${resourceId}"`,
        message: err?.message || String(err),
      }),
    );
  }

  const txHash = sentTx?.sendTransactionResponse?.hash ?? null;
  recordResourceHistory({
    resourceId,
    kind: "price",
    actor: wallet.publicKey,
    value: price,
    txHash,
    network: NETWORK,
  });
  return JSON.stringify(
    {
      status: "success",
      resourceId,
      price,
      txHash,
    },
    null,
    2,
  );
}

export async function transferOwnership(
  resourceId: string,
  newCreator: string,
  newTermsHash?: string,
  resetAttestation = false,
): Promise<string> {
  const wallet = requireWallet();
  if (_isMock()) {
    return mockTransferOwnership(resourceId, newCreator, newTermsHash, resetAttestation);
  }

  const client = createRegistryClient({
    contractId: REGISTRY_CONTRACT_ID,
    rpcUrl: SOROBAN_RPC_URL,
    networkPassphrase: REGISTRY_NETWORK_PASSPHRASE,
    publicKey: wallet.publicKey,
  });

  let tx: Awaited<ReturnType<typeof client.transfer_ownership>>;
  try {
    if (newTermsHash !== undefined || resetAttestation) {
      const dynamicClient = await DynamicContractClient.from({
        contractId: REGISTRY_CONTRACT_ID,
        rpcUrl: SOROBAN_RPC_URL,
        networkPassphrase: REGISTRY_NETWORK_PASSPHRASE,
        publicKey: wallet.publicKey,
      });
      const transferWithTerms = (
        dynamicClient as unknown as {
          transfer_ownership_with_terms?: (args: {
            id: string;
            new_creator: string;
            new_terms_hash: string | null;
            reset_attestation: boolean;
          }) => Promise<typeof tx>;
        }
      ).transfer_ownership_with_terms;
      if (typeof transferWithTerms !== "function") {
        throw new Error(
          "Configured vault-registry contract does not expose transfer_ownership_with_terms; deploy a compatible contract first.",
        );
      }
      tx = await transferWithTerms.call(dynamicClient, {
        id: resourceId,
        new_creator: newCreator,
        new_terms_hash: newTermsHash ?? null,
        reset_attestation: resetAttestation,
      });
    } else {
      tx = await client.transfer_ownership({ id: resourceId, new_creator: newCreator });
    }
  } catch (err: any) {
    if (isTimeoutError(err)) {
      throw mcpError(
        mapTransportError({
          operation: `Transfer ownership failed for resource "${resourceId}"`,
          source: "soroban",
          error: err,
        }),
      );
    }
    throw mcpError(
      mapRegistryError({
        operation: `Transfer ownership failed for resource "${resourceId}"`,
        message: err?.message || String(err),
      }),
    );
  }

  const result = tx.result;
  if (result.isErr()) {
    const err = result.unwrapErr();
    const notFound = err.message === RegistryErrors[2].message;
    throw mcpError(
      mapRegistryError({
        operation: `Transfer ownership failed for resource "${resourceId}"`,
        message: err.message,
        notFound,
      }),
    );
  }

  const { Keypair } = await import("@stellar/stellar-sdk");
  const keypair = Keypair.fromSecret(wallet.secretKey);
  let sentTx;
  try {
    sentTx = await tx.signAndSend({
      signTransaction: async (xdr: string) => {
        const { Transaction } = await import("@stellar/stellar-sdk");
        const stellarTx = new Transaction(xdr, REGISTRY_NETWORK_PASSPHRASE);
        stellarTx.sign(keypair);
        return { signedTxXdr: stellarTx.toXDR() };
      },
    });
  } catch (err: any) {
    throw mcpError(
      mapRegistryError({
        operation: `Transfer ownership submission failed for resource "${resourceId}"`,
        message: err?.message || String(err),
      }),
    );
  }

  const txHash = sentTx?.sendTransactionResponse?.hash ?? null;
  recordResourceHistory({
    resourceId,
    kind: "transferred",
    actor: wallet.publicKey,
    recipient: newCreator,
    txHash,
    network: NETWORK,
  });
  return JSON.stringify(
    {
      status: "success",
      resourceId,
      newCreator,
      txHash,
      ...(newTermsHash !== undefined || resetAttestation
        ? { newTermsHash: newTermsHash ?? null, attestationReset: resetAttestation }
        : {}),
    },
    null,
    2,
  );
}

export async function setListed(resourceId: string, listed: boolean): Promise<string> {
  const wallet = requireWallet();
  if (_isMock()) return mockSetListed(resourceId, listed);

  const client = createRegistryClient({
    contractId: REGISTRY_CONTRACT_ID,
    rpcUrl: SOROBAN_RPC_URL,
    networkPassphrase: REGISTRY_NETWORK_PASSPHRASE,
    publicKey: wallet.publicKey,
  });

  let tx: Awaited<ReturnType<typeof client.set_listed>>;
  try {
    tx = await client.set_listed({ id: resourceId, listed });
  } catch (err: any) {
    if (isTimeoutError(err)) {
      throw mcpError(
        mapTransportError({
          operation: `Set listed failed for resource "${resourceId}"`,
          source: "soroban",
          error: err,
        }),
      );
    }
    throw mcpError(
      mapRegistryError({
        operation: `Set listed failed for resource "${resourceId}"`,
        message: err?.message || String(err),
      }),
    );
  }

  const result = tx.result;
  if (result.isErr()) {
    const err = result.unwrapErr();
    const notFound = err.message === RegistryErrors[2].message;
    throw mcpError(
      mapRegistryError({
        operation: `Set listed failed for resource "${resourceId}"`,
        message: err.message,
        notFound,
      }),
    );
  }

  const { Keypair } = await import("@stellar/stellar-sdk");
  const keypair = Keypair.fromSecret(wallet.secretKey);
  let sentTx;
  try {
    sentTx = await tx.signAndSend({
      signTransaction: async (xdr: string) => {
        const { Transaction } = await import("@stellar/stellar-sdk");
        const stellarTx = new Transaction(xdr, REGISTRY_NETWORK_PASSPHRASE);
        stellarTx.sign(keypair);
        return { signedTxXdr: stellarTx.toXDR() };
      },
    });
  } catch (err: any) {
    throw mcpError(
      mapRegistryError({
        operation: `Set listed submission failed for resource "${resourceId}"`,
        message: err?.message || String(err),
      }),
    );
  }

  const txHash = sentTx?.sendTransactionResponse?.hash ?? null;
  return JSON.stringify(
    {
      status: "success",
      resourceId,
      listed,
      txHash,
    },
    null,
    2,
  );
}

export async function setTags(resourceId: string, tags: string[]): Promise<string> {
  const wallet = requireWallet();
  const normalizedTags = Array.from(
    new Set(tags.map((tag) => tag.trim().toLowerCase()).filter(Boolean)),
  );
  if (_isMock()) return mockSetTags(resourceId, normalizedTags);

  const client = createRegistryClient({
    contractId: REGISTRY_CONTRACT_ID,
    rpcUrl: SOROBAN_RPC_URL,
    networkPassphrase: REGISTRY_NETWORK_PASSPHRASE,
    publicKey: wallet.publicKey,
  });

  let tx: Awaited<ReturnType<typeof client.set_tags>>;
  try {
    tx = await client.set_tags({ id: resourceId, tags: normalizedTags });
  } catch (err: any) {
    if (isTimeoutError(err)) {
      throw mcpError(
        mapTransportError({
          operation: `Set tags failed for resource "${resourceId}"`,
          source: "soroban",
          error: err,
        }),
      );
    }
    throw mcpError(
      mapRegistryError({
        operation: `Set tags failed for resource "${resourceId}"`,
        message: err?.message || String(err),
      }),
    );
  }

  const result = tx.result;
  if (result.isErr()) {
    const err = result.unwrapErr();
    const notFound = err.message === RegistryErrors[2].message;
    throw mcpError(
      mapRegistryError({
        operation: `Set tags failed for resource "${resourceId}"`,
        message: err.message,
        notFound,
      }),
    );
  }

  const { Keypair } = await import("@stellar/stellar-sdk");
  const keypair = Keypair.fromSecret(wallet.secretKey);
  let sentTx;
  try {
    sentTx = await tx.signAndSend({
      signTransaction: async (xdr: string) => {
        const { Transaction } = await import("@stellar/stellar-sdk");
        const stellarTx = new Transaction(xdr, REGISTRY_NETWORK_PASSPHRASE);
        stellarTx.sign(keypair);
        return { signedTxXdr: stellarTx.toXDR() };
      },
    });
  } catch (err: any) {
    throw mcpError(
      mapRegistryError({
        operation: `Set tags submission failed for resource "${resourceId}"`,
        message: err?.message || String(err),
      }),
    );
  }

  const txHash = sentTx?.sendTransactionResponse?.hash ?? null;
  return [
    `Tags updated for resource "${resourceId}".`,
    `Tags: ${normalizedTags.length > 0 ? normalizedTags.join(", ") : "(none)"}`,
    `Tx hash: ${txHash ?? "pending"}`,
  ].join("\n");
}

export async function registryLookup(resourceId: string): Promise<string> {
  if (_isMock())
    return mockRegistryLookup(resourceId, REGISTRY_CONTRACT_ID, currentWallet()?.publicKey);

  const client = createRegistryClient({
    contractId: REGISTRY_CONTRACT_ID,
    rpcUrl: SOROBAN_RPC_URL,
    networkPassphrase: REGISTRY_NETWORK_PASSPHRASE,
  });

  let tx: Awaited<ReturnType<typeof client.get>>;
  try {
    tx = await client.get({ id: resourceId });
  } catch (err: any) {
    throw mcpError(
      mapTransportError({
        operation: `On-chain lookup failed for resource "${resourceId}" (contract ${REGISTRY_CONTRACT_ID}, RPC ${SOROBAN_RPC_URL})`,
        source: "soroban",
        error: err,
      }),
    );
  }

  const result = tx.result;
  if (result.isErr()) {
    const err = result.unwrapErr();
    if (err.message === RegistryErrors[2].message) {
      return JSON.stringify(
        {
          source: "on-chain",
          found: false,
          resourceId,
          message: `Resource "${resourceId}" is not registered on-chain. It may not have been listed yet or the ID may be incorrect.`,
          next: mapRegistryError({
            operation: "Registry lookup",
            message: err.message,
            notFound: true,
          }).action,
          contract: REGISTRY_CONTRACT_ID,
          network: REGISTRY_NETWORK_PASSPHRASE,
          rpc: SOROBAN_RPC_URL,
        },
        null,
        2,
      );
    }
    throw mcpError(
      mapRegistryError({
        operation: `Contract error for resource "${resourceId}" (contract ${REGISTRY_CONTRACT_ID}, network ${REGISTRY_NETWORK_PASSPHRASE})`,
        message: err.message,
      }),
    );
  }

  const resource = result.unwrap();
  const priceUsdc = stroopsToUsdc(BigInt(resource.price as unknown as bigint));

  return JSON.stringify(
    {
      source: "on-chain",
      found: true,
      id: resource.id,
      creator: resource.creator,
      price: `${priceUsdc} USDC`,
      metadata: resource.metadata,
      listed: resource.listed,
      tags: resource.tags,
      contract: REGISTRY_CONTRACT_ID,
      network: REGISTRY_NETWORK_PASSPHRASE,
      rpc: SOROBAN_RPC_URL,
    },
    null,
    2,
  );
}

/**
 * Read the open ownership-transfer proposal for a registered resource.
 *
 * Reads `DataKey::PendingTransfer(id)` directly from Soroban persistent
 * storage via `getLedgerEntries` — no transaction signing required.
 */
export async function pendingTransfer(resourceId: string): Promise<string> {
  if (_isMock()) {
    const { mockPendingTransfer } = await import("./mock.js");
    return mockPendingTransfer(resourceId);
  }

  // Confirm the resource exists on-chain first.
  const client = createRegistryClient({
    contractId: REGISTRY_CONTRACT_ID,
    rpcUrl: SOROBAN_RPC_URL,
    networkPassphrase: REGISTRY_NETWORK_PASSPHRASE,
  });

  let resourceExists = false;
  try {
    const tx = await client.get({ id: resourceId });
    resourceExists = tx.result.isOk();
  } catch {
    resourceExists = false;
  }

  if (!resourceExists) {
    return JSON.stringify(
      {
        source: "on-chain",
        resourceId,
        found: false,
        proposedNewOwner: null,
        message: `Resource "${resourceId}" is not registered on-chain. Confirm the id from mindvault_browse or mindvault_publish.`,
        contract: REGISTRY_CONTRACT_ID,
        network: REGISTRY_NETWORK_PASSPHRASE,
        rpc: SOROBAN_RPC_URL,
      },
      null,
      2,
    );
  }

  // Build the XDR ledger-key for DataKey::PendingTransfer(id).
  // Stored as persistent contract data with key ScVal::Vec[Symbol("PendingTransfer"), String(id)].
  let proposedNewOwner: string | null = null;
  try {
    const { xdr, Contract, StrKey } = await import("@stellar/stellar-sdk");
    const contract = new Contract(REGISTRY_CONTRACT_ID);

    const keyScVal = xdr.ScVal.scvVec([
      xdr.ScVal.scvSymbol("PendingTransfer"),
      xdr.ScVal.scvString(resourceId),
    ]);

    const ledgerKey = xdr.LedgerKey.contractData(
      new xdr.LedgerKeyContractData({
        contract: contract.address().toScAddress(),
        key: keyScVal,
        durability: xdr.ContractDataDurability.persistent(),
      }),
    );

    const keyBase64 = ledgerKey.toXDR("base64");

    const rpcRes = await sorobanRpcFetch(
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "getLedgerEntries",
          params: { keys: [keyBase64] },
        }),
      },
      "POST soroban getLedgerEntries",
    );

    if (rpcRes.ok) {
      const rpcData: any = await rpcRes.json();
      const entries: any[] = rpcData?.result?.entries ?? [];
      if (entries.length > 0 && entries[0]?.xdr) {
        const entryData = xdr.LedgerEntryData.fromXDR(entries[0].xdr, "base64");
        const dataVal = entryData.contractData().val();
        if (dataVal.switch().value === xdr.ScValType.scvAddress().value) {
          const addr = dataVal.address();
          if (addr.switch().value === xdr.ScAddressType.scAddressTypeAccount().value) {
            proposedNewOwner = StrKey.encodeEd25519PublicKey(addr.accountId().ed25519());
          } else {
            proposedNewOwner = StrKey.encodeContract(
              Buffer.from(addr.contractId() as unknown as Uint8Array),
            );
          }
        }
      }
    }
  } catch (err: any) {
    throw mcpError(
      mapTransportError({
        operation: `Pending transfer lookup failed for resource "${resourceId}"`,
        source: "soroban",
        error: err,
      }),
    );
  }

  if (proposedNewOwner === null) {
    return JSON.stringify(
      {
        source: "on-chain",
        resourceId,
        found: false,
        proposedNewOwner: null,
        message: `No pending ownership transfer exists for resource "${resourceId}". Use mindvault_transfer_ownership to propose one.`,
        contract: REGISTRY_CONTRACT_ID,
        network: REGISTRY_NETWORK_PASSPHRASE,
        rpc: SOROBAN_RPC_URL,
      },
      null,
      2,
    );
  }

  return JSON.stringify(
    {
      source: "on-chain",
      resourceId,
      found: true,
      proposedNewOwner,
      message: `A pending ownership transfer exists for resource "${resourceId}". The proposed new owner must call mindvault_accept_transfer to complete it.`,
      contract: REGISTRY_CONTRACT_ID,
      network: REGISTRY_NETWORK_PASSPHRASE,
      rpc: SOROBAN_RPC_URL,
    },
    null,
    2,
  );
}

/**
 * Paginated list of resources from the on-chain vault registry (contract `list`).
 * Data comes from Soroban, not the MindVault API catalog.
 */
export async function registryList(start: number, limit: number): Promise<string> {
  if (_isMock())
    return mockRegistryList(start, limit, REGISTRY_CONTRACT_ID, currentWallet()?.publicKey);

  const client = createRegistryClient({
    contractId: REGISTRY_CONTRACT_ID,
    rpcUrl: SOROBAN_RPC_URL,
    networkPassphrase: REGISTRY_NETWORK_PASSPHRASE,
  });

  let resources: Resource[];
  try {
    resources = await listResources(client, start, limit);
  } catch (err: unknown) {
    throw mcpError(
      mapTransportError({
        operation: `On-chain list failed (contract ${REGISTRY_CONTRACT_ID}, RPC ${SOROBAN_RPC_URL}, start ${start}, limit ${limit})`,
        source: "soroban",
        error: err,
      }),
    );
  }

  if (resources.length === 0) {
    const message =
      start === 0
        ? "No resources registered on-chain yet."
        : `No on-chain resources in range [${start}, ${start + limit}). Try a lower start index or call mindvault_registry_info for contract context.`;
    return JSON.stringify(
      {
        source: "on-chain",
        start,
        limit,
        count: 0,
        message,
        resources: [],
        contract: REGISTRY_CONTRACT_ID,
        network: REGISTRY_NETWORK_PASSPHRASE,
        rpc: SOROBAN_RPC_URL,
      },
      null,
      2,
    );
  }

  const items = resources.map((resource) => {
    const priceUsdc = stroopsToUsdc(BigInt(resource.price as unknown as bigint));
    return {
      id: resource.id,
      creator: resource.creator,
      price: `${priceUsdc} USDC`,
      metadata: resource.metadata,
      listed: resource.listed,
      tags: resource.tags,
    };
  });

  return JSON.stringify(
    {
      source: "on-chain",
      start,
      limit,
      count: items.length,
      resources: items,
      contract: REGISTRY_CONTRACT_ID,
      network: REGISTRY_NETWORK_PASSPHRASE,
      rpc: SOROBAN_RPC_URL,
    },
    null,
    2,
  );
}

export async function registryCount(creator?: string): Promise<string> {
  if (_isMock()) return mockRegistryCount(creator, REGISTRY_CONTRACT_ID);

  const client = createRegistryClient({
    contractId: REGISTRY_CONTRACT_ID,
    rpcUrl: SOROBAN_RPC_URL,
    networkPassphrase: REGISTRY_NETWORK_PASSPHRASE,
  });

  let count: number;
  let listedCount: number;
  let creatorCount: number | null = null;

  try {
    const countTx = await client.count();
    count = Number(countTx.result);
  } catch (err: unknown) {
    throw mcpError(
      mapTransportError({
        operation: `Registry count() failed (contract ${REGISTRY_CONTRACT_ID}, RPC ${SOROBAN_RPC_URL})`,
        source: "soroban",
        error: err,
      }),
    );
  }

  try {
    // listed_count is present in the Rust contract but not yet included in the
    // generated TypeScript bindings; access via `as any` until bindings are
    // regenerated with `pnpm contract:bindings`.
    const listedTx = await (client as any).listed_count();
    listedCount = Number(listedTx.result);
  } catch (err: unknown) {
    throw mcpError(
      mapTransportError({
        operation: `Registry listed_count() failed (contract ${REGISTRY_CONTRACT_ID}, RPC ${SOROBAN_RPC_URL})`,
        source: "soroban",
        error: err,
      }),
    );
  }

  if (creator) {
    try {
      const creatorTx = await (client as any).creator_resource_count({ creator });
      creatorCount = Number(creatorTx.result);
    } catch (err: unknown) {
      throw mcpError(
        mapTransportError({
          operation: `Registry creator_resource_count() failed for "${creator}" (contract ${REGISTRY_CONTRACT_ID}, RPC ${SOROBAN_RPC_URL})`,
          source: "soroban",
          error: err,
        }),
      );
    }
  }

  const payload: {
    source: string;
    count: number;
    listedCount: number;
    creatorCount?: number;
    creator?: string;
    contract: string;
    network: string;
    rpc: string;
  } = {
    source: "on-chain",
    count,
    listedCount,
    contract: REGISTRY_CONTRACT_ID,
    network: REGISTRY_NETWORK_PASSPHRASE,
    rpc: SOROBAN_RPC_URL,
  };

  if (creator != null) {
    payload.creator = creator;
    payload.creatorCount = creatorCount!;
  }

  return JSON.stringify(payload, null, 2);
}

export async function recoverCatalogCache(): Promise<string> {
  if (_isMock()) {
    return JSON.stringify(
      {
        source: "mcp",
        action: "recover_catalog_cache",
        message: "Mock: catalog cache recovery triggered (no-op in mock).",
      },
      null,
      2,
    );
  }

  return JSON.stringify(
    {
      source: "mcp",
      action: "recover_catalog_cache",
      message:
        "Catalog cache recovery requested. The MCP does not perform automatic invalidation; re-run `mindvault_browse` to refresh client caches, restart the MCP to prime server-side caches, or trigger your API server's reindex endpoint if available.",
    },
    null,
    2,
  );
}

function registryInfo(): string {
  const info: {
    contractId: string;
    networkPassphrase: string;
    rpcUrl: string;
    network: string;
    x402Network: string;
    resourceFields: (keyof Resource)[];
    mainnetDiagnostics: string;
  } = {
    contractId: REGISTRY_CONTRACT_ID,
    networkPassphrase: REGISTRY_NETWORK_PASSPHRASE,
    rpcUrl: SOROBAN_RPC_URL,
    network: STELLAR_NETWORK,
    x402Network: NETWORK,
    resourceFields: ["id", "creator", "price", "metadata", "listed"],
    mainnetDiagnostics: formatMainnetDiagnostics({
      stellarNetwork: STELLAR_NETWORK,
      x402Network: NETWORK,
      registryContractId: REGISTRY_CONTRACT_ID,
      allowMainnetEnv: mainnetAllowedFromEnv(),
    }),
  };
  return JSON.stringify(info, null, 2);
}

async function contractPreflightResult() {
  if (_isMock()) {
    return skippedContractPreflight(
      REGISTRY_CONTRACT_ID,
      STELLAR_NETWORK,
      SOROBAN_RPC_URL,
      REGISTRY_NETWORK_PASSPHRASE,
    );
  }
  return checkContractPreflight({
    contractId: REGISTRY_CONTRACT_ID,
    network: STELLAR_NETWORK,
    rpcUrl: SOROBAN_RPC_URL,
    networkPassphrase: REGISTRY_NETWORK_PASSPHRASE,
    readRegistryInfo: async () => {
      const client = createRegistryClient({
        contractId: REGISTRY_CONTRACT_ID,
        rpcUrl: SOROBAN_RPC_URL,
        networkPassphrase: REGISTRY_NETWORK_PASSPHRASE,
      });
      return (await client.registry_info()).result;
    },
  });
}

export async function contractPreflight(): Promise<string> {
  return JSON.stringify(await contractPreflightResult(), null, 2);
}

async function requireCompatibleRegistry(): Promise<void> {
  if (_isMock()) return;
  assertContractPreflightReady(await contractPreflightResult());
}

export async function checkConsistency(
  resourceId: string,
  expectedMetadataHash?: string,
): Promise<string> {
  if (!resourceId) throw new Error("resourceId is required.");
  const expected = expectedMetadataHash
    ? parseMetadataHash(expectedMetadataHash, "expectedMetadataHash").canonical
    : null;

  const apiRes = await jsonFetch(`${BASE_URL}/resources/${resourceId}/meta`);
  const apiData = apiRes.ok ? apiRes.data : null;

  let onchainData: any = null;
  let onchainError: string | null = null;
  try {
    const client = createRegistryClient({
      contractId: REGISTRY_CONTRACT_ID,
      rpcUrl: SOROBAN_RPC_URL,
      networkPassphrase: REGISTRY_NETWORK_PASSPHRASE,
    });
    const tx = await client.get({ id: resourceId });
    if (tx.result.isOk()) {
      onchainData = tx.result.unwrap();
    } else {
      onchainError = tx.result.unwrapErr().message;
    }
  } catch (err: any) {
    onchainError = err.message;
  }

  const report: {
    resourceId: string;
    apiFound: boolean;
    onchainFound: boolean;
    onchainError: string | null;
    matches: Record<string, { api: any; onchain: any }>;
    mismatches: Record<string, { api: any; onchain: any }>;
    missingInApi: string[];
    missingInOnchain: string[];
  } = {
    resourceId,
    apiFound: !!apiData,
    onchainFound: !!onchainData,
    onchainError,
    matches: {},
    mismatches: {},
    missingInApi: [],
    missingInOnchain: [],
  };

  if (!apiData && !onchainData) {
    return JSON.stringify(
      {
        ...report,
        summary: "Resource not found in API catalog or on-chain registry.",
      },
      null,
      2,
    );
  }

  if (!apiData) {
    report.missingInApi = ["id", "title", "price", "metadata", "listed"];
    return JSON.stringify(
      {
        ...report,
        summary: "Resource exists on-chain but not in API catalog.",
      },
      null,
      2,
    );
  }

  if (!onchainData) {
    report.missingInOnchain = ["id", "creator", "price", "metadata", "listed"];
    return JSON.stringify(
      {
        ...report,
        summary: "Resource exists in API catalog but not on-chain registry.",
      },
      null,
      2,
    );
  }

  const priceUsdc = stroopsToUsdc(BigInt(onchainData.price as unknown as bigint));

  const apiPrice = parseFloat(apiData.price || "0");
  const onchainPrice = parseFloat(priceUsdc);
  if (Math.abs(apiPrice - onchainPrice) < 0.0000001) {
    report.matches.price = { api: apiData.price, onchain: priceUsdc };
  } else {
    report.mismatches.price = { api: apiData.price, onchain: priceUsdc };
  }

  if (apiData.verificationStatus === "verified" && onchainData.listed === true) {
    report.matches.listed = { api: "verified", onchain: true };
  } else if (apiData.verificationStatus !== "verified" && onchainData.listed === false) {
    report.matches.listed = { api: apiData.verificationStatus, onchain: false };
  } else {
    report.mismatches.listed = { api: apiData.verificationStatus, onchain: onchainData.listed };
  }

  if (apiData.accessUrl === onchainData.metadata) {
    report.matches.metadata = { api: apiData.accessUrl, onchain: onchainData.metadata };
  } else {
    report.mismatches.metadata = { api: apiData.accessUrl, onchain: onchainData.metadata };
  }

  report.matches.id = { api: apiData.id, onchain: onchainData.id };

  const summary =
    Object.keys(report.mismatches).length === 0
      ? "All compared fields match between API and on-chain registry."
      : `Found ${Object.keys(report.mismatches).length} mismatched field(s).`;

  return JSON.stringify({ ...report, summary }, null, 2);
}

export async function verifyAttestation(
  resourceId: string,
  attestationHash: string,
): Promise<string> {
  const expected = attestationHash.trim();
  if (!resourceId) throw new Error("resourceId is required.");
  if (!expected) throw new Error("attestationHash is required.");
  if (expected.length > 64) throw new Error("attestationHash must be at most 64 characters.");

  if (_isMock()) return mockVerifyAttestation(resourceId, expected, REGISTRY_CONTRACT_ID);

  let registeredAttestationHash: string | null;
  try {
    registeredAttestationHash = await getAttestationHash({
      contractId: REGISTRY_CONTRACT_ID,
      rpcUrl: SOROBAN_RPC_URL,
      networkPassphrase: REGISTRY_NETWORK_PASSPHRASE,
      resourceId,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    if (/does not expose get_attestation_hash/.test(message)) {
      const mapped = mapRegistryError({
        operation: `Attestation verification failed for resource "${resourceId}"`,
        message,
      });
      throw mcpError({
        ...mapped,
        action:
          "Run mindvault_check_bindings. If get_attestation_hash is missing, point VAULT_REGISTRY_CONTRACT_ID at a deployment that includes it.",
      });
    }
    throw mcpError(
      mapTransportError({
        operation: `On-chain attestation lookup failed for resource "${resourceId}" (contract ${REGISTRY_CONTRACT_ID}, RPC ${SOROBAN_RPC_URL})`,
        source: "soroban",
        error: err,
      }),
    );
  }

  const matches = registeredAttestationHash !== null && registeredAttestationHash === expected;
  const summary = matches
    ? "Attestation hash matches the value registered on-chain."
    : registeredAttestationHash === null
      ? "No attestation hash is registered for this resource; it may be missing or have no verifier attestation."
      : "The supplied attestation hash does not match the value registered on-chain.";

  return JSON.stringify(
    {
      source: "on-chain",
      resourceId,
      expectedAttestationHash: expected,
      registeredAttestationHash,
      matches,
      verified: matches,
      summary,
      contract: REGISTRY_CONTRACT_ID,
      network: REGISTRY_NETWORK_PASSPHRASE,
      rpc: SOROBAN_RPC_URL,
    },
    null,
    2,
  );
}

/**
 * Report the current Stellar and x402 network configuration in use by this MCP
 * instance. Includes testnet/mainnet selection, RPC/Horizon URLs, registry and
 * USDC contract IDs, and warnings for environment variable overrides that
 * diverge from presets.
 */
export function networkProfile(): string {
  const warnings: string[] = [];

  const usdcContractId = process.env.USDC_CONTRACT_ID ?? networkPreset.usdcSacContractId;
  if (
    process.env.USDC_CONTRACT_ID &&
    process.env.USDC_CONTRACT_ID !== networkPreset.usdcSacContractId
  ) {
    warnings.push(
      `USDC_CONTRACT_ID overrides preset (${networkPreset.usdcSacContractId} → ${process.env.USDC_CONTRACT_ID})`,
    );
  }
  if (process.env.SOROBAN_RPC_URL && process.env.SOROBAN_RPC_URL !== networkPreset.sorobanRpcUrl) {
    warnings.push(
      `SOROBAN_RPC_URL overrides preset (${networkPreset.sorobanRpcUrl} → ${process.env.SOROBAN_RPC_URL})`,
    );
  }
  if (process.env.HORIZON_URL && process.env.HORIZON_URL !== networkPreset.horizonUrl) {
    warnings.push(
      `HORIZON_URL overrides preset (${networkPreset.horizonUrl} → ${process.env.HORIZON_URL})`,
    );
  }
  if (
    process.env.VAULT_REGISTRY_CONTRACT_ID &&
    networkPreset.defaultRegistryContractId &&
    process.env.VAULT_REGISTRY_CONTRACT_ID !== networkPreset.defaultRegistryContractId
  ) {
    warnings.push(
      `VAULT_REGISTRY_CONTRACT_ID overrides preset (${networkPreset.defaultRegistryContractId} → ${process.env.VAULT_REGISTRY_CONTRACT_ID})`,
    );
  }
  if (process.env.NETWORK && process.env.NETWORK !== networkPreset.x402Network) {
    warnings.push(
      `NETWORK overrides preset (${networkPreset.x402Network} → ${process.env.NETWORK})`,
    );
  }

  const profile = {
    stellarNetwork: STELLAR_NETWORK,
    x402Network: NETWORK,
    sorobanRpcUrl: SOROBAN_RPC_URL,
    horizonUrl: HORIZON_URL,
    registryContractId: REGISTRY_CONTRACT_ID,
    usdcContractId,
    timeouts: describeTimeouts(TIMEOUTS),
    retries: describeRetryPolicy(RETRY_POLICY),
    warnings,
  };

  return JSON.stringify(profile, null, 2);
}

// ── #883: Client config emitter ──────────────────────────────────────────────
// docs/mcp-client-configs.md documents copy-paste configs per client with a
// placeholder path and testnet defaults. This mirrors that content
// programmatically, pre-filled with this running process's actual entrypoint
// path and whichever environment values were actually detected (so an agent
// already connected to one client can generate the config for another without
// hand-editing placeholders).

type ClientConfigId = "claude-code" | "claude-desktop" | "codex" | "cursor" | "vscode" | "windsurf";

const CLIENT_CONFIG_PROFILES: Record<
  ClientConfigId,
  { label: string; format: "json" | "toml"; topLevelKey: "mcpServers" | "servers" }
> = {
  "claude-code": { label: "Claude Code (.mcp.json)", format: "json", topLevelKey: "mcpServers" },
  "claude-desktop": {
    label: "Claude Desktop (claude_desktop_config.json)",
    format: "json",
    topLevelKey: "mcpServers",
  },
  codex: { label: "Codex (~/.codex/config.toml)", format: "toml", topLevelKey: "mcpServers" },
  cursor: { label: "Cursor (.cursor/mcp.json)", format: "json", topLevelKey: "mcpServers" },
  vscode: { label: "VS Code (.vscode/mcp.json)", format: "json", topLevelKey: "servers" },
  windsurf: {
    label: "Windsurf (~/.codeium/windsurf/mcp_config.json)",
    format: "json",
    topLevelKey: "mcpServers",
  },
};

/**
 * The path this server was actually launched with, when it looks like a real
 * built entrypoint (ends in mcp/dist/index.js). Falls back to the same
 * placeholder the docs use when running under a dev/test harness (tsx,
 * vitest), where process.argv[1] isn't a useful path to hand back to a client.
 */
function detectEntrypointPath(): string {
  const argv1 = process.argv[1];
  if (argv1 && /mcp[\\/]dist[\\/]index\.js$/.test(argv1)) return argv1;
  return "/absolute/path/to/mindvault/mcp/dist/index.js";
}

/** Non-default environment values worth carrying into a generated config. */
function detectConfigEnv(): Record<string, string> {
  const env: Record<string, string> = { STELLAR_NETWORK };
  const passthrough = [
    "MINDVAULT_URL",
    "SPONSORED_ACCOUNT_URL",
    "SOROBAN_RPC_URL",
    "HORIZON_URL",
    "USDC_CONTRACT_ID",
    "VAULT_REGISTRY_CONTRACT_ID",
    "MINDVAULT_ALLOW_MAINNET",
  ] as const;
  for (const key of passthrough) {
    const value = process.env[key];
    if (value) env[key] = value;
  }
  return env;
}

function buildClientConfigSnippet(
  clientId: ClientConfigId,
  entrypoint: string,
  env: Record<string, string>,
): string {
  const profile = CLIENT_CONFIG_PROFILES[clientId];
  const serverName = env.STELLAR_NETWORK === "mainnet" ? "mindvault-mainnet" : "mindvault";

  if (profile.format === "toml") {
    const lines = [`[mcp_servers.${serverName}]`, `command = "node"`, `args = ["${entrypoint}"]`];
    if (Object.keys(env).length > 0) {
      lines.push("", `[mcp_servers.${serverName}.env]`);
      for (const [key, value] of Object.entries(env)) lines.push(`${key} = "${value}"`);
    }
    return lines.join("\n");
  }

  const body: Record<string, unknown> = {
    ...(clientId === "vscode" ? { type: "stdio" } : {}),
    command: "node",
    args: [entrypoint],
    env,
  };
  return JSON.stringify({ [profile.topLevelKey]: { [serverName]: body } }, null, 2);
}

/**
 * Emit a copy-paste MCP client config for one client (or every supported
 * client when omitted), using this server's detected entrypoint path and
 * network profile instead of the placeholders in docs/mcp-client-configs.md.
 */
export function clientConfig(client?: string): string {
  const entrypoint = detectEntrypointPath();
  const env = detectConfigEnv();

  if (client !== undefined) {
    if (!(client in CLIENT_CONFIG_PROFILES)) {
      const known = Object.keys(CLIENT_CONFIG_PROFILES).join(", ");
      throw new Error(`Unknown client "${client}". Supported clients: ${known}.`);
    }
    const id = client as ClientConfigId;
    const fence = CLIENT_CONFIG_PROFILES[id].format;
    return [
      `## ${CLIENT_CONFIG_PROFILES[id].label}`,
      "",
      "```" + fence,
      buildClientConfigSnippet(id, entrypoint, env),
      "```",
    ].join("\n");
  }

  const sections = (Object.keys(CLIENT_CONFIG_PROFILES) as ClientConfigId[]).map((id) => {
    const fence = CLIENT_CONFIG_PROFILES[id].format;
    return [
      `## ${CLIENT_CONFIG_PROFILES[id].label}`,
      "",
      "```" + fence,
      buildClientConfigSnippet(id, entrypoint, env),
      "```",
    ].join("\n");
  });
  return sections.join("\n\n");
}

/**
 * Verify the installed registry-client bindings match the deployed contract's
 * interface. Returns the check's deterministic, agent-safe message.
 */
async function checkBindings(): Promise<string> {
  if (_isMock()) return "Mock mode: contract binding check skipped (no live RPC).";
  const result = await checkContractBindings({
    contractId: REGISTRY_CONTRACT_ID,
    rpcUrl: SOROBAN_RPC_URL,
    networkPassphrase: REGISTRY_NETWORK_PASSPHRASE,
    network: STELLAR_NETWORK,
  });
  return result.message;
}

/**
 * Return opt-in tool-level metrics in the requested export format (json or
 * otlp). Pass reset=true to clear counters after reading. Text-only when
 * disabled (still JSON so structuredContent works).
 */
function toolMetrics(reset: boolean, format: MetricsExportFormat): string {
  const snapshot = metrics.snapshot();
  if (reset) metrics.reset();
  if (!snapshot.enabled) {
    return JSON.stringify(
      {
        enabled: false,
        message:
          "Metrics are disabled. Set MINDVAULT_METRICS=1 (or true/yes/on) and restart the server to collect tool-level metrics.",
      },
      null,
      2,
    );
  }
  return serializeMetricsExport(snapshot, format);
}

const SELF_VALIDATING_TOOLS = new Set(TOOLS_WITHOUT_ARG_VALIDATION);

function isDispatchableTool(name: string): boolean {
  return name in TOOL_ARGUMENT_SPECS || SELF_VALIDATING_TOOLS.has(name);
}

const STATE_MUTATING_TOOLS = new Set([
  "mindvault_setup_wallet",
  "mindvault_wallet_lock",
  "mindvault_wallet_unlock",
  "mindvault_repair_sponsored_account",
  "mindvault_use_profile",
  "mindvault_switch_network_profile",
  "mindvault_register",
  "mindvault_publish",
  "mindvault_publish_batch",
  "mindvault_buy",
  "mindvault_buy_lease",
  "mindvault_lease_buy",
  "mindvault_lease_renew",
  "mindvault_refund_record",
  "mindvault_pause_schedule",
  "mindvault_admin_nomination_cancel",
  "mindvault_register_onchain",
  "mindvault_update_metadata",
  "mindvault_set_price",
  "mindvault_transfer_ownership",
  "mindvault_accept_transfer",
  "mindvault_cancel_transfer",
  "mindvault_set_listed",
  "mindvault_terms",
  "mindvault_set_tags",
  "mindvault_freeze",
  "mindvault_royalty",
  "mindvault_reset",
  "mindvault_restore_state",
  "mindvault_apply_state_migration",
  "mindvault_import_state_selective",
  "mindvault_import_wallet",
  "mindvault_rotate_publisher_key",
  "mindvault_metrics",
]);

const stateMutex = new Mutex();

/** Read the server's confirmed payment history for a buyer address (#431). */
async function fetchBuyerPayments(address: string): Promise<ServerPayment[]> {
  const res = await jsonFetch(`${BASE_URL}/buyers/${encodeURIComponent(address)}/payments`);
  if (!res.ok || !Array.isArray(res.data)) {
    throw new Error("Could not load buyer payment history from the MindVault server.");
  }
  return (res.data as Array<Record<string, unknown>>).map((p) => ({
    id: String(p.id),
    resourceId: String(p.resourceId),
    amount: String(p.amount),
    paidAt: String(p.paidAt ?? ""),
    ...(typeof p.network === "string" ? { network: p.network } : {}),
  }));
}

/**
 * Look up the on-chain purchase receipt anchor for (resourceId, buyer) (#431).
 *
 * The registry reports a missing anchor as a contract error, which the dynamic
 * client surfaces by throwing. Any other failure is "error" so it is not
 * mistaken for a missing anchor.
 */
async function lookupPurchaseAnchor(resourceId: string, buyer: string): Promise<OnChainAnchorState> {
  if (_isMock()) return "error";
  try {
    const client = await DynamicContractClient.from({
      contractId: REGISTRY_CONTRACT_ID,
      rpcUrl: SOROBAN_RPC_URL,
      networkPassphrase: REGISTRY_NETWORK_PASSPHRASE,
    });
    const tx = await (client as any).get_purchase_receipt({ resource_id: resourceId, buyer });
    return tx.result ? "anchored" : "missing";
  } catch (err) {
    return /Error\(Contract, #\d+\)/.test(safeErrorMessage(err)) ? "missing" : "error";
  }
}

/** `mindvault_reconcile_purchases` — compare local, server and on-chain receipts (#431). */
async function reconcilePurchasesTool(repairLocal: boolean): Promise<ToolOutcome> {
  const wallet = currentWallet();
  if (!wallet?.publicKey) {
    throw new Error("No active wallet profile. Run mindvault_setup_wallet first.");
  }
  const profile = activeProfileName;
  const report = await reconcilePurchases(
    {
      buyer: wallet.publicKey,
      localReceipts: listPurchases({ profile }),
      serverPayments: await fetchBuyerPayments(wallet.publicKey),
      lookupAnchor: lookupPurchaseAnchor,
      repairLocal,
      withStateLock: (fn) => stateMutex.runExclusive(() => withStateFileLock(STATE_LOCK_FILE, fn)),
      recordLocal: (receipt) => {
        recordPurchase(receipt);
      },
      readLocalReceipts: () => listPurchases({ profile }),
    },
    profile,
  );
  return {
    text: `${report.message} ${report.next}`,
    structured: report as unknown as Record<string, unknown>,
  };
}

async function dispatchToolOutcome(
  name: string,
  rawArgs: unknown,
  onProgress?: (progress: number, total?: number, message?: string) => Promise<void>,
): Promise<ToolOutcome> {
  if (!isDispatchableTool(name)) {
    throw new UnknownToolError(name);
  }

  // Read-only mode is checked before argument validation (#593): when the
  // server cannot run this tool at all, a malformed-arguments error would be
  // a misleading thing to report, and the refusal does not depend on the
  // arguments being well-formed.
  assertToolAllowedInReadOnlyMode(name, process.env);

  const rawRecord =
    typeof rawArgs === "object" && rawArgs !== null && !Array.isArray(rawArgs)
      ? (rawArgs as Record<string, unknown>)
      : {};

  const isDryRunCall =
    (name === "mindvault_publish" || name === "mindvault_buy") && rawRecord.dryRun === true;

  // Dry runs and self-validating tools skip full validation (an incomplete
  // preview must still run; batch items are checked by their own handler), but
  // unknown keys are still rejected: a misspelled flag such as `dryrun` or
  // `confirmMainnet` would otherwise be ignored on a real paid call (#432).
  if (isDryRunCall || SELF_VALIDATING_TOOLS.has(name)) assertNoUnknownArguments(name, rawArgs);
  const args: ValidatedArgs =
    name in TOOL_ARGUMENT_SPECS && !isDryRunCall ? validateToolArgs(name, rawArgs) : {};
  const dryRunArgs = isDryRunCall ? (rawRecord as ValidatedArgs) : args;

  if (!(name === "mindvault_terms" && rawRecord.operation === "get")) {
    assertMainnetMutationAllowed(NETWORK, name, rawRecord);
  }

  // Network-independent spend confirmation (#594). Distinct from the mainnet
  // guardrail above (which only fires on pubnet) and from the auto-pay ceiling
  // in buy() (which only fires above an amount); a call may have to satisfy
  // all three. Off unless MINDVAULT_CONFIRM_PAID_OPERATIONS says otherwise.
  assertPaidOperationConfirmed({
    toolName: name,
    args: rawRecord,
    dryRun: isDryRunCall,
    env: process.env,
  });

  if (API_MUTATION_TOOLS.has(name) && !isDryRunCall) {
    await assertApiReachableFor(name);
  }

  const execute = async (): Promise<ToolOutcome> => {
    switch (name) {
      case "mindvault_setup_wallet":
        return setupWallet(optionalString(args, "profile"));
      case "mindvault_repair_sponsored_account":
        return repairSponsoredAccount(
          requiredString(args, "secretKey"),
          optionalString(args, "profile"),
        );
      case "mindvault_wallet_info":
        return walletInfoOutcome();
      case "mindvault_policy_status":
        return JSON.stringify(policyStatus({ profile: activeProfileName }), null, 2);
      case "mindvault_wallet_lock":
        return walletLockOutcome();
      case "mindvault_wallet_unlock":
        return walletUnlockOutcome(optionalString(args, "passphrase"));
      case "mindvault_use_profile":
        return useProfileOutcome(requiredString(args, "name"));
      case "mindvault_switch_network_profile":
        return switchNetworkProfile(
          requiredString(args, "name"),
          requiredString(args, "network") as "testnet" | "mainnet",
        );
      case "mindvault_list_profiles":
        return listProfilesOutcome();
      case "mindvault_browse": {
        const parsed = parseCatalogFilters(rawRecord);
        return parsed.ok
          ? browseOutcome(parsed.filters, resolveCacheBypass(rawRecord))
          : parsed.error;
      }
      case "mindvault_search": {
        const parsed = parseCatalogFilters(rawRecord, { requireCriteria: true });
        return parsed.ok
          ? searchOutcome(parsed.filters, resolveCacheBypass(rawRecord))
          : parsed.error;
      }
      case "mindvault_preview":
        return preview(requiredString(args, "resourceId"), resolveCacheBypass(rawRecord));
      case "mindvault_register":
        return register(
          requiredString(args, "name"),
          requiredString(args, "email"),
          optionalString(args, "walletAddress"),
        );
      case "mindvault_publish":
        return publish({
          title: requiredString(dryRunArgs, "title"),
          description: optionalString(dryRunArgs, "description"),
          price: requiredString(dryRunArgs, "price"),
          externalUrl: requiredString(dryRunArgs, "externalUrl"),
          dryRun: flag(dryRunArgs, "dryRun"),
        });
      case "mindvault_publish_status":
        return publishStatus(rawRecord, onProgress);
      case "mindvault_publish_batch": {
        const batchItems = rawRecord.items;
        if (!Array.isArray(batchItems) || batchItems.length === 0) {
          throw new Error("mindvault_publish_batch: items must be a non-empty array.");
        }
        const typedItems: BatchPublishItem[] = batchItems.map((item: any, i: number) => {
          if (!item || typeof item !== "object") {
            throw new Error(`mindvault_publish_batch: items[${i}] must be an object.`);
          }
          if (typeof item.title !== "string" || item.title.trim() === "") {
            throw new Error(
              `mindvault_publish_batch: items[${i}].title must be a non-empty string.`,
            );
          }
          if (typeof item.price !== "string" || item.price.trim() === "") {
            throw new Error(
              `mindvault_publish_batch: items[${i}].price must be a non-empty string.`,
            );
          }
          if (typeof item.externalUrl !== "string" || item.externalUrl.trim() === "") {
            throw new Error(
              `mindvault_publish_batch: items[${i}].externalUrl must be a non-empty string.`,
            );
          }
          return {
            title: item.title,
            description: typeof item.description === "string" ? item.description : undefined,
            price: item.price,
            externalUrl: item.externalUrl,
          };
        });
        await requireCompatibleRegistry();
        return publishBatch(typedItems, onProgress);
      }
      case "mindvault_subscribe_resource":
        return subscribeResourceHandler(
          {
            resourceId: requiredString(args, "resourceId"),
            wait: args.wait,
            timeoutMs: args.timeoutMs,
            intervalMs: args.intervalMs,
          },
          onProgress,
          (uri) => server.sendResourceUpdated({ uri }),
        );
      case "mindvault_buy":
        return trackPurchaseAttempt(
          activeProfileName,
          optionalString(dryRunArgs, "idempotencyKey"),
          requiredString(dryRunArgs, "resourceId"),
          flag(dryRunArgs, "dryRun"),
          () =>
            buy(
              requiredString(dryRunArgs, "resourceId"),
              flag(dryRunArgs, "dryRun"),
              undefined,
              onProgress,
              optionalString(dryRunArgs, "maxAutoPayUsdc"),
              args.wait,
              args.timeoutMs,
              args.intervalMs,
              optionalString(dryRunArgs, "idempotencyKey"),
              args.waitPolicy,
              typeof args.verifyIntegrity === "boolean" ? args.verifyIntegrity : undefined,
            ),
        );
      case "mindvault_buy_lease":
        return buyLease(requiredString(args, "resourceId"), requiredString(args, "tier"), {
          dryRun: flag(args, "dryRun"),
          maxAutoPayUsdc: optionalString(args, "maxAutoPayUsdc"),
          onProgress,
        });
      case "mindvault_lease_status":
        return leaseStatus(requiredString(args, "resourceId"), optionalString(args, "holder"));
      case "mindvault_lease_quote":
        return leaseQuote(requiredString(args, "resourceId"), requiredString(args, "tier"));
      case "mindvault_lease_buy":
        return buyLease(requiredString(args, "resourceId"), requiredString(args, "tier"), {
          dryRun: flag(args, "dryRun"),
          maxAutoPayUsdc: optionalString(args, "maxAutoPayUsdc"),
          onProgress,
        });
      case "mindvault_lease_renew":
        return leaseRenew(requiredString(args, "resourceId"), requiredString(args, "tier"), {
          dryRun: flag(args, "dryRun"),
          maxAutoPayUsdc: optionalString(args, "maxAutoPayUsdc"),
          onProgress,
        });
      case "mindvault_refund_inspect":
        return refundInspect(requiredString(args, "paymentReceiptId"), {
          refundId: optionalString(args, "refundId"),
        });
      case "mindvault_refund_record":
        return refundRecord({
          paymentReceiptId: requiredString(args, "paymentReceiptId"),
          amount: requiredString(args, "amount"),
          recipient: requiredString(args, "recipient"),
          reason: requiredString(args, "reason"),
          mode: (optionalString(args, "mode") ?? "creator") as "creator" | "admin",
          refundId: optionalString(args, "refundId"),
          dryRun: flag(args, "dryRun"),
          maxAutoPayUsdc: optionalString(args, "maxAutoPayUsdc"),
          onProgress,
        });
      case "mindvault_governance_status":
        return governanceStatus();
      case "mindvault_pause_schedule":
        return pauseSchedule({
          action: requiredString(args, "action") as
            "pause_until" | "pause_indefinitely" | "unpause",
          until: optionalString(args, "until"),
          dryRun: flag(args, "dryRun"),
        });
      case "mindvault_admin_nomination_cancel":
        return adminNominationCancel({ dryRun: flag(args, "dryRun") });
      case "mindvault_lease_list":
        return leaseList(
          optionalString(args, "holder"),
          optionalInt(args, "cursor", 0),
          optionalInt(args, "limit", 20),
        );
      case "mindvault_purchase_history":
        return purchaseHistoryTool(rawRecord);
      case "mindvault_purchase_status":
        return lookupPurchaseStatus(activeProfileName, requiredString(args, "idempotencyKey"));
      case "mindvault_reconcile_purchases":
        return reconcilePurchasesTool(args.repairLocal === true);
      case "mindvault_export_receipts":
        return exportReceiptsToolWithTimeout(
          rawRecord,
          timeoutForTool("mindvault_export_receipts", "http", TIMEOUTS, TOOL_TIMEOUTS),
        );
      case "mindvault_register_onchain":
        return registerOnchain(requiredString(args, "resourceId"), onProgress);
      case "mindvault_agent_status":
        return agentStatus();
      case "mindvault_registry_info":
        return registryInfo();
      case "mindvault_contract_preflight":
        return contractPreflight();
      case "mindvault_terms":
        return publisherTerms(
          requiredString(args, "operation"),
          optionalString(args, "creator"),
          optionalString(args, "termsHash"),
          flag(args, "confirmMainnet"),
        );
      case "mindvault_network_profile":
        return networkProfile();
      case "mindvault_check_bindings":
        return checkBindings();
      case "mindvault_check_consistency":
        return checkConsistency(
          requiredString(args, "resourceId"),
          optionalString(args, "expectedMetadataHash"),
        );
      case "mindvault_verify_attestation":
        return verifyAttestation(
          requiredString(args, "resourceId"),
          requiredString(args, "attestationHash"),
        );
      case "mindvault_registry_lookup":
        return registryLookup(requiredString(args, "resourceId"));
      case "mindvault_batch_catalog_lookup":
        return batchCatalogLookupOutcome(
          requiredStringArray(args, "resourceIds"),
          flag(args, "refetch"),
        );
      case "mindvault_preview_metadata_hash":
        return previewMetadataHashOutcome(requiredString(args, "resourceId"));
      case "mindvault_registry_list":
        return registryList(
          optionalInt(args, "start", REGISTRY_LIST_DEFAULT_START),
          optionalInt(args, "limit", REGISTRY_LIST_DEFAULT_LIMIT),
        );
      case "mindvault_registry_count":
        return registryCount(optionalString(args, "creator"));
      case "mindvault_compare_catalogs":
        return compareCatalogsTool(args, jsonFetch);
      case "mindvault_update_metadata":
        return updateMetadata(requiredString(args, "resourceId"), requiredString(args, "metadata"));
      case "mindvault_set_price":
        return setPrice(requiredString(args, "resourceId"), requiredString(args, "price"));
      case "mindvault_transfer_ownership":
        return transferOwnership(
          requiredString(args, "resourceId"),
          requiredString(args, "newCreator"),
          optionalString(args, "newTermsHash"),
          flag(args, "resetAttestation"),
        );
      case "mindvault_accept_transfer":
        return acceptTransfer(requiredString(args, "resourceId"));
      case "mindvault_cancel_transfer":
        return cancelTransfer(requiredString(args, "resourceId"));
      case "mindvault_pending_transfer":
        return pendingTransfer(requiredString(args, "resourceId"));
      case "mindvault_set_listed":
        return setListed(requiredString(args, "resourceId"), flag(args, "listed"));
      case "mindvault_set_tags":
        return setTags(requiredString(args, "resourceId"), requiredTagArray(args, "tags"));
      case "mindvault_tx_status":
        return txStatus(
          requiredString(args, "txHash"),
          { wait: args.wait, timeoutMs: args.timeoutMs, intervalMs: args.intervalMs },
          onProgress,
        );
      case "mindvault_reset":
        return resetState(flag(args, "all"), rawRecord.confirm);
      case "mindvault_backup_state":
        return backupState(requiredString(args, "passphrase"), rawRecord.confirm);
      case "mindvault_preview_state_migration":
        return previewStateMigrationTool();
      case "mindvault_apply_state_migration":
        return applyStateMigrationTool(rawRecord.confirm);
      case "mindvault_export_state_selective":
        return exportSelectiveStateTool();
      case "mindvault_import_state_selective":
        return importSelectiveStateTool(requiredString(args, "blob"));
      case "mindvault_resource_provenance":
        return provenanceChain(requiredString(args, "resourceId"));
      case "mindvault_resource_change_log":
        return resourceChangeLog(requiredString(args, "resourceId"));
      case "mindvault_restore_state":
        return restoreStateTool(requiredString(args, "blob"), requiredString(args, "passphrase"));
      case "mindvault_metrics":
        return toolMetrics(flag(args, "reset"), normalizeMetricsExportFormat(args.format));
      case "mindvault_check_state_permissions":
        return checkStatePermissionsTool();
      case "mindvault_registry_health":
        return registryHealth();
      case "mindvault_prewarm_catalog":
        return prewarmCatalogCache();
      case "mindvault_client_config":
        return clientConfig(optionalString(args, "client"));
      case "mindvault_mainnet_banner":
        return mainnetBanner();
      case "mindvault_import_wallet":
        return importWallet({
          secretKey: optionalString(args, "secretKey"),
          profile: optionalString(args, "profile"),
          persist: flag(args, "persist"),
          network: optionalString(args, "network") as "testnet" | "mainnet" | undefined,
          confirmAddress: optionalString(args, "confirmAddress"),
        });
      case "mindvault_rotate_publisher_key":
        return rotatePublisherKey(optionalString(args, "profile"));
      case "mindvault_verify_install":
        return formatVerifyInstall(verifyInstall(process.env));
      case "mindvault_debug_bundle":
        return debugBundleTool(rawRecord);
      case "mindvault_support_bundle":
        return supportBundleTool(rawRecord);
      case "mindvault_recover_catalog_cache":
        return recoverCatalogCache();
      case "mindvault_wallet_balances":
        return walletBalancesOutcome();
      case "mindvault_portfolio_health":
        return portfolioHealthOutcome({
          minSpendableXlm: optionalString(args, "minSpendableXlm"),
          minUsdcBalance: optionalString(args, "minUsdcBalance"),
          maxConcurrency: typeof args.maxConcurrency === "number" ? args.maxConcurrency : undefined,
          profiles: optionalStringArray(args, "profiles"),
        });
      case "mindvault_server_endpoints":
        return serverEndpointsOutcome();
      default:
        throw new Error(`Unknown tool: ${name}`);
    }
  };

  if (STATE_MUTATING_TOOLS.has(name)) {
    // In-process FIFO first, then the on-disk lock so other MCP processes
    // sharing this state directory serialize too (#427).
    return stateMutex.runExclusive(() => withStateFileLock(STATE_LOCK_FILE, execute));
  }
  return execute();
}

/** Dispatch a tool and return the human-readable text block (unit-test surface). */
export async function dispatchTool(
  name: string,
  rawArgs: unknown,
  onProgress?: (progress: number, total?: number, message?: string) => Promise<void>,
): Promise<string> {
  return outcomeText(await dispatchToolOutcome(name, rawArgs, onProgress));
}

/** Test helper: wrap a handler outcome the same way CallTool does. */
export function normalizeToolResultForTest(name: string, outcome: ToolOutcome) {
  return normalizeToolResult(name, outcome, outputSchemaFor);
}

const server = new Server(
  { name: "mindvault", version: "1.0.0" },
  { capabilities: { tools: {}, prompts: {}, resources: { subscribe: true } } },
);

// ── MCP resources (#545, #426) ───────────────────────────────────────────────
// The vault is exposed as resources so agents can read it without invoking a
// tool. Reads never return gated content, and the wallet resource carries the
// public key and balances only.
//
//   mindvault://resource/{id}     catalog entry, public metadata (template)
//   mindvault://wallet/active     public key and balances
//   mindvault://receipts/recent   recent purchase receipts
//   mindvault://catalog/summary   catalog counts and a sample
//   mindvault://server/metadata   server metadata

function jsonContents(uri: string, value: unknown): TextResourceContents {
  return { uri, mimeType: "application/json", text: JSON.stringify(value, null, 2) };
}

const LIVE_RESOURCES: McpResource[] = [
  {
    uri: WALLET_ACTIVE_URI,
    name: "Active wallet",
    description: "Public key and balances of the active wallet. Secret keys are never included.",
    mimeType: "application/json",
  },
  {
    uri: RECEIPTS_RECENT_URI,
    name: "Recent receipts",
    description: `The ${RECENT_RECEIPTS_LIMIT} most recent local purchase receipts.`,
    mimeType: "application/json",
  },
  {
    uri: CATALOG_SUMMARY_URI,
    name: "Catalog summary",
    description: "Catalog size, verified count, and a short sample of entries.",
    mimeType: "application/json",
  },
];

server.setRequestHandler(ListResourceTemplatesRequestSchema, async () => ({
  resourceTemplates: [
    {
      uriTemplate: RESOURCE_TEMPLATE_URI,
      name: "MindVault catalog resource",
      description:
        "Public metadata for one catalog entry by id (from mindvault_browse or mindvault_search).",
      mimeType: "application/json",
    },
  ],
}));

server.setRequestHandler(ListResourcesRequestSchema, async () => {
  let catalogResources: McpResource[] = [];
  try {
    catalogResources = await listCatalogResources();
  } catch {
    logger.warn("MindVault MCP catalog resources unavailable; exposing server metadata only.");
  }
  return { resources: [serverMetadataResource(), ...LIVE_RESOURCES, ...catalogResources] };
});

async function readWalletActiveContents(): Promise<TextResourceContents> {
  const view = walletView(currentWallet());
  const balances = view.publicKey ? await getBalanceDetails(view.publicKey) : null;
  return jsonContents(WALLET_ACTIVE_URI, {
    ...view,
    balances: balances
      ? { status: balances.status, xlm: balances.xlmBalance, usdc: balances.usdcBalance }
      : null,
  });
}

async function readCatalogSummaryContents(): Promise<TextResourceContents> {
  const res = await jsonFetch(`${BASE_URL}/resources`);
  if (!res.ok) {
    throw mcpError(
      mapHttpError({
        operation: "Read catalog summary failed",
        source: "api",
        status: res.status,
        data: res.data,
      }),
    );
  }
  return jsonContents(
    CATALOG_SUMMARY_URI,
    catalogSummaryView(Array.isArray(res.data) ? (res.data as unknown[]) : []),
  );
}

server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
  const uri = request.params.uri;
  if (uri === SERVER_METADATA_URI) {
    return {
      contents: [
        readServerMetadata(uri, {
          activeNetwork: STELLAR_NETWORK,
          registryId: REGISTRY_CONTRACT_ID || null,
          toolCapabilityVersion: MCP_TOOL_CAPABILITY_VERSION,
          status: "running",
        }),
      ],
    };
  }
  const parsed = parseMindvaultUri(uri);
  switch (parsed.kind) {
    case "catalog-item":
      return { contents: [await readCatalogResource(uri)] };
    case "wallet-active":
      return { contents: [await readWalletActiveContents()] };
    case "receipts-recent":
      return {
        contents: [jsonContents(RECEIPTS_RECENT_URI, recentReceiptsView(listPurchases({})))],
      };
    case "catalog-summary":
      return { contents: [await readCatalogSummaryContents()] };
    case "invalid":
      throw new McpError(ErrorCode.InvalidParams, parsed.reason);
  }
});

// ── resources/subscribe (#426) ───────────────────────────────────────────────
// A subscribed catalog entry is re-read on an interval. When a watched field
// (title, description, price, verification status, listing, type) changes, the
// server sends notifications/resources/updated for its URI.

let stopResourceWatch: (() => void) | null = null;

const resourceWatch = new ResourceWatchRegistry({
  fetchMeta: async (id) => {
    const res = await jsonFetch(`${BASE_URL}/resources/${encodeURIComponent(id)}/meta`);
    if (!res.ok) {
      if (res.status === 404) {
        throw new McpError(ErrorCode.InvalidParams, `Resource "${id}" not found.`);
      }
      throw mcpError(
        mapHttpError({
          operation: "Watch resource failed",
          source: "api",
          status: res.status,
          data: res.data,
        }),
      );
    }
    return res.data;
  },
  notify: (uri) => server.sendResourceUpdated({ uri }),
  onError: (err) => logger.warn(`MindVault MCP resource watch: ${safeErrorMessage(err)}`),
});

server.setRequestHandler(SubscribeRequestSchema, async (request) => {
  const parsed = parseMindvaultUri(request.params.uri);
  if (parsed.kind !== "catalog-item") {
    throw new McpError(
      ErrorCode.InvalidParams,
      parsed.kind === "invalid"
        ? parsed.reason
        : `Only catalog resources can be subscribed to: ${RESOURCE_TEMPLATE_URI}.`,
    );
  }
  await resourceWatch.subscribe(parsed.id);
  stopResourceWatch ??= resourceWatch.start(
    resolveResourceWatchMs(process.env.MINDVAULT_RESOURCE_WATCH_MS),
  );
  return {};
});

server.setRequestHandler(UnsubscribeRequestSchema, async (request) => {
  const parsed = parseMindvaultUri(request.params.uri);
  if (parsed.kind === "catalog-item") resourceWatch.unsubscribe(parsed.id);
  if (resourceWatch.size === 0 && stopResourceWatch) {
    stopResourceWatch();
    stopResourceWatch = null;
  }
  return {};
});

// ListTools is derived from TOOL_DEFINITIONS rather than restated here (#596).
// The handler used to carry its own copy of the whole list, which had drifted
// from tools.ts in both directions — six implemented tools were undiscoverable,
// two advertised tools were missing from the generated docs, and several
// schemas had lost their field descriptions and optional arguments.
// `listToolsContract.test.ts` checks this response against the definitions, the
// argument validator, and the dispatch switch on every run.
server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: advertisedTools(process.env),
}));

server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
  const { name, arguments: args = {} } = request.params;
  const progressToken = request.params._meta?.progressToken;
  // Settled in `finally`, before the result is returned, so every progress
  // notification for this call goes out ahead of it and none after (#841).
  const progress =
    progressToken != null
      ? scopeProgressToRequest(
          createProgressEmitter({ token: progressToken, send: extra.sendNotification }),
        )
      : undefined;

  return withNewCorrelationId(async (correlationId) =>
    withTracedSpan(
      {
        name: `mcp.tool.${name}`,
        kind: "SERVER",
        toolName: name,
        correlationId,
        root: true,
        attributes: {
          "mcp.tool.name": name,
          "mindvault.correlation_id": correlationId,
// Builds a MindVault MCP server with every handler registered (#417). Stdio
// uses one instance; the HTTP transport builds one per session so each session
// has its own transport, cancellation, and progress wiring.
function createMindVaultMcpServer(): Server {
  const server = new Server(
    { name: "mindvault", version: "1.0.0" },
    { capabilities: { tools: {}, prompts: {}, resources: {} } },
  );

  // ── MCP resources (#545) ─────────────────────────────────────────────────────
  // The vault catalog is exposed as resources so agents can discover entries
  // (resources/list) and read their public metadata (resources/read) without
  // invoking a tool. URIs are stable: mindvault://resource/<id>. Reads never
  // return gated content — only the public meta endpoint is consulted.

  server.setRequestHandler(ListResourcesRequestSchema, async () => {
    let catalogResources: McpResource[] = [];
    try {
      catalogResources = await listCatalogResources();
    } catch {
      logger.warn("MindVault MCP catalog resources unavailable; exposing server metadata only.");
    }
    return { resources: [serverMetadataResource(), ...catalogResources] };
  });

  server.setRequestHandler(ReadResourceRequestSchema, async (request) => ({
    contents: [
      request.params.uri === SERVER_METADATA_URI
        ? readServerMetadata(request.params.uri, {
            activeNetwork: STELLAR_NETWORK,
            registryId: REGISTRY_CONTRACT_ID || null,
            toolCapabilityVersion: MCP_TOOL_CAPABILITY_VERSION,
            status: "running",
          })
        : await readCatalogResource(request.params.uri),
    ],
  }));

  // ListTools is derived from TOOL_DEFINITIONS rather than restated here (#596).
  // The handler used to carry its own copy of the whole list, which had drifted
  // from tools.ts in both directions — six implemented tools were undiscoverable,
  // two advertised tools were missing from the generated docs, and several
  // schemas had lost their field descriptions and optional arguments.
  // `listToolsContract.test.ts` checks this response against the definitions, the
  // argument validator, and the dispatch switch on every run.
  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: advertisedTools(process.env),
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
    const { name, arguments: args = {} } = request.params;
    const progressToken = request.params._meta?.progressToken;
    // Settled in `finally`, before the result is returned, so every progress
    // notification for this call goes out ahead of it and none after (#841).
    const progress =
      progressToken != null
        ? scopeProgressToRequest(
            createProgressEmitter({ token: progressToken, send: extra.sendNotification }),
          )
        : undefined;

    return withNewCorrelationId(async (correlationId) =>
      withTracedSpan(
        {
          name: `mcp.tool.${name}`,
          kind: "SERVER",
          toolName: name,
          correlationId,
          root: true,
          attributes: {
            "mcp.tool.name": name,
            "mindvault.correlation_id": correlationId,
          },
        },
        async (traceCtx) => {
          const startedAt = Date.now();
          logToolStart(name, args as Record<string, unknown>);
          try {
            const result = await measureTool(metrics, name, () =>
              runCancellable(name, extra?.signal, () =>
                dispatchToolOutcome(name, args, progress?.emit),
              ),
            );
            logToolSuccess(name, Date.now() - startedAt, { network: STELLAR_NETWORK });
            // Opt-in structured telemetry stream (#891): one OTLP line to stderr per
            // tool call when MINDVAULT_METRICS_EXPORT_CONSOLE is set, so a log
            // collector or otel-collector can tail the export without touching stdout.
            if (metricsExportToConsoleEnabled(process.env) && metrics.enabled) {
              console.error(metricsExportLine(metrics.snapshot(), "otlp"));
            }
            return attachTraceContext(
              attachCorrelationId(
                normalizeToolResult(name, result, outputSchemaFor),
                correlationId,
              ),
              traceCtx,
            );
          } catch (err: any) {
            const durationMs = Date.now() - startedAt;
            if (isToolCanceled(err)) {
              logToolError(name, durationMs, err, { errorCategory: "canceled" });
              const transaction =
                name === "mindvault_tx_status" && typeof args.txHash === "string"
                  ? { hash: args.txHash, status: "IN_PROGRESS" }
                  : undefined;
              return attachTraceContext(
                attachCorrelationId(canceledToolResult(name, transaction), correlationId),
                traceCtx,
              );
            }
            const mapped = mappedErrorOf(err);
            logToolError(name, durationMs, err, {
              errorCategory: mapped?.category,
              httpStatus: mapped?.status,
            });
            return attachTraceContext(
              attachCorrelationId(
                {
                  content: [
                    {
                      type: "text",
                      text: `Error: ${safeErrorMessage(err)}${traceSuffix(traceCtx.traceId)}`,
                    },
                  ],
                  isError: true,
                  ...(mapped && !outputSchemaFor(name)
                    ? {
                        structuredContent: {
                          troubleshooting: troubleshootingHint(mapped, traceCtx.traceId),
                          traceId: traceCtx.traceId,
                        },
                      }
                    : {}),
                },
                correlationId,
              ),
              traceCtx,
            );
          } finally {
            await progress?.settle();
          }
        },
      ),
    );
  });

  server.setRequestHandler(ListPromptsRequestSchema, async () => ({
    prompts: PROMPT_DEFINITIONS.map((p) => ({
      name: p.name,
      description: p.description,
      arguments: p.arguments.map((a) => ({
        name: a.name,
        description: a.description,
        required: a.required,
      })),
    })),
  }));

  server.setRequestHandler(GetPromptRequestSchema, async (request) => {
    const { name, arguments: args = {} } = request.params;
    const result = getPrompt(name, args as Record<string, string | undefined>);
    return {
      description: result.description,
      messages: result.messages,
    };
  });

  return server;
}

const server = createMindVaultMcpServer();

if (!process.env.VITEST && !MOCK) {
  void checkContractBindings({
    contractId: REGISTRY_CONTRACT_ID,
    rpcUrl: SOROBAN_RPC_URL,
    networkPassphrase: REGISTRY_NETWORK_PASSPHRASE,
    network: STELLAR_NETWORK,
  })
    .then((result: { status: string; message: string }) => {
      if (result.status === "mismatch") logger.warn(`MindVault MCP: ${result.message}`);
    })
    .catch(() => {});
}

export { server };

let shuttingDown = false;

async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;

  try {
    saveState();
    await server.close();
  } catch {
    void 0;
  }

  const exitCode = signal === "SIGINT" ? 130 : 0;
  process.exit(exitCode);
}

// Streamable HTTP mode (#417): `--transport http --port <n>` with a bearer
// token in MCP_HTTP_AUTH_TOKEN. Bound to 127.0.0.1 by default. Diagnostics go
// to stderr because stdout is not used by this transport.
async function startHttpMode(host: string, port: number): Promise<void> {
  const log = (message: string) => process.stderr.write(`[mindvault-mcp] ${message}\n`);
  let running: Awaited<ReturnType<typeof startHttpTransport>>;
  try {
    running = await startHttpTransport({
      createServer: createMindVaultMcpServer,
      authToken: process.env.MCP_HTTP_AUTH_TOKEN ?? "",
      host,
      port,
      log,
    });
  } catch (error) {
    log(
      `failed to start HTTP transport: ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exit(1);
  }
  log(`listening on ${running.url}`);

  let stopping = false;
  const stop = async (signal: string): Promise<void> => {
    if (stopping) return;
    stopping = true;
    try {
      saveState();
      await running.close();
    } catch {
      void 0;
    }
    process.exit(signal === "SIGINT" ? 130 : 0);
  };
  process.on("SIGINT", () => void stop("SIGINT"));
  process.on("SIGTERM", () => void stop("SIGTERM"));

  prewarmCatalogCache().catch(() => {});
}

if (!process.env.VITEST) {
  const mode = parseTransportArgs(process.argv.slice(2));
  if (mode.kind === "http") {
    await startHttpMode(mode.host, mode.port);
  } else {
    installStdioGuard();
    const transport = new StdioServerTransport();

    transport.onclose = () => shutdown("transport-close");
    transport.onerror = () => shutdown("transport-error");

    process.on("SIGINT", () => shutdown("SIGINT"));
    process.on("SIGTERM", () => shutdown("SIGTERM"));

    process.stdin.on("end", () => shutdown("stdin-EOF"));

    // Best-effort catalog cache pre-warm (#882). Fire-and-forget: never blocks
    // startup and never crashes the process if the API is unreachable — a
    // failed pre-warm just means the first mindvault_browse pays the normal
    // cold-cache cost, which is the status quo this is improving on, not a
    // regression.
    prewarmCatalogCache().catch(() => {});

    await server.connect(transport);
  }
}
