import {
  CATALOG_CARD_CELL_CLASS,
  CATALOG_SHRINK_CLASS,
  CATALOG_TRUNCATE_CLASS,
} from "../../../components/Skills/catalogCardStyles";
import type { CliToolEntry } from "../../../generated/commands";
import type { StatusTagTone } from "../../../shared/ui/StatusTag";
import type { AbilityDomain } from "../../skills/AbilityCenterNavigation";

/** 能力页的 CLI 能力域。 */
export const ABILITY_DOMAIN_CLI = "cli" satisfies AbilityDomain;

export type CliToolStatus = CliToolEntry["status"];
export type CliToolSource = CliToolEntry["source"];

// ---- 状态（值与宿主 `#[serde(rename_all = "snake_case")]` 枚举一致） ----
export const CLI_STATUS_INSTALLED: CliToolStatus = "installed";
/** npx 条目：本机有 npx 且 `npm view` 查到了 spec 里的版本，调用时才下载。 */
export const CLI_STATUS_ON_DEMAND: CliToolStatus = "on_demand";
export const CLI_STATUS_NOT_FOUND: CliToolStatus = "not_found";
export const CLI_STATUS_TONE: Readonly<Record<CliToolStatus, StatusTagTone>> = {
  installed: "ok",
  on_demand: "ok",
  not_found: "off",
  error: "bad",
};

// ---- 来源：本机路径 / npx 包（二者互斥，W4a 契约 §2.1） ----
export const CLI_SOURCE_KIND = {
  PATH: "path",
  NPX: "npx",
} as const;
export type CliSourceKind = (typeof CLI_SOURCE_KIND)[keyof typeof CLI_SOURCE_KIND];
/** 条目缺省 `npxIgnoreScripts` 时的取值，与宿主 `ignore_scripts_by_default` 一致（默认不跑安装脚本）。 */
export const CLI_NPX_IGNORE_SCRIPTS_DEFAULT = true;
/** 编辑时来源切换锁定：整组置灰。 */
export const CLI_SOURCE_LOCKED_CLASS = "opacity-60";

/**
 * npx 包写法 `<包名>@<精确版本>`：包名按 npm 规则只能小写，可带 `@scope/`；版本只认 `x.y.z`，
 * 可带 `-pre` 后缀（如 `1.2.3-beta.1`）。字符集之外的一律拒绝，因此 latest、^、~、*、x、范围、
 * git+、http(s):、file:、本地路径、空白和 shell 元字符都过不了。与宿主的校验函数同一口径。
 */
export const CLI_NPX_SPEC_PATTERN =
  /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*@(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

// ---- 表单校验（与宿主登记表校验同一口径） ----
/** 名称：字母或数字开头，可含 `.` `_` `-`，最长 64 个字符。 */
export const CLI_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
/** 密钥环境变量名：大写字母、数字、下划线，不以数字开头。 */
export const CLI_ENV_NAME_PATTERN = /^[A-Z_][A-Z0-9_]*$/;
/** 密钥变量名输入框里允许的分隔符：换行、空白、逗号。 */
export const CLI_ENV_NAME_SEPARATOR = /[\s,]+/;
export const CLI_SECRET_ENV_ROWS = 3;
export const CLI_SUMMARY_ROWS = 3;

// ---- 卡片 ----
/** 卡片「更多」菜单项 id。 */
export const CLI_CARD_MENU = {
  EDIT: "edit",
  REDETECT: "redetect",
  DELETE: "delete",
} as const;
export type CliCardMenuAction = (typeof CLI_CARD_MENU)[keyof typeof CLI_CARD_MENU];
/**
 * 卡片包一层 grid：网格行高拉伸时卡片跟着撑满，同排卡片等高。这一层自己可收缩，里面只有一条
 * `minmax(0,1fr)` 的列：只写 `grid` 时隐式列是 auto，没有断点的长路径会按 min-content 把卡片撑出
 * 所在列、压到相邻卡片上（11-21 jq / lark-cli 重叠）。
 */
export const CLI_CARD_WRAPPER_CLASS = CATALOG_CARD_CELL_CLASS;
/** 卡片正文容器：可收缩，里面的长串按列宽省略。 */
export const CLI_DETAILS_CLASS = `${CATALOG_SHRINK_CLASS} space-y-1.5`;
/** 卡片上的等宽单行（路径、npx 包、调用命令、密钥变量名）：超长省略，悬停 `title` 看全文。 */
export const CLI_MONO_LINE_CLASS = `${CATALOG_TRUNCATE_CLASS} font-mono text-micro text-fg-subtle`;
/** 卡片上的普通单行（版本、安装脚本开关）。 */
export const CLI_TEXT_LINE_CLASS = `${CATALOG_TRUNCATE_CLASS} text-micro text-fg-subtle`;
export const CLI_ICON_SIZE = 14;
export const CLI_EMPTY_ICON_SIZE = 40;
export const CLI_EMPTY_ICON_STROKE = 1.5;
/** 空状态外框：与能力卡片同一层表面色。 */
export const CLI_EMPTY_CLASS = "rounded-2xl bg-surface-elevated py-16 shadow-sm";
