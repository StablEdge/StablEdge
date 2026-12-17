/**
 * 粘贴产生的附件：截图 / 网页图片等位图，以及超过阈值的大段文本。
 * 两者都先在光标处放一个没有路径的占位 chip、计入 pending（未完成前不能发送），
 * 落盘（`CHAT_ATTACHMENT_SAVE_PASTE`）完成后换成真实 id 与路径。
 */
import { useCallback } from "react";
import type React from "react";
import { requireAccountScopeToken } from "../../../platform/accountScope";
import { CMD } from "../../../platform/commands";
import { invokeCmd } from "../../../platform/invoke";
import { logger } from "../../../platform/log";
import { createFileChip, FILE_ATTR, type AttachedFile } from "../../../components/Chat/chatInput";
import { utf8Base64 } from "../../../stores/chatActions/longTextOffload";
import { COMPOSER_DRAFT_FLUSH_EVENT, NEW_THREAD_DRAFT_KEY } from "../draft/constants";
import {
  PASTED_IMAGE_TIMEOUT_MS,
  PASTED_TEXT_FILE_EXT,
  PASTED_TEXT_FILE_PREFIX,
} from "./constants";
import { startPasteDeadline } from "./pasteDeadline";
import { usePasteNoticeStore } from "./pasteNotice";
import { pasteChipAtCaret } from "./pasteUndo";

const FILE_PATH_ATTR = "data-file-path";
const PASTED_IMAGE_FALLBACK_EXT = ".png";
const PASTED_IMAGE_FALLBACK_PREFIX = "paste-";

export function genFileId(): string {
  return `file-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

interface PastedAttachmentOptions {
  threadId: string | null | undefined;
  editableRef: React.RefObject<HTMLDivElement | null>;
  syncFromDom: () => void;
  setAttachedFiles: React.Dispatch<React.SetStateAction<AttachedFile[]>>;
  setPendingPasteCount: React.Dispatch<React.SetStateAction<number>>;
}

interface StagedChip {
  tempId: string;
  chip: () => Element | null | undefined;
  settle: () => void;
  commit: (res: { id: string; stored_path: string }) => void;
  drop: () => void;
}

/** 放占位 chip、计数 +1；返回落盘成功 / 失败 / 结束时各自要做的事。 */
function stagePlaceholder(
  options: PastedAttachmentOptions,
  af: Omit<AttachedFile, "id" | "path">,
): StagedChip {
  const { editableRef, setAttachedFiles, setPendingPasteCount } = options;
  const el = editableRef.current;
  const tempId = genFileId();
  const placeholder: AttachedFile = { ...af, id: tempId, path: "" };
  setAttachedFiles((prev) => [...prev, placeholder]);
  // 进撤销栈（0070）：Ctrl+Z 移除占位 chip，发送时按仍在的 chip 计附件。
  const pasted = el ? pasteChipAtCaret(el, createFileChip(placeholder)) : null;
  setPendingPasteCount((n) => n + 1);
  // 撤销后 chip 不在编辑区里，落盘结果仍写在这个节点上：重做放回的就是它。
  const chip = () =>
    pasted?.isConnected ? pasted : (el?.querySelector(`[${FILE_ATTR}="${tempId}"]`) ?? pasted);
  return {
    tempId,
    chip,
    settle: () => setPendingPasteCount((n) => Math.max(0, n - 1)),
    commit: (res) => {
      setAttachedFiles((prev) =>
        prev.map((a) => (a.id === tempId ? { ...a, id: res.id, path: res.stored_path } : a)),
      );
      const chipEl = chip();
      chipEl?.setAttribute(FILE_ATTR, res.id);
      chipEl?.setAttribute(FILE_PATH_ATTR, res.stored_path);
      // 草稿按 rawText 存：不同步的话草稿里仍是无路径占位，恢复时这个 chip 会被当成失效删掉。
      // 路径到手就立即落盘（Q-286-3），不等防抖：这时退出，重开后图还在。
      if (!chipEl) return;
      options.syncFromDom();
      window.dispatchEvent(new Event(COMPOSER_DRAFT_FLUSH_EVENT));
    },
    drop: () => setAttachedFiles((prev) => prev.filter((a) => a.id !== tempId)),
  };
}

function saveAttachment(threadId: string | null | undefined, base64Data: string, fileName: string) {
  return invokeCmd(CMD.CHAT_ATTACHMENT_SAVE_PASTE, {
    base64Data,
    fileName,
    threadId: threadId || "",
    scopeToken: requireAccountScopeToken(),
  });
}

function readBase64(f: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () =>
      resolve((typeof reader.result === "string" ? reader.result : "").split(",")[1] || "");
    reader.onerror = () => reject(new Error("Failed to read pasted image"));
    reader.readAsDataURL(f);
  });
}

/**
 * 位图粘贴：占位 chip 同步放出；编码落盘失败时连同 chip 一起丢弃，不留空图片。
 * `proceed` 解析为 false（Host 发现剪贴板其实是文件列表，改走拖入流程）时静默撤掉占位。
 * 编码与 `proceed` 超过 `PASTED_IMAGE_TIMEOUT_MS` 没结束：撤掉占位并提示重新粘贴，迟到的结果丢弃
 * （否则这张图一直算未落盘，发送被挡住又没有任何反馈）。
 */
export function usePasteImages(options: PastedAttachmentOptions) {
  const { threadId, editableRef, syncFromDom, setAttachedFiles, setPendingPasteCount } = options;
  return useCallback(
    (imageFiles: File[], proceed: Promise<boolean> = Promise.resolve(true)) => {
      const opts = { threadId, editableRef, syncFromDom, setAttachedFiles, setPendingPasteCount };
      for (const f of imageFiles) {
        const name =
          f.name || `${PASTED_IMAGE_FALLBACK_PREFIX}${Date.now()}${PASTED_IMAGE_FALLBACK_EXT}`;
        const thumbUrl = URL.createObjectURL(f);
        const staged = stagePlaceholder(opts, { name, size: f.size, thumbnailUrl: thumbUrl });
        const discard = () => {
          staged.drop();
          staged.chip()?.remove();
          URL.revokeObjectURL(thumbUrl);
          syncFromDom();
        };
        const noticeKey = threadId || NEW_THREAD_DRAFT_KEY;
        const finish = () => {
          staged.settle();
          usePasteNoticeStore.getState().dismissImagePending(noticeKey);
        };
        const deadline = startPasteDeadline(PASTED_IMAGE_TIMEOUT_MS, () => {
          logger.warn(
            `[paste] 图片超过 ${PASTED_IMAGE_TIMEOUT_MS} ms 未处理完，已撤掉占位 thread=${noticeKey} size=${f.size}`,
          );
          discard();
          finish();
          usePasteNoticeStore.getState().reportImageTimeout(noticeKey);
        });
        void (async () => {
          try {
            const [b64, go] = await Promise.all([readBase64(f), proceed]);
            // 已超时：占位与计数都已处理过，不再落盘。
            if (!deadline.settle()) return;
            if (!go) return discard();
            if (!b64) throw new Error("pasted image encoded to empty base64");
            staged.commit(await saveAttachment(threadId, b64, name));
          } catch (err) {
            if (!deadline.settle()) return;
            logger.error("Failed to save pasted image:", err);
            discard();
          } finally {
            if (deadline.settle()) finish();
          }
        })();
      }
      syncFromDom();
    },
    [editableRef, setAttachedFiles, setPendingPasteCount, syncFromDom, threadId],
  );
}

/**
 * 大段文本粘贴：存成 txt 附件。失败时把占位 chip 原地换成一个文本节点（不走原生 insertText），
 * 并在输入框上方提示已改为直接粘贴。
 */
export function usePasteLargeText(options: PastedAttachmentOptions) {
  const { threadId, editableRef, syncFromDom, setAttachedFiles, setPendingPasteCount } = options;
  const reportFailure = usePasteNoticeStore((s) => s.report);
  return useCallback(
    (text: string) => {
      const opts = { threadId, editableRef, syncFromDom, setAttachedFiles, setPendingPasteCount };
      const name = `${PASTED_TEXT_FILE_PREFIX}${Date.now()}${PASTED_TEXT_FILE_EXT}`;
      const base64 = utf8Base64(text);
      const staged = stagePlaceholder(opts, { name, size: new Blob([text]).size });
      syncFromDom();
      void saveAttachment(threadId, base64, name)
        .then(staged.commit)
        .catch((err: unknown) => {
          logger.error("Failed to save pasted text, falling back to inline text:", err);
          staged.drop();
          const chipEl = staged.chip();
          const textNode = document.createTextNode(text);
          // 占位 chip 已被 Ctrl+Z 撤掉（不在编辑区里）时不再把文字塞回去。
          if (chipEl?.isConnected) chipEl.replaceWith(textNode);
          else if (!chipEl) editableRef.current?.append(textNode);
          syncFromDom();
          reportFailure(threadId || NEW_THREAD_DRAFT_KEY);
        })
        .finally(staged.settle);
    },
    [editableRef, reportFailure, setAttachedFiles, setPendingPasteCount, syncFromDom, threadId],
  );
}
