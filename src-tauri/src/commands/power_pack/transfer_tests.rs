//! 导入预览：原名可用时不改名，重名时依次加序号。

use super::*;
use crate::storage::db::open_user_db;
use crate::storage::db::power_pack::PACK_SOURCE_USER;
use tempfile::tempdir;

const FILE: &str = r#"{"format":"stabledge.power-pack","formatVersion":1,
    "pack":{"id":"src","name":"周报","members":[{"kind":"cli","target":"gh"}]}}"#;

fn existing(id: &str, name: &str) -> PowerPack {
    PowerPack {
        pack_id: id.to_string(),
        name: name.to_string(),
        icon: None,
        description: String::new(),
        version: 1,
        source: PACK_SOURCE_USER.to_string(),
        source_ref: None,
        is_private: false,
        pinned: false,
        created_at: 1,
        updated_at: 1,
        members: Vec::new(),
    }
}

#[test]
fn preview_keeps_a_free_name() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    let result = preview(&conn, FILE).unwrap();
    assert_eq!(result.final_name, "周报");
    assert!(!result.renamed);
    assert_eq!(result.pack.members.len(), 1);
}

#[test]
fn preview_adds_a_suffix_when_the_name_is_taken() {
    let dir = tempdir().unwrap();
    let conn = open_user_db(dir.path()).unwrap();
    save_pack(&conn, &existing("a", "周报")).unwrap();
    save_pack(&conn, &existing("b", "周报 (2)")).unwrap();
    let result = preview(&conn, FILE).unwrap();
    assert_eq!(result.final_name, "周报 (3)");
    assert!(result.renamed);
}
