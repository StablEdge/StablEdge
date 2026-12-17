/**
 * 把本输入框登记成图片 chip 的原位替换目标（见 `platform/composerImageTargets`）：
 * 查看器从这里打开图片、编辑后点「确定修改」，chip 换成改好的图，附件状态和草稿一起更新。
 */
import { useEffect, useRef } from "react";
import type React from "react";
import {
  FILE_ATTR,
  updateImageFileChip,
  type AttachedFile,
} from "../../../components/Chat/chatInput";
import { registerComposerImageTarget } from "../../../platform/composerImageTargets";
import { COMPOSER_DRAFT_FLUSH_EVENT } from "../draft/constants";

interface UseComposerImageTargetOptions {
  threadId?: string | null;
  editableRef: React.RefObject<HTMLDivElement | null>;
  syncFromDom: () => unknown;
  setAttachedFiles: React.Dispatch<React.SetStateAction<AttachedFile[]>>;
}

/** chip id 可能含 CSS 选择器里的特殊字符，逐个比对而不拼选择器。 */
export function fileChipOf(el: HTMLElement | null, chipId: string): HTMLElement | null {
  if (!el) return null;
  for (const chip of el.querySelectorAll<HTMLElement>(`[${FILE_ATTR}]`)) {
    if (chip.getAttribute(FILE_ATTR) === chipId) return chip;
  }
  return null;
}

export function useComposerImageTarget({
  threadId,
  editableRef,
  syncFromDom,
  setAttachedFiles,
}: UseComposerImageTargetOptions): void {
  const latest = useRef({ threadId, syncFromDom, setAttachedFiles });
  useEffect(() => {
    latest.current = { threadId, syncFromDom, setAttachedFiles };
  }, [threadId, syncFromDom, setAttachedFiles]);

  useEffect(
    () =>
      registerComposerImageTarget({
        threadId: () => latest.current.threadId ?? null,
        owns: (chipId) => !!fileChipOf(editableRef.current, chipId),
        replace: (chipId, next) => {
          const chip = fileChipOf(editableRef.current, chipId);
          if (!chip) return;
          updateImageFileChip(chip, next);
          latest.current.setAttachedFiles((prev) =>
            prev.map((file) => (file.id === chipId ? { ...file, ...next } : file)),
          );
          // 草稿按编辑区内容存：立即落盘，退出重开后看到的也是改过的图。
          latest.current.syncFromDom();
          window.dispatchEvent(new Event(COMPOSER_DRAFT_FLUSH_EVENT));
        },
      }),
    [editableRef],
  );
}
