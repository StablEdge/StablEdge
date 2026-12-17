/**
 * 气泡原位编辑重发时，从编辑框读出的结构化引用：技能、提及、Office 选区、「/」能力。
 * 只认编辑框里仍在的 chip；手打成文本的 marker 不算点名。空列表一律省略，不下发空数组。
 */
import type { SendMessageOptions } from "../../entities/chat/types";
import { capabilitySendOptions } from "../../features/chat/capability-mention/ref/capabilityChip";
import {
  extractMentionNamesFromEditable,
  extractOfficeReferences,
  extractSkillNamesFromEditable,
} from "./chatInput";

type BubbleResendReferences = Pick<
  SendMessageOptions,
  | "explicitSkills"
  | "mentionUsers"
  | "officeReferences"
  | "explicitCapabilities"
  | "explicitPacks"
  | "pluginChips"
>;

function nonEmpty<T>(items: T[]): T[] | undefined {
  return items.length > 0 ? items : undefined;
}

export function bubbleResendReferences(editable: HTMLElement): BubbleResendReferences {
  return {
    explicitSkills: nonEmpty(extractSkillNamesFromEditable(editable)),
    mentionUsers: nonEmpty(extractMentionNamesFromEditable(editable)),
    officeReferences: nonEmpty(extractOfficeReferences(editable)),
    ...capabilitySendOptions(editable),
  };
}
