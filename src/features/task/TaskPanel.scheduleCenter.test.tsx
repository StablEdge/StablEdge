/**
 * 消息中心「查看全部定时」到了任务中心这一侧：画布没开时立刻切到「对话定时」子页；
 * 画布开着时不关画布、请求挂着（连发合并）；用户自己关掉画布回到列表时再切子页并清掉请求。
 */
import { act, render, screen } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./components/graph/TaskGraphEditor", () => ({
  TaskGraphEditor: () => <div data-testid="task-graph-editor" />,
}));
vi.mock("../thread-schedule/inbox/ThreadSchedulePage", () => ({
  ThreadSchedulePage: () => <div data-testid="thread-schedule-page" />,
}));
vi.mock("../thread-schedule/inbox/ThreadScheduleTabLabel", () => ({
  ThreadScheduleTabLabel: () => <span>对话定时</span>,
}));

import { initI18n } from "../../i18n";
import {
  requestScheduleCenter,
  useScheduleCenterRequestStore,
} from "../thread-schedule/titlebar/scheduleCenterRequest";
import { TaskPanel } from "./TaskPanel";
import { useTaskGraphStore, type TaskGraphEditorSession } from "./taskGraphStore";
import { useTaskStore } from "./taskStore";

const SESSION: TaskGraphEditorSession = {
  taskId: "task-1",
  isNew: false,
  createdAt: "2026-11-11T00:00:00.000Z",
  workspace: null,
  meta: { name: "日报", description: "", scheduleKind: "none", scheduleExpr: "", enabled: true },
  nodes: [],
  edges: [],
};

function openCanvas() {
  act(() => useTaskGraphStore.setState({ editor: SESSION }));
}

function schedulesTabSelected(): boolean {
  return screen.getByRole("tab", { name: "对话定时" }).getAttribute("aria-selected") === "true";
}

describe("TaskPanel：在任务中心查看全部", () => {
  beforeAll(async () => {
    await initI18n("zh-CN");
  });

  beforeEach(() => {
    useScheduleCenterRequestStore.setState({ seq: 0, pending: false });
    useTaskGraphStore.setState({ editor: null, lastError: null });
    useTaskStore.setState({
      tasks: [],
      tasksLoaded: true,
      lastError: null,
      selectedTaskId: null,
      loadTasks: vi.fn(async () => undefined),
    });
  });

  it("画布没开：立刻切到「对话定时」子页并清掉请求", () => {
    render(<TaskPanel />);
    expect(schedulesTabSelected()).toBe(false);

    act(() => requestScheduleCenter());

    expect(schedulesTabSelected()).toBe(true);
    expect(screen.getByTestId("thread-schedule-page")).toBeInTheDocument();
    expect(useScheduleCenterRequestStore.getState().pending).toBe(false);
  });

  it("画布开着：不关画布、不改编辑会话，请求挂着；连发只留一个", () => {
    render(<TaskPanel />);
    openCanvas();

    act(() => requestScheduleCenter());
    act(() => requestScheduleCenter());

    expect(screen.getByTestId("task-graph-editor")).toBeInTheDocument();
    expect(useTaskGraphStore.getState().editor).toBe(SESSION);
    expect(useScheduleCenterRequestStore.getState().pending).toBe(true);
    expect(useScheduleCenterRequestStore.getState().seq).toBe(2);
  });

  it("用户关掉画布回到列表：自动切到「对话定时」子页，请求被清掉，之后不再重放", () => {
    render(<TaskPanel />);
    openCanvas();
    act(() => requestScheduleCenter());
    expect(useScheduleCenterRequestStore.getState().pending).toBe(true);

    act(() => useTaskGraphStore.getState().closeEditor());

    expect(screen.queryByTestId("task-graph-editor")).toBeNull();
    expect(schedulesTabSelected()).toBe(true);
    expect(useScheduleCenterRequestStore.getState().pending).toBe(false);

    // 回到「任务」子页后再开关一次画布：请求已清，不会又被拉回「对话定时」。
    act(() => screen.getByRole("tab", { name: "任务" }).click());
    openCanvas();
    act(() => useTaskGraphStore.getState().closeEditor());
    expect(schedulesTabSelected()).toBe(false);
  });
});
