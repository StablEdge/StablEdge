//! 插件安装面板：`plugin.install.preview` 的结果给用户看（签名、版本、升级差异、权限、
//! 要 trusted 执行的 Worker、升级会删掉的旧凭据），勾选后二次确认，再按 [`PluginInstall::params`] 装。
//!
//! - 可选权限缺省一项都不授予；只有宿主级（`worker == "host"`）的能勾，别的只列出来。
//! - 未签名包要勾「开发者模式」才能装（宿主还会看设置里允不允许未签名插件）。
//! - 申请了 trusted 执行的包要勾「允许」才能装。

use crossterm::event::KeyCode;
use serde_json::{json, Value};

use super::{step, strings, text};
use crate::protocol::connect::{params, signature, HOST_WORKER};

/// 一项申请的权限；`worker` 只有宿主级权限带（其余为 `None`）。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Permission {
    pub permission: String,
    pub worker: Option<String>,
}

impl Permission {
    fn parse(v: &Value) -> Option<Self> {
        let permission = text(v, "permission");
        (!permission.is_empty()).then(|| Self {
            permission,
            worker: v
                .get(params::WORKER)
                .and_then(Value::as_str)
                .map(str::to_owned),
        })
    }

    /// 终端里能不能勾选授予。
    pub fn selectable(&self) -> bool {
        self.worker.as_deref() == Some(HOST_WORKER)
    }
}

fn permissions(v: &Value, key: &str) -> Vec<Permission> {
    v.get(key)
        .and_then(Value::as_array)
        .map(|rows| rows.iter().filter_map(Permission::parse).collect())
        .unwrap_or_default()
}

/// `plugin.install.preview` 的应答。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Preview {
    pub preview_id: String,
    pub plugin_id: String,
    pub name: String,
    pub version: String,
    pub publisher: String,
    pub signature: String,
    pub upgrade_from: Option<String>,
    pub required: Vec<Permission>,
    pub optional: Vec<Permission>,
    pub trusted_workers: Vec<String>,
    /// 升级会删掉的旧凭据（显示名）。
    pub credentials_removed: Vec<String>,
}

impl Preview {
    /// 没有 `preview_id` 或 `plugin_id` 当坏结果。
    pub fn parse(v: &Value) -> Option<Self> {
        let preview_id = text(v, params::PREVIEW_ID);
        let plugin_id = text(v, params::PLUGIN_ID);
        if preview_id.is_empty() || plugin_id.is_empty() {
            return None;
        }
        let perms = v.get("permissions").unwrap_or(&Value::Null);
        let credentials_removed = v
            .get("credential_changes")
            .and_then(Value::as_array)
            .map(|rows| {
                rows.iter()
                    .map(|row| match text(row, "label") {
                        label if label.is_empty() => text(row, "credential_id"),
                        label => label,
                    })
                    .collect()
            })
            .unwrap_or_default();
        Some(Self {
            name: match text(v, "name") {
                name if name.is_empty() => plugin_id.clone(),
                name => name,
            },
            preview_id,
            plugin_id,
            version: text(v, "version"),
            publisher: text(v, "publisher"),
            signature: text(v, "signature"),
            upgrade_from: v
                .get("upgrade_from")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .map(str::to_owned),
            required: permissions(perms, "required"),
            optional: permissions(perms, "optional"),
            trusted_workers: strings(v, "trusted_workers"),
            credentials_removed,
        })
    }

    pub fn unsigned(&self) -> bool {
        self.signature == signature::UNSIGNED
    }
}

/// 面板上能停光标的行。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Row {
    /// 第几项可选权限（只有能勾的才成行）。
    Optional(usize),
    DeveloperMode,
    ApproveTrusted,
    Install,
}

/// 还不能装的原因（显示在「安装」行下面）。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Blocked {
    NeedDeveloperMode,
    NeedTrusted,
}

#[derive(Debug, PartialEq, Eq)]
pub enum InstallAction {
    Stay,
    Close,
    Install,
}

pub struct PluginInstall {
    /// 用户给的包路径（安装时原样再交给宿主，宿主重新读包核对摘要）。
    pub path: String,
    pub preview: Preview,
    /// 与 `preview.optional` 等长：勾了哪些。
    pub granted: Vec<bool>,
    pub developer_mode: bool,
    pub approve_trusted: bool,
    pub cursor: usize,
    /// 在二次确认。
    pub confirming: bool,
    /// 最近一次失败（装不上、预览过期），显示在底部。
    pub error: Option<String>,
}

impl PluginInstall {
    pub fn new(path: String, preview: Preview) -> Self {
        let granted = vec![false; preview.optional.len()];
        Self {
            path,
            preview,
            granted,
            developer_mode: false,
            approve_trusted: false,
            cursor: 0,
            confirming: false,
            error: None,
        }
    }

    pub fn rows(&self) -> Vec<Row> {
        let mut rows: Vec<Row> = (0..self.preview.optional.len())
            .filter(|&i| self.preview.optional[i].selectable())
            .map(Row::Optional)
            .collect();
        if self.preview.unsigned() {
            rows.push(Row::DeveloperMode);
        }
        if !self.preview.trusted_workers.is_empty() {
            rows.push(Row::ApproveTrusted);
        }
        rows.push(Row::Install);
        rows
    }

    pub fn row(&self) -> Row {
        self.rows()
            .get(self.cursor)
            .copied()
            .unwrap_or(Row::Install)
    }

    pub fn blocked(&self) -> Option<Blocked> {
        if self.preview.unsigned() && !self.developer_mode {
            Some(Blocked::NeedDeveloperMode)
        } else if !self.preview.trusted_workers.is_empty() && !self.approve_trusted {
            Some(Blocked::NeedTrusted)
        } else {
            None
        }
    }

    pub fn key(&mut self, code: KeyCode) -> InstallAction {
        if self.confirming {
            self.confirming = false;
            return match code {
                KeyCode::Enter | KeyCode::Char('y' | 'Y') => InstallAction::Install,
                _ => InstallAction::Stay,
            };
        }
        match code {
            KeyCode::Esc => return InstallAction::Close,
            KeyCode::Up | KeyCode::Down => {
                let len = self.rows().len();
                step(&mut self.cursor, code, len);
            }
            KeyCode::Enter | KeyCode::Char(' ') => match self.row() {
                Row::Optional(i) => self.granted[i] = !self.granted[i],
                Row::DeveloperMode => self.developer_mode = !self.developer_mode,
                Row::ApproveTrusted => self.approve_trusted = !self.approve_trusted,
                Row::Install if code == KeyCode::Enter && self.blocked().is_none() => {
                    self.error = None;
                    self.confirming = true;
                }
                Row::Install => {}
            },
            _ => {}
        }
        InstallAction::Stay
    }

    /// `plugin.install` 的参数：只带勾了的宿主级可选权限；`confirm` 由本端二次确认后给。
    pub fn params(&self) -> Value {
        let granted: Vec<Value> = self
            .preview
            .optional
            .iter()
            .zip(&self.granted)
            .filter(|(p, on)| **on && p.selectable())
            .map(|(p, _)| json!({ "permission": p.permission, params::WORKER: HOST_WORKER }))
            .collect();
        json!({
            params::PREVIEW_ID: self.preview.preview_id,
            params::PACKAGE_PATH: self.path,
            params::DEVELOPER_MODE: self.preview.unsigned() && self.developer_mode,
            params::GRANTED_OPTIONAL_PERMISSIONS: granted,
            params::APPROVE_TRUSTED_WORKERS: self.approve_trusted,
            params::CONFIRM: true,
        })
    }
}
