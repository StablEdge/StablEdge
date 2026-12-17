import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const invokeCmd = vi.fn((..._args: unknown[]) => Promise.resolve());
const openSubAgentTab = vi.fn((..._args: unknown[]) => undefined);
const focusTerminalSession = vi.fn((..._args: unknown[]) => undefined);

vi.mock("react-i18next", () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
vi.mock("../../platform/invoke", () => ({ invokeCmd: (...args: unknown[]) => invokeCmd(...args) }));
vi.mock("../../stores/subAgentTabActions", () => ({
  openSubAgentTab: (...args: unknown[]) => openSubAgentTab(...args),
}));
vi.mock("../terminal-workspace/terminalSessionFocus", () => ({
  focusTerminalSession: (...args: unknown[]) => focusTerminalSession(...args),
}));

import { CMD } from "../../platform/commands";
import { useTerminalStore } from "../../stores/terminalStore";
import { BackgroundSubagentBar } from "./BackgroundSubagentBar";
import { useBackgroundSubagentStore } from "./backgroundSubagentStore";
import {
  CI_JOB_KIND,
  isTerminalBackgroundStart,
  SLEEP_JOB_KIND,
  TERMINAL_JOB_KIND,
} from "./terminalBackground";

const THREAD = "thread-1";

function seed() {
  useBackgroundSubagentStore.getState().setThread(THREAD, {
    undelivered: 0,
    running: [
      { worker_id: "w1", name: "researcher", title: "调研", status: "running", started_at_ms: 0 },
      {
        worker_id: "t1",
        kind: TERMINAL_JOB_KIND,
        name: "terminal",
        title: "npm run build",
        status: "running",
        started_at_ms: 0,
        shell_id: "sh-1",
      },
    ],
  });
}

type Sessions = ReturnType<typeof useTerminalStore.getState>["sessions"];

function expand(testId: string) {
  const section = screen.getByTestId(testId);
  fireEvent.click(within(section).getByRole("button", { expanded: false }));
  return section;
}

describe("BackgroundSubagentBar", () => {
  beforeEach(() => {
    useBackgroundSubagentStore.setState({ byThread: {} });
    invokeCmd.mockClear();
    openSubAgentTab.mockClear();
    focusTerminalSession.mockClear();
    useTerminalStore.setState({
      sessions: [{ shell_id: "sh-1", status: "running" }] as unknown as Sessions,
      refreshList: vi.fn(() => Promise.resolve()),
    });
  });

  it("没有后台任务时不渲染，停靠卡片可整体隐藏", () => {
    const { container } = render(<BackgroundSubagentBar threadId={THREAD} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("子代理与后台终端分两栏，各自汇总、各自展开", () => {
    seed();
    render(<BackgroundSubagentBar threadId={THREAD} />);
    const subagents = screen.getByTestId("background-subagent-section");
    const terminals = screen.getByTestId("background-terminal-section");
    expect(within(subagents).getByText("dock.chip.subagents")).toBeInTheDocument();
    expect(within(terminals).getByText("dock.chip.terminals")).toBeInTheDocument();
    expect(screen.queryByTestId("background-subagent-stop")).toBeNull();

    fireEvent.click(within(terminals).getByRole("button", { expanded: false }));
    expect(within(subagents).queryByTestId("background-subagent-stop")).toBeNull();
    const stops = within(terminals).getAllByTestId("background-subagent-stop");
    expect(stops).toHaveLength(1);
    expect(within(terminals).getByText("worker.bg.terminalSummary")).toBeInTheDocument();
    expect(within(screen.getByRole("dialog")).getByText("npm run build")).toBeInTheDocument();

    fireEvent.click(stops[0]);
    expect(invokeCmd).toHaveBeenCalledWith(CMD.AGENT_CANCEL_SUBAGENT, {
      threadId: THREAD,
      workerId: "t1",
    });
  });

  it("只有后台终端时只出现终端栏，没有「查看」", () => {
    useBackgroundSubagentStore.getState().setThread(THREAD, {
      undelivered: 0,
      running: [
        {
          worker_id: "t1",
          kind: TERMINAL_JOB_KIND,
          name: "terminal",
          title: "npm run build",
          status: "running",
          started_at_ms: 0,
        },
      ],
    });
    render(<BackgroundSubagentBar threadId={THREAD} />);
    expect(screen.queryByTestId("background-subagent-section")).toBeNull();
    expect(screen.getByTestId("background-terminal-section")).toBeInTheDocument();
    expect(screen.queryByText("worker.bg.view")).toBeNull();
  });

  it("「查看」打开第一个子代理的实况", () => {
    seed();
    render(<BackgroundSubagentBar threadId={THREAD} />);
    fireEvent.click(screen.getByText("worker.bg.view"));
    expect(openSubAgentTab).toHaveBeenCalledWith("w1", "调研", undefined);
  });

  it("点后台终端行：切到终端区里对应的 shell，行是可点的按钮", async () => {
    seed();
    render(<BackgroundSubagentBar threadId={THREAD} />);
    const terminals = expand("background-terminal-section");
    const row = within(terminals).getByTestId("background-job-row");
    expect(row).toHaveAttribute("role", "button");
    expect(row).toHaveAttribute("tabindex", "0");
    expect(row).toHaveAttribute("title", "worker.bg.openTerminal");
    expect(row.className).toContain("cursor-pointer");

    fireEvent.click(within(row).getByText("npm run build"));
    await waitFor(() => expect(focusTerminalSession).toHaveBeenCalledWith("sh-1"));
    expect(openSubAgentTab).not.toHaveBeenCalled();
  });

  it("后台终端行按回车也能跳转", async () => {
    seed();
    render(<BackgroundSubagentBar threadId={THREAD} />);
    const terminals = expand("background-terminal-section");
    fireEvent.keyDown(within(terminals).getByTestId("background-job-row"), { key: "Enter" });
    await waitFor(() => expect(focusTerminalSession).toHaveBeenCalledWith("sh-1"));
  });

  it("点子代理行任意位置都打开它的会话标签，回车同样", () => {
    seed();
    render(<BackgroundSubagentBar threadId={THREAD} />);
    const subagents = expand("background-subagent-section");
    const row = within(subagents).getByTestId("background-job-row");
    expect(row).toHaveAttribute("title", "worker.bg.openSubagent");

    fireEvent.click(row);
    expect(openSubAgentTab).toHaveBeenCalledWith("w1", "调研", undefined);
    fireEvent.keyDown(row, { key: "Enter" });
    expect(openSubAgentTab).toHaveBeenCalledTimes(2);
    expect(focusTerminalSession).not.toHaveBeenCalled();
  });

  it("点 ✕ 只停止，不会冒泡成跳转", () => {
    seed();
    render(<BackgroundSubagentBar threadId={THREAD} />);
    const terminals = expand("background-terminal-section");
    const stop = within(terminals).getByTestId("background-subagent-stop");
    fireEvent.click(stop);
    fireEvent.keyDown(stop, { key: "Enter" });
    expect(invokeCmd).toHaveBeenCalledWith(CMD.AGENT_CANCEL_SUBAGENT, {
      threadId: THREAD,
      workerId: "t1",
    });
    expect(focusTerminalSession).not.toHaveBeenCalled();

    const subagents = expand("background-subagent-section");
    fireEvent.click(within(subagents).getByTestId("background-subagent-stop"));
    expect(openSubAgentTab).not.toHaveBeenCalled();
  });

  it("CI/CD 运行等待单独一栏，✕ 只停止等待", () => {
    useBackgroundSubagentStore.getState().setThread(THREAD, {
      undelivered: 0,
      running: [
        {
          worker_id: "c1",
          kind: CI_JOB_KIND,
          name: "cicd",
          title: "等待构建",
          status: "running",
          started_at_ms: 0,
        },
      ],
    });
    render(<BackgroundSubagentBar threadId={THREAD} />);
    expect(screen.queryByTestId("background-terminal-section")).toBeNull();
    const ci = screen.getByTestId("background-ci-section");
    expect(within(ci).getByText("dock.chip.ci")).toBeInTheDocument();
    expect(screen.queryByText("worker.bg.view")).toBeNull();
    fireEvent.click(within(ci).getByRole("button", { expanded: false }));
    expect(within(ci).getByText("worker.bg.ciSummary")).toBeInTheDocument();
    expect(within(screen.getByRole("dialog")).getByText("等待构建").tagName).toBe("SPAN");
    // CI 等待没有可跳的标签：行不是按钮。
    expect(within(ci).getByTestId("background-job-row")).not.toHaveAttribute("role");
    const stop = within(ci).getByTestId("background-subagent-stop");
    expect(stop).toHaveAttribute("title", "worker.bg.stopCi");
  });

  it("定时唤醒单独一栏，显示「将在 HH:MM 唤醒：原因」，✕ 取消唤醒", () => {
    useBackgroundSubagentStore.getState().setThread(THREAD, {
      undelivered: 0,
      running: [
        {
          worker_id: "s1",
          kind: SLEEP_JOB_KIND,
          name: "sleep",
          title: "看部署结果",
          status: "running",
          started_at_ms: 0,
          shell_id: String(new Date(2026, 10, 8, 15, 7).getTime()),
        },
      ],
    });
    render(<BackgroundSubagentBar threadId={THREAD} />);
    const sleep = screen.getByTestId("background-sleep-section");
    expect(within(sleep).getByText("dock.chip.sleepAt")).toBeInTheDocument();
    expect(screen.queryByText("worker.bg.view")).toBeNull();
    fireEvent.click(within(sleep).getByRole("button", { expanded: false }));
    expect(within(sleep).getByText("worker.bg.sleepSummary")).toBeInTheDocument();
    expect(within(sleep).getByText("worker.bg.sleepWakeAt").tagName).toBe("SPAN");
    const stop = within(sleep).getByTestId("background-subagent-stop");
    expect(stop).toHaveAttribute("title", "worker.bg.stopSleep");
    fireEvent.click(stop);
    expect(invokeCmd).toHaveBeenCalledWith(CMD.AGENT_CANCEL_SUBAGENT, {
      threadId: THREAD,
      workerId: "s1",
    });
  });

  it("停止按钮请求中显示「停止中」并禁用，失败后复位并标为失败", async () => {
    seed();
    let fail: (error: Error) => void = () => undefined;
    // 只拦停止命令：同栏的定时行挂载时也会调 invokeCmd 拉定时项。
    invokeCmd.mockImplementation((cmd) =>
      cmd === CMD.AGENT_CANCEL_SUBAGENT
        ? new Promise<void>((_, reject) => (fail = reject as (error: Error) => void))
        : Promise.resolve(),
    );
    render(<BackgroundSubagentBar threadId={THREAD} />);
    const subagents = screen.getByTestId("background-subagent-section");
    fireEvent.click(within(subagents).getByRole("button", { expanded: false }));
    const stop = within(subagents).getByTestId("background-subagent-stop");

    fireEvent.click(stop);
    await waitFor(() => expect(stop).toHaveAttribute("data-stop-state", "stopping"));
    expect(stop).toBeDisabled();
    expect(stop).toHaveAttribute("title", "worker.stopping");

    fail(new Error("down"));
    await waitFor(() => expect(stop).toHaveAttribute("data-stop-state", "failed"));
    expect(stop).toBeEnabled();
    expect(stop).toHaveAttribute("title", "worker.stopFailed");
  });

  it("terminal 与 cicd 的后台等待返回都会立刻启动轮询", () => {
    const started = JSON.stringify({ ok: true, background: true, status: "running" });
    expect(isTerminalBackgroundStart("terminal", started)).toBe(true);
    expect(isTerminalBackgroundStart("cicd", started)).toBe(true);
    expect(isTerminalBackgroundStart("sleep", started)).toBe(true);
    expect(isTerminalBackgroundStart("text_file", started)).toBe(false);
    expect(isTerminalBackgroundStart("cicd", '{"runs": []}')).toBe(false);
  });
});
