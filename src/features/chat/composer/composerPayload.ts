/**
 * 从编辑区读出一条消息的全部结构化字段（正文 marker + 技能 / 提及 / 引用 / 图片）。
 *
 * 排队消息在编辑后必须整体重算这些字段：只换正文时，删掉的图片 chip 仍会随消息发出，
 * 新加的引用又不会生效。
 */
import {
  FILE_ATTR,
  FILE_DIRECTORY_ATTR,
  extractCodeReferences,
  extractMentionNamesFromEditable,
  extractOfficeReferences,
  extractSkillNamesFromEditable,
  serializeEditable,
} from "../../../components/Chat/chatInput";
import { isImageFile } from "../../../components/Chat/fileKindUtils";
import { imageMediaTypeOfName } from "../../../components/Chat/modelImageMedia";
import type { QueuedSendOptions } from "../../../stores/queuedMessageStore";
import {
  capHtmlAnnotationShots,
  htmlAnnotationsIn,
  withHtmlAnnotationImages,
} from "../../editor/html-annotations/chatMarkers";
import { extractCapabilityRefsFromEditable } from "../capability-mention/ref/capabilityChip";
import { capabilityWire } from "../capability-mention/ref/capabilityRef";
import { extractPackRefsFromEditable } from "../power-pack/ref/packChip";
import { pluginChipSendOptions } from "../plugin-chip/pluginChipDom";

type PayloadFields = Pick<
  QueuedSendOptions,
  | "explicitSkills"
  | "mentionUsers"
  | "codeReferences"
  | "officeReferences"
  | "imageAttachments"
  | "explicitCapabilities"
  | "explicitPacks"
  | "pluginChips"
>;

export interface ComposerPayload extends PayloadFields {
  text: string;
}

const orUndefined = <T>(items: T[]): T[] | undefined => (items.length > 0 ? items : undefined);

function imageAttachmentsOf(el: HTMLElement) {
  return Array.from(el.querySelectorAll(`[${FILE_ATTR}]`)).flatMap((chip) => {
    const name = chip.getAttribute("data-file-name") || "";
    const path = chip.getAttribute("data-file-path") || "";
    if (!path || chip.hasAttribute(FILE_DIRECTORY_ATTR) || !isImageFile(name)) return [];
    return [{ path, name, mime_type: imageMediaTypeOfName(name) }];
  });
}

export function readComposerPayload(el: HTMLElement): ComposerPayload {
  // 注释截图按字节额度截断（同步，用截图时记下的字节数），必须在序列化前。
  capHtmlAnnotationShots(el);
  const explicitCapabilities = capabilityWire(extractCapabilityRefsFromEditable(el));
  return {
    text: serializeEditable(el).trim(),
    explicitSkills: orUndefined(extractSkillNamesFromEditable(el)),
    mentionUsers: orUndefined(extractMentionNamesFromEditable(el)),
    codeReferences: orUndefined(extractCodeReferences(el)),
    officeReferences: orUndefined(extractOfficeReferences(el)),
    explicitCapabilities,
    explicitPacks: orUndefined(extractPackRefsFromEditable(el)),
    pluginChips: undefined,
    ...pluginChipSendOptions(el, explicitCapabilities),
    imageAttachments: orUndefined(
      withHtmlAnnotationImages(imageAttachmentsOf(el), htmlAnnotationsIn(el)),
    ),
  };
}

/**
 * 附件以编辑区里仍在的 chip 为准：键盘删除、Ctrl+Z 撤销粘贴都只动 DOM chip，不经过附件状态，
 * 已经不在的附件不能再随消息发出。
 */
export function liveAttachedFiles<T extends { id: string }>(el: HTMLElement, files: T[]): T[] {
  const ids = new Set(
    Array.from(el.querySelectorAll(`[${FILE_ATTR}]`), (chip) => chip.getAttribute(FILE_ATTR)),
  );
  return files.filter((file) => ids.has(file.id));
}

/** 编辑区里是否还有未落盘的粘贴图片（chip 有了但路径还空）。 */
export function hasPendingImage(el: HTMLElement): boolean {
  return Array.from(el.querySelectorAll(`[${FILE_ATTR}]`)).some(
    (chip) =>
      !chip.getAttribute("data-file-path") &&
      isImageFile(chip.getAttribute("data-file-name") || ""),
  );
}
