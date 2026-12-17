/**
 * gitStore 刷新节流参数。
 *
 * 同一仓库根有刷新在途时，后来的请求合并成「完成后再刷一次」；这次补刷距上一次开始
 * 至少间隔这么久，避免工具结果、聚焦、文件事件连发时把宿主的 git 子进程打满。
 */
export const GIT_REFRESH_MIN_INTERVAL_MS = 1000;

/**
 * 一次刷新多个仓库根（项目根下的子仓库、联调组成员）时，同时在途的 `git_status` 上限。
 *
 * 子仓库最多可发现 64 个（宿主 `DISCOVER_MAX_REPOS`）。不设上限时聚焦一次就同时发 64 个
 * `git_status`：宿主各开一次 user.db、各起一个 git 子进程。12-09 Internal 在 259 个仓库的
 * 工作区里 2 秒内 64 次慢开库（每次 3 秒左右）。取 4，与 user.db 连接池的空闲上限一致。
 */
export const GIT_REFRESH_MAX_PARALLEL = 4;
