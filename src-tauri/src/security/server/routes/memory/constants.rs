//! 记忆路由的错误码与写入队列参数（Q-286）。错误码登记见 `docs/error-codes.md`，
//! sidecar 侧同值常量在 `python/app/tools/memory_error_constants.py`。

use std::time::Duration;

/// 打开 `user.db` 失败。
pub(super) const MEMORY_STORAGE_UNAVAILABLE: &str = "MEMORY_STORAGE_UNAVAILABLE";

/// 旧版 Markdown 记忆导入失败。
pub(super) const MEMORY_IMPORT_FAILED: &str = "MEMORY_IMPORT_FAILED";

/// 后台阻塞任务或写入线程异常退出。
pub(super) const MEMORY_INTERNAL_TASK_FAILED: &str = "MEMORY_INTERNAL_TASK_FAILED";

/// 写入队列满或排到时已过截止时间：这次写入没有执行（HTTP 503）。
pub(super) const MEMORY_HOST_BUSY: &str = "MEMORY_HOST_BUSY";

/// 审批回执无效或已过期（HTTP 401 不变，只在正文前加码）。
pub(super) const MEMORY_APPROVAL_INVALID: &str = "MEMORY_APPROVAL_INVALID";

/// 写入队列容量：同时排队的写入超过这个数，新来的等空位，等不到就报忙。
pub(super) const MEMORY_WRITE_QUEUE_CAPACITY: usize = 64;

/// 一次写入从入队到开始执行最多等多久。sidecar 的写超时（`MEMORY_WRITE_TIMEOUT_S`）必须比它长，
/// 否则调用方先放弃、宿主后执行，会出现「报超时却已写入」。
pub(super) const MEMORY_WRITE_QUEUE_WAIT: Duration = Duration::from_secs(10);

/// 排队加执行超过这个时长才记一条耗时日志，平时不刷屏。
pub(super) const MEMORY_WRITE_SLOW_LOG: Duration = Duration::from_millis(500);

/// 写入线程名，出现在崩溃栈和性能采样里。
pub(super) const MEMORY_WRITER_THREAD_NAME: &str = "memory-writer";
