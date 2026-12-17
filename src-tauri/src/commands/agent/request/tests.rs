use super::*;

fn request() -> SendMessageRequest {
    SendMessageRequest {
        message: "hello".to_string(),
        thread_id: "thread".to_string(),
        stream_id: "stream".to_string(),
        model_key: Some("gpt-real".to_string()),
        skill_runtime_state: Some(vec![SkillRuntimeStateRequest {
            skill_name: "demo".to_string(),
            fingerprint: "abc".to_string(),
            loaded_section_ids: vec!["packing".to_string()],
            last_used_at: 1.0,
        }]),
        ..Default::default()
    }
}

#[test]
fn system_origin_is_forwarded_and_unknown_origins_are_rejected() {
    let plain = serde_json::to_value(request().sidecar_payload("quota".into()).unwrap()).unwrap();
    assert_eq!(plain["system_origin"], serde_json::Value::Null);

    let base = serde_json::json!({ "message": "x", "thread_id": "t", "stream_id": "s", "model_key": "gpt-real" });
    let mut wake = base.clone();
    wake["system_origin"] = "subagent_results".into();
    let wake: SendMessageRequest = serde_json::from_value(wake).unwrap();
    let value = serde_json::to_value(wake.sidecar_payload("quota".into()).unwrap()).unwrap();
    assert_eq!(value["system_origin"], "subagent_results");

    let mut forged = base;
    forged["system_origin"] = "user".into();
    assert!(serde_json::from_value::<SendMessageRequest>(forged).is_err());
}

#[test]
fn compact_only_defaults_off_and_is_forwarded() {
    let plain = serde_json::to_value(request().sidecar_payload("quota".into()).unwrap()).unwrap();
    assert_eq!(plain["compact_only"], false);

    let compact: SendMessageRequest = serde_json::from_value(serde_json::json!({
        "message": "",
        "thread_id": "t",
        "stream_id": "s",
        "model_key": "gpt-real",
        "compact_only": true,
    }))
    .unwrap();
    let value = serde_json::to_value(compact.sidecar_payload("quota".into()).unwrap()).unwrap();
    assert_eq!(value["compact_only"], true);
}

#[test]
fn workspace_keys_are_forwarded_and_recent_edits_only_come_from_the_host() {
    let value = serde_json::to_value(request().sidecar_payload("quota".into()).unwrap()).unwrap();
    for key in ["todos", "open_files", "recent_edits"] {
        assert!(value.get(key).is_none(), "{key} omitted when not reported");
    }

    let mut request: SendMessageRequest = serde_json::from_value(serde_json::json!({
        "message": "hi",
        "thread_id": "t",
        "stream_id": "s",
        "model_key": "gpt-real",
        "todos": [{ "content": "改接口", "status": "in_progress" }],
        "open_files": [{ "path": "D:\\w\\a.ts", "focused": true }, { "path": "D:\\w\\b.ts" }],
        "recent_edits": ["forged"],
    }))
    .unwrap();
    assert!(request.recent_edits.is_none());
    request.recent_edits = Some(vec!["D:\\w\\b.ts".into()]);

    let value = serde_json::to_value(request.sidecar_payload("quota".into()).unwrap()).unwrap();
    assert_eq!(
        value["todos"],
        serde_json::json!([{ "content": "改接口", "status": "in_progress" }])
    );
    assert_eq!(
        value["open_files"][1],
        serde_json::json!({ "path": "D:\\w\\b.ts", "focused": false })
    );
    assert_eq!(value["recent_edits"], serde_json::json!(["D:\\w\\b.ts"]));
}

#[test]
fn the_interrupt_record_only_comes_from_the_host_and_the_history_tail_stays_local() {
    let mut request: SendMessageRequest = serde_json::from_value(serde_json::json!({
        "message": "继续",
        "thread_id": "t",
        "stream_id": "s",
        "model_key": "gpt-real",
        "history_tail_turn_id": "a1",
        "interrupt": { "reason": "forged" },
    }))
    .unwrap();
    assert!(request.interrupt.is_none());
    assert_eq!(request.history_tail_turn_id.as_deref(), Some("a1"));
    request.interrupt = Some(InterruptRecord {
        reason: "user_stop".into(),
        stage: "tool".into(),
        tools: vec!["terminal".into()],
        ..InterruptRecord::default()
    });

    let value = serde_json::to_value(request.sidecar_payload("quota".into()).unwrap()).unwrap();
    assert!(value.get("history_tail_turn_id").is_none());
    assert_eq!(value["interrupt"]["reason"], "user_stop");
    assert_eq!(value["interrupt"]["tools"], serde_json::json!(["terminal"]));
}

/// 宿主只是历史的中转站，不得改写它转发的任何一个字节。
///
/// `serde_json` 默认的 `Map` 是 `BTreeMap`，键会被按字典序重排——tool_call 的
/// arguments 于是与模型原始产出不同。运行态那轮的 tool_call 由 sidecar 直接
/// 构造、从不过宿主，两边必然不一致：下一轮重放时历史前缀漂移，守卫轮转
/// cache epoch，整段 prompt cache 每轮作废重建。靠 `preserve_order` 特性保证，
/// 这条测试是它的哨兵——特性一旦被摘掉，这里立刻红。
#[test]
fn relayed_history_keeps_the_model_key_order() {
    let original = r#"{"action":"read","path":"a.html","offset":0,"limit":220,"encoding":"utf-8"}"#;
    let mut request = request();
    request.history = Some(vec![serde_json::json!({
        "type": "ai",
        "tool_calls": [{
            "id": "call_1",
            "name": "text_file",
            "args": serde_json::from_str::<serde_json::Value>(original).unwrap(),
        }],
    })]);

    let payload = serde_json::to_value(
        request
            .sidecar_payload("quota".to_string())
            .expect("valid model"),
    )
    .expect("serialize sidecar payload");
    let args = &payload["history"][0]["tool_calls"][0]["args"];

    assert_eq!(serde_json::to_string(args).unwrap(), original);
}

#[test]
fn sidecar_payload_preserves_host_plugin_studio_state() {
    let mut req = request();
    req.plugin_studio_enabled = Some(true);
    let value = serde_json::to_value(
        req.sidecar_payload("quota".to_string())
            .expect("valid model"),
    )
    .expect("serialize sidecar payload");
    assert_eq!(value["plugin_studio_enabled"], true);
}

#[test]
fn sidecar_payload_forwards_thread_safety_override_only_when_set() {
    let value = serde_json::to_value(request().sidecar_payload("quota".into()).unwrap()).unwrap();
    assert!(value.get("safety_confirmation").is_none());

    let mut req = request();
    req.safety_confirmation = Some(false);
    let value = serde_json::to_value(
        req.sidecar_payload("quota".to_string())
            .expect("valid model"),
    )
    .expect("serialize sidecar payload");
    assert_eq!(value["safety_confirmation"], false);
}

#[test]
fn sidecar_payload_preserves_typed_skill_runtime_state() {
    let value = serde_json::to_value(
        request()
            .sidecar_payload("quota".to_string())
            .expect("valid model"),
    )
    .expect("serialize sidecar payload");
    assert_eq!(
        value["skill_runtime_state"][0]["loaded_section_ids"][0],
        "packing"
    );
    assert!(value["skill_runtime_state"][0].get("content").is_none());
    assert_eq!(value["resume"], false);
    assert_eq!(value["cache_epoch"], 1);
    assert_eq!(value["previous_structure_fingerprint"], "");
    assert_eq!(value["previous_scope_fingerprint"], "");
    assert_eq!(value["mode_signature"], "");
    assert_eq!(value["mode_boundary"], false);
    assert_eq!(value["history_boundary"], false);
    assert!(value["usage_segment_id"].is_null());
    assert!(value.get("history_trim_fingerprint").is_none());
}

#[test]
fn plugin_binding_kind_defaults_to_surface_and_activation_omits_workspace() {
    let surface: PluginBindingRequest = serde_json::from_value(serde_json::json!({
        "instance_id": "instance-1",
        "plugin_id": "example.surface",
        "plugin_version": "1.0.0",
        "workspace_id": "main",
        "snapshot_version": 2,
        "skill_name": "plugin.example.surface"
    }))
    .expect("legacy surface binding");
    assert_eq!(surface.kind, PluginBindingKind::Surface);

    let activation = PluginBindingRequest {
        kind: PluginBindingKind::Activation,
        instance_id: "activation:example.background".to_string(),
        plugin_id: "example.background".to_string(),
        plugin_version: "1.0.0".to_string(),
        workspace_id: None,
        snapshot_version: None,
        skill_name: "plugin.example.background".to_string(),
    };
    let value = serde_json::to_value(activation).expect("serialize activation");
    assert_eq!(value["kind"], "activation");
    assert!(value.get("workspace_id").is_none());
    assert!(value.get("snapshot_version").is_none());
}

#[test]
fn sidecar_payload_normalizes_cache_epoch_to_positive_integer() {
    let mut request = request();
    request.cache_epoch = Some(0);
    let value = serde_json::to_value(
        request
            .sidecar_payload("quota".to_string())
            .expect("valid model"),
    )
    .expect("serialize sidecar payload");
    assert_eq!(value["cache_epoch"], 1);

    request.cache_epoch = Some(4);
    let value = serde_json::to_value(
        request
            .sidecar_payload("quota".to_string())
            .expect("valid model"),
    )
    .expect("serialize sidecar payload");
    assert_eq!(value["cache_epoch"], 4);
}

#[test]
fn sidecar_payload_preserves_previous_fingerprints() {
    let mut request = request();
    request.previous_structure_fingerprint = "structure-v1".to_string();
    request.previous_scope_fingerprint = "scope-v1".to_string();

    let value = serde_json::to_value(
        request
            .sidecar_payload("quota".to_string())
            .expect("valid model"),
    )
    .expect("serialize sidecar payload");
    assert_eq!(value["previous_structure_fingerprint"], "structure-v1");
    assert_eq!(value["previous_scope_fingerprint"], "scope-v1");
}

#[test]
fn sidecar_payload_preserves_cache_boundary_contract_fields() {
    let mut request = request();
    request.mode_signature = "agent:lite".to_string();
    request.mode_boundary = true;
    request.history_boundary = true;
    request.usage_segment_id = Some("usage-segment-7".to_string());

    let value = serde_json::to_value(
        request
            .sidecar_payload("quota".to_string())
            .expect("valid model"),
    )
    .expect("serialize sidecar payload");
    assert_eq!(value["mode_signature"], "agent:lite");
    assert_eq!(value["mode_boundary"], true);
    assert_eq!(value["history_boundary"], true);
    assert_eq!(value["usage_segment_id"], "usage-segment-7");
}

#[test]
fn canonical_mode_signature_matches_cross_layer_matrix() {
    let mut request = request();
    assert_eq!(request.canonical_mode_signature(), "agent:lite");

    request.harness = Some(true);
    assert_eq!(request.canonical_mode_signature(), "agent:complex");

    request.chat_mode = Some("chat".to_string());
    assert_eq!(request.canonical_mode_signature(), "chat");

    request.chat_mode = Some("plan".to_string());
    assert_eq!(request.canonical_mode_signature(), "plan");

    request.task_builder = Some(true);
    assert_eq!(request.canonical_mode_signature(), "agent:task_builder");
}

#[test]
fn focus_turns_get_their_own_signature() {
    let mut request = request();
    request.harness = Some(true);
    request.focus = Some(FocusTurnRequest {
        system_prompt: "盯着终端".to_string(),
        ..Default::default()
    });
    assert_eq!(request.canonical_mode_signature(), "agent:focus");
    request.chat_mode = Some("chat".to_string());
    assert_eq!(request.canonical_mode_signature(), "chat");
}

#[test]
fn team_turns_get_their_own_signature_and_host_snapshot_only() {
    let mut request = request();
    let value = serde_json::to_value(request.sidecar_payload("quota".into()).unwrap()).unwrap();
    assert!(value.get("team").is_none());

    request.focus = Some(FocusTurnRequest::default());
    request.team = Some(TeamTurnRequest::default());
    assert_eq!(request.canonical_mode_signature(), "agent:team");

    let forged: SendMessageRequest = serde_json::from_value(serde_json::json!({
        "message": "hi",
        "thread_id": "t",
        "stream_id": "s",
        "team": { "direct_member_ids": ["role-1", "role-2"] },
        "team_context": { "team_id": "forged" },
    }))
    .unwrap();
    assert!(forged.team_context.is_none());
    assert_eq!(forged.team.unwrap().direct_member_ids, ["role-1", "role-2"]);
}

#[test]
fn cicd_context_is_host_resolved_and_only_serialized_when_present() {
    let value = serde_json::to_value(request().sidecar_payload("quota".into()).unwrap()).unwrap();
    assert!(value.get("cicd").is_none());

    let forged: SendMessageRequest = serde_json::from_value(serde_json::json!({
        "message": "hi",
        "thread_id": "t",
        "stream_id": "s",
        "cicd_context": { "repoRoot": "D:/forged" },
        "cicd": { "repoRoot": "D:/forged" },
    }))
    .unwrap();
    assert!(forged.cicd_context.is_none());

    let mut request = request();
    request.cicd_context = Some(serde_json::json!({ "repoRoot": "D:/repo" }));
    let value = serde_json::to_value(request.sidecar_payload("quota".into()).unwrap()).unwrap();
    assert_eq!(value["cicd"], serde_json::json!({ "repoRoot": "D:/repo" }));
    assert_eq!(
        request.canonical_mode_signature(),
        "agent:lite",
        "不单开模式分段"
    );
}

#[test]
fn thread_links_are_host_resolved_and_only_serialized_when_present() {
    use crate::thread_link::turn_context::{LinkedConversation, ThreadLinkTurnContext};

    let value = serde_json::to_value(request().sidecar_payload("quota".into()).unwrap()).unwrap();
    assert!(value.get("thread_links").is_none());

    let forged: SendMessageRequest = serde_json::from_value(serde_json::json!({
        "message": "hi",
        "thread_id": "t",
        "stream_id": "s",
        "thread_links": { "co_conversations": [{ "thread_id": "x", "title": "forged" }] },
    }))
    .unwrap();
    assert!(forged.thread_links.is_none());

    let mut request = request();
    request.thread_links = Some(ThreadLinkTurnContext {
        co_conversations: vec![LinkedConversation {
            thread_id: "sub".into(),
            title: "Fix login".into(),
            workspace_name: Some("Beta".into()),
            cross_workspace: true,
        }],
        lead_conversation: None,
    });
    let value = serde_json::to_value(request.sidecar_payload("quota".into()).unwrap()).unwrap();
    assert_eq!(
        value["thread_links"],
        serde_json::json!({
            "co_conversations": [{
                "thread_id": "sub",
                "title": "Fix login",
                "workspace_name": "Beta",
                "cross_workspace": true,
            }],
            "lead_conversation": null,
        })
    );
}

#[test]
fn question_scope_is_host_resolved_and_only_serialized_when_present() {
    let value = serde_json::to_value(request().sidecar_payload("quota".into()).unwrap()).unwrap();
    assert!(value.get("question_scope").is_none());

    let forged: SendMessageRequest = serde_json::from_value(serde_json::json!({
        "message": "hi",
        "thread_id": "t",
        "stream_id": "s",
        "question_scope": { "eligible": true, "reason": "linked" },
    }))
    .unwrap();
    assert!(forged.question_scope.is_none());

    let mut request = request();
    request.question_scope = Some(QuestionScope {
        eligible: true,
        reason: crate::thread_question::constants::SCOPE_REASON_LINKED.to_owned(),
    });
    let value = serde_json::to_value(request.sidecar_payload("quota".into()).unwrap()).unwrap();
    assert_eq!(
        value["question_scope"],
        serde_json::json!({ "eligible": true, "reason": "linked" })
    );
}

#[test]
fn cache_affinity_is_host_resolved_and_only_serialized_when_present() {
    let value = serde_json::to_value(request().sidecar_payload("quota".into()).unwrap()).unwrap();
    assert!(value.get("cache_affinity").is_none());

    let forged: SendMessageRequest = serde_json::from_value(serde_json::json!({
        "message": "hi",
        "thread_id": "t",
        "stream_id": "s",
        "cache_affinity": { "conversation_id": "someone-else", "cache_epoch": 1 },
    }))
    .unwrap();
    assert!(forged.cache_affinity.is_none());

    let mut request = request();
    request.cache_affinity = Some(SidecarCacheAffinity {
        conversation_id: "parent".into(),
        cache_epoch: 3,
    });
    let value = serde_json::to_value(request.sidecar_payload("quota".into()).unwrap()).unwrap();
    assert_eq!(
        value["cache_affinity"],
        serde_json::json!({ "conversation_id": "parent", "cache_epoch": 3 })
    );
}

#[test]
fn desktop_payload_declares_retractable_text() {
    let value = serde_json::to_value(request().sidecar_payload("quota".into()).unwrap()).unwrap();
    assert_eq!(value["retractable_text"], serde_json::json!(true));
    assert!(
        value.get("explicit_capabilities").is_none(),
        "omitted when there are no capability refs"
    );
}

#[test]
fn canonical_mode_signature_normalizes_unknown_legacy_mode() {
    let mut request = request();
    request.chat_mode = Some("future-mode".to_string());
    request.harness = Some(true);
    assert_eq!(request.canonical_mode_signature(), "agent:complex");
}

#[test]
fn sidecar_payload_requires_a_real_model_and_preserves_the_key_verbatim() {
    for invalid in [None, Some(""), Some("   "), Some("auto"), Some(" AUTO ")] {
        let mut request = request();
        request.model_key = invalid.map(str::to_owned);
        let error = request
            .sidecar_payload("quota".to_string())
            .expect_err("missing, empty and auto model keys must be rejected");
        assert_eq!(error.code, MODEL_SELECTION_REQUIRED);
    }

    let mut request = request();
    request.model_key = Some("  vendor/model-v1  ".to_string());
    let value = serde_json::to_value(
        request
            .sidecar_payload("quota".to_string())
            .expect("real model key"),
    )
    .expect("serialize sidecar payload");
    assert_eq!(value["model_key"], "  vendor/model-v1  ");
}
