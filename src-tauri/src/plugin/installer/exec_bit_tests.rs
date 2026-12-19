//! Linux 上装完的 Worker 包目录里，该有执行位的文件都有：走真安装路径（打包 → 安装），测试自己
//! 不 chmod。只在 Linux 上编（挂在 `exec_entries.rs` 下面）。
//!
//! 包里每个文件的权限都是打包时写死的 0644（`plugin/pack` 的 `ZIP_UNIX_FILE_MODE`），解包又不看
//! 它，所以落盘的权限位跟 umask 有关（022 是 0644、002 是 0664）。因此这里不写死 0755，只钉
//! 「执行位正好补在有读权的那几档上」：装完看到执行位，就说明是安装这一步补的。

use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::Path;

use super::super::registry_tx_tests::install;
use crate::plugin::layout;
use crate::plugin::pack::PluginPackService;

const PLUGIN_ID: &str = "com.example.exec-bit";
const VERSION: &str = "1.0.0";
const PUBLISHER: &str = "Exec Bit Test";
/// 清单里按可执行文件启动的入口：没有扩展名，内容是脚本，不是 ELF。
const ENTRY: &str = "payload/worker/worker";
/// 包里的原生程序：没人点名，靠 ELF 文件头认出来。
const NATIVE: &str = "payload/worker/native";
/// 不该被加执行位的普通文件。
const HELPER: &str = "payload/worker/helper.py";
/// 开头是 ELF 文件头（这里只看权限位，不执行它）。
const ELF: &[u8] = b"\x7fELF\x02\x01\x01\x00not really an elf";

fn write(source: &Path, relative: &str, body: &[u8]) {
    let path = source.join(relative);
    fs::create_dir_all(path.parent().expect("parent")).expect("dir");
    fs::write(path, body).expect("write");
}

/// 权限位，不带文件类型那几位。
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

#[test]
fn an_installed_package_has_the_exec_bit_on_declared_entries_and_elf_files() {
    let source = tempfile::tempdir().expect("source");
    write(source.path(), ENTRY, b"#!/bin/sh\nexit 0\n");
    write(source.path(), NATIVE, ELF);
    write(source.path(), HELPER, b"print(1)\n");
    let manifest = serde_json::json!({
        "schema_version": 3,
        "plugin_id": PLUGIN_ID,
        "name": "Exec Bit",
        "version": VERSION,
        "minimum_app_version": "0.3.8",
        // 清单要求至少有一处贡献；这里用一个不带入口的静态顶部栏项，和 Worker 无关。
        "contributions": {
            "topbar_items": [{ "id": "probe", "side": "right", "label": "Probe" }]
        },
        "workers": [{
            "id": "main",
            "entrypoint": ENTRY,
            "protocol_version": "2.0",
            "isolation": "sandboxed_plugin",
            "activation": "on_demand",
            "resource_limits": { "memory_mb": 128, "cpu_percent": 10, "max_inflight": 1 }
        }],
        "platforms": ["linux-x86_64"],
        "files": {},
        "publisher": PUBLISHER
    });
    write(
        source.path(),
        layout::MANIFEST_FILE,
        &serde_json::to_vec_pretty(&manifest).expect("manifest json"),
    );
    let bytes = PluginPackService
        .build_unsigned(source.path())
        .expect("unsigned pack");

    let root = tempfile::tempdir().expect("root");
    install(root.path(), &bytes, false).expect("install");

    let package = layout::package_version_dir(&root.path().join("plugins"), PLUGIN_ID, VERSION)
        .expect("package dir");
    // 点名的入口和 ELF 文件都拿到了执行位；别的文件一个执行位都没有。
    assert_exec_where_readable(&package.join(ENTRY));
    assert_exec_where_readable(&package.join(NATIVE));
    assert_no_exec(&package.join(HELPER));
    assert_no_exec(&package.join(layout::MANIFEST_FILE));
}
