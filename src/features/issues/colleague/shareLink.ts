/**
 * 任务「关联」里指向消息中心会话的链接。同事转发 / 派任务接进来时，宿主记的来源是深链
 * `stabledge://share/<share_uuid>`（`issues/intake/decide.rs`）；详情里不原样显示它，换成那条转发的
 * 会话 id，点了在消息中心定位过去。
 */
import {
  parseConversationId,
  toColleagueConversationId,
} from "../../messages/panel-focus/conversationId";
import { TEAM_SHARE } from "../../../flavor/teamShare";

/** 已经是会话 id 的原样用；来源深链换成会话 id；都不是为 null。 */
export function messageConversationIdOf(value: string): string | null {
  if (parseConversationId(value)) return value;
  const prefix = TEAM_SHARE.deeplinkPrefix;
  if (!value.startsWith(prefix)) return null;
  const shareUuid = value.slice(prefix.length).trim();
  return shareUuid ? toColleagueConversationId(shareUuid) : null;
}
