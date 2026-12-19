//! `worker_exec` 的用例：只在 Linux 上编（见 `security/mod.rs`）。
//!
//! 这里只看权限位，不真的执行文件；「包目录下的原生程序在沙箱里起得来」在验收样本里证
//! （`docs/Linux沙箱已验证系统.md`）。

use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::Path;

use super::worker_exec::ensure_executable;

/// 开头是 ELF 文件头，后面接什么都不重要（只看开头四个字节）。
const ELF: &[u8] = b"\x7fELF\x02\x01\x01\x00not really an elf";

fn write(path: &Path, body: &[u8], mode: u32) {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).expect("dir");
    }
    fs::write(path, body).expect("write");
    fs::set_permissions(path, fs::Permissions::from_mode(mode)).expect("chmod");
}

/// 权限位，不带文件类型那几位。
fn mode_of(path: &Path) -> u32 {
    fs::metadata(path).expect("metadata").permissions().mode() & 0o7777
}

#[test]
fn elf_files_get_the_exec_bit_in_every_class_that_can_read_them() {
    let temp = tempfile::tempdir().expect("tempdir");
    let root = temp.path();
    write(&root.join("top"), ELF, 0o644);
    write(&root.join("nested/deep/tool"), ELF, 0o640);
    write(&root.join("owner-and-other"), ELF, 0o604);
    write(&root.join("already"), ELF, 0o755);

    ensure_executable(root, &[]).expect("补执行位");

    assert_eq!(mode_of(&root.join("top")), 0o755);
    assert_eq!(mode_of(&root.join("nested/deep/tool")), 0o750);
    // 组没有读权，就不给组执行位。
    assert_eq!(mode_of(&root.join("owner-and-other")), 0o705);
    assert_eq!(mode_of(&root.join("already")), 0o755);
}

#[test]
fn files_that_are_not_elf_keep_their_mode() {
    let temp = tempfile::tempdir().expect("tempdir");
    let root = temp.path();
    write(&root.join("index.html"), b"<html></html>", 0o644);
    write(&root.join("main.py"), b"print(1)", 0o644);
    // 正好四个字节、就是文件头本身：算 ELF。
    write(&root.join("four-bytes"), b"\x7fELF", 0o644);
    // 差一个字节、头不对：不算。
    write(&root.join("almost"), b"\x7fELx", 0o644);
    write(&root.join("empty"), b"", 0o644);
    std::os::unix::fs::symlink(root.join("four-bytes"), root.join("link")).expect("symlink");
    fs::create_dir(root.join("dir")).expect("dir");
    fs::set_permissions(root.join("dir"), fs::Permissions::from_mode(0o700)).expect("chmod dir");

    ensure_executable(root, &[]).expect("补执行位");

    assert_eq!(mode_of(&root.join("index.html")), 0o644);
    assert_eq!(mode_of(&root.join("main.py")), 0o644);
    assert_eq!(mode_of(&root.join("four-bytes")), 0o755);
    assert_eq!(mode_of(&root.join("almost")), 0o644);
    assert_eq!(mode_of(&root.join("empty")), 0o644);
    // 目录不动，符号链接也不动（不跟着它去改、也不把它换成别的）。
    assert_eq!(mode_of(&root.join("dir")), 0o700);
    let link = fs::symlink_metadata(root.join("link")).expect("link metadata");
    assert!(link.file_type().is_symlink());
}

#[test]
fn a_declared_entry_gets_the_exec_bit_even_when_it_is_not_elf() {
    let temp = tempfile::tempdir().expect("tempdir");
    let root = temp.path();
    write(
        &root.join("payload/worker/tool"),
        b"#!/bin/sh\nexit 0\n",
        0o644,
    );
    write(&root.join("payload/worker/helper.py"), b"print(1)", 0o644);

    // 点名的入口不是 ELF 也加；点名了但包里没有的跳过，不算失败。
    ensure_executable(root, &["payload/worker/tool", "payload/worker/missing"]).expect("补执行位");

    assert_eq!(mode_of(&root.join("payload/worker/tool")), 0o755);
    // 没点名的脚本不加。
    assert_eq!(mode_of(&root.join("payload/worker/helper.py")), 0o644);

    // 越出包目录的入口不接受。
    for entry in ["../outside", "/etc/passwd"] {
        let error = ensure_executable(root, &[entry]).expect_err("越出包目录要报错");
        assert_eq!(error.kind(), std::io::ErrorKind::InvalidInput);
    }
}
