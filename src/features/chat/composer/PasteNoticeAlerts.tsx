import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { InlineAlert } from "../../../shared/ui/InlineAlert";
import { usePasteNoticeStore } from "./pasteNotice";

interface PasteNoticeAlertsProps {
  /** 对话 id；新对话草稿用 `NEW_THREAD_DRAFT_KEY`。 */
  pasteKey: string;
  dismissButton: (onClick: () => void) => ReactNode;
}

interface PasteNoticeItem {
  shown: boolean;
  testId: string;
  textKey: string;
  onDismiss: () => void;
}

/**
 * 输入框上方的粘贴提示：超长文本退回直接粘贴、其他应用复制的文件粘不进来（0010）、
 * 图片超时已撤掉、图片没处理完时点了发送。
 */
export function PasteNoticeAlerts({ pasteKey, dismissButton }: PasteNoticeAlertsProps) {
  const { t } = useTranslation("chat");
  const largePasteFailed = usePasteNoticeStore((s) => Boolean(s.failedByThread[pasteKey]));
  const virtualFileFailed = usePasteNoticeStore((s) => Boolean(s.virtualFileByThread[pasteKey]));
  const dismissLargePaste = usePasteNoticeStore((s) => s.dismiss);
  const dismissVirtualFile = usePasteNoticeStore((s) => s.dismissVirtualFile);
  const imageTimedOut = usePasteNoticeStore((s) => Boolean(s.imageTimeoutByThread[pasteKey]));
  const imagePending = usePasteNoticeStore((s) => Boolean(s.imagePendingByThread[pasteKey]));
  const dismissImageTimeout = usePasteNoticeStore((s) => s.dismissImageTimeout);
  const dismissImagePending = usePasteNoticeStore((s) => s.dismissImagePending);
  const items: PasteNoticeItem[] = [
    {
      shown: largePasteFailed,
      testId: "large-paste-fallback",
      textKey: "input.largePasteFallback",
      onDismiss: () => dismissLargePaste(pasteKey),
    },
    {
      shown: virtualFileFailed,
      testId: "virtual-file-paste-unsupported",
      textKey: "input.virtualFilePasteUnsupported",
      onDismiss: () => dismissVirtualFile(pasteKey),
    },
    {
      shown: imageTimedOut,
      testId: "pasted-image-timeout",
      textKey: "input.pastedImageTimeout",
      onDismiss: () => dismissImageTimeout(pasteKey),
    },
    {
      shown: imagePending,
      testId: "image-pending-send-blocked",
      textKey: "input.imagePendingSendBlocked",
      onDismiss: () => dismissImagePending(pasteKey),
    },
  ];
  return (
    <>
      {items
        .filter((item) => item.shown)
        .map((item) => (
          <InlineAlert
            key={item.testId}
            tone="warning"
            role="status"
            data-testid={item.testId}
            className="w-full text-body"
            actions={dismissButton(item.onDismiss)}
          >
            {t(item.textKey)}
          </InlineAlert>
        ))}
    </>
  );
}
