import { beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceReconcilePlan } from "../../generated/commands";
import { i18n } from "../../i18n";
import { ERROR_CODE } from "../../platform/errorCodes";
import { CommandError } from "../../platform/invoke";
import { useUndoToastStore } from "../../shared/ui/undoToastStore";
import { useChatStore } from "../../stores/chatStore";
import { useRemoteTurnStore } from "../remote-control/remoteTurnStore";
import {
  cancelPendingRelocate,
  confirmPendingRelocate,
  startRelocate,
  useRelocateStore,
} from "./relocateFlow";

const mocks = vi.hoisted(() => ({
  pick: vi.fn(),
  previewRelocate: vi.fn(),
  confirmReconcile: vi.fn(),
  load: vi.fn(() => Promise.resolve()),
}));

vi.mock("../../platform/dialog", () => ({ pickDirectoryPath: mocks.pick }));
vi.mock("../../stores/workspaceStore", () => ({
  useWorkspaceStore: {
    getState: () => ({
      state: { workspaces: [{ uuid: "ws-z", name: "Zeta" }] },
      previewRelocate: mocks.previewRelocate,
      confirmReconcile: mocks.confirmReconcile,
      load: mocks.load,
    }),
  },
}));

const target = { uuid: "ws-a", name: "Alpha" };

function plan(overrides: Partial<WorkspaceReconcilePlan>): WorkspaceReconcilePlan {
  return {
    action: "move",
    canonicalPath: "D:/new/alpha",
    requestedName: null,
    existingNames: [],
    markerUuid: "ws-a",
    proposedUuid: "ws-a",
    sourceUuid: "ws-a",
    boundThreadCount: 0,
    orphanThreadCount: 3,
    requiresConfirmation: true,
    conflictUuids: [],
    relocateUuid: "ws-a",
    markerStatus: "match",
    target: null,
    ...overrides,
  };
}

function scoped(p: WorkspaceReconcilePlan) {
  return { plan: p, scopeToken: "scope-token" as never };
}

function commandError(code: string, details?: Record<string, unknown>) {
  return new CommandError({ code, message: code, retryable: false, details: details as never });
}

function toast() {
  return useUndoToastStore.getState().current;
}

beforeEach(() => {
  // 文案按「键|参数」断言，不依赖语言包。
  vi.spyOn(i18n, "t").mockImplementation(((key: string, options?: Record<string, unknown>) => {
    const { ns: _ns, ...params } = options ?? {};
    return `${key}|${JSON.stringify(params)}`;
  }) as never);
  mocks.pick.mockReset().mockResolvedValue("D:/new/alpha");
  mocks.previewRelocate.mockReset();
  mocks.confirmReconcile.mockReset().mockResolvedValue({ relocated: null });
  mocks.load.mockClear();
  useRelocateStore.setState({ pending: null, busy: false });
  useUndoToastStore.setState({ current: null });
  useChatStore.setState({
    threads: [{ id: "t1", title: "一", createdAt: 1, updatedAt: 1, workspaceUuid: "ws-a" }],
    streamingByThread: {},
  });
  useRemoteTurnStore.setState({ busyThreads: {} });
});

describe("relocateFlow", () => {
  it("本窗口有对话在跑：不弹选目录，直接提示", async () => {
    useChatStore.setState({ streamingByThread: { t1: true } as never });
    await startRelocate(target);
    expect(mocks.pick).not.toHaveBeenCalled();
    expect(String(toast()?.message)).toContain("relocate.error.threadRunning");
  });

  it("取消选目录：什么都不做", async () => {
    mocks.pick.mockResolvedValue(null);
    await startRelocate(target);
    expect(mocks.previewRelocate).not.toHaveBeenCalled();
    expect(useRelocateStore.getState()).toMatchObject({ pending: null, busy: false });
  });

  it("idempotent_refresh：不弹确认框，直接确认（confirmed=false、不恢复归档）", async () => {
    const p = scoped(plan({ action: "idempotent_refresh", requiresConfirmation: false }));
    mocks.previewRelocate.mockResolvedValue(p);
    await startRelocate(target);
    expect(mocks.previewRelocate).toHaveBeenCalledWith("ws-a", "D:/new/alpha");
    expect(mocks.confirmReconcile).toHaveBeenCalledWith(p, false, { restoreArchived: false });
    expect(useRelocateStore.getState().pending).toBeNull();
    expect(String(toast()?.message)).toContain("relocate.reconnected");
  });

  it("move：先挂起等确认，确认后 confirmed=true、不恢复归档", async () => {
    const p = scoped(plan({}));
    mocks.previewRelocate.mockResolvedValue(p);
    await startRelocate(target);
    expect(mocks.confirmReconcile).not.toHaveBeenCalled();
    expect(useRelocateStore.getState().pending).toEqual({ target, scopedPlan: p });

    mocks.confirmReconcile.mockResolvedValue({
      relocated: { oldPath: "D:/old", newPath: "D:/new/alpha", rewritten: {}, warnings: [] },
    });
    await confirmPendingRelocate();
    expect(mocks.confirmReconcile).toHaveBeenCalledWith(p, true, { restoreArchived: false });
    expect(useRelocateStore.getState().pending).toBeNull();
    expect(String(toast()?.message)).toContain("relocate.done|");
  });

  it("确认后有改写警告：提示条数", async () => {
    useRelocateStore.setState({ pending: { target, scopedPlan: scoped(plan({})) } });
    mocks.confirmReconcile.mockResolvedValue({
      relocated: { oldPath: "a", newPath: "b", rewritten: {}, warnings: ["x", "y"] },
    });
    await confirmPendingRelocate();
    expect(String(toast()?.message)).toContain(
      'relocate.doneWithWarnings|{"name":"Alpha","count":2}',
    );
  });

  it("取消确认框：丢掉计划", () => {
    useRelocateStore.setState({ pending: { target, scopedPlan: scoped(plan({})) } });
    cancelPendingRelocate();
    expect(useRelocateStore.getState().pending).toBeNull();
  });

  it("计划过期：提示带「重新选择」，点了重新走一遍", async () => {
    useRelocateStore.setState({ pending: { target, scopedPlan: scoped(plan({})) } });
    mocks.confirmReconcile.mockRejectedValue(
      commandError(ERROR_CODE.WORKSPACE_RELOCATE_PLAN_STALE),
    );
    await confirmPendingRelocate();
    expect(useRelocateStore.getState().pending).toBeNull();
    expect(String(toast()?.message)).toContain("relocate.error.planStale");
    expect(toast()?.actions?.map((a) => a.key)).toEqual(["retry"]);

    mocks.pick.mockResolvedValue(null);
    toast()?.actions?.[0].onSelect();
    await vi.waitFor(() => expect(mocks.pick).toHaveBeenCalledTimes(1));
  });

  it("项目已被删除：提示后刷新项目清单", async () => {
    mocks.previewRelocate.mockRejectedValue(
      commandError(ERROR_CODE.WORKSPACE_RELOCATE_TARGET_NOT_FOUND),
    );
    await startRelocate(target);
    expect(mocks.load).toHaveBeenCalledTimes(1);
    expect(String(toast()?.message)).toContain("relocate.error.targetNotFound");
  });

  it("目录已是别的项目：从项目清单里找名字", async () => {
    mocks.previewRelocate.mockRejectedValue(
      commandError(ERROR_CODE.WORKSPACE_RELOCATE_PATH_CLAIMED, { conflictUuids: ["ws-z"] }),
    );
    await startRelocate(target);
    expect(String(toast()?.message)).toContain('relocate.error.pathClaimedNamed|{"name":"Zeta"}');
  });
});
