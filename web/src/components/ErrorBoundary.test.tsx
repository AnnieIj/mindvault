import React from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, it, expect, vi, afterEach } from "vitest";
import { ErrorBoundary } from "./ErrorBoundary.js";
import { captureException } from "../lib/sentry.js";
import { clearCatalogCache } from "../lib/catalogCache.js";

vi.mock("../lib/sentry.js", () => ({ captureException: vi.fn() }));
vi.mock("../lib/catalogCache.js", () => ({ clearCatalogCache: vi.fn(() => 0) }));

function Bomb({ shouldThrow }: { shouldThrow: boolean }) {
  if (shouldThrow) throw new Error("💥");
  return <p>all good</p>;
}

describe("ErrorBoundary", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.mocked(captureException).mockClear();
    vi.mocked(clearCatalogCache).mockClear();
  });

  it("renders children when no error occurs", () => {
    render(
      <ErrorBoundary>
        <p>hello</p>
      </ErrorBoundary>,
    );

    expect(screen.getByText("hello")).toBeInTheDocument();
  });

  it("shows fallback UI on uncaught error", () => {
    // Suppress error log from the caught exception
    vi.spyOn(console, "error").mockImplementation(() => {});

    render(
      <ErrorBoundary>
        <Bomb shouldThrow={true} />
      </ErrorBoundary>,
    );

    expect(screen.getByText("Something went wrong")).toBeInTheDocument();
    expect(screen.getByText(/Try again/)).toBeInTheDocument();
  });

  it("calls onError when provided", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const onError = vi.fn();

    render(
      <ErrorBoundary onError={onError}>
        <Bomb shouldThrow={true} />
      </ErrorBoundary>,
    );

    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledWith(expect.any(Error), expect.any(Object));
  });

  it("renders custom fallback when provided", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});

    render(
      <ErrorBoundary fallback={<div>Custom fallback</div>}>
        <Bomb shouldThrow={true} />
      </ErrorBoundary>,
    );

    expect(screen.getByText("Custom fallback")).toBeInTheDocument();
  });

  it("reload button resets error state with non-throwing child", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});

    function Controlled() {
      const [throwErr, setThrowErr] = React.useState(true);
      return (
        <>
          <button onClick={() => setThrowErr(false)}>Fix it</button>
          <ErrorBoundary>
            <Bomb shouldThrow={throwErr} />
          </ErrorBoundary>
        </>
      );
    }

    const user = userEvent.setup();
    render(<Controlled />);

    await screen.findByText("Something went wrong");

    // Fix the error source first, THEN reload
    await user.click(screen.getByRole("button", { name: "Fix it" }));
    await user.click(screen.getByRole("button", { name: "Retry" }));

    expect(await screen.findByText("all good")).toBeInTheDocument();
  });

  it("shows an incident ID and reports the error to Sentry with it", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});

    render(
      <ErrorBoundary name="TestBoundary">
        <Bomb shouldThrow={true} />
      </ErrorBoundary>,
    );

    const incidentEl = screen.getByTestId("incident-id");
    const incidentId = incidentEl.textContent ?? "";
    expect(incidentId).toMatch(/^INC-[A-Z0-9]+-[A-Z0-9]+$/);

    expect(captureException).toHaveBeenCalledTimes(1);
    expect(captureException).toHaveBeenCalledWith(
      expect.any(Error),
      expect.objectContaining({
        incidentId,
        tags: { boundary: "TestBoundary" },
      }),
    );
  });

  it("isolates a nested boundary failure while siblings keep rendering", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});

    render(
      <>
        <p>navigation</p>
        <ErrorBoundary compact name="Widget">
          <Bomb shouldThrow={true} />
        </ErrorBoundary>
        <p>catalog</p>
      </>,
    );

    expect(screen.getByText("navigation")).toBeInTheDocument();
    expect(screen.getByText("catalog")).toBeInTheDocument();
    expect(screen.getByText("This section failed to load")).toBeInTheDocument();
  });

  it("'Clear cached catalog & reload' purges catalog cache and reloads", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const reload = vi.fn();
    vi.stubGlobal("location", { ...window.location, reload });
    vi.mocked(clearCatalogCache).mockReturnValue(2);

    const user = userEvent.setup();
    render(
      <ErrorBoundary>
        <Bomb shouldThrow={true} />
      </ErrorBoundary>,
    );

    await user.click(screen.getByRole("button", { name: "Clear cached catalog & reload" }));

    expect(clearCatalogCache).toHaveBeenCalledTimes(1);
    expect(reload).toHaveBeenCalledTimes(1);
  });
});
