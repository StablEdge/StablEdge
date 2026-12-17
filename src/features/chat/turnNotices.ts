import { TEAM_SKILLS } from "../../flavor/teamSkills";
import { useConversationFindStore } from "../conversation-find/conversationFindStore";
import { useProjectInstructionNoticeStore } from "./projectInstructionNotice";

/**
 * 新一轮发送时清掉上一轮的非阻塞提示（工作区规则被跳过、企业 Skill 被跳过），以及
 * 通知 / 全局搜索 / 问题卡留下的一次性定位请求（否则渲染窗口与贴底会继续钉在旧锚点）。
 */
export function dismissTurnNotices(threadId: string): void {
  useProjectInstructionNoticeStore.getState().dismiss(threadId);
  TEAM_SKILLS.dismissSkippedSkills(threadId);
  useConversationFindStore.getState().clearNavigationReveal(threadId);
}
