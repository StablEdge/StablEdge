/**
 * 本地 CLI 登记表的错误码前端常量（W4a 契约 §4）。
 *
 * 取值与宿主 `src-tauri/src/cli/`、sidecar `python/app/cli/` 一致；改动时三端同步，
 * 并同步 `docs/error-codes.md` 的 CLI 一节。
 */
import { LOCAL_ABILITY_MODE_BLOCKED } from "../mcp/constantsErrors";

/** 条目不存在（已被删除或名字写错）。 */
export const LOCAL_CLI_NOT_FOUND = "LOCAL_CLI_NOT_FOUND";
/** 检测失败（`--version` 跑不起来或超时）。 */
export const LOCAL_CLI_DETECT_FAILED = "LOCAL_CLI_DETECT_FAILED";
/** cli_install（W4b）：安装失败（校验不过、安装器找不到、执行失败或超时等）。 */
export const LOCAL_CLI_INSTALL_FAILED = "LOCAL_CLI_INSTALL_FAILED";
/** cli_install：预览票据未知、已用过、过期或不属于本对话。 */
export const LOCAL_CLI_INSTALL_TOKEN_EXPIRED = "LOCAL_CLI_INSTALL_TOKEN_EXPIRED";
/** cli_install：无人值守运行不允许安装 CLI。 */
export const LOCAL_CLI_INSTALL_UNATTENDED_DENIED = "LOCAL_CLI_INSTALL_UNATTENDED_DENIED";
/** cli_install：用户在安装审批卡上拒绝（或超时）。 */
export const LOCAL_CLI_INSTALL_DENIED = "LOCAL_CLI_INSTALL_DENIED";
/** Q400：外部任务会话不能安装 CLI（宿主 preview / commit 都拒，不弹卡）。 */
export const LOCAL_CLI_INSTALL_EXTERNAL_SESSION_DENIED =
  "LOCAL_CLI_INSTALL_EXTERNAL_SESSION_DENIED";
/**
 * 推荐目录（0.4.7 P2，只由 `cli_catalog_*` 宿主命令产出，不经 sidecar）：条目不存在 / 远程 MCP 条目
 * 走 CLI 命令；装好或登记的版本不在支持范围；登录流程起不来（已有登录在进行、输出看不懂等）。
 * 专属文案留给 P8 设置页，暂不进 {@link KNOWN_CLI_ERROR_CODES}。
 */
export const LOCAL_CLI_CATALOG_NOT_FOUND = "LOCAL_CLI_CATALOG_NOT_FOUND";
export const LOCAL_CLI_CATALOG_VERSION_UNSUPPORTED = "LOCAL_CLI_CATALOG_VERSION_UNSUPPORTED";
export const LOCAL_CLI_CATALOG_LOGIN_FAILED = "LOCAL_CLI_CATALOG_LOGIN_FAILED";
/**
 * 带本人身份的 CLI / 远程 MCP（0.4.7 P3 §3.2）：外部会话（IM 渠道 / 远程控制 / 外部任务）里一律不可用，
 * shell / terminal 网关和 MCP 调用都拒。
 */
export const LOCAL_CLI_EXTERNAL_SESSION_DENIED = "LOCAL_CLI_EXTERNAL_SESSION_DENIED";
/** §3.3：本机会话里命中带身份 CLI 的禁用子命令（含 Agent 自加 `--yes` / `-y`），宿主直接拒。 */
export const LOCAL_CLI_SUBCOMMAND_DENIED = "LOCAL_CLI_SUBCOMMAND_DENIED";

/** 有专属文案的错误码；文案键为 `cli.error.<code>`。 */
export const KNOWN_CLI_ERROR_CODES: ReadonlySet<string> = new Set([
  LOCAL_CLI_NOT_FOUND,
  LOCAL_CLI_DETECT_FAILED,
  LOCAL_CLI_INSTALL_FAILED,
  LOCAL_CLI_INSTALL_TOKEN_EXPIRED,
  LOCAL_CLI_INSTALL_UNATTENDED_DENIED,
  LOCAL_CLI_INSTALL_DENIED,
  LOCAL_CLI_INSTALL_EXTERNAL_SESSION_DENIED,
  LOCAL_CLI_EXTERNAL_SESSION_DENIED,
  LOCAL_CLI_SUBCOMMAND_DENIED,
  LOCAL_ABILITY_MODE_BLOCKED, // sidecar 产出，CLI 与 MCP 共用
]);

/** 专属错误码的 i18n 键前缀。 */
export const CLI_ERROR_I18N_PREFIX = "cli.error.";
