/**
 * 工作流一组的数据：读列表只留设了定时的、读完同步看过时间（只在看过时间读进内存后）、
 * 运行落盘事件防抖后只重读那一个任务、运行详情每次运行只读一次、跨页请求只留最后一个、
 * 在任务中心自己打开运行记录也记为看过（⑰）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => ({ invokeCmd: vi.fn() }));
vi.mock("../../../platform/invoke", () => invoke);

import { CMD } from "../../../platform/commands";
import { PERSIST_KEY } from "../../../platform/storage";
import { scopedPersistStorage } from "../../../platform/scopedStorage";
import { useAuthStore } from "../../../stores/authStore";
import { useTaskStore } from "../taskStore";
import { makeRun, makeTask, ms } from "./__fixtures__/workflowFixtures";
import { createWorkflowScheduleSync, subscribeTaskCenter } from "./useWorkflowScheduleSync";
import { useWorkflowRunsRequestStore } from "./workflowRunsRequest";
import { useWorkflowScheduleSeenStore } from "./workflowScheduleSeenStore";
import { useWorkflowScheduleStore } from "./workflowScheduleStore";

const SCHEDULED = makeTask("a");
const MANUAL = makeTask("m", { schedule: null });

function mockHost(runs: Record<string, unknown[]> = { a: [makeRun("r1", "a")] }) {
  invoke.invokeCmd.mockImplementation(async (cmd: string, args?: { taskId?: string }) => {
    if (cmd === CMD.TASK_LIST) return [SCHEDULED, MANUAL];
    if (cmd === CMD.TASK_RUN_LIST) return runs[args?.taskId ?? ""] ?? [];
    if (cmd === CMD.TASK_RUN_GET) {
      return { status: "succeeded", summary: "\n  日报已发到项目群\n第二行不要", nodeRuns: [] };
    }
    return null;
  });
}

describe("useWorkflowScheduleStore", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useWorkflowScheduleStore.getState().reset();
    useWorkflowScheduleSeenStore.setState({ seenAt: {} });
    mockHost();
  });

  it("refresh 只留设了定时的任务，只为它们读运行索引", async () => {
    await useWorkflowScheduleStore.getState().refresh();
    const state = useWorkflowScheduleStore.getState();
    expect(state.tasks.map((task) => task.id)).toEqual(["a"]);
    expect(state.runsByTask.a).toHaveLength(1);
    expect(invoke.invokeCmd).not.toHaveBeenCalledWith(CMD.TASK_RUN_LIST, { taskId: "m" });
    expect(state.loaded).toBe(true);
  });

  it("看过时间读进内存后才同步：第一次见到的任务记为现在", async () => {
    const hydrated = vi.spyOn(scopedPersistStorage, "isHydrated");
    hydrated.mockReturnValue(false);
    await useWorkflowScheduleStore.getState().refresh();
    expect(useWorkflowScheduleSeenStore.getState().seenAt).toEqual({});
    hydrated.mockImplementation((name) => name === PERSIST_KEY.WORKFLOW_SCHEDULE_SEEN_V1);
    await useWorkflowScheduleStore.getState().refresh();
    expect(Object.keys(useWorkflowScheduleSeenStore.getState().seenAt)).toEqual(["a"]);
    hydrated.mockRestore();
  });

  it("运行详情每次运行只读一次；成功的取记录里现成摘要的第一行", async () => {
    await Promise.all([
      useWorkflowScheduleStore.getState().loadRunDetail("a", "r1"),
      useWorkflowScheduleStore.getState().loadRunDetail("a", "r1"),
    ]);
    await useWorkflowScheduleStore.getState().loadRunDetail("a", "r1");
    const calls = invoke.invokeCmd.mock.calls.filter(([cmd]) => cmd === CMD.TASK_RUN_GET);
    expect(calls).toHaveLength(1);
    expect(useWorkflowScheduleStore.getState().runDetails.r1).toEqual({
      failure: null,
      result: "日报已发到项目群",
    });
  });
});

describe("createWorkflowScheduleSync", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    useWorkflowScheduleStore.getState().reset();
    mockHost();
    vi.spyOn(useAuthStore, "getState").mockReturnValue({
      ...useAuthStore.getState(),
      isAuthenticated: true,
      logoutPending: false,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("同一个任务的多条事件合并成一次只重读它", async () => {
    await useWorkflowScheduleStore.getState().refresh();
    invoke.invokeCmd.mockClear();
    const refreshTask = vi.spyOn(useWorkflowScheduleStore.getState(), "refreshTask");
    const sync = createWorkflowScheduleSync(50);
    sync.onRunChanged("a");
    sync.onRunChanged("a");
    await sync.flush();
    expect(refreshTask).toHaveBeenCalledTimes(1);
    expect(refreshTask).toHaveBeenCalledWith("a");
    sync.dispose();
  });

  it("任务列表变了：整份重读", async () => {
    const refresh = vi.spyOn(useWorkflowScheduleStore.getState(), "refresh");
    const sync = createWorkflowScheduleSync(50);
    sync.onRunChanged("a");
    sync.onTasksChanged();
    await sync.flush();
    expect(refresh).toHaveBeenCalledTimes(1);
    sync.dispose();
  });
});

describe("subscribeTaskCenter（⑰）", () => {
  const onTasksChanged = vi.fn();
  let unsubscribe: () => void = () => {};

  beforeEach(() => {
    vi.clearAllMocks();
    useWorkflowScheduleSeenStore.setState({ seenAt: { a: ms(11, 11, 8, 0) } });
    useTaskStore.setState({ selectedTaskId: null, runs: [] });
    unsubscribe = subscribeTaskCenter({ onTasksChanged });
  });

  afterEach(() => unsubscribe());

  it("在任务中心打开某任务的运行记录：看过时间记到最近一次定时运行的结束时间", () => {
    useTaskStore.setState({
      selectedTaskId: "a",
      runs: [makeRun("manual", "a", { trigger: "manual" }), makeRun("r1", "a")],
    });
    expect(useWorkflowScheduleSeenStore.getState().seenAt.a).toBe(ms(11, 11, 9, 2));
  });

  it("只有手动运行或没选中任务：不动看过时间", () => {
    useTaskStore.setState({ selectedTaskId: null, runs: [makeRun("r1", "a")] });
    useTaskStore.setState({
      selectedTaskId: "a",
      runs: [makeRun("manual", "a", { trigger: "manual" })],
    });
    expect(useWorkflowScheduleSeenStore.getState().seenAt.a).toBe(ms(11, 11, 8, 0));
  });
});

describe("useWorkflowRunsRequestStore", () => {
  it("连发只留最后一个，取走后清空", () => {
    const store = useWorkflowRunsRequestStore.getState();
    store.request({ taskId: "a", runId: "r1" });
    store.request({ taskId: "b", runId: null });
    expect(useWorkflowRunsRequestStore.getState().take()).toEqual({ taskId: "b", runId: null });
    expect(useWorkflowRunsRequestStore.getState().take()).toBeNull();
  });
});
