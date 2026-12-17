//! `fs_watch` 域错误码。登记见 `docs/error-codes.md` §25。
//!
//! 监听本身失败（路径不存在、句柄耗尽）不报错，只把根放进 `skipped`；
//! 这里只有命令执行层面的失败。

/// 建立监听的后台任务没能跑完（线程池 join 失败）。前端忽略，照原方式刷新。
pub const TRACK_FAILED: &str = "FS_WATCH_TRACK_FAILED";
