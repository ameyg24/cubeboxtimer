import { useEffect } from "react";
import { CUBE_DIMENSIONS } from "../storage/normalize";
import { analyticsClient } from "../worker/analyticsClient";

// React replaces edited rows and preserves untouched row identities. This
// lets the client compare freshly flattened arrays across sessions. Wait
// for hydration so the first worker snapshot contains durable state.
export function useAnalyticsDataset({ sessions, competitions, ready, client = analyticsClient }) {
  useEffect(() => {
    if (!ready) return;
    const solvesByEvent = {};
    CUBE_DIMENSIONS.forEach((dimension) => {
      solvesByEvent[dimension] = sessions.flatMap((session) =>
        Array.isArray(session.solves?.[dimension]) ? session.solves[dimension] : []
      );
    });
    client.setDataset({ solvesByEvent, competitions }, { immutable: true });
  }, [sessions, competitions, ready, client]);
}
