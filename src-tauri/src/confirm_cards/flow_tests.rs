//! 看卡与确认的编排：一张卡只执行一次、换了账号不执行、被拦下的卡可以再确认、作答没收下的处理。

use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Mutex;

use serde_json::{json, Value};

use super::flow::Host;
use super::frame::ObservedCard;
use super::registry::{Card, CardKey, CardState, Cards};
use super::*;
use crate::state::AccountScopeToken;

/// 假宿主：记执行与作答次数，账号、手机锁、作答结果、转发卡的执行回拒可调。
struct FakeHost {
    scope_ok: AtomicBool,
    phone_free: AtomicBool,
    answer: Mutex<Result<bool, String>>,
    #[cfg(not(feature = "me"))]
    share_refusal: Mutex<Option<Refusal>>,
    executed: AtomicUsize,
    answered: AtomicUsize,
    settled: AtomicUsize,
    settled_resolved: Mutex<Vec<bool>>,
    last_body: Mutex<String>,
}

impl FakeHost {
    fn new() -> Self {
        Self {
            scope_ok: AtomicBool::new(true),
            phone_free: AtomicBool::new(true),
            answer: Mutex::new(Ok(true)),
            #[cfg(not(feature = "me"))]
            share_refusal: Mutex::new(None),
            executed: AtomicUsize::new(0),
            answered: AtomicUsize::new(0),
            settled: AtomicUsize::new(0),
            settled_resolved: Mutex::new(Vec::new()),
            last_body: Mutex::new(String::new()),
        }
    }

    fn count(counter: &AtomicUsize) -> usize {
        counter.load(Ordering::SeqCst)
    }
}

impl Host for FakeHost {
    fn scope_current(&self, _scope: &AccountScopeToken) -> bool {
        self.scope_ok.load(Ordering::SeqCst)
    }

    fn claim_phone(&self, _question_id: &str) -> bool {
        self.phone_free.load(Ordering::SeqCst)
    }

    fn settle_phone(&self, _question_id: &str, resolved: bool) {
        self.settled.fetch_add(1, Ordering::SeqCst);
        self.settled_resolved.lock().unwrap().push(resolved);
    }

    async fn enrich(&self, card: &Card, mut view: Value, _edits: &Value) -> Result<Value, Refusal> {
        view["enriched_kind"] = json!(card.kind.as_str());
        Ok(view)
    }

    async fn execute(
        &self,
        _key: &CardKey,
        plan: Plan,
        _scope: AccountScopeToken,
    ) -> Result<Executed, Refusal> {
        self.executed.fetch_add(1, Ordering::SeqCst);
        let (marker, metadata_saved) = match plan {
            Plan::Dispatch(_) => (markers::DISPATCHED, None),
            Plan::Action(_) => (markers::ACTION_DONE, None),
            #[cfg(not(feature = "me"))]
            Plan::Ext(_) => (markers::ACTION_DONE, None),
            #[cfg(not(feature = "me"))]
            Plan::Share(_) => {
                if let Some(refusal) = self.share_refusal.lock().unwrap().take() {
                    return Err(refusal);
                }
                (markers::SHARE_SENT, Some(true))
            }
        };
        Ok(Executed {
            outcome: Outcome {
                marker,
                receipt: "done".to_owned(),
            },
            metadata_saved,
        })
    }

    async fn answer(&self, _question_id: &str, body: String) -> Result<bool, String> {
        self.answered.fetch_add(1, Ordering::SeqCst);
        *self.last_body.lock().unwrap() = body;
        self.answer.lock().unwrap().clone()
    }
}

fn scope() -> AccountScopeToken {
    AccountScopeToken {
        auth_tenant_id: "tenant".into(),
        principal_key: "me".into(),
        storage_tenant_key: "st".into(),
        storage_user_key: "su".into(),
        generation: 1,
    }
}

fn dispatch_question() -> Value {
    json!({
        "id": "q1",
        "input_kind": "task_dispatch_confirm",
        "task_dispatch": {
            "title": "写周报",
            "colleagues": [{ "name": "张三", "user_uuid": "u1" }],
        },
    })
}

fn registered(kind: Kind, question: Value, scope: Option<AccountScopeToken>) -> Mutex<Cards> {
    let observed = ObservedCard {
        key: CardKey {
            question_id: "Q".into(),
            sub_id: "q1".into(),
        },
        kind,
        question,
    };
    let mut cards = Cards::default();
    cards.observe(Card::new(observed, scope, "T", "S"));
    Mutex::new(cards)
}

fn dispatch_cards() -> Mutex<Cards> {
    registered(Kind::TaskDispatch, dispatch_question(), Some(scope()))
}

fn state_of(cards: &Mutex<Cards>) -> CardState {
    cards.lock().unwrap().find("Q", None).unwrap().1
}

const NO_EDITS: &Value = &Value::Null;

#[tokio::test]
async fn confirming_twice_executes_once() {
    let (cards, host) = (dispatch_cards(), FakeHost::new());
    let first = confirm(&cards, &host, "Q", None, Decision::Confirm, NO_EDITS).await;
    let reply = first.unwrap();
    assert_eq!(reply.outcome.marker, markers::DISPATCHED);
    assert!(reply.accepted);
    let second = confirm(&cards, &host, "Q", Some("q1"), Decision::Confirm, NO_EDITS).await;
    assert_eq!(
        second,
        Err(Refusal::AlreadyResolved {
            marker: markers::DISPATCHED.to_owned()
        })
    );
    assert_eq!(FakeHost::count(&host.executed), 1);
    assert_eq!(FakeHost::count(&host.answered), 1);
    assert_eq!(FakeHost::count(&host.settled), 1);
    let body: Value = serde_json::from_str(&host.last_body.lock().unwrap()).unwrap();
    assert_eq!(body["answers"][0]["question_id"], "q1");
    assert_eq!(body["answers"][0]["selected"][0], markers::DISPATCHED);
    assert_eq!(body["answers"][0]["free_text"], "done");
}

#[tokio::test]
async fn switched_account_is_refused_without_executing() {
    let (cards, host) = (dispatch_cards(), FakeHost::new());
    host.scope_ok.store(false, Ordering::SeqCst);
    let refused = confirm(&cards, &host, "Q", None, Decision::Confirm, NO_EDITS).await;
    assert_eq!(refused, Err(Refusal::ScopeChanged));
    assert_eq!(FakeHost::count(&host.executed), 0);
    assert_eq!(FakeHost::count(&host.answered), 0);
    assert_eq!(state_of(&cards), CardState::Open);
    // 卡到达时没登录（没有账号）同样按换过账号处理。
    let unscoped = registered(Kind::TaskDispatch, dispatch_question(), None);
    host.scope_ok.store(true, Ordering::SeqCst);
    let refused = confirm(&unscoped, &host, "Q", None, Decision::Confirm, NO_EDITS).await;
    assert_eq!(refused, Err(Refusal::ScopeChanged));
    assert_eq!(FakeHost::count(&host.executed), 0);
}

#[tokio::test]
async fn cancel_answers_the_cancel_marker_without_executing() {
    let (cards, host) = (dispatch_cards(), FakeHost::new());
    host.scope_ok.store(false, Ordering::SeqCst);
    let reply = confirm(&cards, &host, "Q", None, Decision::Cancel, NO_EDITS).await;
    let reply = reply.unwrap();
    assert_eq!(reply.outcome.marker, markers::DISPATCH_CANCELLED);
    assert_eq!(reply.outcome.receipt, "");
    assert_eq!(FakeHost::count(&host.executed), 0);
    assert_eq!(FakeHost::count(&host.answered), 1);
}

#[tokio::test]
async fn blocked_cards_go_back_to_open() {
    let (cards, host) = (dispatch_cards(), FakeHost::new());
    host.phone_free.store(false, Ordering::SeqCst);
    let busy = confirm(&cards, &host, "Q", None, Decision::Confirm, NO_EDITS).await;
    assert_eq!(busy, Err(Refusal::BusyPhone));
    assert_eq!(state_of(&cards), CardState::Open);
    let bad_edit = json!({ "title": "  " });
    host.phone_free.store(true, Ordering::SeqCst);
    let invalid = confirm(&cards, &host, "Q", None, Decision::Confirm, &bad_edit).await;
    assert_eq!(invalid, Err(Refusal::FieldsInvalid("title".into())));
    assert_eq!(state_of(&cards), CardState::Open);
    assert_eq!(FakeHost::count(&host.executed), 0);
    let ok = confirm(&cards, &host, "Q", None, Decision::Confirm, NO_EDITS).await;
    assert!(ok.is_ok());
    assert_eq!(FakeHost::count(&host.executed), 1);
}

#[tokio::test]
async fn unaccepted_answer_is_late_and_the_card_stays_resolved() {
    let (cards, host) = (dispatch_cards(), FakeHost::new());
    *host.answer.lock().unwrap() = Ok(false);
    let late = confirm(&cards, &host, "Q", None, Decision::Confirm, NO_EDITS).await;
    match late {
        Err(Refusal::AnswerLate { outcome, .. }) => assert_eq!(outcome.marker, markers::DISPATCHED),
        other => panic!("expected AnswerLate, got {other:?}"),
    }
    assert!(matches!(state_of(&cards), CardState::Resolved { .. }));
    let again = confirm(&cards, &host, "Q", None, Decision::Confirm, NO_EDITS).await;
    assert!(matches!(again, Err(Refusal::AlreadyResolved { .. })));
    assert_eq!(FakeHost::count(&host.executed), 1);
}

#[tokio::test]
async fn task_action_cards_skip_the_phone_lock() {
    let question = json!({
        "id": "q1",
        "input_kind": "task_action_confirm",
        "task_action": { "action": "accept", "item_key": "external:1" },
    });
    let cards = registered(Kind::TaskAction, question, Some(scope()));
    let host = FakeHost::new();
    host.phone_free.store(false, Ordering::SeqCst);
    let reply = confirm(&cards, &host, "Q", None, Decision::Confirm, NO_EDITS).await;
    assert_eq!(reply.unwrap().outcome.marker, markers::ACTION_DONE);
    assert_eq!(FakeHost::count(&host.settled), 0);
}

#[tokio::test]
async fn prepare_with_lets_the_host_enrich_the_card() {
    let (cards, host) = (dispatch_cards(), FakeHost::new());
    let shown = prepare_with(&cards, &host, "Q", None, NO_EDITS)
        .await
        .unwrap();
    assert_eq!(shown["card"]["enriched_kind"], "task_dispatch");
    assert_eq!(shown["card"]["title"], "写周报");
    let missing = prepare_with(&cards, &host, "nope", None, NO_EDITS).await;
    assert_eq!(missing, Err(Refusal::NotFound));
}

#[test]
fn prepare_reports_shape_and_unknown_cards() {
    let cards = dispatch_cards();
    assert_eq!(prepare(&cards, "nope", None), Err(Refusal::NotFound));
    assert_eq!(prepare(&cards, "Q", Some("q9")), Err(Refusal::NotFound));
    let shown = prepare(&cards, "Q", None).unwrap();
    assert_eq!(shown["question_id"], "Q");
    assert_eq!(shown["sub_id"], "q1");
    assert_eq!(shown["kind"], "task_dispatch");
    assert_eq!(shown["state"], "open");
    assert!(shown["marker"].is_null());
    assert_eq!(shown["card"]["title"], "写周报");
    assert_eq!(shown["card"]["unresolved"], json!([]));
}

#[cfg(not(feature = "me"))]
#[path = "flow_share_tests.rs"]
mod share;
