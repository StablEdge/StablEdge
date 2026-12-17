//! `/sync` 任务同步页签的按键：填凭据（遮蔽输入）、选绑定目标、启停绑定、校验连接、重试出站、
//! 断开（先确认），以及写操作成功后的收尾（从 [`super::sync_panel`] 拆出）。

use crossterm::event::KeyCode;
use serde_json::{json, Map, Value};

use super::form::{Form, Pending};
use super::sync_options::option_keys;
use super::sync_panel::{call, CredentialForm, SyncPanel, TargetPicker};
use super::{items_of, s, step, Action, Request, Then};
use crate::i18n::{t, tf};
use crate::protocol::sync::{self as m, fields as f};

/// 平台条目、绑定、校验结果里的字段（camelCase，同图形版 DTO）。
pub const CREDENTIAL_FIELDS: &str = "credentialFields";
pub const STORED_FIELDS: &str = "storedFields";
pub const BINDING: &str = "binding";
const REVISION: &str = "revision";
const OK: &str = "ok";
const MISSING_PERMISSIONS: &str = "missingPermissions";
const ERROR_CODE: &str = "errorCode";
const MISSING_SCOPES: &str = "missingScopes";
const MESSAGE: &str = "message";
/// 缺的权限之间的分隔。
const LIST_SEP: &str = ", ";

impl SyncPanel {
    pub(super) fn platform_key(&mut self, i: usize, code: KeyCode) -> Action {
        let info = &self.platforms[i];
        let platform = s(info, f::PLATFORM).to_owned();
        let binding = info[BINDING].clone();
        let editable = !option_keys(info).is_empty();
        match code {
            KeyCode::Enter => self.open_credentials(i),
            KeyCode::Char('o') if editable => self.open_options(i),
            KeyCode::Char('b') => Action::Call(Request {
                method: m::ISSUE_SYNC_TARGETS,
                params: json!({ f::PLATFORM: platform, f::OPTIONS: options_of(&binding) }),
                done: "tui:sync.targets.pick",
                then: Then::Targets(platform),
            }),
            KeyCode::Char('e') if binding.is_object() => {
                let enabled = !binding[f::ENABLED].as_bool().unwrap_or(false);
                let target = s(&binding, f::TARGET).to_owned();
                Action::Call(binding_save(&platform, &binding, target, enabled))
            }
            KeyCode::Char('v') if binding.is_object() => Action::Call(Request {
                method: m::ISSUE_SYNC_VERIFY,
                params: json!({
                    f::PLATFORM: platform,
                    f::TARGET: s(&binding, f::TARGET),
                    f::OPTIONS: options_of(&binding),
                }),
                done: "tui:sync.verify.ok",
                then: Then::Verify,
            }),
            KeyCode::Char('r') => call(
                m::ISSUE_SYNC_RETRY,
                json!({ f::PLATFORM: platform }),
                "tui:sync.retried",
            ),
            KeyCode::Char('d') => {
                self.confirm = Some(Pending {
                    text: tf("tui:sync.confirmDisconnect", &[("platform", &platform)]),
                    request: Request {
                        method: m::ISSUE_SYNC_DISCONNECT,
                        params: json!({ f::PLATFORM: platform, f::CONFIRM: true }),
                        done: "tui:sync.disconnected",
                        then: Then::Reload,
                    },
                });
                Action::Stay
            }
            _ => Action::Stay,
        }
    }

    /// Enter：逐个字段遮蔽输入；不用填凭据的平台（用代码托管账号）只给一句说明。
    fn open_credentials(&mut self, i: usize) -> Action {
        let info = &self.platforms[i];
        let fields = names(&info[CREDENTIAL_FIELDS]);
        if fields.is_empty() {
            self.note = Some(t("tui:sync.credentials.none"));
            return Action::Stay;
        }
        self.credentials = Some(CredentialForm {
            form: Form::new(fields.clone(), true),
            platform: s(info, f::PLATFORM).to_owned(),
            fields,
        });
        Action::Stay
    }

    /// 交出凭据：空串字段宿主保持原值。值只进这一次请求，不留在面板里。
    pub(super) fn save_credentials(&mut self, values: Vec<String>) -> Action {
        let Some(editing) = self.credentials.take() else {
            return Action::Stay;
        };
        let map: Map<String, Value> = editing
            .fields
            .into_iter()
            .zip(values.into_iter().map(Value::from))
            .collect();
        let params = json!({ f::PLATFORM: editing.platform, f::FIELDS: map });
        call(
            m::ISSUE_SYNC_CREDENTIALS_SAVE,
            params,
            "tui:sync.credentials.saved",
        )
    }

    pub(super) fn picker_key(&mut self, code: KeyCode) -> Action {
        let Some(picker) = self.picker.as_mut() else {
            return Action::Stay;
        };
        match code {
            KeyCode::Esc => self.picker = None,
            KeyCode::Up | KeyCode::Down => {
                picker.cursor = step(picker.cursor, picker.items.len(), code);
            }
            KeyCode::Enter => {
                let Some(picked) = picker.items.get(picker.cursor) else {
                    return Action::Stay;
                };
                let target = s(picked, f::TARGET).to_owned();
                let platform = picker.platform.clone();
                self.picker = None;
                let binding = self
                    .platforms
                    .iter()
                    .find(|info| s(info, f::PLATFORM) == platform)
                    .map_or(Value::Null, |info| info[BINDING].clone());
                // 换了目标就不带旧目标的选项（工作项类型等跟着目标走），基准版本照旧。
                let binding = if s(&binding, f::TARGET) == target {
                    binding
                } else {
                    json!({ REVISION: binding[REVISION] })
                };
                return Action::Call(binding_save(&platform, &binding, target, true));
            }
            _ => {}
        }
        Action::Stay
    }

    /// 写操作成功之后：校验类按结果给一句话，取目标的打开选择。
    pub fn accept(&mut self, then: &Then, result: &Value) -> Option<String> {
        match then {
            Then::Reload | Then::Apply => None,
            #[cfg(not(feature = "me"))]
            Then::Quiet => None,
            Then::Targets(platform) => {
                let items = items_of(result);
                if items.is_empty() {
                    return Some(t("tui:sync.targets.empty"));
                }
                self.picker = Some(TargetPicker {
                    platform: platform.clone(),
                    items,
                    cursor: 0,
                });
                None
            }
            Then::Verify => outcome(result, MISSING_PERMISSIONS, ERROR_CODE),
            Then::Check => outcome(result, MISSING_SCOPES, MESSAGE),
            Then::Types => self.accept_types(result),
        }
    }
}

/// 字符串数组（字段名、权限名）；形状不对当空。
pub fn names(value: &Value) -> Vec<String> {
    value
        .as_array()
        .map(|list| {
            list.iter()
                .filter_map(Value::as_str)
                .map(str::to_owned)
                .collect()
        })
        .unwrap_or_default()
}

fn options_of(binding: &Value) -> Value {
    match &binding[f::OPTIONS] {
        Value::Object(options) => Value::Object(options.clone()),
        _ => json!({}),
    }
}

/// 保存绑定：基准版本取读到的 `revision`（新建为 0），对不上宿主回冲突、重拉再改。
pub(super) fn binding_save(
    platform: &str,
    binding: &Value,
    target: String,
    enabled: bool,
) -> Request {
    Request {
        method: m::ISSUE_SYNC_BINDING_SAVE,
        params: json!({
            f::PLATFORM: platform,
            f::TARGET: target,
            f::OPTIONS: options_of(binding),
            f::ENABLED: enabled,
            f::BASE_REVISION: binding[REVISION].as_i64().unwrap_or(0),
        }),
        done: "tui:sync.bindingSaved",
        then: Then::Reload,
    }
}

/// 校验结果：通过回 `None`（用默认的「连接正常」），否则说缺什么或为什么失败。
fn outcome(result: &Value, missing: &str, reason: &str) -> Option<String> {
    if result[OK].as_bool() == Some(true) {
        return None;
    }
    let lacking = names(&result[missing]);
    if !lacking.is_empty() {
        let list = lacking.join(LIST_SEP);
        return Some(tf("tui:sync.verify.missing", &[("list", &list)]));
    }
    Some(tf(
        "tui:sync.verify.failed",
        &[("reason", s(result, reason))],
    ))
}
