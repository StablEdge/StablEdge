import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";

import { CMD } from "../../platform/commands";
import { ERROR_CODE } from "../../platform/errorCodes";
import { CommandError } from "../../platform/invoke";
import { PROJECT_CREATE_MODE } from "./constants";
import { restoreArchivedProject } from "./existingProject";
import { useProjectCreation } from "./useProjectCreation";

const chatState = vi.hoisted(() => ({
  threads: [] as Array<{ id: string; workspaceUuid: string | null; updatedAt: number }>,
  refreshThreadList: vi.fn(),
  createThread: vi.fn(),
  switchThread: vi.fn(),
}));
const workspaceState = vi.hoisted(() => ({
  state: { workspaces: [] as Array<{ uuid: string; name: string; archived_at: string | null }> },
  load: vi.fn(async () => {}),
  previewReconcile: vi.fn(),
  confirmReconcile: vi.fn(),
  registerRemoteProject: vi.fn(),
  createCompositeProject: vi.fn(),
}));
const repoInit = vi.hoisted(() => ({ requestOnOpen: vi.fn() }));
const toast = vi.hoisted(() => ({ showUndoToast: vi.fn() }));
const platform = vi.hoisted(() => ({
  invokeCmd: vi.fn(async () => ({})),
  scopeToken: { generation: 7 },
}));

vi.mock("../../stores/chatStore", () => ({
  useChatStore: Object.assign(
    (selector: (state: typeof chatState) => unknown) => selector(chatState),
    { getState: () => chatState },
  ),
}));
vi.mock("../../stores/workspaceStore", () => ({
  useWorkspaceStore: Object.assign(
    (selector: (state: typeof workspaceState) => unknown) => selector(workspaceState),
    { getState: () => workspaceState },
  ),
}));
vi.mock("../git-actions/repoInitStore", () => ({
  useRepoInitStore: { getState: () => repoInit },
}));
vi.mock("../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/invoke")>()),
  invokeCmd: platform.invokeCmd,
}));
vi.mock("../../platform/accountScope", () => ({
  requireAccountScopeToken: () => platform.scopeToken,
}));
vi.mock("./projectCreationOutcome", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./projectCreationOutcome")>()),
  revealCreatedProject: vi.fn(),
}));
vi.mock("../../shared/ui/undoToastStore", () => ({
  showUndoToast: toast.showUndoToast,
}));
vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const { CREATE, START_CHAT } = PROJECT_CREATE_MODE;
const ARCHIVED_AT = "2026-11-20T08:30:00Z";

function target(uuid: string, name: string, archivedAt: string | null = null) {
  return {
    uuid,
    name,
    kind: "local",
    path: "D:/old/demo",
    pathExists: false,
    archivedAt,
    threadCount: 3,
  };
}

function makePlan(overrides: Record<string, unknown> = {}) {
  return {
    plan: {
      action: "idempotent_refresh",
      relocateUuid: null,
      markerStatus: "match",
      target: target("ws-demo", "Demo"),
      canonicalPath: "C:/demo",
      requestedName: "Demo",
      existingNames: ["Demo 旧名"],
      markerUuid: "ws-demo",
      proposedUuid: "ws-demo",
      sourceUuid: null,
      boundThreadCount: 0,
      orphanThreadCount: 0,
      requiresConfirmation: false,
      conflictUuids: [],
      ...overrides,
    },
    scopeToken: { generation: 1 },
  };
}

function project(uuid: string, name: string, archivedAt: string | null = null) {
  return { uuid, name, archived_at: archivedAt };
}

async function hitExisting(
  plan = makePlan(),
  options: Parameters<typeof useProjectCreation>[1] = {},
  mode: (typeof PROJECT_CREATE_MODE)[keyof typeof PROJECT_CREATE_MODE] = START_CHAT,
) {
  workspaceState.previewReconcile.mockResolvedValue(plan);
  const onCreated = vi.fn();
  const hook = renderHook(() => useProjectCreation(onCreated, options));
  act(() => hook.result.current.openCreate());
  await act(() => hook.result.current.confirmLocal("C:/demo", "Demo", true, mode));
  return { ...hook, onCreated };
}

describe("useProjectCreation：目录已经是项目", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    chatState.threads = [];
    workspaceState.state.workspaces = [project("ws-demo", "Demo")];
  });

  it("目录已登记（idempotent_refresh）时报「已是项目」，不应用方案、不回调、不初始化 Git", async () => {
    // 项目清单被「最近 10 个」截掉也要认得出：名称和归档状态只读 plan.target。
    workspaceState.state.workspaces = [];
    const { result, onCreated } = await hitExisting();

    expect(result.current.existingProject).toEqual({
      uuid: "ws-demo",
      name: "Demo",
      archived: false,
    });
    expect(result.current.error).toBeNull();
    expect(result.current.creating).toBe(true);
    expect(workspaceState.confirmReconcile).not.toHaveBeenCalled();
    expect(repoInit.requestOnOpen).not.toHaveBeenCalled();
    expect(onCreated).not.toHaveBeenCalled();
  });

  it("多个项目认领同一目录（conflict）时优先取 .sd 标记认的那个", async () => {
    workspaceState.state.workspaces = [project("ws-a", "A"), project("ws-b", "B")];
    const plan = makePlan({
      action: "conflict",
      requiresConfirmation: true,
      markerUuid: "ws-b",
      proposedUuid: "",
      conflictUuids: ["ws-a", "ws-b"],
      target: target("ws-b", "B"),
    });
    const { result } = await hitExisting(plan);

    expect(result.current.existingProject).toEqual({ uuid: "ws-b", name: "B", archived: false });
    expect(result.current.pendingReconcile).toBeNull();
  });

  it("「打开该项目」切到该项目最近的对话，不另外新建对话", async () => {
    chatState.threads = [
      { id: "t-old", workspaceUuid: "ws-demo", updatedAt: 1 },
      { id: "t-new", workspaceUuid: "ws-demo", updatedAt: 5 },
      { id: "t-other", workspaceUuid: "ws-x", updatedAt: 9 },
    ];
    const { result } = await hitExisting();

    await act(() => result.current.openExistingProject());

    expect(chatState.switchThread).toHaveBeenCalledWith("t-new");
    expect(chatState.createThread).not.toHaveBeenCalled();
    expect(result.current.creating).toBe(false);
    expect(result.current.existingProject).toBeNull();
  });

  it("项目还没有对话时打开它会新建一条绑定它的对话", async () => {
    const { result } = await hitExisting(makePlan(), {}, CREATE);

    await act(() => result.current.openExistingProject());

    expect(chatState.createThread).toHaveBeenCalledWith("ws-demo");
  });

  it("已归档的项目先恢复再切过去", async () => {
    const restoreArchived = vi.fn(async () => {});
    const onOpenExisting = vi.fn();
    const archivedPlan = makePlan({ target: target("ws-demo", "Demo", ARCHIVED_AT) });
    const { result } = await hitExisting(archivedPlan, { restoreArchived, onOpenExisting });
    expect(result.current.existingProject?.archived).toBe(true);

    await act(() => result.current.openExistingProject());

    expect(restoreArchived).toHaveBeenCalledWith("ws-demo");
    expect(onOpenExisting).toHaveBeenCalledWith("ws-demo");
    expect(restoreArchived.mock.invocationCallOrder[0]).toBeLessThan(
      onOpenExisting.mock.invocationCallOrder[0],
    );
    expect(chatState.switchThread).not.toHaveBeenCalled();
    expect(result.current.creating).toBe(false);
  });

  it("恢复失败时按「创建失败」报错，弹窗不关，链接还能重试", async () => {
    const restoreArchived = vi.fn(async () => {
      throw new CommandError({
        code: ERROR_CODE.ARCHIVE_TARGET_NOT_FOUND,
        message: "gone",
        retryable: false,
      });
    });
    const archivedPlan = makePlan({ target: target("ws-demo", "Demo", ARCHIVED_AT) });
    const { result } = await hitExisting(archivedPlan, { restoreArchived });

    await act(() => result.current.openExistingProject());

    expect(result.current.error).toBe("gone");
    expect(result.current.creating).toBe(true);
    expect(result.current.existingProject?.uuid).toBe("ws-demo");
    expect(chatState.switchThread).not.toHaveBeenCalled();
    expect(chatState.createThread).not.toHaveBeenCalled();
  });

  it("恢复接缝走 workspace_set_archived(archived=false) 后刷新项目清单", async () => {
    await restoreArchivedProject("ws-demo");

    expect(platform.invokeCmd).toHaveBeenCalledWith(CMD.WORKSPACE_SET_ARCHIVED, {
      uuid: "ws-demo",
      archived: false,
      scopeToken: platform.scopeToken,
    });
    expect(workspaceState.load).toHaveBeenCalledOnce();
  });
});

describe("useProjectCreation：目录是搬走的旧项目（move）", () => {
  const movePlan = (archivedAt: string | null = null) =>
    makePlan({
      action: "move",
      requiresConfirmation: true,
      target: { ...target("ws-demo", "Demo 旧项目", archivedAt), pathExists: true },
    });

  beforeEach(() => {
    vi.clearAllMocks();
    chatState.threads = [];
    workspaceState.state.workspaces = [];
    workspaceState.confirmReconcile.mockResolvedValue({ workspaceUuid: "ws-demo" });
  });

  it("不报「已是项目」，改问「恢复之前的项目」，确认框信息取自 plan.target", async () => {
    const { result } = await hitExisting(movePlan(), {}, CREATE);

    expect(result.current.existingProject).toBeNull();
    expect(result.current.pendingRelocated).toEqual({
      uuid: "ws-demo",
      name: "Demo 旧项目",
      oldPath: "D:/old/demo",
      oldPathExists: true,
      threadCount: 3,
      archived: false,
    });
  });

  it("已归档的旧项目确认时带 restoreArchived，轻提示说「已恢复」并用库里的项目名", async () => {
    const plan = movePlan(ARCHIVED_AT);
    const { result } = await hitExisting(plan, {}, CREATE);

    await act(() => result.current.confirmPendingReconcile());

    expect(workspaceState.confirmReconcile).toHaveBeenCalledWith(plan, true, {
      restoreArchived: true,
    });
    expect(result.current.pendingRelocated).toBeNull();
    expect(toast.showUndoToast).toHaveBeenCalledOnce();
    expect(toast.showUndoToast.mock.calls[0][0]).toMatchObject({
      message: "archive.projectRestored",
    });
  });

  it("「创建并开始对话」恢复后在旧项目里新开对话，不弹轻提示", async () => {
    const { result } = await hitExisting(movePlan(), {}, START_CHAT);

    await act(() => result.current.confirmPendingReconcile());

    expect(workspaceState.confirmReconcile).toHaveBeenCalledWith(movePlan(), true, {
      restoreArchived: false,
    });
    expect(chatState.createThread).toHaveBeenCalledWith("ws-demo");
    expect(toast.showUndoToast).not.toHaveBeenCalled();
  });

  it("旧项目有对话在运行时 confirm 被拒，提示运行中的对话数，确认框留着", async () => {
    const alert = vi.spyOn(window, "alert").mockImplementation(() => {});
    workspaceState.confirmReconcile.mockRejectedValue(
      new CommandError({
        code: ERROR_CODE.WORKSPACE_RELOCATE_THREAD_RUNNING,
        message: "running",
        retryable: true,
        details: { runningThreadIds: ["t-1", "t-2"] },
      }),
    );
    const { result } = await hitExisting(movePlan(), {}, CREATE);

    await act(() => result.current.confirmPendingReconcile());

    expect(alert).toHaveBeenCalledWith("sidebar.relocateThreadRunning");
    expect(result.current.pendingRelocated?.uuid).toBe("ws-demo");
    alert.mockRestore();
  });
});
