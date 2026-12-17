import { describe, expect, it } from "vitest";
import type { ChatSegment } from "../../../entities/chat/types";
import { createSegment } from "../../../stores/renderTurns";
import { SYSTEM_ORIGIN_SCHEDULED_TASK } from "../../chat/system-turn/constants";
import { isScheduledTaskTurn } from "./scheduledTurn";

const TID = "t1";

function user(turnId: string, seq: number, metadata?: ChatSegment["metadata"]): ChatSegment {
  return createSegment(TID, turnId, seq, "user", "user", "hi", { metadata });
}

function reply(turnId: string, seq: number): ChatSegment {
  return createSegment(TID, turnId, seq, "assistant", "assistant_final", "ok");
}

describe("isScheduledTaskTurn", () => {
  it("流前最近的用户段带 scheduled_task 时为真", () => {
    const segments = [
      user("u1", 1, { systemOrigin: SYSTEM_ORIGIN_SCHEDULED_TASK }),
      reply("a1", 2),
    ];
    expect(isScheduledTaskTurn(segments, "a1")).toBe(true);
  });

  it("只看最近的那条用户段：之前的定时轮不影响后面的普通轮", () => {
    const segments = [
      user("u1", 1, { systemOrigin: SYSTEM_ORIGIN_SCHEDULED_TASK }),
      reply("a1", 2),
      user("u2", 3),
      reply("a2", 4),
    ];
    expect(isScheduledTaskTurn(segments, "a2")).toBe(false);
    expect(isScheduledTaskTurn(segments, "a1")).toBe(true);
  });

  it("找不到流或没有 turn id 时为假", () => {
    const segments = [
      user("u1", 1, { systemOrigin: SYSTEM_ORIGIN_SCHEDULED_TASK }),
      reply("a1", 2),
    ];
    expect(isScheduledTaskTurn(segments, "missing")).toBe(false);
    expect(isScheduledTaskTurn(segments, null)).toBe(false);
    expect(isScheduledTaskTurn([reply("a1", 1)], "a1")).toBe(false);
  });
});
