//! 宿主上下文：非 GUI 实现走 JSON 路径、`AppState` 未就绪、未注册报错与单测注入。

use super::constants::{HOST_NOT_REGISTERED, HOST_SUBSCRIPTION_CAPACITY, STATE_BEFORE_MANAGE};
use super::context::{context, install_for_test, HostContext, HostStateSource};
use super::events::{EmitTarget, HostEmitError, HostEvents, HostSubscription};
use super::paths::{HostPaths, IdentifierDirs};
use crate::state::AppState;
use serde::Serialize;
use serde_json::{json, Value};
use std::any::Any;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

const EVENT: &str = "host_context_test";
const LABEL: &str = "main";
const THREAD_ID: &str = "thread-1";

type Sent = Vec<(EmitTarget, String, Value)>;

#[derive(Default)]
struct RecordingEvents {
    sent: Mutex<Sent>,
}

impl RecordingEvents {
    fn sent(&self) -> Sent {
        self.sent.lock().expect("sent lock").clone()
    }
}

impl HostEvents for RecordingEvents {
    fn emit(&self, target: EmitTarget, event: &str, payload: Value) -> Result<(), HostEmitError> {
        self.sent
            .lock()
            .expect("sent lock")
            .push((target, event.to_owned(), payload));
        Ok(())
    }

    fn subscribe(&self, _event: &str) -> HostSubscription {
        let (_sender, receiver) = tokio::sync::broadcast::channel(HOST_SUBSCRIPTION_CAPACITY);
        HostSubscription::new(receiver, Box::new(|| {}))
    }

    fn as_any(&self) -> &dyn Any {
        self
    }
}

struct NoPaths;

impl HostPaths for NoPaths {
    fn resource_dir(&self) -> Option<PathBuf> {
        None
    }

    fn app_cache_dir(&self) -> Option<PathBuf> {
        None
    }

    fn identifier_dirs(&self) -> IdentifierDirs {
        IdentifierDirs::default()
    }
}

struct NotReady;

impl HostStateSource for NotReady {
    fn state(&self) -> Option<&AppState> {
        None
    }
}

#[derive(Serialize, Clone)]
struct Payload {
    thread_id: String,
}

fn context_with(events: Arc<RecordingEvents>) -> HostContext {
    HostContext::new(events, Arc::new(NoPaths), Arc::new(NotReady))
}

fn payload() -> Payload {
    Payload {
        thread_id: THREAD_ID.to_owned(),
    }
}

#[test]
fn emit_serializes_once_and_targets_all() {
    let events = Arc::new(RecordingEvents::default());
    let ctx = context_with(events.clone());

    ctx.emit(EVENT, payload()).expect("emit");

    assert_eq!(
        events.sent(),
        vec![(
            EmitTarget::All,
            EVENT.to_owned(),
            json!({ "thread_id": THREAD_ID })
        )]
    );
}

#[test]
fn emit_to_targets_the_window_label() {
    let events = Arc::new(RecordingEvents::default());
    let ctx = context_with(events.clone());

    ctx.emit_to(LABEL, EVENT, payload()).expect("emit_to");

    assert_eq!(
        events.sent(),
        vec![(
            EmitTarget::Window(LABEL.to_owned()),
            EVENT.to_owned(),
            json!({ "thread_id": THREAD_ID })
        )]
    );
}

#[test]
fn try_state_is_none_until_app_state_is_ready() {
    let ctx = context_with(Arc::new(RecordingEvents::default()));
    assert!(ctx.try_state().is_none());
}

#[test]
fn state_panics_with_the_tauri_message_until_ready() {
    let ctx = context_with(Arc::new(RecordingEvents::default()));
    let panic = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let _ = ctx.state();
    }))
    .expect_err("state() must panic before AppState is ready");
    let message = panic.downcast_ref::<String>().cloned().unwrap_or_default();
    assert!(message.starts_with(STATE_BEFORE_MANAGE), "{message}");
    assert!(
        message.ends_with(std::any::type_name::<AppState>()),
        "{message}"
    );
}

#[test]
fn context_reports_not_registered_without_install() {
    assert_eq!(context().err(), Some(HOST_NOT_REGISTERED.to_owned()));
}

#[test]
fn install_for_test_overrides_then_restores() {
    let events = Arc::new(RecordingEvents::default());
    let guard = install_for_test(context_with(events.clone()));

    context()
        .expect("injected context")
        .emit(EVENT, Value::Null)
        .expect("emit");
    assert_eq!(
        events.sent(),
        vec![(EmitTarget::All, EVENT.to_owned(), Value::Null)]
    );

    drop(guard);
    assert!(context().is_err());
}
