/**
 * 主壳的两张错误页：本地服务没起来、sidecar 启动失败。从 AppShell 原样挪出（文案、样式不变）。
 * 另有 sidecar 崩溃后自动重启期间的非阻塞提示（主界面不卸载）。
 */
import { useTranslation } from "react-i18next";
import type { useSidecarLifecycle } from "./useSidecarLifecycle";

type SidecarLifecycle = ReturnType<typeof useSidecarLifecycle>["sidecarLifecycle"];

export function ServerErrorView({ onRetry }: { onRetry: () => void }) {
  const { t } = useTranslation("shell");
  return (
    <div className="min-h-screen flex items-center justify-center bg-surface-neutral">
      <div className="flex flex-col items-center gap-4 max-w-xs text-center">
        <div className="w-12 h-12 rounded-full bg-danger-soft flex items-center justify-center">
          <span className="text-danger text-title">!</span>
        </div>
        <p className="text-body text-fg-muted">{t("server.unavailable")}</p>
        <button
          onClick={onRetry}
          className="px-4 py-2 text-body bg-brand-500 text-on-accent rounded-lg hover:bg-brand-600 transition-colors"
        >
          {t("retry")}
        </button>
      </div>
    </div>
  );
}

/** sidecar 崩溃后宿主正在自动重启（`restarting`）时的小提示；其余状态不渲染。 */
export function SidecarRestartingNotice({ lifecycle }: { lifecycle: SidecarLifecycle }) {
  const { t } = useTranslation("shell");
  if (lifecycle.status !== "restarting") return null;
  return (
    <div
      role="status"
      className="fixed bottom-6 left-1/2 z-50 -translate-x-1/2 rounded-lg border border-line bg-surface-elevated px-4 py-2 text-caption text-fg-muted shadow-sm"
    >
      {t("sidecar.starting")}
    </div>
  );
}

export function SidecarFailedView({
  lifecycle,
  restarting,
  onRetry,
}: {
  lifecycle: Extract<SidecarLifecycle, { status: "failed" }>;
  restarting: boolean;
  onRetry: () => void;
}) {
  const { t } = useTranslation("shell");
  return (
    <div className="min-h-screen flex items-center justify-center bg-surface-neutral">
      <div className="flex flex-col items-center gap-4 max-w-md text-center">
        <div className="w-12 h-12 rounded-full bg-danger-soft flex items-center justify-center">
          <span className="text-danger text-title">!</span>
        </div>
        <div className="space-y-2">
          <p className="text-body font-medium text-fg-secondary">{t("sidecar.unavailable")}</p>
          <p className="text-caption text-fg-muted break-words">
            [{lifecycle.code}] {lifecycle.message}
          </p>
        </div>
        <button
          onClick={onRetry}
          disabled={restarting || !lifecycle.retryable}
          className="px-4 py-2 text-body bg-brand-500 text-on-accent rounded-lg hover:bg-brand-600 disabled:opacity-60 disabled:cursor-not-allowed transition-colors"
        >
          {restarting ? t("sidecar.retrying") : t("sidecar.retry")}
        </button>
      </div>
    </div>
  );
}
