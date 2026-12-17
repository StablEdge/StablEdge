/**
 * 代码托管账号目前还不能用于哪些功能。任务同步和「派任务进来」只有 GitHub 的适配器，
 * GitLab、Gitee 的账号连上后这两处不会出现；不写明的话用户会以为连了就能用。
 * 各平台的适配器补上后，从这张表里删掉对应一行即可。
 */
import type { ForgePlatform } from "../../../../generated/commands";

const UNSUPPORTED_NOTE_KEYS: Record<ForgePlatform, string | null> = {
  github: null,
  gitlab: "forge.unsupported.gitlab",
  gitee: "forge.unsupported.gitee",
};

/** 该平台「暂不支持」说明的文案 key（`settings` 命名空间）；全部支持时为 `null`。 */
export function forgeUnsupportedNoteKey(platform: ForgePlatform): string | null {
  return UNSUPPORTED_NOTE_KEYS[platform] ?? null;
}
