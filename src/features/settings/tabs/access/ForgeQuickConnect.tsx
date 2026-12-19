/**
 * 添加账号表单里的快速接入（Q333 / Q335 / Q-150）：
 * - GitHub（github.com 与 GitHub Enterprise Server）：「从 GitHub CLI 导入」，可勾「跟随 GitHub CLI 的登录」；
 * - GitLab（gitlab.com 与自建）：「从 GitLab CLI 导入」（只导用个人令牌登录的）；
 * - github.com：「用 GitHub 设备码登录」；
 * - 所有平台：「打开创建令牌页」（预填权限与名称），生成后粘贴到下方令牌框。
 *
 * 命令行工具里是它自己定期更换的短期令牌时不导入，错误旁边当场给退路（Q-151）：
 * github.com 改用设备码登录，其余打开创建令牌页。
 */
import { useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import { ExternalLink, KeyRound, Terminal } from "../../../../shared/ui/icons";
import type { ForgeOAuthStart, ForgePlatform } from "../../../../generated/commands";
import { InlineAlert } from "../../../../shared/ui/InlineAlert";
import { RingSpinner } from "../../../../shared/ui/RingSpinner";
import {
  CLI_IMPORT_TEXT,
  cliImportHintKey,
  type ImportFallback,
} from "../../../git-actions/forgeCliImport";
import { startDeviceFlow } from "../../../git-actions/forgeOnboard";
import { openUrl } from "../../../git-actions/forgeStore";
import type { GitNotice } from "../../../git-actions/gitActionsNotice";
import { ForgeCliImportExtras } from "./ForgeCliImportExtras";
import { ForgeDeviceFlowDialog } from "./ForgeDeviceFlowDialog";
import { isServerAddressPlatform } from "./forgeHostField";
import { forgeTokenServer, forgeTokenUrl, supportsDeviceFlow } from "./forgeTokenLinks";
import { useForgeCliImport } from "./useForgeCliImport";

const LINK_BTN =
  "flex items-center gap-1 rounded-chat-control px-2 py-1 text-body text-brand transition-colors hover:bg-chat-hover hover:text-brand-hover disabled:opacity-50";
const ICON_SIZE = 14;

export function ForgeQuickConnect({
  platform,
  host,
  allowInsecureHttp = false,
  onConnected,
  inWizard = false,
}: {
  platform: ForgePlatform;
  host: string;
  /** 表单里勾了「允许明文 http」：导入时同样带上，否则宿主不收明文地址。 */
  allowInsecureHttp?: boolean;
  /**
   * 嵌在连接向导里：github.com 的导入和设备码登录向导自己放了，这里不重复；
   * 别的服务器（GitHub Enterprise Server、GitLab）向导没放，导入入口仍在这里。
   */
  inWizard?: boolean;
  /** 已连接（导入或设备码登录成功）。 */
  onConnected: () => void;
}) {
  const { t } = useTranslation(["settings", "workspace"]);
  const [startingDevice, setStartingDevice] = useState(false);
  const [deviceError, setDeviceError] = useState<GitNotice | null>(null);
  const [device, setDevice] = useState<ForgeOAuthStart | null>(null);
  const cli = useForgeCliImport({ platform, host, allowInsecureHttp, onConnected });
  const deviceHost = supportsDeviceFlow(platform, host);
  const showDevice = deviceHost && !inWizard;
  const showImport = cli.tool !== null && !(deviceHost && inWizard);
  const busy = cli.busy || startingDevice;
  const tokenUrl = forgeTokenUrl(platform, host);
  // 自建服务器居多的平台，按钮上写出是哪台服务器（Q-145）；地址还没填好时用普通文案并置灰。
  const tokenServer = isServerAddressPlatform(platform) ? forgeTokenServer(host) : null;

  const runImport = () => {
    setDeviceError(null);
    void cli.run();
  };

  const runDeviceFlow = async () => {
    setStartingDevice(true);
    setDeviceError(null);
    cli.clearError();
    const result = await startDeviceFlow(platform, host.trim());
    setStartingDevice(false);
    if ("start" in result) setDevice(result.start);
    else setDeviceError(result.notice);
  };

  const openTokenPage = () => {
    if (tokenUrl) openUrl(tokenUrl);
  };

  const takeFallback = (fallback: ImportFallback) => {
    if (fallback === "device" && showDevice) void runDeviceFlow();
    else openTokenPage();
  };

  const deviceDone = useCallback(() => {
    setDevice(null);
    onConnected();
  }, [onConnected]);

  return (
    <div data-testid="forge-quick-connect" className="space-y-1">
      <div className="flex flex-wrap items-center gap-1">
        {showImport && cli.tool ? (
          <button
            type="button"
            data-testid={`forge-${cli.tool}-import`}
            disabled={busy || !cli.ready}
            onClick={runImport}
            className={LINK_BTN}
            title={t(cliImportHintKey(cli.tool))}
          >
            {cli.busy ? <RingSpinner size={ICON_SIZE} /> : <Terminal size={ICON_SIZE} />}
            {t(CLI_IMPORT_TEXT[cli.tool].label)}
          </button>
        ) : null}
        {showDevice ? (
          <button
            type="button"
            data-testid="forge-device-start"
            disabled={busy}
            onClick={() => void runDeviceFlow()}
            className={LINK_BTN}
          >
            {startingDevice ? <RingSpinner size={ICON_SIZE} /> : <KeyRound size={ICON_SIZE} />}
            {t("forge.quick.deviceFlow")}
          </button>
        ) : null}
        <button
          type="button"
          data-testid="forge-token-page"
          disabled={!tokenUrl}
          onClick={openTokenPage}
          className={LINK_BTN}
          title={t("forge.quick.tokenPageHint")}
        >
          <ExternalLink size={ICON_SIZE} />{" "}
          {tokenServer
            ? t("forge.quick.tokenPageOn", { server: tokenServer })
            : t("forge.quick.tokenPage")}
        </button>
      </div>
      {showImport ? (
        <ForgeCliImportExtras cli={cli} testIdPrefix="forge" onFallback={takeFallback} />
      ) : null}
      {deviceError ? (
        <InlineAlert tone="danger">
          <span title={deviceError.detail}>
            {t(`workspace:${deviceError.key}`, deviceError.params)}
          </span>
        </InlineAlert>
      ) : null}
      {device ? (
        <ForgeDeviceFlowDialog start={device} onDone={deviceDone} onClose={() => setDevice(null)} />
      ) : null}
    </div>
  );
}
