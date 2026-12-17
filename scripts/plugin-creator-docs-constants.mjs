// 插件开发手册一致性检查的常量：分册清单、各规则的检查范围与阈值、违规标签。

export const MANUAL_DIR = "python/app/skills/builtin/plugin-creator";
export const MANUAL_FILES = Object.freeze([
  "SKILL.md",
  "agent-interactions.md",
  "architecture-quickstart.md",
  "background-events.md",
  "chat-chip-drag.md",
  "delivery-troubleshooting.md",
  "external-data-ingress.md",
  "manifest.md",
  "network-host-services.md",
  "sdk-reference.md",
  "storage-files.md",
  "walkthrough.md",
  "windows-surfaces.md",
  "worker-security.md",
  "workspace-agent.md",
]);
export const SKILL_FILE = "SKILL.md";
export const SDK_REFERENCE_FILE = "sdk-reference.md";
export const MANIFEST_FILE = "manifest.md";
/** R1：Worker 宿主方法全集应写在这两册之一。 */
export const WORKER_METHOD_FILES = Object.freeze(["worker-security.md", SDK_REFERENCE_FILE]);
/** R7：与 `python/app/skills/test_progressive.py` 的 SKILL.md 行数口径一致。 */
export const SKILL_MIN_LINES = 150;
export const SKILL_MAX_LINES = 220;
/** R6：manifest.md 中按权限语境检查的章节标题。 */
export const PERMISSION_SECTION_HEADING = "### requested_permissions";
/** R6：表头第一格为此文字的 Markdown 表视为权限表。 */
export const PERMISSION_TABLE_HEADER = "权限";
/** R5：sdk-reference.md 能力总览表所在章节。 */
export const SDK_OVERVIEW_HEADING = "## 2. API 总览";
/** R4：SDK 嵌套对象深度 ≥ 此值时，其下的裸写成员也按 SDK 路径检查。 */
export const NESTED_OBJECT_DEPTH = 2;
/** R4：反例的否定语可以写在本行或同一段落（同一列表项）往上至多这么多行。 */
export const NEGATION_LOOKBACK_LINES = 2;

export const RULE = Object.freeze({
  WORKER_METHOD_MISSING: "R1 Worker 宿主方法缺失",
  WORKER_METHOD_SOURCES: "R1 真源不一致",
  ERROR_CODE_MISSING: "R2 错误码缺失",
  ERROR_EXEMPTION_STALE: "R2 豁免过期",
  ERROR_CODE_UNKNOWN: "R3 未知错误码",
  SDK_PATH_UNKNOWN: "R4 SDK 路径不存在",
  SDK_COUNTEREXAMPLE_STALE: "R4 反例豁免过期",
  SDK_METHOD_UNDOCUMENTED: "R5 SDK 方法未入册",
  PERMISSION_UNKNOWN: "R6 权限名不存在",
  PERMISSION_SOURCES: "R6 真源不一致",
  SKILL_LINES: "R7 SKILL.md 行数越界",
});
