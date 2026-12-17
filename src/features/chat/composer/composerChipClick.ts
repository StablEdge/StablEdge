/**
 * 输入框里 chip 的点击分发。主输入、气泡编辑、排队编辑共用这一份（此前主输入与气泡
 * 各写了一遍，行为逐渐分叉）。
 *
 * 和已发气泡一致（UIUX 稿 3b）：单击只是整块选中（× 仍是单击移除），双击才打开——
 * 图片看大图、文件在编辑器打开、文件夹在文件面板定位、引用回跳、技能 / 能力跳能力页。
 */
import type React from "react";
import {
  CODE_REF_ATTR,
  CODE_REF_CLOSE_ATTR,
  CODE_REF_DATA_ATTR,
  FILE_ATTR,
  FILE_CLOSE_ATTR,
  OFFICE_REF_ATTR,
  OFFICE_REF_CLOSE_ATTR,
  OFFICE_REF_DATA_ATTR,
  parseCodeRef,
  parseOfficeRef,
  resolveAbsolutePath,
} from "../../../components/Chat/chatInput";
import { handleContextReferenceChipClick } from "../../../components/Chat/contextReferenceChipClick";
import {
  CONTEXT_REF_CLOSE_ATTR,
  FILE_DIRECTORY_ATTR,
  SKILL_ATTR,
} from "../../../components/Chat/chatInput";
import { parseCapabilityRef } from "../capability-mention/ref/capabilityRef";
import { isPluginRemoved } from "../capability-mention/catalog/capabilitySnapshotStore";
import { CAPABILITY_REF_DATA_ATTR } from "../capability-mention/ref/constants";
import {
  openCapabilityRef,
  openFileChip,
  openSkillChip,
  revealFolderChip,
} from "../chips/chatChipOpeners";
import { openImageLightbox } from "../../../components/Chat/imageLightboxStore";
import { revealCodeReference } from "../../../components/editor/revealCodeReference";
import { revealOfficeReference } from "../../../components/editor/revealOfficeReference";

const IMAGE_FILE_KIND = "image";
const NOOP = () => {};

export interface ComposerChipClickHandlers {
  /** chip 增删后同步编辑区内容。 */
  onMutate: () => void;
  /** 文件 chip 被 × 掉：从附件状态里移除这一项。 */
  onRemoveFile?: (fileId: string) => void;
}

function openImageChip(chip: HTMLElement) {
  const path = chip.getAttribute("data-file-path") || undefined;
  const chipId = chip.getAttribute(FILE_ATTR);
  openImageLightbox({
    path,
    name: chip.getAttribute("data-file-name") || IMAGE_FILE_KIND,
    // 粘贴图片落盘前 path 为空，此时 blob 缩略图就是唯一可预览来源。
    src: path ? undefined : chip.querySelector("img")?.src || undefined,
    // 编辑后可「确定修改」，原位换掉这个 chip 的图。
    origin: chipId ? { kind: "composer", chipId } : undefined,
  });
}

/** 处理一次编辑区单击：只管 × 移除；命中返回 true。 */
export function handleComposerChipClick(
  event: React.MouseEvent<HTMLElement>,
  { onMutate, onRemoveFile }: ComposerChipClickHandlers,
): boolean {
  const target = event.target as HTMLElement;
  const fileCloseId = target.getAttribute?.(FILE_CLOSE_ATTR);
  if (fileCloseId) {
    (target.closest?.(`[${FILE_ATTR}]`) || target.parentElement)?.remove();
    onRemoveFile?.(fileCloseId);
    onMutate();
    return true;
  }
  for (const [closeAttr, chipAttr] of [
    [CODE_REF_CLOSE_ATTR, CODE_REF_ATTR],
    [OFFICE_REF_CLOSE_ATTR, OFFICE_REF_ATTR],
  ] as const) {
    if (target.getAttribute?.(closeAttr)) {
      target.closest?.(`[${chipAttr}]`)?.remove();
      onMutate();
      return true;
    }
  }
  return (
    !!target.getAttribute?.(CONTEXT_REF_CLOSE_ATTR) &&
    handleContextReferenceChipClick(target, onMutate)
  );
}

function openFileLikeChip(fileChip: HTMLElement): void {
  const path = fileChip.getAttribute("data-file-path") ?? "";
  if (fileChip.getAttribute("data-file-kind") === IMAGE_FILE_KIND) openImageChip(fileChip);
  else if (!path) return;
  else if (fileChip.getAttribute(FILE_DIRECTORY_ATTR) === "true") revealFolderChip(path);
  else openFileChip(path);
}

/** 处理一次编辑区双击：打开命中的 chip；命中返回 true（并拦下浏览器的双击选词）。 */
export function handleComposerChipDoubleClick(event: React.MouseEvent<HTMLElement>): boolean {
  const target = event.target as HTMLElement;
  const hit = openComposerChip(target);
  if (hit) {
    event.preventDefault();
    event.stopPropagation();
  }
  return hit;
}

function openComposerChip(target: HTMLElement): boolean {
  const fileChip = target.closest?.(`[${FILE_ATTR}]`) as HTMLElement | null;
  if (fileChip) {
    openFileLikeChip(fileChip);
    return true;
  }
  const skillName = target.closest?.(`[${SKILL_ATTR}]`)?.getAttribute(SKILL_ATTR);
  if (skillName) {
    openSkillChip(skillName);
    return true;
  }
  const capChip = target.closest?.(`[${CAPABILITY_REF_DATA_ATTR}]`);
  if (capChip) {
    const ref = parseCapabilityRef(capChip.getAttribute(CAPABILITY_REF_DATA_ATTR) ?? "");
    // 已卸载的插件不跳。
    if (ref) openCapabilityRef(ref, ref.kind === "plugin" && isPluginRemoved(ref.target));
    return true;
  }
  if (handleContextReferenceChipClick(target, NOOP)) return true;
  const codeChip = target.closest?.(`[${CODE_REF_ATTR}]`);
  if (codeChip) {
    const ref = parseCodeRef(codeChip.getAttribute(CODE_REF_DATA_ATTR) || "");
    if (ref) revealCodeReference(resolveAbsolutePath(ref), ref.startLine, ref.endLine);
    return true;
  }
  const officeChip = target.closest?.(`[${OFFICE_REF_ATTR}]`);
  if (officeChip) {
    const ref = parseOfficeRef(officeChip.getAttribute(OFFICE_REF_DATA_ATTR) || "");
    if (ref) revealOfficeReference(ref);
    return true;
  }
  return false;
}
