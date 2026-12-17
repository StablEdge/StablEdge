//! 媒体（支2b，终端命令 `/media`）的线上常量：方法名、推送、能力串。由 `media.rs` 用 `#[path]` 挂成
//! 子模块 `names`，不经 `protocol.rs` 再导出。`scripts/gen-bridge-protocol-doc.mjs` 照样扫进 `docs/桥协议.md`。
//!
//! 不另起错误码：另存副本沿用 `MEDIA_SAVE_*` / `MEDIA_OP_FAILED`，转写沿用 `MEDIA_TRANSCRIBE_*`（同 Agent 工具
//! `transcribe_media`）；源文件被文件网关拒绝时回 `MEDIA_SAVE_SOURCE_DENIED`。

/// 方法名。
pub(super) mod methods {
    /// 另存媒体副本（能力 `media.manage`，写）：`{src, dest}`。同图形版媒体查看器「另存为」：源文件过文件网关读校验，
    /// `dest` 要是绝对路径、父目录已存在、不是源文件本身、不落进应用数据或安装目录。过账号写保护，回 `{path}`。
    pub const MEDIA_SAVE_COPY: &str = "media.save_copy";
    /// 转写音视频（能力 `media.manage`）：`{thread_id, path, start?, end?, speakers?, timestamps?, formats?, language?}`，
    /// 参数同 Agent 工具 `transcribe_media`（不支持 `save_to`）。`path` 相对对话工作目录或绝对路径，按这条对话的
    /// 访问范围裁决。参数和源文件校验通过后立即回 `{job_id}`，转写在后台跑，进度与结果推
    /// `media.transcribe_progress`（只推给发起的连接）；连接断了后台照样跑完，导出文件照写。
    pub const MEDIA_TRANSCRIBE: &str = "media.transcribe";
}

/// 推送事件名。
pub(super) mod events {
    /// 转写结束（只推给发起转写的连接）：`{job_id, stage}`。`stage` 是 `done`（`result` 同 Agent 工具的成功响应：
    /// `text` 或 `preview` + `saved_to`、`exports`、`duration_seconds` 等）或 `failed`（`code`、`message`、`retryable`、
    /// `asr_code`（识别阶段失败时才有值），码同 `MEDIA_TRANSCRIBE_*`）。开始不另推：`media.transcribe` 的应答就是开始。
    pub const MEDIA_TRANSCRIBE_PROGRESS: &str = "media.transcribe_progress";
}

/// 能力串（`hello.host.capabilities`）：客户端据此显示 `/media`。字面值与 tui `protocol/host_info.rs` 逐字一致。
pub(super) const CAPABILITIES: [&str; 1] = ["media.manage"];
