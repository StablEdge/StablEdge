/**
 * 问题表状态：按主对话缓存列表与待答数；收到 `thread_question_changed` 就重读该主对话。
 * 回答草稿按问题 id 存在这里，写命令失败（含 revision 冲突）时不丢，冲突后提示「已刷新」。
 */
import { create } from "zustand";
import { CommandError } from "../../../../platform/invoke";
import { logger } from "../../../../platform/log";
import type { UnlistenFn } from "../../../../platform/listen";
import {
  answerQuestion,
  listenQuestionChanged,
  listQuestions,
  narrowThreadQuestion,
  voidQuestion,
  type KnownThreadQuestion,
  type ThreadQuestion,
} from "./questionApi";
import {
  QUESTION_DEFAULT_FILTER,
  QUESTION_ERROR,
  QUESTION_ERROR_I18N,
  QUESTION_ERROR_I18N_GENERIC,
  QUESTION_STATUS,
  QUESTION_VOID_DRAFT_SUFFIX,
  type QuestionFilter,
} from "./constants";
import { ensureQuestionDelivery } from "./questionAnswerDeliverer";
import { handOffToCard, waitingCardOf } from "./cardHandoff";

export interface QuestionDraft {
  option: string | null;
  text: string;
}

export interface QuestionNotice {
  messageKey: string;
  seq: number;
}

export interface MasterQuestions {
  questions: KnownThreadQuestion[];
  pendingCount: number;
  loaded: boolean;
}

interface QuestionState {
  byMaster: Record<string, MasterQuestions>;
  filterByMaster: Record<string, QuestionFilter>;
  /** 回答草稿：可提交的草稿即自动进批量（不再有勾选），送达或作废后丢弃。 */
  drafts: Record<string, QuestionDraft>;
  notice: QuestionNotice | null;
  load: (masterId: string) => Promise<void>;
  answer: (question: KnownThreadQuestion, draft: QuestionDraft) => Promise<boolean>;
  /** 回传失败后的重试：按原回答、原 revision 重答一次，宿主据此清零尝试次数。 */
  retry: (question: KnownThreadQuestion) => Promise<boolean>;
  voidOne: (question: KnownThreadQuestion, reason: string) => Promise<boolean>;
  setDraft: (questionId: string, draft: QuestionDraft) => void;
  setFilter: (masterId: string, filter: QuestionFilter) => void;
  dismissNotice: () => void;
}

/** 作废原因的草稿与回答草稿分开存，互不覆盖。 */
export function voidDraftKey(questionId: string): string {
  return `${questionId}${QUESTION_VOID_DRAFT_SUFFIX}`;
}

export const EMPTY_MASTER_QUESTIONS: MasterQuestions = {
  questions: [],
  pendingCount: 0,
  loaded: false,
};

export function questionNoticeKeyOf(err: unknown): string {
  if (CommandError.is(err)) return QUESTION_ERROR_I18N[err.code] ?? QUESTION_ERROR_I18N_GENERIC;
  return QUESTION_ERROR_I18N_GENERIC;
}

function withoutKeys<T>(record: Record<string, T>, keys: readonly string[]): Record<string, T> {
  if (!keys.some((key) => key in record)) return record;
  const next = { ...record };
  for (const key of keys) delete next[key];
  return next;
}

/** 宿主返回的 `source_kind` / `status` 是字符串：经守卫收窄，未知取值的问题丢弃并记日志。 */
function knownQuestions(questions: readonly ThreadQuestion[]): KnownThreadQuestion[] {
  const known: KnownThreadQuestion[] = [];
  for (const question of questions) {
    const narrowed = narrowThreadQuestion(question);
    if (narrowed) {
      known.push(narrowed);
    } else {
      logger.warn(
        `问题表出现未知取值，已忽略: id=${question.id} source_kind=${question.source_kind} status=${question.status}`,
      );
    }
  }
  return known;
}

let noticeSeq = 0;

export const useQuestionStore = create<QuestionState>()((set, get) => {
  /** 写命令：成功后丢掉草稿并重读；失败记提示、保留草稿，冲突时按宿主真相重读。 */
  const run = async (
    masterId: string,
    op: () => Promise<unknown>,
    draftIds: readonly string[] = [],
  ): Promise<boolean> => {
    try {
      await op();
      if (draftIds.length > 0) set((state) => ({ drafts: withoutKeys(state.drafts, draftIds) }));
      void get().load(masterId);
      return true;
    } catch (err) {
      noticeSeq += 1;
      set({ notice: { messageKey: questionNoticeKeyOf(err), seq: noticeSeq } });
      logger.warn(`问题表操作失败: ${err instanceof Error ? err.message : String(err)}`);
      if (CommandError.is(err) && err.code === QUESTION_ERROR.STATE_CONFLICT) {
        void get().load(masterId);
      }
      return false;
    }
  };

  return {
    byMaster: {},
    filterByMaster: {},
    drafts: {},
    notice: null,
    load: async (masterId) => {
      try {
        const list = await listQuestions(masterId);
        const questions = knownQuestions(list.questions);
        set((state) => ({
          byMaster: {
            ...state.byMaster,
            [masterId]: {
              questions,
              pendingCount: list.pending_count,
              loaded: true,
            },
          },
        }));
        // 已答未送达的问题：持有目标对话的窗口补认领一次（回传循环自己判断忙闲）。
        for (const question of questions) {
          if (question.status === QUESTION_STATUS.ANSWERED) {
            ensureQuestionDelivery(question.answer_to_thread_id);
          }
        }
      } catch (err) {
        logger.warn(`读取问题表失败: ${err instanceof Error ? err.message : String(err)}`);
      }
    },
    answer: async (question, draft) => {
      // 提问卡镜像的记录：卡还在等就先记下，表里答完后把答案交给卡片。
      const card = waitingCardOf(question);
      const answeredAt = Date.now();
      const ok = await run(
        question.master_thread_id,
        () =>
          answerQuestion(
            question.id,
            draft.text.trim(),
            draft.option ?? undefined,
            question.revision,
          ),
        [question.id],
      );
      if (ok && card) void handOffToCard(card, draft.option, draft.text, answeredAt);
      return ok;
    },
    retry: (question) =>
      run(question.master_thread_id, () =>
        answerQuestion(
          question.id,
          question.answer_text ?? "",
          question.answer_option ?? undefined,
          question.revision,
        ),
      ),
    voidOne: (question, reason) =>
      run(
        question.master_thread_id,
        () => voidQuestion(question.id, reason.trim(), question.revision),
        [question.id, voidDraftKey(question.id)],
      ),
    setDraft: (questionId, draft) =>
      set((state) => ({ drafts: { ...state.drafts, [questionId]: draft } })),
    setFilter: (masterId, filter) =>
      set((state) => ({ filterByMaster: { ...state.filterByMaster, [masterId]: filter } })),
    dismissNotice: () => set({ notice: null }),
  };
});

export function selectFilter(state: QuestionState, masterId: string): QuestionFilter {
  return state.filterByMaster[masterId] ?? QUESTION_DEFAULT_FILTER;
}

let syncRefs = 0;
let syncUnlisten: Promise<UnlistenFn> | null = null;

/**
 * 订阅宿主变更：只重读本窗口已经读过的主对话（别的主对话等用到时再读）。
 * 引用计数，多处挂载只订阅一次；返回取消函数。
 */
export function startQuestionSync(): () => void {
  syncRefs += 1;
  if (syncRefs === 1) {
    syncUnlisten = listenQuestionChanged((payload) => {
      const masterId = payload.master_thread_id;
      const current = useQuestionStore.getState().byMaster[masterId];
      if (current?.loaded) {
        void useQuestionStore.getState().load(masterId);
        return;
      }
      // 没读过列表的主对话只更新待答数（胶囊 / 左栏角标用），列表等打开问题表时再读。
      useQuestionStore.setState((state) => ({
        byMaster: {
          ...state.byMaster,
          [masterId]: {
            ...(current ?? EMPTY_MASTER_QUESTIONS),
            pendingCount: payload.pending_count,
          },
        },
      }));
    }).catch((err: unknown) => {
      logger.warn(`订阅问题表变更失败: ${String(err)}`);
      return () => undefined;
    });
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    syncRefs -= 1;
    if (syncRefs === 0 && syncUnlisten) {
      const pending = syncUnlisten;
      syncUnlisten = null;
      void pending.then((fn) => fn());
    }
  };
}

export function resetQuestionSyncForTests(): void {
  syncRefs = 0;
  syncUnlisten = null;
}
