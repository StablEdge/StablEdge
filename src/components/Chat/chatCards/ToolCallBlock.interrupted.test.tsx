import { render, screen } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../i18n";
import {
  TOOL_STATUS_FAILED,
  TOOL_STATUS_INTERRUPTED,
  TOOL_STATUS_RUNNING,
  TOOL_STATUS_SUCCESS,
} from "../constants";
import { getToolStatus } from "./toolCallLabels";
import { ToolCallBlock } from "./ToolCallBlock";

const invokeCmd = vi.hoisted(() =>
  vi.fn(async (_cmd: string, _args?: unknown) => ({
    found: false,
    segments: [],
    cursor: 0,
    done: false,
  })),
);
vi.mock("../../../platform/invoke", () => ({ invokeCmd }));
vi.mock("./FileToolCallCard", () => ({ FileToolCallCard: () => null }));

const LIVE_READ_CMD = "terminal_live_output_read";
const EXECUTE_INPUT = JSON.stringify({ action: "execute", command: "pio run" });
const WAITING_TEXT = "等待输出…";
const INTERRUPTED_TEXT = "已中断";

function terminalCall(output?: string) {
  return { toolCallId: "call-1", toolName: "terminal", input: EXECUTE_INPUT, output };
}

function liveReads(): number {
  return invokeCmd.mock.calls.filter(([cmd]) => cmd === LIVE_READ_CMD).length;
}

beforeAll(async () => {
  await initI18n("zh-CN");
});

beforeEach(() => {
  invokeCmd.mockClear();
});

describe("getToolStatus 轮次结束判定", () => {
  it("流式中没有结果 → 运行中；轮次已结束没有结果 → 已中断", () => {
    expect(getToolStatus(undefined, undefined)).toBe(TOOL_STATUS_RUNNING);
    expect(getToolStatus("", false, false)).toBe(TOOL_STATUS_RUNNING);
    expect(getToolStatus(undefined, undefined, true)).toBe(TOOL_STATUS_INTERRUPTED);
  });

  it("有结果或已失败时不受轮次状态影响", () => {
    expect(getToolStatus("ok", false, true)).toBe(TOOL_STATUS_SUCCESS);
    expect(getToolStatus("ok", false, false)).toBe(TOOL_STATUS_SUCCESS);
    expect(getToolStatus(undefined, true, true)).toBe(TOOL_STATUS_FAILED);
    expect(getToolStatus("Error: boom", false, true)).toBe(TOOL_STATUS_FAILED);
  });
});

describe("ToolCallBlock 中断后的终端卡", () => {
  it("流式中、没有结果：运行中并显示等待输出，拉取实时输出", () => {
    render(<ToolCallBlock calls={[terminalCall()]} />);
    expect(screen.getByText("运行中")).toBeInTheDocument();
    expect(screen.getByText(WAITING_TEXT)).toBeInTheDocument();
    expect(liveReads()).toBeGreaterThan(0);
  });

  it("轮次已结束、没有结果：显示已中断，不再等待输出，也不拉实时输出", () => {
    render(<ToolCallBlock calls={[terminalCall()]} turnEnded />);
    expect(screen.getByText(INTERRUPTED_TEXT)).toBeInTheDocument();
    expect(screen.queryByText("运行中")).toBeNull();
    expect(screen.queryByText(WAITING_TEXT)).toBeNull();
    expect(liveReads()).toBe(0);
  });

  it("流式中途结束：卡片从运行中切到已中断，等待提示消失", () => {
    const { rerender } = render(<ToolCallBlock calls={[terminalCall()]} />);
    expect(screen.getByText(WAITING_TEXT)).toBeInTheDocument();
    rerender(<ToolCallBlock calls={[terminalCall()]} turnEnded />);
    expect(screen.getByText(INTERRUPTED_TEXT)).toBeInTheDocument();
    expect(screen.queryByText(WAITING_TEXT)).toBeNull();
  });

  it("有结果时行为不变：轮次结束与否显示同一份输出和状态", () => {
    const output = "[stdout]\nbuild ok\n[exit_code: 0]";
    const { rerender } = render(<ToolCallBlock calls={[terminalCall(output)]} />);
    expect(screen.getByText("build ok")).toBeInTheDocument();
    expect(screen.getByText("成功")).toBeInTheDocument();
    rerender(<ToolCallBlock calls={[terminalCall(output)]} turnEnded />);
    expect(screen.getByText("build ok")).toBeInTheDocument();
    expect(screen.getByText("成功")).toBeInTheDocument();
    expect(screen.queryByText(INTERRUPTED_TEXT)).toBeNull();
  });

  it("通用工具卡同样显示已中断", () => {
    render(
      <ToolCallBlock
        calls={[{ toolCallId: "call-2", toolName: "some_tool", input: "{}" }]}
        turnEnded
      />,
    );
    expect(screen.getByText(INTERRUPTED_TEXT)).toBeInTheDocument();
  });
});
