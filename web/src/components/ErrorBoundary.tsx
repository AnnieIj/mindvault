import React, { Component, type ReactNode, type ErrorInfo } from "react";
import { captureException } from "../lib/sentry.js";
import { clearCatalogCache } from "../lib/catalogCache.js";

interface Props {
  children: ReactNode;
  fallback?: ReactNode;
  onError?: (error: Error, errorInfo: ErrorInfo) => void;
  /** Label used in Sentry tags to identify which boundary caught the error. */
  name?: string;
  /** Renders a small inline panel instead of a full-screen fallback (for widgets). */
  compact?: boolean;
}

interface State {
  error: Error | null;
  incidentId: string | null;
}

/** Creates a short, human-readable incident ID that users can quote to support. */
export function createIncidentId(): string {
  const random = Math.random().toString(36).slice(2, 8).toUpperCase();
  return `INC-${Date.now().toString(36).toUpperCase()}-${random}`;
}

export class ErrorBoundary extends Component<Props, State> {
  constructor(props: Props) {
    super(props);
    this.state = { error: null, incidentId: null };
  }

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { error };
  }

  componentDidCatch(error: Error, errorInfo: ErrorInfo): void {
    const incidentId = createIncidentId();
    this.setState({ incidentId });

    captureException(error, {
      incidentId,
      componentStack: errorInfo.componentStack,
      tags: this.props.name ? { boundary: this.props.name } : undefined,
    });

    this.props.onError?.(error, errorInfo);
  }

  handleRetry = () => {
    this.setState({ error: null, incidentId: null });
  };

  handleClearCacheAndReload = () => {
    clearCatalogCache();
    window.location.reload();
  };

  render() {
    if (this.state.error) {
      if (this.props.fallback) return this.props.fallback;

      const incidentLine = this.state.incidentId ? (
        <p className="text-xs text-gray-400 dark:text-gray-500">
          Incident ID:{" "}
          <code className="select-all font-mono" data-testid="incident-id">
            {this.state.incidentId}
          </code>
        </p>
      ) : null;

      const actions = (
        <div className="flex flex-wrap items-center justify-center gap-2">
          <button
            type="button"
            onClick={this.handleRetry}
            className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700 focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:ring-offset-2 dark:bg-indigo-500 dark:hover:bg-indigo-600"
          >
            Retry
          </button>
          <button
            type="button"
            onClick={this.handleClearCacheAndReload}
            className="rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:ring-offset-2 dark:border-gray-600 dark:bg-gray-800 dark:text-gray-200 dark:hover:bg-gray-700"
          >
            Clear cached catalog &amp; reload
          </button>
        </div>
      );

      if (this.props.compact) {
        return (
          <div
            role="alert"
            className="flex flex-col items-center gap-3 rounded-xl border border-red-200 bg-red-50 p-6 text-center dark:border-red-900 dark:bg-red-950"
          >
            <h2 className="text-base font-semibold text-gray-900 dark:text-gray-100">
              This section failed to load
            </h2>
            <p className="text-sm text-gray-600 dark:text-gray-400">
              The rest of the app still works. Try again, or clear the cache if this keeps
              happening.
            </p>
            {actions}
            {incidentLine}
          </div>
        );
      }

      return (
        <div
          role="alert"
          className="flex min-h-screen flex-col items-center justify-center gap-4 bg-gray-50 p-8 dark:bg-gray-900"
        >
          <div className="flex h-16 w-16 items-center justify-center rounded-2xl bg-red-50 dark:bg-red-950">
            <svg
              xmlns="http://www.w3.org/2000/svg"
              className="h-8 w-8 text-red-400 dark:text-red-500"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth={1.5}
              aria-hidden="true"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126ZM12 15.75h.007v.008H12v-.008Z"
              />
            </svg>
          </div>
          <h2 className="text-xl font-semibold text-gray-900 dark:text-gray-100">
            Something went wrong
          </h2>
          <p className="max-w-md text-center text-sm text-gray-500 dark:text-gray-400">
            An unexpected error occurred. Try again, or clear the cached catalog if the problem
            persists. Share the incident ID below with support if you need help.
          </p>
          {actions}
          {incidentLine}
        </div>
      );
    }

    return this.props.children;
  }
}
