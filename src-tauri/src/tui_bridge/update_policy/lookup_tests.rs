//! 更新通道（a′）：回显判通道、`/artifact` 取地址、强更只认纯终端通道。假 DAB，不出网。

use std::sync::Mutex;

use chrono::{DateTime, TimeZone, Utc};
use serde_json::{json, Value};

use super::super::artifact::{ArtifactLink, Download, ARTIFACT_PATH};
use super::super::platform::{query_for, resolve_target};
use super::super::{guard, render_at, PolicyState};
use super::*;
use crate::tui_bridge::protocol::codes;

const PAGE: &str = "https://downloads.example.test/page";
const TERMINAL_PAGE: &str = "https://downloads.example.test/terminal";
const SIGNED: &str = "https://oss.example.test/stabledge-tui-0.4.7-windows-x64.zip?Expires=1";
const EXPIRES_AT: &str = "2026-11-29T12:10:00Z";

fn now() -> DateTime<Utc> {
    Utc.with_ymd_and_hms(2026, 11, 29, 12, 0, 0).unwrap()
}

fn windows() -> Target {
    resolve_target("windows", "x86_64", Some(22631))
}

fn linux() -> Target {
    resolve_target("linux", "x86_64", None)
}

/// `role=terminal` 的策略应答（DAB 文档样例的形状）。
fn terminal_policy(force: bool) -> Value {
    json!({"update_available": true, "latest_version": "0.4.7", "force_update": force,
           "latest_revision": null, "download_page_url": null, "role": "terminal"})
}

/// 去掉 `role` 回显（028 之前的 DAB）或换成别的值。
fn with_role(mut policy: Value, role: Option<&str>) -> Value {
    let object = policy.as_object_mut().unwrap();
    match role {
        Some(role) => object.insert("role".into(), role.into()),
        None => object.remove("role"),
    };
    policy
}

fn artifact_answer(installer_kind: Value) -> Value {
    json!({"version": "0.4.7", "revision": null, "role": "terminal", "url": SIGNED,
           "expires_at": EXPIRES_AT, "installer_kind": installer_kind})
}

/// 假 DAB：策略接口和 `/artifact` 各给一份应答，记下每次请求。
struct FakeDab {
    policy: Value,
    artifact: Result<Value, String>,
    calls: Mutex<Vec<(&'static str, Query)>>,
}

impl FakeDab {
    fn new(policy: Value, artifact: Result<Value, String>) -> Self {
        Self {
            policy,
            artifact,
            calls: Mutex::new(Vec::new()),
        }
    }

    async fn run(&self, channel: Channel, target: Target, kind: Option<InstallerKind>) -> Fetched {
        let get = |path: &'static str, query: Query| {
            self.calls.lock().unwrap().push((path, query));
            let answer = if path == POLICY_PATH {
                Ok(self.policy.clone())
            } else {
                self.artifact.clone()
            };
            async move { answer }
        };
        let lookup = Lookup {
            channel,
            query: query_for("0.4.6", &target),
            target: &target,
            installer_kind: kind,
            fallback_page: PAGE,
            now: now(),
        };
        resolve(get, lookup).await.unwrap()
    }

    fn calls(&self) -> Vec<(&'static str, Query)> {
        self.calls.lock().unwrap().clone()
    }
}

fn param<'a>(query: &'a Query, name: &str) -> Option<&'a str> {
    query
        .iter()
        .find(|(key, _)| *key == name)
        .map(|(_, value)| value.as_str())
}

fn state_of(fetched: Fetched) -> PolicyState {
    PolicyState {
        notice: fetched.notice,
        check_failed: false,
        channel: fetched.channel,
        download: fetched.download,
    }
}

/// 不可用：不提示、不强更、不给地址，也不去调 `/artifact`；`turn.send` 不挡。
async fn assert_unavailable(policy: Value) {
    let dab = FakeDab::new(policy, Ok(artifact_answer(Value::Null)));
    let fetched = dab.run(Channel::Terminal, windows(), None).await;
    assert_eq!(fetched.channel, Channel::Unavailable);
    assert_eq!(fetched.notice, None);
    assert_eq!(dab.calls().len(), 1, "no /artifact call");
    let mut state = state_of(fetched);
    assert_eq!(render_at(&state, now()), json!({"channel": "unavailable"}));
    assert!(guard(&state, now()).is_ok());
    // 之后查失败也沿用「不可用」，不变成 check_failed。
    state.check_failed = true;
    assert_eq!(render_at(&state, now()), json!({"channel": "unavailable"}));
}

#[tokio::test]
async fn missing_role_echo_is_unavailable() {
    assert_unavailable(with_role(terminal_policy(true), None)).await;
}

#[tokio::test]
async fn updater_role_echo_is_unavailable() {
    assert_unavailable(with_role(terminal_policy(true), Some("updater"))).await;
    assert_unavailable(json!({"update_available": true, "latest_version": "0.4.7",
                              "force_update": true, "role": 1}))
    .await;
}

#[tokio::test]
async fn unavailable_never_blocks_send() {
    let dab = FakeDab::new(with_role(terminal_policy(true), None), Err("unused".into()));
    let state = state_of(dab.run(Channel::Terminal, windows(), None).await);
    assert!(guard(&state, now()).is_ok());
    assert!(render_at(&state, now()).get("force_update").is_none());
    assert!(render_at(&state, now()).get("download_url").is_none());
}

#[tokio::test]
async fn terminal_echo_offers_update_and_forces() {
    let dab = FakeDab::new(terminal_policy(true), Ok(artifact_answer(Value::Null)));
    let fetched = dab.run(Channel::Terminal, windows(), None).await;
    assert_eq!(fetched.channel, Channel::Terminal);
    let calls = dab.calls();
    let (policy_path, policy_query) = &calls[0];
    assert_eq!(*policy_path, POLICY_PATH);
    assert_eq!(param(policy_query, "role"), Some("terminal"));
    assert_eq!(param(policy_query, "installer_kind"), None);
    // Windows：不传 installer_kind，取 zip。
    let (artifact_path, artifact_query) = &calls[1];
    assert_eq!(*artifact_path, ARTIFACT_PATH);
    for (name, value) in [
        ("version", "0.4.7"),
        ("platform", "windows"),
        ("os_version", "11"),
        ("arch", "x86_64"),
        ("role", "terminal"),
    ] {
        assert_eq!(param(artifact_query, name), Some(value), "{name}");
    }
    assert_eq!(param(artifact_query, "installer_kind"), None);
    assert_eq!(param(artifact_query, "revision"), None);
    let state = state_of(fetched);
    let update = render_at(&state, now());
    assert_eq!(update["channel"], "terminal");
    assert_eq!(update["latest_version"], "0.4.7");
    assert_eq!(update["force_update"], true);
    assert_eq!(update["download_url"], SIGNED);
    let error = guard(&state, now()).unwrap_err();
    assert_eq!(error.code, codes::UPDATE_REQUIRED);
    assert!(error.message.contains("0.4.7"), "{}", error.message);
    // 不强制时只提示，不挡。
    let soft = FakeDab::new(terminal_policy(false), Ok(artifact_answer(Value::Null)));
    let soft = state_of(soft.run(Channel::Terminal, windows(), None).await);
    assert!(guard(&soft, now()).is_ok());
    assert_eq!(render_at(&soft, now())["force_update"], false);
}

#[tokio::test]
async fn linux_passes_installer_kind_and_revision() {
    let mut policy = terminal_policy(false);
    policy["latest_revision"] = json!(2);
    let mut answer = artifact_answer(json!("deb"));
    answer["revision"] = json!(2);
    let dab = FakeDab::new(policy, Ok(answer));
    let fetched = dab
        .run(Channel::Terminal, linux(), Some(InstallerKind::Deb))
        .await;
    let calls = dab.calls();
    assert_eq!(param(&calls[0].1, "installer_kind"), Some("deb"));
    let artifact_query = &calls[1].1;
    assert_eq!(param(artifact_query, "platform"), Some("linux"));
    assert_eq!(param(artifact_query, "os_version"), None);
    assert_eq!(param(artifact_query, "revision"), Some("2"));
    assert_eq!(param(artifact_query, "installer_kind"), Some("deb"));
    assert!(matches!(fetched.download, Download::Artifact(_)));
}

#[tokio::test]
async fn installer_kind_echo_mismatch_withholds_url() {
    for (requested, echoed) in [
        (Some(InstallerKind::Deb), json!("rpm")),
        (Some(InstallerKind::Deb), Value::Null), // 028 之前的 DAB 不回显
        (Some(InstallerKind::Rpm), json!("zip")),
        (None, json!("deb")),
    ] {
        let dab = FakeDab::new(terminal_policy(true), Ok(artifact_answer(echoed.clone())));
        let fetched = dab.run(Channel::Terminal, linux(), requested).await;
        assert_eq!(
            fetched.download,
            Download::Withheld,
            "{requested:?} {echoed}"
        );
        let state = state_of(fetched);
        let update = render_at(&state, now());
        // 版本照样提示，但不出现任何地址（安装地址、下载页都不给）。
        assert_eq!(update["latest_version"], "0.4.7");
        assert_eq!(update["download_url"], "");
        assert!(!update.to_string().contains(SIGNED));
    }
    // 回显的 role、version 不对，同样不给地址。
    for (field, value) in [("role", json!("updater")), ("version", json!("0.4.8"))] {
        let mut answer = artifact_answer(Value::Null);
        answer[field] = value;
        let dab = FakeDab::new(terminal_policy(false), Ok(answer));
        let fetched = dab.run(Channel::Terminal, windows(), None).await;
        assert_eq!(fetched.download, Download::Withheld, "{field}");
    }
}

#[tokio::test]
async fn artifact_failure_falls_back_to_download_page() {
    let dab = FakeDab::new(terminal_policy(true), Err("HTTP 404".into()));
    let state = state_of(dab.run(Channel::Terminal, windows(), None).await);
    assert_eq!(state.download, Download::Page);
    let update = render_at(&state, now());
    assert_eq!(update["latest_version"], "0.4.7");
    assert_eq!(update["download_url"], PAGE);
    // 策略给了纯终端下载页时退回它。
    let mut policy = terminal_policy(false);
    policy["download_page_url"] = json!(TERMINAL_PAGE);
    let dab = FakeDab::new(policy, Err("timeout".into()));
    let state = state_of(dab.run(Channel::Terminal, windows(), None).await);
    assert_eq!(render_at(&state, now())["download_url"], TERMINAL_PAGE);
    // 地址不是 https：同样退回下载页。
    let mut answer = artifact_answer(Value::Null);
    answer["url"] = json!("http://oss.example.test/a.zip");
    let dab = FakeDab::new(terminal_policy(false), Ok(answer));
    let fetched = dab.run(Channel::Terminal, windows(), None).await;
    assert_eq!(fetched.download, Download::Page);
}

#[test]
fn signed_url_expires_back_to_download_page() {
    let expires_at = DateTime::parse_from_rfc3339(EXPIRES_AT)
        .unwrap()
        .with_timezone(&Utc);
    let download = Download::Artifact(ArtifactLink {
        url: SIGNED.into(),
        expires_at,
    });
    assert_eq!(download.url_at(PAGE, now()), SIGNED);
    assert_eq!(download.url_at(PAGE, expires_at), PAGE);
    assert_eq!(
        download.url_at(PAGE, expires_at + chrono::Duration::seconds(1)),
        PAGE
    );
    assert_eq!(Download::Withheld.url_at(PAGE, now()), "");
}

#[tokio::test]
async fn gui_host_sends_no_role_and_is_gui_channel() {
    assert_eq!(
        channel::requested() == Channel::Gui,
        cfg!(feature = "gui"),
        "only the no-gui host asks the terminal channel"
    );
    // 图形版通道：不带 role，不看回显（旧 DAB 不回显也照常），也不调 /artifact。
    let policy = json!({"update_available": true, "latest_version": "0.4.7", "force_update": true});
    let dab = FakeDab::new(policy, Ok(artifact_answer(Value::Null)));
    let fetched = dab.run(Channel::Gui, windows(), None).await;
    assert_eq!(fetched.channel, Channel::Gui);
    let calls = dab.calls();
    assert_eq!(calls.len(), 1);
    assert_eq!(param(&calls[0].1, "role"), None);
    let state = state_of(fetched);
    let update = render_at(&state, now());
    assert_eq!(update["channel"], "gui");
    assert_eq!(update["download_url"], PAGE);
    assert!(guard(&state, now()).is_err());
}
