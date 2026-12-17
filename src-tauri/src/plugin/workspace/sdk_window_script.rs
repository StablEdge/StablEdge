//! 注入 SDK 的插件窗口片段：`stabledgePlugin.window`、`stabledgePlugin.profile`，
//! 以及窗口 surface 内 `[data-se-drag-region]` 的自动拖动绑定。
//!
//! 单独成文件，避免 `sdk_script.rs` 超过 350 行；依赖其中的 `context`、`request` 与 `events`。
//! 两个命名空间在所有 surface 都存在：是否可用由宿主裁决并返回明确错误码（如面板里
//! `capabilities()` 返回 `PLUGIN_WINDOW_PERMISSION_DENIED`），脚本只做参数整形，不伪造成功。

use crate::plugin::generated_workspace_protocol::{events, methods};

/// 插件自己标的拖拽区与排除区；属性名与 plugin-creator `windows-surfaces.md` §8.3 一致。
const DRAG_REGION_SELECTOR: &str = "[data-se-drag-region]";
/// 拖拽区内照常接收点击的元素：显式排除标记与常见可交互元素。
const NO_DRAG_SELECTOR: &str = concat!(
    "[data-se-no-drag], button, input, textarea, select, option, a, ",
    "[contenteditable]:not([contenteditable=\"false\"])"
);

pub(super) fn render() -> String {
    format!(
        r#"function userActivated() {{
  return Boolean(navigator.userActivation && navigator.userActivation.isActive);
}}
const WINDOW_EVENT_NAMES = Object.freeze({{
  opened: "{window_opened}",
  closed: "{window_closed}",
  focus_changed: "{window_focus_changed}"
}});
const windowApi = Object.freeze({{
  open: (windowId) => request("{window_open}", {{
    window_id: typeof windowId === "string" ? windowId : windowId && windowId.window_id,
    user_activated: userActivated()
  }}),
  close: (windowHandle) => request("{window_close}", windowHandle === undefined || windowHandle === null
    ? {{}}
    : {{ window_handle: windowHandle }}),
  focus: (windowHandle) => request("{window_focus}", {{
    window_handle: windowHandle,
    user_activated: userActivated()
  }}),
  setTitle: (title) => request("{window_set_title}", {{ title }}),
  setLayout: (layoutId) => request("{window_set_layout}", {{ layout_id: layoutId }}),
  startDragging: () => request("{window_start_drag}"),
  capabilities: () => request("{window_capabilities}"),
  setPosition: (position = {{}}) => request("{window_set_position}", {{
    x: position.x,
    y: position.y,
    display: position.display,
    user_activated: userActivated()
  }}),
  displays: () => request("{window_displays}"),
  on(name, listener) {{
    if (!Object.prototype.hasOwnProperty.call(WINDOW_EVENT_NAMES, name) || typeof listener !== "function") {{
      throw new TypeError(`Unknown window event: ${{String(name)}}`);
    }}
    return events.on(WINDOW_EVENT_NAMES[name], listener);
  }}
}});
const profileApi = Object.freeze({{
  setStatus: (itemId, text) => request("{profile_set_status}", {{ item_id: itemId, text }})
}});
// 只在插件窗口 surface 绑定；面板等位置没有可拖的窗口，什么都不做。冒泡阶段监听，
// 插件自己 stopPropagation 即可接管判定。
if (context.surfaceKind === "{window_surface_kind}") {{
  document.addEventListener("pointerdown", (event) => {{
    if (event.button !== 0 || event.isPrimary === false) return;
    const target = event.target;
    if (!(target instanceof Element)) return;
    const region = target.closest('{drag_region_selector}');
    if (!region) return;
    const blocked = target.closest('{no_drag_selector}');
    if (blocked && region.contains(blocked)) return;
    request("{window_start_drag}").catch(() => {{}});
  }});
}}"#,
        window_opened = events::WINDOW_OPENED,
        window_closed = events::WINDOW_CLOSED,
        window_focus_changed = events::WINDOW_FOCUS_CHANGED,
        window_open = methods::WINDOW_OPEN,
        window_close = methods::WINDOW_CLOSE,
        window_focus = methods::WINDOW_FOCUS,
        window_set_title = methods::WINDOW_SET_TITLE,
        window_set_layout = methods::WINDOW_SET_LAYOUT,
        window_start_drag = methods::WINDOW_START_DRAG,
        window_capabilities = methods::WINDOW_CAPABILITIES,
        window_set_position = methods::WINDOW_SET_POSITION,
        window_displays = methods::WINDOW_DISPLAYS,
        profile_set_status = methods::PROFILE_SET_STATUS,
        window_surface_kind = super::window_surface::WINDOW_SURFACE_KIND,
        drag_region_selector = DRAG_REGION_SELECTOR,
        no_drag_selector = NO_DRAG_SELECTOR,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sdk_source() -> String {
        super::super::sdk_script::render(&serde_json::json!({
            "protocolVersion": "1.0",
            "instanceId": "test",
            "nonce": "test",
            "surfaceKind": "window"
        }))
    }

    #[test]
    fn window_api_uses_registry_method_names() {
        let source = render();
        for method in [
            methods::WINDOW_OPEN,
            methods::WINDOW_CLOSE,
            methods::WINDOW_FOCUS,
            methods::WINDOW_SET_TITLE,
            methods::WINDOW_SET_LAYOUT,
            methods::WINDOW_START_DRAG,
            methods::WINDOW_CAPABILITIES,
            methods::WINDOW_SET_POSITION,
            methods::WINDOW_DISPLAYS,
            methods::PROFILE_SET_STATUS,
        ] {
            assert!(
                source.contains(&format!(r#"request("{method}""#)),
                "{method}"
            );
        }
    }

    #[test]
    fn window_api_members_match_sdk_type() {
        let source = render();
        for member in [
            "open: (windowId)",
            "close: (windowHandle)",
            "focus: (windowHandle)",
            "setTitle: (title)",
            "setLayout: (layoutId)",
            "startDragging: ()",
            "capabilities: ()",
            "setPosition: (position = {})",
            "displays: ()",
            "on(name, listener)",
            "setStatus: (itemId, text)",
        ] {
            assert!(source.contains(member), "{member}");
        }
    }

    #[test]
    fn set_position_sends_only_schema_fields() {
        let source = render();
        let body = source
            .split(&format!(
                r#"request("{}", {{"#,
                methods::WINDOW_SET_POSITION
            ))
            .nth(1)
            .and_then(|rest| rest.split("}),").next())
            .expect("setPosition body");
        for field in [
            "x: position.x",
            "y: position.y",
            "display: position.display",
            "user_activated: userActivated()",
        ] {
            assert!(body.contains(field), "{field}");
        }
        assert_eq!(body.matches(':').count(), 4);
        assert!(source.contains(&format!(
            r#"displays: () => request("{}")"#,
            methods::WINDOW_DISPLAYS
        )));
    }

    #[test]
    fn window_api_shapes_params_for_bridge_schema() {
        let source = render();
        assert!(source.contains("user_activated: userActivated()"));
        assert!(source.contains("layout_id: layoutId"));
        assert!(source.contains("item_id: itemId, text"));
        assert!(source.contains("{ window_handle: windowHandle }"));
    }

    #[test]
    fn window_events_map_to_registry_event_names() {
        let source = render();
        assert!(source.contains(&format!(r#"opened: "{}""#, events::WINDOW_OPENED)));
        assert!(source.contains(&format!(r#"closed: "{}""#, events::WINDOW_CLOSED)));
        assert!(source.contains(&format!(
            r#"focus_changed: "{}""#,
            events::WINDOW_FOCUS_CHANGED
        )));
        assert!(source.contains("return events.on(WINDOW_EVENT_NAMES[name], listener)"));
    }

    #[test]
    fn drag_region_binds_only_in_window_surface_and_skips_interactive_targets() {
        let source = render();
        assert!(source.contains(&format!(
            r#"context.surfaceKind === "{}""#,
            super::super::window_surface::WINDOW_SURFACE_KIND
        )));
        assert!(source.contains(r#"addEventListener("pointerdown""#));
        assert!(source.contains("event.button !== 0"));
        assert!(source.contains(&format!("target.closest('{DRAG_REGION_SELECTOR}')")));
        assert!(source.contains(&format!("target.closest('{NO_DRAG_SELECTOR}')")));
        for excluded in [
            "[data-se-no-drag]",
            "button",
            "input",
            "textarea",
            "select",
            "a,",
            "[contenteditable]",
        ] {
            assert!(NO_DRAG_SELECTOR.contains(excluded), "{excluded}");
        }
        assert!(source.contains(&format!(
            r#"request("{}").catch(() => {{}})"#,
            methods::WINDOW_START_DRAG
        )));
    }

    #[test]
    fn sdk_script_mounts_window_and_profile_namespaces() {
        let source = sdk_source();
        assert!(source.contains("window: windowApi"));
        assert!(source.contains("profile: profileApi"));
        assert!(source.contains("const windowApi = Object.freeze"));
        assert!(source.contains("const profileApi = Object.freeze"));
        assert!(!source.contains("{window_script}"));
    }
}
