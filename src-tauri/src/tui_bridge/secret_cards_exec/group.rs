//! 密钥卡的 `check_group` 动作（D2，同图形版 `membersAfterJoin`）：入组前的组容量预检，
//! 只算数，不写入、不了结卡片。

use serde_json::{json, Value};

use super::{fields_invalid, store_failed, wanted_group, BridgeResult, Entry, Kind};
use crate::commands::secret_env;
use crate::security::secret_env::{group, SECRET_ENV_GROUP_MAX};
use crate::state::AppState;

/// 放进组后的成员数（已在组里的不重复计），组名为空为 0。
pub(super) fn members_after_join(
    existing: &[(String, Option<String>)],
    group_name: &str,
    names: &[String],
) -> usize {
    let wanted = group::fold(group_name);
    if wanted.is_empty() {
        return 0;
    }
    let mut members: Vec<&str> = existing
        .iter()
        .filter(|(_, g)| g.as_deref().map(group::fold).as_deref() == Some(wanted.as_str()))
        .map(|(name, _)| name.as_str())
        .collect();
    members.extend(names.iter().map(String::as_str));
    members.sort_unstable();
    members.dedup();
    members.len()
}

pub(super) fn check_group(state: &AppState, entry: &Entry, params: &Value) -> BridgeResult {
    if entry.kind != Kind::SecretEnv {
        return Err(fields_invalid("action"));
    }
    let wanted = wanted_group(entry, params).unwrap_or_default();
    let listed = secret_env::list_all(state).map_err(|e| store_failed(&e))?;
    let existing: Vec<(String, Option<String>)> =
        listed.into_iter().map(|e| (e.name, e.group)).collect();
    let after = members_after_join(&existing, &wanted, &entry.names);
    Ok(
        json!({ "members_after": after, "max": SECRET_ENV_GROUP_MAX, "fits": after <= SECRET_ENV_GROUP_MAX }),
    )
}
