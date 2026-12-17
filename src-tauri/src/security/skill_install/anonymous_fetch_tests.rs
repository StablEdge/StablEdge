//! 源码断言：Gateway 的 Skill 安装实现（本目录，含子目录）只做匿名拉取，不碰任何账号凭据。
//!
//! Agent 经 `/secure/skills/install/*` 能走到的就是本目录的 `SkillInstallService`；这里一旦能取到
//! 代码托管令牌或带鉴权头，外部正文就能诱导 Agent 用本人账号去拉私有仓库。带令牌的下载只给
//! 本人在界面里点的 Tauri 命令用（`commands/skills/thirdparty.rs` →
//! `thirdparty_github::download_with_account`），不经过本目录。

use std::fs;
use std::path::{Path, PathBuf};

/// 本目录任何源文件都不得引用的标识（区分大小写，按子串匹配，注释里出现也算）：
/// 宿主共用的取令牌口径、账号存储、API Key 存储，以及 HTTP 鉴权头常量。
const FORBIDDEN_IDENTIFIERS: &[&str] = &[
    "forge_credential",
    "AccountStore",
    "ApiKeyStore",
    "AUTHORIZATION",
];

/// 本文件要列出禁用标识本身，扫描时跳过（只跳过这一个文件名）。
const SELF_FILE_NAME: &str = "anonymous_fetch_tests.rs";

/// 被扫描的目录（相对 crate 根）。
const SCANNED_DIR: &str = "src/security/skill_install";

/// 递归收集 `dir` 下所有 `.rs` 文件（含子目录）。
fn rust_sources(dir: &Path) -> Vec<PathBuf> {
    let mut found = Vec::new();
    let entries = fs::read_dir(dir).unwrap_or_else(|e| panic!("read_dir {}: {e}", dir.display()));
    for entry in entries {
        let path = entry.expect("dir entry").path();
        if path.is_dir() {
            found.extend(rust_sources(&path));
        } else if path.extension().is_some_and(|ext| ext == "rs") {
            found.push(path);
        }
    }
    found
}

/// 违规清单：`(文件, 标识)`；跳过本文件。
fn violations(dir: &Path) -> Vec<(PathBuf, &'static str)> {
    let mut found = Vec::new();
    for path in rust_sources(dir) {
        if path.file_name().is_some_and(|name| name == SELF_FILE_NAME) {
            continue;
        }
        let source =
            fs::read_to_string(&path).unwrap_or_else(|e| panic!("read {}: {e}", path.display()));
        for ident in FORBIDDEN_IDENTIFIERS {
            if source.contains(ident) {
                found.push((path.clone(), *ident));
            }
        }
    }
    found
}

#[test]
fn skill_install_sources_never_reference_account_credentials() {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join(SCANNED_DIR);
    let sources = rust_sources(&dir);
    assert!(
        sources
            .iter()
            .any(|p| p.file_name().is_some_and(|n| n == "mod.rs")),
        "没扫到 {}/mod.rs：目录改名了就同步改 SCANNED_DIR",
        dir.display()
    );
    let found = violations(&dir);
    assert!(
        found.is_empty(),
        "Agent 能走到的 skill_install 只做匿名拉取，带令牌下载只给 Tauri 命令用；违规：{found:?}"
    );
}

/// 扫描器本身：子目录里的文件也扫到，本文件名只在自身被跳过。
#[test]
fn scanner_reaches_nested_directories() {
    let root = tempfile::tempdir().unwrap();
    let nested = root.path().join("a").join("b");
    fs::create_dir_all(&nested).unwrap();
    fs::write(root.path().join("clean.rs"), "fn ok() {}\n").unwrap();
    fs::write(nested.join("deep.rs"), "use x::ApiKeyStore;\n").unwrap();
    fs::write(nested.join("notes.txt"), "AccountStore\n").unwrap();
    let found = violations(root.path());
    assert_eq!(found.len(), 1, "{found:?}");
    assert!(found[0].0.ends_with("deep.rs"));
    assert_eq!(found[0].1, "ApiKeyStore");
    assert_eq!(rust_sources(root.path()).len(), 2);
}
