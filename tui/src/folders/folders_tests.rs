//! 分组：字面值钉死、能力位、参数拆分、快照解析、`/threads` 分段、删除要说两次。

use serde_json::json;

use super::model::{self, Folder, Listed, Snapshot};
use super::sections::{sections, workspaces_of, Head, Section};
use super::*;
use crate::protocol::folders::{events, fields, methods, MAX_FOLDERS_PER_PROJECT};

/// 宿主 `tui_bridge/protocol_folders.rs` 逐字照抄这些串，那边有同样的单测。
#[test]
fn literals_are_pinned() {
    assert_eq!(methods::FOLDERS_LIST, "folders.list");
    assert_eq!(methods::FOLDERS_CREATE, "folders.create");
    assert_eq!(methods::FOLDERS_UPDATE, "folders.update");
    assert_eq!(methods::FOLDERS_DELETE, "folders.delete");
    assert_eq!(methods::CONVERSATION_MOVE, "conversation.move");
    assert_eq!(events::FOLDERS_CHANGED, "folders_changed");
    assert_eq!(capabilities::MANAGE, "folders.manage");
    assert_eq!(fields::WORKSPACE_ID, "workspace_id");
    assert_eq!(fields::FOLDER_ID, "folder_id");
    assert_eq!(fields::THREAD_ID, "thread_id");
    assert_eq!(fields::FOLDERS, "folders");
    assert_eq!(fields::ASSIGNMENTS, "assignments");
    assert_eq!(fields::FOLDER, "folder");
    assert_eq!(MAX_FOLDERS_PER_PROJECT, 30);
}

#[test]
fn capability_must_be_listed() {
    let old = HostInfo::parse(&json!({}));
    let new = HostInfo::parse(&json!({"host": {"capabilities": ["folders.manage"]}}));
    assert!(!old.lists(capabilities::MANAGE));
    assert!(new.lists(capabilities::MANAGE));
}

#[test]
fn command_is_in_the_table_with_an_alias() {
    assert!(crate::commands::COMMANDS.iter().any(|c| c.name == COMMAND));
    assert!(command_visible(COMMAND).is_some());
    assert_eq!(command_visible("threads"), None);
    assert!(GROUP.aliases.contains(&(COMMAND, ALIAS_KEY)));
}

#[test]
fn list_and_new_take_an_optional_project() {
    assert_eq!(parse("", 0), Sub::List(None));
    assert_eq!(parse("  @work ", 0), Sub::List(Some("work")));
    assert_eq!(parse("@work extra", 0), Sub::Usage(usage_keys::USAGE));
    assert_eq!(parse("@", 0), Sub::Usage(usage_keys::USAGE));
    assert_eq!(
        parse("new 设计 稿", 0),
        Sub::New {
            project: None,
            name: "设计 稿"
        }
    );
    assert_eq!(
        parse("new @work 周报", 0),
        Sub::New {
            project: Some("work"),
            name: "周报"
        }
    );
    assert_eq!(parse("new", 0), Sub::Usage(usage_keys::CREATE));
    assert_eq!(parse("new @work", 0), Sub::Usage(usage_keys::CREATE));
    assert_eq!(parse("frobnicate", 0), Sub::Usage(usage_keys::USAGE));
}

#[test]
fn folder_commands_need_a_number_from_one() {
    assert_eq!(
        parse("rename 2 新 名字", 0),
        Sub::Rename {
            index: 2,
            name: "新 名字"
        }
    );
    assert_eq!(parse("rename 2", 0), Sub::Usage(usage_keys::RENAME));
    assert_eq!(parse("rename 0 x", 0), Sub::Usage(usage_keys::RENAME));
    assert_eq!(parse("rename x y", 0), Sub::Usage(usage_keys::RENAME));
    assert_eq!(
        parse("pin 1", 0),
        Sub::Pin {
            index: 1,
            pinned: true
        }
    );
    assert_eq!(
        parse("unpin 3", 0),
        Sub::Pin {
            index: 3,
            pinned: false
        }
    );
    assert_eq!(parse("pin", 0), Sub::Usage(usage_keys::USAGE));
    assert_eq!(parse("delete 4", 0), Sub::Delete(4));
    assert_eq!(parse("delete 0", 0), Sub::Usage(usage_keys::USAGE));
    assert_eq!(parse("delete 1 2", 0), Sub::Usage(usage_keys::USAGE));
}

#[test]
fn move_picks_a_thread_then_a_folder() {
    let current = |folder| Sub::Move {
        thread: Pick::Current,
        folder,
    };
    // 只有一个词：它是分组（0 是根层），对话是当前这条——哪怕这个数也在 `/threads` 序号范围里。
    assert_eq!(parse("move 2", 5), current(2));
    assert_eq!(parse("move 0", 5), current(ROOT_INDEX));
    assert_eq!(
        parse("move 3 1", 5),
        Sub::Move {
            thread: Pick::Listed(2),
            folder: 1
        }
    );
    assert_eq!(
        parse("move thread-abc 0", 0),
        Sub::Move {
            thread: Pick::Id("thread-abc"),
            folder: 0
        }
    );
    // 第一个词不在序号范围里：整段当分组序号，拆不出来就提示用法。
    assert_eq!(parse("move 9 1", 5), Sub::Usage(usage_keys::MOVE));
    assert_eq!(parse("move", 5), Sub::Usage(usage_keys::MOVE));
    assert_eq!(parse("move x", 5), Sub::Usage(usage_keys::MOVE));
}

fn snapshot() -> Snapshot {
    Snapshot::parse(&json!({
        "workspace_id": "ws-a",
        "folders": [
            {"id": "f-pin", "name": "置顶组", "pinned": true, "icon": "folder", "position": 1},
            {"id": "f-b", "name": "B", "pinned": false},
            {"id": "f-empty", "name": "空组"},
        ],
        "assignments": [
            {"thread_id": "t2", "folder_id": "f-b"},
            {"thread_id": "t3", "folder_id": "f-pin"},
            {"thread_id": "t4", "folder_id": "f-b"},
        ],
    }))
}

#[test]
fn snapshot_parses_folders_in_host_order() {
    let snap = snapshot();
    assert_eq!(snap.workspace_id, "ws-a");
    assert_eq!(
        snap.folders[0],
        Folder {
            id: "f-pin".to_owned(),
            name: "置顶组".to_owned(),
            pinned: true
        }
    );
    assert!(!snap.folders[2].pinned);
    assert_eq!(snap.folder_of("t2"), Some("f-b"));
    assert_eq!(snap.folder_of("t1"), None);
    assert_eq!(snap.count("f-b"), 2);
    assert_eq!(snap.count("f-empty"), 0);
    assert_eq!(Snapshot::parse(&json!({})), Snapshot::default());
}

fn rows() -> Vec<serde_json::Value> {
    vec![
        json!({"id": "t1", "workspace_uuid": "ws-a"}),
        json!({"id": "t2", "workspace_uuid": "ws-a"}),
        json!({"id": "t5"}),
        json!({"id": "t3", "workspace_uuid": "ws-a"}),
        json!({"id": "t4", "workspace_uuid": "ws-a"}),
        json!({"id": "t6", "workspace_uuid": "ws-b"}),
    ]
}

#[test]
fn threads_are_grouped_by_folder_with_ungrouped_last() {
    let rows = rows();
    assert_eq!(
        workspaces_of(&rows),
        vec!["ws-a".to_owned(), "ws-b".to_owned()]
    );
    let got = sections(&rows, &[snapshot()]);
    let folder = |name: &str, pinned| {
        Some(Head::Folder {
            name: name.to_owned(),
            pinned,
            workspace_id: "ws-a".to_owned(),
        })
    };
    assert_eq!(
        got,
        vec![
            Section {
                head: folder("置顶组", true),
                rows: vec![3]
            },
            Section {
                head: folder("B", false),
                rows: vec![1, 4]
            },
            Section {
                head: Some(Head::Ungrouped),
                rows: vec![0, 2, 5]
            },
        ]
    );
}

#[test]
fn without_folders_the_list_is_one_plain_section() {
    let rows = rows();
    let plain = vec![Section {
        head: None,
        rows: (0..rows.len()).collect(),
    }];
    assert_eq!(sections(&rows, &[]), plain);
    let empty = Snapshot {
        workspace_id: "ws-a".to_owned(),
        ..Snapshot::default()
    };
    assert_eq!(sections(&rows, &[empty]), plain);
    assert!(sections(&[], &[snapshot()]).is_empty());
}

/// 静态状态只在这一条里碰（测试并行跑）。
#[test]
fn listing_goes_stale_on_change_and_delete_needs_two_tries() {
    model::remember(Listed {
        workspace_id: "ws-a".to_owned(),
        project: "work".to_owned(),
        folders: snapshot().folders,
        stale: false,
    });
    model::on_changed(&json!({"workspace_id": "ws-other"}));
    assert!(!model::listed().unwrap().stale);
    model::on_changed(&json!({"workspace_id": "ws-a"}));
    assert!(model::listed().unwrap().stale);

    assert!(!model::confirm_delete("f-b"));
    assert!(model::confirm_delete("f-b"));
    assert!(!model::confirm_delete("f-b"));
    model::clear_pending();
    assert!(!model::confirm_delete("f-pin"));
    assert!(!model::confirm_delete("f-b"));
    assert!(model::confirm_delete("f-b"));
}
