import type { ModelMetrics, ModelId } from "../src/analytics/modelComparison";
import type { PredictionActualPair } from "../src/analytics/mlEvaluation";

// Pair by fold position and check the label as well. IDs can repeat.
// An unavailable forecast excludes that target from every method.
export function matchedForecasts(metrics: ModelMetrics[]) {
  const matched = new Map<ModelId, PredictionActualPair[]>();
  if (!metrics.length) return matched;
  const targets = metrics[0].cases;
  for (const m of metrics) {
    if (matched.has(m.modelId) || m.cases.length !== targets.length) {
      throw new Error("Incompatible methods or fold counts");
    }
    matched.set(m.modelId, []);
  }
  for (const [i, target] of targets.entries()) {
    const cases = metrics.map(m => m.cases[i]);
    if (cases.some(c => c.competitionId !== target.competitionId ||
        c.date !== target.date || c.actualAverageMs !== target.actualAverageMs)) {
      throw new Error("Misaligned forecast targets");
    }
    if (cases.some(c => c.predictedMs === null)) continue;
    for (const [j, c] of cases.entries()) {
      if (!Number.isFinite(c.predictedMs)) throw new Error("Nonfinite forecast");
      matched.get(metrics[j].modelId)!.push({ actual: c.actualAverageMs, predicted: c.predictedMs! });
    }
  }
  return matched;
}
