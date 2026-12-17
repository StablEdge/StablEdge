import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";

import { useProjectCreation } from "./useProjectCreation";
import {
  PROJECT_CREATE_MODE,
  PROJECT_CREATED_NEW_CHAT_ACTION,
  PROJECT_CREATED_TOAST_TEST_ID,
} from "./constants";

const chatState = vi.hoisted(() => ({
  threads: [] as Array<{ id: string; workspaceUuid: string | null; updatedAt: number }>,
  refreshThreadList: vi.fn(),
  createThread: vi.fn(),
  switchThread: vi.fn(),
}));
const workspaceState = vi.hoisted(() => ({
  state: { workspaces: [] as Array<{ uuid: string; name: string; archived_at: string | null }> },
  previewReconcile: vi.fn(),
  confirmReconcile: vi.fn(),
  registerRemoteProject: vi.fn(),
  createCompositeProject: vi.fn(),
}));
const repoInit = vi.hoisted(() => ({ requestOnOpen: vi.fn() }));
const outcome = vi.hoisted(() => ({ revealCreatedProject: vi.fn() }));
const toast = vi.hoisted(() => ({ showUndoToast: vi.fn() }));

vi.mock("../../stores/chatStore", () => ({
  useChatStore: Object.assign(
    (selector: (state: typeof chatState) => unknown) => selector(chatState),
    { getState: () => chatState },
  ),
}));
vi.mock("../../stores/workspaceStore", () => ({
  useWorkspaceStore: (selector: (state: typeof workspaceState) => unknown) =>
    selector(workspaceState),
}));
vi.mock("../git-actions/repoInitStore", () => ({
  useRepoInitStore: { getState: () => repoInit },
}));
vi.mock("./projectCreationOutcome", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./projectCreationOutcome")>()),
  revealCreatedProject: outcome.revealCreatedProject,
}));
vi.mock("../../shared/ui/undoToastStore", () => ({
  showUndoToast: toast.showUndoToast,
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const { CREATE, START_CHAT } = PROJECT_CREATE_MODE;

const SCOPE_TOKEN = {
  authTenantId: "tenant",
  principalKey: "principal",
  storageTenantKey: "storage-tenant",
  storageUserKey: "storage-user",
  generation: 1,
};

function makePlan(overrides: Record<string, unknown> = {}) {
  return {
    plan: {
      action: "register",
      canonicalPath: "C:/demo",
      requestedName: "Demo",
      existingNames: [],
      markerUuid: null,
      proposedUuid: "ws-new",
      sourceUuid: null,
      boundThreadCount: 0,
      orphanThreadCount: 0,
      requiresConfirmation: false,
      conflictUuids: [],
      ...overrides,
    },
    scopeToken: SCOPE_TOKEN,
  };
}

const APPLY_RESULT = {
  workspaceUuid: "ws-new",
  reboundThreadIds: [],
  updatedOutputCount: 0,
  threadCountBefore: 0,
  threadCountAfter: 0,
};

describe("useProjectCreation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    chatState.threads = [];
    workspaceState.state.workspaces = [];
    workspaceState.confirmReconcile.mockResolvedValue(APPLY_RESULT);
  });

  it("本地目录直接登记后回调新项目 uuid、关闭弹窗，只创建时让侧栏闪新项目", async () => {
    workspaceState.previewReconcile.mockResolvedValue(makePlan());
    const onCreated = vi.fn();
    const { result } = renderHook(() => useProjectCreation(onCreated));

    act(() => result.current.openCreate());
    expect(result.current.creating).toBe(true);
    await act(() => result.current.confirmLocal("C:/demo", "Demo", true, CREATE));

    expect(repoInit.requestOnOpen).toHaveBeenCalledWith("C:/demo");
    expect(workspaceState.confirmReconcile).toHaveBeenCalledWith(makePlan(), false);
    expect(chatState.refreshThreadList).toHaveBeenCalledOnce();
    expect(onCreated).toHaveBeenCalledWith("ws-new");
    expect(outcome.revealCreatedProject).toHaveBeenCalledWith("ws-new");
    expect(chatState.createThread).not.toHaveBeenCalled();
    expect(result.current.creating).toBe(false);

    expect(toast.showUndoToast).toHaveBeenCalledOnce();
    const [input] = toast.showUndoToast.mock.calls[0];
    expect(input).toMatchObject({
      message: "sidebar.projectCreated",
      testId: PROJECT_CREATED_TOAST_TEST_ID,
    });
    expect(input.actions).toHaveLength(1);
    expect(input.actions[0]).toMatchObject({
      key: PROJECT_CREATED_NEW_CHAT_ACTION,
      label: "sidebar.newConversation",
    });
    input.actions[0].onSelect();
    expect(chatState.createThread).toHaveBeenCalledWith("ws-new");
  });

  it("「创建并开始对话」在回调之后新建一条绑定新项目的对话", async () => {
    workspaceState.previewReconcile.mockResolvedValue(makePlan());
    const onCreated = vi.fn();
    const { result } = renderHook(() => useProjectCreation(onCreated));

    await act(() => result.current.confirmLocal("C:/demo", "Demo", false, START_CHAT));

    expect(chatState.createThread).toHaveBeenCalledWith("ws-new");
    expect(onCreated.mock.invocationCallOrder[0]).toBeLessThan(
      chatState.createThread.mock.invocationCallOrder[0],
    );
    expect(outcome.revealCreatedProject).not.toHaveBeenCalled();
    expect(toast.showUndoToast).not.toHaveBeenCalled();
  });

  it("需要确认的重绑定在用户确认后才回调，并按原来点的按钮继续", async () => {
    const scopedPlan = makePlan({ action: "rebind", requiresConfirmation: true });
    workspaceState.previewReconcile.mockResolvedValue(scopedPlan);
    const onCreated = vi.fn();
    const { result } = renderHook(() => useProjectCreation(onCreated));

    act(() => result.current.openCreate());
    await act(() => result.current.confirmLocal("C:/demo", "Demo", false, START_CHAT));
    expect(result.current.pendingReconcile).toEqual(scopedPlan);
    expect(onCreated).not.toHaveBeenCalled();
    expect(chatState.createThread).not.toHaveBeenCalled();

    await act(() => result.current.confirmPendingReconcile());
    expect(workspaceState.confirmReconcile).toHaveBeenCalledWith(scopedPlan, true, {
      restoreArchived: false,
    });
    expect(result.current.pendingRelocated).toBeNull();
    expect(onCreated).toHaveBeenCalledWith("ws-new");
    expect(chatState.createThread).toHaveBeenCalledWith("ws-new");
    expect(result.current.pendingReconcile).toBeNull();
  });

  it("取消重绑定不回调也不应用方案", async () => {
    workspaceState.previewReconcile.mockResolvedValue(makePlan({ requiresConfirmation: true }));
    const onCreated = vi.fn();
    const { result } = renderHook(() => useProjectCreation(onCreated));

    await act(() => result.current.confirmLocal("C:/demo", "Demo", false, CREATE));
    act(() => result.current.cancelPendingReconcile());

    expect(result.current.pendingReconcile).toBeNull();
    expect(workspaceState.confirmReconcile).not.toHaveBeenCalled();
    expect(onCreated).not.toHaveBeenCalled();
  });

  it("远程项目与联调组都回调各自返回的 uuid", async () => {
    workspaceState.registerRemoteProject.mockResolvedValue({ uuid: "ws-remote" });
    workspaceState.createCompositeProject.mockResolvedValue({ uuid: "ws-group" });
    const onCreated = vi.fn();
    const { result } = renderHook(() => useProjectCreation(onCreated));

    await act(() => result.current.confirmRemote("profile", "/srv/app", "App", CREATE));
    await act(() => result.current.confirmComposite("Group", [], START_CHAT));

    expect(workspaceState.registerRemoteProject).toHaveBeenCalledWith("profile", "/srv/app", "App");
    expect(onCreated.mock.calls).toEqual([["ws-remote"], ["ws-group"]]);
    expect(outcome.revealCreatedProject).toHaveBeenCalledWith("ws-remote");
    expect(chatState.createThread).toHaveBeenCalledWith("ws-group");
  });

  it("创建失败时显示错误、弹窗不关且不回调，之后可以重试", async () => {
    workspaceState.registerRemoteProject.mockRejectedValueOnce(new Error("boom"));
    workspaceState.registerRemoteProject.mockResolvedValueOnce({ uuid: "ws-remote" });
    const onCreated = vi.fn();
    const { result } = renderHook(() => useProjectCreation(onCreated));

    act(() => result.current.openCreate());
    await act(() => result.current.confirmRemote("profile", "/srv/app", "App", START_CHAT));

    expect(result.current.error).toBe("boom");
    expect(result.current.saving).toBe(false);
    expect(result.current.creating).toBe(true);
    expect(onCreated).not.toHaveBeenCalled();

    await act(() => result.current.confirmRemote("profile", "/srv/app", "App", START_CHAT));
    expect(result.current.error).toBeNull();
    expect(chatState.createThread).toHaveBeenCalledWith("ws-remote");
  });
});
