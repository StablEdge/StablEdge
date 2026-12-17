import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Terminal } from "../../../shared/ui/icons";
import { CATALOG_CLAMP_TEXT_CLASS } from "../../../components/Skills/catalogCardStyles";
import type { CliAvailableTool } from "../../../generated/commands";
import {
  CLI_DETAILS_CLASS,
  CLI_ICON_SIZE,
  CLI_MONO_LINE_CLASS,
  CLI_TEXT_LINE_CLASS,
} from "./constants";

/** 卡片标题左侧的 CLI 图标。 */
export function CliToolIcon() {
  return <Terminal size={CLI_ICON_SIZE} className="mt-1 shrink-0 text-fg-muted" />;
}

export type CliToolDetailsProps = Pick<
  CliAvailableTool,
  "summary" | "version" | "path" | "secretEnvNames"
> & {
  /** 排在路径之后的附加行：CLI 页放 npx 登记信息，已装载总览放调用方式。 */
  extra?: ReactNode;
};

/** 卡片正文：用途说明、版本、路径、附加行、密钥环境变量名（只显示名字）。CLI 页和已装载总览共用。 */
export function CliToolDetails({
  summary,
  version,
  path,
  secretEnvNames,
  extra,
}: CliToolDetailsProps) {
  const { t } = useTranslation("skills");
  const versionText = t("cli.card.version", { version: version ?? t("cli.card.unknown") });
  const envText = t("cli.card.envNames", { names: secretEnvNames.join(", ") });
  return (
    <div data-testid="cli-card-details" className={CLI_DETAILS_CLASS}>
      <p className={`${CATALOG_CLAMP_TEXT_CLASS} text-caption text-fg-muted`}>
        {summary || t("cli.card.noSummary")}
      </p>
      <p className={CLI_TEXT_LINE_CLASS} title={versionText}>
        {versionText}
      </p>
      <p data-testid="cli-card-path" className={CLI_MONO_LINE_CLASS} title={path ?? undefined}>
        {path ?? t("cli.card.noPath")}
      </p>
      {extra}
      {secretEnvNames.length > 0 && (
        <p data-testid="cli-card-env" className={CLI_MONO_LINE_CLASS} title={envText}>
          {envText}
        </p>
      )}
    </div>
  );
}
