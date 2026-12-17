//! 转发卡的确认编排（团队版；StablEdge Me 没有同事转发，整个文件不编）：发送失败回到可确认、
//! 别处已了结按已了结处理、取消回取消标记。假宿主和公共夹具在 `flow_tests.rs`。

use super::*;

/// 转发卡：本人已选了收件人（`edits.recipients`），不依赖同事目录。
/// 提问 id 每次不同：转发卡了结会记进进程内备忘，测试之间不能串。
fn share_cards() -> (Mutex<Cards>, String) {
    let question = json!({
        "id": "q1",
        "input_kind": "share_confirm",
        "share": {
            "recipients": ["张三"],
            "content_scope": "last_turn",
            "source": { "thread_id": "t-src" },
        },
    });
    let question_id = format!("QS-{}", uuid::Uuid::new_v4());
    let observed = ObservedCard {
        key: CardKey {
            question_id: question_id.clone(),
            sub_id: "q1".into(),
        },
        kind: Kind::Share,
        question,
    };
    let mut cards = Cards::default();
    cards.observe(Card::new(observed, Some(scope()), "T", "S"));
    (Mutex::new(cards), question_id)
}

fn share_edits() -> Value {
    json!({ "recipients": [{ "user_uuid": "u1", "name": "张三" }] })
}

#[tokio::test]
async fn share_send_failure_reopens_without_answering() {
    let (cards, qid) = share_cards();
    let host = FakeHost::new();
    *host.share_refusal.lock().unwrap() = Some(Refusal::Retryable(Retry::RateLimited));
    let edits = share_edits();
    let failed = confirm(&cards, &host, &qid, None, Decision::Confirm, &edits).await;
    assert_eq!(failed, Err(Refusal::Retryable(Retry::RateLimited)));
    assert_eq!(FakeHost::count(&host.answered), 0);
    assert_eq!(*host.settled_resolved.lock().unwrap(), vec![false]);
    let open = cards.lock().unwrap().find(&qid, None).unwrap().1;
    assert_eq!(open, CardState::Open);
    let reply = confirm(&cards, &host, &qid, None, Decision::Confirm, &edits).await;
    let reply = reply.unwrap();
    assert_eq!(reply.outcome.marker, markers::SHARE_SENT);
    assert_eq!(reply.metadata_saved, Some(true));
    assert_eq!(FakeHost::count(&host.executed), 2);
    assert_eq!(*host.settled_resolved.lock().unwrap(), vec![false, true]);
}

#[tokio::test]
async fn share_resolved_elsewhere_is_taken_as_resolved() {
    let (cards, qid) = share_cards();
    let host = FakeHost::new();
    let elsewhere = Refusal::AlreadyResolved {
        marker: markers::SHARE_SENT.to_owned(),
    };
    *host.share_refusal.lock().unwrap() = Some(elsewhere.clone());
    let edits = share_edits();
    let refused = confirm(&cards, &host, &qid, None, Decision::Confirm, &edits).await;
    assert_eq!(refused, Err(elsewhere));
    assert_eq!(FakeHost::count(&host.answered), 0);
    assert_eq!(*host.settled_resolved.lock().unwrap(), vec![true]);
    let state = cards.lock().unwrap().find(&qid, None).unwrap().1;
    assert!(matches!(state, CardState::Resolved { .. }));
}

#[tokio::test]
async fn share_cancel_answers_the_cancel_marker() {
    let (cards, qid) = share_cards();
    let host = FakeHost::new();
    let reply = confirm(&cards, &host, &qid, None, Decision::Cancel, NO_EDITS).await;
    assert_eq!(reply.unwrap().outcome.marker, markers::SHARE_CANCELLED);
    assert_eq!(FakeHost::count(&host.executed), 0);
    assert_eq!(FakeHost::count(&host.settled), 1);
}
