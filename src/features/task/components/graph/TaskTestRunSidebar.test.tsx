import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { initI18n } from "../../../../i18n";
import type { TaskRunStep } from "../../observability/runTrace";
import { useTaskRunTraceStore } from "../../observability/taskRunTraceStore";
import { TaskTestRunSidebar } from "./TaskTestRunSidebar";

const STEP: TaskRunStep = {
  seq: 1,
  nodeId: "start",
  scope: null,
  nodeType: "start",
  label: "开始",
  status: "success",
  startedAt: 1,
  finishedAt: 2,
  durationMs: 12,
  inputs: {},
  outputs: { trigger: true, query: "hello" },
  error: null,
};

beforeAll(async () => {
  await initI18n("zh-CN");
});

beforeEach(() => {
  useTaskRunTraceStore.getState().reset();
  useTaskRunTraceStore.getState().openSidebar();
});

describe("TaskTestRunSidebar", () => {
  it("shows the empty steps state and start action", () => {
    render(
      <TaskTestRunSidebar
        fields={[]}
        running={false}
        onStart={() => undefined}
        onClose={() => undefined}
      />,
    );
    expect(screen.getByText("测试运行")).toBeTruthy();
    expect(screen.getByText("尚未运行")).toBeTruthy();
    expect(screen.getByRole("button", { name: "开始测试" })).toBeTruthy();
  });

  it("renders the three tabs and lists variables from step outputs", async () => {
    const user = userEvent.setup();
    useTaskRunTraceStore.setState({
      tab: "steps",
      steps: [STEP],
      logs: [{ timestamp: 1, level: "info", nodeId: "start", message: "开始执行" }],
    });
    render(
      <TaskTestRunSidebar
        fields={[]}
        running={false}
        onStart={() => undefined}
        onClose={() => undefined}
      />,
    );
    expect(screen.getByText("开始")).toBeTruthy();
    expect(screen.getByText("#1")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "日志" }));
    expect(screen.getByText("开始执行")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "变量" }));
    expect(screen.getByText("{{start.trigger}}")).toBeTruthy();
    expect(screen.getByText("{{start.query}}")).toBeTruthy();
  });
});
