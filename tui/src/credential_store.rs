//! 宿主把凭据存在哪（`auth.credential_store`，`hello.auth`、`auth.status`、`auth_changed` 都带；
//! 协议 1.2.0 起）。老宿主没有这一项，按系统凭据库处理。
//!
//! 存本地文件时（Linux 宿主启动时没有能用的钥匙串；Windows 上没有凭据集的登录会话，如 SSH
//! 密钥登录）：登录页提示写明文件所在目录，进对话时再提示一次「凭据已存为文件，未加密」
//! （用户 12-02 定的说法）；这次登录没存下时警告一条——本次照常可用，宿主退出后要重新登录。
//! 没登录、钥匙串锁着时宿主另带 `keyring_unlock`（Q-323 甲，只有 Linux 纯终端宿主），见 [`Unlock`]。
//!
//! 宿主没有账号登录时（StablEdge Me，能力位 `account_login` 为 false）存的是模型 Key 而不是登录令牌：说明改说「模型 Key
//! 存在哪」，也没有「这次登录没存下」这一说。Key 和登录令牌走同一个钥匙串出口，退到文件的规则一样。

use serde_json::Value;

const FIELD: &str = "credential_store";
const KIND_FILE: &str = "file";
const UNLOCK_FIELD: &str = "keyring_unlock";
const UNLOCK_TERMINAL: &str = "terminal";
const UNLOCK_UNSUPPORTED: &str = "unsupported";
const NOTICE_LOGIN: &str = "tui:chat.credentialFile";
const NOTICE_MODEL_KEYS: &str = "tui:chat.credentialFileKeys";
/// 宿主报的没存下原因码 → 语言键；不认识的码按最后一项说。
const SAVE_ERRORS: [(&str, &str); 4] = [
    ("insecure", "tui:credential.saveError.insecure"),
    ("no_space", "tui:credential.saveError.noSpace"),
    ("not_writable", "tui:credential.saveError.notWritable"),
    ("write_failed", "tui:credential.saveError.writeFailed"),
];

/// 锁着的钥匙串能不能在终端里解。只有团队版的登录页用；StablEdge Me 没有登录页，解锁挤到对话页
/// 之前（Linux 对齐稿 L9，下一批）Me 档只解析不用。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[cfg_attr(feature = "me", allow(dead_code))]
pub enum Unlock {
    /// 登录页提示按 Ctrl+K 输钥匙串密码（`crate::login` 的钥匙串框）。
    Terminal,
    /// 只能在桌面上解：提示一句，让用户重新登录（丙）。
    Unsupported,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub enum CredentialStore {
    /// 系统钥匙串（Windows 凭据管理器、macOS 钥匙串、Linux Secret Service）。
    #[default]
    System,
    /// 本地文件：`path` 是凭据目录；`unsaved` 是这次登录没存下的原因码（存下了为 `None`）。
    File {
        path: String,
        unsaved: Option<String>,
        /// 没登录时钥匙串锁着怎么办；不认识的值按没有。
        #[cfg_attr(feature = "me", allow(dead_code))]
        unlock: Option<Unlock>,
    },
}

impl CredentialStore {
    /// 从登录态里取；没有这一项或不认识的 `kind` 都按系统钥匙串。
    pub fn parse(auth: &Value) -> Self {
        let store = &auth[FIELD];
        if store.get("kind").and_then(Value::as_str) != Some(KIND_FILE) {
            return Self::System;
        }
        let path = store.get("path").and_then(Value::as_str);
        let unsaved =
            (store.get("session_saved").and_then(Value::as_bool) == Some(false)).then(|| {
                let code = store.get("save_error").and_then(Value::as_str);
                code.unwrap_or(SAVE_ERRORS[SAVE_ERRORS.len() - 1].0)
                    .to_owned()
            });
        let unlock = match store.get(UNLOCK_FIELD).and_then(Value::as_str) {
            Some(UNLOCK_TERMINAL) => Some(Unlock::Terminal),
            Some(UNLOCK_UNSUPPORTED) => Some(Unlock::Unsupported),
            _ => None,
        };
        Self::File {
            path: path.unwrap_or_default().to_owned(),
            unsaved,
            unlock,
        }
    }

    /// 锁着的钥匙串能不能在终端里解（存系统钥匙串时没有）。
    #[cfg_attr(feature = "me", allow(dead_code))]
    pub fn unlock(&self) -> Option<Unlock> {
        match self {
            Self::System => None,
            Self::File { unlock, .. } => *unlock,
        }
    }

    /// 解开了或宿主说不用解：本地收起提示（宿主不为这一项推 `auth_changed`）。
    #[cfg_attr(feature = "me", allow(dead_code))]
    pub fn forget_unlock(&mut self) {
        if let Self::File { unlock, .. } = self {
            *unlock = None;
        }
    }

    /// 存文件时的凭据目录。
    pub fn file_path(&self) -> Option<&str> {
        match self {
            Self::System => None,
            Self::File { path, .. } => Some(path),
        }
    }

    /// 进对话时的一行说明（只在存文件时有）；没有账号登录时说的是模型 Key。
    pub fn notice(&self) -> Option<String> {
        let key = if crate::flavor::account_login() {
            NOTICE_LOGIN
        } else {
            NOTICE_MODEL_KEYS
        };
        self.file_path().map(|path| t!(key, path = path))
    }

    /// 这次登录没存进凭据文件时的警告（没有账号登录时不说）。
    pub fn unsaved_warning(&self) -> Option<String> {
        if !crate::flavor::account_login() {
            return None;
        }
        let Self::File {
            unsaved: Some(code),
            ..
        } = self
        else {
            return None;
        };
        Some(t!("tui:chat.credentialUnsaved", reason = reason_text(code)))
    }
}

fn reason_text(code: &str) -> String {
    let key = SAVE_ERRORS
        .iter()
        .find(|(c, _)| *c == code)
        .unwrap_or(&SAVE_ERRORS[SAVE_ERRORS.len() - 1])
        .1;
    t!(key)
}

#[cfg(test)]
#[path = "credential_store_tests.rs"]
mod tests;
