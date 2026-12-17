/**
 * sleep 卡查唤醒记录的代价：长对话流式追加时只处理新增段，且只有「否则就是已停止」时才查。
 */
import { act, render, screen } from "@testing-library/react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { initI18n } from "../../../i18n";
import type { ChatSegment } from "../../../entities/chat/types";
import { useBackgroundSubagentStore } from "../../../features/background-subagents/backgroundSubagentStore";
import {
  resetWakeRecordCacheForTests,
  wakeRecordCountersForTests,
} from "../../../features/background-subagents/sleepWakeRecordCache";
import { SLEEP_JOB_KIND } from "../../../features/background-subagents/terminalBackground";
import { useChatStore } from "../../../stores/chatStore";
import { ToolCallBlock } from "./ToolCallBlock";

const invokeCmd = vi.hoisted(() => vi.fn(async () => []));
vi.mock("../../../platform/invoke", () => ({ invokeCmd }));
vi.mock("../../editor/MiniMonacoDiff", () => ({ MiniMonacoDiff: () => null }));

const THREAD = "thread-metric";
const SEGMENTS = 5000;
const UPDATES = 200;
const CARDS = ["call-a", "call-b", "call-c"];
const MINUTE_MS = 60_000;

const sleepCall = (id: string, wakeAtMs: number) => ({
  toolCallId: id,
  toolName: "sleep",
  input: "{}",
  output: JSON.stringify({
    ok: true,
    worker_id: id,
    seconds: 60,
    reason: id,
    wake_at_ms: wakeAtMs,
  }),
});
const segment = (index: number, content = `段 ${index}`, role: ChatSegment["role"] = "assistant") =>
  ({
    id: `s${index}`,
    threadId: THREAD,
    turnId: `t${index}`,
    seqNo: index,
    createdAt: 0,
    role,
    segType: "user",
    content,
  }) as ChatSegment;
const setSegments = (segments: ChatSegment[]) =>
  act(() => useChatStore.setState({ segmentsByThread: { [THREAD]: segments } }));

/** 模拟流式：偶数次追加一段，奇数次原位替换最后一段；每次都是新数组引用。 */
function stream(initial: ChatSegment[]): ChatSegment[] {
  let segments = initial;
  for (let i = 0; i < UPDATES; i += 1) {
    const last = segments.length - 1;
    segments =
      i % 2 === 0
        ? [...segments, segment(segments.length)]
        : [...segments.slice(0, last), segment(last, `段 ${last} · ${i}`)];
    setSegments(segments);
  }
  return segments;
}

beforeAll(async () => {
  await initI18n("zh-CN");
});

beforeEach(() => {
  resetWakeRecordCacheForTests();
  useBackgroundSubagentStore.setState({ byThread: {}, polled: {}, woken: {} });
  useChatStore.setState({ segmentsByThread: {} });
});

describe("sleep 唤醒记录查找的计数", () => {
  it("3 张历史卡 × 5000 段 × 200 次流式：已有段只初扫一次，之后只看新增 / 变化的段", () => {
    const wakeAt = Date.now() - MINUTE_MS;
    useBackgroundSubagentStore.getState().setThread(THREAD, { running: [], undelivered: 0 });
    setSegments(Array.from({ length: SEGMENTS }, (_, i) => segment(i)));
    render(
      <ToolCallBlock
        calls={CARDS.map((id) => sleepCall(id, wakeAt))}
        turnEnded
        threadId={THREAD}
      />,
    );
    expect(screen.getAllByText("已停止等待")).toHaveLength(CARDS.length);
    const initial = wakeRecordCountersForTests().visited;
    const segments = stream(useChatStore.getState().segmentsByThread[THREAD]);
    const { visited } = wakeRecordCountersForTests();
    console.log(`[sleep-metric] scans=${visited} appended=${UPDATES}`);
    expect(initial).toBe(SEGMENTS);
    expect(visited - initial).toBeLessThanOrEqual(UPDATES);
    const wake = `[Background task results]\n\n### sleep "x" · done · took 1:00\nworker_id: ${CARDS[1]}\n\nbody`;
    setSegments([...segments, segment(segments.length, wake, "user")]);
    expect(screen.getAllByText("已停止等待")).toHaveLength(CARDS.length - 1);
    expect(screen.getByText("已等待 1 分钟")).toBeInTheDocument();
  });

  it("等待中（在 running 里）或还没轮询过：完全不碰段", () => {
    const wakeAt = Date.now() + MINUTE_MS;
    const job = {
      kind: SLEEP_JOB_KIND,
      shell_id: String(wakeAt),
      name: "sleep",
      title: "",
      status: "running",
      started_at_ms: 0,
    };
    useBackgroundSubagentStore
      .getState()
      .setThread(THREAD, { running: [{ ...job, worker_id: CARDS[0] }], undelivered: 0 });
    setSegments(Array.from({ length: SEGMENTS }, (_, i) => segment(i)));
    render(<ToolCallBlock calls={[sleepCall(CARDS[0], wakeAt)]} turnEnded threadId="unpolled" />);
    render(<ToolCallBlock calls={[sleepCall(CARDS[0], wakeAt)]} turnEnded threadId={THREAD} />);
    stream(useChatStore.getState().segmentsByThread[THREAD]);
    expect(wakeRecordCountersForTests()).toEqual({ visited: 0, parsed: 0 });
  });
});
