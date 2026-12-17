import { MEMBER_STATE, MENTION_PREFIX } from "./constants";
import type { TeamConversation, TeamRole } from "./types";

export interface MentionTarget {
  id: string;
  name: string;
}

export interface MessageSegment {
  text: string;
  /** 这一段是 `@名字` 时，指向被提到的角色。 */
  roleId?: string;
}

/** 能被 @ 的人：还在这次运行里的成员。 */
export function mentionTargets(conversation: TeamConversation, roles: TeamRole[]): TeamRole[] {
  return conversation.members.flatMap((member) => {
    if (member.state === MEMBER_STATE.DISMISSED) return [];
    const role = roles.find((item) => item.id === member.roleId);
    return role ? [role] : [];
  });
}

/** 名字长的先匹配：「代码审查员」和「审查员」同时存在时，不能被短的截走。 */
function byNameLength(targets: MentionTarget[]): MentionTarget[] {
  return [...targets].filter((target) => target.name).sort((a, b) => b.name.length - a.name.length);
}

/** 把消息切成普通文字和 `@名字` 两种片段，渲染时给后者上色。 */
export function splitMentions(text: string, targets: MentionTarget[]): MessageSegment[] {
  const sorted = byNameLength(targets);
  const segments: MessageSegment[] = [];
  let plain = "";
  let index = 0;
  while (index < text.length) {
    const hit =
      text[index] === MENTION_PREFIX
        ? sorted.find((target) => text.startsWith(target.name, index + 1))
        : undefined;
    if (!hit) {
      plain += text[index];
      index += 1;
      continue;
    }
    if (plain) segments.push({ text: plain });
    plain = "";
    segments.push({ text: `${MENTION_PREFIX}${hit.name}`, roleId: hit.id });
    index += hit.name.length + 1;
  }
  if (plain) segments.push({ text: plain });
  return segments;
}

/** 消息里 @ 到的角色，按首次出现的顺序去重。 */
export function findMentions(text: string, targets: MentionTarget[]): string[] {
  const ids = splitMentions(text, targets).flatMap((segment) =>
    segment.roleId ? [segment.roleId] : [],
  );
  return [...new Set(ids)];
}

/**
 * 光标前正在输入的 `@关键词`；没在输入提及时返回 `null`。
 * `@` 之后一旦出现空白就算结束，避免把整句话都当成关键词。
 */
export function activeMentionQuery(text: string, caret: number): string | null {
  const before = text.slice(0, caret);
  const at = before.lastIndexOf(MENTION_PREFIX);
  if (at < 0) return null;
  const query = before.slice(at + 1);
  return /\s/.test(query) ? null : query;
}

/** 用选中的名字替换光标前的 `@关键词`，返回新文本和新光标位置。 */
export function insertMention(
  text: string,
  caret: number,
  name: string,
): { text: string; caret: number } {
  const at = text.slice(0, caret).lastIndexOf(MENTION_PREFIX);
  const start = at < 0 ? caret : at;
  const inserted = `${MENTION_PREFIX}${name} `;
  return {
    text: text.slice(0, start) + inserted + text.slice(caret),
    caret: start + inserted.length,
  };
}
