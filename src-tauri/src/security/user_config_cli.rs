//! 命令行无人值守权限（Q-318 S1，`cli_unattended_profile`）的宽容读取。
//!
//! `stabledge exec` / `stabledge acp` 起的无人值守轮最多到这一档，缺省只读（不比图形版更宽）。
//! `UserConfig::load_strict` 遇到解析错误会整份失败，所以存储里出现不认识的词（更新的版本写的、
//! 手改坏的）不报错，按最严的只读档读。

use serde::{Deserialize, Deserializer};
use serde_json::Value;

use crate::channel::config::RemotePermission;

pub(super) fn deserialize_lenient<'de, D>(deserializer: D) -> Result<RemotePermission, D::Error>
where
    D: Deserializer<'de>,
{
    let raw = Value::deserialize(deserializer)?;
    Ok(raw
        .as_str()
        .and_then(RemotePermission::parse)
        .unwrap_or_default())
}

#[cfg(test)]
mod tests {
    use serde::Deserialize;
    use serde_json::json;

    use super::*;

    #[derive(Deserialize)]
    struct Holder {
        #[serde(default, deserialize_with = "deserialize_lenient")]
        profile: RemotePermission,
    }

    fn read(value: Value) -> RemotePermission {
        serde_json::from_value::<Holder>(value)
            .map(|holder| holder.profile)
            .unwrap_or(RemotePermission::Full)
    }

    #[test]
    fn known_words_round_trip_and_anything_else_is_read_only() {
        assert_eq!(read(json!({"profile": "full"})), RemotePermission::Full);
        assert_eq!(
            read(json!({"profile": "workspace-write"})),
            RemotePermission::WorkspaceWrite
        );
        assert_eq!(read(json!({})), RemotePermission::ReadOnly);
        assert_eq!(read(json!({"profile": "root"})), RemotePermission::ReadOnly);
        assert_eq!(read(json!({"profile": 3})), RemotePermission::ReadOnly);
        assert_eq!(read(json!({"profile": null})), RemotePermission::ReadOnly);
    }

    #[test]
    fn order_runs_from_strict_to_loose() {
        assert!(RemotePermission::ReadOnly < RemotePermission::WorkspaceWrite);
        assert!(RemotePermission::WorkspaceWrite < RemotePermission::Full);
    }
}
