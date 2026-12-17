import type { TFunction } from "i18next";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n, initI18n } from "../../../i18n";
import type { RenderTurn } from "../../../entities/chat/renderTypes";
import { useChatStore } from "../../../stores/chatStore";
import { useQueuedMessageStore } from "../../../stores/queuedMessageStore";
import {
  forwardExpiredQuestion,
  formatForwardedAnswer,
  LEGACY_SINGLE_QUESTION_ID,
} from "./forwardExpiredAnswer";

let t: TFunction<"chat">;

beforeAll(async () => {
  await initI18n("zh-CN");
  t = i18n.getFixedT("zh-CN", "chat") as TFunction<"chat">;
});

const QUESTIONS = [
  { id: "a", question: "用哪个框架？", options: [{ label: "React" }], allowMultiple: true },
  { id: "b", question: "还有要求吗？", options: [], allowMultiple: false },
];

function answerJson(
  answers: Array<{ question_id: string; selected: string[]; free_text: string }>,
) {
  return JSON.stringify({ answers });
}

function turnWith(part: Partial<Extract<RenderTurn["parts"][number], { type: "ask_question" }>>) {
  return {
    turnId: "turn-1",
    role: "assistant",
    createdAt: 0,
    endedAt: 0,
    parts: [
      {
        type: "ask_question",
        seqNo: 1,
        questionId: "qid",
        question: "要哪种？",
        options: [{ label: "A" }],
        allowMultiple: false,
        ...part,
      },
    ],
  } as RenderTurn;
}

describe("formatForwardedAnswer", () => {
  it("逐题写出问题、所选项与补充说明", () => {
    const text = formatForwardedAnswer(
      QUESTIONS,
      answerJson([
        { question_id: "a", selected: ["React", "Vue"], free_text: "最好 React" },
        { question_id: "b", selected: [], free_text: "要支持暗色" },
      ]),
      t,
    );
    expect(text).toBe(
      [
        "（补答之前已失效的提问）",
        "问题：用哪个框架？\n我的回答：React / Vue\n补充：最好 React",
        "问题：还有要求吗？\n我的回答：要支持暗色",
      ].join("\n\n"),
    );
  });

  it("解析不出结构化回答时原样发出", () => {
    expect(formatForwardedAnswer(QUESTIONS, "旧格式 A, B", t)).toBe("旧格式 A, B");
  });
});

describe("forwardExpiredQuestion", () => {
  const sendMessage = vi.fn();

  beforeEach(() => {
    sendMessage.mockReset();
    useQueuedMessageStore.setState({ queueByThread: {} });
    useChatStore.setState({
      sendMessage,
      streamingByThread: {},
      modeTransitioningByThread: {},
      modeByThread: {},
    });
  });

  const legacyAnswer = answerJson([
    { question_id: LEGACY_SINGLE_QUESTION_ID, selected: ["A"], free_text: "" },
  ]);

  it("对话空闲时直接作为新消息发送", () => {
    expect(forwardExpiredQuestion(turnWith({}), "t1", "qid", legacyAnswer, t)).toBe(true);
    expect(sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        threadId: "t1",
        chatMode: "agent",
        content: expect.stringContaining("问题：要哪种？\n我的回答：A"),
      }),
    );
  });

  it("对话正在进行时进入预发送队列", () => {
    useChatStore.setState({ modeTransitioningByThread: { t1: true } });
    expect(forwardExpiredQuestion(turnWith({}), "t1", "qid", legacyAnswer, t)).toBe(true);
    expect(sendMessage).not.toHaveBeenCalled();
    expect(useQueuedMessageStore.getState().queueByThread.t1).toHaveLength(1);
  });

  it("账号密码 / 密钥类提问、无对话或找不到卡片时不转发", () => {
    const credential = turnWith({
      questions: [
        { id: "c", question: "登录", options: [], allowMultiple: false, inputKind: "credential" },
      ],
    });
    expect(forwardExpiredQuestion(credential, "t1", "qid", legacyAnswer, t)).toBe(false);
    expect(forwardExpiredQuestion(turnWith({}), null, "qid", legacyAnswer, t)).toBe(false);
    expect(forwardExpiredQuestion(turnWith({}), "t1", "other", legacyAnswer, t)).toBe(false);
    expect(sendMessage).not.toHaveBeenCalled();
  });
});
