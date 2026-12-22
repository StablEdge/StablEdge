/**
 * 向导第二步「登录」（代码托管平台）。
 *
 * - 已经连接：只显示用的是谁，给一个「换一个账号」；给任务侧用、又有多个 github.com 账号时，
 *   就地选用哪个（与任务同步页同一个选择框，存的是同一份设置）。
 * - 还没连接：github.com 首选设备码登录，代码直接显示在这里；下面是别的办法——从 GitHub CLI
 *   导入（可勾「跟随 GitHub CLI 的登录」；gh 里是短期令牌时不导入，当场改取登录代码）、粘贴令牌。
 *   别的服务器（GitHub Enterprise Server、GitLab、Gitee）没有设备码登录，直接给填服务器地址和令牌的
 *   表单；这些服务器的「从 GitHub CLI / GitLab CLI 导入」在表单里（地址要先填好）。
 *
 * 令牌只在「粘贴令牌」的输入框里出现，提交后交给宿主校验保存；其余办法令牌都不经过界面。
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ClipboardPaste, Terminal } from "../../../shared/ui/icons";
import type {
  ForgeAccountInfo,
  ForgePlatform,
  IssueSyncPlatformInfo,
} from "../../../generated/commands";
import { InlineAlert } from "../../../shared/ui/InlineAlert";
import { RingSpinner } from "../../../shared/ui/RingSpinner";
import {
  CLI_IMPORT_TEXT,
  cliImportHintKey,
  type ImportFallback,
} from "../../git-actions/forgeCliImport";
import {
  githubCredentialLabel,
  githubSyncCredential,
} from "../../issues/sync/githubSyncCredential";
import { IssueSyncGithubAccount } from "../../issues/sync/IssueSyncGithubAccount";
import { ForgeAccountForm } from "../../settings/tabs/access/ForgeAccountForm";
import { ForgeCliImportExtras } from "../../settings/tabs/access/ForgeCliImportExtras";
import { prefilledHost } from "../../settings/tabs/access/forgeHostField";
import { supportsDeviceFlow } from "../../settings/tabs/access/forgeTokenLinks";
import { useForgeCliImport } from "../../settings/tabs/access/useForgeCliImport";
import { HUB_I18N_NAMESPACES } from "../connectHubModel";
import { HubButton } from "../ConnectHubParts";
import { useHubList } from "../useHubList";
import { ConnectWizardDeviceCode } from "./ConnectWizardDeviceCode";
import { loginSettled, type WizardLoginStatus } from "./connectWizardModel";
import type { WizardDeviceFlow } from "./useWizardDeviceFlow";

const METHOD_ICON_SIZE = 14;

export function ConnectWizardLoginStep({
  platform,
  taskScoped,
  hostHint,
  status,
  added,
  accounts,
  syncInfo,
  device,
  onConnected,
}: {
  platform: ForgePlatform;
  /** 给任务同步、派任务进来用：只认 github.com 的账号，连没连上看任务同步拿不拿得到凭据。 */
  taskScoped: boolean;
  /** 调用方已经知道要连哪台服务器：用它代替平台默认的地址。 */
  hostHint?: string;
  status: WizardLoginStatus;
  /** 这一次向导里已经连上过一个账号。 */
  added: boolean;
  /** 这个平台上已连接的账号。 */
  accounts: readonly ForgeAccountInfo[];
  /** 任务同步里这个平台的状态（给任务侧用时才有）。 */
  syncInfo: IssueSyncPlatformInfo | null;
  device: WizardDeviceFlow;
  /** 连上了一个账号（账号已由宿主保存）。向导随后会重新挂载这一步，这里不用自己收起表单。 */
  onConnected: () => void;
}) {
  const { t } = useTranslation(HUB_I18N_NAMESPACES);
  const list = useHubList();
  const [switching, setSwitching] = useState(false);
  const [pasting, setPasting] = useState(false);

  const host = hostHint?.trim() || prefilledHost(platform);
  const deviceLogin = supportsDeviceFlow(platform, host);
  const cli = useForgeCliImport({ platform, host, onConnected });
  // 只是来加账号的，已有账号也直接给登录办法；刚连上一个之后才显示结果。
  const summary = loginSettled(status, taskScoped, added) && !switching;

  const startPasting = () => {
    device.cancel();
    cli.clearError();
    setPasting(true);
  };

  // gh 里是短期令牌，不导入：这里是 github.com，退路就是上面的设备码登录，直接替用户取代码。
  const takeFallback = (fallback: ImportFallback) => {
    if (fallback === "token") {
      startPasting();
      return;
    }
    cli.clearError();
    void device.begin(platform, host);
  };

  if (summary) {
    const credential = taskScoped && syncInfo ? githubSyncCredential(syncInfo) : null;
    const label = credential ? githubCredentialLabel(credential) : null;
    return (
      <div data-testid="connect-wizard-login" data-state="connected" className="space-y-3">
        <InlineAlert tone="success">
          <span data-testid="connect-wizard-login-summary">
            {label
              ? t(`pages:${label.key}`, label.params)
              : t("connectHub.wizard.login.connected", {
                  list: list(
                    accounts.map((account) =>
                      t("connectHub.wizard.login.account", {
                        login: account.login,
                        host: account.host,
                      }),
                    ),
                  ),
                })}
          </span>
        </InlineAlert>
        {taskScoped ? <IssueSyncGithubAccount /> : null}
        <HubButton link testId="connect-wizard-login-switch" onClick={() => setSwitching(true)}>
          {t(taskScoped ? "connectHub.wizard.login.switch" : "connectHub.wizard.login.addMore")}
        </HubButton>
      </div>
    );
  }

  return (
    <div data-testid="connect-wizard-login" data-state="methods" className="space-y-4">
      {added && !status.connected ? (
        <InlineAlert tone="warning" role="alert">
          {t("connectHub.wizard.login.needsGithubCom")}
        </InlineAlert>
      ) : null}
      {!deviceLogin ? (
        <ForgeAccountForm embedded={{ platform, host }} onDone={onConnected} />
      ) : pasting ? (
        <ForgeAccountForm
          embedded={{ platform, host, onCancel: () => setPasting(false) }}
          onDone={onConnected}
        />
      ) : (
        <>
          <ConnectWizardDeviceCode platform={platform} host={host} device={device} />
          <section className="space-y-1.5">
            <h4 className="text-caption font-medium text-fg-subtle">
              {t("connectHub.wizard.login.otherWays")}
            </h4>
            <div className="flex flex-wrap items-center gap-2">
              {cli.tool ? (
                <HubButton
                  testId={`connect-wizard-${cli.tool}-import`}
                  disabled={cli.busy}
                  onClick={() => void cli.run()}
                >
                  {cli.busy ? (
                    <RingSpinner size={METHOD_ICON_SIZE} />
                  ) : (
                    <Terminal size={METHOD_ICON_SIZE} aria-hidden="true" />
                  )}
                  {t(CLI_IMPORT_TEXT[cli.tool].label)}
                </HubButton>
              ) : null}
              <HubButton testId="connect-wizard-paste-token" onClick={startPasting}>
                <ClipboardPaste size={METHOD_ICON_SIZE} aria-hidden="true" />
                {t("connectHub.wizard.login.pasteToken")}
              </HubButton>
            </div>
            {cli.tool ? (
              <p className="text-caption text-fg-subtle">{t(cliImportHintKey(cli.tool))}</p>
            ) : null}
            <ForgeCliImportExtras
              cli={cli}
              testIdPrefix="connect-wizard"
              onFallback={takeFallback}
            />
          </section>
        </>
      )}
      {status.connected && switching ? (
        <HubButton link testId="connect-wizard-login-keep" onClick={() => setSwitching(false)}>
          {t("connectHub.wizard.login.keep")}
        </HubButton>
      ) : null}
    </div>
  );
}
