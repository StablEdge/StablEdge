//! 出口中继 `net.upstream` 的通用层（对齐稿 v0.1 §3.4；0.4.7 管道化第一段）。
//!
//! - [`origin`]：origin 规范化，信任表登记和放行判断共用。
//! - [`scope`]：按放行范围卡 scheme 和 IP（两种范围互斥）。
//! - [`authority`]：代填与放行范围的扩展点 `UpstreamAuthority`（OnceLock 装一次；Me 在 `me` feature 里装）。
//!
//! - [`relay`]：中继本身（发请求、写头、不跟随跳转、流式回包），`relay::register` 把它登记进管道方法表。
//! - [`params`]、[`pin`]、[`redact`]、[`audit`]：参数解析、地址判定与钉住、回包打码、审计。

mod audit;
pub(crate) mod authority;
pub(crate) mod origin;
mod params;
mod pin;
mod redact;
pub(crate) mod relay;
pub(crate) mod scope;
