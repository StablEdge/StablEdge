//! 技能与插件（bridgeCapabilities.ts），与终端 `capabilities.list` 同源（能力面板同一份）。
//!
//! 终端没有按对话的插件开关：手机点亮的插件只记在本进程（`Core::plugins`），随这条对话的每一轮
//! 交给 `turn.send`；常驻插件始终在，不受开关影响。
use serde_json::{json, Value};

use super::ack::{self, code, fail, Ack};
use super::manage::content_etag;
use super::{inputs, Core};
use crate::tui_bridge::host_api;

/// 技能说明的字数（bridgeCapabilities.ts `SKILL_DETAIL_LIMIT`）。
const SKILL_DETAIL_LIMIT: usize = 160;
/// 能力清单的字节预算：ack 单帧要在 64 KiB 内（`CAPABILITIES_BYTE_BUDGET`）。
const CAPABILITIES_BYTE_BUDGET: usize = 44 * 1024;
const GROUP_SKILL: &str = "skill";
const GROUP_PLUGIN: &str = "plugin";

fn str_at<'a>(value: &'a Value, key: &str) -> &'a str {
    value.get(key).and_then(Value::as_str).unwrap_or("")
}

async fn capability_groups() -> Value {
    host_api::capabilities().await.unwrap_or_else(|refusal| {
        tracing::debug!(code = %refusal.code, "mobile capability list unavailable");
        Value::Null
    })
}

fn group<'a>(caps: &'a Value, kind: &'static str) -> impl Iterator<Item = &'a Value> {
    let groups = caps
        .get("groups")
        .and_then(Value::as_array)
        .into_iter()
        .flatten();
    groups
        .filter(move |group| group.get("kind").and_then(Value::as_str) == Some(kind))
        .flat_map(|group| {
            group
                .get("items")
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
        })
}

fn available(item: &Value) -> bool {
    item.get("available") != Some(&Value::Bool(false))
}

/// 宿主当前启用的技能名（发送时核对正文里点名的技能）。
pub(super) async fn enabled_skills() -> Vec<String> {
    let caps = capability_groups().await;
    let names = group(&caps, GROUP_SKILL).filter(|item| available(item));
    names.map(|item| str_at(item, "id").to_owned()).collect()
}

/// bridgeCapabilities.ts `clipLine`（按 UTF-16 码元截）。
fn clip_line(text: &str, limit: usize) -> String {
    let flat = text.split_whitespace().collect::<Vec<_>>().join(" ");
    if flat.encode_utf16().count() <= limit {
        return flat;
    }
    let mut used = 0;
    let mut out = String::new();
    for ch in flat.chars() {
        used += ch.len_utf16();
        if used > limit {
            break;
        }
        out.push(ch);
    }
    out.push('…');
    out
}

/// snapshot.ts `fitInOrder`（没有必带项）：按顺序装，装不下的跳过。
fn fit_in_order(items: Vec<Value>, budget: usize) -> Vec<Value> {
    let mut used = 0;
    items
        .into_iter()
        .filter(|item| {
            let size = item.to_string().len() + 1;
            if used + size > budget {
                return false;
            }
            used += size;
            true
        })
        .collect()
}

/// 插件目录（能力面板同源）与常驻插件。
struct Plugins {
    catalog: Vec<(String, String)>,
    resident: Vec<String>,
}

impl Plugins {
    async fn of(caps: &Value) -> Self {
        let catalog = group(caps, GROUP_PLUGIN)
            .map(|item| {
                (
                    str_at(item, "id").to_owned(),
                    str_at(item, "name").to_owned(),
                )
            })
            .filter(|(id, _)| !id.is_empty())
            .collect();
        let state = crate::host::app_state();
        let resident = crate::commands::plugins::plugin_resident_list_inner(state)
            .await
            .unwrap_or_default();
        Self { catalog, resident }
    }

    fn known(&self, id: &str) -> bool {
        self.catalog.iter().any(|(known, _)| known == id)
    }

    fn is_resident(&self, id: &str) -> bool {
        self.resident.iter().any(|known| known == id)
    }

    /// bridgeCapabilities.ts `pluginsFor`。
    fn view(&self, active: &[String]) -> Value {
        let items = self.catalog.iter().map(|(id, name)| {
            let resident = self.is_resident(id);
            let enabled = resident || active.contains(id);
            json!({ "id": id, "name": name, "resident": resident, "enabled": enabled })
        });
        Value::Array(items.collect())
    }
}

fn switch(core: &mut Core, thread_id: &str, plugin_id: &str, on: bool) {
    let active = core.plugins.entry(thread_id.to_owned()).or_default();
    let has = active.iter().any(|id| id == plugin_id);
    if on && !has {
        active.push(plugin_id.to_owned());
    } else if !on && has {
        active.retain(|id| id != plugin_id);
    }
}

/// bridgeCapabilities.ts `applyPluginSwitches`：新对话随第一条消息带来的开关；不认识的、常驻的、
/// 格式不对的项跳过，不影响发送。
pub(super) async fn apply_plugin_switches(core: &mut Core, thread_id: &str, raw: Option<&Value>) {
    let Some(list) = raw.and_then(Value::as_array) else {
        return;
    };
    let plugins = Plugins::of(&capability_groups().await).await;
    for entry in list {
        let id = ack::str_of(entry, "id");
        let Some(on) = entry.get("on").and_then(Value::as_bool) else {
            continue;
        };
        if !id.is_empty() && plugins.known(id) && !plugins.is_resident(id) {
            switch(core, thread_id, id, on);
        }
    }
}

/// `capabilities.list {conversation_id?, etag?}`：插件的 enabled 按这个对话算，不给就按新对话。
pub(super) async fn list(body: &Value) -> Ack {
    let thread_id = ack::str_of(body, "conversation_id");
    let mut core = super::core().await;
    if !thread_id.is_empty() && inputs::thread(&mut core, thread_id).await.is_none() {
        return fail(code::NOT_FOUND, "");
    }
    let caps = capability_groups().await;
    let skills = group(&caps, GROUP_SKILL)
        .filter(|item| available(item))
        .map(|item| {
            let detail = clip_line(str_at(item, "description"), SKILL_DETAIL_LIMIT);
            json!({ "name": str_at(item, "id"), "detail": detail })
        });
    let skills = fit_in_order(skills.collect(), CAPABILITIES_BYTE_BUDGET);
    let active = core.plugins.get(thread_id).cloned().unwrap_or_default();
    let plugins = Plugins::of(&caps).await.view(&active);
    let items = json!({ "skills": skills, "plugins": plugins });
    let etag = content_etag(&items);
    if ack::str_of(body, "etag") == etag {
        return Ok(json!({ "not_modified": true, "etag": etag }));
    }
    Ok(json!({ "items": items, "etag": etag }))
}

/// `plugin.toggle {conversation_id, id, on}`。
pub(super) async fn toggle(body: &Value) -> Ack {
    let thread_id = ack::str_of(body, "conversation_id");
    let plugin_id = ack::str_of(body, "id");
    let Some(on) = body.get("on").and_then(Value::as_bool) else {
        return fail(code::BAD_REQUEST, "");
    };
    if plugin_id.is_empty() {
        return fail(code::BAD_REQUEST, "");
    }
    let mut core = super::core().await;
    if inputs::thread(&mut core, thread_id).await.is_none() {
        return fail(code::NOT_FOUND, "");
    }
    let plugins = Plugins::of(&capability_groups().await).await;
    if !plugins.known(plugin_id) {
        return fail(code::NOT_FOUND, "plugin not found");
    }
    if plugins.is_resident(plugin_id) {
        return fail(code::BAD_REQUEST, "resident plugins are always on");
    }
    switch(&mut core, thread_id, plugin_id, on);
    let active = core.plugins.get(thread_id).cloned().unwrap_or_default();
    Ok(json!({ "plugins": plugins.view(&active) }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clip_line_flattens_and_cuts_by_utf16_units() {
        assert_eq!(clip_line("  a \n b  ", 10), "a b");
        assert_eq!(clip_line("abcdef", 3), "abc…");
        assert_eq!(clip_line("😀😀", 3), "😀…");
    }

    #[test]
    fn fit_in_order_skips_items_that_do_not_fit() {
        let items = vec![json!("aaaa"), json!("bbbbbbbbbb"), json!("c")];
        // "aaaa" = 6 字节 + 1，"c" = 3 字节 + 1；中间那条装不下就跳过。
        assert_eq!(fit_in_order(items, 12), vec![json!("aaaa"), json!("c")]);
    }

    #[test]
    fn groups_pick_items_of_one_kind_and_skills_filter_unavailable() {
        let caps = json!({ "groups": [
            { "kind": "skill", "items": [
                { "id": "a", "available": true }, { "id": "b", "available": false }
            ] },
            { "kind": "plugin", "items": [{ "id": "p1", "name": "P" }] },
        ] });
        let skills: Vec<&str> = group(&caps, GROUP_SKILL)
            .filter(|item| available(item))
            .map(|item| str_at(item, "id"))
            .collect();
        assert_eq!(skills, vec!["a"]);
        assert_eq!(group(&caps, GROUP_PLUGIN).count(), 1);
        assert_eq!(group(&Value::Null, GROUP_PLUGIN).count(), 0);
    }

    #[test]
    fn plugin_view_marks_resident_and_active() {
        let plugins = Plugins {
            catalog: vec![("p1".into(), "One".into()), ("p2".into(), "Two".into())],
            resident: vec!["p2".into()],
        };
        let view = plugins.view(&["p1".to_owned()]);
        assert_eq!(view[0]["enabled"], true);
        assert_eq!(view[0]["resident"], false);
        assert_eq!(view[1]["enabled"], true);
        assert_eq!(view[1]["resident"], true);
        assert_eq!(plugins.view(&[])[0]["enabled"], false);
    }

    #[test]
    fn switch_adds_and_removes_once() {
        let mut core = Core::default();
        switch(&mut core, "t1", "p1", true);
        switch(&mut core, "t1", "p1", true);
        assert_eq!(core.plugins["t1"], vec!["p1".to_owned()]);
        switch(&mut core, "t1", "p1", false);
        assert!(core.plugins["t1"].is_empty());
    }
}
