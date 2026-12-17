//! 按哈希读包内文件：一致才放行；哈希不符、超限、缺失、是目录都是 `AssetInvalid`；
//! 解析后跑出根目录是 `UnsafePath`。

use super::*;

const FILE_NAME: &str = "catalog.json";
const BYTES: &[u8] = b"{\"locale\":\"zh-CN\",\"messages\":{}}";
const LIMIT: u64 = 1024;
const ROOT_DIR: &str = "package";
const OUTSIDE_FILE: &str = "outside.json";

fn sha256(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

fn package() -> (tempfile::TempDir, PathBuf) {
    let temp = tempfile::tempdir().expect("tempdir");
    let root = temp.path().join(ROOT_DIR);
    std::fs::create_dir_all(&root).expect("root");
    std::fs::write(root.join(FILE_NAME), BYTES).expect("file");
    (temp, root)
}

#[test]
fn a_file_whose_hash_matches_is_read() {
    let (_temp, root) = package();
    let expected = sha256(BYTES).to_uppercase();
    let (path, bytes) =
        read_verified(&root, Path::new(FILE_NAME), &expected, LIMIT).expect("verified read");
    assert_eq!(bytes, BYTES);
    assert!(path.ends_with(FILE_NAME));
}

#[test]
fn drifted_oversized_missing_or_directory_targets_are_invalid() {
    let (_temp, root) = package();
    let expected = sha256(BYTES);
    let small = BYTES.len() as u64 - 1;
    let parent = root.parent().expect("parent");
    let cases = [
        read_verified(&root, Path::new(FILE_NAME), &sha256(b"other"), LIMIT),
        read_verified(&root, Path::new(FILE_NAME), &expected, small),
        read_verified(&root, Path::new(OUTSIDE_FILE), &expected, LIMIT),
        read_verified(parent, Path::new(ROOT_DIR), &expected, LIMIT),
    ];
    for result in cases {
        assert!(matches!(result, Err(PluginWorkspaceError::AssetInvalid)));
    }
}

#[test]
fn a_target_resolving_outside_the_root_is_unsafe() {
    let (temp, root) = package();
    std::fs::write(temp.path().join(OUTSIDE_FILE), BYTES).expect("outside file");
    let escape = Path::new("..").join(OUTSIDE_FILE);
    let result = read_verified(&root, &escape, &sha256(BYTES), LIMIT);
    assert!(matches!(result, Err(PluginWorkspaceError::UnsafePath)));
}
