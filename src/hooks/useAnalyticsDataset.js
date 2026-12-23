import { useEffect } from "react";
import { analyticsClient } from "../worker/analyticsClient";

// The dashboard and sender share immutable arrays from useSolveSessions.
// Wait for hydration so the first worker snapshot contains durable state.
export function useAnalyticsDataset({ solvesByEvent, competitions, ready, client = analyticsClient }) {
  useEffect(() => {
    if (!ready) return;
    client.setDataset({ solvesByEvent, competitions }, { immutable: true });
  }, [solvesByEvent, competitions, ready, client]);
}
