import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  AlertCircle,
  CheckCircle2,
  Download,
  ExternalLink,
  RefreshCw,
  RotateCw,
} from "../../../../shared/ui/icons";

import { getAppVersionInfo, type AppVersionInfo } from "../../../../api/appInfo";
import { UPDATE_MODE } from "../../../../api/updatePolicyConstants";
import { useUpdateStore } from "../../../updates/updateStore";
import { carriesHelperDetail, hostUpdateErrorKey } from "../../../updates/hostUpdateErrors";
import { formatDate, getLocale } from "../../../../i18n";
import { logger } from "../../../../platform/log";
import {
  SettingsActionButton,
  SettingsControlRow,
  SettingsInfoRow,
  SettingsSection,
  SettingsTabLayout,
} from "../../ui/SettingsRows";
import { SETTINGS_FOOTNOTE_CLASS } from "../../ui/settingsStyles";
import { AboutBrandHeader } from "./AboutBrandHeader";
import { AboutPoweredBy, AboutPublishInfo } from "./AboutPublishInfo";
import { AutoUpdateRow } from "./AutoUpdateRow";

export function AboutTab() {
  const { t } = useTranslation("settings");
  const [info, setInfo] = useState<AppVersionInfo | null>(null);
  const [infoFailed, setInfoFailed] = useState(false);
  const status = useUpdateStore((state) => state.status);
  const latestVersionValue = useUpdateStore((state) => state.latestVersion);
  const releaseNotes = useUpdateStore((state) => state.releaseNotes);
  const progress = useUpdateStore((state) => state.progress);
  const updateError = useUpdateStore((state) => state.error);
  const canDownload = useUpdateStore((state) => state.canDownload);
  const readyVersion = useUpdateStore((state) => state.readyVersion);
  const checkForUpdates = useUpdateStore((state) => state.check);
  const downloadAndInstall = useUpdateStore((state) => state.downloadAndInstall);
  const installAndRelaunch = useUpdateStore((state) => state.installAndRelaunch);
  const openDownloadPage = useUpdateStore((state) => state.openDownloadPage);
  // Linux：安装包由宿主下载、更新安装小程序安装；没有下载进度，失败按错误码给文案并给「手动安装」。
  const hostInstaller = useUpdateStore((state) => state.hostInstaller);
  const updateErrorCode = useUpdateStore((state) => state.errorCode);
  const openManualInstall = useUpdateStore((state) => state.openManualInstall);
  // 服务端把这一版设成只提示：不在应用内下载安装，按钮换成去下载页。
  const notifyOnly = useUpdateStore((state) => state.updateMode === UPDATE_MODE.NOTIFY);
  // 安装包已在后台下好，只差重启；以 readyVersion 为准，重新检查期间提示和按钮都不闪。
  const updateReady = Boolean(readyVersion);

  useEffect(() => {
    let alive = true;
    getAppVersionInfo()
      .then((value) => {
        if (alive) setInfo(value);
      })
      .catch((error) => {
        logger.error(`加载版本信息失败: ${String(error)}`);
        if (alive) setInfoFailed(true);
      });
    return () => {
      alive = false;
    };
  }, []);

  const formatBuildTime = (buildUnix: number): string => {
    if (!buildUnix || buildUnix <= 0) return t("about.unknown");
    return formatDate(new Date(buildUnix * 1000), getLocale(), { hour12: false });
  };

  const checkUpdate = () => {
    if (!info || status === "checking") return;
    void checkForUpdates("manual");
  };

  // 读不到版本信息时写「未知」，不要一直挂着「加载中」。
  const pending = infoFailed ? t("about.unknown") : t("about.loading");
  const currentVersion = info ? `v${info.version}` : pending;
  const hasUpdate = Boolean(canDownload && latestVersionValue);
  // 版本只占一行（用户 12-17 Q-615）：当前版本，有更新时加「→ 新版本」，检查失败时加原因；
  // 「已是最新」写在按钮上，不另起一行。
  const versionText = hasUpdate
    ? `${currentVersion} → v${latestVersionValue}`
    : status === "error"
      ? `${currentVersion} · ${t(updateError === "updater-disabled" ? "about.updateUnavailable" : "about.updateFailed")}`
      : currentVersion;

  const hostFailure =
    status === "error" && updateErrorCode ? (
      <>
        {t("about.downloadFailed", {
          error: t(hostUpdateErrorKey(updateErrorCode), { ns: "shell" }),
        })}
        {carriesHelperDetail(updateErrorCode) && updateError ? (
          <span className="block whitespace-pre-wrap break-words">{updateError}</span>
        ) : null}
      </>
    ) : null;
  const showManualInstall = hostInstaller && status === "error" && !notifyOnly;

  const checkButtonLabel =
    status === "checking"
      ? t("about.checking")
      : status === "upToDate"
        ? t("about.upToDate")
        : t("about.checkUpdate");

  const checkButtonIcon =
    status === "upToDate" ? (
      <CheckCircle2 size={14} className="text-success" />
    ) : status === "error" ? (
      <AlertCircle size={14} className="text-danger" />
    ) : (
      <RefreshCw size={14} className={status === "checking" ? "animate-spin" : ""} />
    );

  // 有更新时这一行右边的按钮：下载进度（Linux 宿主下载没有进度，转圈）/ 安装中 / 去下载页 / 重启以更新 / 下载并安装。
  const updateAction =
    status === "downloading" && hostInstaller ? (
      <SettingsActionButton disabled>
        <RefreshCw size={14} className="animate-spin" />
        {t("updates.linux.downloading", { ns: "shell" })}
      </SettingsActionButton>
    ) : status === "downloading" ? (
      <div className="w-52 space-y-1.5" aria-live="polite">
        <div className="flex items-center justify-between text-caption text-fg-muted">
          <span>{t("about.downloading", { percent: progress?.percent ?? 0 })}</span>
          <span>{formatDownloadSize(progress?.downloadedBytes ?? 0)}</span>
        </div>
        <div className="h-2 overflow-hidden rounded-full bg-surface-hover">
          <div
            className="h-full rounded-full bg-brand transition-[width] duration-200"
            style={{ width: `${progress?.percent ?? 0}%` }}
          />
        </div>
      </div>
    ) : status === "installing" ? (
      <SettingsActionButton disabled>
        <RefreshCw size={14} className="animate-spin" />
        {t("about.installing")}
      </SettingsActionButton>
    ) : notifyOnly ? (
      <SettingsActionButton onClick={() => void openDownloadPage()}>
        <ExternalLink size={14} />
        {t("about.openDownloadPage")}
      </SettingsActionButton>
    ) : updateReady ? (
      <SettingsActionButton onClick={() => void installAndRelaunch()}>
        <RotateCw size={14} />
        {t("about.restartToUpdate")}
      </SettingsActionButton>
    ) : (
      <SettingsActionButton onClick={() => void downloadAndInstall()}>
        <Download size={14} />
        {status === "error" ? t("about.retryDownload") : t("about.downloadAndInstall")}
      </SettingsActionButton>
    );

  return (
    <SettingsTabLayout>
      <AboutBrandHeader version={info?.version ?? null} />
      <SettingsSection>
        <SettingsControlRow
          title={t("about.currentVersion")}
          description={versionText}
          hint={
            hasUpdate
              ? notifyOnly
                ? t("about.notifyUpdateHint")
                : hostFailure
                  ? hostFailure
                  : hostInstaller && status === "installing"
                    ? t("updates.linux.authHint", { ns: "shell" })
                    : status === "error" && updateError
                      ? t("about.downloadFailed", { error: updateError })
                      : updateReady
                        ? undefined
                        : (releaseNotes ?? undefined)
              : status === "error" && updateError && updateError !== "updater-disabled"
                ? t("about.updateFailedReason", { error: updateError })
                : undefined
          }
        >
          {hasUpdate ? (
            updateAction
          ) : (
            <SettingsActionButton
              onClick={checkUpdate}
              disabled={
                status === "checking" ||
                status === "downloading" ||
                status === "installing" ||
                !info
              }
            >
              {checkButtonIcon}
              {checkButtonLabel}
            </SettingsActionButton>
          )}
        </SettingsControlRow>
        {hasUpdate && showManualInstall ? (
          <SettingsControlRow title={t("about.manualInstall")} hint={t("about.manualInstallHint")}>
            <SettingsActionButton onClick={() => void openManualInstall()}>
              <ExternalLink size={14} />
              {t("about.openDownloadPage")}
            </SettingsActionButton>
          </SettingsControlRow>
        ) : null}
        <SettingsInfoRow
          label={t("about.buildTime")}
          value={info ? formatBuildTime(info.build_unix) : pending}
        />
        <SettingsInfoRow label={t("about.platform")} value={info ? info.platform : pending} />
        <AutoUpdateRow />
      </SettingsSection>
      <AboutPublishInfo />
      {/* HarmonyOS Sans 字体许可第 2 条第 1 项：软件内显著声明使用了该字体（见 THIRD_PARTY_NOTICES.md）。 */}
      <p className={SETTINGS_FOOTNOTE_CLASS}>{t("about.fontNotice")}</p>
      {/* FFmpeg（LGPLv2.1）合规清单：在「关于」里声明使用了 FFmpeg 及源码获取方式（见 THIRD_PARTY_NOTICES.md）。 */}
      <p className={SETTINGS_FOOTNOTE_CLASS}>{t("about.ffmpegNotice")}</p>
      <AboutPoweredBy />
    </SettingsTabLayout>
  );
}

function formatDownloadSize(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
