import {
  SKILL_ATTR,
  MENTION_ATTR,
  MENTION_UUID_ATTR,
  FILE_ATTR,
  FILE_DIRECTORY_ATTR,
  CODE_REF_ATTR,
  CODE_REF_DATA_ATTR,
  OFFICE_REF_ATTR,
  OFFICE_REF_DATA_ATTR,
} from "./serializeEditable";
import { serializeCodeRef, formatLineRange } from "./codeReference";
import { serializeOfficeRef } from "./officeReference";
import { SKILL_TRIGGER_CHAR } from "./skillToken";
import {
  CHIP_BASE_CLASS,
  CHIP_CLOSE_CLASS,
  CHIP_EDITABLE_CLASS,
  CHIP_IMAGE_CLASS,
  CHIP_IMAGE_CLOSE_CLASS,
  CHIP_IMAGE_THUMB_CLASS,
  CHIP_LABEL_CLASS,
  CHIP_MENTION_CLASS,
  CHIP_META_CLASS,
  CHIP_SKILL_CLASS,
} from "./chatInputClasses";
import type { CodeReference, OfficeReference } from "../../../entities/chat";
import { getFileIconSvgHtml } from "../../fileIcons/fileIconResolver";
import { resolveFileKind } from "../fileKindUtils";
import { coloredFileChipStyle } from "../fileChipStyles";
import { FOLDER_OPEN_OUTLINED_SVG_HTML } from "../constants";
import { insertChipAtCaret } from "./caretInsert";

export {
  SKILL_ATTR,
  MENTION_ATTR,
  MENTION_UUID_ATTR,
  FILE_ATTR,
  FILE_DIRECTORY_ATTR,
  CODE_REF_ATTR,
  CODE_REF_DATA_ATTR,
  OFFICE_REF_ATTR,
  OFFICE_REF_DATA_ATTR,
};

/** 引用 chip 关闭按钮标识属性。 */
export const CODE_REF_CLOSE_ATTR = "data-coderef-close";
/** 文件 chip 关闭按钮标识属性，值为文件 id。 */
export const FILE_CLOSE_ATTR = "data-file-close";
export const OFFICE_REF_CLOSE_ATTR = "data-office-ref-close";

export interface AttachedFile {
  id: string;
  name: string;
  size: number;
  path: string;
  thumbnailUrl?: string;
  isDirectory?: boolean;
  /** 随插件包裹放入的附件：所属包裹的 key，删掉包裹时一并删掉（`plugin-chip/pluginChipAttachments`）。 */
  ownerChipKey?: string;
}

/**
 * 追加附件时跳过已在列表里的同一个文件。撤回回填（composerFill）与插件包裹附件
 * （plugin-chip/pluginChipAttachments）共用，放在附件类型旁，两边都不必互相引用。
 */
export function mergeAttachedFiles(current: AttachedFile[], added: AttachedFile[]): AttachedFile[] {
  const fresh = added.filter((file) => !current.some((existing) => existing.id === file.id));
  return fresh.length > 0 ? [...current, ...fresh] : current;
}

export function createSkillChip(name: string): HTMLSpanElement {
  const chip = document.createElement("span");
  chip.setAttribute(SKILL_ATTR, name);
  chip.contentEditable = "false";
  chip.className = `${CHIP_SKILL_CLASS} ${CHIP_EDITABLE_CLASS}`;
  chip.innerHTML = `<span class="text-micro font-bold">${SKILL_TRIGGER_CHAR}</span>${name}`;
  return chip;
}

/**
 * 在输入框光标处插入技能 chip（光标不在输入框内时追加到末尾），chip 后补一个空格并把光标放过去。
 * 返回插入后的空格节点，供调用方定位光标。
 */
export function insertSkillChipAtCaret(el: HTMLElement, name: string): Text {
  return insertChipAtCaret(el, createSkillChip(name));
}

/**
 * `userUuid` 可选：从候选菜单插入时带上；旧草稿 / 历史按用户名回填时没有，
 * 此时不写 `data-mention-uuid`，其余行为不变。显示名走 textContent，不拼 HTML。
 */
export function createMentionChip(
  username: string,
  displayName: string,
  userUuid?: string,
): HTMLSpanElement {
  const chip = document.createElement("span");
  chip.setAttribute(MENTION_ATTR, username);
  if (userUuid) chip.setAttribute(MENTION_UUID_ATTR, userUuid);
  chip.contentEditable = "false";
  chip.className = `${CHIP_MENTION_CLASS} ${CHIP_EDITABLE_CLASS}`;
  const sigil = document.createElement("span");
  sigil.className = "text-micro font-bold";
  sigil.textContent = "@";
  chip.append(sigil, document.createTextNode(displayName));
  return chip;
}

function appendFileCloseBadge(chip: HTMLElement, fileId: string, className: string): void {
  const closeEl = document.createElement("span");
  closeEl.className = className;
  closeEl.setAttribute(FILE_CLOSE_ATTR, fileId);
  closeEl.innerHTML = "&times;";
  chip.appendChild(closeEl);
}

export function createFileChip(file: AttachedFile): HTMLSpanElement {
  const kind = resolveFileKind(file.name);
  const chip = document.createElement("span");
  chip.setAttribute(FILE_ATTR, file.id);
  chip.setAttribute("data-file-name", file.name);
  chip.setAttribute("data-file-path", file.path);
  chip.setAttribute("data-file-kind", kind);
  if (file.isDirectory) chip.setAttribute(FILE_DIRECTORY_ATTR, "true");
  chip.contentEditable = "false";
  chip.title = file.name;

  // 图片只留缩略图本身，删除入口收成右上角角标。
  if (file.thumbnailUrl) {
    chip.className = `${CHIP_IMAGE_CLASS} ${CHIP_EDITABLE_CLASS}`;
    const thumb = document.createElement("img");
    // 4K 截图的 blob: 原图解码不占主线程。
    thumb.decoding = "async";
    thumb.src = file.thumbnailUrl;
    thumb.alt = file.name;
    thumb.className = CHIP_IMAGE_THUMB_CLASS;
    thumb.draggable = false;
    chip.appendChild(thumb);
    appendFileCloseBadge(chip, file.id, CHIP_IMAGE_CLOSE_CLASS);
    return chip;
  }

  chip.className = `${CHIP_BASE_CLASS} ${CHIP_EDITABLE_CLASS}`;
  Object.assign(chip.style, coloredFileChipStyle(file.name, { isDirectory: file.isDirectory }));
  const iconWrap = document.createElement("span");
  iconWrap.className = "inline-flex shrink-0 items-center justify-center";
  iconWrap.innerHTML = file.isDirectory
    ? FOLDER_OPEN_OUTLINED_SVG_HTML
    : (getFileIconSvgHtml(file.name) ?? "");
  chip.appendChild(iconWrap);

  const nameEl = document.createElement("span");
  nameEl.className = CHIP_LABEL_CLASS;
  nameEl.textContent = file.name;
  chip.appendChild(nameEl);
  appendFileCloseBadge(chip, file.id, CHIP_CLOSE_CLASS);

  return chip;
}

/**
 * 图片 chip 原位换图（查看器「确定修改」）：id、位置和删除角标不变，换文件名、路径和缩略图。
 * 和 {@link createFileChip} 写的是同一组属性，改那边时两处一起改。
 */
export function updateImageFileChip(
  chip: HTMLElement,
  file: Pick<AttachedFile, "name" | "path" | "thumbnailUrl">,
): void {
  chip.setAttribute("data-file-name", file.name);
  chip.setAttribute("data-file-path", file.path);
  chip.setAttribute("data-file-kind", resolveFileKind(file.name));
  chip.title = file.name;
  const thumb = chip.querySelector("img");
  if (!thumb) return;
  if (file.thumbnailUrl) thumb.src = file.thumbnailUrl;
  thumb.alt = file.name;
}

/**
 * 结构化引用 chip：复用文件 chip 视觉（文件图标 + 文件名 + 关闭），额外追加一段
 * 行范围标识（`L12` / `L12-L28`），点击可回跳到编辑器对应行。
 */
export function createCodeReferenceChip(ref: CodeReference): HTMLSpanElement {
  const chip = document.createElement("span");
  chip.setAttribute(CODE_REF_ATTR, ref.id);
  chip.setAttribute(CODE_REF_DATA_ATTR, serializeCodeRef(ref));
  chip.contentEditable = "false";
  chip.className = `${CHIP_BASE_CLASS} ${CHIP_EDITABLE_CLASS}`;
  Object.assign(chip.style, coloredFileChipStyle(ref.fileName));
  chip.title = `${ref.path} (${formatLineRange(ref.startLine, ref.endLine)})`;

  const iconWrap = document.createElement("span");
  iconWrap.className = "inline-flex shrink-0 items-center justify-center pointer-events-none";
  iconWrap.innerHTML = getFileIconSvgHtml(ref.fileName) ?? "";
  chip.appendChild(iconWrap);

  const nameEl = document.createElement("span");
  nameEl.className = `${CHIP_LABEL_CLASS} pointer-events-none`;
  nameEl.textContent = ref.fileName;
  chip.appendChild(nameEl);

  const rangeEl = document.createElement("span");
  rangeEl.className = `${CHIP_META_CLASS} pointer-events-none`;
  rangeEl.textContent = formatLineRange(ref.startLine, ref.endLine);
  chip.appendChild(rangeEl);

  const closeEl = document.createElement("span");
  closeEl.className = CHIP_CLOSE_CLASS;
  closeEl.setAttribute(CODE_REF_CLOSE_ATTR, ref.id);
  closeEl.innerHTML = "&times;";
  chip.appendChild(closeEl);

  return chip;
}

export function createOfficeReferenceChip(ref: OfficeReference): HTMLSpanElement {
  const chip = document.createElement("span");
  chip.setAttribute(OFFICE_REF_ATTR, ref.id);
  chip.setAttribute(OFFICE_REF_DATA_ATTR, serializeOfficeRef(ref));
  chip.contentEditable = "false";
  chip.className = `${CHIP_BASE_CLASS} ${CHIP_EDITABLE_CLASS}`;
  Object.assign(chip.style, coloredFileChipStyle(ref.fileName));
  chip.title = `${ref.path} (${ref.label})`;

  const iconWrap = document.createElement("span");
  iconWrap.className = "inline-flex shrink-0 items-center justify-center pointer-events-none";
  iconWrap.innerHTML = getFileIconSvgHtml(ref.fileName) ?? "";
  chip.appendChild(iconWrap);

  const nameEl = document.createElement("span");
  nameEl.className = `${CHIP_LABEL_CLASS} pointer-events-none`;
  nameEl.textContent = ref.fileName;
  chip.appendChild(nameEl);

  const rangeEl = document.createElement("span");
  rangeEl.className = `${CHIP_META_CLASS} pointer-events-none`;
  rangeEl.textContent = ref.label;
  chip.appendChild(rangeEl);

  const closeEl = document.createElement("span");
  closeEl.className = CHIP_CLOSE_CLASS;
  closeEl.setAttribute(OFFICE_REF_CLOSE_ATTR, ref.id);
  closeEl.innerHTML = "&times;";
  chip.appendChild(closeEl);

  return chip;
}
