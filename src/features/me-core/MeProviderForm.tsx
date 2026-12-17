import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { FIELD_SELECT_CLASS, FIELD_TEXT_INPUT_CLASS } from "../../shared/ui/fieldControlStyles";
import { InlineAlert } from "../../shared/ui/InlineAlert";
import { SecretInput } from "../../shared/ui/SecretInput";
import {
  SETTINGS_GHOST_BUTTON_CLASS,
  SETTINGS_PRIMARY_BUTTON_CLASS,
} from "../settings/ui/settingsStyles";
import type { MeProviderType, MeTestResult } from "./meCoreTypes";
import { MeSetupError, setupMeProvider } from "./meProviderSetup";
import { ME_DOT_TONE, MeStatusDot } from "./MeStatusDot";
import {
  basicFields,
  configFromValues,
  fieldOfIssuePath,
  isValidModelId,
  isValidProviderId,
  needsKey,
  suggestModelId,
  suggestProviderId,
  type MeField,
} from "./meSchemaFields";

type Values = Record<string, string | boolean>;

function Row({
  label,
  hint,
  error,
  children,
}: {
  label: string;
  hint?: string;
  error?: string;
  children: React.ReactNode;
}) {
  return (
    <label className="block space-y-1">
      <span className="text-caption font-medium text-fg-secondary">{label}</span>
      {children}
      {error ? (
        <MeStatusDot tone={ME_DOT_TONE.ERROR} className="flex">
          {error}
        </MeStatusDot>
      ) : null}
      {!error && hint ? <span className="block text-caption text-fg-subtle">{hint}</span> : null}
    </label>
  );
}

function SchemaInput({
  field,
  value,
  onChange,
}: {
  field: MeField;
  value: string | boolean | undefined;
  onChange: (v: string | boolean) => void;
}) {
  const p = field.property;
  if (field.kind === "boolean") {
    const checked = typeof value === "boolean" ? value : p.default === true;
    return <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />;
  }
  if (field.kind === "enum") {
    return (
      <select
        className={FIELD_SELECT_CLASS}
        value={String(value ?? p.default ?? "")}
        onChange={(e) => onChange(e.target.value)}
      >
        {(p.enum ?? []).map((item) => (
          <option key={item} value={item}>
            {p["x-enum-labels"]?.[item] ?? item}
          </option>
        ))}
      </select>
    );
  }
  return (
    <input
      className={FIELD_TEXT_INPUT_CLASS}
      inputMode={field.kind === "integer" ? "numeric" : undefined}
      placeholder={p["x-placeholder"] ?? ""}
      value={typeof value === "string" ? value : ""}
      onChange={(e) => onChange(e.target.value)}
    />
  );
}

/**
 * 添加供应商（首次使用时就是向导）：选类型 → 按核心给的 schema 填基础字段 → Key → 第一个模型 → 保存并测试。
 * 字段、默认值、占位符全部来自 `GET /v1/config/provider-types`，不按供应商写分支。
 */
export function MeProviderForm({
  types,
  takenIds,
  onDone,
  onCancel,
}: {
  types: MeProviderType[];
  takenIds: ReadonlySet<string>;
  /** 供应商已经建好；`warning` 是后面哪一步（Key / 模型 / 测试）没成的说明，由列表里的这一行接着处理。 */
  onDone: (result: MeTestResult | null, warning?: string) => void;
  onCancel?: () => void;
}) {
  const { t } = useTranslation("settings");
  const [typeName, setTypeName] = useState(types[0]?.type ?? "");
  const type = types.find((item) => item.type === typeName);
  const [id, setId] = useState(() => suggestProviderId(typeName, takenIds));
  const [name, setName] = useState("");
  const [values, setValues] = useState<Values>({});
  const [secret, setSecret] = useState("");
  const [upstream, setUpstream] = useState("");
  const [modelId, setModelId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const fields = useMemo(() => basicFields(type?.provider_schema), [type]);
  const upstreamField = useMemo(
    () => basicFields(type?.model_schema).find((f) => f.kind === "string") ?? null,
    [type],
  );

  const pickType = (next: string) => {
    setTypeName(next);
    setId(suggestProviderId(next, takenIds));
    setValues({});
    setFieldErrors({});
  };
  const missingRequired = fields.some(
    (f) => f.required && f.kind !== "boolean" && !String(values[f.name] ?? "").trim(),
  );
  const effectiveModelId = modelId || suggestModelId(upstream);
  const invalid =
    !type ||
    !isValidProviderId(id) ||
    takenIds.has(id) ||
    missingRequired ||
    (needsKey(type) && !secret.trim()) ||
    (upstream.trim() !== "" && !isValidModelId(effectiveModelId));

  const submit = async () => {
    if (!type || invalid) return;
    setBusy(true);
    setError(null);
    setFieldErrors({});
    try {
      const result = await setupMeProvider({
        type,
        id,
        name,
        config: configFromValues(fields, values),
        secret,
        modelId: effectiveModelId,
        upstreamField: upstreamField?.name ?? null,
        upstreamModel: upstream,
      });
      onDone(result);
    } catch (reason) {
      const setup = reason instanceof MeSetupError ? reason : null;
      const message = reason instanceof Error ? reason.message : String(reason);
      if (setup && setup.step !== "provider") {
        // 供应商已写进配置：再点保存会重名，收起表单交给列表行（更换 Key、测试）。
        onDone(
          null,
          t(setup.step === "key" ? "meCore.form.keyFailed" : "meCore.form.partial", { message }),
        );
        return;
      }
      const marks: Record<string, string> = {};
      for (const issue of setup?.fieldIssues ?? []) {
        const field = fieldOfIssuePath(issue.path);
        if (field && issue.message) marks[field] = issue.message;
      }
      setFieldErrors(marks);
      setError(t("meCore.form.failed", { message }));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3" data-testid="me-provider-form">
      <Row label={t("meCore.form.type")} hint={type?.description}>
        <select
          className={FIELD_SELECT_CLASS}
          value={typeName}
          onChange={(e) => pickType(e.target.value)}
        >
          {types.map((item) => (
            <option key={item.type} value={item.type}>
              {item.label}
            </option>
          ))}
        </select>
      </Row>
      <Row label={t("meCore.form.id")} hint={t("meCore.form.idHint")} error={fieldErrors.id}>
        <input
          className={FIELD_TEXT_INPUT_CLASS}
          value={id}
          onChange={(e) => setId(e.target.value.trim())}
        />
      </Row>
      <Row label={t("meCore.form.name")} error={fieldErrors.name}>
        <input
          className={FIELD_TEXT_INPUT_CLASS}
          placeholder={type?.label ?? ""}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </Row>
      {fields.map((field) => (
        <Row
          key={field.name}
          label={field.property.title ?? field.name}
          hint={field.property.description}
          error={fieldErrors[field.name]}
        >
          <SchemaInput
            field={field}
            value={values[field.name]}
            onChange={(v) => setValues((prev) => ({ ...prev, [field.name]: v }))}
          />
        </Row>
      ))}
      {needsKey(type) ? (
        <Row label={t("meCore.form.key")} hint={t("meCore.form.keyHint")}>
          <SecretInput
            className={FIELD_TEXT_INPUT_CLASS}
            autoComplete="off"
            value={secret}
            onChange={(e) => setSecret(e.target.value)}
          />
        </Row>
      ) : null}
      {upstreamField ? (
        <>
          <Row
            label={upstreamField.property.title ?? upstreamField.name}
            hint={upstreamField.property.description}
          >
            <input
              className={FIELD_TEXT_INPUT_CLASS}
              value={upstream}
              onChange={(e) => setUpstream(e.target.value)}
            />
          </Row>
          {upstream.trim() ? (
            <Row label={t("meCore.form.modelId")} error={fieldErrors.model_id}>
              <input
                className={FIELD_TEXT_INPUT_CLASS}
                value={effectiveModelId}
                onChange={(e) => setModelId(e.target.value.trim())}
              />
            </Row>
          ) : null}
        </>
      ) : null}
      {error ? (
        <InlineAlert tone="danger" role="alert">
          {error}
        </InlineAlert>
      ) : null}
      <p className="text-caption text-fg-subtle">{t("meCore.form.commentsNote")}</p>
      <div className="flex justify-end gap-2">
        {onCancel ? (
          <button
            type="button"
            className={SETTINGS_GHOST_BUTTON_CLASS}
            disabled={busy}
            onClick={onCancel}
          >
            {t("meCore.form.cancel")}
          </button>
        ) : null}
        <button
          type="button"
          className={SETTINGS_PRIMARY_BUTTON_CLASS}
          disabled={busy || invalid}
          onClick={() => void submit()}
        >
          {t(busy ? "meCore.form.saving" : "meCore.form.submit")}
        </button>
      </div>
    </div>
  );
}
