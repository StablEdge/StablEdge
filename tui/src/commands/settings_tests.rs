use serde_json::json;

use super::diag::{bundle_text, keyring_line, last_exit_lines, reply_keyring_line};
use super::status_safety::safety_lines;
use super::*;
use crate::credential_store::CredentialStore;

const KEY_PREFIX: &str = "tui:settings.";

#[test]
fn every_group_has_entries_and_all_keys_are_settings_keys() {
    let mut total = 0;
    for group in GROUPS {
        assert!(group.title.starts_with(KEY_PREFIX), "{}", group.title);
        assert!(!group.entries.is_empty(), "{}", group.title);
        for entry in group.entries {
            assert!(entry.name.starts_with(KEY_PREFIX), "{}", entry.name);
            if let How::Note(key) = entry.how {
                assert!(key.starts_with("tui:settings.how."), "{key}");
            }
            if let How::Partly(commands) = entry.how {
                assert!(commands.iter().all(|c| c.starts_with('/')), "{commands:?}");
            }
            if let How::Edit { also, note, .. } = entry.how {
                assert!(note.starts_with("tui:settings.how."), "{note}");
                assert!(also.iter().all(|c| c.starts_with('/')), "{also:?}");
            }
            total += 1;
        }
    }
    // N1–N21 加上审计表里已有的 C 类行。
    assert!(total >= 21, "only {total} entries");
}

#[test]
fn quota_and_safety_point_to_their_own_notes() {
    let note_of = |name: &str| {
        GROUPS
            .iter()
            .flat_map(|group| group.entries.iter())
            .find(|entry| entry.name == name)
            .map(|entry| match entry.how {
                How::Note(key) | How::Edit { note: key, .. } => key,
                _ => "",
            })
    };
    assert_eq!(
        note_of("tui:settings.item.quota"),
        Some("tui:settings.how.quota")
    );
    assert_eq!(
        note_of("tui:settings.item.safety"),
        Some("tui:settings.how.safety")
    );
    assert_eq!(
        note_of("tui:settings.item.diagnostics"),
        Some("tui:settings.how.diag")
    );
    assert_eq!(
        note_of("tui:settings.item.joinCompany"),
        Some("tui:settings.how.joinCompany")
    );
    // 支10b：终端里能改的两项指向各自的命令说明（N22 按 Q-270 用户已定追加）。
    assert_eq!(
        note_of("tui:settings.item.defaultTerminal"),
        Some("tui:settings.how.defaultShell")
    );
    assert_eq!(
        note_of("tui:settings.item.autostart"),
        Some("tui:settings.how.autostart")
    );
}

fn entry(name: &str) -> &'static Entry {
    GROUPS
        .iter()
        .flat_map(|group| group.entries.iter())
        .find(|entry| entry.name == name)
        .unwrap_or_else(|| panic!("no entry {name}"))
}

#[test]
fn writable_groups_point_to_settings_and_old_hosts_get_the_old_text() {
    let models = entry("tui:settings.item.roleModels");
    let open = entry_text(models, &|section| section == Section::Models);
    assert!(open.contains("/settings models"), "{open}");
    assert!(open.contains("/model"), "{open}");
    let old = entry_text(models, &|_| false);
    assert_eq!(
        old,
        t!(
            "tui:settings.entry",
            name = t(models.name),
            how = t!("tui:settings.how.partly", commands = "/model")
        )
    );
    let safety = entry("tui:settings.item.safety");
    assert!(entry_text(safety, &|_| true).contains("/settings safety"));
    assert!(!entry_text(safety, &|_| false).contains("/settings"));
    // 六个可写组都有一条指过去。
    let sections: Vec<Section> = GROUPS
        .iter()
        .flat_map(|group| group.entries.iter())
        .filter_map(|entry| match entry.how {
            How::Edit { section, .. } => Some(section),
            _ => None,
        })
        .collect();
    for section in Section::ALL {
        assert!(sections.contains(&section), "{section:?}");
    }
}

#[test]
fn browser_note_follows_the_reported_session_then_headless() {
    let caps = |value: &str| vec![(CAP_BROWSER_USER_SESSION, value.to_owned())];
    assert!(browser_note_needed(Some(&caps("unavailable")), Some(false)));
    assert!(!browser_note_needed(Some(&caps(CAP_AVAILABLE)), Some(true)));
    let other: RuntimeCaps = vec![(CAP_SCREEN_CAPTURE, CAP_AVAILABLE.to_owned())];
    assert!(browser_note_needed(Some(&other), Some(true)));
    assert!(!browser_note_needed(Some(&other), Some(false)));
    assert!(!browser_note_needed(None, None));
    assert!(browser_note_needed(None, Some(true)));
}

#[test]
fn caps_line_shows_unknown_values_as_is() {
    let caps: RuntimeCaps = vec![
        (CAP_SCREEN_CAPTURE, "future_state".to_owned()),
        (CAP_DESKTOP_NOTIFY, "no_session".to_owned()),
    ];
    let line = caps_line(&caps);
    assert!(line.contains("future_state"), "{line}");
    assert!(!line.contains("no_session"), "{line}");
}

#[test]
fn first_run_has_one_line_and_no_warning() {
    let (lines, abnormal) =
        last_exit_lines(&json!({"previous": null, "abnormal": false, "incidents": []}));
    assert_eq!(lines.len(), 1);
    assert!(!abnormal);
}

#[test]
fn abnormal_exit_lists_incident_reasons_once() {
    let reply = json!({
        "previous": {"kind": "session_end", "reason": "unclean", "at": "bad time", "version": "9.9.9"},
        "abnormal": true,
        "incidents": [
            {"reason": "brand_new", "at": "x"},
            {"reason": "brand_new", "at": "y"},
        ],
    });
    let (lines, abnormal) = last_exit_lines(&reply);
    assert!(abnormal);
    assert_eq!(lines.len(), 2);
    assert!(lines[0].contains("9.9.9") && lines[0].contains("bad time"));
    assert_eq!(lines[1].matches("brand_new").count(), 1, "{}", lines[1]);
}

#[test]
fn bundle_line_names_the_path() {
    let text = bundle_text(&json!({
        "path": "/tmp/stabledge-logs-1.zip",
        "files": ["environment.json", "manifest.json"],
        "total_bytes": 10,
        "truncated": true,
    }));
    assert!(text.contains("/tmp/stabledge-logs-1.zip"), "{text}");
}

#[test]
fn keyring_line_reports_unavailable_store_and_file_fallback() {
    let system = CredentialStore::System;
    let unavailable = keyring_line(Some("unavailable"), &system, false);
    assert_eq!(unavailable, Some((t("tui:keyring.unavailable"), true)));
    // 可用只在 /diag 里说；未探测、老宿主都不说。
    assert_eq!(keyring_line(Some("available"), &system, false), None);
    assert_eq!(
        keyring_line(Some("available"), &system, true),
        Some((t("tui:keyring.available"), false))
    );
    assert_eq!(keyring_line(Some("unknown"), &system, true), None);
    assert_eq!(keyring_line(None, &system, true), None);
    let file = CredentialStore::File {
        path: "/creds".to_owned(),
        unsaved: None,
        unlock: None,
    };
    assert_eq!(
        keyring_line(None, &file, false),
        Some((t("tui:keyring.fileFallback"), true))
    );
}

#[test]
fn reply_keyring_line_prefers_the_reply_then_the_login_state() {
    let file = CredentialStore::File {
        path: "/creds".to_owned(),
        unsaved: None,
        unlock: None,
    };
    let fresh = json!({"credential_store": {"kind": "system"}, "system_store": "available"});
    assert_eq!(reply_keyring_line(&fresh, &file, false), None);
    assert_eq!(
        reply_keyring_line(&serde_json::Value::Null, &file, false),
        Some((t("tui:keyring.fileFallback"), true))
    );
}

#[test]
fn safety_without_sidecar_says_unreadable() {
    let lines = safety_lines(&json!({
        "confirmation_enabled": null,
        "approval_timeout_seconds": null,
        "untimed_card_categories": null,
        "access_scope": {"global": "restricted", "effective": "restricted", "source": "global"},
        "terminal_logs_readable": false,
    }));
    assert_eq!(lines.len(), 3);
    assert_eq!(lines[0], t("tui:status.safety.unreadable"));
}

#[test]
fn safety_with_everything_has_four_lines() {
    let lines = safety_lines(&json!({
        "confirmation_enabled": true,
        "approval_timeout_seconds": 120,
        "untimed_card_categories": ["shell", "later_kind"],
        "access_scope": {"global": "restricted", "effective": "full", "source": "thread"},
        "terminal_logs_readable": true,
    }));
    assert_eq!(lines.len(), 4);
    assert!(lines[0].contains("120"));
    assert!(lines[1].contains("later_kind"));
}
