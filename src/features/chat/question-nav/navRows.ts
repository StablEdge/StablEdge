/**
 * 问题导航的行模型：问题列表 → 一维的行（模型切换分隔行 / 普通问题行 / 来源行 / 来源组行）。
 * 只做纯计算，虚拟列表按它算行高前缀和，渲染层按它挑可视区里的行。
 */
import type { UserQuestionAnchor } from "../../../components/Chat/useQuestionNav";
import {
  isPeerQuestion,
  isScheduleQuestion,
  isSubagentQuestion,
  isSystemSourceQuestion,
} from "./questionSource";
import { NAV_GROUP_TONE, NAV_SOURCE_GROUP_MIN, type NavGroupTone } from "./navVirtualConstants";

export const NAV_ROW_KIND = {
  QUESTION: "question",
  SOURCE: "source",
  SWITCH: "switch",
  GROUP: "group",
} as const;

/** 一段连续的来源行（来信 / 子代理结论 / 其它系统轮），`id` 是组首问题的 turnId，展开状态按它记。 */
export interface NavSourceRun {
  first: number;
  last: number;
  id: string;
  tone: NavGroupTone;
}

export type NavRow =
  | {
      kind: typeof NAV_ROW_KIND.QUESTION | typeof NAV_ROW_KIND.SOURCE | typeof NAV_ROW_KIND.SWITCH;
      /** 所属问题的序号（分隔行即它下方那条问题）。 */
      idx: number;
      key: string;
    }
  | {
      kind: typeof NAV_ROW_KIND.GROUP;
      idx: number;
      run: NavSourceRun;
      expanded: boolean;
      key: string;
    };

const SWITCH_KEY_PREFIX = "switch:";
const GROUP_KEY_PREFIX = "group:";

/** 导航里画成来源行（QuestionSourceRow）的问题：来信、子代理结论与其它系统轮。 */
export function isSourcedQuestion(question: UserQuestionAnchor): boolean {
  return (
    isPeerQuestion(question) || isSubagentQuestion(question) || isSystemSourceQuestion(question)
  );
}

function questionTone(question: UserQuestionAnchor): NavGroupTone {
  if (isPeerQuestion(question)) return NAV_GROUP_TONE.PEER;
  if (isSubagentQuestion(question)) return NAV_GROUP_TONE.SUBAGENT;
  return isScheduleQuestion(question) ? NAV_GROUP_TONE.SCHEDULE : NAV_GROUP_TONE.MIXED;
}

/** 同一种来源的组按它命名；混着不同来源（含定时以外的其它系统轮）的都叫「外来消息」。 */
function toneOf(questions: readonly UserQuestionAnchor[], first: number, last: number) {
  const tone = questionTone(questions[first]);
  for (let idx = first + 1; idx <= last; idx += 1) {
    if (questionTone(questions[idx]) !== tone) return NAV_GROUP_TONE.MIXED;
  }
  return tone;
}

/**
 * 找出连续 ≥ NAV_SOURCE_GROUP_MIN 条的来源行。中间某条上方有模型切换分隔行时在那里断开：
 * 分隔行要一直可见，不能被收进组里。
 */
export function findSourceRuns(
  questions: readonly UserQuestionAnchor[],
  hasSwitch: (idx: number) => boolean,
): NavSourceRun[] {
  const runs: NavSourceRun[] = [];
  let start = -1;
  const close = (end: number) => {
    if (start >= 0 && end - start + 1 >= NAV_SOURCE_GROUP_MIN) {
      runs.push({
        first: start,
        last: end,
        id: questions[start].turnId,
        tone: toneOf(questions, start, end),
      });
    }
    start = -1;
  };
  for (let idx = 0; idx < questions.length; idx += 1) {
    if (!isSourcedQuestion(questions[idx])) {
      close(idx - 1);
      continue;
    }
    if (start >= 0 && hasSwitch(idx)) close(idx - 1);
    if (start < 0) start = idx;
  }
  close(questions.length - 1);
  return runs;
}

/** 包含第 idx 条问题的组（runs 按 first 升序）；不在任何组里时为 null。 */
export function runContaining(runs: readonly NavSourceRun[], idx: number): NavSourceRun | null {
  let lo = 0;
  let hi = runs.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const run = runs[mid];
    if (idx < run.first) hi = mid - 1;
    else if (idx > run.last) lo = mid + 1;
    else return run;
  }
  return null;
}

/** 按问题、分隔行与各组的展开状态铺出导航的全部行；收起的组只留一行组行。 */
export function buildNavRows(
  questions: readonly UserQuestionAnchor[],
  hasSwitch: (idx: number) => boolean,
  runs: readonly NavSourceRun[],
  isExpanded: (run: NavSourceRun) => boolean,
): NavRow[] {
  const rows: NavRow[] = [];
  let runCursor = 0;
  for (let idx = 0; idx < questions.length; idx += 1) {
    const { turnId } = questions[idx];
    if (hasSwitch(idx)) {
      rows.push({ kind: NAV_ROW_KIND.SWITCH, idx, key: `${SWITCH_KEY_PREFIX}${turnId}` });
    }
    const run = runs[runCursor]?.first === idx ? runs[runCursor] : null;
    if (run) {
      runCursor += 1;
      const expanded = isExpanded(run);
      rows.push({
        kind: NAV_ROW_KIND.GROUP,
        idx,
        run,
        expanded,
        key: `${GROUP_KEY_PREFIX}${run.id}`,
      });
      if (!expanded) {
        idx = run.last;
        continue;
      }
    }
    const kind = isSourcedQuestion(questions[idx]) ? NAV_ROW_KIND.SOURCE : NAV_ROW_KIND.QUESTION;
    rows.push({ kind, idx, key: turnId });
  }
  return rows;
}
