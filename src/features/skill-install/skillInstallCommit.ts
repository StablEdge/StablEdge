import {
  commitSkillInstall,
  commitSkillInstallMany,
  type SkillInstallPreview,
} from "../../platform/skillInstall";
import type { SkillInstallCandidateItem } from "./skillInstallModel";

/**
 * 提交所选候选，返回实际装上的 Skill 名。
 * 只选 1 个且不建合集时走原来的单个 commit；否则走批量入口（一次 reload，全部成功或全部回滚）。
 */
export async function commitSelectedCandidates(
  preview: SkillInstallPreview,
  chosen: readonly SkillInstallCandidateItem[],
  bundleName: string | null,
): Promise<string[]> {
  const [first] = chosen;
  if (!first) return [];
  if (chosen.length === 1 && bundleName === null) {
    const result = await commitSkillInstall({
      preview_token: preview.preview_token,
      candidate_id: first.candidate_id,
      candidate_hash: first.candidate_hash,
    });
    return result.installed ? [result.name] : [];
  }
  const result = await commitSkillInstallMany(
    preview.preview_token,
    chosen.map((item) => item.candidate_id),
    bundleName === null ? undefined : { name: bundleName },
  );
  return result.installed;
}
