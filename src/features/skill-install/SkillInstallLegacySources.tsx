import { useTranslation } from "react-i18next";
import { EXTERNAL_SOURCE_LABELS, type LegacySource } from "./skillInstallConstants";

interface SkillInstallLegacySourcesProps {
  sources: LegacySource[];
  onSelect: (path: string) => void;
}

/** 检测到的旧版 / 外部 Skill 目录，点一项即按本地目录预览。 */
export function SkillInstallLegacySources({ sources, onSelect }: SkillInstallLegacySourcesProps) {
  const { t } = useTranslation("skills");
  return (
    <div className="space-y-2 rounded-xl bg-surface-active p-3">
      <p className="text-caption font-medium text-fg-secondary">{t("install.legacyDetected")}</p>
      {sources.map((source) => (
        <button
          key={source.path}
          type="button"
          onClick={() => onSelect(source.path)}
          className="block w-full rounded-lg bg-surface px-3 py-2 text-left hover:bg-surface-hover"
        >
          {EXTERNAL_SOURCE_LABELS[source.location_type] ? (
            <span className="mb-1 inline-flex rounded bg-brand-500/10 px-1.5 py-0.5 text-micro font-medium text-brand-500">
              {EXTERNAL_SOURCE_LABELS[source.location_type]}
            </span>
          ) : null}
          <span className="block break-all font-mono text-caption text-fg">{source.path}</span>
          <span className="mt-0.5 block text-micro text-fg-muted">
            {t("install.legacyCandidateCount", { count: source.candidate_count })}
          </span>
        </button>
      ))}
    </div>
  );
}
