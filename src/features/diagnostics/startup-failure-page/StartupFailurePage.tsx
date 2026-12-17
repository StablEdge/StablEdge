import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import type { StartupFailure } from "../../../api/diagnostics";
import { CustomTitlebar } from "../../../components/chrome/CustomTitlebar";
import {
  Archive,
  Check,
  ChevronDown,
  Copy,
  Eraser,
  Loader2,
  LogOut,
  RotateCcw,
} from "../../../shared/ui/icons";
import { startupBrand } from "./brand";
import { StartupFailureAside } from "./StartupFailureAside";
import { StartupFailureDetails, StartupResetPanel } from "./StartupFailurePanels";
import { STARTUP_FAILURE_COPY, STARTUP_TONE_CLASS, startupFailureKind } from "./startupFailureCopy";
import { useStartupFailureActions } from "./useStartupFailureActions";

const GHOST_BUTTON =
  "inline-flex h-8 items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 text-body text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg disabled:cursor-not-allowed disabled:opacity-60";
const SOFT_BUTTON =
  "inline-flex h-10 items-center gap-1.5 whitespace-nowrap rounded-xl bg-surface-hover px-4 text-body font-medium text-fg-secondary transition-colors hover:bg-surface-active disabled:cursor-not-allowed disabled:opacity-60";
const PRIMARY_BUTTON =
  "inline-flex h-10 items-center gap-1.5 whitespace-nowrap rounded-xl bg-brand px-6 text-body font-medium text-on-accent transition-colors hover:bg-brand-hover disabled:cursor-not-allowed disabled:opacity-60";

/**
 * Host setup 期 fatal 错误的引导页（方案 B：左栏品牌与安心区，右栏讲问题和操作）。
 *
 * Host 把 fatal 信息写入进程级 OnceLock，setup 仍返回 Ok(())，WebView 正常加载；
 * `src/app/shell/AppShell.tsx` 通过 `diagnostics_startup_failure_get` 拉到快照后渲染本页，
 * 并跳过 sidecar 生命周期订阅、配置加载等依赖 AppState 的副作用。主窗口无系统边框，
 * 本页自带透明标题栏，关闭按钮直接退出应用（不走「最小化到托盘」）。
 *
 * 设计纪律：
 *
 * - 面向用户：按错误码给本地化的"发生了什么 / 怎么处理"，不展示内部文档章节；
 *   错误码、版本、处理章节与原始 message 收进折叠的技术详情，交给技术支持。
 * - 不提供"重置全部数据"——`data-lifecycle.md §6` 要求先按 playbook 处理，而不是删整个数据目录。
 *   只有界面偏好升级失败时给「只重置界面偏好」：宿主改名备份 `ui_prefs.db`，不删文件。
 * - 不依赖网络；只调用不依赖 AppState 的命令（见 `useStartupFailureActions`），错误都就地显示。
 * - 品牌名和 logo 只从 `startupBrand()` 取。
 */
export function StartupFailurePage({ failure }: { failure: StartupFailure }) {
  const { t } = useTranslation("diagnostics");
  const copy = STARTUP_FAILURE_COPY[startupFailureKind(failure.code)];
  const actions = useStartupFailureActions(failure);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const detailsId = useId();
  const brand = startupBrand();
  const KindIcon = copy.icon;
  const { reset, logBundle, relaunching, copyState } = actions;
  const resetBusy = reset.phase === "confirm" || reset.phase === "busy" || reset.phase === "done";

  // 复制失败时提示「展开技术详情手动复制」，这里顺手展开。
  const copyDetails = async () => {
    if (!(await actions.copyDetails())) setDetailsOpen(true);
  };

  const relaunchButton = (className: string) => (
    <button
      type="button"
      disabled={relaunching}
      onClick={() => void actions.relaunch()}
      className={className}
    >
      <RotateCcw size={16} className={relaunching ? "animate-spin" : ""} />
      {relaunching ? t("startup.action.relaunching") : t("startup.action.relaunch")}
    </button>
  );

  return (
    <div className="relative grid h-screen grid-cols-[25rem_1fr] overflow-hidden bg-app text-fg">
      <div className="absolute inset-x-0 top-0">
        <CustomTitlebar onCloseRequest={() => void actions.exit()} />
      </div>

      <StartupFailureAside
        brand={brand}
        version={actions.versionInfo?.version ?? null}
        onOpenDataDir={() => void actions.openDataDir()}
        openDataDirError={actions.openDataDirError}
      />

      <main className="flex min-h-0 min-w-0 flex-col overflow-y-auto px-14 pb-8 pt-14">
        <div className="my-auto pt-2">
          <p className="flex items-center gap-1.5 text-caption text-fg-subtle">
            <KindIcon size={14} className={`shrink-0 ${STARTUP_TONE_CLASS[copy.tone]}`} />
            <span>{`${t("startup.badgeQuiet")} · ${t(copy.label)}`}</span>
          </p>
          <h1 className="mt-2.5 text-title font-semibold leading-tight text-fg">{t(copy.title)}</h1>
          <p className="mt-2 max-w-xl text-body leading-relaxed text-fg-muted">{t(copy.summary)}</p>

          <h2 className="mb-3.5 mt-8 text-caption font-semibold text-fg-secondary">
            {t("startup.stepsTitle")}
          </h2>
          <ol className="max-w-xl">
            {copy.steps.map((key, index) => (
              <li key={key} className="relative grid grid-cols-[1.5rem_1fr] gap-3.5 pb-4">
                {index < copy.steps.length - 1 ? (
                  <span
                    aria-hidden="true"
                    className="absolute bottom-1 left-3 top-7 w-px bg-line-strong"
                  />
                ) : null}
                <span className="flex h-6 w-6 items-center justify-center rounded-full bg-brand-soft text-caption font-semibold text-brand">
                  {index + 1}
                </span>
                <span className="pt-0.5 text-body leading-relaxed text-fg-secondary">{t(key)}</span>
              </li>
            ))}
          </ol>

          {detailsOpen ? (
            <StartupFailureDetails
              id={detailsId}
              failure={failure}
              versionInfo={actions.versionInfo}
            />
          ) : null}
        </div>

        {copy.resetUiPrefs ? (
          <div className="mt-4 flex justify-end">
            <StartupResetPanel
              state={reset}
              onConfirm={() => void actions.confirmReset()}
              onCancel={actions.cancelReset}
            />
          </div>
        ) : null}

        <div className="flex items-center justify-between gap-3 pt-7">
          <div className="flex items-center gap-2">
            <button
              type="button"
              aria-expanded={detailsOpen}
              aria-controls={detailsOpen ? detailsId : undefined}
              onClick={() => setDetailsOpen((open) => !open)}
              className={GHOST_BUTTON}
            >
              {t("startup.details.titleShort")}
              <ChevronDown
                size={14}
                className={`transition-transform ${detailsOpen ? "rotate-180" : ""}`}
              />
            </button>
            <button type="button" onClick={() => void copyDetails()} className={GHOST_BUTTON}>
              {copyState === "copied" ? <Check size={14} /> : <Copy size={14} />}
              {copyState === "copied"
                ? t("startup.action.copied")
                : t("startup.action.copyDetails")}
            </button>
            <button
              type="button"
              disabled={logBundle.state.status === "busy"}
              onClick={() => void logBundle.run()}
              className={GHOST_BUTTON}
            >
              {logBundle.state.status === "busy" ? (
                <Loader2 size={14} className="animate-spin" />
              ) : (
                <Archive size={14} />
              )}
              {t("logBundle.action")}
            </button>
          </div>
          <div className="flex items-center gap-2">
            {copy.resetUiPrefs ? (
              <button
                type="button"
                disabled={resetBusy}
                title={t("startup.action.resetUiPrefsHint")}
                onClick={actions.askReset}
                className={SOFT_BUTTON}
              >
                <Eraser size={16} />
                {t("startup.action.resetUiPrefs")}
              </button>
            ) : null}
            {copy.secondaryRelaunch ? relaunchButton(SOFT_BUTTON) : null}
            {copy.primary === "exit" ? (
              <button type="button" onClick={() => void actions.exit()} className={PRIMARY_BUTTON}>
                <LogOut size={16} />
                {t("startup.action.exit")}
              </button>
            ) : (
              relaunchButton(PRIMARY_BUTTON)
            )}
          </div>
        </div>

        <div className="mt-3 space-y-1.5 text-right">
          {actions.relaunchError ? (
            <p role="alert" className="text-caption text-danger">
              {t("startup.action.relaunchFailed", { error: actions.relaunchError })}
            </p>
          ) : null}
          {actions.exitError ? (
            <p role="alert" className="text-caption text-danger">
              {t("startup.action.exitFailed", { error: actions.exitError })}
            </p>
          ) : null}
          {copyState === "failed" ? (
            <p role="alert" className="text-caption text-danger">
              {t("startup.action.copyFailed")}
            </p>
          ) : null}
          {logBundle.state.status === "failed" ? (
            <p role="alert" className="text-caption text-danger">
              {t("logBundle.failed", { error: logBundle.state.error })}
            </p>
          ) : null}
          {logBundle.state.status === "saved" ? (
            <div role="status" className="break-words text-caption text-fg-muted">
              <p>{t("logBundle.saved", { path: logBundle.state.result.path })}</p>
              {logBundle.state.result.truncated ? <p>{t("logBundle.truncated")}</p> : null}
            </div>
          ) : null}
        </div>
      </main>
    </div>
  );
}
