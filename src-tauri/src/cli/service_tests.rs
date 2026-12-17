//! 登记表业务：合并规则、校验、每条写路径都广播一次 `cli_catalog_changed`、密钥值不落盘。

use super::catalog;
use super::codes::LOCAL_CLI_NOT_FOUND;
use super::constants::{CATALOG_ALL, SUMMARY_MAX_CHARS};
use super::detect::Detection;
use super::service::{self, merge_scan};
use super::store;
use super::types::{
    CliCatalogChangedPayload, CliToolEntry, CliToolInput, CliToolPatch, CliToolSource,
    CliToolStatus,
};
use std::sync::Mutex;

/// 测试里不存在的命令名：检测结果必为 not_found。
pub(super) const MISSING: &str = "stabledge_no_such_cli_x9";

#[derive(Default)]
pub(super) struct Recorder(Mutex<Vec<CliCatalogChangedPayload>>);

impl Recorder {
    pub(super) fn notify(&self) -> impl Fn(CliCatalogChangedPayload) + Sync + '_ {
        |payload| self.0.lock().expect("recorder").push(payload)
    }
    pub(super) fn take(&self) -> Vec<CliCatalogChangedPayload> {
        std::mem::take(&mut *self.0.lock().expect("recorder"))
    }
}

fn installed(path: &str, version: &str) -> Detection {
    Detection {
        path: Some(path.to_owned()),
        version: Some(version.to_owned()),
        status: CliToolStatus::Installed,
    }
}

pub(super) fn input(name: &str) -> CliToolInput {
    CliToolInput {
        name: name.to_owned(),
        path: None,
        summary: Some("用途".to_owned()),
        secret_env_names: Some(vec!["GH_TOKEN".to_owned()]),
        npx_spec: None,
        npx_ignore_scripts: None,
    }
}

#[test]
fn scan_adds_found_tools_disabled_and_keeps_user_fields() {
    let mut entries = vec![CliToolEntry {
        summary: "我的说明".to_owned(),
        enabled: true,
        ..service::blank_for_tests("git")
    }];
    let detections = vec![
        (
            "git".to_owned(),
            installed("/usr/bin/git", "git version 2.44"),
        ),
        ("gh".to_owned(), installed("/usr/bin/gh", "gh version 2.40")),
        ("aws".to_owned(), Detection::not_found()),
    ];
    assert_eq!(merge_scan(&mut entries, detections, 7), (1, 1));
    let git = entries.iter().find(|e| e.name == "git").expect("git");
    assert_eq!((git.summary.as_str(), git.enabled), ("我的说明", true));
    assert_eq!(git.source, CliToolSource::Manual);
    assert_eq!(git.version.as_deref(), Some("git version 2.44"));
    let gh = entries.iter().find(|e| e.name == "gh").expect("gh");
    assert_eq!((gh.enabled, gh.source), (false, CliToolSource::Scanned));
    assert_eq!(gh.last_checked_at, Some(7));
    assert!(
        entries.iter().all(|e| e.name != "aws"),
        "not found is not registered"
    );
}

/// 推荐目录里第一个 CLI 的命令名（扫描候选、预置用途都取目录数据）。
fn catalog_bin() -> &'static str {
    catalog::scan_names().next().expect("catalog has a cli")
}

fn preset(name: &str) -> &'static str {
    catalog::preset_summary(name).expect("preset")
}

#[test]
fn scan_fills_the_preset_summary_only_on_new_entries() {
    for name in catalog::scan_names() {
        let summary = preset(name);
        assert!(!summary.is_empty() && summary.chars().count() <= SUMMARY_MAX_CHARS);
    }
    let bin = catalog_bin();
    let mut entries = Vec::new();
    let found = installed("/bin/x", "1.0.99");
    merge_scan(&mut entries, vec![(bin.to_owned(), found)], 1);
    assert_eq!(entries[0].summary, preset(bin));
    let gh = installed("/usr/bin/gh", "gh 2");
    merge_scan(&mut entries, vec![("gh".to_owned(), gh)], 1);
    assert_eq!(entries[1].summary, "", "no preset, stays blank");
}

#[test]
fn scan_never_overwrites_an_existing_entry_summary() {
    for summary in ["我的飞书", ""] {
        let mut entries = vec![service::blank_for_tests(catalog_bin())];
        entries[0].summary = summary.to_owned();
        let found = installed("/bin/x", "1.0.99");
        merge_scan(&mut entries, vec![(catalog_bin().to_owned(), found)], 1);
        assert_eq!(entries[0].summary, summary);
    }
}

#[test]
fn detection_touches_only_the_four_detected_fields() {
    let mut entry = CliToolEntry {
        path: Some("/old/gh".to_owned()),
        version: Some("gh 1".to_owned()),
        summary: "用户说明".to_owned(),
        secret_env_names: vec!["GH_TOKEN".to_owned()],
        enabled: true,
        status: CliToolStatus::Installed,
        last_checked_at: Some(1),
        ..service::blank_for_tests("gh")
    };
    let untouched = |e: &CliToolEntry| {
        (
            e.name.clone(),
            e.summary.clone(),
            e.secret_env_names.clone(),
            e.enabled,
            e.source,
        )
    };
    let before = untouched(&entry);
    assert!(service::apply_detection(
        &mut entry,
        installed("/new/gh", "gh 2"),
        9
    ));
    assert_eq!(untouched(&entry), before);
    assert_eq!(entry.path.as_deref(), Some("/new/gh"));
    assert_eq!(entry.version.as_deref(), Some("gh 2"));
    assert_eq!(entry.last_checked_at, Some(9));
    let failed = Detection {
        path: Some("/new/gh".to_owned()),
        version: None,
        status: CliToolStatus::Error,
    };
    assert!(service::apply_detection(&mut entry, failed, 10));
    assert_eq!(
        (entry.status, entry.version.clone()),
        (CliToolStatus::Error, None)
    );
    assert_eq!(untouched(&entry), before);
}

#[test]
fn version_probe_waits_three_seconds() {
    assert_eq!(
        super::constants::DETECT_TIMEOUT,
        std::time::Duration::from_secs(3)
    );
}

#[tokio::test]
async fn redetect_keeps_enabled_and_summary() {
    let dir = tempfile::tempdir().expect("tempdir");
    let root = dir.path();
    let rec = Recorder::default();
    service::add(root, input(MISSING), &rec.notify())
        .await
        .expect("add");
    let after = service::redetect(root, Some(MISSING), &rec.notify())
        .await
        .expect("redetect");
    let entry = &after[0];
    assert_eq!((entry.enabled, entry.summary.as_str()), (true, "用途"));
    assert_eq!(entry.status, CliToolStatus::NotFound);
    assert!(entry.last_checked_at.is_some());
}

#[tokio::test]
async fn every_write_path_broadcasts_once() {
    let dir = tempfile::tempdir().expect("tempdir");
    let root = dir.path();
    let rec = Recorder::default();

    let after_add = service::add(root, input(MISSING), &rec.notify())
        .await
        .expect("add");
    assert_eq!(after_add[0].status, CliToolStatus::NotFound);
    assert_eq!(after_add[0].source, CliToolSource::Manual);
    let patch = CliToolPatch {
        summary: Some("新说明".to_owned()),
        ..CliToolPatch::default()
    };
    service::update(root, MISSING, patch, &rec.notify())
        .await
        .expect("update");
    service::set_enabled(root, MISSING, false, &rec.notify())
        .await
        .expect("enable");
    service::redetect(root, Some(MISSING), &rec.notify())
        .await
        .expect("redetect one");
    service::redetect(root, None, &rec.notify())
        .await
        .expect("redetect all");
    service::scan(root, &rec.notify()).await.expect("scan");
    service::remove(root, MISSING, &rec.notify())
        .await
        .expect("remove");

    let events = rec.take();
    assert_eq!(events.len(), 7, "{events:?}");
    assert_eq!((events[0].name.as_str(), events[0].new_tools), (MISSING, 1));
    assert_eq!(events[4].name, CATALOG_ALL);
    assert_eq!(events[5].name, CATALOG_ALL);
    assert_eq!(
        (events[6].name.as_str(), events[6].removed_tools),
        (MISSING, 1)
    );
}

#[tokio::test]
async fn failed_writes_do_not_broadcast_or_touch_the_file() {
    let dir = tempfile::tempdir().expect("tempdir");
    let root = dir.path();
    let rec = Recorder::default();
    let mut bad = input("bad name");
    assert!(service::add(root, bad.clone(), &rec.notify())
        .await
        .is_err());
    bad.name = MISSING.to_owned();
    bad.secret_env_names = Some(vec!["lower_case".to_owned()]);
    assert!(service::add(root, bad, &rec.notify()).await.is_err());
    let missing = service::set_enabled(root, "nope", true, &rec.notify()).await;
    assert_eq!(
        missing.expect_err("missing").code,
        Some(LOCAL_CLI_NOT_FOUND)
    );
    let missing = service::redetect(root, Some("nope"), &rec.notify()).await;
    assert_eq!(
        missing.expect_err("missing").code,
        Some(LOCAL_CLI_NOT_FOUND)
    );
    assert!(service::remove(root, "nope", &rec.notify()).await.is_err());
    assert!(rec.take().is_empty());
    assert!(!store::file_path(root).exists());

    let mut both = input(MISSING);
    both.path = Some(
        if cfg!(windows) {
            "C:\\bin\\x.exe"
        } else {
            "/bin/x"
        }
        .to_owned(),
    );
    both.npx_spec = Some("cowsay@1.6.0".to_owned());
    assert!(service::add(root, both, &rec.notify()).await.is_err());
    let mut loose = input(MISSING);
    loose.npx_spec = Some("cowsay@latest".to_owned());
    assert!(service::add(root, loose, &rec.notify()).await.is_err());
    assert!(rec.take().is_empty());

    service::add(root, input(MISSING), &rec.notify())
        .await
        .expect("add");
    assert!(
        service::add(root, input(MISSING), &rec.notify())
            .await
            .is_err(),
        "duplicate"
    );
    assert_eq!(rec.take().len(), 1);
}

#[tokio::test]
async fn add_with_enabled_false_writes_a_disabled_entry() {
    let dir = tempfile::tempdir().expect("tempdir");
    let rec = Recorder::default();
    service::add_with_enabled(dir.path(), input(MISSING), false, &rec.notify())
        .await
        .expect("add");
    let raw = std::fs::read_to_string(store::file_path(dir.path())).expect("read");
    assert!(raw.contains("\"enabled\": false"), "{raw}");
    assert!(!service::list(dir.path()).expect("list")[0].enabled);
    assert_eq!(rec.take().len(), 1);
}

#[test]
fn registry_file_is_a_registered_storage_domain() {
    let location = format!("<user_root>/{}", super::constants::CLI_TOOLS_FILE_NAME);
    let domain = crate::storage::domains::STORAGE_DOMAINS
        .iter()
        .find(|domain| domain.id == "user.cli_tools")
        .expect("user.cli_tools registered");
    assert_eq!(domain.location, location);
}

#[tokio::test]
async fn registry_keeps_secret_env_names_only() {
    let dir = tempfile::tempdir().expect("tempdir");
    let rec = Recorder::default();
    service::add(dir.path(), input(MISSING), &rec.notify())
        .await
        .expect("add");
    let raw = std::fs::read_to_string(store::file_path(dir.path())).expect("read");
    assert!(raw.contains("\"secretEnvNames\""));
    assert!(raw.contains("GH_TOKEN"));
    assert!(raw.contains("\"not_found\""));
    let reloaded = service::list(dir.path()).expect("list");
    assert_eq!(reloaded[0].secret_env_names, vec!["GH_TOKEN".to_owned()]);
}
