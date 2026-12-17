//! 联调组（N3）：把本地项目原地转成联调组、新建联调组、看 / 换成员、改成员职责。
//!
//! 成员整体替换（`workspaces.members.set`）：换成员时已有成员的别名和职责照带，不丢。

use serde_json::{json, Map, Value};

use super::args::{pick, quoted, text, Opts, FLAG_CONFIRM, FLAG_MEMBERS, LIST_SEPARATOR};
use super::project::SUB_CONVERT;
use super::{view, PROJECT_COMMAND};
use crate::app::App;
use crate::protocol::projects::{fields, methods, params};

/// `/project members <组>` 的子命令。
const SUB_SET: &str = "set";
const SUB_ROLE: &str = "role";
/// 成员项里的职责字段（列表里叫这个，写回时叫 [`params::ROLE`]）。
const FIELD_ROLE: &str = "role_description";

fn array(reply: &Value, field: &str) -> Vec<Value> {
    reply
        .get(field)
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default()
}

/// 写回用的一个成员：`{workspace_uuid, name?, role?}`，别名、职责为空就不带。
pub(super) fn member_entry(uuid: &str, name: &str, role: &str) -> Value {
    let mut entry = Map::new();
    entry.insert(params::WORKSPACE_UUID.to_owned(), Value::from(uuid));
    if !name.is_empty() {
        entry.insert(params::NAME.to_owned(), Value::from(name));
    }
    if !role.is_empty() {
        entry.insert(params::ROLE.to_owned(), Value::from(role));
    }
    Value::Object(entry)
}

/// 换成员：新表按 `uuids` 的顺序，原来就在组里的照带别名和职责。
pub(super) fn carried_members(current: &[Value], uuids: &[String]) -> Vec<Value> {
    uuids
        .iter()
        .map(|uuid| {
            let old = current
                .iter()
                .find(|m| text(m, params::WORKSPACE_UUID) == uuid);
            let field = |key: &str| old.map_or("", |m| text(m, key));
            member_entry(uuid, field(params::NAME), field(FIELD_ROLE))
        })
        .collect()
}

impl App {
    /// `/project convert <项目> [--members a,b] [--confirm]`：先列候选、看确认卡；带 `--confirm` 才转。
    pub(super) fn convert_project(&mut self, opts: &Opts) {
        let Some(token) = opts.word(1) else {
            return self.flash(t!("tui:projects.usage.convert"));
        };
        let Some(row) = self.project_ref(token) else {
            return;
        };
        let uuid = text(&row, params::UUID).to_owned();
        let mut params = json!({ (params::UUID): uuid });
        if let Some(list) = opts.value(FLAG_MEMBERS) {
            let members: Vec<Value> = list
                .split(LIST_SEPARATOR)
                .map(str::trim)
                .filter(|id| !id.is_empty())
                .map(|id| json!({ (params::MEMBER_ID): id }))
                .collect();
            params[params::MEMBERS] = Value::from(members);
        }
        if opts.has(FLAG_CONFIRM) {
            params[params::CONFIRM] = Value::Bool(true);
        } else if !self.show_candidates(&uuid) {
            return;
        }
        match self.call(methods::WORKSPACES_CONVERT, params) {
            Ok(info) => {
                let name = text(&info, params::NAME);
                self.project_done(t!("tui:projects.converted", name = name));
            }
            Err(error) => {
                let members = opts
                    .value(FLAG_MEMBERS)
                    .map(|list| format!(" {FLAG_MEMBERS} {}", quoted(list)))
                    .unwrap_or_default();
                let again = format!(
                    "/{PROJECT_COMMAND} {SUB_CONVERT} {}{members} {FLAG_CONFIRM}",
                    quoted(token)
                );
                self.ask_confirm(&error, &again);
            }
        }
    }

    /// 列出转联调组的候选；不能转时说原因（返回 false）。
    fn show_candidates(&mut self, uuid: &str) -> bool {
        let reply = match self.call(
            methods::WORKSPACES_CONVERT_CANDIDATES,
            json!({ (params::UUID): uuid }),
        ) {
            Ok(reply) => reply,
            Err(error) => {
                self.fail(&error);
                return false;
            }
        };
        if reply.get("can_convert").and_then(Value::as_bool) != Some(true) {
            self.warn(t!(
                "tui:projects.convert.refused",
                reason = text(&reply, "reason")
            ));
            return false;
        }
        let candidates = array(&reply, fields::CANDIDATES);
        let lines = view::candidate_lines(self.theme, &reply, &candidates);
        self.push_lines(lines);
        true
    }

    /// `/project group <组名> <项目> <项目> …`：用已登记的项目新建联调组（成功后它是当前项目）。
    pub(super) fn create_group(&mut self, opts: &Opts) {
        let Some(name) = opts.word(1) else {
            return self.flash(t!("tui:projects.usage.group"));
        };
        let Some(uuids) = self.project_uuids(opts.words.get(2..).unwrap_or_default()) else {
            return;
        };
        let members: Vec<Value> = uuids.iter().map(|u| member_entry(u, "", "")).collect();
        let params = json!({ (params::NAME): name, (params::MEMBERS): members });
        match self.call(methods::WORKSPACES_COMPOSITE_CREATE, params) {
            Ok(info) => {
                let name = text(&info, params::NAME);
                self.project_done(t!("tui:projects.groupCreated", name = name));
            }
            Err(error) => self.fail(&error),
        }
    }

    /// 一串项目参数换成 uuid；有一个找不到就提示并返回 `None`。
    fn project_uuids(&mut self, tokens: &[String]) -> Option<Vec<String>> {
        let rows = self.project_rows()?;
        let mut uuids = Vec::new();
        for token in tokens {
            let Some(row) = pick(&rows, token, params::UUID) else {
                self.flash(t!("tui:projects.notFound", name = token));
                return None;
            };
            uuids.push(text(row, params::UUID).to_owned());
        }
        Some(uuids)
    }

    /// `/project members <组> [set <项目> … | role <成员> <职责>]`。
    pub(super) fn members_command(&mut self, opts: &Opts) {
        let Some(token) = opts.word(1) else {
            return self.flash(t!("tui:projects.usage.members"));
        };
        let Some(group) = self.project_ref(token) else {
            return;
        };
        let uuid = text(&group, params::UUID).to_owned();
        let current = match self.call(
            methods::WORKSPACES_MEMBERS_LIST,
            json!({ (params::UUID): uuid }),
        ) {
            Ok(reply) => array(&reply, fields::MEMBERS),
            Err(error) => return self.fail(&error),
        };
        let members = match opts.word(2) {
            None => {
                let lines = view::member_lines(self.theme, &current);
                return self.push_lines(lines);
            }
            Some(SUB_SET) => {
                let tokens = opts.words.get(3..).unwrap_or_default();
                let Some(uuids) = self.project_uuids(tokens) else {
                    return;
                };
                carried_members(&current, &uuids)
            }
            Some(SUB_ROLE) => match self.with_role(&current, opts) {
                Some(members) => members,
                None => return,
            },
            Some(_) => return self.flash(t!("tui:projects.usage.members")),
        };
        let params = json!({ (params::UUID): uuid, (params::MEMBERS): members });
        match self.call(methods::WORKSPACES_MEMBERS_SET, params) {
            Ok(_) => self.project_done(t!("tui:projects.membersSaved")),
            Err(error) => self.fail(&error),
        }
    }

    /// `role <成员序号|别名> <职责>`：只改这一个成员的职责，其余原样。
    fn with_role(&mut self, current: &[Value], opts: &Opts) -> Option<Vec<Value>> {
        let Some(member) = opts.word(3) else {
            self.flash(t!("tui:projects.usage.members"));
            return None;
        };
        let Some(target) = pick(current, member, params::WORKSPACE_UUID) else {
            self.flash(t!("tui:projects.notFound", name = member));
            return None;
        };
        let target = text(target, params::WORKSPACE_UUID).to_owned();
        let role = opts.rest(4);
        Some(
            current
                .iter()
                .map(|m| {
                    let uuid = text(m, params::WORKSPACE_UUID);
                    let role = if uuid == target {
                        role.as_str()
                    } else {
                        text(m, FIELD_ROLE)
                    };
                    member_entry(uuid, text(m, params::NAME), role)
                })
                .collect(),
        )
    }
}
