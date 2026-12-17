//! 注入 SDK 的对话包裹片段：`stabledgePlugin.chat` 的 `insertChip` 与 `startChipDrag`（0.4.6 插件包裹）。
//! `startChipDrag` 的实现在 `sdk_chip_drag_script.rs`，由 [`append_to`] 接在 `chatApi` 之前，
//! 免得 `const` 未声明就被引用。
//!
//! 单独成文件，避免 `sdk_script.rs` 超过 350 行。依赖其中的 `request` 与窗口片段的 `userActivated`
//! （函数声明，调用时已就绪）。SDK 方法叫 `insertChip`，线上方法是注册表里的 `chat.insert_chip`。
//! 脚本只做参数整形；声明、大小上限、手势与落点一律由宿主裁决并返回明确错误码。
//!
//! 同一片段还带示例卡查看浮层的 `stabledgePlugin.starterView`（0.4.6）：`context()` 读 `bridge.ready`
//! 下发的 `initial_context.starter_view`（`ready` 里调 `adoptStarterView` 记下），不在浮层里时为 `null`；
//! `apply()` 发 `starter_view.apply`，只带手势标记、不带卡片标识——执行哪张卡由宿主按会话绑定定。
//! 关浮层用现有的 `ui.close`。

use crate::plugin::generated_workspace_protocol::methods;

/// 把拖拽片段与本片段依次接在 `preceding` 之后，供 `sdk_script::render` 拼接。
pub(super) fn append_to(preceding: String) -> String {
    format!(
        "{preceding}\n{}\n{}",
        super::sdk_chip_drag_script::render(),
        render()
    )
}

fn render() -> String {
    format!(
        r#"const chatApi = Object.freeze({{
  // 手势判法同 window.open：浏览器在消息事件上附带激活状态，宿主据此核实，插件自报不算数。
  insertChip: (options) => {{
    const fields = options || {{}};
    return request("{chat_insert_chip}", {{
      chip: fields.chip,
      label: fields.label,
      ref: fields.ref,
      text: fields.text,
      files: fields.files,
      user_activated: userActivated()
    }});
  }},
  // 按下即拖：实现见 sdk_chip_drag_script.rs，已在本片段之前注入。
  startChipDrag
}});
// 示例卡查看浮层：上下文随 bridge.ready 的 initial_context.starter_view 下发，别的位置没有。
let starterViewContext = null;
function adoptStarterView(host) {{
  const initial = host && host.initial_context;
  const value = initial && initial.starter_view;
  starterViewContext = value && typeof value === "object" ? Object.freeze({{ ...value }}) : null;
}}
const starterViewApi = Object.freeze({{
  context: () => starterViewContext,
  // 不带卡片标识：宿主只执行开浮层时那张卡；手势判法同 insertChip。
  apply: () => request("{starter_view_apply}", {{ user_activated: userActivated() }})
}});"#,
        chat_insert_chip = methods::CHAT_INSERT_CHIP,
        starter_view_apply = methods::STARTER_VIEW_APPLY,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sdk_source() -> String {
        super::super::sdk_script::render(&serde_json::json!({
            "protocolVersion": "1.0",
            "instanceId": "test",
            "nonce": "test"
        }))
    }

    #[test]
    fn insert_chip_uses_the_registry_name_and_the_gesture_flag() {
        let source = render();
        let body = source
            .split(&format!(r#"request("{}", {{"#, methods::CHAT_INSERT_CHIP))
            .nth(1)
            .and_then(|rest| rest.split("});").next())
            .expect("insertChip body");
        for field in [
            "chip: fields.chip",
            "label: fields.label",
            "ref: fields.ref",
            "text: fields.text",
            "files: fields.files",
            "user_activated: userActivated()",
        ] {
            assert!(body.contains(field), "{field}");
        }
        assert!(source.contains("insertChip: (options)"));
        assert!(source.contains("  startChipDrag\n});"));
    }

    #[test]
    fn sdk_mounts_chat_at_top_level() {
        let source = sdk_source();
        assert!(source.contains("chat: chatApi"));
        assert!(
            source.find("const chatApi").unwrap()
                < source.find("Object.defineProperty(window").unwrap()
        );
        assert!(source.contains("function userActivated()"));
        assert!(
            source.find("const startChipDrag = (() => {").unwrap()
                < source.find("const chatApi").unwrap()
        );
    }

    #[test]
    fn starter_view_apply_sends_only_the_gesture_flag() {
        let source = render();
        let call = format!(
            r#"apply: () => request("{}", {{ user_activated: userActivated() }})"#,
            methods::STARTER_VIEW_APPLY
        );
        assert!(source.contains(&call), "{call}");
        let api = source
            .split("const starterViewApi")
            .nth(1)
            .expect("starterViewApi");
        assert!(!api.contains("card_id"));
        assert!(source.contains("context: () => starterViewContext"));
        assert!(source.contains("initial.starter_view"));
    }

    #[test]
    fn sdk_mounts_starter_view_and_adopts_its_context_on_ready() {
        let source = sdk_source();
        assert!(source.contains("starterView: starterViewApi"));
        assert!(source.contains("function adoptStarterView(host)"));
        let ready = source
            .split("ready: async () => {")
            .nth(1)
            .and_then(|rest| rest.split("return host;").next())
            .expect("ready body");
        assert!(ready.contains("adoptStarterView(host)"));
        assert!(
            source.find("const starterViewApi").unwrap()
                < source.find("Object.defineProperty(window").unwrap()
        );
    }

    #[test]
    fn append_to_keeps_the_preceding_fragment_first() {
        let source = append_to("const surfaceApi = 1;".to_string());
        assert!(source.starts_with("const surfaceApi = 1;\n"));
        assert!(source.contains(&super::super::sdk_chip_drag_script::render()));
        assert!(source.ends_with(&render()));
    }
}
