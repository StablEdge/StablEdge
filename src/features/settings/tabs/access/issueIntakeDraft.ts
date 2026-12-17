/** 准入设置的表单草稿：名单类字段在文本区里按一行一条编辑，保存时转回数组。 */
import type { IntakeMode, IntakeSettings } from "../../../../generated/commands";
import { formatList, parseList } from "../../../issues/intake/intakeLogic";
import { judgeModelKeyOf, withJudgeModelKey } from "../../../issues/intake/judgeModel";
import { pinnedAccountKey, withPinnedAccount } from "./githubTaskAccount";
import {
  repoAccessForSave,
  repoAccessFromSettings,
  type GithubIntakeSettingsWithAccess,
  type RepoAccessDraft,
} from "./repoAccess";

export interface IntakeDraft {
  mode: IntakeMode;
  allowlist: string;
  bots: string;
  githubEnabled: boolean;
  repos: string;
  /** 仓库公开 / 私有（Q308）；没写的按私有。 */
  repoAccess: RepoAccessDraft;
  /** 任务侧用代码托管里哪个 github.com 账号（账号的 `key`）；空串 = 没指定。 */
  githubAccountKey: string;
  feishuEnabled: boolean;
  /** 远端控制里的飞书账号（Lark `account_id`）；空串 = 未选择。 */
  feishuAccountId: string;
  chatIds: string;
  /** 研判模型；空串表示跟随「模型 › Agent」。 */
  judgeModelKey: string;
}

export function draftFromSettings(settings: IntakeSettings): IntakeDraft {
  return {
    mode: settings.mode,
    allowlist: formatList(settings.allowlist),
    bots: formatList(settings.bots),
    githubEnabled: settings.github.enabled,
    repos: formatList(settings.github.repos),
    repoAccess: repoAccessFromSettings(settings.github),
    githubAccountKey: pinnedAccountKey(settings.github),
    feishuEnabled: settings.feishu.enabled,
    feishuAccountId: settings.feishu.accountId ?? "",
    chatIds: formatList(settings.feishu.chatIds),
    judgeModelKey: judgeModelKeyOf(settings),
  };
}

/**
 * 草稿 → 设置。`login` 由宿主在 GitHub 校验通过时写入，`selfOpenId` 设置页不再编辑，
 * 这两项都从 `base` 原样带回。
 */
export function settingsFromDraft(draft: IntakeDraft, base: IntakeSettings): IntakeSettings {
  const repos = parseList(draft.repos);
  const repoAccess = repoAccessForSave(draft.repoAccess, repos);
  // 没有公开仓库时不带字段（宿主缺省即全部私有），旧设置往返后保持原样。
  const github: GithubIntakeSettingsWithAccess = {
    enabled: draft.githubEnabled,
    login: base.github.login,
    repos,
    ...(Object.keys(repoAccess).length > 0 ? { repoAccess } : {}),
  };
  const settings: IntakeSettings = {
    mode: draft.mode,
    allowlist: parseList(draft.allowlist),
    bots: parseList(draft.bots),
    github,
    feishu: {
      enabled: draft.feishuEnabled,
      selfOpenId: base.feishu.selfOpenId,
      chatIds: parseList(draft.chatIds),
      accountId: draft.feishuAccountId.trim(),
    },
    // 团队指派开关 0.4.6 已删：不再发 `team`，宿主保存时恒写 `enabled: false`。
  };
  return withJudgeModelKey(
    withPinnedAccount(settings, draft.githubAccountKey),
    draft.judgeModelKey,
  );
}

/** 草稿按保存时的口径（去空行、去重、去首尾空白）规整后再比，避免多一个空行也算改过。 */
const normalized = (draft: IntakeDraft, base: IntakeSettings) =>
  JSON.stringify(draftFromSettings(settingsFromDraft(draft, base)));

/** 表单相对 `base`（已保存的设置）有没有没保存的修改（Q300）。 */
export function isDraftDirty(draft: IntakeDraft, base: IntakeSettings): boolean {
  return normalized(draft, base) !== JSON.stringify(draftFromSettings(base));
}
