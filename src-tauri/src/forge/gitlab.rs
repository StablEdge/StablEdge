//! GitLab（gitlab.com 与自建）REST v4 接口映射。
//!
//! 项目 / 命名空间路径按 GitLab 约定整体 URL 编码（`group/sub/repo` → `group%2Fsub%2Frepo`）。

use serde_json::Value;

use super::api::{array, str_field, UserIdentity};
use super::client::ForgeClient;
use super::types::ForgeResult;

mod platform;
pub use platform::*;

const USER: &str = "/user";
const TOKEN_SELF: &str = "/personal_access_tokens/self";

pub async fn current_user(client: &ForgeClient) -> ForgeResult<UserIdentity> {
    let user = client.get(USER, USER, &[]).await?.ok()?;
    let login = str_field(&user.body, "username")?;
    // 旧版 GitLab（< 15.5）没有该接口：权限范围记为未知，不影响添加。
    let scopes = match client.get(TOKEN_SELF, TOKEN_SELF, &[]).await {
        Ok(resp) if resp.is_success() => resp.body.get("scopes").map(|s| {
            array(s)
                .iter()
                .filter_map(Value::as_str)
                .map(str::to_string)
                .collect()
        }),
        _ => None,
    };
    Ok(UserIdentity { login, scopes })
}
