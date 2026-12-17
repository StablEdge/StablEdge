//! Skill 安装校验只经私有管道发给指定代际的 sidecar，并带宿主专用标记；
//! 网关口令（`PLUGIN_BROKER_HEADER`）从不发给 sidecar（11-23 sidecar 加固 C）。

use super::validate_with_sidecar;
use crate::plugin::constants::PLUGIN_BROKER_HEADER;
use crate::security::skill_install::SkillInstallError;
use crate::sidecar::pipe::fake_http::{self, FakeResponse};
use std::path::Path;

const VALIDATE_PATH: &str = "/api/v1/skills/install/validate";
const GENERATION: u64 = 11;
const FORBIDDEN: u16 = 403;

#[tokio::test]
async fn validate_is_host_internal_and_never_carries_the_gateway_token() {
    let body = serde_json::json!({ "data": { "metadata": { "name": "demo" } } });
    let sidecar = fake_http::serve(GENERATION, move |_| FakeResponse::ok_json(&body));

    let metadata = validate_with_sidecar(GENERATION, Path::new("C:/demo"))
        .await
        .expect("validated");
    assert_eq!(metadata.name, "demo");

    let hits = sidecar.requests_to(VALIDATE_PATH);
    assert_eq!(hits.len(), 1);
    assert!(hits[0].internal, "校验路由只认宿主专用请求");
    assert!(
        hits[0].header(PLUGIN_BROKER_HEADER).is_none(),
        "网关口令不能发到 sidecar"
    );
    assert_eq!(hits[0].json()["candidate_path"], "C:/demo");
}

#[tokio::test]
async fn rejected_request_is_a_validation_failure() {
    let _sidecar = fake_http::serve(GENERATION, |_| FakeResponse::status(FORBIDDEN));
    let result = validate_with_sidecar(GENERATION, Path::new("C:/demo")).await;
    assert!(matches!(
        result,
        Err(SkillInstallError::SidecarValidationFailed)
    ));
}

#[tokio::test]
async fn replaced_generation_is_unavailable_not_misrouted() {
    let sidecar = fake_http::serve(GENERATION, |_| FakeResponse::status(fake_http::OK));
    let result = validate_with_sidecar(GENERATION - 1, Path::new("C:/demo")).await;
    assert!(matches!(result, Err(SkillInstallError::SidecarUnavailable)));
    assert!(sidecar.requests().is_empty(), "旧代际的请求不能发给新进程");
}
