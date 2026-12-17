//! 整组卸载的企业发布检查（行为 #8）：任何来源都能并入合集之后，这条限制保持不变。
//! 只用合成的 uuid，不碰真实企业 Skill。

use super::*;
// bundle.rs 只在团队版导入它（企业发布检查）；映射本身两种形态都测。
use crate::security::skill_install::SkillInstallError;

const PUBLISHED_CODE: &str = "SKILL_BUNDLE_ENTERPRISE_PUBLISHED";

fn uuids(values: &[&str]) -> Vec<String> {
    values.iter().map(|value| value.to_string()).collect()
}

#[tokio::test]
async fn skips_blank_uuids_and_stops_at_first_published_member() {
    let list = uuids(&["", "  ", "own", "pub-a", "pub-b"]);
    let mut asked = Vec::new();
    let hit = first_published_member(&list, |uuid| {
        asked.push(uuid.to_string());
        let published = uuid.starts_with("pub");
        async move { Ok::<_, ()>(published) }
    })
    .await;
    assert_eq!(hit, Ok(Some("pub-a")));
    assert_eq!(asked, ["own", "pub-a"]);
}

#[tokio::test]
async fn no_published_member_lets_bundle_uninstall_continue() {
    let list = uuids(&["own-a", "own-b"]);
    let hit = first_published_member(&list, |_| async { Ok::<_, ()>(false) }).await;
    assert_eq!(hit, Ok(None));
}

#[tokio::test]
async fn lookup_failure_is_propagated_instead_of_treated_as_unpublished() {
    let list = uuids(&["a", "b"]);
    let mut asked = 0;
    let hit = first_published_member(&list, |_| {
        asked += 1;
        async { Err::<bool, _>("lookup failed") }
    })
    .await;
    assert_eq!(hit, Err("lookup failed"));
    assert_eq!(asked, 1);
}

#[test]
fn published_member_maps_to_the_existing_rejection_code() {
    let error = map_install_error(SkillInstallError::BundleEnterprisePublished);
    assert_eq!(error.code, PUBLISHED_CODE);
}
