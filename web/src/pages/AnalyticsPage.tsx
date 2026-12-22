import React from "react";
import { AnalyticsDashboard } from "../components/AnalyticsDashboard.js";
import { ErrorBoundary } from "../components/ErrorBoundary.js";

export interface AnalyticsPageProps {
  apiKey: string;
  onBackToCatalog: () => void;
}

export default function AnalyticsPage({ apiKey, onBackToCatalog }: AnalyticsPageProps) {
  if (!apiKey) {
    return (
      <div className="rounded-xl border border-gray-200 bg-white p-8 text-center shadow-sm dark:border-gray-700 dark:bg-gray-800">
        <h2 className="text-lg font-semibold text-gray-900 dark:text-gray-100">
          Creator Analytics
        </h2>
        <p className="mt-2 text-sm text-gray-500 dark:text-gray-400">
          Configure a publisher API key to inspect your sales and earnings analytics.
        </p>
        <button
          type="button"
          onClick={onBackToCatalog}
          className="mt-4 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-medium text-white hover:bg-indigo-700"
        >
          Back to Catalog
        </button>
      </div>
    );
  }

  return (
    <ErrorBoundary name="AnalyticsDashboard" compact>
      <AnalyticsDashboard apiKey={apiKey} />
    </ErrorBoundary>
  );
}
