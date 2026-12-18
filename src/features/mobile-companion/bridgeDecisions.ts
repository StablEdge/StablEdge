/**
 * 「待确定」表（question_ask 的非阻塞提问，宿主 thread_question 表）发给手机。
 *
 * 为了兼容已发出去的旧版手机，每条待答问题**伪装成一张单题提问卡**：id 是 `d:<question id>`，
 * JSON `kind` 仍是 `"question"`，不带限时字段（不限时），另加 `decision: { no, source_title }`。
 * 数据来自 `usePendingQuestionsStore`（跨对话待答汇总，`useIssueHostEvents` 随宿主事件刷新）。
 *
 * ask_user 提问卡的镜像（`agent_card`）在卡片还是活的 `q:` 待处理项时不发，免得同一个问题出现两次；
 * 卡片失效后它留在表里等回答，这时才以 `d:` 出现。
 *
 * 卡片只读镜像（审批 / 安全确认、凭据、登录态、分享卡在问题表里的记录，`card_kind` 非空）一律不发：
 * 它们不能在表里作答（宿主会拒），原卡发不发给手机由审批 / 提问卡那条路决定。
 */
import type { UnlistenFn } from "../../platform/listen";
import { logger } from "../../platform/log";
import {
  THREAD_QUESTION_SOURCE_KIND,
  isMirrorQuestion,
  questionViaCardId,
  type ThreadQuestion,
  type ThreadQuestionPendingItem,
} from "../../platform/threadQuestionCommands";
import { listQuestions } from "../chat/master-slave/question/questionApi";
import { usePendingQuestionsStore } from "../issues/questions/pendingQuestionsStore";
import { NEED_DECISION, NEED_QUESTION, clip, type MobileNeed } from "./snapshot";

/** 题干（标题 + 正文）整体上限。 */
export const DECISION_TEXT_LIMIT = 1500;
const DECISION_TITLE_LIMIT = 500;
const DECISION_OPTION_MAX = 8;
const SOURCE_TITLE_LIMIT = 80;
/** 伪装成单题提问卡时那一题的 id；手机回答 `{ q1: [...] }`。 */
export const DECISION_QUESTION_ID = "q1";
const STATUS_PENDING = "pending";
const STATUS_VOID = "void";

export type DecisionOutcome = "answered" | "void";

/** 已离开待答的问题最后怎样了（`need.closed` 的 resolution 用）；读一次就删。 */
const outcomes = new Map<string, DecisionOutcome>();

/** 能当 `d:` 待确定项的问题：还在等回答，且不是卡片只读镜像。 */
function isOpenDecision(question: ThreadQuestion): boolean {
  return question.status === STATUS_PENDING && !isMirrorQuestion(question);
}

export function decisionNeed(item: ThreadQuestionPendingItem): MobileNeed | null {
  const question = item.question;
  if (!isOpenDecision(question)) return null;
  const title = question.title.trim();
  const body = question.body.trim();
  // clip 裁后还要加一个省略号，留一位保证整体不超上限。
  const text = clip(body ? `${title}\n\n${body}` : title, DECISION_TEXT_LIMIT - 1);
  // 选项不裁：回传要与问题表里的选项逐字对上（与提问卡一致）。
  const options = question.options.slice(0, DECISION_OPTION_MAX);
  const source = (item.source_thread_title ?? "").trim();
  return {
    id: `${NEED_DECISION}${question.id}`,
    kind: "question",
    conversation_id: question.master_thread_id,
    conversation_title: item.master_title ?? "",
    created_at: question.created_at_ms,
    title: clip(title, DECISION_TITLE_LIMIT - 1),
    questions: [{ id: DECISION_QUESTION_ID, question: text, options, allow_multiple: false }],
    options,
    answerable: true,
    decision: {
      no: question.no,
      ...(source ? { source_title: clip(source, SOURCE_TITLE_LIMIT - 1) } : {}),
    },
  };
}

/** 跨对话待答问题 → `d:` 待处理项；`liveNeedIds` 是这次已有的审批 / 提问 need id（去重用）。 */
export function decisionNeeds(
  items: readonly ThreadQuestionPendingItem[],
  liveNeedIds: ReadonlySet<string>,
): MobileNeed[] {
  const needs: MobileNeed[] = [];
  for (const item of items) {
    const cardId =
      item.question.source_kind === THREAD_QUESTION_SOURCE_KIND.AGENT_CARD
        ? questionViaCardId(item.question)
        : null;
    if (cardId && liveNeedIds.has(`${NEED_QUESTION}${cardId}`)) continue;
    const need = decisionNeed(item);
    if (need) needs.push(need);
  }
  return needs;
}

export function currentDecisionNeeds(liveNeedIds: ReadonlySet<string>): MobileNeed[] {
  return decisionNeeds(usePendingQuestionsStore.getState().items, liveNeedIds);
}

/** 还在等回答的那条（按 store 当前值，含 revision）；找不到、不在等或是只读镜像时为 null。 */
export function findPendingDecision(questionId: string): ThreadQuestionPendingItem | null {
  const item = usePendingQuestionsStore
    .getState()
    .items.find((entry) => entry.question.id === questionId);
  return item && isOpenDecision(item.question) ? item : null;
}

/**
 * 是否推送这条待答问题：只推还在等的；agent_card 镜像由原提问卡推过了，不重复推；
 * 卡片只读镜像不是待确定项，不推。
 */
export function isPushableDecision(item: ThreadQuestionPendingItem): boolean {
  return (
    isOpenDecision(item.question) &&
    item.question.source_kind !== THREAD_QUESTION_SOURCE_KIND.AGENT_CARD
  );
}

/**
 * 手机的回答 → 问题表的 `answer_option` / `answer_text`。手机与提问卡同形状：
 * `{ q1: string[] | string }`，也接受直接给字符串 / 字符串数组。等于某个选项原文的第一个取作选项，
 * 其余字符串按换行拼成补充文字；两者都空返回 null。
 */
export function decisionAnswer(
  options: readonly string[],
  answer: unknown,
): { option: string | null; text: string } | null {
  const raw =
    answer && typeof answer === "object" && !Array.isArray(answer)
      ? (answer as Record<string, unknown>)[DECISION_QUESTION_ID]
      : answer;
  const picked = (Array.isArray(raw) ? raw : [raw]).filter(
    (item): item is string => typeof item === "string",
  );
  const index = picked.findIndex((item) => options.includes(item));
  const option = index >= 0 ? picked[index] : null;
  const text = picked
    .filter((_, i) => i !== index)
    .map((item) => item.trim())
    .filter(Boolean)
    .join("\n");
  if (!option && !text) return null;
  return { option, text };
}

function outcomeOf(question: ThreadQuestion): DecisionOutcome | null {
  if (question.status === STATUS_PENDING) return null;
  return question.status === STATUS_VOID ? "void" : "answered";
}

/** 宿主投影用：已知答过的 `d:` id（只看不删；宿主自己记哪些已关过）。 */
export function answeredDecisionIds(): string[] {
  return [...outcomes].filter(([, outcome]) => outcome === "answered").map(([id]) => id);
}

export function takeDecisionOutcome(needId: string): DecisionOutcome | undefined {
  const outcome = outcomes.get(needId);
  outcomes.delete(needId);
  return outcome;
}

/** 离开待答的问题按主对话查一次最终状态（答了 / 作废），查完再推，`need.closed` 才报得准。 */
async function resolveOutcomes(gone: readonly ThreadQuestion[]): Promise<void> {
  const masters = new Set(gone.map((question) => question.master_thread_id));
  const ids = new Set(gone.map((question) => question.id));
  await Promise.all(
    [...masters].map(async (masterId) => {
      try {
        const list = await listQuestions(masterId);
        for (const question of list.questions) {
          const outcome = ids.has(question.id) ? outcomeOf(question) : null;
          if (outcome) outcomes.set(`${NEED_DECISION}${question.id}`, outcome);
        }
      } catch (error) {
        logger.debug("[mobile] question outcome lookup failed", error);
      }
    }),
  );
}

/**
 * 桥启动时读一次待答汇总（不依赖待办页是否打开过），之后 store 变了就重算待处理项。
 * 宿主事件 → store 刷新由外壳上全局挂载的 `useIssueHostEvents` 负责（主窗口也挂），这里不重复监听。
 */
export interface DecisionDelta {
  loaded: boolean;
  added: ThreadQuestionPendingItem[];
  removed: string[];
}

export function watchDecisions(
  onChange: () => void,
  onDelta?: (delta: DecisionDelta) => void,
): UnlistenFn {
  void usePendingQuestionsStore.getState().refresh();
  let previous = usePendingQuestionsStore.getState().items;
  let ids = new Set(previous.map((item) => item.question.id));
  const unsubscribe = usePendingQuestionsStore.subscribe((state, before) => {
    if (state.items === previous && state.loaded === before?.loaded) return;
    const live = new Set(state.items.map((item) => item.question.id));
    // 只读镜像没发过 `d:`，离开待答时不用查结局。
    const gone = previous
      .map((item) => item.question)
      .filter((q) => !live.has(q.id) && !isMirrorQuestion(q));
    // 与在线同步共用这次集合差，不等查询已关闭问题的结局，避免旧回调覆盖换号后的基线。
    onDelta?.({
      loaded: state.loaded,
      added: state.items.filter((item) => !ids.has(item.question.id)),
      removed: [...ids].filter((id) => !live.has(id)),
    });
    previous = state.items;
    ids = live;
    if (gone.length === 0) {
      onChange();
      return;
    }
    void resolveOutcomes(gone).finally(onChange);
  });
  return () => {
    unsubscribe();
    outcomes.clear();
  };
}

export function resetDecisionsForTest(): void {
  outcomes.clear();
}
