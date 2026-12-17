/** 文件树缓存最多记住多少个工作区，超出按最久未用淘汰（LRU）。 */
export const TREE_CACHE_MAX_WORKSPACES = 8;

/**
 * 单个工作区文件树缓存的节点上限：各目录子项条数之和。
 * 超出时按最久未用的目录淘汰，刚写入的目录始终保留。
 */
export const TREE_CACHE_MAX_NODES_PER_WORKSPACE = 20_000;

/** git 快照缓存最多记住多少个工作区，超出按最久未用淘汰（LRU）。 */
export const GIT_SNAPSHOT_CACHE_MAX_WORKSPACES = 8;

/** 全局模式（没有激活项目）在文件树 / git 缓存里的工作区键。 */
export const WORKSPACE_CACHE_GLOBAL_KEY = "";
