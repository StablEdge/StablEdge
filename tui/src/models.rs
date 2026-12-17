//! 模型浮层的数据（设计稿 §4.3）：目录、分组、筛选、思考强度。
//! 分组只看目录数据：专属在最上面并带「专属」标签，其余不写组名；不写死任何厂商，不出现「共享」。

use crossterm::event::{KeyCode, KeyEvent, KeyModifiers};
use serde_json::{json, Value};

use crate::app::{App, Overlay};
use crate::commands::{effort_label, EFFORTS};
use crate::protocol::methods;

const DEDICATED_SCOPE: &str = "dedicated";

#[derive(Clone, Debug, Default)]
pub struct ModelItem {
    pub key: String,
    pub name: String,
    pub description: String,
    pub dedicated: bool,
    pub efforts: Vec<String>,
    pub vision: bool,
    pub context: Option<u64>,
    pub pricing: Option<String>,
    pub group: Option<String>,
}

fn s(v: &Value, key: &str) -> String {
    v.get(key)
        .and_then(Value::as_str)
        .unwrap_or_default()
        .to_owned()
}

impl ModelItem {
    fn from_value(v: &Value) -> Self {
        let caps = &v["capabilities"];
        let mut efforts: Vec<String> = v
            .get("thinking_efforts")
            .and_then(Value::as_array)
            .map(|a| {
                // 宿主给 `{id, display_name, is_default}`；旧形状是纯字符串。
                a.iter()
                    .filter_map(|e| e.as_str().or_else(|| e.get("id").and_then(Value::as_str)))
                    .map(str::to_owned)
                    .collect()
            })
            .unwrap_or_default();
        // 按 低 < 中 < 高 < 最大 < 默认 排；不认识的放最后。
        efforts.sort_by_key(|e| {
            EFFORTS
                .iter()
                .position(|(k, _)| k == e)
                .unwrap_or(EFFORTS.len())
        });
        let pricing = crate::pricing::label(caps.get("pricing"));
        let key = s(v, "key");
        let name = match s(v, "display_name") {
            n if n.is_empty() => key.clone(),
            n => n,
        };
        let group = match v.get("group") {
            Some(Value::String(g)) => Some(g.clone()),
            Some(g) => g.get("name").and_then(Value::as_str).map(str::to_owned),
            None => None,
        };
        Self {
            key,
            name,
            description: s(v, "description"),
            // StablEdge Me 的模型都是用户自己的，不分「专属」（对齐稿 v1 W4b）。
            dedicated: !cfg!(feature = "me") && s(v, "access_scope") == DEDICATED_SCOPE,
            efforts,
            vision: caps.get("is_multimodal").and_then(Value::as_bool) == Some(true),
            context: caps.get("context_window_tokens").and_then(Value::as_u64),
            pricing,
            group: group.filter(|g| !g.is_empty()),
        }
    }

    /// `200K` / `1M`。
    pub fn context_label(&self) -> Option<String> {
        let n = self.context?;
        Some(if n >= 1_000_000 {
            format!("{}M", n / 1_000_000)
        } else {
            format!("{}K", n / 1000)
        })
    }
}

/// 列表里的一行：组标题（不可选）或模型。
pub enum Row {
    Header(String),
    Model(usize),
}

pub struct ModelPicker {
    pub items: Vec<ModelItem>,
    pub filter: String,
    /// 光标在第几个模型（`rows` 里可选的那些）。
    pub cursor: usize,
    /// 光标所在模型选的强度下标。
    pub effort: usize,
    pub current: Option<String>,
}

/// 目录应答 → 模型项。宿主老版本只回 `keys` 时退成只有名字的项。
pub fn parse_catalog(listing: &Value) -> Vec<ModelItem> {
    if let Some(items) = listing.get("items").and_then(Value::as_array) {
        return items.iter().map(ModelItem::from_value).collect();
    }
    listing
        .get("keys")
        .and_then(Value::as_array)
        .map(|keys| {
            keys.iter()
                .filter_map(Value::as_str)
                .map(|k| ModelItem {
                    key: k.to_owned(),
                    name: k.to_owned(),
                    ..ModelItem::default()
                })
                .collect()
        })
        .unwrap_or_default()
}

impl ModelPicker {
    /// 筛选后的行：专属一组在最上面，其余按目录给的 group 分（没有 group 不写组名）。
    pub fn rows(&self) -> Vec<Row> {
        let f = self.filter.to_lowercase();
        let hit = |m: &ModelItem| {
            f.is_empty()
                || m.name.to_lowercase().contains(&f)
                || m.key.to_lowercase().contains(&f)
                || m.description.to_lowercase().contains(&f)
        };
        let mut rows = Vec::new();
        let dedicated: Vec<usize> = (0..self.items.len())
            .filter(|&i| self.items[i].dedicated && hit(&self.items[i]))
            .collect();
        if !dedicated.is_empty() {
            rows.push(Row::Header(t!("tui:chat.model.dedicated")));
            rows.extend(dedicated.into_iter().map(Row::Model));
        }
        let mut last_group: Option<&str> = None;
        for (i, m) in self.items.iter().enumerate() {
            if m.dedicated || !hit(m) {
                continue;
            }
            if let Some(g) = m.group.as_deref().filter(|g| Some(*g) != last_group) {
                rows.push(Row::Header(g.to_owned()));
            }
            last_group = m.group.as_deref();
            rows.push(Row::Model(i));
        }
        rows
    }

    pub fn models(&self) -> Vec<usize> {
        self.rows()
            .into_iter()
            .filter_map(|r| match r {
                Row::Model(i) => Some(i),
                Row::Header(_) => None,
            })
            .collect()
    }

    pub fn selected(&self) -> Option<&ModelItem> {
        self.models().get(self.cursor).map(|&i| &self.items[i])
    }

    /// 光标挪到某个模型上时，强度回到它的「当前」档（没有就第一档）。
    fn sync_effort(&mut self, wanted: Option<&str>) {
        let efforts = self
            .selected()
            .map(|m| m.efforts.clone())
            .unwrap_or_default();
        self.effort = wanted
            .and_then(|w| efforts.iter().position(|e| e == w))
            .unwrap_or(0);
    }

    pub fn effort_key(&self) -> Option<String> {
        self.selected()
            .and_then(|m| m.efforts.get(self.effort).cloned())
    }
}

impl App {
    pub fn open_model_picker(&mut self) {
        let mut params = json!({});
        if let Some(thread) = &self.thread {
            params["thread_id"] = Value::from(thread.id.clone());
        }
        let listing = match self.call(methods::MODELS_LIST, params) {
            Ok(listing) => listing,
            Err(error) => return self.fail(&error),
        };
        let items = parse_catalog(&listing);
        if items.is_empty() {
            // Me 没有账号：目录空就是还没配模型，直接打开 `/models`（宿主不支持时那边会提示）。
            #[cfg(feature = "me")]
            {
                self.flash(t!("tui:chat.model.noCatalogMe"));
                return self.me_models_command(crate::me_models::MODELS, "");
            }
            #[cfg(not(feature = "me"))]
            return self.flash(t!("tui:chat.model.noCatalog"));
        }
        let mut picker = ModelPicker {
            items,
            filter: String::new(),
            cursor: 0,
            effort: 0,
            current: self.model.clone(),
        };
        picker.cursor = picker
            .models()
            .iter()
            .position(|&i| Some(&picker.items[i].key) == self.model.as_ref())
            .unwrap_or(0);
        picker.sync_effort(self.effort.as_deref());
        self.overlay = Some(Overlay::Model(picker));
    }

    pub fn model_key(&mut self, mut picker: ModelPicker, key: KeyEvent) {
        let count = picker.models().len();
        match key.code {
            KeyCode::Esc => return,
            KeyCode::Up => {
                picker.cursor = picker.cursor.saturating_sub(1);
                picker.sync_effort(self.effort.as_deref());
            }
            KeyCode::Down => {
                picker.cursor = (picker.cursor + 1).min(count.saturating_sub(1));
                picker.sync_effort(self.effort.as_deref());
            }
            KeyCode::Left => picker.effort = picker.effort.saturating_sub(1),
            KeyCode::Right => {
                let n = picker.selected().map_or(0, |m| m.efforts.len());
                picker.effort = (picker.effort + 1).min(n.saturating_sub(1));
            }
            KeyCode::Char('r') if key.modifiers.contains(KeyModifiers::CONTROL) => {
                return self.open_model_picker();
            }
            KeyCode::Enter => {
                if let Some(model) = picker.selected().map(|m| m.key.clone()) {
                    self.set_model_and_effort(Some(model), picker.effort_key());
                }
                return;
            }
            KeyCode::Backspace => {
                picker.filter.pop();
                picker.cursor = 0;
            }
            KeyCode::Char(c) if !key.modifiers.contains(KeyModifiers::CONTROL) => {
                picker.filter.push(c);
                picker.cursor = 0;
            }
            _ => {}
        }
        self.overlay = Some(Overlay::Model(picker));
    }

    /// 换模型 / 强度：在对话里就记到对话上，还没建对话就随第一条消息带上。
    pub fn set_model_and_effort(&mut self, model: Option<String>, effort: Option<String>) {
        if let (Some(thread), Some(model)) = (&self.thread, &model) {
            let mut params = json!({ "thread_id": thread.id, "model": model });
            if let Some(effort) = &effort {
                params["effort"] = Value::from(effort.clone());
            }
            if let Err(error) = self.call(methods::THREAD_MODEL_SET, params) {
                return self.fail(&error);
            }
        }
        let name = model
            .clone()
            .unwrap_or_else(|| t!("tui:chat.model.default"));
        self.flash(match &effort {
            Some(e) => t!(
                "tui:chat.model.switchedEffort",
                model = name,
                effort = effort_label(e)
            ),
            None => t!("tui:chat.model.switched", model = name),
        });
        self.model = model;
        self.effort = effort;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dedicated_on_top_and_no_shared_header() {
        let listing = json!({"items": [
            {"key": "a", "access_scope": "shared", "thinking_efforts": ["high", "low"]},
            {"key": "b", "access_scope": "dedicated", "capabilities": {"context_window_tokens": 200000}},
        ]});
        let picker = ModelPicker {
            items: parse_catalog(&listing),
            filter: String::new(),
            cursor: 0,
            effort: 0,
            current: None,
        };
        let rows = picker.rows();
        if cfg!(feature = "me") {
            // Me 档没有专属模型：照原顺序列出，不出「专属」标题。
            assert!(matches!(rows[0], Row::Model(0)));
            assert!(matches!(rows[1], Row::Model(1)));
            assert_eq!(rows.len(), 2);
        } else {
            let dedicated = crate::t!("tui:chat.model.dedicated");
            assert!(matches!(&rows[0], Row::Header(h) if *h == dedicated));
            assert!(matches!(rows[1], Row::Model(1)));
            assert!(matches!(rows[2], Row::Model(0)));
            assert_eq!(rows.len(), 3);
        }
        assert_eq!(picker.items[0].efforts, ["low", "high"]);
        assert_eq!(picker.items[1].context_label().as_deref(), Some("200K"));
        assert_eq!(parse_catalog(&json!({"keys": ["x"]}))[0].name, "x");
    }
}
