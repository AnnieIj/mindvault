const API_BASE = import.meta.env.VITE_API_URL ?? "";

export interface AgentActivity {
  id: string;
  resourceTitle: string;
  isOriginal: boolean;
  confidence: number;
  flags: string[];
  checkedAt: string;
}

/** Balance of one asset held by the platform agent wallet, as a decimal string. */
export interface AgentBalance {
  asset: "XLM" | "USDC";
  amount: string;
}

/** Reachability and round-trip latency of one upstream dependency. */
export interface AgentServiceHealth {
  name: string;
  reachable: boolean;
  latencyMs: number | null;
  checkedAt?: string;
}

/**
 * Optional live health data. Older servers omit this block entirely, so
 * every consumer must treat it as absent rather than assume it is present.
 */
export interface AgentHealth {
  balances?: AgentBalance[];
  services?: AgentServiceHealth[];
}

export interface AgentStatus {
  agent: {
    name: string;
    walletAddress: string;
    network: string;
    endpoint: string;
    pricePerVerification: string;
    currency: string;
    status: string;
  };
  stats: {
    totalVerifications: number;
    verified: number;
    rejected: number;
    totalEarned: string;
    avgConfidence: string;
  };
  recentActivity: AgentActivity[];
  health?: AgentHealth;
}

/** Fetch public verification-agent stats from `GET /agent/status` (issue #221). */
export async function fetchAgentStatus(signal?: AbortSignal): Promise<AgentStatus> {
  const res = await fetch(`${API_BASE}/agent/status`, { signal });
  if (!res.ok) throw new Error("Failed to load agent status");
  return res.json();
}
