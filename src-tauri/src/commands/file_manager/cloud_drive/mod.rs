//! 云盘（Storage API）与本机之间的文件传输：下载到指定位置、（B 部分）从本机上传。
//!
//! 与 [`super::cloud_open`] 的分工：`cloud_open` 只管「下载到宿主缓存再打开」；这里管
//! 「下载到用户 / Agent 指定的位置」。两者共用 `cloud_open::fetch::Session`（凭据与请求头）
//! 和 [`stream::write_response`]（流式落盘）。
//!
//! - [`command`]：`cloud_drive_download` 命令（前端「下载 / 另存为」）。
//! - [`download`]：取元数据、307 跟随、`.part` 落盘；网关 `/secure/cloud-drive/download`
//!   （`security/server/routes/cloud_drive.rs`）也走这里，路径先过 fs_guard。
//! - [`redirect`]：§5.15 attachment 的 307 白名单（默认 OSS 规则 + 部署覆盖）。
//! - [`session`]：关闭自动重定向的 Storage 会话。
//! - `upload`（B 部分新增）：`cloud_drive_upload` 命令放 `upload.rs`，在本文件登记
//!   `pub(crate) mod upload;`；错误码加在下面 [`codes`]。
//!
//! 命名约定：Tauri 命令 `cloud_drive_<动词>`，网关路由 `/secure/cloud-drive/<动词>`，
//! 错误码 `CLOUD_DRIVE_<原因>`。进度与取消复用 `cloud_open` 的 `cloud_open_progress` 事件和
//! `cloud_open_cancel` 命令（同一张进行中请求表，payload 形状相同），不再新增。

#[cfg(feature = "gui")]
pub(crate) mod command;
pub(crate) mod download;
pub(crate) mod redirect;
pub(crate) mod session;
pub(crate) mod stream;
#[cfg(test)]
mod tests;
pub(crate) mod upload;

pub(crate) mod codes {
    /// 下载失败（未登录、网络、服务端错误、写文件失败、签名 URL 重取后仍失败）。
    pub const CLOUD_DRIVE_DOWNLOAD_FAILED: &str = "CLOUD_DRIVE_DOWNLOAD_FAILED";
    /// 307 重定向的目标不在白名单内（或带 userinfo、二次重定向），已拒绝跟随。
    pub const CLOUD_DRIVE_REDIRECT_BLOCKED: &str = "CLOUD_DRIVE_REDIRECT_BLOCKED";
    /// 307 重定向的目标不是 https，已拒绝跟随。
    pub const CLOUD_DRIVE_REDIRECT_INSECURE: &str = "CLOUD_DRIVE_REDIRECT_INSECURE";
    /// 单文件超过下载上限。
    pub const CLOUD_DRIVE_TOO_LARGE: &str = "CLOUD_DRIVE_TOO_LARGE";
    /// 用户取消了下载。
    pub const CLOUD_DRIVE_CANCELLED: &str = "CLOUD_DRIVE_CANCELLED";
    /// 上传 / 替换失败（未登录、网络、读本机文件失败、响应不完整）。
    pub const CLOUD_DRIVE_UPLOAD_FAILED: &str = "CLOUD_DRIVE_UPLOAD_FAILED";
    /// 本机文件超过云盘单文件上限（5 GiB），未发起上传。
    pub const CLOUD_DRIVE_UPLOAD_TOO_LARGE: &str = "CLOUD_DRIVE_UPLOAD_TOO_LARGE";
    /// 云盘服务端拒绝（容量、同名、权限、扩展名不一致等），附带服务端状态与信封码。
    pub const CLOUD_DRIVE_UPLOAD_REJECTED: &str = "CLOUD_DRIVE_UPLOAD_REJECTED";
}

/// 只给 codegen 的 `collect_commands!` 用。
#[cfg(feature = "codegen")]
pub use command::__specta__fn__cloud_drive_download;
#[cfg(feature = "gui")]
pub use command::{__cmd__cloud_drive_download, cloud_drive_download};

/// 单文件下载上限：与「下载后打开」一致。
pub(crate) const MAX_DOWNLOAD_BYTES: u64 = super::cloud_open::MAX_FILE_BYTES;

pub(crate) fn normalize_uuid(raw: &str) -> Option<String> {
    super::cloud_open::normalize_object_uuid(raw)
}
