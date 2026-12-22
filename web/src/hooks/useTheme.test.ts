import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { useTheme } from "./useTheme.js";

const STORAGE_KEY = "mindvault-theme";

// jsdom shims matchMedia as a no-op in setup.ts. We replace it per-describe
// block so we can control prefers-color-scheme.
function mockMatchMedia(prefersDark: boolean) {
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches: query === "(prefers-color-scheme: dark)" ? prefersDark : false,
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
}

beforeEach(() => {
  localStorage.clear();
  document.documentElement.classList.remove("dark");
});

afterEach(() => {
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// Initial hydration
// ---------------------------------------------------------------------------

describe("initial hydration", () => {
  it("reads 'dark' from localStorage and applies the dark class", () => {
    localStorage.setItem(STORAGE_KEY, "dark");
    mockMatchMedia(false);

    const { result } = renderHook(() => useTheme());

    expect(result.current.theme).toBe("dark");
    expect(document.documentElement.classList.contains("dark")).toBe(true);
  });

  it("reads 'light' from localStorage and does NOT apply the dark class", () => {
    localStorage.setItem(STORAGE_KEY, "light");
    mockMatchMedia(true); // OS prefers dark, but persisted value wins

    const { result } = renderHook(() => useTheme());

    expect(result.current.theme).toBe("light");
    expect(document.documentElement.classList.contains("dark")).toBe(false);
  });

  it("falls back to OS dark preference when no value is persisted", () => {
    mockMatchMedia(true);

    const { result } = renderHook(() => useTheme());

    expect(result.current.theme).toBe("dark");
    expect(document.documentElement.classList.contains("dark")).toBe(true);
  });

  it("falls back to light when no value is persisted and OS prefers light", () => {
    mockMatchMedia(false);

    const { result } = renderHook(() => useTheme());

    expect(result.current.theme).toBe("light");
    expect(document.documentElement.classList.contains("dark")).toBe(false);
  });

  it("ignores an invalid value in localStorage and falls back to OS preference", () => {
    localStorage.setItem(STORAGE_KEY, "sepia"); // not a valid Theme value
    mockMatchMedia(false);

    const { result } = renderHook(() => useTheme());

    expect(result.current.theme).toBe("light");
  });
});

// ---------------------------------------------------------------------------
// Toggle & persistence
// ---------------------------------------------------------------------------

describe("toggle and persistence", () => {
  it("toggles from light to dark and persists the new value", () => {
    localStorage.setItem(STORAGE_KEY, "light");
    mockMatchMedia(false);

    const { result } = renderHook(() => useTheme());
    expect(result.current.theme).toBe("light");

    act(() => result.current.toggleTheme());

    expect(result.current.theme).toBe("dark");
    expect(localStorage.getItem(STORAGE_KEY)).toBe("dark");
    expect(document.documentElement.classList.contains("dark")).toBe(true);
  });

  it("toggles from dark to light and persists the new value", () => {
    localStorage.setItem(STORAGE_KEY, "dark");
    mockMatchMedia(false);

    const { result } = renderHook(() => useTheme());
    expect(result.current.theme).toBe("dark");

    act(() => result.current.toggleTheme());

    expect(result.current.theme).toBe("light");
    expect(localStorage.getItem(STORAGE_KEY)).toBe("light");
    expect(document.documentElement.classList.contains("dark")).toBe(false);
  });

  it("removes the dark class when switching back to light", () => {
    localStorage.setItem(STORAGE_KEY, "dark");
    mockMatchMedia(false);
    document.documentElement.classList.add("dark"); // simulate pre-hydration script

    const { result } = renderHook(() => useTheme());

    act(() => result.current.toggleTheme());

    expect(document.documentElement.classList.contains("dark")).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Cross-tab sync via storage event
// ---------------------------------------------------------------------------

describe("cross-tab sync", () => {
  it("switches to dark when another tab writes 'dark' to localStorage", () => {
    localStorage.setItem(STORAGE_KEY, "light");
    mockMatchMedia(false);

    const { result } = renderHook(() => useTheme());
    expect(result.current.theme).toBe("light");

    act(() => {
      window.dispatchEvent(
        new StorageEvent("storage", {
          key: STORAGE_KEY,
          newValue: "dark",
          storageArea: localStorage,
        }),
      );
    });

    expect(result.current.theme).toBe("dark");
    expect(document.documentElement.classList.contains("dark")).toBe(true);
  });

  it("switches to light when another tab writes 'light' to localStorage", () => {
    localStorage.setItem(STORAGE_KEY, "dark");
    mockMatchMedia(false);
    document.documentElement.classList.add("dark");

    const { result } = renderHook(() => useTheme());
    expect(result.current.theme).toBe("dark");

    act(() => {
      window.dispatchEvent(
        new StorageEvent("storage", {
          key: STORAGE_KEY,
          newValue: "light",
          storageArea: localStorage,
        }),
      );
    });

    expect(result.current.theme).toBe("light");
    expect(document.documentElement.classList.contains("dark")).toBe(false);
  });

  it("ignores storage events for unrelated keys", () => {
    localStorage.setItem(STORAGE_KEY, "light");
    mockMatchMedia(false);

    const { result } = renderHook(() => useTheme());

    act(() => {
      window.dispatchEvent(
        new StorageEvent("storage", {
          key: "some-other-key",
          newValue: "dark",
          storageArea: localStorage,
        }),
      );
    });

    expect(result.current.theme).toBe("light");
  });

  it("ignores storage events with an invalid newValue", () => {
    localStorage.setItem(STORAGE_KEY, "light");
    mockMatchMedia(false);

    const { result } = renderHook(() => useTheme());

    act(() => {
      window.dispatchEvent(
        new StorageEvent("storage", {
          key: STORAGE_KEY,
          newValue: "sepia",
          storageArea: localStorage,
        }),
      );
    });

    expect(result.current.theme).toBe("light");
  });

  it("removes the storage listener on unmount", () => {
    mockMatchMedia(false);
    const removeSpy = vi.spyOn(window, "removeEventListener");

    const { unmount } = renderHook(() => useTheme());
    unmount();

    expect(removeSpy).toHaveBeenCalledWith("storage", expect.any(Function));
  });
});
