import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { FIELD_TEXT_INPUT_CLASS } from "../../../shared/ui/fieldControlStyles";
import { SegmentedChoice } from "../../../shared/ui/SegmentedChoice";
import { TRANSPORT_HTTP, TRANSPORT_SSE, TRANSPORT_STDIO } from "./constants";
import type { McpAddForm, McpFormTransport } from "./mcpDraftText";
import { McpRemoteFormFields } from "./McpRemoteFormFields";
import { McpCredentialRows } from "./McpCredentialRows";

const MULTILINE_ROWS = 3;

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <label className="block space-y-1">
      <span className="text-caption text-fg-muted">{label}</span>
      {children}
      {hint && <span className="block text-micro text-fg-subtle">{hint}</span>}
    </label>
  );
}

/** 「添加」表单字段：stdio 填命令 / 参数 / 目录 / 环境变量，远程见 {@link McpRemoteFormFields}。 */
export function McpAddFormFields({
  form,
  onChange,
}: {
  form: McpAddForm;
  onChange: (next: McpAddForm) => void;
}) {
  const { t } = useTranslation("skills");
  const set = <K extends keyof McpAddForm>(key: K, value: McpAddForm[K]) =>
    onChange({ ...form, [key]: value });
  const stdio = form.transport === TRANSPORT_STDIO;
  return (
    <div className="space-y-3">
      <Field label={t("mcp.form.name")}>
        <input
          value={form.name}
          onChange={(event) => set("name", event.target.value)}
          className={FIELD_TEXT_INPUT_CLASS}
        />
      </Field>
      <SegmentedChoice<McpFormTransport>
        value={form.transport}
        onChange={(value) => set("transport", value)}
        ariaLabel={t("mcp.form.transport")}
        options={[
          { value: TRANSPORT_STDIO, label: t("mcp.transport.stdio") },
          { value: TRANSPORT_HTTP, label: t("mcp.transport.http") },
          { value: TRANSPORT_SSE, label: t("mcp.transport.sse") },
        ]}
      />
      {stdio ? (
        <>
          <Field label={t("mcp.form.command")}>
            <input
              value={form.command}
              onChange={(event) => set("command", event.target.value)}
              spellCheck={false}
              className={`${FIELD_TEXT_INPUT_CLASS} font-mono`}
            />
          </Field>
          <Field label={t("mcp.form.args")} hint={t("mcp.form.argsHint")}>
            <textarea
              value={form.args}
              rows={MULTILINE_ROWS}
              onChange={(event) => set("args", event.target.value)}
              spellCheck={false}
              className={`${FIELD_TEXT_INPUT_CLASS} font-mono`}
            />
          </Field>
          <Field label={t("mcp.form.cwd")}>
            <input
              value={form.cwd}
              onChange={(event) => set("cwd", event.target.value)}
              spellCheck={false}
              className={`${FIELD_TEXT_INPUT_CLASS} font-mono`}
            />
          </Field>
          <Field label={t("mcp.form.env")} hint={t("mcp.form.envHint")}>
            <textarea
              value={form.env}
              rows={MULTILINE_ROWS}
              onChange={(event) => set("env", event.target.value)}
              spellCheck={false}
              className={`${FIELD_TEXT_INPUT_CLASS} font-mono`}
            />
          </Field>
          <div className="space-y-1.5">
            <span className="block text-caption text-fg-muted">{t("mcp.credential.envTitle")}</span>
            <McpCredentialRows
              rows={form.credentials}
              transport={form.transport}
              onChange={(rows) => set("credentials", rows)}
            />
          </div>
        </>
      ) : (
        <McpRemoteFormFields form={form} onChange={onChange} />
      )}
    </div>
  );
}
