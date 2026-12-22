import React from "react";
import { PurchasesDashboard } from "../components/PurchasesDashboard.js";
import { ErrorBoundary } from "../components/ErrorBoundary.js";

export interface PurchasesPageProps {
  initialWallet: string;
}

export default function PurchasesPage({ initialWallet }: PurchasesPageProps) {
  return (
    <ErrorBoundary name="PurchasesDashboard" compact>
      <PurchasesDashboard initialWallet={initialWallet} />
    </ErrorBoundary>
  );
}
