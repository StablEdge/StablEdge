/**
 * sleep 工具在对话里的单行状态：倒计时、到点转态、失败、重新挂载 / store 重新加载后仍一致。
 */
import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../i18n";
import { useBackgroundSubagentStore } from "../../../features/background-subagents/backgroundSubagentStore";
import { SLEEP_JOB_KIND } from "../../../features/background-subagents/terminalBackground";
import type { ChatSegment } from "../../../entities/chat/types";
import { useChatStore } from "../../../stores/chatStore";
import { ToolCallBlock } from "./ToolCallBlock";
import { SLEEP_TICK_MS } from "./SleepStatusLine";

const invokeCmd = vi.hoisted(() => vi.fn(async () => []));
vi.mock("../../../platform/invoke", () => ({ invokeCmd }));
vi.mock("../../editor/MiniMonacoDiff", () => ({ MiniMonacoDiff: () => null }));

const THREAD = "thread-sleep";
const CALL_ID = "call-sleep";
const REASON = "看部署结果";
const SECONDS = 300;
const SECOND_MS = 1000;
const WAKE_AT = new Date(2026, 10, 9, 15, 7, 0).getTime();
const receipt = JSON.stringify({
  ok: true,
  worker_id: CALL_ID,
  seconds: SECONDS,
  reason: REASON,
  wake_at_ms: WAKE_AT,
});
const sleepCall = (output?: string) => ({
  toolCallId: CALL_ID,
  toolName: "sleep",
  input: "{}",
  output,
});
const job = {
  worker_id: CALL_ID,
  kind: SLEEP_JOB_KIND,
  shell_id: String(WAKE_AT),
  name: "sleep",
  title: REASON,
  status: "running",
  started_at_ms: WAKE_AT - SECONDS * SECOND_MS,
};
const setRunning = (running: (typeof job)[]) =>
  useBackgroundSubagentStore.getState().setThread(THREAD, { running, undelivered: 0 });
const renderLine = (output = receipt, turnEnded = true) =>
  render(<ToolCallBlock calls={[sleepCall(output)]} turnEnded={turnEnded} threadId={THREAD} />);
const tick = (times = 1) => act(() => vi.advanceTimersByTime(SLEEP_TICK_MS * times));

beforeAll(async () => {
  await initI18n("zh-CN");
});

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(WAKE_AT - 65 * SECOND_MS);
  useBackgroundSubagentStore.setState({ byThread: {}, polled: {}, woken: {} });
  useChatStore.setState({ segmentsByThread: {} });
});
afterEach(() => {
  vi.useRealTimers();
});

describe("sleep 单行状态", () => {
  it("等待中：流光动词 + mm:ss 倒计时 + 原因，每秒刷新，悬停是唤醒全文", () => {
    setRunning([job]);
    renderLine();
    expect(screen.getByText("正在等待")).toBeInTheDocument();
    expect(screen.getByText("01:05")).toBeInTheDocument();
    expect(screen.getByText(REASON)).toBeInTheDocument();
    expect(screen.getByTitle(`将在 15:07 唤醒：${REASON}`)).toBeInTheDocument();
    tick();
    expect(screen.getByText("01:04")).toBeInTheDocument();
  });

  it("倒计时走到 0：不出现负数也不卡在 00:00，过点后（名单里仍有）转成已唤醒", () => {
    setRunning([job]);
    renderLine();
    tick(64);
    expect(screen.getByText("00:01")).toBeInTheDocument();
    tick();
    expect(screen.queryByText("00:00")).toBeNull();
    expect(screen.queryByText(/^-/)).toBeNull();
    expect(screen.getByText("已等待 5 分钟")).toBeInTheDocument();
    expect(screen.getByText("15:07 已唤醒")).toBeInTheDocument();
  });

  it("到点前被 ✕ 取消（轮询结束清掉对话）：转成已停止等待，不再倒计时", () => {
    setRunning([job]);
    renderLine();
    act(() => {
      setRunning([]);
      useBackgroundSubagentStore.getState().clearThread(THREAD);
    });
    expect(screen.getByText("已停止等待")).toBeInTheDocument();
    expect(screen.getByText("原定 15:07")).toBeInTheDocument();
    expect(screen.getByTitle("已取消或应用重启过")).toBeInTheDocument();
    tick(70);
    expect(screen.getByText("已停止等待")).toBeInTheDocument();
  });

  it("store 未加载且没到点：显示等待中；到点后按时间转成已唤醒", () => {
    renderLine();
    expect(screen.getByText("01:05")).toBeInTheDocument();
    tick(65);
    expect(screen.getByText("已等待 5 分钟")).toBeInTheDocument();
  });

  it("设置失败：危险色动词 + 错误信息", () => {
    const error = JSON.stringify({ error: { code: "sleep_too_short", message: "最短 10 秒" } });
    renderLine(error);
    expect(screen.getByText("等待失败")).toBeInTheDocument();
    expect(screen.getByTitle("最短 10 秒")).toBeInTheDocument();
  });

  it("还没有回执：本轮未结束只显示流光动词；本轮已结束交回通用工具卡", () => {
    const { unmount } = render(<ToolCallBlock calls={[sleepCall()]} threadId={THREAD} />);
    expect(screen.getByText("正在等待")).toBeInTheDocument();
    unmount();
    render(<ToolCallBlock calls={[sleepCall()]} turnEnded threadId={THREAD} />);
    expect(screen.queryByText("正在等待")).toBeNull();
  });

  it("切走再切回 / 刷新：重新挂载后结果只取决于 store 与唤醒记录", () => {
    setRunning([job]);
    vi.setSystemTime(WAKE_AT + SECOND_MS);
    setRunning([]);
    const first = renderLine();
    expect(screen.getByText("已等待 5 分钟")).toBeInTheDocument();
    first.unmount();
    // 刷新：内存里的 woken 没了，轮询过一次后靠唤醒送达记录判定。
    useBackgroundSubagentStore.setState({ byThread: {}, polled: {}, woken: {} });
    setRunning([]);
    const second = renderLine();
    expect(screen.getByText("已停止等待")).toBeInTheDocument();
    second.unmount();
    const wake = `[Background task results]\n\n### sleep "${REASON}" · done · took 5:00\nworker_id: ${CALL_ID}\n\nbody`;
    const segment = { id: "w", threadId: THREAD, turnId: "t2", seqNo: 9, createdAt: 0 };
    useChatStore.setState({
      segmentsByThread: {
        [THREAD]: [{ ...segment, role: "user", segType: "user", content: wake }],
      },
    } as { segmentsByThread: Record<string, ChatSegment[]> });
    renderLine();
    expect(screen.getByText("已等待 5 分钟")).toBeInTheDocument();
  });
});
