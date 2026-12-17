/**
 * 时间线混排（方案 §6.1.1 的 `questionTimeline.ts`）的纯函数：按主对话轮次归组、带镜像的筛选
 * 与计数。归组只影响显示位置，不影响数据和计数。文件名避开与 `QuestionTimeline.tsx` 只差大小写。
 */
import { isMirrorQuestion, type ThreadQuestion } from "./questionApi";
import { matchesFilter } from "./questionModel";
import {
  QUESTION_FILTER,
  QUESTION_FILTERS,
  QUESTION_STATUS,
  type QuestionFilter,
} from "./constants";

export interface TimelineGroup<Q extends ThreadQuestion> {
  /** 主对话轮次；整张表都没有轮次信息时为 null（只有一组）。 */
  turn: number | null;
  items: Q[];
}

interface Bucket<Q> {
  turn: number;
  startMs: number;
  items: Q[];
}

function byCreated<Q extends ThreadQuestion>(a: Q, b: Q): number {
  return a.created_at_ms - b.created_at_ms;
}

/**
 * 归组：来源就是主对话本身、且带 `source_turn_no` 的行直接用轮次；其余行（从对话转来的、
 * 老数据没轮次的）按 `created_at_ms` 归入开始时间不晚于它的最近一组，比所有组都早的归最早一组。
 * 组按轮次降序（最新在上），组内按创建时间升序。
 */
export function groupByMasterTurn<Q extends ThreadQuestion>(
  questions: readonly Q[],
  masterId: string,
): TimelineGroup<Q>[] {
  const buckets = new Map<number, Bucket<Q>>();
  const loose: Q[] = [];
  for (const question of questions) {
    const turn = question.source_turn_no;
    if (question.source_thread_id !== masterId || turn === null) {
      loose.push(question);
      continue;
    }
    const bucket = buckets.get(turn);
    if (bucket) {
      bucket.items.push(question);
      bucket.startMs = Math.min(bucket.startMs, question.created_at_ms);
    } else {
      buckets.set(turn, { turn, startMs: question.created_at_ms, items: [question] });
    }
  }
  const ordered = [...buckets.values()].sort((a, b) => a.startMs - b.startMs || a.turn - b.turn);
  if (ordered.length === 0) {
    return loose.length > 0 ? [{ turn: null, items: [...loose].sort(byCreated) }] : [];
  }
  for (const question of loose) {
    let target = ordered[0];
    for (const bucket of ordered) {
      if (bucket.startMs <= question.created_at_ms) target = bucket;
    }
    target.items.push(question);
  }
  return ordered
    .sort((a, b) => b.turn - a.turn)
    .map((bucket) => ({ turn: bucket.turn, items: bucket.items.sort(byCreated) }));
}

/** 带镜像的筛选口径：「待回答」含待处理的镜像，「全部」含全部镜像，其余筛选只算问题。 */
export function matchesFilterWithMirrors(
  question: ThreadQuestion,
  filter: QuestionFilter,
): boolean {
  if (!isMirrorQuestion(question)) return matchesFilter(question, filter);
  if (filter === QUESTION_FILTER.ALL) return true;
  return filter === QUESTION_FILTER.PENDING && question.status === QUESTION_STATUS.PENDING;
}

/** 筛选条计数，与 `matchesFilterWithMirrors` 同口径。 */
export function countWithMirrors(
  questions: readonly ThreadQuestion[],
): Record<QuestionFilter, number> {
  const out = {} as Record<QuestionFilter, number>;
  for (const filter of QUESTION_FILTERS) {
    out[filter] = questions.filter((question) => matchesFilterWithMirrors(question, filter)).length;
  }
  return out;
}
