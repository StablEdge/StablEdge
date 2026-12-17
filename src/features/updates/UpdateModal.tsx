import { useEffect } from "react";
import { Download, ExternalLink, RefreshCw, Rocket, RotateCw } from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";

import { UPDATE_MODE } from "../../api/updatePolicyConstants";
import { AppModal, AppModalBody, AppModalHeader } from "../../shared/ui/AppModal";
import { UpdateHighlightsCarousel } from "./UpdateHighlightsCarousel";
import { carriesHelperDetail, hostUpdateErrorKey } from "./hostUpdateErrors";
import { revisionsFor, versionLabel } from "./hostUpdateFlow";
import { useHasActiveUserWork } from "./useActiveUserWork";
import { useUsageIntroBlocksUpdate } from "./useUsageIntroBlocksUpdate";
import { useUpdateStore } from "./updateStore";

/**
 * 更新模态窗标准尺寸（与 DAB 配图契约对齐）。
 * - 整体：960×560
 * - 右侧灯箱：520×560（约 54%）
 * - 建议配图：520×560 或同比例竖图，多图保持一致画幅
 */
export const UPDATE_MODAL_MEDIA_WIDTH_PX = 520;

/** 稳定引用：灯箱按 images 引用触发下载，不能每次渲染换新数组。 */
const NO_RELEASE_IMAGES: string[] = [];

function formatDownloadSize(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * 标准更新模态窗：左侧更新内容，右侧亮点配图竖向灯箱。
 * 非强制更新可关闭（右上角 X / 稍后再说 / 遮罩点击）；强制更新不可关闭。
 * 调度发现更新后经 presentPending 挂起，等前台任务结束后再弹出。
 * 安装包已在后台下好（readyVersion 非空）时由标题栏 / 关于页的提示打开，主按钮变成「重启并更新」。
 * 只提示的版本（updateMode 为 notify）不在应用内下载安装，主按钮变成「前往下载页」，始终可以关闭。
 */
export function UpdateModal() {
  const { t } = useTranslation("shell");
  const status = useUpdateStore((state) => state.status);
  const modalOpen = useUpdateStore((state) => state.modalOpen);
  const presentPending = useUpdateStore((state) => state.presentPending);
  const canDownload = useUpdateStore((state) => state.canDownload);
  const forceUpdate = useUpdateStore((state) => state.forceUpdate);
  const readyVersion = useUpdateStore((state) => state.readyVersion);
  const notifyOnly = useUpdateStore((state) => state.updateMode === UPDATE_MODE.NOTIFY);
  const currentVersion = useUpdateStore((state) => state.currentVersion);
  const latestVersion = useUpdateStore((state) => state.latestVersion);
  const packageRevisions = useUpdateStore((state) => state.packageRevisions);
  const releaseNotes = useUpdateStore((state) => state.releaseNotes);
  // 检查更新时拿到的签名地址可能已过期；只用本次开窗重新拉取的那份。
  const releaseImages = useUpdateStore((state) =>
    state.releaseImagesState === "fresh" ? state.releaseImages : NO_RELEASE_IMAGES,
  );
  const progress = useUpdateStore((state) => state.progress);
  const error = useUpdateStore((state) => state.error);
  const errorCode = useUpdateStore((state) => state.errorCode);
  const hostInstaller = useUpdateStore((state) => state.hostInstaller);
  const openManualInstall = useUpdateStore((state) => state.openManualInstall);
  const downloadAndInstall = useUpdateStore((state) => state.downloadAndInstall);
  const openDownloadPage = useUpdateStore((state) => state.openDownloadPage);
  const openDownloadSite = useUpdateStore((state) => state.openDownloadSiteAfterFailure);
  const closeModal = useUpdateStore((state) => state.closeModal);
  const openModal = useUpdateStore((state) => state.openModal);

  const hasActiveWork = useHasActiveUserWork();
  const introBlocking = useUsageIntroBlocksUpdate();

  // 只提示的版本可能没有版本号（低于底线、没有包），也要弹。
  const hasUpdate = canDownload && (Boolean(latestVersion) || notifyOnly);
  const busy = status === "downloading" || status === "installing";
  // 安装包已下好：不再下载，点主按钮直接安装并重启。
  const ready = Boolean(readyVersion) && !busy;
  // 重启会打断正在跑的任务：有任务时把按钮下方的说明换成提醒，按钮仍可用，由用户决定。
  // 没有任务时不写说明：标题和按钮已经说清楚（用户 12-17 Q-615）。
  // 导览期间不渲染，状态原样保留；导览结束后自动出现。
  const open = hasUpdate && modalOpen && !introBlocking;
  const closable = !forceUpdate && !busy;
  // Linux：宿主下载没有进度，只说「正在下载」；装不上时一直给「手动安装」。
  const downloadingLabel = hostInstaller
    ? t("updates.linux.downloading")
    : t("updates.forced.downloading", { percent: progress?.percent ?? 0 });
  const showManualInstall = hostInstaller && status === "error" && !notifyOnly;
  // Linux 只升修订号时两边版本号一样，带上包号；别的平台 revisions 为 null，写法不变。
  const revisions = revisionsFor(packageRevisions, latestVersion);

  // 有更新且被请求展示：无前台任务、不在新手导览中时开窗；强制更新关闭无效，会一直保持。
  useEffect(() => {
    if (hasUpdate && presentPending && !hasActiveWork && !introBlocking) openModal();
  }, [hasUpdate, presentPending, hasActiveWork, introBlocking, openModal]);

  if (!open) return null;

  return (
    <AppModal
      variant="workspace"
      widthClassName="w-[960px]"
      heightClassName="h-[560px]"
      onClose={closeModal}
      dismissible={closable}
    >
      <AppModalBody padded={false} scrollable={false} className="flex">
        {/* 左栏：更新内容（标准总宽 − 配图宽） */}
        <div className="flex min-w-0 flex-1 flex-col p-8 sm:p-10">
          <AppModalHeader
            title={
              forceUpdate
                ? t("updates.forced.title")
                : ready
                  ? t("updates.ready.title")
                  : t("updates.reminderTitle")
            }
            description={
              latestVersion ? (
                <>
                  {currentVersion ? `${versionLabel(currentVersion, revisions?.current)} → ` : ""}
                  <span className="font-medium text-brand-500">
                    {versionLabel(latestVersion, revisions?.latest)}
                  </span>
                </>
              ) : currentVersion ? (
                `v${currentVersion}`
              ) : null
            }
            icon={<Rocket size={22} className="text-brand-500" />}
            closeLabel={t("updates.modal.close")}
            padded={false}
            elevated={false}
          />

          <div className="mt-6 min-h-0 flex-1 overflow-y-auto pr-1">
            <p className="whitespace-pre-wrap text-body leading-relaxed text-fg-secondary">
              {releaseNotes || t("updates.modal.noNotes")}
            </p>
          </div>

          {status === "downloading" && hostInstaller ? (
            <p className="mt-5 text-caption text-fg-muted" aria-live="polite">
              {downloadingLabel}
            </p>
          ) : status === "downloading" ? (
            <div className="mt-5 space-y-1.5" aria-live="polite">
              <div className="flex items-center justify-between text-caption text-fg-muted">
                <span>{t("updates.forced.downloading", { percent: progress?.percent ?? 0 })}</span>
                <span>{formatDownloadSize(progress?.downloadedBytes ?? 0)}</span>
              </div>
              <div className="h-2.5 overflow-hidden rounded-full bg-surface-hover">
                <div
                  className="h-full rounded-full bg-brand-500 transition-[width] duration-200"
                  style={{ width: `${progress?.percent ?? 0}%` }}
                />
              </div>
            </div>
          ) : null}

          {status === "error" && error && !notifyOnly && errorCode ? (
            <div className="mt-5 rounded-xl bg-danger-soft px-3 py-2 text-caption text-danger">
              <p>{t(hostUpdateErrorKey(errorCode))}</p>
              {carriesHelperDetail(errorCode) ? (
                <p className="mt-1 whitespace-pre-wrap break-words text-micro">{error}</p>
              ) : null}
            </div>
          ) : status === "error" && error && !notifyOnly ? (
            <p className="mt-5 rounded-xl bg-danger-soft px-3 py-2 text-caption text-danger">
              {t("updates.forced.failed")}{" "}
              {/* 应用内更新失败时给一条去官网的路，重试仍是主按钮。 */}
              <button
                type="button"
                data-testid="update-failed-download-site"
                onClick={() => void openDownloadSite()}
                className="inline-flex items-center gap-1 font-medium underline underline-offset-2 hover:opacity-80"
              >
                <ExternalLink size={12} />
                {t("updates.notify.action")}
              </button>
            </p>
          ) : null}

          <div className="mt-6 flex items-center gap-3">
            <button
              type="button"
              disabled={busy}
              onClick={() => void (notifyOnly ? openDownloadPage() : downloadAndInstall())}
              className="flex flex-1 items-center justify-center gap-2 rounded-xl bg-brand-500 px-4 py-3 text-body font-medium text-on-accent shadow-sm transition-colors hover:bg-brand-600 disabled:cursor-wait disabled:opacity-70"
            >
              {busy ? (
                <RefreshCw size={16} className="animate-spin" />
              ) : notifyOnly ? (
                <ExternalLink size={16} />
              ) : ready ? (
                <RotateCw size={16} />
              ) : (
                <Download size={16} />
              )}
              {notifyOnly
                ? t("updates.notify.action")
                : status === "installing"
                  ? t("updates.forced.installing")
                  : status === "downloading"
                    ? downloadingLabel
                    : ready
                      ? t("updates.ready.action")
                      : status === "error"
                        ? t("updates.forced.retry")
                        : t("updates.forced.action")}
            </button>
            {showManualInstall ? (
              <button
                type="button"
                onClick={() => void openManualInstall()}
                className="flex items-center gap-2 rounded-xl bg-surface-active px-5 py-3 text-body text-fg-secondary transition-colors hover:bg-surface-hover hover:text-fg"
              >
                <ExternalLink size={16} />
                {t("updates.linux.manualInstall")}
              </button>
            ) : null}
            {closable ? (
              <button
                type="button"
                onClick={closeModal}
                className="rounded-xl bg-surface-active px-5 py-3 text-body text-fg-secondary transition-colors hover:bg-surface-hover hover:text-fg"
              >
                {t("updates.modal.later")}
              </button>
            ) : null}
          </div>

          {hostInstaller && status === "installing" ? (
            <p className="mt-3 text-center text-micro text-fg-subtle">
              {t("updates.linux.authHint")}
            </p>
          ) : forceUpdate ? (
            <p className="mt-3 text-center text-micro text-fg-subtle">
              {t("updates.forced.required")}
            </p>
          ) : notifyOnly ? (
            <p className="mt-3 text-center text-micro text-fg-subtle">{t("updates.notify.hint")}</p>
          ) : ready && hasActiveWork ? (
            <p className="mt-3 text-center text-micro text-warning">
              {t("updates.ready.activeWork")}
            </p>
          ) : null}
        </div>

        {/* 右栏：亮点配图竖向灯箱（固定标准宽度） */}
        <div
          className="relative hidden shrink-0 md:block"
          style={{ width: `min(${UPDATE_MODAL_MEDIA_WIDTH_PX}px, 48%)` }}
        >
          <UpdateHighlightsCarousel images={releaseImages} />
        </div>
      </AppModalBody>
    </AppModal>
  );
}
