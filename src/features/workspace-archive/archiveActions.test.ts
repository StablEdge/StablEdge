import { beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "../../i18n";
import { CommandError } from "../../platform/invoke";
import { useUndoToastStore } from "../../shared/ui/undoToastStore";
import { useChatStore } from "../../stores/chatStore";
import { useRemoteTurnStore } from "../remote-control/remoteTurnStore";
import { archiveProject, archiveThreads, restoreProject } from "./archiveActions";

const invoke = vi.hoisted(() => vi.fn());
const emitUiEvent = vi.hoisted(() => vi.fn(() => Promise.resolve()));

vi.mock("../../platform/invoke", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/invoke")>()),
  invokeCmd: invoke,
}));
vi.mock("../../platform/accountScope", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/accountScope")>()),
  captureAccountScopeToken: () => "scope-token",
}));
vi.mock("../../platform/emit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../platform/emit")>()),
  emitUiEvent,
}));

const project = { uuid: "ws-a", name: "Alpha" };

function toast() {
  return useUndoToastStore.getState().current;
}

beforeEach(() => {
  // 文案按「键|数量」断言，不依赖语言包。
  vi.spyOn(i18n, "t").mockImplementation(
    ((key: string, options?: { count?: number }) => `${key}|${options?.count ?? ""}`) as never,
  );
  invoke.mockReset();
  invoke.mockResolvedValue({});
  emitUiEvent.mockClear();
  useUndoToastStore.setState({ current: null });
  useChatStore.setState({
    threads: [
      { id: "t1", title: "一", createdAt: 1, updatedAt: 1, workspaceUuid: "ws-a" },
      { id: "t2", title: "二", createdAt: 1, updatedAt: 1, workspaceUuid: "ws-b" },
    ],
    streamingByThread: {},
  });
  useRemoteTurnStore.setState({ busyThreads: {} });
});

describe("archiveActions", () => {
  it("归档项目：调命令后弹可撤销提示，撤销即调同一条命令设回 false", async () => {
    expect(await archiveProject(project)).toBe(true);
    expect(invoke).toHaveBeenCalledWith("workspace_set_archived", {
      uuid: "ws-a",
      archived: true,
      scopeToken: "scope-token",
    });
    expect(toast()?.testId).toBe("archive-toast");
    expect(toast()?.actions?.map((a) => a.key)).toEqual(["undo", "settings"]);

    toast()?.actions?.[0].onSelect();
    await vi.waitFor(() =>
      expect(invoke).toHaveBeenLastCalledWith("workspace_set_archived", {
        uuid: "ws-a",
        archived: false,
        scopeToken: "scope-token",
      }),
    );
  });

  it("项目下有对话在跑：前端先拒绝，不调命令", async () => {
    // 运行判断只看有没有这一项，内容不关心。
    useChatStore.setState({ streamingByThread: { t1: {} as never } });
    expect(await archiveProject(project)).toBe(false);
    expect(invoke).not.toHaveBeenCalled();
    expect(toast()?.testId).toBe("archive-running-toast");
    expect(String(toast()?.message)).toBe("archive.runningRejected|1");
  });

  it("别的项目的对话在跑不影响；渠道轮次也算运行中", async () => {
    useRemoteTurnStore.setState({ busyThreads: { t2: true } });
    expect(await archiveProject(project)).toBe(true);
    expect(await archiveThreads([{ id: "t2", title: "二" }])).toBe(false);
  });

  it("宿主报 ARCHIVE_THREAD_RUNNING 时按 runningThreadIds 计数", async () => {
    invoke.mockRejectedValueOnce(
      new CommandError({
        code: "ARCHIVE_THREAD_RUNNING",
        message: "running",
        retryable: false,
        details: { runningThreadIds: ["x", "y"] } as never,
      }),
    );
    expect(await archiveThreads([{ id: "t1", title: "一" }])).toBe(false);
    expect(toast()?.testId).toBe("archive-running-toast");
    expect(String(toast()?.message)).toBe("archive.runningRejected|2");
  });

  it("其他失败弹失败提示", async () => {
    invoke.mockRejectedValueOnce(new Error("boom"));
    expect(await restoreProject(project)).toBe(false);
    expect(toast()?.testId).toBe("archive-failed-toast");
  });

  it("批量归档对话；设置页里归档不带「在设置中查看」", async () => {
    await archiveThreads(
      [
        { id: "t1", title: "一" },
        { id: "t2", title: "二" },
      ],
      { viewInSettings: false },
    );
    expect(invoke).toHaveBeenCalledWith("thread_set_archived", {
      threadIds: ["t1", "t2"],
      archived: true,
      scopeToken: "scope-token",
    });
    expect(toast()?.actions?.map((a) => a.key)).toEqual(["undo"]);
    expect(String(toast()?.message)).toBe("archive.threadsArchived|2");
  });

  it("撤销后不再弹「已恢复」", async () => {
    await archiveProject(project);
    toast()?.actions?.[0].onSelect();
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledTimes(2));
    expect(toast()?.testId).toBe("archive-toast");
    expect(String(toast()?.message)).not.toContain("projectRestored");
  });
});
