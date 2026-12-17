/** 提交弹窗文件列表的分组规则与展示上限。 */

/**
 * 路径里出现这些目录段时视为构建产物 / 缓存（按段精确匹配，不区分大小写）。
 * 这些目录通常应写进 .gitignore，默认不勾选，避免误提交成千上万个生成文件。
 */
export const ARTIFACT_DIR_SEGMENTS: ReadonlySet<string> = new Set([
  "node_modules",
  "target",
  "dist",
  "build",
  "out",
  ".cache",
  "__pycache__",
  ".venv",
  "venv",
  "coverage",
  ".next",
  ".nuxt",
  ".turbo",
  ".parcel-cache",
  ".pytest_cache",
  ".mypy_cache",
  ".ruff_cache",
  ".tox",
  ".gradle",
  ".idea",
  ".vs",
  "obj",
]);

/** 文件名后缀命中即视为产物（日志、字节码、增量编译信息）。 */
export const ARTIFACT_FILE_SUFFIXES: readonly string[] = [".log", ".pyc", ".pyo", ".tsbuildinfo"];

/** 时间分组的边界：一天、七天（毫秒）。 */
export const DAY_MS = 24 * 60 * 60 * 1000;
export const RECENT_DAYS = 7;

/** 时间分组的顺序。`unknown` 是已删除或取不到修改时间的文件。 */
export const TIME_BUCKETS = ["today", "week", "older", "unknown"] as const;
export type TimeBucket = (typeof TIME_BUCKETS)[number];

export type CommitGroupMode = "time" | "folder";

/** 分组展开后最多渲染多少行；产物目录动辄上万个文件，余下的只显示数量。 */
export const GROUP_RENDER_LIMIT = 200;

/** 仓库根下直接的文件归入的目录分组键。 */
export const ROOT_FOLDER_KEY = "";
