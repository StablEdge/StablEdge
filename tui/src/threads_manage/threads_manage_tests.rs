//! 对话管理：字面值钉死、参数拆分、确认卡的取值和按键、没连接时确认删除 / 分叉怎么收场。

use std::sync::mpsc;

use crossterm::event::{KeyCode, KeyEvent, KeyModifiers};
use serde_json::json;

use super::card::{card_key, CardKey};
use super::*;
use crate::app::{App, Overlay, Screen, ThreadRef};
use crate::bridge::Fallback;
use crate::msg::RemoteError;
use crate::protocol::threads_manage::{codes, methods};
use crate::theme::{Depth, GlyphSet, RenderProfile, Theme};
use crate::transcript::Block;

const THEME: Theme = Theme {
    depth: Depth::True,
    light: false,
    glyph_set: GlyphSet::Full,
    profile: RenderProfile {
        legacy: false,
        reduce_motion: true,
        wide_ambiguous: false,
    },
};

fn key(code: KeyCode) -> KeyEvent {
    KeyEvent::new(code, KeyModifiers::NONE)
}

fn confirm_error(thread: serde_json::Value) -> RemoteError {
    RemoteError {
        code: codes::CONFIRM_REQUIRED.to_owned(),
        message: "sure?".to_owned(),
        extra: Box::new(json!({ "code": codes::CONFIRM_REQUIRED, "thread": thread })),
        ..RemoteError::default()
    }
}

/// 宿主 `tui_bridge/protocol_threads_manage.rs` 逐字照抄这些串，那边有同样的单测。
#[test]
fn literals_are_pinned() {
    assert_eq!(methods::THREADS_RENAME, "threads.rename");
    assert_eq!(methods::THREADS_DELETE, "threads.delete");
    assert_eq!(methods::THREADS_EXPORT, "threads.export");
    assert_eq!(methods::THREADS_FORK, "threads.fork");
    assert_eq!(capabilities::RENAME, "threads.rename");
    assert_eq!(capabilities::DELETE, "threads.delete");
    assert_eq!(capabilities::EXPORT, "threads.export");
    assert_eq!(capabilities::FORK, "threads.fork");
    assert_eq!(
        codes::CONFIRM_REQUIRED,
        "TUI_BRIDGE_MANAGE_CONFIRM_REQUIRED"
    );
    assert_eq!(codes::EXPORT_FAILED, "TUI_BRIDGE_EXPORT_FAILED");
    assert_eq!(codes::FORK_REFUSED, "TUI_BRIDGE_FORK_REFUSED");
    assert_eq!(crate::protocol::threads_manage::PARAM_WORKTREE, "worktree");
    assert_eq!(crate::protocol::threads_manage::FIELD_FORK, "fork");
}

/// 能力只认明确列出的：没报清单的老宿主没有这些方法。
#[test]
fn capabilities_must_be_listed() {
    let old = HostInfo::parse(&json!({}));
    let new = HostInfo::parse(&json!({"host": {"capabilities": ["threads.delete"]}}));
    assert!(!old.lists(capabilities::DELETE));
    assert!(new.lists(capabilities::DELETE));
    assert!(!new.lists(capabilities::RENAME));
    assert!(!new.lists(capabilities::FORK));
    let forking = HostInfo::parse(&json!({"host": {"capabilities": ["threads.fork"]}}));
    assert!(forking.lists(capabilities::FORK));
}

#[test]
fn commands_are_in_the_table_and_found_even_when_hidden() {
    for name in [RENAME_COMMAND, DELETE_COMMAND, EXPORT_COMMAND, FORK_COMMAND] {
        assert!(is_command(name));
        assert!(command_visible(name).is_some());
        assert!(crate::commands::COMMANDS.iter().any(|c| c.name == name));
        // 看不见也认：交给 `manage_thread` 提示升级。
        assert_eq!(crate::commands::find(name).map(|c| c.name), Some(name));
    }
    assert!(!is_command("threads"));
    assert_eq!(command_visible("threads"), None);
}

#[test]
fn split_target_takes_listed_numbers_and_ids_only() {
    assert_eq!(split_target("", 3), (Pick::Current, ""));
    assert_eq!(split_target("2", 3), (Pick::Listed(1), ""));
    assert_eq!(
        split_target("2  /tmp/out", 3),
        (Pick::Listed(1), "/tmp/out")
    );
    // 超出列表的数字不算序号，整段原样留下。
    assert_eq!(split_target("9", 3), (Pick::Current, "9"));
    assert_eq!(split_target("thread-ab c", 0), (Pick::Id("thread-ab"), "c"));
    assert_eq!(
        split_target("/tmp/out dir", 3),
        (Pick::Current, "/tmp/out dir")
    );
}

#[test]
fn rename_with_one_word_renames_the_current_thread() {
    assert_eq!(rename_args("2", 3), (Pick::Current, "2"));
    assert_eq!(rename_args("2 New name", 3), (Pick::Listed(1), "New name"));
    assert_eq!(
        rename_args("thread-x Title", 0),
        (Pick::Id("thread-x"), "Title")
    );
    assert_eq!(
        rename_args("Plain title", 3),
        (Pick::Current, "Plain title")
    );
    assert_eq!(rename_args("", 3), (Pick::Current, ""));
}

#[test]
fn card_comes_only_from_the_confirm_code() {
    let error = confirm_error(json!({
        "id": "thread-1",
        "title": "Plan",
        "msg_count": 12,
        "updated_at": 1_700_000_000_000_i64,
        "busy": true,
    }));
    let card = ManageCard::from_error(&error, "thread-other").expect("card");
    assert_eq!(card.kind, CardKind::Delete);
    assert_eq!(card.id, "thread-1");
    assert_eq!(card.title, "Plan");
    assert_eq!(card.msg_count, 12);
    assert!(card.busy);
    assert_eq!(card.prompt, "sure?");
    // 概要缺字段：按调用方的 id、空标题补。
    let bare = ManageCard::from_error(&confirm_error(json!(null)), "thread-2").expect("card");
    assert_eq!(bare.id, "thread-2");
    assert_eq!(
        (bare.title.as_str(), bare.msg_count, bare.busy),
        ("", 0, false)
    );
    let other = RemoteError {
        code: "TUI_BRIDGE_NOT_FOUND".to_owned(),
        ..RemoteError::default()
    };
    assert!(ManageCard::from_error(&other, "thread-1").is_none());
    assert!(ManageCard::fork_from_error(&other, "thread-1").is_none());
}

#[test]
fn only_y_or_enter_confirms() {
    let card_key = |code| card_key(CardKind::Delete, &key(code));
    assert_eq!(card_key(KeyCode::Char('y')), CardKey::Confirm);
    assert_eq!(card_key(KeyCode::Char('Y')), CardKey::Confirm);
    assert_eq!(card_key(KeyCode::Enter), CardKey::Confirm);
    assert_eq!(card_key(KeyCode::Char('n')), CardKey::Cancel);
    assert_eq!(card_key(KeyCode::Esc), CardKey::Cancel);
    assert_eq!(card_key(KeyCode::Char('d')), CardKey::Keep);
    assert_eq!(card_key(KeyCode::Char(' ')), CardKey::Keep);
    // 删除卡没有 W。
    assert_eq!(card_key(KeyCode::Char('w')), CardKey::Keep);
}

fn fork_confirm(worktree_available: Option<bool>) -> RemoteError {
    let mut error = confirm_error(json!({"id": "thread-1", "title": "Plan", "busy": true}));
    if let Some(available) = worktree_available {
        error.extra["fork"] = json!({ "worktree_available": available });
    }
    error
}

/// 分叉卡：`fork.worktree_available` 决定有没有 W；缺字段按没有。
#[test]
fn fork_card_offers_worktree_only_when_the_host_says_so() {
    let project = ManageCard::fork_from_error(&fork_confirm(Some(true)), "thread-x").expect("card");
    assert_eq!(
        project.kind,
        CardKind::Fork {
            worktree_available: true
        }
    );
    assert_eq!((project.id.as_str(), project.busy), ("thread-1", true));
    assert_eq!(project.title_key(), "tui:threads.fork.title");
    assert!(project.keys().iter().any(|(k, _)| *k == "W"));
    for missing in [Some(false), None] {
        let plain = ManageCard::fork_from_error(&fork_confirm(missing), "thread-1").expect("card");
        assert_eq!(
            plain.kind,
            CardKind::Fork {
                worktree_available: false
            }
        );
        assert!(!plain.keys().iter().any(|(k, _)| *k == "W"));
    }
    let delete = ManageCard::from_error(&fork_confirm(Some(true)), "thread-1").expect("card");
    assert!(!delete.keys().iter().any(|(k, _)| *k == "W"));
}

#[test]
fn w_forks_into_a_worktree_only_on_a_project_fork_card() {
    let project = CardKind::Fork {
        worktree_available: true,
    };
    let plain = CardKind::Fork {
        worktree_available: false,
    };
    for code in [KeyCode::Char('w'), KeyCode::Char('W')] {
        assert_eq!(card_key(project, &key(code)), CardKey::ConfirmWorktree);
        assert_eq!(card_key(plain, &key(code)), CardKey::Keep);
    }
    assert_eq!(card_key(project, &key(KeyCode::Enter)), CardKey::Confirm);
    assert_eq!(card_key(plain, &key(KeyCode::Esc)), CardKey::Cancel);
}

fn app_with_card() -> (App, Box<ManageCard>) {
    let mut app = App::new(None, THEME, mpsc::channel(), Fallback::Fail);
    app.screen = Screen::Chat;
    app.thread = Some(ThreadRef {
        id: "thread-1".to_owned(),
        title: "Plan".to_owned(),
        workspace: None,
    });
    let error = confirm_error(json!({"id": "thread-1", "title": "Plan"}));
    let card = ManageCard::from_error(&error, "thread-1").expect("card");
    (app, Box::new(card))
}

fn app_with_fork_card() -> (App, Box<ManageCard>) {
    let (app, _) = app_with_card();
    let card = ManageCard::fork_from_error(&fork_confirm(Some(true)), "thread-1").expect("card");
    (app, Box::new(card))
}

#[test]
fn other_keys_keep_the_card_and_cancel_closes_it() {
    let (mut app, card) = app_with_card();
    app.manage_card_key(card.clone(), key(KeyCode::Char('x')));
    assert!(matches!(app.overlay, Some(Overlay::ThreadsManage(_))));
    app.overlay = None;
    app.manage_card_key(card, key(KeyCode::Esc));
    assert!(app.overlay.is_none());
    assert!(app.thread.is_some());
}

#[test]
fn fork_card_keeps_on_other_keys_and_cancel_only_flashes() {
    let (mut app, card) = app_with_fork_card();
    app.manage_card_key(card.clone(), key(KeyCode::Char('x')));
    assert!(matches!(app.overlay, Some(Overlay::ThreadsManage(_))));
    app.overlay = None;
    app.manage_card_key(card, key(KeyCode::Char('n')));
    assert!(app.overlay.is_none());
    assert!(app.flash.is_some());
    assert!(app.transcript.blocks.is_empty());
    assert_eq!(app.thread.as_ref().map(|t| t.id.as_str()), Some("thread-1"));
}

/// 没连接：确认分叉（普通或工作树）拿到失败，报错，当前对话不动、不清屏。
#[test]
fn failed_fork_reports_and_stays_on_the_current_thread() {
    for code in [KeyCode::Enter, KeyCode::Char('w')] {
        let (mut app, card) = app_with_fork_card();
        app.notice("kept");
        app.manage_card_key(card, key(code));
        assert!(app.overlay.is_none());
        assert_eq!(app.thread.as_ref().map(|t| t.id.as_str()), Some("thread-1"));
        assert!(matches!(
            app.transcript.blocks.last(),
            Some(Block::Error { .. })
        ));
        assert!(matches!(
            app.transcript.blocks.first(),
            Some(Block::Notice(_))
        ));
    }
}

/// 没连接：确认删除拿到失败，当前对话放回去、报错，不清屏。
#[test]
fn failed_delete_gives_the_current_thread_back() {
    let (mut app, card) = app_with_card();
    app.notice("kept");
    app.manage_card_key(card, key(KeyCode::Char('y')));
    assert_eq!(app.thread.as_ref().map(|t| t.id.as_str()), Some("thread-1"));
    assert!(app.overlay.is_none());
    assert!(matches!(
        app.transcript.blocks.last(),
        Some(Block::Error { .. })
    ));
    assert!(matches!(
        app.transcript.blocks.first(),
        Some(Block::Notice(_))
    ));
}

/// 本连接正在当前对话上跑一轮：不删，卡也不留。
#[test]
fn own_running_turn_blocks_deleting_the_current_thread() {
    let (mut app, card) = app_with_card();
    app.turn = Some(crate::app::Turn::new(
        "s1".to_owned(),
        crate::mode::Mode::ALL[0],
    ));
    app.manage_card_key(card, key(KeyCode::Enter));
    assert!(app.thread.is_some());
    assert!(app.transcript.blocks.is_empty());
    assert!(app.flash.is_some());
}
