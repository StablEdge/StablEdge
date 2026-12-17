import { useEffect } from "react";
import { useIssueHostEvents } from "../issues/useIssueHostEvents";
import { installConversationCreatedOpener } from "./openCreatedConversation";
import { installPeerInboxDeliverer } from "./peerInboxDeliverer";
import { installQuestionAnswerDeliverer } from "../chat/master-slave/question/questionAnswerDeliverer";
import { installScheduleDeliverer } from "../thread-schedule/scheduleDeliverer";

/**
 * 挂在应用外壳上：本窗口负责投递归它的对话收到的跨对话来信，并把 Agent 新建的对话
 * 摆到发起对话所在栏（不切走当前对话）。本人派发的任务消息走同一类投递，一并在这里装上，
 * 免得再往已超行数的 AppShell 里加挂载点。对话定时到点的无人值守轮也在这里装投递器。
 */
export function usePeerInbox(): void {
  useEffect(() => {
    const offDeliverer = installPeerInboxDeliverer();
    const offOpener = installConversationCreatedOpener();
    const offQuestions = installQuestionAnswerDeliverer();
    const offSchedules = installScheduleDeliverer();
    return () => {
      offSchedules();
      offQuestions();
      offDeliverer();
      offOpener();
    };
  }, []);
  useIssueHostEvents();
}
