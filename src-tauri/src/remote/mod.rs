//! SSH 远程项目支持（连接层 / 凭据 / TOFU / SFTP）。
//!
//! 分层（每个运行时文件 ≤ 350 行，强制性要求 §三）：
//! - [`constants`]：端口 / 超时 / 重试 / keepalive / 上限等具名常量；
//! - [`codes`]：`SSH_*` / `SFTP_*` 域错误码（前端 `errorCodes.ts` 对齐）;
//! - [`error`]：域内错误形状 → `SerializableError` 映射；
//! - [`profile`]：`ssh_profile` CRUD，凭据经 OS keyring；
//! - [`known_hosts`]：TOFU 指纹判定与 `ssh_known_host` 表读写；
//! - [`connection`]：russh 会话建立 / 复用 / 退避重连（挂 `AppState`）;
//! - [`sftp`]：与 `fs_local` 对等的远端文件操作（`fs_*` 命令按 kind 分流）;
//!   有界读取 `read_head` 在 `sftp_head`，经 `sftp` 再导出;
//! - [`exec`]：exec 通道一次性命令执行（agent shell oneshot 分流）与远端 OS 探测。
//!
//! 边界（强制性要求 §2.2 B1/B4）：前端不直触 SSH，一切经 Tauri command；
//! 密码 / passphrase 只进 OS keyring，不落盘。

pub mod codes;
pub mod connection;
pub mod constants;
pub mod error;
pub mod exec;
pub mod key_path;
pub mod known_hosts;
pub mod profile;
pub mod sftp;
mod sftp_head;

pub use connection::{ConnectionManager, SftpGuard};
pub use error::RemoteError;
