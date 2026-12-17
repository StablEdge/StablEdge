import { useTranslation } from "react-i18next";
import type { AppVersionInfo } from "../../../api/appInfo";
import type { StartupFailure } from "../../../api/diagnostics";
import { Loader2 } from "../../../shared/ui/icons";
import type { ResetState } from "./useStartupFailureActions";

/** 版本带上平台，例如 `0.4.6 (windows-x86_64)`；还没拿到时显示 `-`。 */
export function versionLabel(info: AppVersionInfo | null): string {
  if (!info) return "-";
  return info.platform ? `${info.version} (${info.platform})` : info.version;
}

/** 技术详情：错误码、版本、处理章节、原始 message，给技术支持看。只在用户展开时渲染。 */
export function StartupFailureDetails({
  id,
  failure,
  versionInfo,
}: {
  id: string;
  failure: StartupFailure;
  versionInfo: AppVersionInfo | null;
}) {
  const { t } = useTranslation("diagnostics");
  const rows: readonly [string, string][] = [
    [t("startup.details.code"), failure.code],
    [t("startup.details.version"), versionLabel(versionInfo)],
    [t("startup.details.playbook"), failure.playbook_section ?? "-"],
    [t("startup.details.message"), failure.message],
  ];

  return (
    <div id={id} className="mt-1 max-w-xl rounded-chat-block bg-chat-block px-4 py-3.5">
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-caption leading-relaxed">
        {rows.map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="text-fg-muted">{label}</dt>
            <dd className="whitespace-pre-wrap break-words font-mono text-fg-secondary">{value}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-3 border-t border-chat-divider pt-2.5 text-caption text-fg-subtle">
        {t("startup.details.dataDirNote")}
      </p>
    </div>
  );
}

/**
 * 「只重置界面偏好」的就地确认与结果：说明只是改名备份、不删任何文件；
 * 成功后显示备份路径，页面随即重启应用。
 */
export function StartupResetPanel({
  state,
  onConfirm,
  onCancel,
}: {
  state: ResetState;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation("diagnostics");

  if (state.phase === "done") {
    return (
      <p role="status" className="max-w-xl text-caption text-success">
        {t("startup.reset.done", { path: state.backupPath })}
      </p>
    );
  }
  if (state.phase === "failed") {
    return (
      <p role="alert" className="max-w-xl text-caption text-danger">
        {t("startup.action.resetUiPrefsFailed", { error: state.error })}
      </p>
    );
  }
  if (state.phase === "idle") return null;

  const busy = state.phase === "busy";
  return (
    <section
      aria-labelledby="startup-reset-title"
      className="max-w-xl rounded-chat-block bg-chat-block px-4 py-3.5"
    >
      <h3 id="startup-reset-title" className="text-body font-semibold text-fg">
        {t("startup.reset.confirmTitle")}
      </h3>
      <p className="mt-1 text-caption leading-relaxed text-fg-muted">
        {t("startup.reset.confirmBody")}
      </p>
      <div className="mt-3 flex justify-end gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={onCancel}
          className="inline-flex h-8 items-center rounded-lg px-3 text-body text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg disabled:cursor-not-allowed disabled:opacity-60"
        >
          {t("startup.reset.cancel")}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={onConfirm}
          className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-brand px-3 text-body font-medium text-on-accent transition-colors hover:bg-brand-hover disabled:cursor-not-allowed disabled:opacity-60"
        >
          {busy ? <Loader2 size={14} className="animate-spin" /> : null}
          {busy ? t("startup.reset.resetting") : t("startup.reset.confirm")}
        </button>
      </div>
    </section>
  );
}
