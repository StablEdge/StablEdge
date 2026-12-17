import type {
  GithubCredentialView,
  IssueSyncBinding,
  IssueSyncPlatformInfo,
} from "../../../generated/commands";

/** GitHub 有可用的代码托管账号 / 没有（任务同步只认代码托管账号，没有凭据字段可填）。 */
export const GITHUB_FORGE_VIEW: GithubCredentialView = {
  kind: "forge",
  login: "octo",
  forgeTokenMissing: false,
};
export const GITHUB_NONE_VIEW: GithubCredentialView = {
  kind: "none",
  login: null,
  forgeTokenMissing: false,
};

/** 飞书项目的开发调试凭证开关：同宿主平台表 `binding.token_option`。 */
export const FEISHU_TOKEN_OPTION = { key: "plugin_token_type", onValue: "virtual" } as const;

type InfoOverrides = Partial<Omit<IssueSyncPlatformInfo, "binding">> & {
  binding?: Partial<IssueSyncBinding> | null;
};

function binding(platform: string, overrides: Partial<IssueSyncBinding>): IssueSyncBinding {
  return {
    platform,
    target: "acme/app",
    options: {},
    enabled: false,
    revision: 1,
    updatedAt: 1,
    ...overrides,
  };
}

/**
 * 测试用的平台状态：默认已连接（飞书项目凭据已存，GitHub 有可用的代码托管账号）、未启用、无失败。
 * GitHub 的凭据字段恒为空，与宿主一致。
 */
export function platformInfo(
  platform: string,
  overrides: InfoOverrides = {},
): IssueSyncPlatformInfo {
  const { binding: bindingOverrides, ...rest } = overrides;
  const github = platform === "github";
  const fields = github ? [] : ["plugin_id", "plugin_secret", "user_key"];
  return {
    platform,
    available: true,
    credentialFields: fields,
    storedFields: fields,
    binding: bindingOverrides === null ? null : binding(platform, bindingOverrides ?? {}),
    pendingOutbox: 0,
    failedOutbox: 0,
    lastErrorCode: null,
    lastPullAt: null,
    ...(github ? { githubCredential: GITHUB_FORGE_VIEW } : { tokenOption: FEISHU_TOKEN_OPTION }),
    ...rest,
  };
}

export const githubInfo = (overrides: InfoOverrides = {}) => platformInfo("github", overrides);
export const feishuInfo = (overrides: InfoOverrides = {}) =>
  platformInfo("feishu_project", overrides);
