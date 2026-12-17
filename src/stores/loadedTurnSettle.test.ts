/**
 * 读出历史时的自愈：早已结束（后面还有轮次）却没收尾的轮次补成中断态；最后一个 assistant 轮
 * （可能是宿主仍在跑的流，或页边界切开的一轮）整体不动。
 */
import { beforeEach, describe, expect, it } from "vitest";
import type { ChatSegment } from "../entities/chat/types";
import { TOOL_CALL_CANCELLED_META } from "../features/chat/tool-output/cancelledHints";
import { COMPACT_INTERRUPTED_META } from "./interruptedTurnConstants";
import {
  normalizeSettledSegments,
  readSettledHistory,
  settleStaleLoadedTurns,
} from "./loadedTurnSettle";
import { createSegment } from "./renderTurns";
import { useCardTimeoutStore } from "./cardTimeoutStore";

const TID = "thread-1";
const OLD = "turn-assistant-1";
const LIVE = "turn-assistant-2";

function fixture(): ChatSegment[] {
  return [
    createSegment(TID, "turn-user-1", 1, "user", "user", "hi"),
    createSegment(TID, OLD, 2, "assistant", "compact_status", "", {
      id: "old-compact",
      metadata: { status: "running", tokensBefore: 5 },
    }),
    createSegment(TID, OLD, 3, "assistant", "tool_call", '{"action":"create","pa', {
      id: "old-open",
      toolCallId: "c1",
      toolName: "text_file",
    }),
    createSegment(TID, OLD, 4, "assistant", "tool_call", "{}", {
      id: "old-done",
      toolCallId: "c2",
      toolName: "terminal",
    }),
    createSegment(TID, OLD, 5, "assistant", "tool_result", "ok", {
      id: "old-result",
      toolCallId: "c2",
    }),
    createSegment(TID, `${OLD}-run-1`, 6, "assistant", "tool_call", "{}", {
      id: "old-run-open",
      toolCallId: "c3",
      toolName: "terminal",
    }),
    createSegment(TID, "turn-user-2", 7, "user", "user", "again"),
    createSegment(TID, LIVE, 8, "assistant", "compact_status", "", {
      id: "live-compact",
      metadata: { status: "running" },
    }),
    createSegment(TID, `${LIVE}-run-1`, 9, "assistant", "tool_call", "{}", {
      id: "live-open",
      toolCallId: "c4",
      toolName: "terminal",
    }),
  ];
}

function byId(segments: ChatSegment[], id: string): ChatSegment | undefined {
  return segments.find((segment) => segment.id === id);
}

describe("settleStaleLoadedTurns", () => {
  it("更早的轮次：running 压缩段转中断态，没有结果的调用打取消标记，有结果的不动", () => {
    const settled = settleStaleLoadedTurns(fixture());
    expect(byId(settled, "old-compact")?.metadata).toMatchObject({
      status: "failed",
      [COMPACT_INTERRUPTED_META]: true,
      tokensBefore: 5,
    });
    expect(byId(settled, "old-open")?.metadata?.[TOOL_CALL_CANCELLED_META]).toBe(true);
    expect(byId(settled, "old-run-open")?.metadata?.[TOOL_CALL_CANCELLED_META]).toBe(true);
    expect(byId(settled, "old-done")?.metadata?.[TOOL_CALL_CANCELLED_META]).toBeUndefined();
  });

  it("最后一个 assistant 轮（含续答回合）整体跳过：它可能仍在宿主上运行", () => {
    const settled = settleStaleLoadedTurns(fixture());
    expect(byId(settled, "live-compact")?.metadata?.status).toBe("running");
    expect(byId(settled, "live-open")?.metadata?.[TOOL_CALL_CANCELLED_META]).toBeUndefined();
  });

  it("没有需要收尾的段时原样返回同一数组", () => {
    const clean = fixture().slice(0, 1);
    expect(settleStaleLoadedTurns(clean)).toBe(clean);
  });
});

describe("确认卡按绝对截止时间自愈", () => {
  const SIX_HOURS_MS = 6 * 3600 * 1000;
  const permission = (id: string, turnId: string, seqNo: number, createdAt: number) =>
    createSegment(TID, turnId, seqNo, "assistant", "tool_permission", "", {
      id,
      createdAt,
      metadata: { approvalId: id, toolName: "terminal", status: "pending", timeoutSeconds: 360 },
    });
  const cards = () => [
    ...fixture(),
    permission("old-card", OLD, 10, Date.now() - SIX_HOURS_MS),
    permission("live-stale", LIVE, 11, Date.now() - SIX_HOURS_MS),
    permission("live-fresh", LIVE, 12, Date.now()),
  ];

  beforeEach(() => {
    useCardTimeoutStore.setState({
      untimed: [],
      confirmedUntimed: [],
      releasedAt: {},
      loaded: true,
    });
  });

  it("已过截止时间的 pending 卡置为 expired（含最后一轮）；没到期的不动", () => {
    const settled = settleStaleLoadedTurns(cards());
    expect(byId(settled, "old-card")?.metadata?.status).toBe("expired");
    expect(byId(settled, "live-stale")?.metadata?.status).toBe("expired");
    expect(byId(settled, "live-fresh")?.metadata?.status).toBe("pending");
    expect(byId(settled, "live-compact")?.metadata?.status).toBe("running");
  });

  it("没读到限时设置、或这一类已确认不限时：不动", () => {
    useCardTimeoutStore.setState({ loaded: false });
    expect(byId(settleStaleLoadedTurns(cards()), "live-stale")?.metadata?.status).toBe("pending");
    useCardTimeoutStore.setState({ loaded: true, confirmedUntimed: ["other"] });
    expect(byId(settleStaleLoadedTurns(cards()), "live-stale")?.metadata?.status).toBe("pending");
  });

  it("读库自愈同样生效，改写过的段不算原样来自库（水合后的下一次保存写回）", () => {
    const history = readSettledHistory(TID, JSON.stringify(cards()));
    const card = byId(history.segments, "live-stale");
    expect(card?.metadata?.status).toBe("expired");
    expect(card && history.isVerbatim(card)).toBe(false);
    const fresh = byId(history.segments, "live-fresh");
    expect(fresh && history.isVerbatim(fresh)).toBe(true);
  });
});

describe("normalizeSettledSegments", () => {
  it("读库后自愈；旧格式迁移的记录不经自愈", () => {
    const { segments, migrated } = normalizeSettledSegments(TID, JSON.stringify(fixture()));
    expect(migrated).toBe(false);
    expect(byId(segments, "old-compact")?.metadata?.[COMPACT_INTERRUPTED_META]).toBe(true);
    expect(byId(segments, "live-compact")?.metadata?.status).toBe("running");
  });
});
