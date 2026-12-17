import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import type { McpServerDetail, McpServerDraft } from "../../../generated/commands";
import { FIELD_COMPACT_INPUT_CLASS } from "../../../shared/ui/fieldControlStyles";
import { InlineAlert } from "../../../shared/ui/InlineAlert";
import { PAGE_PRIMARY_BUTTON_CLASS } from "../../../shared/ui/pageHeaderStyles";
import { Switch } from "../../../shared/ui/Switch";
import { TRANSPORT_STDIO } from "./constants";
import { mcpApi, mcpErrorText } from "./mcpApi";
import { McpCredentialMeta } from "./McpCredentialRows";

const ARG_ROWS = 4;

interface EditableFields {
  name: string;
  description: string;
  command: string;
  args: string;
  cwd: string;
  url: string;
  noSystemProxy: boolean;
  allowPrivateNetwork: boolean;
}

function fieldsOf(draft: McpServerDraft): EditableFields {
  return {
    name: draft.name,
    description: draft.description ?? "",
    command: draft.command ?? "",
    args: (draft.args ?? []).join("\n"),
    cwd: draft.cwd ?? "",
    url: draft.url ?? "",
    noSystemProxy: draft.noSystemProxy ?? false,
    allowPrivateNetwork: draft.allowPrivateNetwork ?? false,
  };
}

function optional(value: string): string | null {
  return value.trim() ? value.trim() : null;
}

/**
 * 概览里的配置编辑。环境变量与请求头的值不在这里显示也不在这里改（可能是密钥），
 * 原样保留；密钥在「密钥」标签设置。改了启动相关字段（含远程的代理 / 内网开关），
 * 宿主会让服务器回到「待信任」。
 */
export function McpConfigEditor({
  detail,
  onSaved,
}: {
  detail: McpServerDetail;
  onSaved: () => void;
}) {
  const { t } = useTranslation("skills");
  const draft = detail.record.draft;
  const [fields, setFields] = useState<EditableFields>(() => fieldsOf(draft));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setFields(fieldsOf(draft)), [draft]);

  const stdio = (draft.transport ?? TRANSPORT_STDIO) === TRANSPORT_STDIO;
  const dirty = JSON.stringify(fields) !== JSON.stringify(fieldsOf(draft));
  const set = <K extends keyof EditableFields>(key: K, value: EditableFields[K]) =>
    setFields((prev) => ({ ...prev, [key]: value }));

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const next: McpServerDraft = {
        ...draft,
        name: fields.name.trim(),
        description: optional(fields.description),
        ...(stdio
          ? {
              command: optional(fields.command),
              args: fields.args
                .split(/\r?\n/)
                .map((line) => line.trim())
                .filter(Boolean),
              cwd: optional(fields.cwd),
            }
          : {
              url: optional(fields.url),
              noSystemProxy: fields.noSystemProxy,
              allowPrivateNetwork: fields.allowPrivateNetwork,
            }),
      };
      await mcpApi.upsertServer(detail.record.id, next);
      onSaved();
    } catch (e) {
      setError(mcpErrorText(e));
    } finally {
      setBusy(false);
    }
  };

  const toggle = (key: "noSystemProxy" | "allowPrivateNetwork", label: string) => (
    <div className="flex items-center justify-between gap-3">
      <span className="text-caption text-fg-muted">{label}</span>
      <Switch checked={fields[key]} onChange={(next) => set(key, next)} ariaLabel={label} />
    </div>
  );

  const input = (
    key: "name" | "description" | "command" | "cwd" | "url",
    label: string,
    mono = false,
  ) => (
    <label className="block space-y-1">
      <span className="text-caption text-fg-muted">{label}</span>
      <input
        value={fields[key]}
        onChange={(event) => set(key, event.target.value)}
        spellCheck={false}
        className={`${FIELD_COMPACT_INPUT_CLASS} ${mono ? "font-mono" : ""}`}
      />
    </label>
  );

  const envNames = Object.keys(draft.env ?? {});
  const headerNames = Object.keys(draft.headers ?? {});
  return (
    <section className="space-y-2 border-t border-line pt-4">
      <h4 className="text-body font-medium text-fg">{t("mcp.config.title")}</h4>
      {input("name", t("mcp.form.name"))}
      {input("description", t("mcp.config.description"))}
      {stdio ? (
        <>
          {input("command", t("mcp.form.command"), true)}
          <label className="block space-y-1">
            <span className="text-caption text-fg-muted">{t("mcp.form.args")}</span>
            <textarea
              value={fields.args}
              rows={ARG_ROWS}
              onChange={(event) => set("args", event.target.value)}
              spellCheck={false}
              className={`${FIELD_COMPACT_INPUT_CLASS} font-mono`}
            />
          </label>
          {input("cwd", t("mcp.form.cwd"), true)}
        </>
      ) : (
        <>
          {input("url", t("mcp.form.url"), true)}
          {toggle("noSystemProxy", t("mcp.form.noSystemProxy"))}
          {toggle("allowPrivateNetwork", t("mcp.form.allowPrivateNetwork"))}
        </>
      )}
      {(envNames.length > 0 || headerNames.length > 0) && (
        <p className="text-micro text-fg-subtle">
          {t("mcp.config.valuesHidden", { names: [...envNames, ...headerNames].join(", ") })}
        </p>
      )}
      {detail.secrets.length > 0 && (
        <ul className="space-y-1" data-testid="mcp-config-credentials">
          {detail.secrets.map((item) => (
            <li key={item.key} className="flex flex-wrap items-center gap-2">
              <code className="font-mono text-caption text-fg">{item.name}</code>
              <McpCredentialMeta kind={item.kind} source={item.source} set={item.set} />
            </li>
          ))}
          <li className="text-micro text-fg-subtle">{t("mcp.credential.editInSecretsTab")}</li>
        </ul>
      )}
      <p className="text-micro text-fg-subtle">{t("mcp.config.retrustHint")}</p>
      {error && (
        <InlineAlert tone="danger" role="alert">
          {error}
        </InlineAlert>
      )}
      <div className="flex justify-end">
        <button
          type="button"
          onClick={() => void save()}
          disabled={busy || !dirty || !fields.name.trim()}
          className={PAGE_PRIMARY_BUTTON_CLASS}
        >
          {t("mcp.config.save")}
        </button>
      </div>
    </section>
  );
}
