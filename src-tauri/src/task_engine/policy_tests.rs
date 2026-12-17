use super::*;
use crate::commands::task_storage::types::{EmptyConfig, ImageGenNodeConfig, LlmNodeConfig};

fn llm() -> TaskNode {
    TaskNode::Llm {
        id: "l".into(),
        config: LlmNodeConfig {
            model: "m".into(),
            prompt: String::new(),
            system_prompt: String::new(),
            output_format: None,
            temperature: None,
            reasoning_effort: None,
            thinking: None,
        },
    }
}

#[test]
fn registry_default_applies_when_config_has_no_timeout() {
    let policy = resolve(&llm());
    assert_eq!(policy.timeout_ms, Some(600_000));
    assert_eq!(policy.timeout_source, Some(TimeoutSource::Registry));
    assert_eq!(policy.max_attempts, 1);
    assert_eq!(policy.retry_delay_ms, NODE_RETRY_BACKOFF_DEFAULT_MS);
}

#[test]
fn config_timeout_wins_and_is_clamped_by_max() {
    let node = TaskNode::ImageGen {
        id: "i".into(),
        config: ImageGenNodeConfig {
            output_dir: "out".into(),
            prompt: None,
            model_key: None,
            timeout_secs: Some(7200),
        },
    };
    let policy = resolve(&node);
    assert_eq!(policy.timeout_ms, Some(1_800_000));
    assert_eq!(policy.timeout_source, Some(TimeoutSource::Config));
}

#[test]
fn nodes_without_timeout_policy_have_no_limit() {
    let policy = resolve(&TaskNode::End {
        id: "e".into(),
        config: EmptyConfig {},
    });
    assert_eq!(policy.timeout_ms, None);
    assert_eq!(policy.timeout_source, None);
}

#[tokio::test]
async fn failures_are_retried_until_attempts_run_out() {
    let policy = Policy {
        timeout_ms: None,
        timeout_source: None,
        max_attempts: 3,
        retry_delay_ms: 1,
    };
    let cancel = CancelToken::default();
    let mut calls = 0u32;
    let result = run_with_policy(&policy, &cancel, || {
        calls += 1;
        Box::pin(async { Err(NodeError::Failed(super::super::text::RunText::new("k"))) })
    })
    .await;
    assert!(matches!(result, Err(NodeError::Failed(_))));
    assert_eq!(calls, 3);
}

#[tokio::test]
async fn timeout_ends_an_attempt() {
    let policy = Policy {
        timeout_ms: Some(5),
        timeout_source: Some(TimeoutSource::Config),
        max_attempts: 1,
        retry_delay_ms: 1,
    };
    let cancel = CancelToken::default();
    let result = run_with_policy(&policy, &cancel, || {
        Box::pin(async {
            std::future::pending::<()>().await;
            Ok(Outputs::new())
        })
    })
    .await;
    assert_eq!(result, Err(NodeError::Timeout { limit_ms: 5 }));
}

#[tokio::test]
async fn cancel_is_not_retried() {
    let policy = Policy {
        timeout_ms: None,
        timeout_source: None,
        max_attempts: 3,
        retry_delay_ms: 1,
    };
    let cancel = CancelToken::default();
    cancel.cancel();
    let mut calls = 0u32;
    let result = run_with_policy(&policy, &cancel, || {
        calls += 1;
        Box::pin(async { Ok(Outputs::new()) })
    })
    .await;
    assert_eq!(result, Err(NodeError::Cancelled));
    assert_eq!(calls, 0);
}
