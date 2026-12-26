import { expect, it } from "vitest";
import { CUBE_DIMENSIONS, type PersistedSession, type PersistedSolve } from "../../storage/types";
import { createSessionProjection } from "../sessionProjection";

const event = "3x3x3";
const other = "4x4x4";
const row = (id: string, millis = 12000, cubeDimension = event): PersistedSolve =>
  ({ id, millis, cubeDimension, localCreatedAt: 42 });
const session = (id: string, rows: PersistedSolve[], extra: PersistedSolve[] = []): PersistedSession =>
  ({ id, solves: { [event]: rows, [other]: extra } });

it("retains every supported event and skips absent or malformed groups", () => {
  const project = createSessionProjection();
  expect(Object.keys(project([]))).toEqual([...CUBE_DIMENSIONS]);
  const bad = { id: "b", solves: { [event]: "bad" } } as unknown as PersistedSession;
  const groups = project([{ id: "a", solves: {} }, bad, session("s", [], [row("4", 42, other)])]);
  expect(groups[event]).toEqual([]);
  expect(groups[other].map(r => r.id)).toEqual(["4"]);
});

it("preserves positional duplicates and distinct objects with the same ID", () => {
  const a = row("a"), b = row("a");
  const result = createSessionProjection()([session("s", [a, b]), session("t", [a])]);
  expect(result[event]).toHaveLength(3);
  expect(result[event][0]).toBe(a);
  expect(result[event][1]).toBe(b);
  expect(result[event][2]).toBe(a);
});

it("shares a single populated session even among empty sessions", () => {
  const rows = [row("x")];
  Object.freeze(rows);
  const groups = createSessionProjection()([session("0", []), session("1", rows), session("2", [])]);
  expect(groups[event]).toBe(rows);
});

it("flattens sparse arrays exactly like the previous flatMap", () => {
  const a = new Array<PersistedSolve>(4);
  a[1] = row("a");
  const b = new Array<PersistedSolve>(3);
  b[2] = row("b");
  const project = createSessionProjection();
  expect(project([session("a", a)])[event]).toStrictEqual([a[1]]);
  expect(project([session("a", a), session("b", b)])[event]).toStrictEqual([a[1], b[2]]);
});

it("bounds call arguments for large imports without truncating sessions", () => {
  const sessions = Array.from({ length: 2050 }, (_, i) => session(String(i), [row(String(i))]));
  const rows = createSessionProjection()(sessions)[event];
  expect(rows.map(s => s.id)).toEqual(sessions.map(s => s.id));
});

it("skips reading unaffected sessions when an event changes", () => {
  let reads = 0;
  const watched = new Proxy([row("4", 20, other)], {
    get(target, key, receiver) {
      if (key === "0") reads++;
      return Reflect.get(target, key, receiver);
    },
  });
  const a = session("1", [row("x")], watched);
  const b = session("2", [row("y")], [row("5", 10, other)]);
  const project = createSessionProjection();
  const first = project([a, b]);
  reads = 0;
  const next = project([{ ...a, solves: { ...a.solves, [event]: [row("z")] } }, b]);
  expect(reads).toBe(0);
  expect(next[other]).toBe(first[other]);
  expect(next[event]).not.toBe(first[event]);
  expect(first[event].map(s => s.id)).toEqual(["x", "y"]);
});

it("invalidates on reordering, removal and replacement even when IDs repeat", () => {
  const project = createSessionProjection();
  const a = session("1", [row("x", 10)]), b = session("1", [row("x", 20)]);
  const first = project([a, b]);
  const values = (s: PersistedSession[]) => project(s)[event].map(r => r.millis);
  expect(values([b, a])).toEqual([20, 10]);
  expect(values([b])).toEqual([20]);
  expect(values([])).toEqual([]);
  expect(values([session("1", [row("x", 30)]), b])).toEqual([30, 20]);
  expect(first[event].map(r => r.millis)).toEqual([10, 20]);
});

it("keeps the complete snapshot for metadata-only changes until a solve appears", () => {
  const project = createSessionProjection();
  const a = session("a", [row("x")]), b = session("b", []);
  const first = project([a]);
  expect(project([b, { ...a, name: "renamed" }])).toBe(first);
  const changed = project([session("b", [row("y")]), a]);
  expect(changed).not.toBe(first);
  expect(changed[event].map(s => s.id)).toEqual(["y", "x"]);
});

it("does not publish a partial projection when a later event read fails", () => {
  const project = createSessionProjection();
  const first = project([session("a", [row("x")])]);
  const next = session("b", [row("y")]);
  const broken = { ...next, solves: { ...next.solves, get [other](): PersistedSolve[] {
    throw Error("unavailable");
  } } };
  expect(() => project([broken])).toThrow("unavailable");
  expect(project([next])[event][0].id).toBe("y");
  expect(first[event][0].id).toBe("x");
});

it("does not share cached groups between concurrent session owners", () => {
  const left = createSessionProjection(), right = createSessionProjection();
  const sessions = [session("s", [row("x")]), session("t", [row("y")])];
  const a = left(sessions), b = right(sessions);
  expect(a[event]).not.toBe(b[event]);
  right([]);
  expect(left(sessions)).toBe(a);
  expect(right([])[event]).toHaveLength(0);
});

it("does not rescan a dense sibling for holes when merging a changed session", () => {
  let checks = 0;
  const fixed = new Proxy([row("a")], {
    get(target, key, receiver) {
      if (key === "includes") checks++;
      return Reflect.get(target, key, receiver);
    },
  });
  const project = createSessionProjection();
  project([session("a", fixed), session("b", [row("b")])]);
  const next = project([session("a", fixed), session("b", [row("c")])]);
  expect(next[event].map(r => r.id)).toEqual(["a", "c"]);
  expect(checks).toBe(1);
});
