//! `secret.submit` 的解析与校验（纯函数，单测直接驱动）。
//!
//! 值只放进 [`Secret`]：`Debug` 固定输出 `***`，丢弃时清零。校验失败的 `reason` 只给字段名或
//! 变量名，**不拼接任何值**。
use std::fmt;

use zeroize::Zeroizing;

use super::secret_input::{code, CardKind, MobileSecretCard};
use crate::security::secret_env::MAX_VALUE_BYTES;

/// 账号密码卡用户名的长度上限（字节）。
pub const USERNAME_MAX_BYTES: usize = 512;
/// 校验失败时 `reason` 里的字段名。
pub const FIELD_USERNAME: &str = "username";
pub const FIELD_PASSWORD: &str = "password";
pub const FIELD_VALUES: &str = "values";

/// 一个机密值：不打印、用完清零。
#[derive(Clone, Default)]
pub struct Secret(Zeroizing<String>);

impl Secret {
    pub fn new(value: &str) -> Self {
        Self(Zeroizing::new(value.to_owned()))
    }

    pub fn expose(&self) -> &str {
        &self.0
    }
}

impl fmt::Debug for Secret {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("***")
    }
}

/// 手机提交的内容。
#[derive(Debug, Default)]
pub struct Submit {
    pub need_id: String,
    pub token: String,
    pub action: String,
    pub values: Vec<(String, Secret)>,
    pub username: String,
    pub password: Secret,
}

/// 校验失败：错误码 + 出问题的字段 / 变量名（不含值）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Rejection {
    pub code: &'static str,
    pub reason: Option<String>,
}

impl Rejection {
    pub fn new(code: &'static str) -> Self {
        Self { code, reason: None }
    }

    pub fn field(name: &str) -> Self {
        Self {
            code: code::FIELDS_INVALID,
            reason: Some(name.to_owned()),
        }
    }
}

fn text(body: &serde_json::Value, key: &str) -> Result<String, Rejection> {
    match body.get(key) {
        None | Some(serde_json::Value::Null) => Ok(String::new()),
        Some(serde_json::Value::String(value)) => Ok(value.clone()),
        Some(_) => Err(Rejection::new(code::BAD_REQUEST)),
    }
}

impl Submit {
    pub fn parse(body: &serde_json::Value) -> Result<Self, Rejection> {
        let mut values = Vec::new();
        match body.get(FIELD_VALUES) {
            None | Some(serde_json::Value::Null) => {}
            Some(serde_json::Value::Object(map)) => {
                for (name, value) in map {
                    let value = value.as_str().ok_or(Rejection::new(code::BAD_REQUEST))?;
                    values.push((name.clone(), Secret::new(value)));
                }
            }
            Some(_) => return Err(Rejection::new(code::BAD_REQUEST)),
        }
        let password = match body.get(FIELD_PASSWORD) {
            None | Some(serde_json::Value::Null) => Secret::default(),
            Some(serde_json::Value::String(value)) => Secret::new(value),
            Some(_) => return Err(Rejection::new(code::BAD_REQUEST)),
        };
        let submit = Self {
            need_id: text(body, "need_id")?,
            token: text(body, "card_token")?,
            action: text(body, "action")?,
            values,
            username: text(body, FIELD_USERNAME)?,
            password,
        };
        if submit.need_id.is_empty() || submit.token.is_empty() {
            return Err(Rejection::new(code::BAD_REQUEST));
        }
        Ok(submit)
    }

    /// 按登记的卡核对：动作对得上、变量名正好等于登记的、值不空不超长。
    pub fn check(&self, card: &MobileSecretCard) -> Result<(), Rejection> {
        if self.action != card.kind.action() {
            return Err(Rejection::new(code::BAD_REQUEST));
        }
        let carries_login = !self.username.is_empty() || !self.password.expose().is_empty();
        match card.kind {
            CardKind::SecretEnv => {
                if carries_login {
                    return Err(Rejection::field(FIELD_USERNAME));
                }
                self.check_values(&card.names)
            }
            CardKind::Credential => {
                if !self.values.is_empty() {
                    return Err(Rejection::field(FIELD_VALUES));
                }
                let name = self.username.trim();
                if name.is_empty() || name.len() > USERNAME_MAX_BYTES {
                    return Err(Rejection::field(FIELD_USERNAME));
                }
                let password = self.password.expose();
                if password.is_empty() || password.len() > MAX_VALUE_BYTES {
                    return Err(Rejection::field(FIELD_PASSWORD));
                }
                Ok(())
            }
            CardKind::SecretEnvDelete
            | CardKind::SecretEnvTokenGrant
            | CardKind::SecretEnvRemoteGrant => {
                if !self.values.is_empty() {
                    return Err(Rejection::field(FIELD_VALUES));
                }
                if carries_login {
                    return Err(Rejection::field(FIELD_USERNAME));
                }
                Ok(())
            }
        }
    }

    fn check_values(&self, names: &[String]) -> Result<(), Rejection> {
        // 多出来的键是手机给的，原样回显不安全，只报 `values`。
        if self.values.iter().any(|(name, _)| !names.contains(name)) {
            return Err(Rejection::field(FIELD_VALUES));
        }
        for name in names {
            let value = self
                .values
                .iter()
                .find(|(given, _)| given == name)
                .map(|(_, value)| value.expose());
            match value {
                Some(value) if !value.is_empty() && value.len() <= MAX_VALUE_BYTES => {}
                _ => return Err(Rejection::field(name)),
            }
        }
        Ok(())
    }

    /// 按登记顺序取出（名字, 值），交给钥匙串写入。
    pub fn named_values(&self, names: &[String]) -> Vec<(String, String)> {
        names
            .iter()
            .filter_map(|name| {
                self.values
                    .iter()
                    .find(|(given, _)| given == name)
                    .map(|(_, value)| (name.clone(), value.expose().to_owned()))
            })
            .collect()
    }
}
