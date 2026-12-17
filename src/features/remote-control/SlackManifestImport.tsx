import { useTranslation } from "react-i18next";
import { CopyableTemplate } from "./CopyableTemplate";
import { SLACK_BOT_SCOPES, SLACK_MANIFEST_JSON } from "./slackManifest";

export function SlackManifestImport() {
  const { t } = useTranslation("kb");
  return (
    <CopyableTemplate
      title={t("channel.flow.slack.manifestImportTitle")}
      hint={t("channel.flow.slack.manifestImportHint", { count: SLACK_BOT_SCOPES.length })}
      copyLabel={t("channel.flow.slack.copyManifest")}
      copiedLabel={t("channel.flow.slack.manifestCopied")}
      text={SLACK_MANIFEST_JSON}
    />
  );
}
