import { useCallback, useMemo, useState } from "react";
import type { SkillInstallPreview, SkillInstallPreviewRequest } from "../../platform/skillInstall";
import {
  bundleOptionAvailable,
  collectRisks,
  defaultBundleName,
  initialSelection,
  requiredHighRiskIdsFor,
  selectedCandidates,
  selectedFileCount,
  selectedFiles,
} from "./skillInstallModel";

/**
 * 预览后的选择状态：多选候选、高风险确认、「作为合集安装」与合集名。
 * 预览结果换了就用 `resetFor` 重置为默认值（契约 §3 #1 / #2）。
 */
export function useSkillInstallSelection(preview: SkillInstallPreview | null) {
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [confirmedRiskIds, setConfirmedRiskIds] = useState<Set<string>>(new Set());
  const [bundleEnabled, setBundleEnabled] = useState(false);
  const [bundleName, setBundleName] = useState("");

  const resetFor = useCallback(
    (next: SkillInstallPreview | null, source: SkillInstallPreviewRequest["source"] | null) => {
      setSelectedIds(next ? initialSelection(next) : new Set());
      setConfirmedRiskIds(new Set());
      const offer = next ? bundleOptionAvailable(next.candidates.length) : false;
      setBundleEnabled(offer);
      setBundleName(offer && source ? defaultBundleName(source) : "");
    },
    [],
  );

  const toggle = useCallback((candidateId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(candidateId)) next.delete(candidateId);
      else next.add(candidateId);
      return next;
    });
  }, []);

  const toggleAll = useCallback(
    (checked: boolean) => {
      setSelectedIds(
        checked && preview ? new Set(preview.candidates.map((c) => c.candidate_id)) : new Set(),
      );
    },
    [preview],
  );

  const derived = useMemo(() => {
    if (!preview) {
      return { chosen: [], risks: [], files: [], fileTotal: 0, requiredRiskIds: [] as string[] };
    }
    return {
      chosen: selectedCandidates(preview, selectedIds),
      risks: collectRisks(preview, selectedIds),
      files: selectedFiles(preview, selectedIds),
      fileTotal: selectedFileCount(preview, selectedIds),
      requiredRiskIds: requiredHighRiskIdsFor(preview, selectedIds),
    };
  }, [preview, selectedIds]);

  const showBundleOption = preview ? bundleOptionAvailable(preview.candidates.length) : false;
  const trimmedBundleName = bundleName.trim();
  /** 提交用的合集名：开关关着或不可用时为 null。 */
  const effectiveBundleName = showBundleOption && bundleEnabled ? trimmedBundleName : null;
  const canCommit =
    derived.chosen.length > 0 &&
    derived.requiredRiskIds.every((riskId) => confirmedRiskIds.has(riskId)) &&
    effectiveBundleName !== "";

  return {
    selectedIds,
    confirmedRiskIds,
    setConfirmedRiskIds,
    bundleEnabled,
    setBundleEnabled,
    bundleName,
    setBundleName,
    showBundleOption,
    effectiveBundleName,
    canCommit,
    toggle,
    toggleAll,
    resetFor,
    ...derived,
  };
}
