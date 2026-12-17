//! 注入 SDK 的 W4 窗口间通信片段：`stabledgePlugin.surface.{postMessage, onMessage}`。
//!
//! 单独成文件，避免 `sdk_script.rs` 超过 350 行；依赖其中的 `request` 与 `events`。
//! 只做参数整形，大小、可序列化、限频与发送方身份都由宿主裁决。

use crate::plugin::generated_workspace_protocol::{events, methods};

pub(super) fn render() -> String {
    format!(
        r#"const surfaceApi = Object.freeze({{
  postMessage: (target, data, options = {{}}) => request("{surface_post_message}", options && options.window_handle
    ? {{ target, data, window_handle: options.window_handle }}
    : {{ target, data }}),
  onMessage: (listener) => events.on("{surface_message}", listener)
}});"#,
        surface_post_message = methods::SURFACE_POST_MESSAGE,
        surface_message = events::SURFACE_MESSAGE,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn surface_api_uses_registry_names() {
        let source = render();
        assert!(source.contains(methods::SURFACE_POST_MESSAGE));
        assert!(source.contains(events::SURFACE_MESSAGE));
        assert!(source.contains("window_handle: options.window_handle"));
    }
}
