//! 注入 SDK 的主题同步片段：`ready()` 返回与 `host.theme_changed` 时，把宿主主题写到
//! `<html data-theme>` 与 `style.colorScheme`，主题样式表据此切换明暗。
//!
//! 载荷带 `vars`（用户主题的 `--se-*` 变量表）时写到 `<html>` 的行内样式，并清掉上次写过、
//! 这次没有的；只接受 `--se-` 开头、取值是字符串的项。不带 `vars` 时不动已写的变量。
//!
//! 与 manifest `ui.theme` 无关：设为 `none` 的插件不注入样式表，但仍拿到 `data-theme`。
//! 单独成文件，避免 `sdk_script.rs` 超过 350 行；依赖其中的 `events`。片段紧跟在窗口片段之后拼入
//! （见 [`append_to`]），必须早于 `ready()` 的定义。

use crate::plugin::generated_workspace_protocol::events;

/// 宿主下发的主题取值；与前端 `PLUGIN_SURFACE_THEME` 一致。未知值一律不应用。
const THEME_LIGHT: &str = "light";
const THEME_DARK: &str = "dark";
/// 插件主题变量前缀；与前端 `pluginThemeVars` 一致。
const VAR_PREFIX: &str = "--se-";

/// 把主题片段接在 `preceding` 之后，供 `sdk_script::render` 拼接。
pub(super) fn append_to(preceding: String) -> String {
    format!("{preceding}\n{}", render())
}

fn render() -> String {
    format!(
        r#"const hostThemeVarNames = new Set();
function applyHostThemeVars(vars) {{
  if (!vars || typeof vars !== "object" || Array.isArray(vars)) return;
  const style = document.documentElement.style;
  const next = new Set();
  for (const [name, value] of Object.entries(vars)) {{
    if (!name.startsWith("{var_prefix}") || typeof value !== "string") continue;
    style.setProperty(name, value);
    next.add(name);
  }}
  for (const name of hostThemeVarNames) {{
    if (!next.has(name)) style.removeProperty(name);
  }}
  hostThemeVarNames.clear();
  next.forEach((name) => hostThemeVarNames.add(name));
}}
function applyHostTheme(payload) {{
  if (payload && typeof payload === "object") applyHostThemeVars(payload.vars);
  const theme = payload && payload.theme;
  if (theme !== "{light}" && theme !== "{dark}") return;
  const root = document.documentElement;
  root.dataset.theme = theme;
  root.style.colorScheme = theme;
}}
events.on("{host_theme_changed}", applyHostTheme);"#,
        light = THEME_LIGHT,
        dark = THEME_DARK,
        var_prefix = VAR_PREFIX,
        host_theme_changed = events::HOST_THEME_CHANGED,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn theme_script_applies_dataset_and_color_scheme_on_theme_event() {
        let source = render();
        assert!(source.contains("root.dataset.theme = theme"));
        assert!(source.contains("root.style.colorScheme = theme"));
        assert!(source.contains(&format!(
            r#"events.on("{}", applyHostTheme)"#,
            events::HOST_THEME_CHANGED
        )));
    }

    #[test]
    fn theme_script_writes_and_clears_prefixed_vars() {
        let source = render();
        assert!(source.contains(&format!(r#"name.startsWith("{VAR_PREFIX}")"#)));
        assert!(source.contains(r#"typeof value !== "string""#));
        assert!(source.contains("style.setProperty(name, value)"));
        assert!(source.contains("style.removeProperty(name)"));
        assert!(source.contains("applyHostThemeVars(payload.vars)"));
    }

    #[test]
    fn append_to_keeps_preceding_script_first() {
        let source = append_to("const windowApi = 1;".to_string());
        assert!(source.starts_with("const windowApi = 1;\n"));
        assert!(source.ends_with(&render()));
    }

    #[test]
    fn theme_script_ignores_unknown_theme_values() {
        let source = render();
        assert!(source.contains(&format!(
            r#"if (theme !== "{THEME_LIGHT}" && theme !== "{THEME_DARK}") return;"#
        )));
    }
}
