import { FolderOpen, X } from "../../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { InlineAlert } from "../../../shared/ui/InlineAlert";
import type { LogBundleExport } from "./useLogBundleExport";

const ACTION_BUTTON_CLASS = "inline-flex shrink-0 items-center gap-1 hover:underline";
const ICON_SIZE = 14;

/** 打包日志的结果提示：成功显示保存位置并可在文件管理器中定位；失败显示原因。 */
export function LogBundleSavedNotice({
  bundle,
  className,
}: {
  bundle: LogBundleExport;
  className?: string;
}) {
  const { t } = useTranslation("diagnostics");
  const { state, reveal, dismiss } = bundle;
  const dismissButton = (
    <button
      type="button"
      className={ACTION_BUTTON_CLASS}
      aria-label={t("logBundle.dismiss")}
      onClick={dismiss}
    >
      <X size={ICON_SIZE} aria-hidden />
    </button>
  );

  if (state.status === "failed") {
    return (
      <InlineAlert tone="danger" role="alert" className={className} actions={dismissButton}>
        {t("logBundle.failed", { error: state.error })}
      </InlineAlert>
    );
  }
  if (state.status !== "saved") return null;

  const { path, truncated } = state.result;
  return (
    <InlineAlert
      tone="success"
      aria-live="polite"
      className={className}
      actions={
        <>
          <button type="button" className={ACTION_BUTTON_CLASS} onClick={() => void reveal(path)}>
            <FolderOpen size={ICON_SIZE} aria-hidden />
            {t("logBundle.reveal")}
          </button>
          {dismissButton}
        </>
      }
    >
      <span className="break-all">{t("logBundle.saved", { path })}</span>
      {truncated ? <span className="block text-fg-muted">{t("logBundle.truncated")}</span> : null}
    </InlineAlert>
  );
}
