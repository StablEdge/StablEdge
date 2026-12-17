//! 手机随行：iPhone 端 App（暂名 SER）与本机的配对、鉴权与转发。
//!
//! 方案见 `docs/手机随行配对方案.md`。分工：
//!
//! * 宿主（本模块）：一次性令牌、自签证书、局域网 WSS 监听、配对确认、挑战应答鉴权、
//!   设备账本（重命名 / 吊销）、心跳与吊销即断。
//! * 前端（`src/features/mobile-companion`）：鉴权之后的业务帧。手机等同本人坐在电脑前，
//!   发消息、审批、回答、停止都走桌面现成的 chatStore 动作，按桌面当前的模式与权限执行；
//!   对话快照与增量缺省由宿主投影：主窗口经 `commands::mobile_bridge_input` 送来投影输入，
//!   `window_projection`（只在图形版里编）调共用的 `business::view` 算帧推给手机（齐5）；界面偏好
//!   `mobile.projection_source = ts` 时仍由前端算好经 `commands::mobile_push` 推。
//!   业务帧交给谁由 [`business`] 登记点决定：图形版交给前端；纯终端宿主由宿主内的业务层
//!   （`business::headless`）按同一套规则处理，投影与图形版共用 `business::view`。
//!
//! IM 渠道由 sidecar 连接器拨出，这里没有连接器进程，所以不进 `channel::ConnectorLifecycle`，
//! 只在远端控制页与其它渠道并列。
//!
//! 两种宿主同一份（方案 C 第 2 步）：监听器、中转控制连接、配对 / 鉴权、手机会话的帧处理与离线
//! 推送都走宿主上下文（`crate::host::*`），不再要应用句柄，纯终端宿主 `stabledge-host` 也能扫码配对、
//! 局域网 / 中转连接、收推送；下面标了 `cfg(feature = "gui")` 的只剩 tauri 命令壳及其专用的设置模块。
pub mod auth;
pub mod business;
pub(crate) mod colleague_confirm;
pub mod colleague_confirm_card;
#[cfg(feature = "gui")]
pub mod colleague_confirm_commands;
#[cfg(test)]
mod colleague_confirm_fixtures;
mod colleague_confirm_flow;
pub mod commands;
pub mod devices;
pub mod devices_safety;
mod download;
pub mod events;
pub mod feature;
pub(crate) mod file_name;
mod flavor_view;
pub(crate) mod frame_cursor;
#[cfg(test)]
mod golden_desk;
#[cfg(test)]
mod golden_tests;
mod handshake;
pub mod identity;
mod inbox_caps;
mod inbox_key;
pub(crate) mod inbox_watch;
mod ledger;
mod link;
pub(crate) mod listener_host;
pub mod net;
mod origin;
mod pairing;
pub mod payload;
pub mod payload_short;
mod phone_cards;
pub mod protocol;
mod protocol_features;
pub mod push;
#[cfg(feature = "gui")]
pub mod push_commands;
mod push_revoke;
mod push_route;
mod push_watch;
pub mod relay;
#[cfg(feature = "gui")]
pub mod relay_commands;
mod relay_host;
mod relay_secrets;
#[cfg(feature = "gui")]
pub mod relay_settings;
mod relay_state;
pub(crate) mod relay_switch;
mod relay_ticket;
pub mod safety_codes;
pub(crate) mod secret_input;
pub mod secret_input_card;
#[cfg(feature = "gui")]
pub mod secret_input_commands;
mod secret_input_exec;
mod secret_input_flow;
mod secret_input_submit;
mod server;
mod service;
pub(crate) mod team_phone_exec;
mod team_todo_colleagues;
mod thread_safety;
mod thread_safety_audit;
mod thread_safety_challenge;
mod thread_safety_flow;
mod thread_safety_gate;
mod thread_safety_keys;
mod thread_safety_query;
pub mod token;
mod upload;
pub mod vault;
// 只服务于图形版窗口的投影，纯终端由 headless 投影负责。
#[cfg(feature = "gui")]
mod window_projection;

pub use listener_host::autostart;
/// 图形版窗口是否把投影交给了宿主（宿主定时轮提醒 `host::delivery` 据此接手）。
pub(crate) use push_watch::window_host_mode;
/// 手机上传的收件箱目录；知识库 `kb.upload` 校验来源文件时用同一个（`kb_client::inbox`）。
pub(crate) use upload::inbox_dir;

/// 把 `thread.safety.changed` 推给所有在线手机（`crate::thread_safety::broadcast` 调用，非阻塞）。
pub(crate) fn broadcast_thread_safety_changed(body: serde_json::Value) {
    let frame = protocol::Frame::new(protocol::types::THREAD_SAFETY_CHANGED, body);
    service::SERVICE.push(None, &frame);
}
