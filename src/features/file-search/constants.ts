/** 文件工作区搜索/替换常量。 */
export const FILE_SEARCH_MODE_CONTENT = "content" as const;
export const FILE_SEARCH_MODE_FILES = "files" as const;

export const FILE_SEARCH_DEFAULT_EXCLUDES = [
  ".git",
  "node_modules",
  "dist",
  "target",
  ".sd",
  ".stabledge",
] as const;

export const FILE_SEARCH_RESULT_LIMIT = 500;
export const FILE_SEARCH_CONTEXT_LINES = 0;

export type FileSearchMode = typeof FILE_SEARCH_MODE_CONTENT | typeof FILE_SEARCH_MODE_FILES;
