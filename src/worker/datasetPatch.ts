import type { SolveChange, SolvesByEvent } from "./protocol";

// The hook creates new flat arrays but preserves unchanged React row objects.
// Match positions, including ties and duplicates. IDs alone cannot detect edits.
export function changedRange(
  event: string, before: SolvesByEvent[string], after: SolvesByEvent[string]
): SolveChange | null {
  if (before === after) return null;
  const common = Math.min(before.length, after.length);
  let start = 0;
  while (start < common && before[start] === after[start]) start++;
  if (start === before.length && start === after.length) return null;
  let end = before.length;
  let nextEnd = after.length;
  while (end > start && nextEnd > start && before[end - 1] === after[nextEnd - 1]) {
    end--;
    nextEnd--;
  }
  return { event, start, remove: end - start, insert: after.slice(start, nextEnd) };
}
