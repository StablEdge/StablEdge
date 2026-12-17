use super::*;
use std::path::Path;

mod cleanup_hash;
mod dedup;
mod legacy;
mod upsert;
mod usage;

pub(super) fn mk_row(name: &str) -> SkillRow {
    SkillRow {
        name: name.to_string(),
        description: format!("desc of {name}"),
        enabled: true,
        source: "agent".to_string(),
        ..Default::default()
    }
}

/// 跨语言 hash 一致性：与 Python `loader.compute_dir_hash` 用同一 fixture
/// 断言同一常量——任一侧算法漂移都会让对应测试失败。fixture 见
/// `python/app/skills/test_loader.py::test_compute_dir_hash_matches_rust`。
pub(super) const FIXTURE_HASH: &str =
    "4001bfa7a19b4f54ea21bb9d4b18868c375249d132e829cdb6780ff217c63ee3";

pub(super) fn write_fixture(root: &Path) {
    std::fs::write(root.join("SKILL.md"), b"alpha").unwrap();
    std::fs::create_dir_all(root.join("nested")).unwrap();
    std::fs::write(root.join("nested").join("b.txt"), b"beta").unwrap();
}
