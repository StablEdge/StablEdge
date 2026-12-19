/**
 * 网格下方的一行提示（稿 9、10）：排序自动扩展了范围、这个操作做不了等，6 秒后自己消失。
 * 挂在网格和底栏之间的 0 高容器里，向上浮在网格上，不挤占布局。
 */
import { X } from "../../../shared/ui/icons";
import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { localizeShortcutText } from "../../../i18n/modKey";
import { ICON_BUTTON_CLASS } from "../../../shared/ui/fieldControlStyles";

export const XLSX_TOOLS_NOTICE_MS = 6000;
export const XLSX_TOOLS_NOTICE_TEST_ID = "xlsx-tools-notice";

export type XlsxToolsNoticeState = {
  /** 每次提示递增，同一句话连发也会重新计时。 */
  id: number;
  tone: "info" | "error";
  key: string;
  params?: Record<string, string | number>;
};

export function XlsxToolsNotice({
  notice,
  onDismiss,
}: {
  notice: XlsxToolsNoticeState | null;
  onDismiss: () => void;
}) {
  const { t } = useTranslation("editor");
  const id = notice?.id;
  // 只在换了一条提示时重新计时；父组件重渲染换了回调不算。
  const dismissRef = useRef(onDismiss);
  useEffect(() => {
    dismissRef.current = onDismiss;
  }, [onDismiss]);
  useEffect(() => {
    if (id === undefined) return undefined;
    const timer = window.setTimeout(() => dismissRef.current(), XLSX_TOOLS_NOTICE_MS);
    return () => window.clearTimeout(timer);
  }, [id]);
  if (!notice) return null;
  return (
    <div className="pointer-events-none relative h-0">
      <div
        role={notice.tone === "error" ? "alert" : "status"}
        data-testid={XLSX_TOOLS_NOTICE_TEST_ID}
        className={`pointer-events-auto absolute bottom-2 left-1/2 flex max-w-[min(36rem,90%)] -translate-x-1/2 items-center gap-2 rounded-lg border border-line bg-surface-overlay px-3 py-1.5 text-caption shadow-lg ${
          notice.tone === "error" ? "text-danger" : "text-fg-secondary"
        }`}
      >
        <span className="min-w-0">{localizeShortcutText(t(notice.key, notice.params))}</span>
        <button
          type="button"
          aria-label={t("office.xlsxTools.notice.dismiss")}
          onClick={onDismiss}
          className={ICON_BUTTON_CLASS}
        >
          <X size={13} />
        </button>
      </div>
    </div>
  );
}
