/**
 * 批量作答（方案 §7.2，11-17 改版）：填好的问题一次提交、一次提醒，同一目标对话的成功项由回传层合成一条消息。
 *
 * - 不再有勾选：本主对话里草稿可提交的待答 / 待回传问题全部进批量，按列表顺序；
 *   不想一起交就清空草稿。这里只放提交中、逐条反馈与汇总。
 * - `handoff` 按 `waitingCardOf`（即 `isCardWaiting`）计算，只对普通提问卡（card_kind 为 null）；
 *   成功且 handoff 的行再经原卡片提交路径交给卡片。
 * - 部分失败：重读列表，按重读后的行分类文案，草稿一律保留（作废的问题不再可批量，自然出列）。
 * - 不设条数上限：宿主一批最多 `THREAD_QUESTION_BATCH_MAX` 条，这里按它切成几批依次提交，结果合成一份汇总。
 *   某一批整批抛错时停下：已成功的批照算成功，这一批和后面没交的都算失败、草稿保留，
 *   批量条顶部显示「N 条没提交」并给出重试。
 */
import { create } from "zustand";
import { logger } from "../../../../platform/log";
import type { ChatSegment } from "../../../../entities/chat/types";
import {
  answerQuestionsBatch,
  isMirrorQuestion,
  THREAD_QUESTION_BATCH_ITEM_CODE,
  THREAD_QUESTION_BATCH_MAX,
  type BatchAnswerItem,
  type KnownBatchAnswerItemResult,
  type KnownThreadQuestion,
} from "./questionApi";
import { handOffToCard, waitingCardOf } from "./cardHandoff";
import { answerContent, canSubmitAnswer, composeAnswerBody, questionNo } from "./questionModel";
import { questionNoticeKeyOf, useQuestionStore, type QuestionDraft } from "./questionStore";
import { QUESTION_ERROR_I18N, QUESTION_STATUS } from "./constants";
import { BATCH_I18N, QUESTION_BATCH_SUMMARY_MS, QUESTION_VOID_BY_SOURCE } from "./mirrorConstants";

type WaitingCard = { threadId: string; cardId: string; segment: ChatSegment };

/** 一条可提交的已填项：问题、草稿与（仍在等的）原提问卡。 */
export interface BatchCandidate {
  question: KnownThreadQuestion;
  draft: QuestionDraft;
  card: WaitingCard | null;
}

export type BatchFeedback =
  | { kind: "handedOff" }
  | { kind: "failed"; messageKey: string; answer: string };

export interface BatchSummary {
  ok: number;
  failed: number;
}

interface BatchState {
  submittingByMaster: Record<string, boolean>;
  feedback: Record<string, BatchFeedback>;
  summaryByMaster: Record<string, BatchSummary | undefined>;
  submitBatch: (masterId: string) => Promise<void>;
}

/** 能进批量的问题：普通问题（非镜像），pending 或已答未送达。 */
export function isBatchable(question: KnownThreadQuestion): boolean {
  return (
    !isMirrorQuestion(question) &&
    (question.status === QUESTION_STATUS.PENDING || question.status === QUESTION_STATUS.ANSWERED)
  );
}

/** 这条问题当前是否算「已填」：可批量，且草稿可提交。卡头小标记与批量条同一口径。 */
export function isFilledForBatch(
  question: KnownThreadQuestion,
  draft: QuestionDraft | undefined,
): draft is QuestionDraft {
  return Boolean(draft && isBatchable(question) && canSubmitAnswer(draft.option, draft.text));
}

/** 已填的问题（按列表顺序）。 */
export function batchCandidatesOf(
  questions: readonly KnownThreadQuestion[],
  drafts: Readonly<Record<string, QuestionDraft>>,
): BatchCandidate[] {
  const out: BatchCandidate[] = [];
  for (const question of questions) {
    const draft = drafts[question.id];
    if (!isFilledForBatch(question, draft)) continue;
    out.push({ question, draft, card: waitingCardOf(question) });
  }
  return out;
}

/** 按宿主单批上限切块，保持列表顺序。 */
export function chunkBatch<T>(items: readonly T[], size = THREAD_QUESTION_BATCH_MAX): T[][] {
  const chunks: T[][] = [];
  for (let start = 0; start < items.length; start += size) {
    chunks.push(items.slice(start, start + size));
  }
  return chunks;
}

/** 整批抛错、或因前一批抛错没交的条目：合成失败结果，与宿主返回的逐条结果同形。 */
function unsentResult(id: string): KnownBatchAnswerItemResult {
  return { id, ok: false, question: null, code: null, message: null };
}

export function batchCandidates(masterId: string): BatchCandidate[] {
  const { byMaster, drafts } = useQuestionStore.getState();
  return batchCandidatesOf(byMaster[masterId]?.questions ?? [], drafts);
}

/** 预览里的一段：发往同一目标对话的合成正文，以及转交给提问卡、不进这条消息的编号。 */
export interface BatchPreviewSection {
  threadId: string;
  body: string;
  handoffNos: string[];
}

/** 预览按目标对话分段，正文与回传层同一个 `composeAnswerBody` 生成。 */
export function batchPreview(candidates: readonly BatchCandidate[]): BatchPreviewSection[] {
  const sections = new Map<string, { sent: KnownThreadQuestion[]; handoffNos: string[] }>();
  for (const { question, draft, card } of candidates) {
    const threadId = question.answer_to_thread_id;
    const section = sections.get(threadId) ?? { sent: [], handoffNos: [] };
    if (card) section.handoffNos.push(questionNo(question));
    else section.sent.push({ ...question, answer_option: draft.option, answer_text: draft.text });
    sections.set(threadId, section);
  }
  return [...sections].map(([threadId, section]) => ({
    threadId,
    body: composeAnswerBody(section.sent),
    handoffNos: section.handoffNos,
  }));
}

/** 失败行的文案：按重读后的行区分「Agent 撤回」「已作废」「别处改过」，其余按错误码。 */
function failureKey(result: KnownBatchAnswerItemResult, fresh: KnownThreadQuestion | undefined) {
  if (fresh?.status === QUESTION_STATUS.VOID) {
    return fresh.void_by === QUESTION_VOID_BY_SOURCE
      ? BATCH_I18N.VOID_BY_SOURCE
      : BATCH_I18N.VOIDED;
  }
  if (result.code === THREAD_QUESTION_BATCH_ITEM_CODE.STATE_CONFLICT) return BATCH_I18N.CHANGED;
  return (result.code && QUESTION_ERROR_I18N[result.code]) || BATCH_I18N.FAILED;
}

const summaryTimers = new Map<string, ReturnType<typeof setTimeout>>();

export const useQuestionBatchStore = create<BatchState>()((set, get) => {
  const showSummary = (masterId: string, summary: BatchSummary) => {
    set((state) => ({ summaryByMaster: { ...state.summaryByMaster, [masterId]: summary } }));
    clearTimeout(summaryTimers.get(masterId));
    summaryTimers.delete(masterId);
    // 有没交上的：汇总连同重试一直留着，直到下一次提交。
    if (summary.failed > 0) return;
    summaryTimers.set(
      masterId,
      setTimeout(() => {
        summaryTimers.delete(masterId);
        set((state) => ({ summaryByMaster: { ...state.summaryByMaster, [masterId]: undefined } }));
      }, QUESTION_BATCH_SUMMARY_MS),
    );
  };

  const applyResults = async (
    masterId: string,
    candidates: readonly BatchCandidate[],
    results: readonly KnownBatchAnswerItemResult[],
    answeredAt: number,
    unsent: { ids: ReadonlySet<string>; messageKey: string; reached: boolean },
  ) => {
    const store = useQuestionStore.getState();
    const okIds = results.filter((item) => item.ok).map((item) => item.id);
    useQuestionStore.setState((state) => {
      const drafts = { ...state.drafts };
      for (const id of okIds) delete drafts[id];
      return { drafts };
    });
    // 有宿主逐条结果时按宿主真相重读，再按重读后的行给出文案；成功时同样重读以刷新状态。
    // 第一批就抛错时一条都没写，不重读。
    if (unsent.reached) await store.load(masterId);
    const fresh = useQuestionStore.getState().byMaster[masterId]?.questions ?? [];
    const feedback: Record<string, BatchFeedback> = {};
    results.forEach((result, index) => {
      const candidate = candidates[index];
      if (!candidate || result.ok) return;
      const row = fresh.find((item) => item.id === result.id);
      feedback[result.id] = {
        kind: "failed",
        messageKey: unsent.ids.has(result.id) ? unsent.messageKey : failureKey(result, row),
        answer: answerContent(candidate.draft.option, candidate.draft.text),
      };
    });
    set((state) => ({ feedback: { ...state.feedback, ...feedback } }));
    showSummary(masterId, { ok: okIds.length, failed: results.length - okIds.length });
    for (const [index, result] of results.entries()) {
      const candidate = candidates[index];
      if (!result.ok || !candidate?.card) continue;
      const { card, draft } = candidate;
      void handOffToCard(card, draft.option, draft.text, answeredAt).then((handed) => {
        if (handed)
          set((state) => ({ feedback: { ...state.feedback, [result.id]: { kind: "handedOff" } } }));
      });
    }
  };

  return {
    submittingByMaster: {},
    feedback: {},
    summaryByMaster: {},
    submitBatch: async (masterId) => {
      if (get().submittingByMaster[masterId]) return;
      const candidates = batchCandidates(masterId);
      if (candidates.length === 0) return;
      const items: BatchAnswerItem[] = candidates.map(({ question, draft, card }) => ({
        id: question.id,
        answer_text: draft.text.trim(),
        answer_option: draft.option,
        base_revision: question.revision,
        handoff: card !== null,
      }));
      const ids = items.map((item) => item.id);
      set((state) => {
        const feedback = { ...state.feedback };
        for (const id of ids) delete feedback[id];
        return {
          feedback,
          submittingByMaster: { ...state.submittingByMaster, [masterId]: true },
          summaryByMaster: { ...state.summaryByMaster, [masterId]: undefined },
        };
      });
      const answeredAt = Date.now();
      try {
        const results: KnownBatchAnswerItemResult[] = [];
        const unsentIds = new Set<string>();
        let unsentKey: string = BATCH_I18N.FAILED;
        let reached = false;
        for (const chunk of chunkBatch(items)) {
          if (unsentIds.size > 0) {
            // 前一批整批抛错：后面的不再发，一并算没交上。
            for (const item of chunk) unsentIds.add(item.id);
            results.push(...chunk.map((item) => unsentResult(item.id)));
            continue;
          }
          try {
            results.push(...(await answerQuestionsBatch(chunk)));
            reached = true;
          } catch (err) {
            // 这一批一条都没写，草稿原样保留。
            logger.warn(`批量作答失败: ${err instanceof Error ? err.message : String(err)}`);
            unsentKey = questionNoticeKeyOf(err);
            useQuestionStore.setState({ notice: { messageKey: unsentKey, seq: Date.now() } });
            for (const item of chunk) unsentIds.add(item.id);
            results.push(...chunk.map((item) => unsentResult(item.id)));
          }
        }
        await applyResults(masterId, candidates, results, answeredAt, {
          ids: unsentIds,
          messageKey: unsentKey,
          reached,
        });
      } catch (err) {
        logger.warn(`批量作答结果处理失败: ${err instanceof Error ? err.message : String(err)}`);
        useQuestionStore.setState({
          notice: { messageKey: questionNoticeKeyOf(err), seq: Date.now() },
        });
      } finally {
        set((state) => ({
          submittingByMaster: { ...state.submittingByMaster, [masterId]: false },
        }));
      }
    },
  };
});

export function resetQuestionBatchForTests(): void {
  for (const timer of summaryTimers.values()) clearTimeout(timer);
  summaryTimers.clear();
  useQuestionBatchStore.setState({ submittingByMaster: {}, feedback: {}, summaryByMaster: {} });
}
