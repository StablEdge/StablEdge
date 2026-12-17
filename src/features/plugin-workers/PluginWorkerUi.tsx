import { useTranslation } from "react-i18next";
import type { GlobalWorkerManifest } from "../../platform/pluginWorkers";

export function EmptyState({ text }: { text: string }) {
  return (
    <div className="rounded-xl border border-dashed border-line p-5 text-center text-caption text-fg-muted">
      {text}
    </div>
  );
}

export function StatusBadge({
  enabled,
  t,
}: {
  enabled: boolean;
  t: ReturnType<typeof useTranslation>["t"];
}) {
  return (
    <span
      className={`rounded-full px-2 py-0.5 text-micro font-medium ${
        enabled ? "bg-success-soft text-success" : "bg-surface-active text-fg-muted"
      }`}
    >
      {enabled ? t("pluginWorkers.status.enabled") : t("pluginWorkers.status.disabled")}
    </span>
  );
}

export function ManifestPreview({
  manifest,
  t,
}: {
  manifest: GlobalWorkerManifest;
  t: ReturnType<typeof useTranslation>["t"];
}) {
  return (
    <dl className="grid grid-cols-[auto,1fr] gap-x-3 gap-y-2 text-caption">
      <dt className="text-fg-muted">{t("pluginWorkers.service")}</dt>
      <dd className="text-fg">
        {manifest.name} · {manifest.service_id}@{manifest.version}
      </dd>
      <dt className="text-fg-muted">{t("pluginWorkers.publisher")}</dt>
      <dd className="break-all text-fg">
        {manifest.publisher} · {manifest.publisher_key_id}
      </dd>
      <dt className="text-fg-muted">{t("pluginWorkers.methods")}</dt>
      <dd className="text-fg">{(manifest.methods ?? []).join(", ")}</dd>
      <dt className="text-fg-muted">{t("pluginWorkers.permissions")}</dt>
      <dd className="text-fg">
        {(manifest.permissions ?? []).join(", ") || t("pluginWorkers.none")}
      </dd>
      <dt className="text-fg-muted">{t("pluginWorkers.resources")}</dt>
      <dd className="text-fg">
        {manifest.resource_limits.memory_mb} MB · {manifest.resource_limits.cpu_percent}% CPU ·{" "}
        {manifest.resource_limits.max_concurrency}×
      </dd>
    </dl>
  );
}
