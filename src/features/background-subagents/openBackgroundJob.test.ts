import { beforeEach, describe, expect, it, vi } from "vitest";

const focusTerminalSession = vi.fn((..._args: unknown[]) => undefined);
const openChatFile = vi.fn((..._args: unknown[]) => Promise.resolve());
const openSubAgentTab = vi.fn((..._args: unknown[]) => undefined);

vi.mock("../../platform/invoke", () => ({ invokeCmd: vi.fn(() => Promise.resolve([])) }));
vi.mock("../../i18n/t", () => ({ tChat: (key: string) => key }));
vi.mock("../terminal-workspace/terminalSessionFocus", () => ({
  focusTerminalSession: (...args: unknown[]) => focusTerminalSession(...args),
}));
vi.mock("../chat-peek/openFromChat", () => ({
  openChatFile: (...args: unknown[]) => openChatFile(...args),
}));
vi.mock("../../stores/subAgentTabActions", () => ({
  openSubAgentTab: (...args: unknown[]) => openSubAgentTab(...args),
}));

import type { ChatSegment, WorkerGroupData, WorkerInfo } from "../../entities/chat/types";
import { useChatStore } from "../../stores/chatStore";
import { useTerminalStore } from "../../stores/terminalStore";
import { useSystemReminderStore } from "../system-reminders/systemReminderStore";
import {
  openBackgroundSubagent,
  openBackgroundTerminal,
  TERMINAL_GONE_REMINDER_ID_PREFIX,
} from "./openBackgroundJob";

const THREAD = "thread-open-job";
const SHELL = "term-7";
const LOG = "D:/proj/.cache/terminal_log/term-7.txt";

type Sessions = ReturnType<typeof useTerminalStore.getState>["sessions"];

function sessions(list: Array<{ shell_id: string; status: string; log_path?: string }>): Sessions {
  return list as unknown as Sessions;
}

function seedTerminals(list: Sessions, afterRefresh?: Sessions) {
  const refreshList = vi.fn(() => {
    if (afterRefresh) useTerminalStore.setState({ sessions: afterRefresh });
    return Promise.resolve();
  });
  useTerminalStore.setState({ sessions: list, refreshList });
  return refreshList;
}

function reminderIds(): string[] {
  return useSystemReminderStore.getState().reminders.map((item) => item.id);
}

function card(worker: WorkerInfo): ChatSegment {
  return {
    id: "seg-wg",
    threadId: THREAD,
    turnId: "turn-1",
    role: "assistant",
    segType: "worker_group",
    content: "",
    seqNo: 1,
    createdAt: 0,
    metadata: { workerGroup: { workers: [worker], allDone: false } satisfies WorkerGroupData },
  };
}

describe("openBackgroundTerminal", () => {
  beforeEach(() => {
    focusTerminalSession.mockClear();
    openChatFile.mockClear();
    useSystemReminderStore.getState().reset();
  });

  it("会话还在：亮起终端区并切到那个 shell，不刷新列表", async () => {
    const refreshList = seedTerminals(sessions([{ shell_id: SHELL, status: "running" }]));
    await openBackgroundTerminal(SHELL, "npm run build");
    expect(focusTerminalSession).toHaveBeenCalledWith(SHELL);
    expect(refreshList).not.toHaveBeenCalled();
    expect(openChatFile).not.toHaveBeenCalled();
  });

  it("已退出但没被 kill 的会话仍有标签，照样切过去", async () => {
    seedTerminals(sessions([{ shell_id: SHELL, status: "exited", log_path: LOG }]));
    await openBackgroundTerminal(SHELL, "npm run build");
    expect(focusTerminalSession).toHaveBeenCalledWith(SHELL);
    expect(openChatFile).not.toHaveBeenCalled();
  });

  it("快照里还没有刚开的 shell：先刷新一次再切过去", async () => {
    const refreshList = seedTerminals(
      sessions([]),
      sessions([{ shell_id: SHELL, status: "running" }]),
    );
    await openBackgroundTerminal(SHELL, "npm run build");
    expect(refreshList).toHaveBeenCalledTimes(1);
    expect(focusTerminalSession).toHaveBeenCalledWith(SHELL);
  });

  it("会话已被 kill（终端标签已关）：在编辑器栏打开它的日志", async () => {
    seedTerminals(sessions([{ shell_id: SHELL, status: "killed", log_path: LOG }]));
    await openBackgroundTerminal(SHELL, "npm run build");
    expect(focusTerminalSession).not.toHaveBeenCalled();
    expect(openChatFile).toHaveBeenCalledWith(LOG, { direct: true });
  });

  it("刷新后仍找不到、也没有日志：发一条提示，不动布局", async () => {
    seedTerminals(sessions([]), sessions([]));
    await openBackgroundTerminal(SHELL, "npm run build");
    expect(focusTerminalSession).not.toHaveBeenCalled();
    expect(openChatFile).not.toHaveBeenCalled();
    expect(reminderIds()).toEqual([`${TERMINAL_GONE_REMINDER_ID_PREFIX}${SHELL}`]);
  });

  it("被 kill 且没有日志路径：同样只提示", async () => {
    seedTerminals(sessions([{ shell_id: SHELL, status: "killed", log_path: "" }]));
    await openBackgroundTerminal(SHELL, "npm run build");
    expect(openChatFile).not.toHaveBeenCalled();
    expect(reminderIds()).toEqual([`${TERMINAL_GONE_REMINDER_ID_PREFIX}${SHELL}`]);
  });

  it("没有 shell_id 时不刷新列表，直接提示", async () => {
    const refreshList = seedTerminals(sessions([]));
    await openBackgroundTerminal("", "npm run build");
    expect(refreshList).not.toHaveBeenCalled();
    expect(focusTerminalSession).not.toHaveBeenCalled();
    expect(reminderIds()).toHaveLength(1);
  });
});

describe("openBackgroundSubagent", () => {
  const worker: WorkerInfo = {
    id: "w1",
    title: "调研",
    status: "running",
    parentThreadId: THREAD,
    instanceThreadId: "subagent-instance-9",
  };

  beforeEach(() => {
    openSubAgentTab.mockClear();
    useChatStore.setState({ segmentsByThread: {}, renderPagesByThread: {} });
  });

  it("重启后卡片只在分页投影里：仍带上 worker（含实例线程 id）打开", () => {
    useChatStore.setState({
      renderPagesByThread: {
        [THREAD]: {
          segments: [card(worker)],
          hasMoreBefore: false,
          minSeqNo: 1,
          maxSeqNo: 1,
          totalCount: 1,
          revision: 1,
          loadingEarlier: false,
        },
      },
    });
    openBackgroundSubagent(THREAD, "w1", "调研");
    expect(openSubAgentTab).toHaveBeenCalledWith(
      "w1",
      "调研",
      expect.objectContaining({ instanceThreadId: "subagent-instance-9" }),
    );
  });

  it("内存段里有卡片时直接用", () => {
    useChatStore.setState({ segmentsByThread: { [THREAD]: [card(worker)] } });
    openBackgroundSubagent(THREAD, "w1", "调研");
    expect(openSubAgentTab).toHaveBeenCalledWith(
      "w1",
      "调研",
      expect.objectContaining({ id: "w1" }),
    );
  });

  it("哪里都找不到卡片：仍按 worker id 打开（回退到隐藏线程）", () => {
    openBackgroundSubagent(THREAD, "w-missing", "未知");
    expect(openSubAgentTab).toHaveBeenCalledWith("w-missing", "未知", undefined);
  });
});
