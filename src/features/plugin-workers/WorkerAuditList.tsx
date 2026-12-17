import { useTranslation } from "react-i18next";
import type { WorkerAuditRecord } from "../../platform/pluginWorkers";
import {
  STUDIO_PREVIEW_CONFIRM_PLUGIN_ID,
  STUDIO_PREVIEW_PLUGIN_ID,
  WORKER_AUDIT_LAYER,
} from "../plugin-studio/studioPreviewConstants";
import { EmptyState } from "./PluginWorkerUi";
import { servicePolicyErrorKey } from "./servicePolicy";

/** 宿主保留 id 的可读名：审计行里不直接露出 `__studio-preview` 这类内部 id。 */
const RESERVED_PLUGIN_LABEL_KEYS: Readonly<Record<string, string>> = {
  [STUDIO_PREVIEW_PLUGIN_ID]: "pluginWorkers.audit.studioPreviewPlugin",
  [STUDIO_PREVIEW_CONFIRM_PLUGIN_ID]: "pluginWorkers.audit.studioPreviewConfirmPlugin",
};

/** 缺少 Worker / 服务时的占位。 */
const EMPTY_FIELD = "—";
const SUBJECT_SEPARATOR = " · ";

/** 层级的可读名；`plugin` / `global` 仍按原值显示。 */
const LAYER_LABEL_KEYS: Readonly<Record<string, string>> = {
  [WORKER_AUDIT_LAYER.STUDIO_PREVIEW_CONFIRM]: "pluginWorkers.audit.layerStudioPreviewConfirm",
};

/** Worker 调用审计流：每行一次调用的层级、策略、耗时与结果。 */
export function WorkerAuditList({ audits }: { audits: WorkerAuditRecord[] }) {
  const { t } = useTranslation("workspace");
  const { t: tKb } = useTranslation("kb");
  const pluginLabel = (pluginId: string) =>
    Object.hasOwn(RESERVED_PLUGIN_LABEL_KEYS, pluginId)
      ? t(RESERVED_PLUGIN_LABEL_KEYS[pluginId])
      : pluginId;
  const layerLabel = (layer: string) =>
    Object.hasOwn(LAYER_LABEL_KEYS, layer) ? t(LAYER_LABEL_KEYS[layer]) : layer;
  const subject = (audit: WorkerAuditRecord) =>
    [
      pluginLabel(audit.plugin_id),
      audit.worker_id ?? audit.service_id ?? EMPTY_FIELD,
      audit.method,
    ].join(SUBJECT_SEPARATOR);

  if (audits.length === 0) return <EmptyState text={t("pluginWorkers.audit.empty")} />;

  return (
    <div className="max-h-72 overflow-auto rounded-xl border border-line">
      <ul className="divide-y divide-line">
        {audits.map((audit) => (
          <li key={audit.audit_id} className="grid gap-1 p-3 text-caption md:grid-cols-[1fr,auto]">
            <div className="min-w-0">
              <div className="truncate text-fg">{subject(audit)}</div>
              <div className="text-micro text-fg-muted">
                {layerLabel(audit.layer)} · {audit.policy} · {audit.duration_ms} ms
              </div>
            </div>
            <div className={audit.error_code ? "text-danger" : "text-success"}>
              {audit.status}
              {audit.error_code ? ` · ${audit.error_code}` : ""}
              <ServicePolicyHint code={audit.error_code} t={tKb} />
              <div className="text-micro text-fg-muted">
                {new Date(audit.created_at).toLocaleString()}
              </div>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** 「本电脑模式」服务权限被拒时补一句白话（NOT_GRANTED 会指到插件详情的授权入口）。 */
function ServicePolicyHint({ code, t }: { code: string | null; t: (key: string) => string }) {
  const key = servicePolicyErrorKey(code);
  if (!key) return null;
  return <div className="max-w-xs text-micro text-danger">{t(key)}</div>;
}
