import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceInfo } from "../../../generated/commands";
import { WORKSPACE_KIND_LOCAL } from "../../../components/Layout/workspaceSidebar/constants";
import { CMD } from "../../../platform/commands";

const mocks = vi.hoisted(() => ({
  createThread: vi.fn(() => "t-new"),
  deleteThread: vi.fn(async () => {}),
  bind: vi.fn(),
  invokeCmd: vi.fn(),
  active: null as unknown,
}));

vi.mock("../../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/invoke")>()),
  invokeCmd: mocks.invokeCmd,
}));
vi.mock("../../../stores/chatStore", () => ({
  useChatStore: {
    getState: () => ({ createThread: mocks.createThread, deleteThread: mocks.deleteThread }),
  },
}));
vi.mock("../../../stores/chatActions/threadWorkspaceAction", () => ({
  pendingThreadCreate: () => Promise.resolve(),
}));
vi.mock("../../../stores/workspaceStore", () => ({
  useWorkspaceStore: { getState: () => ({ state: { active_workspace: mocks.active } }) },
}));
vi.mock("./cicdConversationStore", () => ({
  useCicdConversationStore: { getState: () => ({ bind: mocks.bind }) },
}));

import { createCicdConversation, useCreateCicdConversation } from "./useCreateCicdConversation";

const PROJECT = {
  uuid: "ws-1",
  name: "proj",
  path: "D:\\proj",
  kind: WORKSPACE_KIND_LOCAL,
} as WorkspaceInfo;

function candidates(list: string[]) {
  mocks.invokeCmd.mockImplementation(async (cmd: string) => {
    if (cmd === CMD.CICD_REPO_CANDIDATES) return list;
    throw new Error(`unexpected ${cmd}`);
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.bind.mockResolvedValue({ threadId: "t-new" });
  mocks.active = PROJECT;
  candidates(["D:\\proj"]);
});

describe("createCicdConversation", () => {
  it("在项目下新建对话并绑定仓库", async () => {
    await expect(
      createCicdConversation({ workspaceUuid: "ws-1", repoRoot: "D:\\proj" }),
    ).resolves.toBe("t-new");
    expect(mocks.createThread).toHaveBeenCalledWith("ws-1");
    expect(mocks.bind).toHaveBeenCalledWith("t-new", "D:\\proj");
    expect(mocks.deleteThread).not.toHaveBeenCalled();
  });

  it("绑定失败时删掉刚建的空对话并抛出错误", async () => {
    const err = new Error("CICD_NOT_A_REPO");
    mocks.bind.mockRejectedValue(err);
    await expect(
      createCicdConversation({ workspaceUuid: "ws-1", repoRoot: "D:\\proj" }),
    ).rejects.toBe(err);
    expect(mocks.deleteThread).toHaveBeenCalledWith("t-new");
  });
});

describe("useCreateCicdConversation", () => {
  it("活动项目只有一个仓库：「+」直接新建，不弹选择", async () => {
    const { result } = renderHook(() => useCreateCicdConversation());
    await act(async () => result.current.start());
    expect(mocks.invokeCmd).toHaveBeenCalledWith(CMD.CICD_REPO_CANDIDATES, {
      workspaceUuid: "ws-1",
    });
    expect(result.current.picking).toBe(false);
    expect(mocks.bind).toHaveBeenCalledWith("t-new", "D:\\proj");
  });

  it("活动项目本身不是仓库、里面有多个独立仓库：直接弹选仓库，选中后新建并关闭", async () => {
    candidates(["D:\\proj\\web", "D:\\proj\\api"]);
    const { result } = renderHook(() => useCreateCicdConversation());
    await act(async () => result.current.start());
    expect(result.current.picking).toBe(true);
    expect(result.current.workspace?.uuid).toBe("ws-1");
    expect(result.current.repos).toEqual(["D:\\proj\\web", "D:\\proj\\api"]);
    expect(mocks.createThread).not.toHaveBeenCalled();

    await act(async () => result.current.pickRepo("D:\\proj\\api"));
    expect(mocks.bind).toHaveBeenCalledWith("t-new", "D:\\proj\\api");
    expect(result.current.picking).toBe(false);
    expect(result.current.workspace).toBeNull();
  });

  it("活动项目里没有仓库：停在选仓库并可回到选项目", async () => {
    candidates([]);
    const { result } = renderHook(() => useCreateCicdConversation());
    await act(async () => result.current.start());
    expect(result.current.picking).toBe(true);
    expect(result.current.repos).toEqual([]);
    act(() => result.current.back());
    expect(result.current.workspace).toBeNull();
    expect(result.current.picking).toBe(true);
  });

  it("没有活动本地项目：先选项目，项目只有一个仓库时直接新建", async () => {
    mocks.active = null;
    const { result } = renderHook(() => useCreateCicdConversation());
    act(() => result.current.start());
    expect(result.current.picking).toBe(true);
    expect(result.current.workspace).toBeNull();
    expect(mocks.invokeCmd).not.toHaveBeenCalled();

    await act(async () => result.current.pickWorkspace(PROJECT));
    expect(mocks.createThread).toHaveBeenCalledWith("ws-1");
    expect(result.current.picking).toBe(false);
  });

  it("绑定失败：保留选择框并给出错误提示", async () => {
    candidates(["D:\\proj\\a", "D:\\proj\\b"]);
    mocks.bind.mockRejectedValue(new Error("boom"));
    const { result } = renderHook(() => useCreateCicdConversation());
    await act(async () => result.current.start());
    await act(async () => result.current.pickRepo("D:\\proj\\a"));
    expect(result.current.picking).toBe(true);
    expect(result.current.error).not.toBeNull();
    expect(mocks.deleteThread).toHaveBeenCalledWith("t-new");
  });

  it("查找仓库失败：打开选择框显示错误", async () => {
    mocks.invokeCmd.mockRejectedValue(new Error("CICD_THREAD_NOT_LOCAL"));
    const { result } = renderHook(() => useCreateCicdConversation());
    await act(async () => result.current.start());
    expect(result.current.picking).toBe(true);
    expect(result.current.repos).toEqual([]);
    expect(result.current.error).not.toBeNull();
  });
});
