/** 从标签按钮 / 左栏 / 气泡小标 / 输入框提示条回到待确定：切到主对话并把窗口切到「待确定」分段。 */
import { logger } from "../../../../platform/log";
import { useArtifactOutputStore } from "../../../../stores/artifactOutputStore";
import { openPeerThread } from "../../../peer-inbox/peerMessages";
import { useThreadLinkStore } from "../threadLinkStore";
import { isMaster, masterOf } from "../threadLinkModel";
import { useQuestionStore } from "./questionStore";
import type { QuestionFilter } from "./constants";

export const QUESTION_PANEL_SECTION = "questions" as const;

export function openQuestionPanel(masterId: string, filter?: QuestionFilter): void {
  if (filter) useQuestionStore.getState().setFilter(masterId, filter);
  void openPeerThread(masterId)
    .then(() =>
      useArtifactOutputStore.getState().openPanel(undefined, undefined, QUESTION_PANEL_SECTION),
    )
    .catch((error: unknown) => logger.warn("open question panel failed:", error));
}

/** 某条对话对应的问题表：它自己是主对话就是它，否则是它的主对话；都不是时退回它自己。 */
export function questionMasterOf(threadId: string): string {
  const groups = useThreadLinkStore.getState().groups;
  if (isMaster(groups, threadId)) return threadId;
  return masterOf(groups, threadId) ?? threadId;
}
