import { describe, expect, it } from "vitest";
import {
  collectEditorPaneIds,
  collectLeafIds,
  defaultWorkspaceLayout,
} from "./workspaceLayoutTree";
import {
  officialLayoutTabKindPane,
  officialPaneHidden,
  officialWorkspaceLayout,
} from "./workspaceLayoutPresets";
import { EDITOR_DEFAULT_PANE_ID } from "../components/editor/constants";

describe("official workspace layouts", () => {
  it("office preset reuses the default workspace tree", () => {
    expect(officialWorkspaceLayout("office")).toEqual(
      defaultWorkspaceLayout(EDITOR_DEFAULT_PANE_ID),
    );
  });

  it("hides file and terminal in the office preset", () => {
    expect(officialPaneHidden("office")).toEqual({
      file: true,
      conversation: false,
      editor: false,
      terminal: true,
    });
    expect(officialPaneHidden("code")).toEqual({
      file: false,
      conversation: false,
      editor: false,
      terminal: false,
    });
  });
  it("keeps all pane toggles available in the office preset", () => {
    expect(collectLeafIds(officialWorkspaceLayout("office"))).toEqual([
      "file",
      "editor:pane-root",
      "terminal",
      "conversation",
    ]);
  });

  it("contains every resident pane in the code preset", () => {
    const leaves = collectLeafIds(officialWorkspaceLayout("code"));
    expect(leaves).toEqual(["file", "editor:pane-root", "terminal", "conversation"]);
    expect(new Set(leaves).size).toBe(leaves.length);
  });

  it("splits the code editor column into editor above and terminal-only below", () => {
    const code = officialWorkspaceLayout("code");
    expect(code.type).toBe("split");
    if (code.type !== "split" || code.children[1].type !== "split") return;
    const editorColumn = code.children[1].children[0];
    expect(editorColumn.type).toBe("split");
    if (editorColumn.type !== "split") return;
    expect(editorColumn.direction).toBe("column");
    expect(editorColumn.children[0]).toEqual({ type: "leaf", leafId: "editor:pane-root" });
    expect(editorColumn.children[1]).toEqual({
      type: "leaf",
      leafId: "terminal",
    });
    expect(collectEditorPaneIds(code)).toEqual(["pane-root"]);
    expect(officialLayoutTabKindPane("code")).toEqual({});
  });

  it("clears terminal pinning for the office preset", () => {
    expect(officialLayoutTabKindPane("office")).toEqual({});
  });
});
