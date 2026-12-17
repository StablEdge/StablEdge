import type { SkillInstallPreview, SkillInstallPreviewRequest } from "../../platform/skillInstall";
import {
  BUNDLE_DEFAULT_MIN_CANDIDATES,
  GITHUB_REPO_SEGMENT_INDEX,
  GITHUB_URL_MARKER,
  PATH_SEPARATOR_RE,
  RISK_LEVEL,
  SELECT_ALL_CANDIDATES_BY_DEFAULT,
  SOURCE_NAME_SUFFIX_RE,
  SOURCE_TYPE,
  type SkillInstallSourceType,
} from "./skillInstallConstants";

export type SkillInstallCandidateItem = SkillInstallPreview["candidates"][number];
export type SkillInstallRiskItem = SkillInstallPreview["risks"][number];
export interface SkillInstallFileRow {
  path: string;
  size: number;
}

export function findSelectedCandidate(
  preview: SkillInstallPreview,
  selectedId: string | null,
): SkillInstallCandidateItem | undefined {
  return preview.candidates.find((item) => item.candidate_id === selectedId);
}

/** 按预览顺序返回已勾选的候选。 */
export function selectedCandidates(
  preview: SkillInstallPreview,
  selectedIds: ReadonlySet<string>,
): SkillInstallCandidateItem[] {
  return preview.candidates.filter((item) => selectedIds.has(item.candidate_id));
}

/** 来源级风险在前，所选候选的风险在后；同一编码 + 文案只列一次。 */
export function collectRisks(
  preview: SkillInstallPreview,
  selectedIds: ReadonlySet<string>,
): SkillInstallRiskItem[] {
  const seen = new Set<string>();
  const out: SkillInstallRiskItem[] = [];
  const all = [
    ...preview.risks,
    ...selectedCandidates(preview, selectedIds).flatMap((item) => item.risks),
  ];
  for (const risk of all) {
    const key = `${risk.code}\u0000${risk.message}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(risk);
  }
  return out;
}

/** 单选时代的入口：来源级风险在前，选中候选的风险在后。 */
export function collectSelectedRisks(
  preview: SkillInstallPreview,
  selectedId: string | null,
): SkillInstallRiskItem[] {
  return [...preview.risks, ...(findSelectedCandidate(preview, selectedId)?.risks ?? [])];
}

function highRiskCodes(risks: SkillInstallRiskItem[]): string[] {
  return [
    ...new Set(risks.filter((risk) => risk.level === RISK_LEVEL.high).map((risk) => risk.code)),
  ];
}

/** 需要用户逐条勾选确认的高风险编码（单个候选）。 */
export function requiredHighRiskIds(
  preview: SkillInstallPreview,
  selectedId: string | null,
): string[] {
  return collectSelectedRisks(preview, selectedId)
    .filter((risk) => risk.level === RISK_LEVEL.high)
    .map((risk) => risk.code);
}

/** 需要用户逐条勾选确认的高风险编码（多选，去重）。 */
export function requiredHighRiskIdsFor(
  preview: SkillInstallPreview,
  selectedIds: ReadonlySet<string>,
): string[] {
  return highRiskCodes(collectRisks(preview, selectedIds));
}

/** 所选候选的文件；多选时前缀候选目录，便于区分。 */
export function selectedFiles(
  preview: SkillInstallPreview,
  selectedIds: ReadonlySet<string>,
): SkillInstallFileRow[] {
  const chosen = selectedCandidates(preview, selectedIds);
  const prefixed = chosen.length > 1;
  return chosen.flatMap((item) =>
    item.files.map((file) => ({
      path: prefixed ? `${item.relative_path}/${file.path}` : file.path,
      size: file.size,
    })),
  );
}

/**
 * 候选的真实文件数（Q-75）：宿主预览的 `files` 可能只列出前若干个，总数以 `file_count` 为准；
 * 旧宿主没有该字段（或为 0）时回退到列表长度。按可选字段读，codegen 前后都能编译。
 */
export function candidateFileCount(candidate: SkillInstallCandidateItem): number {
  const value: unknown = "file_count" in candidate ? candidate.file_count : undefined;
  return typeof value === "number" && value > 0 ? value : candidate.files.length;
}

/** 所选候选的文件总数（不受预览列表截断影响）。 */
export function selectedFileCount(
  preview: SkillInstallPreview,
  selectedIds: ReadonlySet<string>,
): number {
  return selectedCandidates(preview, selectedIds).reduce(
    (sum, item) => sum + candidateFileCount(item),
    0,
  );
}

/** #1 预览后的默认勾选。 */
export function initialSelection(preview: SkillInstallPreview): Set<string> {
  const ids = preview.candidates.map((item) => item.candidate_id);
  return new Set(SELECT_ALL_CANDIDATES_BY_DEFAULT ? ids : ids.slice(0, 1));
}

/** #2 候选数够多时才出现合集开关，出现即默认打开。 */
export function bundleOptionAvailable(candidateCount: number): boolean {
  return candidateCount >= BUNDLE_DEFAULT_MIN_CANDIDATES;
}

/** #1 同名已装的候选标「将更新」。 */
export function candidateWillUpdate(
  candidate: SkillInstallCandidateItem,
  installedSkillNames: ReadonlySet<string>,
): boolean {
  return installedSkillNames.has(candidate.metadata.name);
}

function lastSegment(value: string): string {
  const parts = value.split(PATH_SEPARATOR_RE).filter(Boolean);
  return parts[parts.length - 1] ?? "";
}

function urlPathSegments(value: string): string[] {
  try {
    return new URL(value).pathname.split(PATH_SEPARATOR_RE).filter(Boolean);
  } catch {
    return value.split(PATH_SEPARATOR_RE).filter(Boolean);
  }
}

/** #2 合集默认名：本地取目录 / 压缩包名，GitHub 取仓库名，其他链接取末段。 */
export function defaultBundleName(source: SkillInstallPreviewRequest["source"]): string {
  let raw: string;
  if (source.type === SOURCE_TYPE.githubRepo) {
    raw = urlPathSegments(source.url)[GITHUB_REPO_SEGMENT_INDEX] ?? "";
  } else if (source.type === SOURCE_TYPE.httpsArchive) {
    const segments = urlPathSegments(source.url);
    raw = segments[segments.length - 1] ?? "";
  } else {
    raw = lastSegment(source.path);
  }
  return raw.replace(SOURCE_NAME_SUFFIX_RE, "");
}

export function urlSourceType(
  value: string,
): Extract<SkillInstallSourceType, "github_repo" | "https_archive"> {
  return value.includes(GITHUB_URL_MARKER) ? SOURCE_TYPE.githubRepo : SOURCE_TYPE.httpsArchive;
}
