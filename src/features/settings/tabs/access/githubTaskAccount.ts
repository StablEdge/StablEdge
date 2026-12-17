/**
 * 任务侧（任务同步、派任务进来、回写）用「代码托管」里哪个 github.com 账号。
 *
 * 这三处在宿主里共用一个身份（靠同一个 login 认「@ 我」和本人评论），所以只存一份：接单设置的
 * `github.accountKey`（账号的 `key`）。没指定、或指定的账号已不在时，宿主取登记顺序第一个——
 * 重新登录某个账号会把它排到最后，所以有多个账号时让用户明确指定，别靠顺序。
 */
import type {
  ForgeAccountInfo,
  ForgePlatform,
  GithubIntakeSettings,
  IntakeSettings,
} from "../../../../generated/commands";

/** 任务侧只认这个平台、这个主机的账号（与宿主 `issues::forge_credential` 一致）。 */
export const GITHUB_TASK_PLATFORM: ForgePlatform = "github";
export const GITHUB_TASK_HOST = "github.com";
/** 没指定账号时的取值。 */
export const UNPINNED_ACCOUNT_KEY = "";
/** 只有这么多个账号时没有歧义，不用选。 */
const UNAMBIGUOUS_ACCOUNT_COUNT = 1;

/** 设置里指定的账号 `key`；没指定为空串。 */
export function pinnedAccountKey(github: GithubIntakeSettings): string {
  return github.accountKey?.trim() ?? UNPINNED_ACCOUNT_KEY;
}

/** 任务侧能用的账号：github.com 上的，保持登记顺序。 */
export function githubTaskAccounts(accounts: readonly ForgeAccountInfo[]): ForgeAccountInfo[] {
  return accounts.filter(
    (account) =>
      account.platform === GITHUB_TASK_PLATFORM &&
      account.host.trim().toLowerCase() === GITHUB_TASK_HOST,
  );
}

/** 有多个候选账号、需要用户选一个。 */
export function needsAccountChoice(candidates: readonly ForgeAccountInfo[]): boolean {
  return candidates.length > UNAMBIGUOUS_ACCOUNT_COUNT;
}

/** 下拉框的取值：指定的账号还在就是它，否则按没指定显示。 */
export function pinnedIn(candidates: readonly ForgeAccountInfo[], pinned: string): string {
  return candidates.some((account) => account.key === pinned) ? pinned : UNPINNED_ACCOUNT_KEY;
}

/** 宿主实际会用的账号：指定的那个，没指定或已不在时是登记顺序第一个；一个账号都没有时为 `null`。 */
export function effectiveAccount(
  candidates: readonly ForgeAccountInfo[],
  pinned: string,
): ForgeAccountInfo | null {
  return candidates.find((account) => account.key === pinned) ?? candidates[0] ?? null;
}

/** 把指定的账号写进一份设置；没指定时不带字段（宿主缺省即没指定），旧设置往返后保持原样。 */
export function withPinnedAccount(settings: IntakeSettings, accountKey: string): IntakeSettings {
  const github: GithubIntakeSettings = { ...settings.github };
  const key = accountKey.trim();
  if (key === UNPINNED_ACCOUNT_KEY) delete github.accountKey;
  else github.accountKey = key;
  return { ...settings, github };
}
