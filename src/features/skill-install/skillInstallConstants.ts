import type {
  SkillInstallPreview,
  SkillInstallPreviewRequest,
  SkillInstallRuntimeContext,
} from "../../platform/skillInstall";

export type InstallPhase = "source" | "previewing" | "preview" | "installing" | "complete";

export type SkillInstallRiskLevel = SkillInstallPreview["risks"][number]["level"];
export type SkillInstallSourceType = SkillInstallPreviewRequest["source"]["type"];
export type LegacySource = SkillInstallRuntimeContext["legacy_sources"][number];

/** 风险等级；`high` 需要用户逐条勾选确认才能安装。 */
export const RISK_LEVEL = {
  info: "info",
  warning: "warning",
  high: "high",
} as const satisfies Record<SkillInstallRiskLevel, SkillInstallRiskLevel>;

/** 安装来源类型（与宿主 `SkillInstallSource.type` 对齐）。 */
export const SOURCE_TYPE = {
  localDirectory: "local_directory",
  localZip: "local_zip",
  httpsArchive: "https_archive",
  githubRepo: "github_repo",
} as const satisfies Record<string, SkillInstallSourceType>;

export const ZIP_FILTER = [{ name: "ZIP", extensions: ["zip"] }];

export const EXTERNAL_SOURCE_LABELS: Partial<Record<LegacySource["location_type"], string>> = {
  external_claude: "Claude",
  external_agents: "Agents",
  external_agent: "Agent",
  external_cursor: "Cursor",
};

/** 链接里含此片段按 GitHub 仓库预览，否则按 https 压缩包。 */
export const GITHUB_URL_MARKER = "github.com/";

// ── Skill 合集默认值（契约 §3，Q255 未答前按建议值；改默认只改这里） ──

/** #1 预览出多个候选时默认全部勾选；false 时只勾第一个。 */
export const SELECT_ALL_CANDIDATES_BY_DEFAULT = true;
/** #2 候选数 ≥ 此值时显示「作为合集安装」并默认打开。 */
export const BUNDLE_DEFAULT_MIN_CANDIDATES = 2;
/** #13 宿主拒绝软链接来源的错误码（`security/skill_install/error.rs`）。 */
export const SKILL_INSTALL_SYMLINK_REJECTED = "SKILL_INSTALL_SYMLINK_REJECTED";

/** 合集默认名：去掉来源末段的压缩包 / git 后缀。 */
export const SOURCE_NAME_SUFFIX_RE = /(\.tar\.gz|\.tgz|\.tar|\.zip|\.git)$/i;
/** 路径 / URL 分隔符（Windows 反斜杠与正斜杠都认）。 */
export const PATH_SEPARATOR_RE = /[\\/]+/;
/** GitHub 链接里仓库名所在的路径段下标（`/<owner>/<repo>/...`）。 */
export const GITHUB_REPO_SEGMENT_INDEX = 1;

/** Q-75：解包 / 校验的条目数达到此值时提示「文件较多时可能需要几分钟」；下载阶段总是提示。 */
export const SLOW_HINT_MIN_ITEMS = 1000;
/** 进度条百分比的上限。 */
export const PROGRESS_PERCENT_MAX = 100;
