use super::*;

async fn issue_test_file_token(broker: &WorkerTokenBroker, caller: &WorkerCaller) -> String {
    let root = tempfile::tempdir().unwrap();
    broker
        .issue_file(
            caller,
            root.path().to_path_buf(),
            Duration::from_secs(60),
            1024,
            0,
        )
        .await
        .unwrap()
}

#[tokio::test]
async fn revoking_worker_removes_all_short_lived_tokens() {
    let broker = WorkerTokenBroker::default();
    let caller = test_caller("main");
    issue_test_file_token(&broker, &caller).await;
    assert_eq!(broker.file_tokens.read().await.len(), 1);
    broker.revoke_worker("example.plugin", "main").await;
    assert!(broker.file_tokens.read().await.is_empty());
}

#[tokio::test]
async fn transfer_rebinds_tokens_without_leaving_source_grants() {
    let broker = WorkerTokenBroker::default();
    let source = test_caller("main");
    let target = test_caller("service:ocr");
    let token = issue_test_file_token(&broker, &source).await;
    let mut input = json!({
        "file_token": token.clone(),
        "nested": { "file_token": token.clone() },
        "ordinary_value": token.clone()
    });

    broker
        .transfer_tokens(&source, &target, &mut input)
        .await
        .unwrap();

    let replacement = input["file_token"].as_str().unwrap();
    assert_ne!(replacement, token);
    assert_eq!(input["nested"]["file_token"], replacement);
    assert_eq!(input["ordinary_value"], token);
    let grants = broker.file_tokens.read().await;
    assert!(!grants.contains_key(&token));
    assert_eq!(
        grants.get(replacement).unwrap().caller_key,
        caller_key(&target)
    );
}

#[tokio::test]
async fn clear_all_revokes_file_grants() {
    let broker = WorkerTokenBroker::default();
    let caller = test_caller("main");
    issue_test_file_token(&broker, &caller).await;

    broker.clear_all().await;

    assert!(broker.file_tokens.read().await.is_empty());
}

fn test_caller(worker_id: &str) -> WorkerCaller {
    WorkerCaller {
        plugin_id: "example.plugin".into(),
        plugin_version: "1.0.0".into(),
        worker_id: worker_id.into(),
        worker_instance_id: format!("{worker_id}-instance"),
        workspace_id: None,
        workspace_instance_id: None,
        snapshot_version: None,
        skill_name: None,
        thread_id: None,
        stream_id: None,
        user_id: None,
        origin: Default::default(),
    }
}
