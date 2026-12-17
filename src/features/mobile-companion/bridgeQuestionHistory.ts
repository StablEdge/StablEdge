/**
 * 消息窗口里的提问历史（docs/手机随行配对方案.md §6.21）：每个 `ask_question` 段在它所在位置出一条，
 * 带待回答 / 已回答 / 已失效三态，答完或失效后手机上仍看得到问过什么、答了什么。
 * 待回答的另以 need（`q:<questionId>`）发出，这里只是历史，不能在这里作答。
 *
 * `text` 恒为空串：旧手机把它当空消息跳过，不会和 need 卡片重复显示。
 * 手机上不展开的提问卡（任一题 inputKind 在 `MOBILE_HIDDEN_INPUT_KINDS` 里：账号密码、密钥类、
 * 插件接入卡）一律不发答案。名单与 snapshot 的待处理项共用同一份，不在这里另记。
 */
import type { ChatSegment } from "../../entities/chat/types";
import { MOBILE_HIDDEN_INPUT_KINDS } from "../../entities/chat/secretInputKinds";
import { readQuestionSource } from "../../entities/chat/questionSource";
import { clipChars } from "./bridgeNotices";
import { clauseJoiner, listJoiner, phoneText } from "./bridgeText";

/** 题目与已回答摘要的字数上限。 */
export const QUESTION_HISTORY_TEXT_LIMIT = 300;
/** 提问历史条目的 id 前缀（与 need 的 `q:` 区分，手机按 id 去重时不会撞上）。 */
export const QUESTION_HISTORY_PREFIX = "qh:";

export type MobileQuestionHistory = {
  state: "pending" | "answered" | "expired";
  items: { question: string; options: string[] }[];
  /** 已回答时的可读摘要；手机上不展开的卡（`secret`）不发。 */
  answer?: string;
  /** 来自子代理 / Team 成员时的名字。 */
  source?: string;
  secret: boolean;
};

export type QuestionHistoryMessage = {
  id: string;
  is_user: false;
  kind: "question";
  text: "";
  question: MobileQuestionHistory;
};

type Spec = { id: string; question: string; options: string[]; inputKind: string };
type StoredAnswer = { selected: string[]; freeText: string };

const str = (value: unknown): string => (typeof value === "string" ? value : "");
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const labelsOf = (raw: unknown): string[] =>
  (Array.isArray(raw) ? raw : [])
    .map((option: unknown) =>
      isRecord(option) ? str(option.label) : typeof option === "string" ? option : "",
    )
    .filter((label) => label.length > 0);

/** 题目列表：多题 `questions[]`，旧格式只有 `question` + `options`。 */
function specsOf(metadata: Record<string, unknown>): Spec[] {
  const raw = Array.isArray(metadata.questions) ? metadata.questions : [];
  const specs: Spec[] = raw.filter(isRecord).map((spec, index) => ({
    id: str(spec.id) || `q${index + 1}`,
    question: str(spec.question),
    options: labelsOf(spec.options),
    inputKind: str(spec.inputKind),
  }));
  if (specs.length > 0 || !str(metadata.question)) return specs;
  return [
    {
      id: "q1",
      question: str(metadata.question),
      options: labelsOf(metadata.options),
      inputKind: "",
    },
  ];
}

/**
 * 解析落库的答案（与桌面 `AskQuestionCard.parseStoredAnswers` 同一格式）：
 * JSON `{answers: [{question_id, selected, free_text}]}`；旧数据是单题的「, 」分隔选项。
 */
function parseAnswers(answer: string, specs: Spec[]): Map<string, StoredAnswer> {
  try {
    const payload: unknown = JSON.parse(answer);
    if (isRecord(payload) && Array.isArray(payload.answers)) {
      return new Map(
        payload.answers.filter(isRecord).map((item) => [
          String(item.question_id ?? ""),
          {
            selected: Array.isArray(item.selected) ? item.selected.map(String) : [],
            freeText: String(item.free_text ?? ""),
          },
        ]),
      );
    }
  } catch {
    // 旧格式：单题选项以「, 」连接。
  }
  const firstId = specs[0]?.id;
  return firstId
    ? new Map([[firstId, { selected: answer.split(", ").filter(Boolean), freeText: "" }]])
    : new Map();
}

/** 已回答摘要：每题「选项、选项；补充：xxx」，多题用「；」连接；标点跟桌面当前语言。 */
export function answerSummary(answer: string, specs: readonly Spec[]): string {
  const answers = parseAnswers(answer, [...specs]);
  const ordered =
    specs.length > 0 ? specs.map((spec) => answers.get(spec.id)) : [...answers.values()];
  const parts = ordered.flatMap((item) => {
    if (!item) return [];
    const selected = item.selected.filter(Boolean).join(listJoiner());
    const free = item.freeText.replace(/\s+/g, " ").trim();
    if (!free) return selected ? [selected] : [];
    if (!selected) return [free];
    const note = phoneText("question.forwardMessage.note", { text: free });
    return [`${selected}${clauseJoiner()}${note}`];
  });
  return clipChars(parts.join(clauseJoiner()), QUESTION_HISTORY_TEXT_LIMIT).text;
}

/** `ask_question` 段的提问历史条目；不是提问段或没有 questionId 返回 null。 */
export function questionHistoryOf(segment: ChatSegment): QuestionHistoryMessage | null {
  if (segment.segType !== "ask_question") return null;
  const metadata = segment.metadata ?? {};
  const questionId = str(metadata.questionId);
  if (!questionId) return null;
  const specs = specsOf(metadata);
  const secret = specs.some((spec) => MOBILE_HIDDEN_INPUT_KINDS.has(spec.inputKind));
  const answer = str(metadata.answer);
  // 失效后回答改作新消息发出时 `answer` 也记着那份回答：按已回答显示（与桌面卡片一致）。
  const state = answer ? "answered" : metadata.answerExpired ? "expired" : "pending";
  const summary = answer && !secret ? answerSummary(answer, specs) : "";
  const source = readQuestionSource(metadata);
  const sourceName = source ? source.name || source.workerId : "";
  return {
    id: `${QUESTION_HISTORY_PREFIX}${questionId}`,
    is_user: false,
    kind: "question",
    text: "",
    question: {
      state,
      items: specs.map((spec) => ({
        question: clipChars(spec.question, QUESTION_HISTORY_TEXT_LIMIT).text,
        options: spec.options,
      })),
      ...(summary ? { answer: summary } : {}),
      ...(sourceName ? { source: sourceName } : {}),
      secret,
    },
  };
}
