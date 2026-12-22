import { describe, expect, it } from "vitest";
import type { EditorTab } from "./editorTabs";
import type { TabKindPaneBinding } from "./editorSplitLayout";
import { createLayoutActions, reorderTabsForPaneDrop } from "./editorLayoutActions";

const tab = (id: string): EditorTab => ({ id, kind: "home", loading: false, error: null });

describe("reorderTabsForPaneDrop", () => {
  const ownership = { a: "left", b: "left", c: "right", d: "right" };

  it("merges before a tab in another pane", () => {
    expect(
      reorderTabsForPaneDrop(
        [tab("a"), tab("b"), tab("c"), tab("d")],
        ownership,
        "a",
        "right",
        "d",
        "before",
      ).map((item) => item.id),
    ).toEqual(["b", "c", "a", "d"]);
  });

  it("appends to the target pane blank area", () => {
    expect(
      reorderTabsForPaneDrop(
        [tab("a"), tab("b"), tab("c"), tab("d")],
        ownership,
        "a",
        "right",
        null,
        "after",
      ).map((item) => item.id),
    ).toEqual(["b", "c", "d", "a"]);
  });

  it("updates pane ownership and repairs the source active tab", () => {
    let state: {
      tabs: EditorTab[];
      activeKey: string | null;
      panes: Array<{ id: string; activeTabId: string | null }>;
      activePaneId: string;
      tabPaneId: Record<string, string>;
      tabKindPane: TabKindPaneBinding;
    } = {
      tabs: [tab("a"), tab("b"), tab("c")],
      activeKey: "a",
      panes: [
        { id: "left", activeTabId: "a" },
        { id: "right", activeTabId: "c" },
      ],
      activePaneId: "left",
      tabPaneId: { a: "left", b: "left", c: "right" },
      tabKindPane: {},
    };
    const actions = createLayoutActions(
      (updater) => {
        const patch = typeof updater === "function" ? updater(state) : updater;
        state = { ...state, ...patch };
      },
      () => state,
    );
    actions.mergeTabIntoPane("a", "right", "c", "after");
    expect(state.tabPaneId.a).toBe("right");
    expect(state.panes).toEqual([
      { id: "left", activeTabId: "b" },
      { id: "right", activeTabId: "a" },
    ]);
    expect(state.tabs.map((item) => item.id)).toEqual(["b", "c", "a"]);
  });
});
