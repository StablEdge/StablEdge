/**
 * 卡上作答回写待确定表（ask_user 提问卡镜像进表的 agent_card 记录）。
 *
 * 用户在提问卡上作答后——卡片收下（`accepted`），或卡片已失效、回答改成新消息发出
 * （`forwarded`）——前端调 `thread_question_card_settled` 把对应记录标为已送达。sidecar 收下
 * 回答时也会回写，宿主只认第一次，先后到达都无妨；卡片不在镜像范围时宿主什么也不做。
 * 答案文本与 sidecar `question_mirror.answer_payload` 同一规则：单题把选项与补充说明用「; 」
 * 连起来，多题每行「题目: 回答」；单题恰好选了一个选项且没写补充说明时另带 `answerOption`。
 * 账号密码 / 密钥类卡片（有 `inputKind`）不传答案正文；回写失败只记日志，不影响卡片。
 */
import type { ChatSegment } from "../../../../entities/chat/types";
import { logger } from "../../../../platform/log";
import { settleCardQuestion } from "./questionApi";

// 本文件由 chat store 的 hitlActions 引用：不得 import chatStore 及依赖它的模块（cardHandoff、
// forwardExpiredAnswer），下面两个常量与它们同值。
const ASK_QUESTION_SEG_TYPE = "ask_question";
/** 旧版单题卡没有 `questions` 数组时的题目 id（与卡片组件一致）。 */
const LEGACY_QUESTION_ID = "q1";
/** 同一题的选项与补充说明之间的分隔（与 sidecar 一致）。 */
const PART_SEPARATOR = "; ";
/** 多题时题目与回答之间的分隔。 */
const LABEL_SEPARATOR = ": ";
const LINE_SEPARATOR = "\n";

interface CardQuestion {
  id: string;
  question: string;
  secret: boolean;
}

interface RawAnswer {
  question_id?: unknown;
  selected?: unknown;
  free_text?: unknown;
}

/** 回写给宿主的答案：`answerOption` 只在单题单选、没写补充说明时有值。 */
export interface CardSettledAnswer {
  answerText: string;
  answerOption?: string;
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

/** 卡片上的题目；旧版单题卡没有 `questions` 数组时按一题处理。 */
export function cardQuestionsOf(segment: ChatSegment): CardQuestion[] {
  const meta = segment.metadata ?? {};
  const raw = meta.questions;
  const specs = Array.isArray(raw) && raw.length > 0 ? raw.map(asRecord) : [{ ...meta, id: null }];
  return specs.map((spec) => ({
    id: String(spec.id ?? LEGACY_QUESTION_ID),
    question: typeof spec.question === "string" ? spec.question : "",
    secret: Boolean(spec.inputKind),
  }));
}

function parseAnswers(answerJson: string): RawAnswer[] | null {
  try {
    const answers: unknown = asRecord(JSON.parse(answerJson)).answers;
    return Array.isArray(answers) ? answers.map(asRecord) : null;
  } catch {
    return null;
  }
}

/** 卡片提交的 `{answers:[...]}` → 写进表里的可读答案；解析不出时原样（去首尾空白）。 */
export function formatCardAnswer(questions: CardQuestion[], answerJson: string): CardSettledAnswer {
  if (questions.some((item) => item.secret)) return { answerText: "" };
  const answers = parseAnswers(answerJson);
  if (!answers) return { answerText: answerJson.trim() };
  const multi = questions.length > 1;
  const labels = new Map(questions.map((item) => [item.id, item.question]));
  let answerOption: string | undefined;
  const lines = answers.map((item) => {
    const selected = Array.isArray(item.selected) ? item.selected.map(String) : [];
    const free = typeof item.free_text === "string" ? item.free_text.trim() : "";
    const parts = selected.filter((value) => value.trim());
    if (free) parts.push(free);
    if (!multi && selected.length === 1 && !free) answerOption = selected[0];
    const joined = parts.join(PART_SEPARATOR);
    if (!multi) return joined;
    return `${labels.get(String(item.question_id ?? "")) ?? ""}${LABEL_SEPARATOR}${joined}`;
  });
  const answerText = lines.join(LINE_SEPARATOR).trim();
  return answerOption === undefined ? { answerText } : { answerText, answerOption };
}

/**
 * 卡片作答落定后调用（不等待）：找到这张卡、整理答案并回写。找不到卡片段时不传正文
 * （无从判断是不是凭据卡），宿主照样把记录标为已送达、保留表里已写的回答。
 */
export function settleCardAnswer(
  segments: ChatSegment[],
  cardId: string,
  answerJson: string,
): void {
  const segment = segments.find(
    (item) => item.segType === ASK_QUESTION_SEG_TYPE && item.metadata?.questionId === cardId,
  );
  const answer = segment
    ? formatCardAnswer(cardQuestionsOf(segment), answerJson)
    : { answerText: "" };
  void Promise.resolve()
    .then(() => settleCardQuestion(cardId, answer.answerText, answer.answerOption))
    .catch((err: unknown) => {
      logger.warn(
        `提问卡作答回写待确定表失败: ${err instanceof Error ? err.message : String(err)}`,
      );
    });
}
