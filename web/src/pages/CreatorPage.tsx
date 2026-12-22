import React from "react";
import { CreatorDashboard, type DashboardResource } from "../components/CreatorDashboard.js";
import { ErrorBoundary } from "../components/ErrorBoundary.js";

export interface CreatorPageProps {
  apiKey: string;
  onEditPrice: (resource: DashboardResource) => void;
  onTransferOwnership: (resource: DashboardResource) => void;
  onRegister: (resource: DashboardResource) => void;
  onBackToCatalog: () => void;
}

export default function CreatorPage({
  apiKey,
  onEditPrice,
  onTransferOwnership,
  onRegister,
  onBackToCatalog,
}: CreatorPageProps) {
  if (!apiKey) {
    return (
      <div className="rounded-xl border border-gray-200 bg-white p-8 text-center shadow-sm dark:border-gray-700 dark:bg-gray-800">
        <h2 className="text-lg font-semibold text-gray-900 dark:text-gray-100">
          Creator Dashboard
        </h2>
        <p className="mt-2 text-sm text-gray-500 dark:text-gray-400">
          Configure a publisher API key to manage your published resources.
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
    <ErrorBoundary name="CreatorDashboard" compact>
      <CreatorDashboard
        apiKey={apiKey}
        onEditPrice={onEditPrice}
        onTransferOwnership={onTransferOwnership}
        onRegister={onRegister}
      />
    </ErrorBoundary>
  );
}
