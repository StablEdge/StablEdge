//! sidecar 进程域聚合（P7-7 PR-G 拆分入口；0.4.7 管道化后宿主与 sidecar 只走私有管道）。
//!
//! 子模块：
//!
//! - [`codes`]：sidecar 域错误码常量真源（与 `command-policy.json` /
//!   `errorCodes.ts` 协议契约一致）。
//! - [`error`]：[`SidecarStartError`] + 构造器 + `should_retry_start`
//!   重试白名单。
//! - [`stderr`]：sidecar stderr 环形缓冲（容量 20 行）+ 启动失败诊断
//!   `; recent stderr: ...` 拼接。
//! - [`binary`]：sidecar 可执行 / Python 解释器查找（dev 优先 →
//!   生产 plain 名 / 三元组后缀名 / `binaries/` 目录依次探测）。
//! - [`locate`]：sidecar 路径选择纯函数（debug 优先编译期
//!   `CARGO_MANIFEST_DIR` 定位源码，不受 `CARGO_TARGET_DIR` 影响）。
//! - [`bin_names`]：sidecar / connector 文件名与 Linux 正式包产品名的单一来源
//!   （Linux 正式包改名后新旧名字的取舍）。
//! - [`command`]：拼启动命令（参数、环境变量）。
//! - [`manager`]：[`SidecarManager`] 主体（spawn / 管道握手 / `shutdown` 通知 / Drop 兜底）。
//! - [`client`]：宿主发往 sidecar 的请求客户端 [`SidecarHttp`]（经当前代际的管道走 `http`）。
//! - [`launch_env`]：启动 sidecar 时经环境变量告诉它的本机事实（日志目录、开不开放插件）。
//! - [`exit_watch`]：子进程退出看守，退出即清代际、PID（11-23 B1）。
//! - [`upstream`]：出口中继 `net.upstream` 的通用层。
//! - [`pipe`]：宿主 ↔ sidecar 私有管道（分帧、多路复用、流控、握手、生命周期）。
//! - [`unpack_tmp`]：Linux 上 sidecar、渠道连接器的解包位置（`TMPDIR` 指到本机应用目录下、原值另行带过去）。

pub mod codes;

/// 产品名与 connector 文件名也从这里取，故对 crate 可见。
pub(crate) mod bin_names;
/// 代码节点（[`crate::security::code_run`]）复用同一份 sidecar 可执行 / 解释器查找。
pub(crate) mod binary;
pub(crate) mod client;
pub(crate) mod command;
mod error;
mod exit_watch;
mod launch_env;
mod locate;
mod manager;
/// 私有管道。宿主侧已接上（含自动重启发的 `Restarting`）；Me 适配层用的订阅、`call` / `stream`
/// 和文件通道随后续提交接上，接上后删掉这里的 `allow`。
#[allow(dead_code)]
pub(crate) mod pipe;
mod stderr;
/// 渠道连接器（`channel/lifecycle.rs`）和启动流程也用，故对 crate 可见。
pub(crate) mod unpack_tmp;
/// 出口中继通用层（origin 规范化、放行范围、代填扩展点）。调用方 `net.upstream` 中继和 Me 的
/// 适配层随后续提交接上，接上后删掉这里的 `allow`。
#[allow(dead_code)]
pub(crate) mod upstream;

pub(crate) use client::{SidecarHttp, SidecarHttpError, SidecarResponse};
pub use error::SidecarStartError;
pub use exit_watch::CrashHook;
pub use manager::SidecarManager;

// `resource_check` 的生产判定复用同一份冻结包候选，不另拼路径。
pub(crate) use locate::frozen_candidates;
