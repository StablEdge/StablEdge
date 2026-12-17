import { useMemo, useState } from "react";
import { QUESTION_STATUS } from "../chat/master-slave/question/constants";
import type { KnownThreadQuestion } from "../chat/master-slave/question/questionApi";
import {
  EMPTY_MASTER_QUESTIONS,
  useQuestionStore,
} from "../chat/master-slave/question/questionStore";

interface PeekState {
  masterId: string | null;
  /** 已经见过的待答问题；null 表示问题表还没读到，下次读到时整表只当基线。 */
  known: ReadonlySet<string> | null;
  /** 收起时新到、还没处理的问题 id，新到在前。 */
  fresh: readonly string[];
}

export interface NewQuestionPeek {
  /** 小窗里的问题：新到在前，已答 / 作废的自动移出。 */
  rows: KnownThreadQuestion[];
  dismissOne: (questionId: string) => void;
  dismissAll: () => void;
}

const EMPTY_ROWS: KnownThreadQuestion[] = [];

function pendingOf(questions: readonly KnownThreadQuestion[]): KnownThreadQuestion[] {
  return questions
    .filter((question) => question.status === QUESTION_STATUS.PENDING)
    .sort((a, b) => b.created_at_ms - a.created_at_ms);
}

/**
 * 「待确定新问题」小窗的数据：与 useRiseCounter 同一语义——挂载时已有的、问题表首次读到的
 * 都只当基线；之后待答问题变多且 `active`（窗口收起、开了小窗提醒）时才进小窗。
 * 不 active 时新问题直接记为见过，窗口开着时小窗里的也一并清掉（用户已在窗口里看到或被横条提醒）。
 */
export function useNewQuestionPeek(masterId: string | null, active: boolean): NewQuestionPeek {
  const loaded = useQuestionStore((s) =>
    masterId ? Boolean(s.byMaster[masterId]?.loaded) : false,
  );
  const questions = useQuestionStore((s) =>
    masterId ? (s.byMaster[masterId] ?? EMPTY_MASTER_QUESTIONS).questions : EMPTY_ROWS,
  );
  const pending = useMemo(() => pendingOf(questions), [questions]);
  const [state, setState] = useState<PeekState>({ masterId, known: null, fresh: [] });

  // 渲染期间按当前值推导下一状态（同 useRiseCounter），只在确有变化时 setState。
  let next: PeekState = state;
  if (next.masterId !== masterId) next = { masterId, known: null, fresh: [] };
  if (loaded) {
    if (next.known === null) {
      next = { ...next, known: new Set(pending.map((question) => question.id)) };
    } else {
      const known = next.known;
      const added = pending.filter((question) => !known.has(question.id)).map((q) => q.id);
      if (added.length > 0) {
        next = {
          ...next,
          known: new Set([...known, ...added]),
          fresh: active ? [...added, ...next.fresh] : next.fresh,
        };
      }
    }
  }
  if (!active && next.fresh.length > 0) next = { ...next, fresh: [] };
  if (next !== state) setState(next);

  const fresh = next.fresh;
  const rows = useMemo(() => {
    if (fresh.length === 0) return EMPTY_ROWS;
    const ids = new Set(fresh);
    return pending.filter((question) => ids.has(question.id));
  }, [fresh, pending]);

  return {
    rows,
    dismissOne: (questionId) =>
      setState((prev) => ({ ...prev, fresh: prev.fresh.filter((id) => id !== questionId) })),
    dismissAll: () => setState((prev) => ({ ...prev, fresh: [] })),
  };
}
