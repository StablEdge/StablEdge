/**
 * 单栏编辑器基线三态：当前对话有改动 / 别的对话有待审改动 / 只有 HEAD。
 *
 * MonacoEditor 本体依赖 monaco-editor，jsdom 下无法解析，所以这里测它委托的
 * `useEditorDiffBaseline` 与顶部提示条：基线、按钮开关（gutterUpdateOptions）、
 * 保留 / 撤销所用 thread 与提示文案都在这一层决定。
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { EditChange, EditChangeOwner } from "../../../generated/commands";
import type { EditorBaseline } from "./editorBaseline";

const h = vi.hoisted(() => ({
  invokeCmd: vi.fn(),
  switchThread: vi.fn(),
  paths: { path: "D:/ws/a.ts", current: "t-current", other: "t-other-0123456789" },
}));

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, opts?: { name?: string }) => (opts?.name ? `${key}:${opts.name}` : key),
  }),
}));
vi.mock("../../../platform/invoke", () => ({
  invokeCmd: h.invokeCmd,
  CommandError: { is: () => false },
}));
vi.mock("../../../stores/chatStore", async () => {
  const { create } = await import("zustand");
  return {
    useChatStore: create(() => ({
      activeThreadId: h.paths.current,
      threads: [
        { id: h.paths.current, title: "当前", workspaceUuid: "ws" },
        { id: h.paths.other, title: "", workspaceUuid: "ws" },
      ],
      switchThread: h.switchThread,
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
    useGitStore: create(() => ({
      version: 1,
      changedByPath: { [h.paths.path]: "modified" },
      snapshotForPath: () => null,
    })),
  };
});

import { useEditChangesStore } from "../../../stores/editChangesStore";
import { PendingEditNotice } from "./PendingEditNotice";
import { resetPendingEditOwnersForTest } from "./pendingEditOwnersStore";
import { gutterUpdateOptions, useEditorDiffBaseline } from "./useEditorDiffBaseline";

const { path: PATH, current: CURRENT, other: OTHER } = h.paths;
const CHANGE: EditChange = {
  path: PATH,
  kind: "modified",
  added: 1,
  removed: 1,
  churnAdded: 1,
  churnRemoved: 1,
  binary: false,
};

function owner(threadId: string, extra?: Partial<EditChangeOwner>): EditChangeOwner {
  return { threadId, parentThreadId: null, title: null, change: CHANGE, updatedAt: 1, ...extra };
}

function mockHost(owners: EditChangeOwner[]) {
  h.invokeCmd.mockImplementation(async (cmd: string) => {
    if (cmd === "edit_changes_find_by_path") return owners;
    if (cmd === "edit_change_diff") return { original: "thread-base\n", modified: "now\n" };
    if (cmd === "git_file_baseline") return { found: true, content: "head-base\n" };
    return null;
  });
}

const baselines: EditorBaseline[] = [];

/** 与 MonacoEditor 同样消费 hook：记下基线，渲染提示条，暴露保留 / 撤销所用 thread。 */
function Harness() {
  const { target, headChanged } = useEditorDiffBaseline(PATH, CURRENT, (next) => {
    baselines.push(next);
  });
  return (
    <>
      <PendingEditNotice target={target} headChanged={headChanged} />
      <output data-testid="hunk-thread">{target.threadId ?? ""}</output>
    </>
  );
}

function argsOf(cmd: string) {
  return h.invokeCmd.mock.calls.filter((c) => c[0] === cmd).map((c) => c[1]);
}

beforeEach(() => {
  vi.clearAllMocks();
  baselines.length = 0;
  resetPendingEditOwnersForTest();
  useEditChangesStore.setState({ changesByThread: {}, batchesByThread: {} });
});

describe("gutterUpdateOptions", () => {
  it("待审基线出按钮与底色，编辑中收起按钮；HEAD 基线只画中性色条", () => {
    expect(gutterUpdateOptions(true, false)).toEqual({
      showHunks: true,
      lineBackground: true,
      neutralGutter: false,
    });
    expect(gutterUpdateOptions(true, true).showHunks).toBe(false);
    expect(gutterUpdateOptions(false, false)).toEqual({
      showHunks: false,
      lineBackground: false,
      neutralGutter: true,
    });
  });
});

describe("编辑器基线与改动归属", () => {
  it("当前对话有改动：本对话基线可操作，不跨对话查找，不提示", async () => {
    mockHost([]);
    useEditChangesStore.setState({ changesByThread: { [CURRENT]: [CHANGE] } });
    render(<Harness />);

    await waitFor(() =>
      expect(baselines.at(-1)).toEqual({ baseline: "thread-base\n", actionable: true }),
    );
    expect(argsOf("edit_change_diff")).toEqual([{ threadId: CURRENT, path: PATH }]);
    expect(argsOf("edit_changes_find_by_path")).toEqual([]);
    expect(screen.getByTestId("hunk-thread")).toHaveTextContent(CURRENT);
    expect(screen.queryByTestId("pending-edit-notice-other")).toBeNull();
    expect(screen.queryByTestId("pending-edit-notice-head")).toBeNull();
  });

  it("别的对话有待审改动：用那个对话的基线与 thread，提示来源并可跳转", async () => {
    mockHost([owner(OTHER)]);
    render(<Harness />);

    const notice = await screen.findByTestId("pending-edit-notice-other");
    // 标题为空时显示短 id。
    expect(notice).toHaveTextContent(`file.pendingOtherNotice:${OTHER.slice(0, 8)}`);
    await waitFor(() =>
      expect(baselines.at(-1)).toEqual({ baseline: "thread-base\n", actionable: true }),
    );
    expect(argsOf("edit_changes_find_by_path")[0]).toEqual({ workspaceUuid: "ws", path: PATH });
    expect(argsOf("edit_change_diff")).toEqual([{ threadId: OTHER, path: PATH }]);
    // 查找回来之前不先画 HEAD：免得色条从灰闪成绿。
    expect(argsOf("git_file_baseline")).toEqual([]);
    expect(screen.getByTestId("hunk-thread")).toHaveTextContent(OTHER);

    fireEvent.click(screen.getByText("file.pendingOtherJump"));
    expect(h.switchThread).toHaveBeenCalledWith(OTHER);
  });

  it("子代理作用域的改动：按作用域 id 操作，跳到派出它的对话并显示其标题", async () => {
    mockHost([owner("worktree-abc", { parentThreadId: CURRENT, title: "当前" })]);
    render(<Harness />);

    expect(await screen.findByTestId("pending-edit-notice-other")).toHaveTextContent(
      "file.pendingOtherNotice:当前",
    );
    await waitFor(() =>
      expect(argsOf("edit_change_diff")).toEqual([{ threadId: "worktree-abc", path: PATH }]),
    );
    fireEvent.click(screen.getByText("file.pendingOtherJump"));
    expect(h.switchThread).toHaveBeenCalledWith(CURRENT);
  });

  it("只有 HEAD：基线不可操作，提示不在任何对话的待审列表里", async () => {
    mockHost([]);
    render(<Harness />);

    await waitFor(() =>
      expect(baselines.at(-1)).toEqual({ baseline: "head-base\n", actionable: false }),
    );
    expect(await screen.findByTestId("pending-edit-notice-head")).toHaveTextContent(
      "file.pendingHeadNotice",
    );
    expect(screen.queryByTestId("pending-edit-notice-other")).toBeNull();
    expect(screen.getByTestId("hunk-thread")).toHaveTextContent("");
    expect(argsOf("edit_change_diff")).toEqual([]);
  });
});
