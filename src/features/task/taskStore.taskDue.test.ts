import { beforeEach, describe, expect, it, vi } from "vitest";

const runTaskNow = vi.fn(async (_def: unknown, opts?: { runId?: string; trigger?: string }) => ({
  runId: opts?.runId ?? "fresh",
  trigger: opts?.trigger ?? "manual",
  status: "succeeded",
}));
const invokeCmd = vi.fn(async (cmd: string, _args?: unknown) =>
  cmd === "task_get" ? { id: "t1", name: "T1", graph: { nodes: [] } } : undefined,
);

vi.mock("./runTask", () => ({
  runTaskNow: (def: unknown, opts?: { runId?: string; trigger?: string }) => runTaskNow(def, opts),
  getTaskStartFields: () => [],
}));
vi.mock("../../platform/invoke", () => ({
  invokeCmd: (cmd: string, args?: unknown) => invokeCmd(cmd, args),
}));
vi.mock("../../platform/commands", () => ({
  CMD: { TASK_GET: "task_get", TASK_RUN_SAVE: "task_run_save", TASK_RUN_LIST: "task_run_list" },
}));
vi.mock("../../platform/notification", () => ({
  DESKTOP_NOTIFY_KIND: { INFO: "info" },
  sendDesktopNotification: vi.fn(),
}));
vi.mock("../../platform/accountScope", () => ({
  currentAccountScopeGeneration: () => 1,
  isCurrentAccountScopeGeneration: () => true,
  requireAccountScopeToken: () => "scope",
}));

const { useTaskStore } = await import("./taskStore");

describe("handleTaskDue 透传触发方式与起始输入", () => {
  beforeEach(() => {
    runTaskNow.mockClear();
    invokeCmd.mockClear();
  });

  it("终端转交的 manual 运行带上 start_inputs，复用宿主 runId", async () => {
    await useTaskStore.getState().handleTaskDue("t1", "r1", "manual", { topic: "q4" });
    expect(runTaskNow).toHaveBeenCalledTimes(1);
    expect(runTaskNow.mock.calls[0][1]).toMatchObject({
      runId: "r1",
      trigger: "manual",
      startInputs: { topic: "q4" },
    });
  });

  it("没给 trigger 时按调度处理", async () => {
    await useTaskStore.getState().handleTaskDue("t1", "r2");
    expect(runTaskNow.mock.calls[0][1]).toMatchObject({ runId: "r2", trigger: "schedule" });
  });
});
