/**
 * 主输入框接截图：登记成本窗口的收图目标（结果落盘后在光标处放图片 chip），按设置自动发送，
 * 并给工具条提供截图按钮。只有主输入框（`general`、非只读）启用；非 Windows 不显示按钮。
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type React from "react";
import { createFileChip, type AttachedFile } from "../../../components/Chat/chatInput";
import { logger } from "../../../platform/log";
import { isScreenshotSupported } from "../../../platform/screenshot";
import { pasteChipAtCaret } from "../composer/pasteUndo";
import { SCREENSHOT_AUTO_SEND_TIMEOUT_MS, SCREENSHOT_I18N } from "./constants";
import { saveScreenshotAttachment } from "./saveScreenshotAttachment";
import {
  flushScreenshotInbox,
  registerScreenshotTarget,
  type IncomingScreenshot,
} from "./screenshotInbox";
import { notifyScreenshotFailed } from "./screenshotNotices";
import { ScreenshotChip } from "./ScreenshotChip";

export interface ComposerScreenshotOptions {
  /** 由输入框决定：主输入框、非只读才启用；非 Windows 另外关掉。 */
  enabled: boolean;
  composer: {
    threadId: string | null | undefined;
    editableRef: React.RefObject<HTMLDivElement | null>;
    syncFromDom: () => void;
    canSend: boolean;
    /** 主输入框的发送（运行中走排队）。 */
    send: () => void;
  };
  attachments: {
    attachedFiles: AttachedFile[];
    setAttachedFiles: React.Dispatch<React.SetStateAction<AttachedFile[]>>;
    /** 含粘贴图片未落盘的计数，与发送按钮同一口径。 */
    isCopyingFiles: boolean;
  };
}

interface ArmedSend {
  fileId: string;
  armedAt: number;
}

export type ScreenshotControl = (compact: boolean) => ReactNode;

function isShown(el: HTMLElement | null): boolean {
  return Boolean(el?.isConnected && el.getClientRects().length > 0);
}

export function useComposerScreenshot(
  input: ComposerScreenshotOptions,
): ScreenshotControl | undefined {
  const enabled = input.enabled && isScreenshotSupported();
  const options = { ...input.composer, ...input.attachments };
  const latest = useRef(options);
  latest.current = options;
  const [armed, setArmed] = useState<ArmedSend | null>(null);
  const { editableRef } = options;

  useEffect(() => {
    if (!enabled) return;
    const el = editableRef.current;
    let lastFocusAt = 0;
    const onFocus = () => {
      lastFocusAt = Date.now();
      flushScreenshotInbox();
    };
    const deliver = async (shot: IncomingScreenshot) => {
      const { threadId, setAttachedFiles, syncFromDom } = latest.current;
      try {
        const file = await saveScreenshotAttachment(shot.bytes, threadId);
        const target = editableRef.current;
        setAttachedFiles((prev) => [...prev, file]);
        // 进撤销栈：Ctrl+Z 能撤掉这张图（与粘贴图片一致）。
        if (target) pasteChipAtCaret(target, createFileChip(file));
        syncFromDom();
        target?.focus();
        if (shot.autoSend) setArmed({ fileId: file.id, armedAt: Date.now() });
      } catch (error: unknown) {
        logger.error("[screenshot] save attachment failed", { error: String(error) });
        notifyScreenshotFailed(null, SCREENSHOT_I18N.SAVE_FAILED);
      }
    };
    el?.addEventListener("focusin", onFocus);
    const unregister = registerScreenshotTarget({
      isAvailable: () => isShown(editableRef.current),
      lastFocusAt: () => lastFocusAt,
      deliver: (shot) => void deliver(shot),
    });
    return () => {
      el?.removeEventListener("focusin", onFocus);
      unregister();
    };
  }, [enabled, editableRef]);

  // 自动发送：等这张图在附件里有了路径、没有别的附件还在落盘，再按一次发送（运行中按现有语义排队）。
  // 用户在此之前把图删掉（撤销）就作罢；发送被挡住（canSend 为 false）时只留在输入框里。
  const { attachedFiles, isCopyingFiles, canSend } = options;
  useEffect(() => {
    if (!armed) return;
    if (Date.now() - armed.armedAt > SCREENSHOT_AUTO_SEND_TIMEOUT_MS) {
      setArmed(null);
      return;
    }
    const ready = attachedFiles.some((file) => file.id === armed.fileId && file.path);
    if (!ready || isCopyingFiles) return;
    setArmed(null);
    if (canSend) latest.current.send();
  }, [armed, attachedFiles, isCopyingFiles, canSend]);

  const control = useCallback<ScreenshotControl>(
    (compact) => <ScreenshotChip compact={compact} />,
    [],
  );
  return enabled ? control : undefined;
}
