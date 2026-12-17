import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ settle: vi.fn(), warn: vi.fn() }));

vi.mock("./questionApi", () => ({ settleCardQuestion: mocks.settle }));
vi.mock("../../../../platform/log", () => ({
  logger: { warn: mocks.warn, info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { createSegment } from "../../../../stores/renderTurns";
import { cardQuestionsOf, formatCardAnswer, settleCardAnswer } from "./cardSettled";

function card(cardId: string, metadata: Record<string, unknown>) {
  return createSegment("t", "turn", 1, "assistant", "ask_question", "", {
    metadata: { questionId: cardId, ...metadata },
  });
}

function answers(...items: { question_id: string; selected: string[]; free_text: string }[]) {
  return JSON.stringify({ answers: items });
}

const SINGLE = [{ id: "a", question: "选哪个？", secret: false }];
const MULTI = [
  { id: "a", question: "颜色", secret: false },
  { id: "b", question: "尺寸", secret: false },
];

async function flush() {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("formatCardAnswer：与 sidecar answer_payload 同一规则", () => {
  it("单题单选、无补充说明：正文是选项，另带 answerOption", () => {
    expect(
      formatCardAnswer(SINGLE, answers({ question_id: "a", selected: ["A"], free_text: "" })),
    ).toEqual({ answerText: "A", answerOption: "A" });
  });

  it("单题多选或带补充说明：用「; 」连起来，不带 answerOption", () => {
    expect(
      formatCardAnswer(SINGLE, answers({ question_id: "a", selected: ["A", "B"], free_text: "" })),
    ).toEqual({ answerText: "A; B" });
    expect(
      formatCardAnswer(SINGLE, answers({ question_id: "a", selected: ["A"], free_text: " 备注 " })),
    ).toEqual({ answerText: "A; 备注" });
  });

  it("多题：每行「题目: 回答」，不带 answerOption", () => {
    const json = answers(
      { question_id: "a", selected: ["红"], free_text: "" },
      { question_id: "b", selected: [], free_text: "大号" },
    );
    expect(formatCardAnswer(MULTI, json)).toEqual({ answerText: "颜色: 红\n尺寸: 大号" });
  });

  it("凭据 / 密钥类卡片不传答案正文", () => {
    const secret = [{ id: "a", question: "登录", secret: true }];
    const json = answers({ question_id: "a", selected: ["saved"], free_text: "alice" });
    expect(formatCardAnswer(secret, json)).toEqual({ answerText: "" });
  });

  it("不是答案 JSON 时原样（去首尾空白）", () => {
    expect(formatCardAnswer(SINGLE, "  直接回答 ")).toEqual({ answerText: "直接回答" });
  });
});

describe("cardQuestionsOf", () => {
  it("读 metadata.questions，带 inputKind 的记为凭据类", () => {
    const segment = card("c1", {
      questions: [
        { id: "a", question: "颜色" },
        { id: "b", question: "密钥", inputKind: "secret_env" },
      ],
    });
    expect(cardQuestionsOf(segment)).toEqual([
      { id: "a", question: "颜色", secret: false },
      { id: "b", question: "密钥", secret: true },
    ]);
  });

  it("旧版单题卡按 q1 一题处理", () => {
    expect(cardQuestionsOf(card("c1", { question: "继续吗？" }))).toEqual([
      { id: "q1", question: "继续吗？", secret: false },
    ]);
  });
});

describe("settleCardAnswer", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.settle.mockResolvedValue([]);
  });

  it("按卡 id 找到卡片段，整理答案后回写", async () => {
    const segments = [card("c1", { questions: [{ id: "a", question: "选哪个？" }] })];
    settleCardAnswer(segments, "c1", answers({ question_id: "a", selected: ["A"], free_text: "" }));
    await flush();
    expect(mocks.settle).toHaveBeenCalledWith("c1", "A", "A");
  });

  it("凭据卡与找不到卡片段时都只回写空正文", async () => {
    const credential = card("c2", {
      questions: [{ id: "a", question: "登录", inputKind: "credential" }],
    });
    const json = answers({ question_id: "a", selected: ["saved"], free_text: "alice" });
    settleCardAnswer([credential], "c2", json);
    settleCardAnswer([], "c3", json);
    await flush();
    expect(mocks.settle).toHaveBeenCalledWith("c2", "", undefined);
    expect(mocks.settle).toHaveBeenCalledWith("c3", "", undefined);
  });

  it("回写失败（含取不到账号作用域）只记日志，不抛出", async () => {
    mocks.settle.mockRejectedValueOnce(new Error("busy"));
    mocks.settle.mockImplementationOnce(() => {
      throw new Error("no scope token");
    });
    expect(() => settleCardAnswer([], "c1", "x")).not.toThrow();
    expect(() => settleCardAnswer([], "c2", "x")).not.toThrow();
    await flush();
    expect(mocks.warn).toHaveBeenCalledTimes(2);
  });
});
