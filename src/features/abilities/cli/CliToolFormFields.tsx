import { useTranslation } from "react-i18next";
import { FIELD_TEXT_INPUT_CLASS } from "../../../shared/ui/fieldControlStyles";
import { SegmentedChoice } from "../../../shared/ui/SegmentedChoice";
import type { CliFormIssues, CliToolForm } from "./cliForm";
import { CliFormField } from "./CliFormField";
import { CliNpxFields } from "./CliNpxFields";
import {
  CLI_SECRET_ENV_ROWS,
  CLI_SOURCE_KIND,
  CLI_SOURCE_LOCKED_CLASS,
  CLI_SUMMARY_ROWS,
  type CliSourceKind,
} from "./constants";

export interface CliToolFormFieldsProps {
  form: CliToolForm;
  /** 编辑时名字是主键，不能改。 */
  editing: boolean;
  /** 用户点过提交之后才显示校验提示，免得一打开就满屏报错。 */
  issues: CliFormIssues | null;
  onChange: (next: CliToolForm) => void;
}

/**
 * 添加 / 编辑 CLI 的表单字段：名称、来源（本机路径 / npx 包，二者互斥）、用途说明、密钥环境变量名。
 * 选 npx 时隐藏路径，提交时也不带路径（见 `cliForm.ts`）；编辑时来源锁定。
 */
export function CliToolFormFields({ form, editing, issues, onChange }: CliToolFormFieldsProps) {
  const { t } = useTranslation("skills");
  const set = <K extends keyof CliToolForm>(key: K, value: CliToolForm[K]) =>
    onChange({ ...form, [key]: value });
  const npx = form.sourceKind === CLI_SOURCE_KIND.NPX;
  const envError =
    issues && issues.badEnvNames.length > 0
      ? t("cli.form.envNamesInvalid", { names: issues.badEnvNames.join(", ") })
      : undefined;

  return (
    <div className="space-y-3">
      <CliFormField
        label={t("cli.form.name")}
        hint={t("cli.form.nameHint")}
        error={issues?.nameInvalid ? t("cli.form.nameInvalid") : undefined}
      >
        <input
          value={form.name}
          disabled={editing}
          onChange={(event) => set("name", event.target.value)}
          spellCheck={false}
          className={`${FIELD_TEXT_INPUT_CLASS} font-mono`}
        />
      </CliFormField>
      {/* 来源创建后不能改（W4a 契约 §2.1）：编辑时用 fieldset 原生禁用整组按钮。 */}
      <fieldset disabled={editing} className={editing ? CLI_SOURCE_LOCKED_CLASS : undefined}>
        <SegmentedChoice<CliSourceKind>
          value={form.sourceKind}
          onChange={(value) => {
            if (!editing) set("sourceKind", value);
          }}
          ariaLabel={t("cli.form.sourceKind")}
          options={[
            { value: CLI_SOURCE_KIND.PATH, label: t("cli.form.sourceKindPath") },
            { value: CLI_SOURCE_KIND.NPX, label: t("cli.form.sourceKindNpx") },
          ]}
        />
        {editing && <p className="mt-1 text-micro text-fg-subtle">{t("cli.npx.sourceLocked")}</p>}
      </fieldset>
      {npx ? (
        <CliNpxFields
          npxSpec={form.npxSpec}
          runInstallScripts={form.runInstallScripts}
          specInvalid={issues?.npxSpecInvalid ?? false}
          onChange={(patch) => onChange({ ...form, ...patch })}
        />
      ) : (
        <CliFormField label={t("cli.form.path")} hint={t("cli.form.pathHint")}>
          <input
            value={form.path}
            onChange={(event) => set("path", event.target.value)}
            spellCheck={false}
            className={`${FIELD_TEXT_INPUT_CLASS} font-mono`}
          />
        </CliFormField>
      )}
      <CliFormField label={t("cli.form.summary")}>
        <textarea
          value={form.summary}
          rows={CLI_SUMMARY_ROWS}
          onChange={(event) => set("summary", event.target.value)}
          className={FIELD_TEXT_INPUT_CLASS}
        />
      </CliFormField>
      <CliFormField
        label={t("cli.form.envNames")}
        hint={t("cli.form.envNamesHint")}
        error={envError}
      >
        <textarea
          value={form.secretEnvNames}
          rows={CLI_SECRET_ENV_ROWS}
          onChange={(event) => set("secretEnvNames", event.target.value)}
          spellCheck={false}
          className={`${FIELD_TEXT_INPUT_CLASS} font-mono`}
        />
      </CliFormField>
      <p className="text-caption text-fg-muted">{t("cli.form.secretNotice")}</p>
    </div>
  );
}
