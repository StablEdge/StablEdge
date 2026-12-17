//! Linux 上装完全局 Worker 的包目录里，该有执行位的文件都有：走真安装路径（`install`），测试自己
//! 不 chmod。只在 Linux 上编（`global_worker/installer.rs`）。
//!
//! 和插件那条真安装用例（`plugin/installer/exec_bit_tests.rs`）配成一对：两个调用点各有一条。
//! 包用不签名的（`install` 的 `allow_unsigned`），签名和执行位无关。
//!
//! zip 里每个条目记的权限是 0644，但解包不看它，所以落盘的权限位跟 umask 有关（022 是
//! 0644、002 是 0664）。因此这里不写死 0755，只钉「执行位正好补在有读权的那几档上」。

use std::fs;
use std::io::Write;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};

use sha2::{Digest, Sha256};
use zip::write::SimpleFileOptions;

use super::{install, MANIFEST_FILE};

const SERVICE_ID: &str = "example.exec-bit";
const VERSION: &str = "1.0.0";
/// 清单里 `runtime` 是 `executable` 时的入口：没有扩展名，内容是脚本，不是 ELF。
const ENTRY: &str = "worker";
/// 包里的原生程序：没人点名，靠 ELF 文件头认出来。
const NATIVE: &str = "native";
/// 不该被加执行位的普通文件。`runtime` 是 `python` 时它是入口，也不加（脚本由解释器执行）。
const HELPER: &str = "helper.py";
/// 开头是 ELF 文件头（这里只看权限位，不执行它）。
const ELF: &[u8] = b"\x7fELF\x02\x01\x01\x00not really an elf";
/// 包里每个文件在 zip 里记的权限（和 `plugin/pack` 写死的那个值一样）。
const PACKED_MODE: u32 = 0o100644;

fn mode_of(path: &Path) -> u32 {
    fs::metadata(path).expect("metadata").permissions().mode() & 0o7777
}

/// 执行位正好补在有读权的那几档上（不看 umask 给了哪几档写权）。
fn assert_exec_where_readable(path: &Path) {
    let mode = mode_of(path);
    assert_eq!(mode & 0o111, (mode & 0o444) >> 2, "mode={mode:o}");
}

/// 一个执行位都没有。
fn assert_no_exec(path: &Path) {
    let mode = mode_of(path);
    assert_eq!(mode & 0o111, 0, "mode={mode:o}");
}

/// 清单 `files` 那一段：名字 → 内容的 sha256（十六进制）。
fn hashes(entries: &[(&str, &[u8])]) -> serde_json::Value {
    let mut map = serde_json::Map::new();
    for (name, body) in entries {
        let hash = format!("{:x}", Sha256::digest(body));
        map.insert((*name).to_owned(), hash.into());
    }
    serde_json::Value::Object(map)
}

/// 打一个不签名的全局 Worker 包：三个文件加清单，`runtime` 和入口由调用方给。
fn package(runtime: &str, entrypoint: &str) -> Vec<u8> {
    let entry = b"#!/bin/sh\nexit 0\n";
    let helper = b"print(1)\n";
    let manifest = serde_json::json!({
        "schema_version": 1,
        "service_id": SERVICE_ID,
        "name": "Exec Bit",
        "version": VERSION,
        "api_version": "1.0.0",
        "protocol_version": "2.0",
        "entrypoint": entrypoint,
        "runtime": runtime,
        "singleton": false,
        "methods": ["exec.probe"],
        "permissions": [],
        "resource_limits": { "memory_mb": 128, "cpu_percent": 10, "max_concurrency": 1 },
        "platforms": ["linux-x86_64"],
        "files": hashes(&[
            (ENTRY, entry.as_slice()),
            (NATIVE, ELF),
            (HELPER, helper.as_slice())
        ]),
        "publisher": "Exec Bit Test",
        "publisher_key_id": "example-key",
        "signature": ""
    });
    let mut cursor = std::io::Cursor::new(Vec::new());
    {
        let mut writer = zip::ZipWriter::new(&mut cursor);
        let options = SimpleFileOptions::default().unix_permissions(PACKED_MODE);
        for (name, body) in [
            (MANIFEST_FILE, manifest.to_string().as_bytes()),
            (ENTRY, entry.as_slice()),
            (NATIVE, ELF),
            (HELPER, helper.as_slice()),
        ] {
            writer.start_file(name, options).expect("start_file");
            writer.write_all(body).expect("write entry");
        }
        writer.finish().expect("finish zip");
    }
    cursor.into_inner()
}

/// 装完的包目录：`<worker_root>/<service_id>/<version>`。
fn installed(worker_root: &Path) -> PathBuf {
    worker_root.join(SERVICE_ID).join(VERSION)
}

#[test]
fn an_executable_runtime_global_worker_gets_the_exec_bit_on_its_entry_and_elf_files() {
    let root = tempfile::tempdir().expect("root");
    let worker_root = root.path().join("workers");
    install(
        root.path(),
        &worker_root,
        &package("executable", ENTRY),
        None,
        true,
    )
    .expect("install");

    let dir = installed(&worker_root);
    // 点名的入口和 ELF 文件都拿到了执行位；别的文件一个执行位都没有。
    assert_exec_where_readable(&dir.join(ENTRY));
    assert_exec_where_readable(&dir.join(NATIVE));
    assert_no_exec(&dir.join(HELPER));
    assert_no_exec(&dir.join(MANIFEST_FILE));
}

#[test]
fn a_script_runtime_global_worker_leaves_its_entry_alone_and_still_fixes_elf_files() {
    let root = tempfile::tempdir().expect("root");
    let worker_root = root.path().join("workers");
    install(
        root.path(),
        &worker_root,
        &package("python", HELPER),
        None,
        true,
    )
    .expect("install");

    let dir = installed(&worker_root);
    // 入口交给解释器，不点名；包里的 ELF 文件照样补（脚本可能要调它）。
    assert_no_exec(&dir.join(HELPER));
    assert_exec_where_readable(&dir.join(NATIVE));
    // 没点名、又不是 ELF 的文件不动。
    assert_no_exec(&dir.join(ENTRY));
}
