/**
 * 技能 chip 的两个符号，刻意分开：
 *
 * - `SKILL_TRIGGER_CHAR`（`/`）：输入框里唤出技能菜单的字符，也是 chip / 气泡上显示的符号。
 * - `SKILL_TOKEN_PREFIX`（`#`）：chip 序列化进消息正文、草稿、排队消息、历史时的内部协议前缀。
 *   不跟着改成 `/`：`/usr`、`/tmp` 这类行首绝对路径会被气泡渲染误认成技能 chip；保留 `#`
 *   还让已落盘的旧草稿、队列、历史消息零迁移继续显示和发送。手机随行
 *   （`bridgeCapabilities.SKILL_TOKEN_RE`）也按 `#name` 识别正文里的技能，两边保持一致。
 *   sidecar 不解析正文，只认请求里的 `explicit_skills` 字段。
 */
export const SKILL_TRIGGER_CHAR = "/";
export const SKILL_TOKEN_PREFIX = "#";

/** 触发字符只能出现在文本开头（行首 / chip 之后的新文本节点）或空白之后。 */
const SKILL_TRIGGER_BOUNDARY_SOURCE = String.raw`(?:^|\s)`;
/**
 * 菜单过滤词的字符集：插件技能名形如 `plugin.com.x.y`，输入中途的 `/plugin.` 也要继续补全；
 * `:` 用来写分类前缀（`/mcp:git` 直达 MCP 分类），技能名里没有冒号，不会冲突。
 */
const SKILL_FILTER_CHARS_SOURCE = String.raw`[\w.:-]*`;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
}

/**
 * 光标前文本以「边界 + `/` + 过滤词」结尾才触发。`D:/a/b`、`src/x.ts`、`https://...`、
 * `1/2`、`2026/10/31` 里的 `/` 前面紧贴非空白字符，不触发。
 */
export const SKILL_TRIGGER_RE = new RegExp(
  `${SKILL_TRIGGER_BOUNDARY_SOURCE}${escapeRegExp(SKILL_TRIGGER_CHAR)}(${SKILL_FILTER_CHARS_SOURCE})$`,
);
