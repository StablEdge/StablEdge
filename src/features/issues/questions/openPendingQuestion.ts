/**
 * 点「等你回答」组里的问题行：回到对话页，切到问题所在的主对话、打开「待确定」并定位到这张问题卡。
 * 复用对话页现成的能力（同 `ArtifactDrawer` 的定位）：筛选不显示待答时切到「待回答」→ 登记定位 →
 * 打开问题面板。
 */
import { QUESTION_FILTER } from "../../chat/master-slave/question/constants";
import { requestQuestionFocus } from "../../chat/master-slave/question/questionFocus";
import { openQuestionPanel } from "../../chat/master-slave/question/questionNavigation";
import { selectFilter, useQuestionStore } from "../../chat/master-slave/question/questionStore";
import { requestChatPage } from "../../../stores/chatPageRequestStore";
import type { ThreadQuestionPendingItem } from "../../../generated/commands";

export function openPendingQuestion(item: ThreadQuestionPendingItem): void {
  const { id, master_thread_id: masterId } = item.question;
  const filter = selectFilter(useQuestionStore.getState(), masterId);
  const showsPending = filter === QUESTION_FILTER.PENDING || filter === QUESTION_FILTER.ALL;
  requestQuestionFocus(id);
  requestChatPage(false);
  openQuestionPanel(masterId, showsPending ? undefined : QUESTION_FILTER.PENDING);
}
