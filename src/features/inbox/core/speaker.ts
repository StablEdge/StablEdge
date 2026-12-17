/**
 * Speaker 映射（来源无关）：契约 author_kind=user → self / colleague（按是否本人），
 * author_kind=agent → agent（owner 仍是发言人本人，可能就是自己）。
 */
import { INBOX_AGENT_LABEL_MAX_CHARS, SPEAKER_KIND } from "./constants";
import type { Speaker, SpeakerInput } from "./types";

/** agent_label 兜底：非字符串、去空白后为空都视为缺失；过长按上限截断。 */
export function normalizeAgentLabel(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const label = Array.from(raw.trim()).slice(0, INBOX_AGENT_LABEL_MAX_CHARS).join("");
  return label || null;
}

export function toSpeaker(input: SpeakerInput): Speaker {
  const { person, self_user_uuid: selfUuid } = input;
  const isSelf = selfUuid !== null && person.user_uuid === selfUuid;
  if (input.is_agent) {
    return {
      kind: SPEAKER_KIND.AGENT,
      owner: person,
      owner_is_self: isSelf,
      label: normalizeAgentLabel(input.agent_label),
      // 「{{name}}的 Agent」签名始终用 owner 显示名；agent_label 缺失不影响署名。
      signature_name: person.display_name.trim(),
    };
  }
  return isSelf ? { kind: SPEAKER_KIND.SELF, person } : { kind: SPEAKER_KIND.COLLEAGUE, person };
}

export function isAgentSpeaker(speaker: Speaker | null | undefined): boolean {
  return speaker?.kind === SPEAKER_KIND.AGENT;
}
