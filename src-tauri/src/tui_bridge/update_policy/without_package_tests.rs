//! 低于底线又没有终端包（DAB `force_without_package`）：只提示说明页、不写版本号、不调 `/artifact`、
//! 不挡发送（同图形版 `belowFloorWithoutPackage`）。假 DAB，不出网。

use std::sync::Mutex;

use chrono::{TimeZone, Utc};
use serde_json::{json, Value};

use super::super::artifact::Download;
use super::super::platform::{query_for, resolve_target};
use super::super::{guard, notice_from, render_at, PolicyState};
use super::*;

const PAGE: &str = "https://downloads.example.test/page";
const NOTE: &str = "https://downloads.example.test/terminal-eol";

/// 低于底线、没有包的应答；`extra` 补说明页字段。
fn below_floor(extra: Value) -> Value {
    let mut policy = json!({"update_available": false, "force_update": true,
                            "latest_version": "0.4.7", "role": "terminal"});
    policy
        .as_object_mut()
        .unwrap()
        .extend(extra.as_object().unwrap().clone());
    policy
}

#[test]
fn below_floor_without_package_is_a_notice_without_version() {
    let notice = notice_from(&below_floor(json!({})), PAGE).unwrap();
    assert!(notice.force_update);
    assert_eq!(notice.latest_version, "");
    assert_eq!(notice.download_url, PAGE);
    assert_eq!(notice.without_package, Some(true));
    // 说明页：site → page → 常量，只收 https。
    let pick = |extra: Value| notice_from(&below_floor(extra), PAGE).unwrap().download_url;
    assert_eq!(
        pick(json!({"download_site_url": NOTE, "download_page_url": "https://x.example.test"})),
        NOTE
    );
    assert_eq!(pick(json!({"download_page_url": NOTE})), NOTE);
    assert_eq!(
        pick(json!({"download_page_url": "http://plain.example.test"})),
        PAGE
    );
    // 不是「没有包」：没写 update_available，或不强更，都不提示。
    assert_eq!(notice_from(&json!({"force_update": true}), PAGE), None);
    assert_eq!(
        notice_from(
            &json!({"update_available": false, "force_update": false}),
            PAGE
        ),
        None
    );
}

#[test]
fn without_package_is_serialized_only_when_set() {
    let soft = notice_from(
        &json!({"update_available": true, "latest_version": "0.4.7"}),
        PAGE,
    )
    .unwrap();
    assert_eq!(soft.without_package, None);
    assert!(serde_json::to_value(&soft)
        .unwrap()
        .get("without_package")
        .is_none());
    let none = notice_from(&below_floor(json!({})), PAGE).unwrap();
    assert_eq!(
        serde_json::to_value(&none).unwrap()["without_package"],
        true
    );
}

#[tokio::test]
async fn terminal_channel_skips_artifact_and_never_blocks_send() {
    let calls = Mutex::new(Vec::new());
    let policy = below_floor(json!({"download_page_url": NOTE}));
    let get = |path: &'static str, _query: Query| {
        calls.lock().unwrap().push(path);
        let answer = if path == POLICY_PATH {
            Ok(policy.clone())
        } else {
            Err("unexpected /artifact call".to_string())
        };
        async move { answer }
    };
    let target = resolve_target("windows", "x86_64", Some(22631));
    let now = Utc.with_ymd_and_hms(2026, 11, 30, 12, 0, 0).unwrap();
    let lookup = Lookup {
        channel: Channel::Terminal,
        query: query_for("0.4.6", &target),
        target: &target,
        installer_kind: None,
        fallback_page: PAGE,
        now,
    };
    let fetched = resolve(get, lookup).await.unwrap();
    assert_eq!(*calls.lock().unwrap(), vec![POLICY_PATH]);
    assert_eq!(fetched.channel, Channel::Terminal);
    assert_eq!(fetched.download, Download::Page);
    let state = PolicyState {
        notice: fetched.notice,
        check_failed: false,
        channel: fetched.channel,
        download: fetched.download,
    };
    let update = render_at(&state, now);
    assert_eq!(update["without_package"], true);
    assert_eq!(update["force_update"], true);
    assert_eq!(update["latest_version"], "");
    assert_eq!(update["download_url"], NOTE);
    assert_eq!(update["channel"], "terminal");
    assert!(guard(&state, now).is_ok());
}
