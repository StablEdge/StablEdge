import { beforeEach, describe, expect, it, vi } from "vitest";
import { CMD } from "../platform/commands";
import { useChatStore } from "./chatStore";
import { useTaskGraphStore } from "../features/task/taskGraphStore";
import { useTaskStore } from "../features/task/taskStore";
import { useArtifactOutputStore } from "./artifactOutputStore";
import { resetUserStores } from "./resetUserStores";
import { useEnterpriseEntitlementStore } from "./enterpriseEntitlementStore";
import { gitSnapshotCache, workspaceTreeCache } from "../features/workspace-cache";
import type { MemberGitSnapshot } from "./gitStatusSnapshot";
import { useProjectInstructionNoticeStore } from "../features/chat/projectInstructionNotice";
import { useScheduleInboxStore } from "../features/thread-schedule/inbox/inboxStore";
import { notifyRunFinished } from "../features/thread-schedule/inbox/scheduleNotifications";
import type { ThreadScheduleRunDto } from "../generated/commands";
import { useColleagueStripStore } from "../features/chat/colleague-strip/stripStore";

const invokeCmdMock = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));

vi.mock("../platform/invoke", () => ({
  invokeCmd: invokeCmdMock,
  invokeCommand: invokeCmdMock,
  CommandError: { is: () => false },
  isErrorCode: () => false,
}));

describe("resetUserStores", () => {
  beforeEach(async () => {
    invokeCmdMock.mockClear();
    await resetUserStores();
    invokeCmdMock.mockClear();
  });

  it("removes all previous-account chat snapshots and reload guards", async () => {
    useChatStore.setState({
      threads: [
        {
          id: "private-thread",
          title: "previous account",
          createdAt: 1,
          updatedAt: 1,
          isPinned: false,
          msgCount: 1,
          workspaceUuid: null,
        },
      ],
      activeThreadId: "private-thread",
      openTabIds: ["private-thread"],
      segmentsByThread: { "private-thread": [] },
      _loaded: true,
    });
    useTaskStore.setState({ tasksLoaded: true, selectedTaskId: "private-task" });
    useTaskGraphStore.setState({
      previews: { "private-task": ["shell"] },
      lastError: "previous account",
    });
    useEnterpriseEntitlementStore.setState({
      scopeKey: "user-1:c1",
      quota: {
        yyyymm: 202608,
        budget: "200.00000000",
        used: "1.00000000",
        remaining: "199.00000000",
        unlimited: false,
        source: "department",
        byModel: [],
      },
    });
    useArtifactOutputStore.setState({
      unseenIds: ["previous-output"],
      notifiedIds: ["previous-output"],
      items: [
        {
          id: "previous-output",
          idempotency_key: "previous-output",
          workspace_uuid: null,
          thread_id: "private-thread",
          turn_id: "turn-1",
          stream_id: "stream-1",
          tool_call_id: "tool-1",
          file_name: "output.md",
          stored_path: "C:/previous/output.md",
          file_size: 1,
          mime_type: "text/markdown",
          title: "previous account",
          description: "",
          source: "generated",
          primary: true,
          created_at: 1,
        },
      ],
    });

    await resetUserStores();

    expect(invokeCmdMock).toHaveBeenCalledWith(CMD.BROWSER_TAB_RECONCILE, {
      activeTabIds: [],
    });
    const state = useChatStore.getState();
    expect(state.threads).toEqual([]);
    expect(useEnterpriseEntitlementStore.getState().quota).toBeNull();
    expect(useEnterpriseEntitlementStore.getState().scopeKey).toBeNull();
    expect(state.activeThreadId).toBeNull();
    expect(state.openTabIds).toEqual([]);
    expect(state.segmentsByThread).toEqual({});
    expect(state._loaded).toBe(false);
    expect(useTaskStore.getState().tasksLoaded).toBe(false);
    expect(useTaskStore.getState().selectedTaskId).toBeNull();
    expect(useTaskGraphStore.getState().previews).toEqual({});
    expect(useTaskGraphStore.getState().lastError).toBeNull();
    expect(useArtifactOutputStore.getState().items).toEqual([]);
    expect(useArtifactOutputStore.getState().notifiedIds).toEqual([]);
    expect(useArtifactOutputStore.getState().unseenIds).toEqual([]);
  });

  it("clears composer notices that carry previous-account content", async () => {
    useProjectInstructionNoticeStore
      .getState()
      .report("private-thread", { reason: "file_too_large", detail: "AGENTS.md" });

    await resetUserStores();

    expect(useProjectInstructionNoticeStore.getState().byThread).toEqual({});
  });

  it("still clears user state when a cleanup side effect fails", async () => {
    useChatStore.setState({ activeThreadId: "private-thread", openTabIds: ["private-thread"] });
    invokeCmdMock.mockImplementation(async (cmd: string) => {
      if (cmd === CMD.BROWSER_TAB_RECONCILE) throw new Error("webview gone");
      return undefined;
    });

    await expect(resetUserStores()).resolves.toBeUndefined();

    expect(useChatStore.getState().activeThreadId).toBeNull();
    expect(useChatStore.getState().openTabIds).toEqual([]);
    invokeCmdMock.mockResolvedValue(undefined);
  });

  it("清空对话定时收件箱与已通知记账", async () => {
    useScheduleInboxStore.setState({
      runs: [{ id: "private-run", unread: true } as ThreadScheduleRunDto],
      unreadTotal: 3,
      schedulesLoaded: true,
      lastError: "previous account",
    });
    const finished = {
      run_id: "private-run",
      schedule_id: "s1",
      source_thread_id: "private-thread",
      exec_thread_id: null,
      status: "succeeded",
      delayed: false,
      unread: true,
    };
    expect(notifyRunFinished(finished, undefined)).toBe(true);
    expect(notifyRunFinished(finished, undefined)).toBe(false);

    await resetUserStores();

    const inbox = useScheduleInboxStore.getState();
    expect(inbox.runs).toEqual([]);
    expect(inbox.unreadTotal).toBe(0);
    expect(inbox.schedulesLoaded).toBe(false);
    expect(inbox.lastError).toBeNull();
    // 已通知记账也清了：同一 run id 在新账号下不会被当作「发过了」。
    expect(notifyRunFinished(finished, undefined)).toBe(true);
  });

  it("清空按工作区的文件树与 git 快照缓存", async () => {
    workspaceTreeCache.view("ws-a").set("/a", [{ name: "x", path: "/a/x", is_dir: false }]);
    workspaceTreeCache.view("ws-a").setExpanded("/a/src", true);
    gitSnapshotCache.save("ws-a", {
      signature: "project:ws-a",
      byMember: { "/a": { memberRoot: "/a" } as MemberGitSnapshot },
      lastRoot: "/a",
    });

    await resetUserStores();

    expect(workspaceTreeCache.workspaceKeys()).toEqual([]);
    expect(workspaceTreeCache.view("ws-a").isExpanded("/a/src")).toBe(false);
    expect(gitSnapshotCache.keys()).toEqual([]);
  });

  it("清空同事提示条的状态：上一个账号关掉的、看过的、记下的基线不带到下一个账号", async () => {
    useColleagueStripStore.setState({
      dismissed: new Set(["n-a#2"]),
      intakeBaseline: new Set(["in-1"]),
      intakeRead: new Set(["in-2"]),
    });

    await resetUserStores();

    const strip = useColleagueStripStore.getState();
    expect(strip.dismissed).toBeNull();
    expect(strip.intakeBaseline).toBeNull();
    expect(strip.intakeRead.size).toBe(0);
  });
});
