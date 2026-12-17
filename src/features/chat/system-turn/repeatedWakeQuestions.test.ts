/**
 * 唤醒轮里重发的、已在轮中送达过的提问：渲染时省略，已回答（不重发）或不同的提问不受影响。
 */
import { describe, expect, it } from "vitest";
import { MID_ROUND_DELIVERY_METADATA_KEY } from "../../../entities/chat/midRoundDelivery";
import type { ChatSegment } from "../../../entities/chat/types";
import {
  EN_COMBINED_WAKE,
  EN_QUESTION_FOOTER,
  EN_QUESTION_HEADER,
  EN_QUESTION_WAKE,
  EN_SUBAGENT_WAKE,
} from "../../background-subagents/wakeTextTestFixtures";
import { parseSubagentWake, wakeEntryKey } from "../../background-subagents/subagentWakeText";
import { createSegment } from "../../../stores/renderTurns";
import { repeatedWakeQuestionKeys, splitWakeQuestionKeys } from "./repeatedWakeQuestions";

const TID = "thread-rq";
const ROOT = "turn-assistant-1";
const SUBAGENT_RESULTS = "subagent_results";

/** 同一子代理的另一个提问（question_id 不同，正文不同）。 */
const OTHER_QUESTION_WAKE = [
  EN_QUESTION_HEADER,
  '### operator "Restyle panel" asks\nworker_id: w9\n\n颜色用深色还是浅色？',
  EN_QUESTION_FOOTER,
].join("\n\n");

function midRound(seqNo: number, content: string): ChatSegment {
  return createSegment(TID, `${ROOT}-steer-${seqNo}`, seqNo, "user", "user", content, {
    metadata: {
      systemOrigin: SUBAGENT_RESULTS,
      [MID_ROUND_DELIVERY_METADATA_KEY]: { delivery_id: `d${seqNo}`, worker_ids: ["w9"] },
    },
  });
}

function wake(seqNo: number, content: string): ChatSegment {
  return createSegment(TID, `turn-user-wake-${seqNo}`, seqNo, "user", "user", content, {
    metadata: { systemOrigin: SUBAGENT_RESULTS },
  });
}

const questionKey = (text: string) =>
  wakeEntryKey(parseSubagentWake(text).find((entry) => entry.status === "question")!);

describe("repeatedWakeQuestionKeys", () => {
  it("hides an unanswered mid-round question when the wake round repeats it", () => {
    const repeated = wake(5, EN_QUESTION_WAKE);
    const segments = [
      createSegment(TID, "turn-user-1", 1, "user", "user", "开始"),
      midRound(3, EN_QUESTION_WAKE),
      repeated,
    ];
    const keys = splitWakeQuestionKeys(repeatedWakeQuestionKeys(segments, repeated.id));
    expect([...keys]).toEqual([questionKey(EN_QUESTION_WAKE)]);
    // 轮中那一条本身照常显示。
    expect(repeatedWakeQuestionKeys(segments, segments[1].id)).toBe("");
  });

  it("hides only the repeated question when the wake round also carries results", () => {
    const combined = wake(6, EN_COMBINED_WAKE);
    const segments = [midRound(3, EN_QUESTION_WAKE), combined];
    const keys = splitWakeQuestionKeys(repeatedWakeQuestionKeys(segments, combined.id));
    const visible = parseSubagentWake(EN_COMBINED_WAKE).filter(
      (entry) => !keys.has(wakeEntryKey(entry)),
    );
    expect(visible.map((entry) => entry.status)).toEqual(["done", "cancelled"]);
  });

  it("leaves answered questions alone: the wake round never repeats them", () => {
    const results = wake(5, EN_SUBAGENT_WAKE);
    const segments = [midRound(3, EN_QUESTION_WAKE), results];
    expect(repeatedWakeQuestionKeys(segments, results.id)).toBe("");
  });

  it("keeps a different question from the same subagent", () => {
    const other = wake(5, OTHER_QUESTION_WAKE);
    const segments = [midRound(3, EN_QUESTION_WAKE), other];
    expect(repeatedWakeQuestionKeys(segments, other.id)).toBe("");
  });

  it("only looks at mid-round deliveries that came earlier, and plain wake rounds never hide each other", () => {
    const earlier = wake(2, EN_QUESTION_WAKE);
    const laterWake = wake(7, EN_QUESTION_WAKE);
    const segments = [earlier, midRound(4, EN_QUESTION_WAKE), laterWake];
    expect(repeatedWakeQuestionKeys(segments, earlier.id)).toBe("");
    expect(repeatedWakeQuestionKeys(segments, laterWake.id)).not.toBe("");
    const noMidRound = [wake(2, EN_QUESTION_WAKE), wake(3, EN_QUESTION_WAKE)];
    expect(repeatedWakeQuestionKeys(noMidRound, noMidRound[1].id)).toBe("");
  });

  it("returns an equal primitive for a new segments array with the same content", () => {
    const repeated = wake(5, EN_QUESTION_WAKE);
    const segments = [midRound(3, EN_QUESTION_WAKE), repeated];
    const first = repeatedWakeQuestionKeys(segments, repeated.id);
    expect(repeatedWakeQuestionKeys([...segments], repeated.id)).toBe(first);
    expect(repeatedWakeQuestionKeys(undefined, repeated.id)).toBe("");
  });
});
