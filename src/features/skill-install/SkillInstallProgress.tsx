import { useTranslation } from "react-i18next";
import { Loader2 } from "../../shared/ui/icons";
import {
  SKILL_INSTALL_PROGRESS_PHASE,
  type SkillInstallProgressPayload,
} from "../../platform/abilityEvents";
import { formatBytes } from "../../shared/format/bytes";
import { PROGRESS_PERCENT_MAX, SLOW_HINT_MIN_ITEMS } from "./skillInstallConstants";
import { useSkillInstallProgress } from "./useSkillInstallProgress";

interface SkillInstallProgressProps {
  phase: "previewing" | "installing";
  /** 安装阶段所选的个数；大于 1 时用批量文案。 */
  installCount?: number;
}

interface ProgressDetail {
  key:
    | "install.progress.downloading"
    | "install.progress.downloadingUnknown"
    | "install.progress.extracting"
    | "install.progress.verifying";
  values: { processed: string | number; total: string | number };
}

/** 宿主进度的一行说明：下载按字节，解包 / 校验按「N/总数」。 */
function progressDetail({ phase, processed, total }: SkillInstallProgressPayload): ProgressDetail {
  if (phase === SKILL_INSTALL_PROGRESS_PHASE.downloading) {
    const values = { processed: formatBytes(processed), total: formatBytes(total) };
    return {
      key: total > 0 ? "install.progress.downloading" : "install.progress.downloadingUnknown",
      values,
    };
  }
  return {
    key:
      phase === SKILL_INSTALL_PROGRESS_PHASE.extracting
        ? "install.progress.extracting"
        : "install.progress.verifying",
    values: { processed, total },
  };
}

function progressPercent({ processed, total }: SkillInstallProgressPayload): number | null {
  if (total <= 0) return null;
  return Math.min(PROGRESS_PERCENT_MAX, (processed / total) * PROGRESS_PERCENT_MAX);
}

function showSlowHint({ phase, total }: SkillInstallProgressPayload): boolean {
  return phase === SKILL_INSTALL_PROGRESS_PHASE.downloading || total >= SLOW_HINT_MIN_ITEMS;
}

export function SkillInstallProgress({ phase, installCount = 1 }: SkillInstallProgressProps) {
  const { t } = useTranslation("skills");
  const progress = useSkillInstallProgress();
  const label =
    phase === "previewing"
      ? t("install.progress.previewing")
      : installCount > 1
        ? t("install.progress.installingMany", { count: installCount })
        : t("install.progress.installing");
  const percent = progress ? progressPercent(progress) : null;
  const detail = progress ? progressDetail(progress) : null;
  return (
    <div className="flex items-center gap-3 rounded-xl bg-surface-active px-4 py-5">
      <Loader2 size={20} className="animate-spin text-brand-500" />
      <div className="min-w-0 flex-1">
        <p className="text-body text-fg-secondary">{label}</p>
        {detail && (
          <p className="mt-1 text-caption text-fg-muted">{t(detail.key, detail.values)}</p>
        )}
        <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-surface-hover">
          {percent === null ? (
            <div className="h-full w-1/2 animate-pulse rounded-full bg-brand-500" />
          ) : (
            <div className="h-full rounded-full bg-brand-500" style={{ width: `${percent}%` }} />
          )}
        </div>
        {progress && showSlowHint(progress) && (
          <p className="mt-2 text-caption text-fg-muted">{t("install.progress.slowHint")}</p>
        )}
      </div>
    </div>
  );
}
