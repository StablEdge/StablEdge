//! Gitee REST v5 接口映射（仅个人令牌；不提供 CI 状态）。
//!
//! 令牌以 `access_token` 查询参数携带（见 [`super::client::AuthStyle::QueryParam`]）；
//! 平台不返回令牌权限范围，记为未知。

use super::api::{str_field, UserIdentity};
use super::client::ForgeClient;
use super::types::ForgeResult;

mod platform;
pub use platform::*;

const USER: &str = "/user";

pub async fn current_user(client: &ForgeClient) -> ForgeResult<UserIdentity> {
    let response = client.get(USER, USER, &[]).await?.ok()?;
    Ok(UserIdentity {
        login: str_field(&response.body, "login")?,
        scopes: None,
    })
}
