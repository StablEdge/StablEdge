import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../i18n";
import { useChatStore } from "../../../stores/chatStore";
import { WorkerGroupCard } from "./WorkerGroupCard";

const invokeCmd = vi.hoisted(() => vi.fn().mockResolvedValue("cancelled"));
vi.mock("../../../platform/invoke", () => ({ invokeCmd }));

beforeAll(async () => {
  await initI18n("zh-CN");
});

describe("WorkerGroupCard", () => {
  it("renders workers as independent compact sibling cards with model keys", () => {
    const { container } = render(
      <WorkerGroupCard
        data={{
          allDone: false,
          workers: [
            {
              id: "w1",
              title: "检索资料",
              status: "running",
              modelKey: "anthropic/claude-sonnet",
            },
            {
              id: "w2",
              title: "核验结论",
              status: "done",
              answer: "核验完成",
              modelKey: "openai/gpt-5",
            },
          ],
        }}
      />,
    );

    const cards = screen.getAllByTestId("subtask-card");
    expect(cards).toHaveLength(2);
    expect(container.firstElementChild).toBe(cards[0]);
    expect(cards[0].nextElementSibling).toBe(cards[1]);
    expect(screen.getAllByText("子任务")).toHaveLength(2);
    expect(screen.queryByText("并行子任务")).not.toBeInTheDocument();
    expect(screen.getByText("模型 · anthropic/claude-sonnet")).toBeInTheDocument();
    expect(screen.getByText("模型 · openai/gpt-5")).toBeInTheDocument();
  });

  it("labels non-default model tiers only", () => {
    render(
      <WorkerGroupCard
        data={{
          allDone: false,
          workers: [
            { id: "w1", title: "快查", status: "running", tier: "fast" },
            { id: "w2", title: "常规", status: "running", tier: "standard" },
          ],
        }}
      />,
    );
    expect(screen.getAllByTestId("subtask-tier")).toHaveLength(1);
    expect(screen.getByText("快速档")).toBeInTheDocument();
  });

  it("expands the completed worker conclusion", () => {
    render(
      <WorkerGroupCard
        data={{
          allDone: true,
          workers: [{ id: "w1", title: "核验", status: "done", answer: "核验完成" }],
        }}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "展开结论" }));
    expect(screen.getByText("核验完成")).toBeInTheDocument();
  });

  it("running worker can be stopped on its own", async () => {
    render(
      <WorkerGroupCard
        data={{
          allDone: false,
          workers: [{ id: "call-1", title: "检索", status: "running", parentThreadId: "t1" }],
        }}
      />,
    );
    fireEvent.click(screen.getByTestId("subtask-stop"));
    await waitFor(() =>
      expect(invokeCmd).toHaveBeenCalledWith("agent_cancel_subagent", {
        threadId: "t1",
        workerId: "call-1",
      }),
    );
    expect(screen.getByText("正在中止…")).toBeInTheDocument();
  });

  it("stop that sidecar cannot confirm resets the button with a hint instead of spinning", async () => {
    // 重启后 sidecar 回 not_running，但主流还登记着：确认不了已结束，不能一直转圈。
    useChatStore.setState({ ensureThreadHydrated: vi.fn(() => Promise.resolve()) });
    invokeCmd.mockImplementation((cmd: string) =>
      Promise.resolve(
        cmd === "agent_cancel_subagent"
          ? "not_running"
          : { running: [], live: { stream_active: true, workers: [] } },
      ),
    );
    render(
      <WorkerGroupCard
        data={{
          allDone: false,
          workers: [{ id: "call-9", title: "检索", status: "running", parentThreadId: "t9" }],
        }}
      />,
    );
    fireEvent.click(screen.getByTestId("subtask-stop"));
    await waitFor(() => expect(screen.queryByText("正在中止…")).not.toBeInTheDocument());
    const stop = screen.getByTestId("subtask-stop");
    expect(stop).toBeEnabled();
    expect(stop.getAttribute("title")).toContain("会自动同步");
    invokeCmd.mockReset();
    invokeCmd.mockResolvedValue("cancelled");
  });

  it("stop request failure resets the button and marks it failed", async () => {
    invokeCmd.mockRejectedValueOnce(new Error("down"));
    render(
      <WorkerGroupCard
        data={{
          allDone: false,
          workers: [{ id: "call-8", title: "检索", status: "running", parentThreadId: "t8" }],
        }}
      />,
    );
    fireEvent.click(screen.getByTestId("subtask-stop"));
    await waitFor(() =>
      expect(screen.getByTestId("subtask-stop")).toHaveAttribute("title", "中止失败"),
    );
    expect(screen.queryByText("正在中止…")).not.toBeInTheDocument();
  });

  it("model label follows the model that actually answered after failover", () => {
    render(
      <WorkerGroupCard
        data={{
          allDone: false,
          workers: [
            {
              id: "w1",
              title: "检索",
              status: "running",
              modelKey: "anthropic/claude-sonnet",
              respondedModelKey: "openai/gpt-5",
            },
          ],
        }}
      />,
    );
    expect(screen.getByTestId("subtask-model")).toHaveTextContent("模型 · openai/gpt-5");
  });

  it("queued worker shows its place in line and can still be stopped", () => {
    render(
      <WorkerGroupCard
        data={{
          allDone: false,
          workers: [
            {
              id: "w1",
              title: "改代码",
              status: "running",
              parentThreadId: "t1",
              queuePosition: 2,
            },
          ],
        }}
      />,
    );
    expect(screen.getByTestId("subtask-queued")).toHaveTextContent("排队中 · 第 2 位");
    expect(screen.queryByText("执行中")).not.toBeInTheDocument();
    expect(screen.getByTestId("subtask-stop")).toBeInTheDocument();
  });

  it("worker preparing its sandbox says so and can still be stopped", () => {
    render(
      <WorkerGroupCard
        data={{
          allDone: false,
          workers: [
            { id: "w1", title: "改代码", status: "running", parentThreadId: "t1", preparing: true },
          ],
        }}
      />,
    );
    expect(screen.getByTestId("subtask-preparing")).toHaveTextContent("准备沙箱中");
    expect(screen.queryByText("执行中")).not.toBeInTheDocument();
    expect(screen.getByTestId("subtask-stop")).toBeInTheDocument();
  });

  it("cancelled worker shows stopped without a stop button or empty toggle", () => {
    render(
      <WorkerGroupCard
        data={{
          allDone: true,
          workers: [{ id: "w1", title: "检索", status: "cancelled", parentThreadId: "t1" }],
        }}
      />,
    );
    expect(screen.getByText("已中止")).toBeInTheDocument();
    expect(screen.queryByTestId("subtask-stop")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "展开结论" })).not.toBeInTheDocument();
  });
});
