/**
 * 输入框上方的「本轮非阻塞提示」类流事件：工作区规则被跳过、企业 Skill 被跳过。
 * 它们都不影响本轮收尾，只登记到按 thread 隔离的提示 store。
 */
import {
  parseProjectInstructionSkip,
  useProjectInstructionNoticeStore,
} from "../../features/chat/projectInstructionNotice";
import { TEAM_SKILLS } from "../../flavor/teamSkills";
import type { StreamContext } from "./streamSegments";

export function handleProjectInstructionsSkipped(
  evt: Record<string, unknown>,
  ctx: StreamContext,
): void {
  useProjectInstructionNoticeStore
    .getState()
    .report(ctx.threadId, parseProjectInstructionSkip(evt));
}

/** 同一轮的去重键：优先 streamId，缺失时退回本轮最初的 assistant turn（插话不算新一轮）。 */
export function handleSkillSkipped(evt: Record<string, unknown>, ctx: StreamContext): void {
  const turnKey = ctx.streamId || ctx.rootAssistantTurnId || ctx.assistantTurnId;
  TEAM_SKILLS.reportSkillSkipped(evt, ctx.threadId, turnKey);
}
