//! GitHub（含 Enterprise Server）REST v3 接口映射。
//!
//! CI：合并 check runs（Actions 等）与 commit statuses（第三方 CI），一并汇总。

use super::api::{str_field, UserIdentity};
use super::client::ForgeClient;
use super::constants as c;
use super::types::ForgeResult;

mod platform;
pub use platform::*;

const USER: &str = "/user";

pub async fn current_user(client: &ForgeClient) -> ForgeResult<UserIdentity> {
    let response = client.get(USER, USER, &[]).await?.ok()?;
    let scopes = response.header(c::HEADER_GITHUB_SCOPES).map(|raw| {
        raw.split(c::SCOPE_LIST_SEPARATOR)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string)
            .collect()
    });
    Ok(UserIdentity {
        login: str_field(&response.body, "login")?,
        scopes,
    })
}
