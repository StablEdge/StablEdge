import { beforeAll, describe, expect, it } from "vitest";
import type { ChatSegment } from "../../entities/chat/types";
import { MOBILE_HIDDEN_INPUT_KINDS } from "../../entities/chat/secretInputKinds";
import { initI18n } from "../../i18n";
import { questionHistoryOf } from "./bridgeQuestionHistory";
import { messageWindow, needsOf } from "./snapshot";

let seq = 0;
const ask = (metadata: Record<string, unknown>): ChatSegment => ({
  id: `s${++seq}`,
  threadId: "t1",
  turnId: "turn",
  seqNo: seq,
  createdAt: 100 + seq,
  role: "assistant",
  segType: "ask_question",
  content: "",
  metadata,
});

const LANG = {
  id: "lang",
  question: "用哪种语言？",
  options: [{ label: "中文" }, { label: "English" }],
  inputKind: "choice",
};
const SCOPE = {
  id: "scope",
  question: "改哪些文件？",
  options: [{ label: "前端" }, { label: "后端" }],
  allowMultiple: true,
};
const answerJson = (
  answers: Array<{ question_id: string; selected: string[]; free_text?: string }>,
) => JSON.stringify({ answers });

beforeAll(async () => {
  await initI18n("zh-CN");
});

describe("questionHistoryOf", () => {
  it("pending: lists the questions, no answer, empty text, still a need", () => {
    const segment = ask({ questionId: "q1", questions: [LANG] });
    expect(questionHistoryOf(segment)).toEqual({
      id: "qh:q1",
      is_user: false,
      kind: "question",
      text: "",
      question: {
        state: "pending",
        items: [{ question: "用哪种语言？", options: ["中文", "English"] }],
        secret: false,
      },
    });
    expect(needsOf({ id: "t1", title: "T" }, [segment])).toHaveLength(1);
  });

  it("answered: readable summary per question, joined with ；, with the subagent source", () => {
    const segment = ask({
      questionId: "q2",
      questions: [LANG, SCOPE],
      answer: answerJson([
        { question_id: "lang", selected: ["中文"], free_text: "术语保留英文" },
        { question_id: "scope", selected: ["前端", "后端"] },
      ]),
      questionSource: { workerId: "w1", name: "researcher", kind: "subagent" },
    });
    expect(questionHistoryOf(segment)?.question).toEqual({
      state: "answered",
      items: [
        { question: "用哪种语言？", options: ["中文", "English"] },
        { question: "改哪些文件？", options: ["前端", "后端"] },
      ],
      answer: "中文；补充：术语保留英文；前端、后端",
      source: "researcher",
      secret: false,
    });
  });

  it("answered with free text only, and the legacy comma-separated answer", () => {
    const free = ask({
      questionId: "q3",
      questions: [LANG],
      answer: answerJson([{ question_id: "lang", selected: [], free_text: "都行" }]),
    });
    expect(questionHistoryOf(free)?.question.answer).toBe("都行");
    const legacy = ask({
      questionId: "q4",
      question: "选哪个？",
      options: [{ label: "A" }, { label: "B" }],
      answer: "A, B",
    });
    expect(questionHistoryOf(legacy)?.question).toMatchObject({
      state: "answered",
      items: [{ question: "选哪个？", options: ["A", "B"] }],
      answer: "A、B",
    });
  });

  it("expired: no answer", () => {
    const segment = ask({ questionId: "q5", questions: [LANG], answerExpired: true });
    expect(questionHistoryOf(segment)?.question).toEqual({
      state: "expired",
      items: [{ question: "用哪种语言？", options: ["中文", "English"] }],
      secret: false,
    });
    expect(needsOf({ id: "t1", title: "T" }, [segment])).toEqual([]);
  });

  it("secret: never sends the answer", () => {
    for (const inputKind of ["credential", "secret_env", "secret_env_token_grant"]) {
      const segment = ask({
        questionId: `q-${inputKind}`,
        questions: [{ id: "c", question: "GitHub 令牌", options: [], inputKind }],
        answer: answerJson([{ question_id: "c", selected: [], free_text: "ghp_SECRET" }]),
      });
      const history = questionHistoryOf(segment);
      expect(history?.question).toEqual({
        state: "answered",
        items: [{ question: "GitHub 令牌", options: [] }],
        secret: true,
      });
      expect(JSON.stringify(history)).not.toContain("ghp_SECRET");
    }
  });

  it("plugin activation card: the answer never shows up in the history", () => {
    const segment = ask({
      questionId: "q-plugin",
      questions: [
        { id: "p", question: "接入插件 Acme？", options: [], inputKind: "plugin_activation" },
      ],
      answer: answerJson([{ question_id: "p", selected: [], free_text: "ACTIVATION_MARK" }]),
    });
    const history = questionHistoryOf(segment);
    expect(history?.question).toEqual({
      state: "answered",
      items: [{ question: "接入插件 Acme？", options: [] }],
      secret: true,
    });
    expect(JSON.stringify(history)).not.toContain("ACTIVATION_MARK");
  });

  it("hides answers for exactly the cards the phone cannot answer (same list as needs)", () => {
    for (const inputKind of MOBILE_HIDDEN_INPUT_KINDS) {
      const segment = ask({
        questionId: `q-hidden-${inputKind}`,
        questions: [{ id: "h", question: "需要在电脑上处理", options: [], inputKind }],
      });
      expect(questionHistoryOf(segment)?.question.secret).toBe(true);
      const [need] = needsOf({ id: "t1", title: "T" }, [segment]);
      expect(need).toMatchObject({ answerable: false });
    }
  });

  it("clips long questions and summaries to 300 characters", () => {
    const long = "问".repeat(400);
    const segment = ask({
      questionId: "q6",
      questions: [{ id: "x", question: long, options: [] }],
      answer: answerJson([{ question_id: "x", selected: [], free_text: long }]),
    });
    const question = questionHistoryOf(segment)?.question;
    expect([...(question?.items[0].question ?? "")].length).toBe(300);
    expect([...(question?.answer ?? "")].length).toBe(300);
  });

  it("ignores other segments and question cards without id", () => {
    expect(questionHistoryOf(ask({ question: "?" }))).toBeNull();
    expect(
      questionHistoryOf({ ...ask({ questionId: "q" }), segType: "assistant_final" }),
    ).toBeNull();
  });

  it("sits in the message window where the card was", () => {
    const before: ChatSegment = {
      ...ask({}),
      segType: "assistant_final",
      content: "先问一下",
    };
    const card = ask({
      questionId: "q7",
      questions: [LANG],
      answer: answerJson([{ question_id: "lang", selected: ["中文"] }]),
    });
    const after: ChatSegment = { ...ask({}), segType: "assistant_final", content: "好的，用中文" };
    const { messages } = messageWindow([before, card, after]);
    expect(messages.map((m) => m.id)).toEqual([before.id, "qh:q7", after.id]);
    expect(messages[1]).toMatchObject({ kind: "question", text: "", question: { answer: "中文" } });
  });
});
