import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { CreatorDashboard, type DashboardResource, hasDivergence } from "./CreatorDashboard.js";
import { fetchMyResources } from "../api/resources.js";

vi.mock("../api/resources.js", () => ({
  fetchMyResources: vi.fn(),
  batchSetPrice: vi.fn(),
}));

// ExplorerLink transitively imports @mindvault/registry-client which is not
// resolvable in the jsdom test environment — stub it out at the module level.
vi.mock("./ExplorerLink.js", () => ({
  ExplorerLink: ({ children }: { children?: React.ReactNode }) => <>{children}</>,
}));

function resource(overrides: Partial<DashboardResource> = {}): DashboardResource {
  return {
    id: "1",
    title: "Atlas of Stellar Networks",
    price: "5.00",
    resourceType: "file",
    walletAddress: "GABC",
    verificationStatus: "verified",
    onchainStatus: "registered",
    listed: true,
    accessUrl: "https://example.com/resource/1",
    ...overrides,
  };
}

function renderDashboard(extras: Partial<Parameters<typeof CreatorDashboard>[0]> = {}) {
  const onEditPrice = vi.fn();
  const onTransferOwnership = vi.fn();
  const onRegister = vi.fn();
  render(
    <CreatorDashboard
      apiKey="test-key"
      onEditPrice={onEditPrice}
      onTransferOwnership={onTransferOwnership}
      onRegister={onRegister}
      {...extras}
    />,
  );
  return { onEditPrice, onTransferOwnership, onRegister };
}

// ---------------------------------------------------------------------------
// Existing baseline tests (preserved)
// ---------------------------------------------------------------------------

describe("CreatorDashboard — baseline", () => {
  beforeEach(() => {
    vi.mocked(fetchMyResources).mockReset();
  });

  it("shows the empty state when the creator has no resources", async () => {
    vi.mocked(fetchMyResources).mockResolvedValue([]);

    renderDashboard();

    expect(await screen.findByText("No resources yet")).toBeInTheDocument();
  });

  it("renders owned resources with their verification, on-chain, and listing state", async () => {
    vi.mocked(fetchMyResources).mockResolvedValue([resource()]);

    renderDashboard();

    expect(await screen.findByText("Atlas of Stellar Networks")).toBeInTheDocument();
    expect(screen.getByText("5.00 USDC")).toBeInTheDocument();
    expect(screen.getByText("verified")).toBeInTheDocument();
    expect(screen.getByText("registered")).toBeInTheDocument();
    expect(screen.getByText("listed")).toBeInTheDocument();
  });

  it("shows a Register entry point only when verified but not yet on-chain", async () => {
    vi.mocked(fetchMyResources).mockResolvedValue([
      resource({ id: "needs-register", onchainStatus: "none" }),
    ]);

    renderDashboard();

    expect(await screen.findByRole("button", { name: "Register" })).toBeInTheDocument();
  });

  it("calls onEditPrice and onTransferOwnership with the selected resource", async () => {
    vi.mocked(fetchMyResources).mockResolvedValue([resource()]);
    const { onEditPrice, onTransferOwnership } = renderDashboard();

    await userEvent.click(await screen.findByRole("button", { name: "Edit price" }));
    expect(onEditPrice).toHaveBeenCalledWith(expect.objectContaining({ id: "1" }));

    await userEvent.click(screen.getByRole("button", { name: "Transfer" }));
    expect(onTransferOwnership).toHaveBeenCalledWith(expect.objectContaining({ id: "1" }));
  });
});

// ---------------------------------------------------------------------------
// Filter tabs
// ---------------------------------------------------------------------------

describe("CreatorDashboard — filter tabs", () => {
  beforeEach(() => {
    vi.mocked(fetchMyResources).mockReset();
  });

  it("renders all four filter tabs", async () => {
    vi.mocked(fetchMyResources).mockResolvedValue([resource()]);
    renderDashboard();
    await screen.findByText("Atlas of Stellar Networks");

    const tablist = screen.getByRole("tablist");
    expect(within(tablist).getByRole("tab", { name: "All" })).toBeInTheDocument();
    expect(within(tablist).getByRole("tab", { name: "Listed" })).toBeInTheDocument();
    expect(within(tablist).getByRole("tab", { name: "Unlisted" })).toBeInTheDocument();
    expect(within(tablist).getByRole("tab", { name: "Pending on-chain" })).toBeInTheDocument();
  });

  it("filters to listed resources only", async () => {
    vi.mocked(fetchMyResources).mockResolvedValue([
      resource({ id: "L", title: "Listed One", listed: true }),
      resource({ id: "U", title: "Unlisted One", listed: false }),
    ]);
    renderDashboard();
    await screen.findByText("Listed One");

    await userEvent.click(screen.getByRole("tab", { name: "Listed" }));

    expect(screen.getByText("Listed One")).toBeInTheDocument();
    expect(screen.queryByText("Unlisted One")).not.toBeInTheDocument();
  });

  it("filters to unlisted resources only", async () => {
    vi.mocked(fetchMyResources).mockResolvedValue([
      resource({ id: "L", title: "Listed One", listed: true }),
      resource({ id: "U", title: "Unlisted One", listed: false }),
    ]);
    renderDashboard();
    await screen.findByText("Listed One");

    await userEvent.click(screen.getByRole("tab", { name: "Unlisted" }));

    expect(screen.queryByText("Listed One")).not.toBeInTheDocument();
    expect(screen.getByText("Unlisted One")).toBeInTheDocument();
  });

  it("filters to pending on-chain resources", async () => {
    vi.mocked(fetchMyResources).mockResolvedValue([
      resource({ id: "R", title: "Registered", onchainStatus: "registered" }),
      resource({
        id: "P",
        title: "Pending Chain",
        onchainStatus: "pending",
        verificationStatus: "verified",
      }),
    ]);
    renderDashboard();
    await screen.findByText("Registered");

    await userEvent.click(screen.getByRole("tab", { name: "Pending on-chain" }));

    expect(screen.queryByText("Registered")).not.toBeInTheDocument();
    expect(screen.getByText("Pending Chain")).toBeInTheDocument();
  });

  it("shows an empty message when no resources match the active filter", async () => {
    vi.mocked(fetchMyResources).mockResolvedValue([
      resource({ id: "L", title: "Listed One", listed: true }),
    ]);
    renderDashboard();
    await screen.findByText("Listed One");

    await userEvent.click(screen.getByRole("tab", { name: "Unlisted" }));

    expect(screen.getByText("No resources match this filter.")).toBeInTheDocument();
  });

  it("'All' tab is selected by default", async () => {
    vi.mocked(fetchMyResources).mockResolvedValue([resource()]);
    renderDashboard();
    await screen.findByText("Atlas of Stellar Networks");

    expect(screen.getByRole("tab", { name: "All" })).toHaveAttribute("aria-selected", "true");
  });
});

// ---------------------------------------------------------------------------
// Multi-select
// ---------------------------------------------------------------------------

describe("CreatorDashboard — multi-select", () => {
  beforeEach(() => {
    vi.mocked(fetchMyResources).mockReset();
  });

  it("individual row checkboxes toggle selection state", async () => {
    vi.mocked(fetchMyResources).mockResolvedValue([
      resource({ id: "1", title: "Resource A" }),
      resource({ id: "2", title: "Resource B" }),
    ]);
    renderDashboard();
    await screen.findByText("Resource A");

    const checkboxA = screen.getByRole("checkbox", { name: "Select Resource A" });
    expect(checkboxA).not.toBeChecked();

    await userEvent.click(checkboxA);
    expect(checkboxA).toBeChecked();

    await userEvent.click(checkboxA);
    expect(checkboxA).not.toBeChecked();
  });

  it("select-all checkbox selects and deselects all visible rows", async () => {
    vi.mocked(fetchMyResources).mockResolvedValue([
      resource({ id: "1", title: "Resource A" }),
      resource({ id: "2", title: "Resource B" }),
    ]);
    renderDashboard();
    await screen.findByText("Resource A");

    const selectAll = screen.getByRole("checkbox", { name: "Select all visible resources" });
    await userEvent.click(selectAll);

    expect(screen.getByRole("checkbox", { name: "Select Resource A" })).toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Select Resource B" })).toBeChecked();

    await userEvent.click(selectAll);
    expect(screen.getByRole("checkbox", { name: "Select Resource A" })).not.toBeChecked();
    expect(screen.getByRole("checkbox", { name: "Select Resource B" })).not.toBeChecked();
  });

  it("shows the bulk action bar only when at least one row is selected", async () => {
    vi.mocked(fetchMyResources).mockResolvedValue([resource()]);
    renderDashboard();
    await screen.findByText("Atlas of Stellar Networks");

    expect(screen.queryByRole("region", { name: "Bulk actions" })).not.toBeInTheDocument();

    await userEvent.click(
      screen.getByRole("checkbox", { name: "Select Atlas of Stellar Networks" }),
    );
    expect(screen.getByRole("region", { name: "Bulk actions" })).toBeInTheDocument();
  });

  it("'Clear selection' button deselects all rows and hides the bulk bar", async () => {
    vi.mocked(fetchMyResources).mockResolvedValue([resource()]);
    renderDashboard();
    await screen.findByText("Atlas of Stellar Networks");

    await userEvent.click(
      screen.getByRole("checkbox", { name: "Select Atlas of Stellar Networks" }),
    );
    expect(screen.getByRole("region", { name: "Bulk actions" })).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Clear selection" }));
    expect(screen.queryByRole("region", { name: "Bulk actions" })).not.toBeInTheDocument();
  });

  it("switching filter tabs clears selection", async () => {
    vi.mocked(fetchMyResources).mockResolvedValue([
      resource({ id: "1", title: "Listed One", listed: true }),
      resource({ id: "2", title: "Unlisted One", listed: false }),
    ]);
    renderDashboard();
    await screen.findByText("Listed One");

    await userEvent.click(screen.getByRole("checkbox", { name: "Select Listed One" }));
    expect(screen.getByRole("region", { name: "Bulk actions" })).toBeInTheDocument();

    await userEvent.click(screen.getByRole("tab", { name: "Unlisted" }));
    expect(screen.queryByRole("region", { name: "Bulk actions" })).not.toBeInTheDocument();
  });
});

// ---------------------------------------------------------------------------
// Bulk price update
// ---------------------------------------------------------------------------

describe("CreatorDashboard — bulk price update", () => {
  beforeEach(() => {
    vi.mocked(fetchMyResources).mockReset();
  });

  it("calls onBulkPriceUpdate with selected IDs and entered price", async () => {
    vi.mocked(fetchMyResources).mockResolvedValue([
      resource({ id: "1", title: "Resource A" }),
      resource({ id: "2", title: "Resource B" }),
    ]);
    const onBulkPriceUpdate = vi.fn().mockResolvedValue({ succeeded: ["1", "2"], failed: [] });
    renderDashboard({ onBulkPriceUpdate });
    await screen.findByText("Resource A");

    await userEvent.click(screen.getByRole("checkbox", { name: "Select Resource A" }));
    await userEvent.click(screen.getByRole("checkbox", { name: "Select Resource B" }));

    const priceInput = screen.getByLabelText("New price (USDC)");
    await userEvent.clear(priceInput);
    await userEvent.type(priceInput, "7.50");

    await userEvent.click(screen.getByRole("button", { name: /apply price/i }));

    expect(onBulkPriceUpdate).toHaveBeenCalledWith(expect.arrayContaining(["1", "2"]), "7.50");
  });

  it("shows success summary after bulk update", async () => {
    vi.mocked(fetchMyResources).mockResolvedValue([resource({ id: "1", title: "Resource A" })]);
    const onBulkPriceUpdate = vi.fn().mockResolvedValue({ succeeded: ["1"], failed: [] });
    renderDashboard({ onBulkPriceUpdate });
    await screen.findByText("Resource A");

    await userEvent.click(screen.getByRole("checkbox", { name: "Select Resource A" }));
    await userEvent.type(screen.getByLabelText("New price (USDC)"), "3.00");
    await userEvent.click(screen.getByRole("button", { name: /apply price/i }));

    expect(await screen.findByRole("status")).toHaveTextContent("1 updated");
  });

  it("reports partial failures in bulk update", async () => {
    vi.mocked(fetchMyResources).mockResolvedValue([
      resource({ id: "1", title: "Resource A" }),
      resource({ id: "2", title: "Resource B" }),
    ]);
    const onBulkPriceUpdate = vi
      .fn()
      .mockResolvedValue({ succeeded: ["1"], failed: [{ id: "2", error: "tx failed" }] });
    renderDashboard({ onBulkPriceUpdate });
    await screen.findByText("Resource A");

    await userEvent.click(screen.getByRole("checkbox", { name: "Select Resource A" }));
    await userEvent.click(screen.getByRole("checkbox", { name: "Select Resource B" }));
    await userEvent.type(screen.getByLabelText("New price (USDC)"), "4.00");
    await userEvent.click(screen.getByRole("button", { name: /apply price/i }));

    const status = await screen.findByRole("status");
    expect(status).toHaveTextContent("1 updated");
    expect(status).toHaveTextContent("1 failed");
  });

  it("displays an error alert when the bulk call throws", async () => {
    vi.mocked(fetchMyResources).mockResolvedValue([resource()]);
    const onBulkPriceUpdate = vi.fn().mockRejectedValue(new Error("Network timeout"));
    renderDashboard({ onBulkPriceUpdate });
    await screen.findByText("Atlas of Stellar Networks");

    await userEvent.click(
      screen.getByRole("checkbox", { name: "Select Atlas of Stellar Networks" }),
    );
    await userEvent.type(screen.getByLabelText("New price (USDC)"), "2.00");
    await userEvent.click(screen.getByRole("button", { name: /apply price/i }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Network timeout");
  });

  it("disables Apply price button while submitting", async () => {
    const user = userEvent.setup();
    vi.mocked(fetchMyResources).mockResolvedValue([resource()]);
    let resolve!: (v: { succeeded: string[]; failed: [] }) => void;
    const onBulkPriceUpdate = vi.fn().mockReturnValue(
      new Promise((r) => {
        resolve = r;
      }),
    );
    renderDashboard({ onBulkPriceUpdate });
    await screen.findByText("Atlas of Stellar Networks");

    await user.click(screen.getByRole("checkbox", { name: "Select Atlas of Stellar Networks" }));
    // Bulk bar must be visible before proceeding
    const bulkRegion = screen.getByRole("region", { name: "Bulk actions" });
    expect(bulkRegion).toBeInTheDocument();

    // Set price via the controlled input directly to avoid userEvent.type
    // clearing selection via spurious change events on number inputs
    const priceInput = within(bulkRegion).getByLabelText("New price (USDC)");
    await user.clear(priceInput);
    await user.keyboard("1.00");

    // Confirm the apply button is enabled with a price value
    const applyBtn = within(bulkRegion).getByRole("button", { name: /apply price/i });
    expect(applyBtn).not.toBeDisabled();

    // Start the submission — do not await so the promise stays pending
    void user.click(applyBtn);

    // Wait for the submitting label to appear
    expect(await screen.findByText("Applying…")).toBeInTheDocument();
    // The Apply button is disabled during submission (aria-label stays static,
    // so query by its disabled state via the text content we confirmed above)
    const applyBtnDuringSubmit = screen.getByRole("button", { name: /apply price.*selected/i });
    expect(applyBtnDuringSubmit).toBeDisabled();

    resolve({ succeeded: ["1"], failed: [] });
  });
});

// ---------------------------------------------------------------------------
// Divergence warnings
// ---------------------------------------------------------------------------

describe("hasDivergence utility", () => {
  it("returns false for a resource not registered on-chain", () => {
    expect(hasDivergence(resource({ onchainStatus: "none", onchainPrice: "5.00" }))).toBe(false);
  });

  it("returns false when DB and on-chain prices match", () => {
    expect(
      hasDivergence(resource({ price: "5.00", onchainPrice: "5.00", onchainStatus: "registered" })),
    ).toBe(false);
  });

  it("returns true when DB price differs from on-chain price", () => {
    expect(
      hasDivergence(resource({ price: "5.00", onchainPrice: "3.00", onchainStatus: "registered" })),
    ).toBe(true);
  });

  it("returns true when DB creator differs from on-chain creator", () => {
    expect(
      hasDivergence(
        resource({
          walletAddress: "GNEW",
          onchainCreator: "GOLD",
          onchainStatus: "registered",
        }),
      ),
    ).toBe(true);
  });
});

describe("CreatorDashboard — divergence warnings", () => {
  beforeEach(() => {
    vi.mocked(fetchMyResources).mockReset();
  });

  it("shows the global divergence alert banner when any resource has price drift", async () => {
    vi.mocked(fetchMyResources).mockResolvedValue([
      resource({ id: "D", price: "5.00", onchainPrice: "3.00", onchainStatus: "registered" }),
    ]);
    renderDashboard();
    await screen.findByText("Atlas of Stellar Networks");

    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("DB price");
    expect(alert).toHaveTextContent("on-chain registry");
  });

  it("does NOT show the divergence banner when all prices are in sync", async () => {
    vi.mocked(fetchMyResources).mockResolvedValue([
      resource({ price: "5.00", onchainPrice: "5.00", onchainStatus: "registered" }),
    ]);
    renderDashboard();
    await screen.findByText("Atlas of Stellar Networks");

    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("renders a warning icon on the diverged row", async () => {
    vi.mocked(fetchMyResources).mockResolvedValue([
      resource({ id: "D", price: "5.00", onchainPrice: "2.00", onchainStatus: "registered" }),
    ]);
    renderDashboard();
    await screen.findByText("Atlas of Stellar Networks");

    expect(screen.getByRole("img", { name: "Price divergence warning" })).toBeInTheDocument();
  });

  it("shows the on-chain price alongside the DB price for a diverged row", async () => {
    vi.mocked(fetchMyResources).mockResolvedValue([
      resource({ id: "D", price: "5.00", onchainPrice: "2.00", onchainStatus: "registered" }),
    ]);
    renderDashboard();
    await screen.findByText("Atlas of Stellar Networks");

    expect(screen.getByText("5.00 USDC")).toBeInTheDocument();
    expect(screen.getByText("on-chain: 2.00 USDC")).toBeInTheDocument();
  });

  it("shows a Sync button on the diverged row that calls onEditPrice", async () => {
    vi.mocked(fetchMyResources).mockResolvedValue([
      resource({ id: "D", price: "5.00", onchainPrice: "2.00", onchainStatus: "registered" }),
    ]);
    const { onEditPrice } = renderDashboard();
    await screen.findByText("Atlas of Stellar Networks");

    const syncBtn = screen.getByRole("button", { name: /sync price/i });
    expect(syncBtn).toBeInTheDocument();
    await userEvent.click(syncBtn);
    expect(onEditPrice).toHaveBeenCalledWith(expect.objectContaining({ id: "D" }));
  });

  it("does not show a Sync button on a row with matching prices", async () => {
    vi.mocked(fetchMyResources).mockResolvedValue([
      resource({ price: "5.00", onchainPrice: "5.00", onchainStatus: "registered" }),
    ]);
    renderDashboard();
    await screen.findByText("Atlas of Stellar Networks");

    expect(screen.queryByRole("button", { name: /sync/i })).not.toBeInTheDocument();
  });
});
