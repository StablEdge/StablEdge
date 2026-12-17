import { useTranslation } from "react-i18next";
import { FIELD_TEXT_INPUT_CLASS } from "../../../shared/ui/fieldControlStyles";
import { Switch } from "../../../shared/ui/Switch";
import { McpCredentialRows } from "./McpCredentialRows";
import type { McpAddForm } from "./mcpDraftText";

/** 开关行：说明文字在左，开关在右；`danger` 的说明用警示色。 */
function ToggleRow({
  label,
  hint,
  checked,
  danger = false,
  onChange,
}: {
  label: string;
  hint: string;
  checked: boolean;
  danger?: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <div className="flex items-start justify-between gap-3">
      <span className="min-w-0 space-y-0.5">
        <span className="block text-caption text-fg">{label}</span>
        <span
          className={`block text-micro ${danger && checked ? "text-warning" : "text-fg-subtle"}`}
        >
          {hint}
        </span>
      </span>
      <Switch checked={checked} onChange={onChange} ariaLabel={label} />
    </div>
  );
}

/**
 * 远程（Streamable HTTP）表单：URL、请求头两栏输入（含 Bearer 快捷类型）、代理与内网开关。
 * 值用密码框输入，只进导入文本，由宿主移入钥匙串，之后在「密钥」页只显示已保存 / 未保存。
 */
export function McpRemoteFormFields({
  form,
  onChange,
}: {
  form: McpAddForm;
  onChange: (next: McpAddForm) => void;
}) {
  const { t } = useTranslation("skills");
  const set = <K extends keyof McpAddForm>(key: K, value: McpAddForm[K]) =>
    onChange({ ...form, [key]: value });
  return (
    <>
      <label className="block space-y-1">
        <span className="text-caption text-fg-muted">{t("mcp.form.url")}</span>
        <input
          value={form.url}
          onChange={(event) => set("url", event.target.value)}
          spellCheck={false}
          placeholder={t("mcp.form.urlPlaceholder")}
          className={`${FIELD_TEXT_INPUT_CLASS} font-mono`}
        />
      </label>
      <div className="space-y-1.5">
        <span className="block text-caption text-fg-muted">{t("mcp.form.headers")}</span>
        <McpCredentialRows
          rows={form.credentials}
          transport={form.transport}
          onChange={(rows) => set("credentials", rows)}
        />
        <span className="block text-micro text-fg-subtle">{t("mcp.form.headersHint")}</span>
      </div>
      <ToggleRow
        label={t("mcp.form.noSystemProxy")}
        hint={t("mcp.form.noSystemProxyHint")}
        checked={form.noSystemProxy}
        onChange={(next) => set("noSystemProxy", next)}
      />
      <ToggleRow
        label={t("mcp.form.allowPrivateNetwork")}
        hint={t("mcp.form.allowPrivateNetworkHint")}
        checked={form.allowPrivateNetwork}
        danger
        onChange={(next) => set("allowPrivateNetwork", next)}
      />
    </>
  );
}
