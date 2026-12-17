/**
 * 工具行副行下面的一两句提示（S01 / S05 / S06）：按工具状态和登录方式选文案，不写平台名。
 */
import { useTranslation } from "react-i18next";
import type { CliCatalogView } from "../../../../generated/commands";
import { EXT_I18N, isRemote, LOGIN_KIND, type ToolState } from "./extSourcesModel";

const HINT_CLASS = "mt-1 text-caption text-fg-muted";
const DANGER_HINT_CLASS = "mt-1 text-caption text-danger";

export function ExtToolHint({
  view,
  state,
  installedVersion,
}: {
  view: CliCatalogView;
  state: ToolState;
  installedVersion: string | null;
}) {
  const { t } = useTranslation("settings");
  const terminal = view.login === LOGIN_KIND.TERMINAL;
  switch (state) {
    case "not_installed":
      return isRemote(view) ? null : (
        <p className={HINT_CLASS}>{t(`${EXT_I18N}.tools.adminHint`)}</p>
      );
    case "logged_out":
      return terminal ? <p className={HINT_CLASS}>{t(`${EXT_I18N}.login.terminalHint`)}</p> : null;
    case "logging_in":
      return terminal ? (
        <p className={HINT_CLASS} role="status">
          {t(`${EXT_I18N}.login.terminalOpened`)}
        </p>
      ) : null;
    case "login_failed":
      return (
        <p className={DANGER_HINT_CLASS} role="alert">
          {t(`${EXT_I18N}.login.failed.closed`)}
        </p>
      );
    case "connect_failed":
      return (
        <p className={DANGER_HINT_CLASS} role="alert">
          {t(`${EXT_I18N}.login.failed.pendingAdmin`)}
        </p>
      );
    case "unknown":
      return <p className={HINT_CLASS}>{t(`${EXT_I18N}.auth.unknownHint`)}</p>;
    case "unsupported_version":
      return (
        <>
          <p className={HINT_CLASS}>
            {t(`${EXT_I18N}.version.mismatch`, {
              bin: view.bin ?? view.id,
              version: installedVersion ?? "?",
              range: view.supported ?? "",
            })}
          </p>
          <p className={HINT_CLASS}>{t(`${EXT_I18N}.version.hint`)}</p>
        </>
      );
    default:
      return null;
  }
}
