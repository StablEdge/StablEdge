/**
 * 安装审批卡（mcp_install 与 cli_install 共用）的前端常量。
 *
 * 取值与 sidecar `python/app/install_approval/constants.py`、宿主
 * `src-tauri/src/mcp/install/constants.rs` 的风险码一致；载荷形状见 mcp-cli 结构文档 §2.1，
 * 只能加可选字段，不能改名或删字段。
 */

/** 确认卡 kind：MCP 与 CLI 共用这一个。 */
export const APPROVAL_KIND_ABILITY_INSTALL = "ability_install";

export const SUBJECT_MCP = "mcp";
export const SUBJECT_CLI = "cli";
export const INSTALL_SUBJECTS = [SUBJECT_MCP, SUBJECT_CLI] as const;
export type InstallSubject = (typeof INSTALL_SUBJECTS)[number];

/** 条目来源：MCP 固定 `config`；CLI 是安装器名（`system` 是系统包管理器）。 */
export const INSTALL_SOURCES = ["config", "winget", "npm", "pip", "system"] as const;
export type InstallSource = (typeof INSTALL_SOURCES)[number];

/** 载荷键名。 */
export const KEY_SUBJECT = "subject";
export const KEY_PREVIEW_TOKEN = "preview_token";
export const KEY_ITEMS = "items";
export const KEY_NAME = "name";
export const KEY_COMMAND = "command";
export const KEY_ARGS = "args";
export const KEY_ENV_NAMES = "env_names";
export const KEY_SOURCE = "source";
export const KEY_RISK = "risk";

/** 宿主评估出的风险码。 */
export const RISK_LAUNCHER_NOT_ALLOWLISTED = "launcher_not_allowlisted";
export const RISK_RELATIVE_COMMAND = "relative_command";
export const RISK_HAS_ENV_SECRETS = "has_env_secrets";
/** CLI（W4b）：npm 全局 / pip 可能从源码构建并执行安装脚本（宿主 `cli/install/constants.rs`）。 */
export const RISK_RUNS_INSTALL_SCRIPTS = "runs_install_scripts";
/** CLI（W4b）：已登记同名条目，安装后不改动原登记。 */
export const RISK_EXISTING_ENTRY_KEPT = "existing_entry_kept";
/** CLI（系统包管理器）：以管理员身份安装，密码框弹在这台电脑的屏幕上，要有人在电脑前输入。 */
export const RISK_NEEDS_ADMIN = "needs_admin";
/** CLI（系统包管理器）：装的是系统软件包，留在系统里，卸载应用时不会移除。 */
export const RISK_STAYS_IN_SYSTEM = "stays_in_system";
/** CLI（系统包管理器）：开始安装后不能取消。 */
export const RISK_CANNOT_BE_CANCELLED = "cannot_be_cancelled";
/** CLI（pip / npm）与 MCP（uvx / npx）：智能应用控制开着，现装的扩展模块会被拦（宿主 `sac/mod.rs`）。 */
export const RISK_SAC_BLOCKS_NEW_MODULES = "sac_blocks_new_modules";
export const KNOWN_RISKS = [
  RISK_LAUNCHER_NOT_ALLOWLISTED,
  RISK_RELATIVE_COMMAND,
  RISK_HAS_ENV_SECRETS,
  RISK_RUNS_INSTALL_SCRIPTS,
  RISK_EXISTING_ENTRY_KEPT,
  RISK_NEEDS_ADMIN,
  RISK_STAYS_IN_SYSTEM,
  RISK_CANNOT_BE_CANCELLED,
  RISK_SAC_BLOCKS_NEW_MODULES,
] as const;

/** 命中任一即把命令标红：命令本身可疑（不在启动器白名单 / 相对路径）。 */
export const COMMAND_DANGER_RISKS: ReadonlySet<string> = new Set([
  RISK_LAUNCHER_NOT_ALLOWLISTED,
  RISK_RELATIVE_COMMAND,
]);

/** i18n 键（chat 命名空间）。 */
export const I18N_TITLE_PREFIX = "abilityInstall.title.";
export const I18N_RISK_PREFIX = "abilityInstall.risk.";
export const I18N_SOURCE_PREFIX = "abilityInstall.source.";
export const I18N_RISK_UNKNOWN = "abilityInstall.risk.unknown";
/** 写入后的状态提示；没有登记的 subject 不显示。 */
export const I18N_AFTER_HINT: Readonly<Partial<Record<InstallSubject, string>>> = {
  mcp: "abilityInstall.afterHint.mcp",
  cli: "abilityInstall.afterHint.cli",
};
export const I18N_APPROVE_ONCE = "abilityInstall.approveOnce";
export const I18N_DENY = "abilityInstall.deny";
/** kind 是安装审批卡、载荷却解析失败时的兜底卡（只能拒绝）。 */
export const I18N_INVALID_TITLE = "abilityInstall.invalid.title";
export const I18N_INVALID_HINT = "abilityInstall.invalid.hint";

/** 唯一可用的放行粒度：单次。 */
export const INSTALL_APPROVAL_SCOPE = "once";

export const INSTALL_CARD_ICON_SIZE = 12;

/**
 * 审批卡里要转成可见 `\uXXXX` 的码位区间（闭区间）。这些字符要么不可见（零宽），要么会改写
 * 显示顺序（bidi 控制符），要么会被折叠（控制字符）；用户看到的必须是将要执行的原文。
 * `\n`（U+000A）不在内：配合 `whitespace-pre-wrap` 按真实换行显示。
 */
export const INVISIBLE_CODE_POINT_RANGES: readonly (readonly [number, number])[] = [
  [0x0000, 0x0009], // C0 控制字符（\n 之前）
  [0x000b, 0x001f], // C0 控制字符（\n 之后）
  [0x007f, 0x007f], // DEL
  [0x200b, 0x200f], // 零宽空格 / ZWNJ / ZWJ / LRM / RLM
  [0x202a, 0x202e], // LRE / RLE / PDF / LRO / RLO
  [0x2060, 0x2064], // 词连接符与不可见运算符
  [0x2066, 0x2069], // LRI / RLI / FSI / PDI
  [0xfeff, 0xfeff], // BOM / 零宽不换行空格
];

/** 审批卡里命令、参数等 tag 的附加样式：长参数换行，换行与空白按原样保留。 */
export const INSTALL_TAG_WRAP_CLASS = "break-all whitespace-pre-wrap";

export const TEST_ID_CARD = "install-approval-card";
export const TEST_ID_ITEM = "install-approval-item";
export const TEST_ID_COMMAND = "install-approval-command";
export const TEST_ID_RISK = "install-approval-risk";
export const TEST_ID_INVALID_CARD = "install-approval-invalid-card";
export const TEST_ID_INVALID_RAW = "install-approval-invalid-raw";
/** 批准后结局行展开的内容（条目 + 下面的「下一步」）。 */
export const TEST_ID_APPROVED_CARD = "install-approved-card";
