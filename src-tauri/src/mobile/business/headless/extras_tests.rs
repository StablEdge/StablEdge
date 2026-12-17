use super::*;

fn catalog() -> Catalog {
    Catalog {
        keys: vec!["m1".into(), "m2".into()],
        items: vec![
            json!({ "key": "m1", "thinking_efforts": [
                { "id": "low", "display_name": "Low", "is_default": false },
                { "id": "high", "display_name": "High", "is_default": true },
            ] }),
            json!({ "key": "m2" }),
        ],
    }
}

#[test]
fn modes_map_between_terminal_and_phone_names() {
    assert_eq!(mobile_mode(Some("agent_lite")), "agent");
    assert_eq!(mobile_mode(Some("agent_complex")), "complex");
    assert_eq!(mobile_mode(Some("task_builder")), "task");
    assert_eq!(mobile_mode(None), "agent");
    assert_eq!(tui_mode("agent"), Some("agent_lite"));
    assert_eq!(tui_mode("complex"), Some("agent_complex"));
    assert_eq!(tui_mode("nope"), None);
}

#[test]
fn setting_falls_back_to_the_first_model_and_its_default_effort() {
    let setting = setting_of(&catalog(), None, None);
    assert_eq!(setting.model_key.as_deref(), Some("m1"));
    assert_eq!(setting.effort.as_deref(), Some("High"));
    let picked = setting_of(&catalog(), Some("m1".into()), Some("low".into()));
    assert_eq!(picked.effort.as_deref(), Some("Low"));
    let bare = setting_of(&catalog(), Some("m2".into()), None);
    assert_eq!(bare.model_key.as_deref(), Some("m2"));
    assert_eq!(bare.effort, None);
    let unknown = setting_of(&catalog(), Some("gone".into()), None);
    assert_eq!(unknown.model_key, None);
}

#[test]
fn only_interrupted_resumable_active_plans_resume() {
    let plan = json!({
        "harness_id": "h1", "revision": 3, "interrupted": true, "resumable": true,
        "lifecycle": "active", "current_step_id": "s2",
        "steps": [{ "id": "s1", "content": "one" }, { "id": "s2", "content": "two" }],
    });
    let got = harness_of(&plan).expect("resumable");
    assert_eq!(got.plan_id, "h1");
    assert_eq!(got.revision, 3);
    assert_eq!(got.todo.as_deref(), Some("two"));
    let mut by_index = plan.clone();
    by_index["current_step_id"] = Value::Null;
    by_index["current_step_index"] = json!(0);
    assert_eq!(
        harness_of(&by_index).and_then(|h| h.todo).as_deref(),
        Some("one")
    );
    let mut done = plan;
    done["lifecycle"] = json!("completed");
    assert!(harness_of(&done).is_none());
}

#[test]
fn timestamps_in_milliseconds_become_seconds() {
    assert_eq!(to_seconds(1_700_000_000), 1_700_000_000);
    assert_eq!(to_seconds(1_700_000_000_123), 1_700_000_000);
}

#[test]
fn untimed_categories_are_normalized_and_releases_recorded() {
    let mut settings = CardTimeouts::default();
    sync_untimed(
        &mut settings,
        vec!["shell".into(), "bogus".into(), "shell".into()],
    );
    assert!(settings.loaded);
    assert_eq!(settings.untimed, vec!["shell".to_owned()]);
    assert_eq!(settings.released_at["shell"].len(), 1);
    sync_untimed(&mut settings, vec!["shell".into()]);
    assert_eq!(settings.released_at["shell"].len(), 1, "already untimed");
    sync_untimed(&mut settings, Vec::new());
    assert!(settings.untimed.is_empty());
}
