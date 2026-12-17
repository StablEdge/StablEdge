//! 握手与看护：用手写帧扮演 sidecar。生命周期订阅是全局的，各用例用不同的代际号区分。

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Map, Value};

use super::handlers::PipeHandlers;
use super::lifecycle::LifecycleEvent;
use super::session::{open, Heartbeat, SessionConfig};
use super::test_support::{eventually, read_msg, record, wires, write_msg, WAIT};
use super::wire::Msg;
use crate::ipc::sidecar_pipe::methods;
use crate::ipc::sidecar_pipe_codes as codes;
use crate::ipc::sidecar_pipe_session as spec;

const SHORT: Duration = Duration::from_millis(100);

fn config(generation: u64) -> SessionConfig {
    let mut config = SessionConfig::new(generation, Arc::new(PipeHandlers::default()));
    config.hello_timeout = WAIT;
    config.ready_timeout = WAIT;
    config
}

fn hello(protocol_version: u64) -> Msg {
    Msg::Hello {
        protocol_version,
        pid: 42,
        sidecar_version: "0.4.7".into(),
        features: vec![],
    }
}

fn components() -> Map<String, Value> {
    let mut map = Map::new();
    map.insert("fast".into(), json!({"ok": true, "version": "1"}));
    let slow =
        json!({"ok": false, "code": codes::COMPONENT_START_TIMEOUT, "message": "still starting"});
    map.insert("slow".into(), slow);
    map
}

#[tokio::test]
async fn handshake_reports_components_and_lifecycle() {
    const GENERATION: u64 = 101;
    let seen = record(GENERATION);
    let (host_in, host_out, from_host, mut to_host) = wires();
    let opening = tokio::spawn(open(host_in, host_out, config(GENERATION)));
    write_msg(&mut to_host, &hello(spec::PROTOCOL_VERSION)).await;
    // `hello` 和 `ready` 之间到的通知不丢，握手后照序处理。
    let late =
        json!({spec::fields::NAME: "slow", spec::fields::REPORT: {"ok": true, "version": "2"}});
    write_msg(
        &mut to_host,
        &Msg::note(spec::methods::COMPONENT_READY, late.clone()),
    )
    .await;
    write_msg(
        &mut to_host,
        &Msg::Ready {
            components: components(),
        },
    )
    .await;
    let opened = opening.await.expect("join").expect("handshake");
    assert_eq!(opened.hello.pid, 42);
    assert_eq!(opened.components, components());
    assert_eq!(opened.rpc.generation(), GENERATION);

    drop(to_host);
    eventually("stopped", || seen.lock().expect("lock").len() == 3).await;
    let events = seen.lock().expect("lock").clone();
    assert_eq!(
        events[0],
        LifecycleEvent::Ready {
            generation: GENERATION,
            components: components()
        }
    );
    let report = late[spec::fields::REPORT].clone();
    let ready = LifecycleEvent::ComponentReady {
        generation: GENERATION,
        name: "slow".into(),
        report,
    };
    assert_eq!(events[1], ready);
    assert!(matches!(&events[2], LifecycleEvent::Stopped { code, .. } if code == codes::PEER_GONE));
    assert!(!opened.rpc.is_alive());
    drop(from_host);
}

#[tokio::test]
async fn protocol_mismatch_fails_without_retry() {
    let (host_in, host_out, mut from_host, mut to_host) = wires();
    let opening = tokio::spawn(open(host_in, host_out, config(102)));
    write_msg(&mut to_host, &hello(spec::PROTOCOL_VERSION + 1)).await;
    let err = opening.await.expect("join").err().expect("mismatch");
    assert_eq!(err.code, codes::PROTOCOL_MISMATCH);
    // 宿主关了管道：对端读到 EOF。
    let eof = tokio::time::timeout(WAIT, super::frame::read_frame(&mut from_host)).await;
    assert!(matches!(eof, Ok(Err(super::frame::FrameError::Eof))));
}

#[tokio::test]
async fn missing_hello_or_ready_times_out() {
    let (host_in, host_out, _from_host, _to_host) = wires();
    let mut quick = config(103);
    quick.hello_timeout = SHORT;
    let err = open(host_in, host_out, quick)
        .await
        .err()
        .expect("no hello");
    assert_eq!(err.code, codes::HELLO_TIMEOUT);

    let (host_in, host_out, _from_host, mut to_host) = wires();
    let mut quick = config(104);
    quick.ready_timeout = SHORT;
    let opening = tokio::spawn(open(host_in, host_out, quick));
    write_msg(&mut to_host, &hello(spec::PROTOCOL_VERSION)).await;
    let err = opening.await.expect("join").err().expect("no ready");
    assert_eq!(err.code, codes::READY_TIMEOUT);
}

#[tokio::test]
async fn missed_heartbeats_close_the_pipe() {
    const GENERATION: u64 = 105;
    let seen = record(GENERATION);
    let (host_in, host_out, mut from_host, mut to_host) = wires();
    let mut quick = config(GENERATION);
    quick.heartbeat = Some(Heartbeat {
        interval: SHORT,
        max_misses: 2,
    });
    let hung = Arc::new(AtomicUsize::new(0));
    let counter = hung.clone();
    quick.on_hung = Some(Arc::new(move || {
        counter.fetch_add(1, Ordering::SeqCst);
    }));
    let opening = tokio::spawn(open(host_in, host_out, quick));
    write_msg(&mut to_host, &hello(spec::PROTOCOL_VERSION)).await;
    write_msg(
        &mut to_host,
        &Msg::Ready {
            components: Map::new(),
        },
    )
    .await;
    let opened = opening.await.expect("join").expect("handshake");
    // 回第一个 ping，之后装死。
    assert_eq!(
        read_msg(&mut from_host).await,
        Msg::note(methods::PING, Value::Null)
    );
    write_msg(&mut to_host, &Msg::note(methods::PONG, Value::Null)).await;
    let stopped = |events: &Vec<LifecycleEvent>| {
        events
            .iter()
            .any(|e| matches!(e, LifecycleEvent::Stopped { code, .. } if code == codes::TIMEOUT))
    };
    eventually("heartbeat timeout", || stopped(&seen.lock().expect("lock"))).await;
    assert!(!opened.rpc.is_alive());
    // 卡死只报一次：管道关了以后不再计时。
    tokio::time::sleep(SHORT * 3).await;
    assert_eq!(hung.load(Ordering::SeqCst), 1);
}

/// 调试开关关了心跳：不发 `ping`、对端不回也不关管道。
#[tokio::test]
async fn disabled_heartbeat_never_closes_the_pipe() {
    let (host_in, host_out, mut from_host, mut to_host) = wires();
    let mut quiet = config(106);
    quiet.heartbeat = None;
    let opening = tokio::spawn(open(host_in, host_out, quiet));
    write_msg(&mut to_host, &hello(spec::PROTOCOL_VERSION)).await;
    let ready = Msg::Ready {
        components: Map::new(),
    };
    write_msg(&mut to_host, &ready).await;
    let opened = opening.await.expect("join").expect("handshake");
    let pinged = tokio::time::timeout(SHORT * 3, read_msg(&mut from_host)).await;
    assert!(pinged.is_err(), "no ping expected: {pinged:?}");
    assert!(opened.rpc.is_alive());
}
