/**
 * 联调组 / 多根路径归属：按最长前缀把文件路由到所属成员。
 *
 * Windows 本地路径大小写不敏感；SSH POSIX 路径保持大小写敏感。
 */

export interface GitPathMember {
  path: string;
  kind?: string;
}

function normalize(path: string, caseInsensitive: boolean): string {
  const normalized = path.replace(/\\/g, "/").replace(/\/+$/, "");
  return caseInsensitive ? normalized.toLocaleLowerCase() : normalized;
}

function isLocalMember(member: GitPathMember): boolean {
  return member.kind !== "ssh";
}

/** 路径是否等于或位于成员根之下。 */
export function isPathInsideMember(path: string, member: GitPathMember): boolean {
  const caseInsensitive = isLocalMember(member);
  const candidate = normalize(path, caseInsensitive);
  const root = normalize(member.path, caseInsensitive);
  return candidate === root || candidate.startsWith(`${root}/`);
}

/**
 * 在成员列表中找覆盖 `path` 的最长根。没有命中返回 `null`。
 * SSH 成员默认排除（本机 Git 不适用）；`includeSsh` 供文件树拖拽复用。
 */
export function resolveMemberForPath<T extends GitPathMember>(
  path: string,
  members: readonly T[],
  options?: { includeSsh?: boolean },
): T | null {
  let best: T | null = null;
  let bestScore = -1;
  for (const member of members) {
    if (!options?.includeSsh && !isLocalMember(member)) continue;
    if (!isPathInsideMember(path, member)) continue;
    const score = normalize(member.path, isLocalMember(member)).length;
    if (score >= bestScore) {
      best = member;
      bestScore = score;
    }
  }
  return best;
}

/** 可参与本机 Git 刷新的成员（排除 SSH）。 */
export function localGitMembers<T extends GitPathMember>(members: readonly T[]): T[] {
  return members.filter(isLocalMember);
}
