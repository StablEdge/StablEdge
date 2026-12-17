//! 宿主访问捷径：未注册时的退化行为，与注入回环上下文后的收发。

use super::*;
use crate::host::constants::HOST_NOT_REGISTERED;
use crate::host::events::{EmitTarget, HostRecvError};
use crate::host::test_support::{install_loopback, LoopbackEvents};
use serde_json::{json, Value};
use std::sync::Arc;

const EVENT: &str = "host_access_test";
const OTHER_EVENT: &str = "host_access_other";

#[test]
fn emit_without_context_reports_not_registered() {
    assert_eq!(
        emit(EVENT, Value::Null),
        Err(HostEmitError::Emit(HOST_NOT_REGISTERED.to_owned()))
    );
}

#[test]
fn subscribe_without_context_is_closed() {
    let mut subscription = subscribe(EVENT);
    assert_eq!(subscription.try_recv(), Err(HostRecvError::Closed));
}

#[test]
fn try_app_state_without_context_is_none() {
    assert!(try_app_state().is_none());
}

#[test]
fn app_state_panics_when_not_ready() {
    let _guard = install_loopback(Arc::new(LoopbackEvents::default()));
    let panic = std::panic::catch_unwind(|| {
        let _ = app_state();
    })
    .expect_err("AppState is not ready");
    assert!(panic.downcast_ref::<String>().is_some());
}

#[test]
fn subscriber_receives_what_emit_sends() {
    let events = Arc::new(LoopbackEvents::default());
    let _guard = install_loopback(events.clone());
    let mut subscription = subscribe(EVENT);
    let mut other = subscribe(OTHER_EVENT);

    emit(EVENT, json!({ "n": 1 })).expect("emit");

    assert_eq!(subscription.try_recv(), Ok(Some(json!({ "n": 1 }))));
    assert_eq!(other.try_recv(), Ok(None));
    assert_eq!(
        events.sent(),
        vec![(EmitTarget::All, EVENT.to_owned(), json!({ "n": 1 }))]
    );
}
