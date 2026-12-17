import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatSegment } from "../../../../entities/chat/types";
import { useChatStore } from "../../../../stores/chatStore";
import {
  cardAnswerJson,
  handOffToCard,
  isCardWaiting,
  waitingCardOf,
  type CardWaitState,
} from "./cardHandoff";
import { QUESTION_CARD_HANDOFF_MS } from "./constants";
import { makeQuestion } from "./questionTestFixtures";

function card(meta: Record<string, unknown> = {}): ChatSegment {
  return {
    id: "seg-card",
    threadId: "m",
    turnId: "turn-1",
    seqNo: 4,
    createdAt: 1,
    role: "assistant",
    segType: "ask_question",
    content: "",
    metadata: {
      questionId: "ask-1",
      questions: [
        { id: "q1", question: "选哪个", options: [], allowMultiple: false },
        { id: "q2", question: "补充", options: [], allowMultiple: false },
      ],
      ...meta,
    },
  };
}

function state(segment: ChatSegment | null, streaming = true): CardWaitState {
  return {
    segmentsByThread: { m: segment ? [segment] : [] },
    streamingByThread: streaming ? { m: { streamId: "s" } } : {},
  };
}

const cardQuestion = () =>
  makeQuestion({ source_kind: "agent_card", source_thread_id: "m", via_card_id: "ask-1" });

describe("isCardWaiting", () => {
  it("卡在、未答、未失效且本轮还在跑时为等待中", () => {
    expect(isCardWaiting(state(card()), "m", "ask-1")).toBe(true);
  });

  it("已答、已失效、本轮已结束、卡不存在时都不算等待", () => {
    expect(isCardWaiting(state(card({ answer: "{}" })), "m", "ask-1")).toBe(false);
    expect(isCardWaiting(state(card({ answerExpired: true })), "m", "ask-1")).toBe(false);
    expect(isCardWaiting(state(card(), false), "m", "ask-1")).toBe(false);
    expect(isCardWaiting(state(null), "m", "ask-1")).toBe(false);
    expect(isCardWaiting(state(card()), "m", "ask-other")).toBe(false);
  });

  it("账号密码 / 密钥类卡片不经表转交", () => {
    const secret = card({
      questions: [
        { id: "q1", question: "密码", options: [], allowMultiple: false, inputKind: "credential" },
      ],
    });
    expect(isCardWaiting(state(secret), "m", "ask-1")).toBe(false);
  });
});

describe("waitingCardOf / cardAnswerJson", () => {
  it("只认 agent_card 记录，并按 via_card_id 找卡", () => {
    expect(waitingCardOf(cardQuestion(), state(card()))?.cardId).toBe("ask-1");
    expect(waitingCardOf(makeQuestion(), state(card()))).toBeNull();
    expect(waitingCardOf(makeQuestion({ source_kind: "agent_card" }), state(card()))).toBeNull();
  });

  it("答案记在第一题，与卡片提交同形", () => {
    expect(JSON.parse(cardAnswerJson(card(), "A", " 说明 "))).toEqual({
      answers: [
        { question_id: "q1", selected: ["A"], free_text: "说明" },
        { question_id: "q2", selected: [], free_text: "" },
      ],
    });
  });
});

describe("handOffToCard", () => {
  const submitQuestionAnswer = vi.fn((..._args: unknown[]) => Promise.resolve());

  beforeEach(() => {
    submitQuestionAnswer.mockClear();
    useChatStore.setState({
      segmentsByThread: { m: [card()] },
      streamingByThread: { m: { streamId: "s" } } as never,
      submitQuestionAnswer,
    });
  });

  it("窗口内且卡仍在等：走卡片原提交路径", async () => {
    const target = { threadId: "m", cardId: "ask-1", segment: card() };
    expect(await handOffToCard(target, null, "好", Date.now())).toBe(true);
    expect(submitQuestionAnswer).toHaveBeenCalledWith("ask-1", expect.stringContaining("好"), "m");
  });

  it("超过转交窗口或卡已失效时不交给卡片（留给宿主回传）", async () => {
    const target = { threadId: "m", cardId: "ask-1", segment: card() };
    expect(await handOffToCard(target, null, "好", Date.now() - QUESTION_CARD_HANDOFF_MS)).toBe(
      false,
    );
    useChatStore.setState({ segmentsByThread: { m: [card({ answerExpired: true })] } });
    expect(await handOffToCard(target, null, "好", Date.now())).toBe(false);
    expect(submitQuestionAnswer).not.toHaveBeenCalled();
  });
});
