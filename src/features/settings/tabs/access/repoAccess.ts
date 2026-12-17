/**
 * 「派任务」GitHub 仓库的公开 / 私有（Q308）：草稿里的取值、存回设置、连接校验回报的可见性。
 *
 * 宿主字段 `GithubIntakeSettings.repoAccess` 与 `IntakeConnectionCheck.repoVisibility`
 * （都是 `#[specta(optional)]`）已在 Rust 源头加上，`src/generated/commands.ts` 要等维护者跑
 * `codegen:commands` 才有。在那之前用这里的可选字段读写；codegen 之后可换回生成的类型。
 */
import type { GithubIntakeSettings, IntakeConnectionCheck } from "../../../../generated/commands";

export const REPO_ACCESS_PRIVATE = "private";
export const REPO_ACCESS_PUBLIC = "public";
export type RepoAccess = typeof REPO_ACCESS_PRIVATE | typeof REPO_ACCESS_PUBLIC;
/** 仓库名（原样）→ 是否按公开处理。没写的按私有。 */
export type RepoAccessDraft = Record<string, RepoAccess>;

export type GithubIntakeSettingsWithAccess = GithubIntakeSettings & {
  repoAccess?: Record<string, RepoAccess>;
};

/** 仓库名不分大小写（与宿主 `access_of` 一致）。 */
function sameRepo(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

export function accessOf(draft: RepoAccessDraft, repo: string): RepoAccess {
  const hit = Object.entries(draft).find(([name]) => sameRepo(name, repo));
  return hit?.[1] === REPO_ACCESS_PUBLIC ? REPO_ACCESS_PUBLIC : REPO_ACCESS_PRIVATE;
}

export function repoAccessFromSettings(github: GithubIntakeSettings): RepoAccessDraft {
  const raw = (github as GithubIntakeSettingsWithAccess).repoAccess ?? {};
  const out: RepoAccessDraft = {};
  for (const [repo, access] of Object.entries(raw)) {
    if (access === REPO_ACCESS_PUBLIC) out[repo] = REPO_ACCESS_PUBLIC;
  }
  return out;
}

/** 存回设置：只留仓库列表里还在、且设成公开的项（私有是缺省值，不必存）。 */
export function repoAccessForSave(
  draft: RepoAccessDraft,
  repos: readonly string[],
): Record<string, RepoAccess> {
  const out: Record<string, RepoAccess> = {};
  for (const repo of repos) {
    if (accessOf(draft, repo) === REPO_ACCESS_PUBLIC) out[repo] = REPO_ACCESS_PUBLIC;
  }
  return out;
}

export function withRepoAccess(
  draft: RepoAccessDraft,
  repo: string,
  access: RepoAccess,
): RepoAccessDraft {
  const rest = Object.fromEntries(
    Object.entries(draft).filter(([name]) => !sameRepo(name, repo)),
  ) as RepoAccessDraft;
  return access === REPO_ACCESS_PUBLIC ? { ...rest, [repo]: REPO_ACCESS_PUBLIC } : rest;
}

/** 连接校验回报的 GitHub 可见性：`true` 私有、`false` 公开、`undefined` 没校验过或读不到。 */
export function githubPrivateOf(
  check: IntakeConnectionCheck | undefined,
  repo: string,
): boolean | undefined {
  const list = (check as { repoVisibility?: unknown } | undefined)?.repoVisibility;
  if (!Array.isArray(list)) return undefined;
  for (const entry of list as unknown[]) {
    if (typeof entry !== "object" || entry === null) continue;
    const { repo: name, private: isPrivate } = entry as { repo?: unknown; private?: unknown };
    if (typeof name === "string" && typeof isPrivate === "boolean" && sameRepo(name, repo)) {
      return isPrivate;
    }
  }
  return undefined;
}
