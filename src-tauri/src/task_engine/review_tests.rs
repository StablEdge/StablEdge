use super::*;

/// 待审表是进程级的：每条测试用自己的 run_id。
fn review(run_id: &str) -> PendingReview {
    PendingReview {
        task_id: "t".into(),
        run_id: run_id.into(),
        node_id: "h1".into(),
        instruction: "check".into(),
        expires_at: String::new(),
    }
}

fn is_pending(run_id: &str) -> bool {
    pending().iter().any(|r| r.run_id == run_id)
}

async fn answer_when_listed(run_id: &str, approved: bool) -> bool {
    while !is_pending(run_id) {
        tokio::task::yield_now().await;
    }
    decide(run_id, "h1", approved)
}

#[tokio::test]
async fn approval_and_rejection_reach_the_waiting_node() {
    let limit = Duration::from_secs(60);
    let (verdict, answered) = tokio::join!(
        wait(review("r-approve"), limit),
        answer_when_listed("r-approve", true)
    );
    assert_eq!(verdict, Verdict::Approved);
    assert!(answered);
    let (verdict, _) = tokio::join!(
        wait(review("r-reject"), limit),
        answer_when_listed("r-reject", false)
    );
    assert_eq!(verdict, Verdict::Rejected);
    assert!(!is_pending("r-approve") && !is_pending("r-reject"));
}

/// 测试里的短等待（毫秒）。
const SHORT_MS: u64 = 20;

#[tokio::test]
async fn unanswered_review_times_out_and_leaves_the_table() {
    let verdict = wait(review("r-timeout"), Duration::from_millis(SHORT_MS)).await;
    assert_eq!(verdict, Verdict::TimedOut);
    assert!(!is_pending("r-timeout"));
    assert!(!decide("r-timeout", "h1", true), "late answers are refused");
}

#[tokio::test]
async fn dropped_wait_removes_its_entry() {
    // 外层超时先到：等待方的 future 被丢弃（同运行被取消时策略层丢掉节点 future）。
    let waiting = wait(review("r-drop"), Duration::from_secs(60));
    let outer = tokio::time::timeout(Duration::from_millis(SHORT_MS), async {
        tokio::join!(waiting, async {
            while !is_pending("r-drop") {
                tokio::task::yield_now().await;
            }
        })
    })
    .await;
    assert!(outer.is_err());
    assert!(!is_pending("r-drop"));
}
