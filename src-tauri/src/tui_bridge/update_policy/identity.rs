//! 发策略接口的请求（[`get_json`]），并把 Linux 包身份放进参数：`target` 和修订号取宿主认出的包身份
//! （[`crate::package_identity::package_identity`]，`linux-deb` / `linux-rpm`，认不出时
//! `linux-unknown` 且不带修订号），与图形版 `features/updates/hostUpdateFlow.ts` 一致；
//! 别的平台没有包身份，参数照旧。

use serde_json::Value;

use super::platform::{Query, TARGET_PARAM};
use crate::package_identity::{package_identity, PackageIdentity};

/// 策略接口的修订号参数（`POLICY_REVISION_PARAM`）。
pub(super) const REVISION_PARAM: &str = "revision";

/// GET 一个公开接口（查询参数带上本机包身份），取 JSON；非 2xx 算失败。错误里不带地址
/// （签名地址不进日志）。
pub(super) async fn get_json(
    client: &reqwest::Client,
    url: String,
    query: Query,
) -> Result<Value, String> {
    let response = client
        .get(url)
        .query(&with_package(query))
        .send()
        .await
        .map_err(|e| e.without_url().to_string())?;
    if !response.status().is_success() {
        return Err(format!("HTTP {}", response.status().as_u16()));
    }
    response
        .json()
        .await
        .map_err(|e| e.without_url().to_string())
}

/// 本机的包身份进查询参数。
fn with_package(query: Query) -> Query {
    with_identity(query, package_identity().as_ref())
}

/// 有包身份时 `target` 用它的，带了修订号才加修订号参数；没有包身份时原样返回。
pub(super) fn with_identity(mut query: Query, identity: Option<&PackageIdentity>) -> Query {
    let Some(identity) = identity else {
        return query;
    };
    for (key, value) in &mut query {
        if *key == TARGET_PARAM {
            *value = identity.target.clone();
        }
    }
    if let Some(revision) = identity.revision {
        query.push((REVISION_PARAM, revision.to_string()));
    }
    query
}

#[cfg(test)]
#[path = "identity_tests.rs"]
mod tests;
