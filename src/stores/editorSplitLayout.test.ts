import { describe, expect, it } from "vitest";
import {
  parsePaneStates,
  parseTabKindPane,
  parseTabPaneId,
  reconcileEditorPaneLayout,
  repointTabKindPane,
  type PaneLayoutInput,
  type TabIdentity,
} from "./editorSplitLayout";

const A = "pane-a";
const B = "pane-b";

describe("parsePaneStates / parseTabPaneId", () => {
  it("??? id ????????", () => {
    expect(
      parsePaneStates([{ id: A, activeTabId: "t1" }, { id: "" }, { foo: 1 }, { id: B }]),
    ).toEqual([
      { id: A, activeTabId: "t1" },
      { id: B, activeTabId: null },
    ]);
    expect(parseTabPaneId({ t1: A, t2: 3, t3: "" })).toEqual({ t1: A });
    expect(parseTabPaneId(null)).toEqual({});
  });
});

/** ????????? id ???????????????????? */
const files = (...ids: string[]): TabIdentity[] => ids.map((id) => ({ id, kind: "file" }));

const baseInput = (over: Partial<PaneLayoutInput> = {}): PaneLayoutInput => ({
  tabs: [],
  activeKey: null,
  panes: [{ id: A, activeTabId: null }],
  tabPaneId: {},
  tabKindPane: {},
  paneIds: [A],
  activePaneId: A,
  ...over,
});

describe("reconcileEditorPaneLayout", () => {
  it("????????????????? activeKey", () => {
    const r = reconcileEditorPaneLayout(baseInput({ tabs: files("t1", "t2"), activeKey: "t2" }));
    expect(r.tabPaneId).toEqual({ t1: A, t2: A });
    expect(r.activePaneId).toBe(A);
    expect(r.panes[0].activeTabId).toBe("t2");
    expect(r.activeKey).toBe("t2");
  });

  it("??????????????????????", () => {
    const r = reconcileEditorPaneLayout(
      baseInput({
        paneIds: [A, B],
        panes: [
          { id: A, activeTabId: "t1" },
          { id: B, activeTabId: null },
        ],
        tabs: files("t1", "tNew"),
        tabPaneId: { t1: A },
        activePaneId: B,
        activeKey: "tNew",
      }),
    );
    expect(r.tabPaneId.tNew).toBe(B);
    expect(r.activePaneId).toBe(B);
    expect(r.panes.find((p) => p.id === B)?.activeTabId).toBe("tNew");
    expect(r.activeKey).toBe("tNew");
  });

  it("??? activeKey ????????????????????", () => {
    const r = reconcileEditorPaneLayout(
      baseInput({
        paneIds: [A, B],
        panes: [
          { id: A, activeTabId: "t1" },
          { id: B, activeTabId: "t2" },
        ],
        tabs: files("t1", "t2"),
        tabPaneId: { t1: A, t2: B },
        activePaneId: A,
        activeKey: "t2",
      }),
    );
    expect(r.activePaneId).toBe(B);
    expect(r.activeKey).toBe("t2");
  });

  it("???????????????????????", () => {
    const r = reconcileEditorPaneLayout(
      baseInput({ tabs: files("t1"), tabPaneId: { t1: B }, activeKey: "t1" }),
    );
    expect(r.tabPaneId).toEqual({ t1: A });
    expect(r.panes[0].activeTabId).toBe("t1");
  });

  it("??????????????????????", () => {
    const r = reconcileEditorPaneLayout(
      baseInput({
        tabs: files("t1", "t2"),
        tabPaneId: { t1: A, t2: A },
        panes: [{ id: A, activeTabId: "gone" }],
        activeKey: null,
      }),
    );
    expect(r.panes[0].activeTabId).toBe("t2");
    expect(r.activeKey).toBe("t2");
  });

  it("??????????????? pane???????", () => {
    const r = reconcileEditorPaneLayout(
      baseInput({
        paneIds: [A, B],
        panes: [{ id: A, activeTabId: "t1" }],
        tabs: files("t1"),
        tabPaneId: { t1: A },
        activeKey: "t1",
      }),
    );
    expect(r.panes.map((p) => p.id)).toEqual([A, B]);
    expect(r.panes[1].activeTabId).toBeNull();
    expect(r.tabPaneId).toEqual({ t1: A });
  });

  it("??????????????????", () => {
    const r = reconcileEditorPaneLayout(baseInput({ paneIds: [A], activePaneId: B }));
    expect(r.activePaneId).toBe(A);
  });

  it("????????????????????", () => {
    const input = baseInput({
      paneIds: [A, B],
      panes: [
        { id: A, activeTabId: "t1" },
        { id: B, activeTabId: "t2" },
      ],
      tabs: files("t1", "t2"),
      tabPaneId: { t1: A, t2: B },
      activePaneId: A,
      activeKey: "t1",
    });
    const r1 = reconcileEditorPaneLayout(input);
    const r2 = reconcileEditorPaneLayout({ ...input, ...r1 });
    expect(r2).toEqual(r1);
  });

  it("??????????????????????????", () => {
    const r = reconcileEditorPaneLayout(
      baseInput({
        paneIds: [A, B],
        panes: [
          { id: A, activeTabId: null },
          { id: B, activeTabId: null },
        ],
        tabs: [{ id: "term1", kind: "terminal" }],
        tabKindPane: { terminal: B },
        activePaneId: A,
        activeKey: "term1",
      }),
    );
    expect(r.tabPaneId.term1).toBe(B);
    expect(r.activePaneId).toBe(B);
  });

  it("???????????????????", () => {
    const r = reconcileEditorPaneLayout(
      baseInput({ tabs: [{ id: "term1", kind: "terminal" }], tabKindPane: { terminal: B } }),
    );
    expect(r.tabPaneId.term1).toBe(A);
  });

  it("???????????????????????", () => {
    const r = reconcileEditorPaneLayout(
      baseInput({
        paneIds: [A, B],
        panes: [
          { id: A, activeTabId: "term1" },
          { id: B, activeTabId: null },
        ],
        tabs: [{ id: "term1", kind: "terminal" }],
        tabPaneId: { term1: A },
        tabKindPane: { terminal: B },
      }),
    );
    expect(r.tabPaneId.term1).toBe(A);
  });
});

describe("?????", () => {
  it("????????? paneId", () => {
    expect(parseTabKindPane({ terminal: A, nope: B, file: "" })).toEqual({});
    expect(parseTabKindPane(null)).toEqual({});
  });

  it("??????????????????????????", () => {
    expect(repointTabKindPane({ terminal: B, browser: A }, [A], A)).toEqual({
      terminal: A,
      browser: A,
    });
  });

  it("??????????", () => {
    expect(repointTabKindPane({ terminal: B, browser: A }, [A, B], A)).toEqual({
      terminal: B,
      browser: A,
    });
  });
});
