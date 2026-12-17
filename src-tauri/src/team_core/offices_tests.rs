use super::*;
use serde::Deserialize;

/// 与图形版共用的对拍样例（`tests/fixtures/team/office_model_key.json`）。
const CASES: &str = include_str!("../../../tests/fixtures/team/office_model_key.json");

#[derive(Deserialize)]
struct Fixture {
    enabled: Vec<String>,
    cases: Vec<Case>,
}

#[derive(Deserialize)]
struct Case {
    name: String,
    lead_model: Option<String>,
    expected: Option<String>,
}

#[test]
fn lead_model_matches_the_gui_rule() {
    let fixture: Fixture = serde_json::from_str(CASES).unwrap();
    for case in fixture.cases {
        assert_eq!(
            pick_lead_model(case.lead_model.as_deref(), &fixture.enabled),
            case.expected,
            "{}",
            case.name
        );
    }
}

#[test]
fn office_ids_carry_the_gui_prefix() {
    let id = new_office_id();
    assert!(id.starts_with(&format!("{OFFICE_THREAD_PREFIX}-")));
    assert_ne!(id, new_office_id());
}
