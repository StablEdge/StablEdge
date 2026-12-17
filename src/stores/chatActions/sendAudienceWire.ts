/**
 * 请求体里「这条消息点了谁」的两个字段：办公室对话直接点名的成员（`team`），
 * 输入框里带 uuid 的 @ 同事（`mention_colleagues`，同事整体方案接口 §4）。没有时都省略。
 * 同事名单由宿主再整理一遍（去空、按 uuid 去重、最多 20 个），这里只换成线上字段名。
 */
import type { MentionColleagueRef, SendMessageOptions } from "../../entities/chat/types";
import type { MentionColleagueRequest, TeamTurnRequest } from "../../generated/commands";

export interface AudienceWire {
  team?: TeamTurnRequest;
  mention_colleagues?: MentionColleagueRequest[];
}

export function mentionColleaguesWire(
  colleagues: readonly MentionColleagueRef[] | undefined,
): MentionColleagueRequest[] | undefined {
  if (!colleagues?.length) return undefined;
  return colleagues.map((item) => ({ user_uuid: item.userUuid, display_name: item.displayName }));
}

export function audienceWire(
  message: Pick<SendMessageOptions, "team" | "mentionColleagues">,
): AudienceWire {
  const { team, mentionColleagues } = message;
  const wire: AudienceWire = {
    team: team ? { direct_member_ids: team.directMemberIds ?? [] } : undefined,
  };
  const mentions = mentionColleaguesWire(mentionColleagues);
  if (mentions) wire.mention_colleagues = mentions;
  return wire;
}
