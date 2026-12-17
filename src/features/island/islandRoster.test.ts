import { beforeEach, describe, expect, it } from "vitest";
import type { Thread } from "../../entities/chat/types";
import { useUiPreferences } from "../../stores/uiPreferencesStore";
import {
  parseIslandThreadIds,
  PREF_KEY_ISLAND_THREAD,
  PREF_KEY_ISLAND_THREADS,
  serializeIslandThreadIds,
} from "./islandPrefs";
import {
  adoptIslandThread,
  buildIslandThreadSections,
  forgetIslandThread,
  ISLAND_PINNED_SECTION_ID,
  isIslandThreadEmpty,
  readIslandThreadIds,
  selectIslandThreads,
} from "./islandRoster";

const WS = "ws-island";
const thread = (id: string, patch: Partial<Thread> = {}): Thread => ({
  id,
  title: id,
  createdAt: 0,
  updatedAt: 0,
  workspaceUuid: WS,
  ...patch,
});

function setPrefs(values: Record<string, string>) {
  useUiPreferences.setState({
    loaded: true,
    values,
    set: (k, v) => useUiPreferences.setState((s) => ({ values: { ...s.values, [k]: v } })),
  });
}

beforeEach(() => setPrefs({}));

describe("island.threadIds preference", () => {
  it("merges the legacy single thread id in front and drops garbage", () => {
    expect(parseIslandThreadIds(undefined, null)).toEqual([]);
    expect(parseIslandThreadIds(undefined, "legacy")).toEqual(["legacy"]);
    expect(parseIslandThreadIds('["a","b"]', "legacy")).toEqual(["legacy", "a", "b"]);
    expect(parseIslandThreadIds('["a","b"]', "b")).toEqual(["a", "b"]);
    expect(parseIslandThreadIds("not json", "x")).toEqual(["x"]);
    expect(parseIslandThreadIds('["a",1,"",null,"a"]', null)).toEqual(["a"]);
    expect(serializeIslandThreadIds(["a", "a", "b"])).toBe('["a","b"]');
  });

  it("adopt registers + sets current; forget removes and clears current", () => {
    adoptIslandThread("a");
    adoptIslandThread("b");
    expect(readIslandThreadIds()).toEqual(["b", "a"]);
    expect(useUiPreferences.getState().values[PREF_KEY_ISLAND_THREAD]).toBe("b");
    forgetIslandThread("b");
    expect(JSON.parse(useUiPreferences.getState().values[PREF_KEY_ISLAND_THREADS]!)).toEqual(["a"]);
    expect(useUiPreferences.getState().values[PREF_KEY_ISLAND_THREAD]).toBe("");
  });
});

describe("selectIslandThreads", () => {
  it("keeps only registered threads of the island workspace, pinned first then newest", () => {
    const threads = [
      thread("old", { updatedAt: 1 }),
      thread("new", { updatedAt: 5 }),
      thread("pinned", { updatedAt: 0, isPinned: true }),
      thread("project", { updatedAt: 9 }),
      thread("elsewhere", { workspaceUuid: "ws-other", updatedAt: 9 }),
    ];
    const ids = ["old", "new", "pinned", "elsewhere"];
    expect(selectIslandThreads(threads, ids, WS).map((t) => t.id)).toEqual([
      "pinned",
      "new",
      "old",
    ]);
    expect(selectIslandThreads(threads, ids, null)).toEqual([]);
  });

  it("puts pinned threads in their own section before the time groups", () => {
    const now = Date.now();
    const sections = buildIslandThreadSections(
      [thread("p", { isPinned: true, updatedAt: now }), thread("r", { updatedAt: now })],
      now,
      "置顶",
    );
    expect(sections[0]).toMatchObject({ id: ISLAND_PINNED_SECTION_ID, label: "置顶" });
    expect(sections[0]?.threads.map((t) => t.id)).toEqual(["p"]);
    expect(sections[1]?.threads.map((t) => t.id)).toEqual(["r"]);
  });
});

describe("isIslandThreadEmpty", () => {
  const state = (patch: Partial<Parameters<typeof isIslandThreadEmpty>[0]> = {}) => ({
    threads: [thread("t")],
    segmentsByThread: {},
    streamingByThread: {},
    ...patch,
  });

  it("is empty only without messages, segments or a running stream", () => {
    expect(isIslandThreadEmpty(state(), "t")).toBe(true);
    expect(isIslandThreadEmpty(state(), "missing")).toBe(false);
    expect(isIslandThreadEmpty(state({ threads: [thread("t", { msgCount: 1 })] }), "t")).toBe(
      false,
    );
    expect(isIslandThreadEmpty(state({ segmentsByThread: { t: [{}] } }), "t")).toBe(false);
    expect(isIslandThreadEmpty(state({ streamingByThread: { t: {} } }), "t")).toBe(false);
  });
});
