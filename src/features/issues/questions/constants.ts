/** 「等你回答」组里问题行（Q175 ②「全局待答」）的常量。 */
import type { IssueStatus } from "../../../generated/commands";
import { DEFAULT_PRIORITY } from "../constants";
import type { QuickGroupId } from "../quick/constants";

/** 问题行归入的组：等你回答（列表与快捷面板同一组 id）。 */
export const QUESTION_GROUP = "answer" as const satisfies QuickGroupId;

/** 被问题行替代的任务状态：在等回答。 */
export const QUESTION_TASK_STATUS: IssueStatus = "awaiting_answer";

/** 不属于任务的问题行没有优先级，按默认值画。 */
export const QUESTION_ROW_NO_PRIORITY = DEFAULT_PRIORITY;

/** 「对话 · 对话名」的分隔。 */
export const QUESTION_ROW_TITLE_SEPARATOR = " · ";

/** 不属于任务的问题行标题前缀（复用已有 key「对话」）。 */
export const QUESTION_THREAD_LABEL_KEY = "issues.link.thread";

/** 问题行的行内操作：去回答（定位到问题卡）。 */
export const QUESTION_ROW_ACTION = "answer" as const;

/** 问题行状态列的图标：同「等你回答」组头。 */
export const QUESTION_ROW_GLYPH_STATUS: IssueStatus = "awaiting_answer";
