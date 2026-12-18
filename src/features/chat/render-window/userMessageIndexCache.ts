/**
 * 当前对话用户消息索引的增量计算（0.4.5 长对话止血 ②）。
 *
 * Host 索引一次给全部用户消息（几千条），流式输出时本地轮次每个增量都换新数组。旧做法每次都把
 * 每条消息重新跑一遍来源解析（子代理唤醒正文）与摘要（再解析 + 全文压空白）。这里分两层：
 * - Host 层只在 Host 列表或已加载段来源变了时重算，本地轮次变化不碰它；
 * - 每条消息的正文来源解析、摘要都按 turnId 记住输入，输入逐字相同就沿用上次结果（含同一对象）；
 * - 整个列表逐项与上一次是同一对象时返回上一次的数组，下游按引用判断的 memo 不重算。
 *
 * 输出与逐条重算逐字一致：缓存命中的条件就是该条全部输入相等。
 */
import type { UserQuestionAnchor } from "../../../components/Chat/useQuestionNav";
import { questionPreview, replyModelByUserTurn } from "../../../components/Chat/useQuestionNav";
import type { RenderTurn } from "../../../stores/chatStore";
import {
  isPeerQuestion,
  isSubagentQuestion,
  mergeSources,
  sameSource,
  sourceFromText,
  type QuestionSourceInfo,
} from "../question-nav/questionSource";

export interface HostUserMessage {
  segmentId?: string;
  turnId: string;
  seqNo: number;
  createdAt?: number;
  content: string;
  modelKey?: string;
  origin: QuestionSourceInfo;
}

interface IndexEntry {
  anchor: UserQuestionAnchor;
  raw: string;
}

/** Host 层的结果：按 turnId 索引，保持 Host 列表顺序。 */
export type RemoteIndex = ReadonlyMap<string, IndexEntry>;

interface TextSourceHit {
  text: string | undefined;
  origin: string | undefined;
  info: QuestionSourceInfo;
}

interface QuestionHit {
  raw: string;
  anchor: UserQuestionAnchor;
  question: UserQuestionAnchor;
}

/**
 * 每个 hook 实例一份。各表每次计算都整张换新、只留本次用到的 turnId，大小以当前对话为上限。
 */
export interface UserMessageIndexCache {
  remoteText: Map<string, TextSourceHit>;
  liveText: Map<string, TextSourceHit>;
  questions: Map<string, QuestionHit>;
  list: UserQuestionAnchor[] | null;
}

export function createUserMessageIndexCache(): UserMessageIndexCache {
  return { remoteText: new Map(), liveText: new Map(), questions: new Map(), list: null };
}

function cachedTextSource(
  previous: ReadonlyMap<string, TextSourceHit>,
  next: Map<string, TextSourceHit>,
  turnId: string,
  text: string | undefined,
  origin: string | undefined,
): QuestionSourceInfo {
  const hit = previous.get(turnId) ?? next.get(turnId);
  if (hit && hit.text === text && hit.origin === origin) {
    next.set(turnId, hit);
    return hit.info;
  }
  const info = sourceFromText(text, origin);
  next.set(turnId, { text, origin, info });
  return info;
}

/** Host 列表 → 每条的来源与原文（只依赖 Host 列表与已加载段来源）。 */
export function buildRemoteIndex(
  remote: readonly HostUserMessage[],
  loadedSources: ReadonlyMap<string, QuestionSourceInfo>,
  cache: UserMessageIndexCache,
): RemoteIndex {
  const byTurn = new Map<string, IndexEntry>();
  const nextText = new Map<string, TextSourceHit>();
  for (const message of remote) {
    const source = mergeSources(
      message.origin,
      loadedSources.get(message.turnId),
      cachedTextSource(cache.remoteText, nextText, message.turnId, message.content, undefined),
      message.createdAt ? { sourceAt: message.createdAt } : undefined,
    );
    byTurn.set(message.turnId, {
      raw: message.content,
      anchor: {
        ...source,
        turnId: message.turnId,
        ...(message.segmentId ? { segmentId: message.segmentId } : {}),
        seqNo: message.seqNo,
        content: "",
        ...(message.modelKey ? { modelKey: message.modelKey } : {}),
      },
    });
  }
  cache.remoteText = nextText;
  return byTurn;
}

function sameAnchor(a: UserQuestionAnchor, b: UserQuestionAnchor): boolean {
  return (
    a === b ||
    (a.turnId === b.turnId &&
      a.seqNo === b.seqNo &&
      a.segmentId === b.segmentId &&
      a.modelKey === b.modelKey &&
      a.content === b.content &&
      sameSource(a, b))
  );
}

function toQuestion(anchor: UserQuestionAnchor, raw: string): UserQuestionAnchor {
  const { sourceAt, ...rest } = anchor;
  // 时间只对来信 / 子代理的悬停提示有用，普通问题不带，避免无意义的对比差异。
  const withTime = isPeerQuestion(anchor) || isSubagentQuestion(anchor);
  return {
    ...rest,
    ...(withTime && sourceAt !== undefined ? { sourceAt } : {}),
    content: questionPreview(raw, anchor),
  };
}

function sameList(a: readonly UserQuestionAnchor[], b: readonly UserQuestionAnchor[]): boolean {
  return a.length === b.length && a.every((question, index) => question === b[index]);
}

/** Host 层并入本地轮次（尚未落库或正文更新的用户轮），出导航用的问题列表。 */
export function buildQuestions(
  remoteIndex: RemoteIndex,
  liveTurns: RenderTurn[],
  loadedSources: ReadonlyMap<string, QuestionSourceInfo>,
  cache: UserMessageIndexCache,
): UserQuestionAnchor[] {
  const byTurn = new Map(remoteIndex);
  const nextText = new Map<string, TextSourceHit>();
  const liveModels = replyModelByUserTurn(liveTurns);
  for (const turn of liveTurns) {
    if (turn.role !== "user") continue;
    const modelKey = liveModels.get(turn.turnId);
    const previous = byTurn.get(turn.turnId)?.anchor;
    const source = mergeSources(
      previous,
      loadedSources.get(turn.turnId),
      cachedTextSource(cache.liveText, nextText, turn.turnId, turn.userText, turn.systemOrigin),
    );
    byTurn.set(turn.turnId, {
      raw: turn.userText || "",
      anchor: {
        ...previous,
        ...source,
        turnId: turn.turnId,
        content: "",
        ...(modelKey ? { modelKey } : {}),
      },
    });
  }
  cache.liveText = nextText;

  const nextQuestions = new Map<string, QuestionHit>();
  const questions = [...byTurn.values()].map(({ anchor, raw }) => {
    const hit = cache.questions.get(anchor.turnId);
    if (hit && hit.raw === raw && sameAnchor(hit.anchor, anchor)) {
      nextQuestions.set(anchor.turnId, hit);
      return hit.question;
    }
    const question = toQuestion(anchor, raw);
    nextQuestions.set(anchor.turnId, { raw, anchor, question });
    return question;
  });
  cache.questions = nextQuestions;
  questions.sort(
    (left, right) =>
      (left.seqNo ?? Number.MAX_SAFE_INTEGER) - (right.seqNo ?? Number.MAX_SAFE_INTEGER),
  );
  const result = cache.list && sameList(cache.list, questions) ? cache.list : questions;
  cache.list = result;
  return result;
}
