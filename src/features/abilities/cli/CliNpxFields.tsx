import { useTranslation } from "react-i18next";
import { FIELD_TEXT_INPUT_CLASS } from "../../../shared/ui/fieldControlStyles";
import { InlineAlert } from "../../../shared/ui/InlineAlert";
import { Switch } from "../../../shared/ui/Switch";
import type { CliToolForm } from "./cliForm";
import { CliFormField } from "./CliFormField";

export interface CliNpxFieldsProps {
  npxSpec: string;
  runInstallScripts: boolean;
  /** 用户点过提交且 npxSpec 不合规时为 true。 */
  specInvalid: boolean;
  onChange: (patch: Partial<Pick<CliToolForm, "npxSpec" | "runInstallScripts">>) => void;
}

/** 来源选「npx 包」时的字段：包写法（精确版本）与「运行安装脚本」开关（默认关，打开给风险提示）。 */
export function CliNpxFields({
  npxSpec,
  runInstallScripts,
  specInvalid,
  onChange,
}: CliNpxFieldsProps) {
  const { t } = useTranslation("skills");
  return (
    <>
      <CliFormField
        label={t("cli.npx.spec")}
        hint={t("cli.npx.specHint")}
        error={specInvalid ? t("cli.npx.specInvalid") : undefined}
      >
        <input
          value={npxSpec}
          onChange={(event) => onChange({ npxSpec: event.target.value })}
          placeholder={t("cli.npx.specPlaceholder")}
          spellCheck={false}
          className={`${FIELD_TEXT_INPUT_CLASS} font-mono`}
        />
      </CliFormField>
      <div className="flex items-center gap-2">
        <span className="mr-auto text-caption text-fg-muted">{t("cli.npx.runScripts")}</span>
        <Switch
          checked={runInstallScripts}
          onChange={(next) => onChange({ runInstallScripts: next })}
          ariaLabel={t("cli.npx.runScripts")}
          size="sm"
        />
      </div>
      {runInstallScripts && (
        <InlineAlert tone="warning" data-testid="cli-npx-risk">
          {t("cli.npx.runScriptsRisk")}
        </InlineAlert>
      )}
    </>
  );
}
