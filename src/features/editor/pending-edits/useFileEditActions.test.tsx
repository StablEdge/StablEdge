/**
 * EditorPane 工具条「保留全部 / 撤销全部」（委托 `useFileEditActions`）：按改动归属的
 * 对话执行，别的对话的待审改动也能保留 / 撤销；没有任何待审改动时不出按钮、不误报。
 */
import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { EditChange, EditChangeOwner } from "../../../generated/commands";

const h = vi.hoisted(() => ({
  invokeCmd: vi.fn(),
  confirmAllFileEdits: vi.fn().mockResolvedValue(true),
  revertAllFileEdits: vi.fn().mockResolvedValue(true),
  ids: { path: "D:/ws/a.ts", current: "t-current", other: "t-other" },
}));

vi.mock("../../../platform/invoke", () => ({
  invokeCmd: h.invokeCmd,
  CommandError: { is: () => false },
}));
vi.mock("../../../components/editor/hunkActions", () => ({
  confirmAllFileEdits: h.confirmAllFileEdits,
  revertAllFileEdits: h.revertAllFileEdits,
}));
vi.mock("../../../stores/chatStore", async () => {
  const { create } = await import("zustand");
  return {
    useChatStore: create(() => ({
      threads: [
        { id: h.ids.current, title: "当前", workspaceUuid: "ws" },
        { id: h.ids.other, title: "另一个", workspaceUuid: "ws" },
      ],
    })),
  };
});
vi.mock("../../../stores/workspaceStore", async () => {
  const { create } = await import("zustand");
  return { useWorkspaceStore: create(() => ({ state: null })) };
});
vi.mock("../../../stores/gitStore", async () => {
  const { create } = await import("zustand");
  return {
    isNewFileChangeKind: () => false,
    useGitStore: create(() => ({ version: 1, changedByPath: {}, snapshotForPath: () => null })),
  };
});

import { useEditChangesStore } from "../../../stores/editChangesStore";
import { newFileTab } from "../../../stores/editorTabs";
import { resetPendingEditOwnersForTest } from "./pendingEditOwnersStore";
import { useFileEditActions } from "./useFileEditActions";

const { path: PATH, current: CURRENT, other: OTHER } = h.ids;
const CHANGE: EditChange = {
  path: PATH,
  kind: "modified",
  added: 1,
  removed: 0,
  churnAdded: 1,
  churnRemoved: 0,
  binary: false,
};
const FILE = { ...newFileTab(PATH), loading: false, content: "x\n", original: "x\n" };

function mockOwners(owners: EditChangeOwner[]) {
  h.invokeCmd.mockImplementation(async (cmd: string) =>
    cmd === "edit_changes_find_by_path" ? owners : null,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  resetPendingEditOwnersForTest();
  useEditChangesStore.setState({ changesByThread: {}, batchesByThread: {} });
});

describe("EditorPane 保留 / 撤销全部", () => {
  it("当前对话的改动按当前对话保留", async () => {
    mockOwners([]);
    useEditChangesStore.setState({ changesByThread: { [CURRENT]: [CHANGE] } });
    const { result } = renderHook(() => useFileEditActions(FILE, CURRENT));

    expect(result.current.canConfirmAll).toBe(true);
    await act(() => result.current.confirmAll());
    expect(h.confirmAllFileEdits).toHaveBeenCalledWith(CURRENT, CHANGE);
  });

  it("别的对话的待审改动：保留全部与撤销全部都按那个对话执行", async () => {
    mockOwners([
      { threadId: OTHER, parentThreadId: null, title: "另一个", change: CHANGE, updatedAt: 1 },
    ]);
    const { result } = renderHook(() => useFileEditActions(FILE, CURRENT));

    await waitFor(() => expect(result.current.canConfirmAll).toBe(true));
    await act(() => result.current.confirmAll());
    expect(h.confirmAllFileEdits).toHaveBeenCalledWith(OTHER, CHANGE);

    act(() => result.current.requestRevertAll());
    expect(result.current.revertAllRequest).toEqual({
      path: PATH,
      change: CHANGE,
      threadId: OTHER,
    });
    await act(() => result.current.revertAll());
    expect(h.revertAllFileEdits).toHaveBeenCalledWith(OTHER, CHANGE, PATH);
  });

  it("没有任何对话的待审改动：不出按钮，点了也不调用", async () => {
    mockOwners([]);
    const { result } = renderHook(() => useFileEditActions(FILE, CURRENT));

    await waitFor(() => expect(h.invokeCmd).toHaveBeenCalled());
    expect(result.current.canConfirmAll).toBe(false);
    await act(() => result.current.confirmAll());
    act(() => result.current.requestRevertAll());
    expect(result.current.revertAllRequest).toBeNull();
    expect(h.confirmAllFileEdits).not.toHaveBeenCalled();
  });

  it("未保存时不允许保留全部（口径与磁盘不一致）", async () => {
    useEditChangesStore.setState({ changesByThread: { [CURRENT]: [CHANGE] } });
    const { result } = renderHook(() => useFileEditActions({ ...FILE, dirty: true }, CURRENT));
    expect(result.current.canConfirmAll).toBe(false);
  });
});
