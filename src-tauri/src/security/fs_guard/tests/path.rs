use super::*;

#[test]
fn path_starts_with_strips_unc_prefix_for_windows_compatibility() {
    // Behavioural test: a path with the verbatim `\\?\` prefix on Windows
    // (or a normal absolute path elsewhere) should still match its
    // un-prefixed counterpart. We can only verify the API on the current
    // OS, but the logic is the same.
    let base = PathBuf::from(if cfg!(windows) { "C:\\" } else { "/" });
    let child = base.join("foo");
    assert!(FileSecurityGuard::path_starts_with(&child, &base));
}

#[test]
fn contains_private_data_reference_detects_reserved_names() {
    assert!(FileSecurityGuard::contains_private_data_reference(
        "Get-ChildItem .stabledge"
    ));
    assert!(FileSecurityGuard::contains_private_data_reference(
        "type C:\\workspace\\.SD"
    ));
    assert!(FileSecurityGuard::contains_private_data_reference(
        "type 'D:\\ws\\.stabledge\\cache\\a.txt'"
    ));
    assert!(!FileSecurityGuard::contains_private_data_reference(
        "Get-ChildItem src"
    ));
}

/// 内部开发版的私有目录 / 项目标记在本形态同样是私有段：读写与命令引用一律拒绝；
/// 只读放行仍只认本形态的 terminal 日志子树。
#[test]
fn internal_flavor_private_names_are_private_too() {
    let base = Path::new(r"C:\ws");
    for name in [".stabledge-internal", ".sd-internal"] {
        let inside = base.join(name).join("x.txt");
        assert!(FileSecurityGuard::path_has_private_data_component(&inside));
        assert!(FileSecurityGuard::is_private_for_read(&inside));
        assert!(FileSecurityGuard::contains_private_data_reference(
            &format!("type {}", inside.display())
        ));
    }
    // 另一形态的同名日志子树不放行。本形态的日志在 LOG_DIR_COMPONENTS[0] 下，按它推出
    // 「另一个」，合到内部版（日志在 .stabledge-internal 下）后用例照样成立。
    let own_logs = crate::terminal::constants::LOG_DIR_COMPONENTS;
    let other_dir = [".stabledge", ".stabledge-internal"]
        .into_iter()
        .find(|name| *name != own_logs[0])
        .unwrap();
    let other_log = std::iter::once(other_dir)
        .chain(own_logs[1..].iter().copied())
        .fold(base.to_path_buf(), |dir, seg| dir.join(seg))
        .join("a.txt");
    assert!(FileSecurityGuard::is_private_for_read(&other_log));
    assert!(!FileSecurityGuard::is_agent_readable_log_path(&other_log));

    let own_log = own_logs
        .iter()
        .fold(base.to_path_buf(), |dir, seg| dir.join(seg))
        .join("a.txt");
    assert!(!FileSecurityGuard::is_private_for_read(&own_log));
    assert!(FileSecurityGuard::is_agent_readable_log_path(&own_log));
    assert!(!FileSecurityGuard::contains_private_data_reference(
        "cd my.stabledge-internals"
    ));
}

/// 回归：私有数据引用检查曾用裸子串匹配，把官方插件 ID 命名空间
/// `com.stabledge.*` 全部误伤——Agent 无法用 shell 创建 / 检查插件源码
/// 目录（`New-Item` / `Test-Path` 一律 400）。匹配必须限定在路径段边界。
#[test]
fn contains_private_data_reference_ignores_plugin_id_namespace() {
    assert!(!FileSecurityGuard::contains_private_data_reference(
        "new-item -itemtype directory 'com.stabledge.perf-monitor\\payload\\ui'"
    ));
    assert!(!FileSecurityGuard::contains_private_data_reference(
        "test-path -literalpath 'com.stabledge.perf-monitor\\plugin.json'"
    ));
    assert!(!FileSecurityGuard::contains_private_data_reference(
        "python extract.py com.stabledge.index-tts-0.2.2.seplugin"
    ));
    // 扩展名恰为 .sd / 前缀相似的文件名也不该命中。
    assert!(!FileSecurityGuard::contains_private_data_reference(
        "cat notes.sd.bak file.sdk"
    ));
    // 通用能力：第三方厂商命名空间同样不受影响，不针对任何特定插件。
    assert!(!FileSecurityGuard::contains_private_data_reference(
        "new-item -itemtype directory 'org.example.sd-card-reader\\payload'"
    ));
    assert!(!FileSecurityGuard::contains_private_data_reference(
        "python pack.py com.vendor.stabledge-bridge"
    ));
}

/// 升级前的 Skill 运行快照缓存（Q-87）在 `<user_root>/.stabledge/skill-snapshots`：升级清理
/// 删除之前，即便 user_root 本身可访问，私有目录段也让 Agent 读、写、命令引用一律被拒。
/// Q-94 起的新位置由产品目录保护拦截，见 `storage::data_root` 的测试。
#[test]
fn skill_snapshot_cache_root_is_private_for_agent_tools() {
    let tmp = tempdir().expect("tempdir");
    let user_root = tmp.path();
    let kb = user_root.join("kb");
    let conv = user_root.join("conversations");
    let snapshot = user_root
        .join(super::super::PRIVATE_DATA_DIR)
        .join("skill-snapshots")
        .join("0123456789abcdef0123456789abcdef");
    std::fs::create_dir_all(snapshot.join("scripts")).unwrap();
    std::fs::create_dir_all(&kb).unwrap();
    std::fs::write(snapshot.join("scripts").join("run.py"), "print(1)").unwrap();
    let guard = make_restricted_guard(user_root, &kb, &conv);
    let script = snapshot.join("scripts").join("run.py");

    let read = guard
        .validate_path(script.to_str().unwrap())
        .expect_err("snapshot cache must not be readable by agent tools");
    assert!(matches!(read, SecurityError::PathTraversal(_)));
    assert!(guard
        .validate_write_target(script.to_str().unwrap(), None)
        .is_err());
    assert!(guard
        .validate_write_target(snapshot.join("injected.py").to_str().unwrap(), None)
        .is_err());
    assert!(FileSecurityGuard::contains_private_data_reference(
        &format!("Remove-Item \"{}\"", snapshot.display())
    ));
}
