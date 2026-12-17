//! 转写客户端的时间、重试与上传常量。改这些数值只影响宿主一侧的等待与重试节奏，与 DAB
//! 契约（`docs/api/desktop-asr.md`，DAB 仓库）无关的部分都集中在这里。

use std::time::Duration;

/// 访问 DAB 前要求租约至少还剩的有效期：覆盖一次大文件上传加识别等待。
pub const LEASE_MINIMUM_TTL_SECS: i64 = 600;
/// 建连超时。
pub const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
/// capability / 查询 / 取消这类小请求的整体超时。
pub const REQUEST_TIMEOUT: Duration = Duration::from_secs(15);

/// 上传超时 = 基数 + 字节数 ÷ 最低速率。DAB 收完整个文件才返回 202，所以超时随体积放宽。
pub const UPLOAD_TIMEOUT_BASE: Duration = Duration::from_secs(60);
/// 估算上传超时用的最低速率（字节 / 秒）。
pub const UPLOAD_MIN_BYTES_PER_SECOND: u64 = 128 * 1024;
/// 流式上传文件时每次读取的块大小。
pub const UPLOAD_CHUNK_BYTES: usize = 256 * 1024;

/// capability 在本机的缓存时长（与 DAB 按公司缓存 60 秒对齐）。
pub const CAPABILITY_CACHE_TTL: Duration = Duration::from_secs(60);
/// 本地核心（Me）的缓存分条前缀：本机身份 `service_id=me-local`，后面接组件初始化代数。
#[cfg_attr(not(feature = "me"), allow(dead_code))]
pub const CORE_CACHE_SCOPE: &str = "me-local";

/// 提交成功后第一次查询前的等待。
pub const POLL_FIRST_DELAY: Duration = Duration::from_secs(1);
/// 之后的查询间隔：从 2 秒起，每次加 1 秒，最多 5 秒。
pub const POLL_INTERVAL_MIN: Duration = Duration::from_secs(2);
pub const POLL_INTERVAL_STEP: Duration = Duration::from_secs(1);
pub const POLL_INTERVAL_MAX: Duration = Duration::from_secs(5);
/// 轮询期间网络 / 5xx 这类瞬时错误连续容忍的次数，超过就放弃。
pub const POLL_TRANSIENT_ERROR_LIMIT: u32 = 3;
/// 等取消信号时的检查间隔（取消不依赖额外的 crate，靠短间隔检查标志）。
pub const CANCEL_CHECK_INTERVAL: Duration = Duration::from_millis(100);

/// 队列满（503）时最多再提交几次；退避从服务端给的 `retry_after` 起，每次翻倍。
pub const QUEUE_FULL_MAX_RESUBMITS: u32 = 2;
/// 服务端没给 `retry_after` 时的起步退避。
pub const QUEUE_FULL_DEFAULT_BACKOFF: Duration = Duration::from_secs(2);
/// 单次退避的上限。
pub const QUEUE_FULL_MAX_BACKOFF: Duration = Duration::from_secs(10);
/// 上传中断 / 长度不符时直接重提的次数。
pub const UPLOAD_MAX_RESUBMITS: u32 = 1;

/// 任务 `failed` 时唯一会自动重提一次的服务端文案（只重提一次）。
///
/// 只能按文案判断是因为上游此时没有给出错误码；MH 0.4.6 给出 error_code 后改为按码判断，
/// 并删掉这条常量。全仓只在 `flow.rs` 一处使用。
pub const ASR_INTERRUPTED_RETRY_MESSAGE: &str = "识别任务已中断，请重新提交";

/// 能力声明里 `max_file_size_mb` 的换算基数。
pub const BYTES_PER_MEGABYTE: f64 = 1024.0 * 1024.0;

/// 调用来源（本地核心记成用量的 `purpose`）：输入框听写、Agent 转写音视频。
pub const USAGE_SOURCE_DICTATION: &str = "voice_input";
pub const USAGE_SOURCE_MEDIA_TRANSCRIBE: &str = "media_transcribe";

/// 上传时统一使用的文件名主干：只把扩展名交给服务端，本机原文件名不出本机。
pub const UPLOAD_FILENAME_STEM: &str = "audio";
