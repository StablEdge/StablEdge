//! 宿主能力的桥协议常量（方案 C 能力线）：`hello.host` 上追加的静态能力串、`hello.host.runtime_caps`
//! 字段名、能力变化事件名。实现在 `runtime_caps.rs`。
//!
//! 放在单独的文件里，不进 `protocol.rs` 的 `methods` / `events` / `codes`：那三个模块由
//! `scripts/gen-bridge-protocol-doc.mjs` 生成进 `docs/桥协议.md`，这里的条目另在 `docs/events.md` §7A 登记。
//! 客户端（`tui/src/protocol.rs`）有同名常量，改名要两边一起改。

/// `hello.host.capabilities` 里追加的静态能力串：列出来的才支持。
pub mod capabilities {
    /// 宿主在 `hello.host.runtime_caps.screen_capture` 报**现在**能不能截屏，并在变化时推
    /// `host_capabilities_changed`。只是「会报」，不代表现在能截；能不能截只看 `runtime_caps`。
    pub const SCREEN_CAPTURE: &str = "screen.capture";
    /// 回答 Agent 提问卡时认 `frontend_unsupported` 标记：当前前端处理不了这张卡（不是用户拒绝），
    /// sidecar 让模型提示用户到图形版处理。
    pub const QUESTION_UNSUPPORTED_MARKER: &str = "question.unsupported_marker";

    /// 宿主一律追加的静态能力串。
    pub const STATIC: [&str; 2] = [SCREEN_CAPTURE, QUESTION_UNSUPPORTED_MARKER];
}

/// 推送事件名。
pub mod events {
    /// 宿主能力变了：`data` 同 `hello.host.runtime_caps`（`{screen_capture, agent_browser, desktop_notify,
    /// browser_user_session}`），宿主每 5 秒探一次，变了才推，广播。
    pub const HOST_CAPABILITIES_CHANGED: &str = "host_capabilities_changed";
}

/// `hello.host` 里的字段名。
pub mod fields {
    /// 能力串列表（已有字段，见 `host_caps::hello_host`）。
    pub const CAPABILITIES: &str = "capabilities";
    /// 当前能力快照，形状同 `host::capabilities::HostCapabilities`，每次都带全部字段。
    pub const RUNTIME_CAPS: &str = "runtime_caps";
}
