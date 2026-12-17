/** 仓库根目录的最后一段，多仓库时用来区分各行。 */
export function repoName(root: string): string {
  const parts = root.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? root;
}

export interface DiffStatCounts {
  files: number;
  added: number;
  removed: number;
}

const DIFF_FILES = /(\d+) files? changed/;
const DIFF_ADDED = /(\d+) insertions?\(\+\)/;
const DIFF_REMOVED = /(\d+) deletions?\(-\)/;

function matchCount(text: string, pattern: RegExp): number {
  const match = pattern.exec(text);
  return match ? Number(match[1]) : 0;
}

/** `git diff --stat` 的末行（" 2 files changed, 5 insertions(+)"）；认不出时返回 null，原样显示。 */
export function parseDiffStat(stat: string | null | undefined): DiffStatCounts | null {
  if (!stat || !DIFF_FILES.test(stat)) return null;
  return {
    files: matchCount(stat, DIFF_FILES),
    added: matchCount(stat, DIFF_ADDED),
    removed: matchCount(stat, DIFF_REMOVED),
  };
}
