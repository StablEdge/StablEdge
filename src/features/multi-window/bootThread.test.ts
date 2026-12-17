import { beforeEach, describe, expect, it, vi } from "vitest";

const win = vi.hoisted(() => ({
  isMainWindow: vi.fn(() => true),
  takeWindowBootThread: vi.fn(async (): Promise<string | null> => null),
  listWindowThreadOwners: vi.fn(async () => [] as { thread_id: string; window_label: string }[]),
  currentWindowLabel: vi.fn(() => "main"),
  focusThreadWindow: vi.fn(),
}));
vi.mock("../../platform/windowIdentity", () => win);

const workspace = vi.hoisted(() => ({
  load: vi.fn(async () => {}),
  state: { active_workspace: { uuid: "ws-own" } } as {
    active_workspace: { uuid: string } | null;
  } | null,
}));
vi.mock("../../stores/workspaceStore", () => ({
  useWorkspaceStore: { getState: () => workspace },
}));

import { pickBootThread, resolveBootThread } from "./bootThread";

const threads = [
  { id: "t-global", workspaceUuid: null },
  { id: "t-a", workspaceUuid: "ws-a" },
  { id: "t-b", workspaceUuid: "ws-b" },
];

beforeEach(() => {
  win.isMainWindow.mockReturnValue(true);
  win.takeWindowBootThread.mockReset();
  win.takeWindowBootThread.mockResolvedValue(null);
  win.listWindowThreadOwners.mockResolvedValue([]);
  workspace.load.mockClear();
  workspace.state = { active_workspace: { uuid: "ws-own" } };
});

describe("pickBootThread", () => {
  it("主窗口没有别的窗口占用时取最近一条", () => {
    expect(pickBootThread(threads, { isOpenElsewhere: () => false })).toEqual({
      threadId: "t-global",
      draftWorkspaceUuid: null,
    });
  });

  it("跳过别的窗口开着的对话（同项目的其它对话照样可选）", () => {
    const pick = pickBootThread(threads, { isOpenElsewhere: (id) => id === "t-global" });
    expect(pick.threadId).toBe("t-a");
  });

  it("全都开在别的窗口时停在草稿上", () => {
    expect(pickBootThread(threads, { isOpenElsewhere: () => true })).toEqual({
      threadId: null,
      draftWorkspaceUuid: null,
    });
  });
});

describe("resolveBootThread", () => {
  it("主窗口按宿主登记跳过别的窗口开着的对话，不取 boot thread", async () => {
    win.listWindowThreadOwners.mockResolvedValue([
      { thread_id: "t-global", window_label: "workspace-2" },
    ]);
    await expect(resolveBootThread(threads)).resolves.toEqual({
      threadId: "t-a",
      draftWorkspaceUuid: null,
    });
    expect(win.takeWindowBootThread).not.toHaveBeenCalled();
  });

  it("新窗口打开宿主交来的对话", async () => {
    win.isMainWindow.mockReturnValue(false);
    win.takeWindowBootThread.mockResolvedValue("t-b");
    await expect(resolveBootThread(threads)).resolves.toEqual({
      threadId: "t-b",
      draftWorkspaceUuid: null,
    });
    expect(workspace.load).not.toHaveBeenCalled();
  });

  it("空窗口停在本窗口当前项目的草稿上", async () => {
    win.isMainWindow.mockReturnValue(false);
    await expect(resolveBootThread(threads)).resolves.toEqual({
      threadId: null,
      draftWorkspaceUuid: "ws-own",
    });
    expect(workspace.load).toHaveBeenCalled();
  });

  it("boot thread 不在列表里或读取失败时按空窗口处理", async () => {
    win.isMainWindow.mockReturnValue(false);
    win.takeWindowBootThread.mockRejectedValue(new Error("boom"));
    workspace.state = { active_workspace: null };
    await expect(resolveBootThread(threads)).resolves.toEqual({
      threadId: null,
      draftWorkspaceUuid: null,
    });
    win.takeWindowBootThread.mockResolvedValue("t-missing");
    workspace.state = { active_workspace: { uuid: "ws-own" } };
    await expect(resolveBootThread(threads)).resolves.toEqual({
      threadId: null,
      draftWorkspaceUuid: "ws-own",
    });
  });
});
