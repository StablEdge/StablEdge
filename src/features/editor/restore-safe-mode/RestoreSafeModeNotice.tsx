import { AlertTriangle, X } from "../../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { useEditorStore } from "../../../stores/editorStore";
import { InlineAlert } from "../../../shared/ui/InlineAlert";

const NOTICE_ICON_SIZE = 14;

/**
 * 安全模式提示条：上次启动在恢复编辑器标签时意外退出，本次文件标签都不自动加载。
 * 只提示一次，关闭后不再出现（各标签仍保留手动「加载」入口）。
 */
export function RestoreSafeModeNotice() {
  const { t } = useTranslation("editor");
  const visible = useEditorStore((s) => s.restoreSafeMode);
  const dismiss = useEditorStore((s) => s.dismissRestoreSafeMode);
  if (!visible) return null;
  return (
    <InlineAlert
      tone="warning"
      role="status"
      className="mx-2 mt-2"
      icon={<AlertTriangle size={NOTICE_ICON_SIZE} />}
      actions={
        <button
          type="button"
          onClick={dismiss}
          className="rounded p-0.5 text-fg-muted hover:bg-surface-hover"
          title={t("file.restoreSafeModeDismiss")}
          aria-label={t("file.restoreSafeModeDismiss")}
        >
          <X size={NOTICE_ICON_SIZE} />
        </button>
      }
    >
      {t("file.restoreSafeModeNotice")}
    </InlineAlert>
  );
}
