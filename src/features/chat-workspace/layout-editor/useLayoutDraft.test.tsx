import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const applySnapshot = vi.hoisted(() => vi.fn());
vi.mock("../applyWorkspaceLayoutSnapshot", () => ({
  applyWorkspaceLayoutSnapshot: applySnapshot,
}));

import { PREF_KEY_CHAT_WORKSPACE_PROFILES } from "../../../components/Layout/layoutPrefs";
import { useUiPreferences } from "../../../stores/uiPreferencesStore";
import { officialWorkspaceLayout } from "../../../stores/workspaceLayoutPresets";
import { collectLeafIds, WORKSPACE_DROP_EDGE } from "../../../stores/workspaceLayoutTree";
import { useLayoutDraft } from "./useLayoutDraft";

describe("useLayoutDraft", () => {
  beforeEach(() => {
    applySnapshot.mockClear();
    useUiPreferences.setState({ loaded: true, values: {} });
  });

  it("全新用户的草稿只显示对话区", () => {
    const { result } = renderHook(() => useLayoutDraft());
    expect(result.current.hidden).toEqual({
      file: true,
      conversation: false,
      editor: true,
      terminal: true,
    });
    expect(result.current.visibleRoot).toEqual({ type: "leaf", leafId: "conversation" });
  });

  it("选预设只改草稿，确定后才写回真实布局", () => {
    const { result } = renderHook(() => useLayoutDraft());

    act(() => result.current.applyOfficial("code"));
    expect(applySnapshot).not.toHaveBeenCalled();
    expect(result.current.source).toEqual({ kind: "official", id: "code" });

    act(() => result.current.commit());
    expect(applySnapshot).toHaveBeenCalledOnce();
    expect(applySnapshot.mock.calls[0][0]).toEqual(officialWorkspaceLayout("code"));
    expect(applySnapshot.mock.calls[0][2]).toEqual({
      hidden: { file: false, conversation: false, editor: false, terminal: false },
    });
  });

  it("全新用户进入时点亮默认预设", () => {
    const { result } = renderHook(() => useLayoutDraft());
    expect(result.current.source).toEqual({ kind: "official", id: "chat" });
    expect(result.current.modified).toBe(false);
    expect(result.current.dirty).toBe(false);
  });

  it("拖动后仍基于原预设，但标记为未保存", () => {
    const { result } = renderHook(() => useLayoutDraft());
    act(() => result.current.applyOfficial("code"));
    act(() => result.current.move("conversation", "file", WORKSPACE_DROP_EDGE.CENTER));

    expect(result.current.source).toEqual({ kind: "official", id: "code" });
    expect(result.current.modified).toBe(true);
    const leaves = result.current.visibleRoot ? collectLeafIds(result.current.visibleRoot) : [];
    expect(leaves[0]).toBe("conversation");
  });

  it("最后一个可见板块不能被关掉", () => {
    const { result } = renderHook(() => useLayoutDraft());
    act(() => result.current.togglePane("conversation"));
    expect(result.current.hidden.conversation).toBe(false);

    act(() => result.current.togglePane("editor"));
    expect(result.current.hidden.editor).toBe(false);
  });

  it("撤销 / 重做按步回退与前进", () => {
    const { result } = renderHook(() => useLayoutDraft());
    expect(result.current.canUndo).toBe(false);

    act(() => result.current.applyOfficial("code"));
    act(() => result.current.hidePane("terminal"));
    expect(result.current.hidden.terminal).toBe(true);

    act(() => result.current.undo());
    expect(result.current.hidden.terminal).toBe(false);
    expect(result.current.canRedo).toBe(true);

    act(() => result.current.redo());
    expect(result.current.hidden.terminal).toBe(true);

    act(() => result.current.undo());
    act(() => result.current.undo());
    expect(result.current.source).toEqual({ kind: "official", id: "chat" });
    expect(result.current.dirty).toBe(false);
  });

  it("拖分隔条只记一步历史", () => {
    const { result } = renderHook(() => useLayoutDraft());
    act(() => result.current.applyOfficial("code"));
    const root = result.current.visibleRoot;
    if (!root || root.type !== "split") throw new Error("expected split root");
    const before = root.ratio;

    act(() => result.current.beginResize());
    act(() => result.current.setRatio(root.path, 0.3));
    act(() => result.current.setRatio(root.path, 0.4));
    act(() => result.current.undo());

    const restored = result.current.visibleRoot;
    expect(restored?.type === "split" && restored.ratio).toBe(before);
  });

  it("恢复默认套用全新安装时的布局", () => {
    const { result } = renderHook(() => useLayoutDraft());
    act(() => result.current.applyOfficial("code"));
    act(() => result.current.reset());
    expect(result.current.source).toEqual({ kind: "official", id: "chat" });
    expect(result.current.canUndo).toBe(true);
  });

  it("保存为会新增自定义预设并应用", () => {
    const { result } = renderHook(() => useLayoutDraft());
    act(() => result.current.saveAs("我的布局"));

    const raw = useUiPreferences.getState().values[PREF_KEY_CHAT_WORKSPACE_PROFILES];
    expect(raw).toContain("我的布局");
    expect(applySnapshot).toHaveBeenCalledOnce();
  });
});
