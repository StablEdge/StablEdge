/**
 * 任务双向同步（41-4）前端常量。平台标识、凭据字段名、选项键与宿主
 * `src-tauri/src/issues/sync/constants.rs` 一致。
 */
export const ISSUE_SYNC_PLATFORM = {
  GITHUB: "github",
  FEISHU_PROJECT: "feishu_project",
} as const;
export type IssueSyncPlatformId = (typeof ISSUE_SYNC_PLATFORM)[keyof typeof ISSUE_SYNC_PLATFORM];

/** 凭据字段名（只写入宿主 Keyring，前端提交后立即清空）。GitHub 用代码托管账号，没有字段。 */
export const ISSUE_SYNC_FIELD = {
  PLUGIN_ID: "plugin_id",
  PLUGIN_SECRET: "plugin_secret",
  USER_KEY: "user_key",
} as const;

/** 绑定选项键：飞书项目的工作项类型。 */
export const ISSUE_SYNC_OPTION_WORK_ITEM_TYPE = "work_item_type_key";

/** 凭据字段里不是密钥、可以明文显示的（其余都用密码框）。 */
export const ISSUE_SYNC_PLAIN_FIELDS: readonly string[] = [
  ISSUE_SYNC_FIELD.PLUGIN_ID,
  ISSUE_SYNC_FIELD.USER_KEY,
];

/** 各平台除目标外还要填的绑定选项。 */
export const ISSUE_SYNC_PLATFORM_OPTIONS: Record<IssueSyncPlatformId, readonly string[]> = {
  [ISSUE_SYNC_PLATFORM.GITHUB]: [],
  [ISSUE_SYNC_PLATFORM.FEISHU_PROJECT]: [ISSUE_SYNC_OPTION_WORK_ITEM_TYPE],
};

/** 新建绑定时的基准版本号（宿主约定）。 */
export const ISSUE_SYNC_NEW_BINDING_REVISION = 0;

/** i18n key 前缀（namespace 同任务页 `pages`）。 */
export const ISSUE_SYNC_I18N_PREFIX = "issues.sync";

/**
 * 冲突说明里的标记：派任务被撤回后宿主把旧说明换成它（`stabledge_revoked.rs` 的 `SCRUBBED_DETAIL`，
 * 值须一致）。库里不存文案，界面认出标记后显示 [`ISSUE_SYNC_REVOKED_SCRUBBED_KEY`]。
 */
export const ISSUE_SYNC_REVOKED_SCRUBBED_DETAIL = "stabledge:revoked_scrubbed";
export const ISSUE_SYNC_REVOKED_SCRUBBED_KEY = `${ISSUE_SYNC_I18N_PREFIX}.conflict.revokedScrubbed`;

/**
 * 「同步到」（Q307）：单选里「内置（不外发）」的取值，平台项取值为 `平台:目标`。与宿主
 * `route_constants.rs` 的 `SYNC_TO_BUILTIN` / `SYNC_TO_SEPARATOR` 一致。
 */
export const ISSUE_SYNC_ROUTE_BUILTIN = "builtin";
export const ISSUE_SYNC_ROUTE_SEPARATOR = ":";
export const ISSUE_SYNC_ROUTE_I18N_PREFIX = `${ISSUE_SYNC_I18N_PREFIX}.route`;

export function isIssueSyncPlatformId(value: string): value is IssueSyncPlatformId {
  return (Object.values(ISSUE_SYNC_PLATFORM) as string[]).includes(value);
}
