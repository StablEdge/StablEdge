import { useTranslation } from "react-i18next";
import { AlertTriangle, X } from "../../shared/ui/icons";
import { InlineAlert } from "../../shared/ui/InlineAlert";
import { PAGE_HEADER_SMALL_ICON_SIZE } from "../../shared/ui/pageHeaderStyles";
import { LegacySharedKbNotice } from "./LegacySharedKbNotice";

const KB_ALERT_CLASS = "mx-6 mt-3";

interface KBLocalAlertsProps {
  /** 本地 KB 操作失败的错误文本；`null` 不显示。 */
  localError: string | null;
  /** 被拒收的上传文件说明，每条一行。 */
  rejectedUploads: string[];
  onDismissRejected: () => void;
  /** 检索降级原因码；只在检索进行中传入，`null` 不显示。 */
  searchDegraded: string | null;
}

/**
 * 知识库页「本地」标签下的提示条组：旧共享目录一次性说明、操作失败、上传拒收、检索降级。
 * 各条都复用 shared/ui 的 InlineAlert，按此顺序堆叠在页头下方。
 */
export function KBLocalAlerts({
  localError,
  rejectedUploads,
  onDismissRejected,
  searchDegraded,
}: KBLocalAlertsProps) {
  const { t } = useTranslation("kb");

  /**
   * 降级原因码 → 文案。显式分支而不是拼 `t(\`search.degraded.${code}\`)`：
   * 动态 key 会让 i18n key 一致性检查看不到它们，缺翻译时 i18next 直接把
   * 错误码原样显示给用户。未知码走带 `code` 的兜底文案，至少可诊断。
   */
  const degradedMessage = (code: string) => {
    if (code === "KB_SEMANTIC_UNAVAILABLE") return t("search.degraded.semanticUnavailable");
    if (code === "KB_VECTOR_LEG_FAILED") return t("search.degraded.vectorFailed");
    return t("search.degraded.generic", { code });
  };

  return (
    <>
      <LegacySharedKbNotice className={KB_ALERT_CLASS} />

      {localError && (
        <InlineAlert
          tone="danger"
          role="alert"
          className={KB_ALERT_CLASS}
          icon={<AlertTriangle size={PAGE_HEADER_SMALL_ICON_SIZE} />}
        >
          <div>{t("local.error.title")}</div>
          <div className="mt-0.5 break-all text-fg-muted">{localError}</div>
        </InlineAlert>
      )}

      {rejectedUploads.length > 0 && (
        <InlineAlert
          tone="warning"
          role="status"
          className={KB_ALERT_CLASS}
          icon={<AlertTriangle size={PAGE_HEADER_SMALL_ICON_SIZE} />}
          actions={
            <button
              onClick={onDismissRejected}
              className="rounded p-0.5 text-fg-muted hover:bg-surface-hover"
              title={t("local.upload.dismiss")}
              aria-label={t("local.upload.dismiss")}
            >
              <X size={PAGE_HEADER_SMALL_ICON_SIZE} />
            </button>
          }
        >
          <div>{t("local.upload.rejectedTitle")}</div>
          {rejectedUploads.map((message) => (
            <div key={message} className="mt-0.5 break-all text-fg-muted">
              {message}
            </div>
          ))}
        </InlineAlert>
      )}

      {searchDegraded && (
        <InlineAlert
          tone="warning"
          role="status"
          className={KB_ALERT_CLASS}
          icon={<AlertTriangle size={PAGE_HEADER_SMALL_ICON_SIZE} />}
        >
          {degradedMessage(searchDegraded)}
        </InlineAlert>
      )}
    </>
  );
}
