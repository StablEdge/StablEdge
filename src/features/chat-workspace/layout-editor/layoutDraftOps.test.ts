import { describe, expect, it } from "vitest";
import {
  officialLayoutTabKindPane,
  officialPaneHidden,
  officialWorkspaceLayout,
} from "../../../stores/workspaceLayoutPresets";
import {
  WORKSPACE_DROP_EDGE,
  WORKSPACE_PANE_KIND,
  collectLeafIds,
} from "../../../stores/workspaceLayoutTree";
import {
  hideDraftPane,
  isClosablePaneKind,
  moveDraftLeaf,
  showDraftPaneAt,
  setDraftPeekRatio,
  setDraftPeekSide,
  toggleDraftPane,
  type LayoutDraftState,
} from "./layoutDraftOps";
import {
  DEFAULT_PEEK_DOCK_SETTINGS,
  PEEK_DOCK_RATIO_MAX,
  PEEK_DOCK_SIDE,
} from "../../chat-peek/peekDockPrefs";
import { detectDraftSource } from "./layoutDraftSource";

function codeDraft(): LayoutDraftState {
  return {
    root: officialWorkspaceLayout("code"),
    tabKindPane: officialLayoutTabKindPane("code"),
    hidden: officialPaneHidden("code"),
    source: { kind: "official", id: "code" },
    modified: false,
    peek: DEFAULT_PEEK_DOCK_SETTINGS,
  };
}

describe("layoutDraftOps", () => {
  it("对话区与插件不能收进托盘", () => {
    expect(isClosablePaneKind(WORKSPACE_PANE_KIND.CONVERSATION)).toBe(false);
    expect(isClosablePaneKind(WORKSPACE_PANE_KIND.PLUGIN)).toBe(false);
    expect(isClosablePaneKind(WORKSPACE_PANE_KIND.FILE)).toBe(true);
  });

  it("隐藏板块后标记未保存，来源不变", () => {
    const next = hideDraftPane(codeDraft(), "terminal");
    expect(next.hidden.terminal).toBe(true);
    expect(next.modified).toBe(true);
    expect(next.source).toEqual({ kind: "official", id: "code" });
  });

  it("至少留一块可见", () => {
    let state = codeDraft();
    state = hideDraftPane(state, "file");
    state = hideDraftPane(state, "editor");
    state = hideDraftPane(state, "terminal");
    expect(hideDraftPane(state, "conversation")).toBe(state);
  });

  it("toggle 在显示与隐藏之间切换", () => {
    const hidden = toggleDraftPane(codeDraft(), "file");
    expect(hidden.hidden.file).toBe(true);
    expect(toggleDraftPane(hidden, "file").hidden.file).toBe(false);
  });

  it("挪到原位不算改动", () => {
    const state = codeDraft();
    expect(moveDraftLeaf(state, "file", "file", WORKSPACE_DROP_EDGE.LEFT)).toBe(state);
  });

  it("从托盘拖回画布：显示并挪到落点", () => {
    const hidden = hideDraftPane(codeDraft(), "terminal");
    const shown = showDraftPaneAt(hidden, "terminal", "conversation", WORKSPACE_DROP_EDGE.LEFT);
    expect(shown.hidden.terminal).toBe(false);
    const leaves = collectLeafIds(shown.root);
    expect(leaves.indexOf("terminal")).toBe(leaves.indexOf("conversation") - 1);
  });

  it("临时编辑器设置不算预设改动，宽度夹在范围内", () => {
    const sided = setDraftPeekSide(codeDraft(), PEEK_DOCK_SIDE.RIGHT);
    expect(sided.peek.side).toBe(PEEK_DOCK_SIDE.RIGHT);
    expect(sided.modified).toBe(false);
    expect(setDraftPeekSide(sided, PEEK_DOCK_SIDE.RIGHT)).toBe(sided);
    expect(setDraftPeekRatio(sided, 0.99).peek.ratio).toBe(PEEK_DOCK_RATIO_MAX);
  });

  it("识别当前布局对应的官方预设", () => {
    const state = codeDraft();
    expect(detectDraftSource(state.root, state.hidden, [])).toEqual({
      kind: "official",
      id: "code",
    });
    const changed = hideDraftPane(state, "terminal");
    expect(detectDraftSource(changed.root, changed.hidden, [])).toBeNull();
  });
});
