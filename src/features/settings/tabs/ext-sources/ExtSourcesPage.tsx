/**
 * 设置 › 连接与账号 › 外部任务来源（0.4.6 P8，S01–S06）。
 *
 * 一个目录条目一张工具卡，来源挂在各自工具下面（Q1-A）；接收方式和白名单只给跳转（Q6-A）。
 * 页标题由设置页外壳渲染，这里只放说明、工具区和脚注。
 */
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { CliCatalogView } from "../../../../generated/commands";
import { CommandError } from "../../../../platform/invoke";
import { logger } from "../../../../platform/log";
import { openExternal } from "../../../../platform/shell";
import { cliCatalogApi } from "../../../abilities/cli/catalog/catalogApi";
import { cliErrorText } from "../../../abilities/cli/cliApi";
import { LOCAL_CLI_CATALOG_LOGIN_FAILED } from "../../../abilities/cli/constantsErrors";
import { SettingsSection, SettingsStatusLine, SettingsTabLayout } from "../../ui/SettingsRows";
import { ExtInstallDialog } from "./ExtInstallDialog";
import { ExtLoginDialog, type DeviceLoginState } from "./ExtLoginDialog";
import { ExtSourcesFootnote, ExtSourcesHeader } from "./ExtSourcesNotes";
import { EXT_I18N, EXT_TEST_ID, registeredEntry, sourcesOf, toolStateOf } from "./extSourcesModel";
import { ExtToolCard } from "./ExtToolCard";
import { useExtSources } from "./useExtSources";

type LoginStep = "setup" | "login";

export function ExtSourcesPage() {
  const { t } = useTranslation("settings");
  const { t: tSkills } = useTranslation("skills");
  const ctl = useExtSources();
  const { data, flags, setFlag } = ctl;
  const [installing, setInstalling] = useState<CliCatalogView | null>(null);
  const [device, setDevice] = useState<DeviceLoginState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const nameOf = useCallback(
    (view: CliCatalogView) => tSkills(view.displayNameKey, { defaultValue: view.id }),
    [tSkills],
  );

  // 授权完成（`cli_auth_changed` → logged_in）后自动关掉授权弹窗。
  const deviceState = device ? data.auth[device.catalogId]?.state : undefined;
  useEffect(() => {
    if (device?.phase === "device" && deviceState === "logged_in") setDevice(null);
  }, [device?.phase, deviceState]);

  const login = async (view: CliCatalogView, step: LoginStep | null) => {
    setError(null);
    setFlag(view.id, { loginFailed: false });
    try {
      const started = await cliCatalogApi.login(view.id, step);
      const base = { catalogId: view.id, name: nameOf(view), startedAt: Date.now() };
      if (started.kind === "device_code") {
        openExternal(started.verificationUrl).catch((cause: unknown) =>
          logger.warn("[ext-sources] open verification url failed", cause),
        );
        const expiresInSecs = started.expiresInSecs ?? null;
        setDevice({
          ...base,
          phase: "device",
          verificationUrl: started.verificationUrl,
          expiresInSecs,
        });
      } else if (step === "setup") {
        setDevice({ ...base, phase: "setup", verificationUrl: "", expiresInSecs: null });
      } else {
        setDevice(null);
        ctl.markTerminalLogin(view.id);
      }
    } catch (cause: unknown) {
      if (CommandError.is(cause) && cause.code === LOCAL_CLI_CATALOG_LOGIN_FAILED) {
        setFlag(view.id, { loginFailed: true });
      }
      setError(cliErrorText(cause, tSkills));
    }
  };

  const loginView = (view: CliCatalogView) => void login(view, view.hasSetup ? "setup" : null);
  const continueLogin = () => {
    const view = device && data.catalog.find((item) => item.id === device.catalogId);
    if (view) void login(view, null);
  };

  return (
    <SettingsTabLayout>
      <div data-testid={EXT_TEST_ID.page} className="space-y-6">
        <ExtSourcesHeader />
        <SettingsSection
          title={t(`${EXT_I18N}.tools.title`)}
          description={t(`${EXT_I18N}.tools.desc`)}
        >
          {data.catalog.map((view) => (
            <ExtToolCard
              key={view.id}
              view={view}
              name={nameOf(view)}
              state={toolStateOf(view, data.auth[view.id], flags[view.id])}
              auth={data.auth[view.id]}
              entry={registeredEntry(view, data.tools)}
              sources={sourcesOf(view, data.sources)}
              onInstall={() => setInstalling(view)}
              onLogin={() => loginView(view)}
              onRecheck={() => ctl.recheck(view.id)}
              onToolEnabled={ctl.setToolEnabled}
              onSourceEnabled={ctl.setSourceEnabled}
              onSourceRefresh={ctl.refreshSource}
            />
          ))}
        </SettingsSection>
        <SettingsStatusLine message={error} tone="error" />
        <ExtSourcesFootnote />
      </div>
      {installing ? (
        <ExtInstallDialog
          view={installing}
          name={nameOf(installing)}
          installedVersion={registeredEntry(installing, data.tools)?.version ?? null}
          onClose={() => setInstalling(null)}
          onInstallingChange={(busy) => setFlag(installing.id, { installing: busy })}
        />
      ) : null}
      {device ? (
        <ExtLoginDialog login={device} onClose={() => setDevice(null)} onContinue={continueLogin} />
      ) : null}
    </SettingsTabLayout>
  );
}
