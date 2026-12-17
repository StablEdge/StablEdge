import { useTranslation } from "react-i18next";
import { Plus, Trash2 } from "../../../shared/ui/icons";
import {
  FIELD_COMPACT_INPUT_CLASS,
  FIELD_SELECT_CLASS,
} from "../../../shared/ui/fieldControlStyles";
import { ToneTag } from "../../../shared/ui/ToneTag";
import { SETTINGS_INLINE_ACTION_BUTTON_CLASS } from "../../settings/ui/settingsStyles";
import { MCP_ICON_SIZE } from "./constants";
import { McpClientCertPicker } from "./McpClientCertPicker";
import {
  CREDENTIAL_KIND,
  CREDENTIAL_KIND_I18N_PREFIX,
  CREDENTIAL_SOURCE_I18N_PREFIX,
  type McpCredentialKindValue,
} from "./constantsCredentials";
import {
  credentialRowsProblem,
  isClientCertRow,
  kindOptions,
  newCredentialRow,
  withKind,
  type McpCredentialRow,
} from "./mcpCredentialModel";

/**
 * 类型 + 来源 + 是否已保存的小标签。两栏行里类型已由下拉显示，`kind` 不传就只显示来源与状态；
 * 只读列表（配置编辑器）传 `kind`。
 */
export function McpCredentialMeta({
  kind,
  source,
  set,
}: {
  kind?: McpCredentialKindValue;
  source: string;
  set: boolean;
}) {
  const { t } = useTranslation("skills");
  return (
    <span className="flex flex-wrap items-center gap-1.5" data-testid="mcp-credential-meta">
      {kind && <ToneTag tone="info">{t(`${CREDENTIAL_KIND_I18N_PREFIX}${kind}`)}</ToneTag>}
      <ToneTag tone="neutral">{t(`${CREDENTIAL_SOURCE_I18N_PREFIX}${source}`)}</ToneTag>
      <ToneTag tone={set ? "success" : "warning"}>
        {set ? t("mcp.credential.saved") : t("mcp.credential.unsaved")}
      </ToneTag>
    </span>
  );
}

/**
 * 两栏凭据输入：左「名称」（下面是类型下拉），右「密钥」（掩码，已保存的值不回显，只显示
 * 「已保存」占位，可重新填写覆盖）。远程请求头（含 Bearer）与本地环境变量密钥共用。
 *
 * 选「Bearer 令牌」时名称固定为 Authorization，用户只填令牌，保存时组装成 `Bearer <令牌>`。
 * 已保存的行名称不可改（改名等于删掉重建）；`onRemove` 收到被删的已保存行。
 * `allowClientCert`（远程「密钥」页）时可选「客户端证书」：右栏换成选文件，名称显示文件名。
 */
export function McpCredentialRows({
  rows,
  transport,
  onChange,
  onRemove,
  allowClientCert = false,
}: {
  rows: readonly McpCredentialRow[];
  transport: string;
  onChange: (next: McpCredentialRow[]) => void;
  onRemove?: (row: McpCredentialRow) => void;
  allowClientCert?: boolean;
}) {
  const { t } = useTranslation("skills");
  const patch = (id: string, next: (row: McpCredentialRow) => McpCredentialRow) =>
    onChange(rows.map((row) => (row.id === id ? next(row) : row)));
  const problem = credentialRowsProblem(rows, transport);

  return (
    <div className="space-y-2" data-testid="mcp-credential-rows">
      {rows.length > 0 && (
        <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] gap-2 text-micro text-fg-subtle">
          <span>{t("mcp.credential.name")}</span>
          <span>{t("mcp.credential.secret")}</span>
          <span />
        </div>
      )}
      {rows.map((row) => {
        const bearer = row.kind === CREDENTIAL_KIND.BEARER;
        const cert = isClientCertRow(row);
        const label = row.name.trim() || t("mcp.credential.name");
        // 已保存的值不回显，只给「已保存」占位；重新填写即覆盖。
        const placeholder = row.set
          ? t("mcp.credential.savedPlaceholder")
          : bearer
            ? t("mcp.credential.bearerPlaceholder")
            : t("mcp.credential.valuePlaceholder");
        return (
          <div
            key={row.id}
            data-testid="mcp-credential-row"
            className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] items-start gap-2"
          >
            <div className="min-w-0 space-y-1">
              <input
                value={row.name}
                disabled={Boolean(row.key) || bearer || cert}
                onChange={(event) => patch(row.id, (r) => ({ ...r, name: event.target.value }))}
                spellCheck={false}
                placeholder={t("mcp.credential.namePlaceholder")}
                aria-label={t("mcp.credential.nameLabel")}
                className={`${FIELD_COMPACT_INPUT_CLASS} font-mono`}
              />
              <select
                value={row.kind}
                onChange={(event) =>
                  patch(row.id, (r) => withKind(r, event.target.value as McpCredentialKindValue))
                }
                aria-label={t("mcp.credential.kindLabel", { name: label })}
                className={`${FIELD_SELECT_CLASS} w-full py-1 text-caption`}
              >
                {kindOptions(row, transport, allowClientCert).map((kind) => (
                  <option key={kind} value={kind}>
                    {t(`${CREDENTIAL_KIND_I18N_PREFIX}${kind}`)}
                  </option>
                ))}
              </select>
            </div>
            <div className="min-w-0 space-y-1">
              {cert ? (
                <McpClientCertPicker row={row} onChange={(next) => patch(row.id, () => next)} />
              ) : (
                <input
                  type="password"
                  autoComplete="off"
                  value={row.value}
                  onChange={(event) => patch(row.id, (r) => ({ ...r, value: event.target.value }))}
                  placeholder={placeholder}
                  aria-label={t("mcp.credential.valueLabel", { name: label })}
                  className={FIELD_COMPACT_INPUT_CLASS}
                />
              )}
              <McpCredentialMeta source={row.source} set={row.set} />
            </div>
            <button
              type="button"
              onClick={() => {
                onChange(rows.filter((r) => r.id !== row.id));
                if (row.key) onRemove?.(row);
              }}
              aria-label={t("mcp.credential.remove", { name: label })}
              className={SETTINGS_INLINE_ACTION_BUTTON_CLASS}
            >
              <Trash2 size={MCP_ICON_SIZE} />
            </button>
          </div>
        );
      })}
      <button
        type="button"
        onClick={() => onChange([...rows, newCredentialRow(transport, rows)])}
        className={`${SETTINGS_INLINE_ACTION_BUTTON_CLASS} inline-flex items-center gap-1`}
      >
        <Plus size={MCP_ICON_SIZE} />
        {t("mcp.credential.add")}
      </button>
      {rows.some((row) => row.kind === CREDENTIAL_KIND.BEARER) && (
        <span className="block text-micro text-fg-subtle">{t("mcp.credential.bearerHint")}</span>
      )}
      {problem && <span className="block text-micro text-danger">{t(problem)}</span>}
    </div>
  );
}
