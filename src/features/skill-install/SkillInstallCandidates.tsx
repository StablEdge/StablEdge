import { useTranslation } from "react-i18next";
import { candidateWillUpdate, type SkillInstallCandidateItem } from "./skillInstallModel";

const TAG_BASE_CLASS = "shrink-0 rounded-full px-2 py-0.5 text-micro font-medium";
const TAG_UPDATE_CLASS = `${TAG_BASE_CLASS} bg-brand-soft text-brand`;
const TAG_NEW_CLASS = `${TAG_BASE_CLASS} bg-surface text-fg-muted`;

interface SkillInstallCandidatesProps {
  candidates: SkillInstallCandidateItem[];
  selectedIds: ReadonlySet<string>;
  /** 已装 Skill 的 name；同名候选标「将更新」。 */
  installedNames: ReadonlySet<string>;
  onToggle: (candidateId: string) => void;
  onToggleAll: (checked: boolean) => void;
}

/** 预览里的候选列表（多选）。 */
export function SkillInstallCandidates({
  candidates,
  selectedIds,
  installedNames,
  onToggle,
  onToggleAll,
}: SkillInstallCandidatesProps) {
  const { t } = useTranslation("skills");
  const multiple = candidates.length > 1;
  const allSelected = candidates.every((item) => selectedIds.has(item.candidate_id));
  return (
    <div>
      <div className="mb-2 flex items-center justify-between gap-3">
        <h4 className="text-caption font-medium text-fg-secondary">
          {t("install.candidates", { count: candidates.length })}
        </h4>
        {multiple && (
          <label className="flex cursor-pointer items-center gap-2 text-caption text-fg-muted">
            <span>
              {t("install.selectedCount", {
                selected: selectedIds.size,
                total: candidates.length,
              })}
            </span>
            <input
              type="checkbox"
              checked={allSelected}
              onChange={(event) => onToggleAll(event.target.checked)}
            />
            <span>{t("install.selectAll")}</span>
          </label>
        )}
      </div>
      <div className="space-y-2">
        {candidates.map((candidate) => {
          const willUpdate = candidateWillUpdate(candidate, installedNames);
          return (
            <label
              key={candidate.candidate_id}
              className="flex cursor-pointer items-start gap-2 rounded-lg bg-surface-active p-3"
            >
              <input
                type="checkbox"
                name="skill-install-candidate"
                checked={selectedIds.has(candidate.candidate_id)}
                onChange={() => onToggle(candidate.candidate_id)}
              />
              <span className="min-w-0 flex-1">
                <span className="block text-body font-medium text-fg">
                  {candidate.metadata.name}
                </span>
                <span className="block truncate text-caption text-fg-muted">
                  {candidate.relative_path}
                </span>
              </span>
              <span className={willUpdate ? TAG_UPDATE_CLASS : TAG_NEW_CLASS}>
                {t(willUpdate ? "install.candidateUpdate" : "install.candidateNew")}
              </span>
            </label>
          );
        })}
      </div>
    </div>
  );
}
