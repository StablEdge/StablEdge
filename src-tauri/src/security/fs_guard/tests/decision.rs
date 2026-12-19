use super::super::product::product_denial_message;
use super::*;

/// 插件创建模式只放行插件安装目录，凭据与 `user.db` 仍然拦住。
#[test]
fn plugin_creation_mode_unblocks_only_the_plugin_install_dir() {
    let tmp = tempdir().expect("tempdir");
    // 根先规范化：macOS 的 tempdir 落在 /var/folders（symlink 到 /private/var），而
    // `norm` 对尚未创建的 `com.demo` canonicalize 失败会原样保留 /var，与 scope 里
    // 已解析成 /private/var 的前缀必然失配。
    let app_data = FileSecurityGuard::norm(tmp.path());
    let app_data = app_data.as_path();
    let user_root = app_data.join("users").join("abc");
    std::fs::create_dir_all(user_root.join(crate::state::paths::PLUGIN)).unwrap();
    let plugin_dir =
        FileSecurityGuard::norm(&user_root.join(crate::state::paths::PLUGIN).join("com.demo"));

    let off = guard_with_app_data_layout(app_data, &user_root, false);
    assert!(
        off.product_blocking_root(&plugin_dir).is_some(),
        "未开启创建模式时插件安装目录仍受应用数据目录保护"
    );

    let on = guard_with_app_data_layout(app_data, &user_root, true);
    assert_eq!(on.product_blocking_root(&plugin_dir), None);
    assert!(
        on.product_blocking_root(&FileSecurityGuard::norm(&app_data.join("user.db")))
            .is_some(),
        "凭据与本地数据库不在授予范围内"
    );
    assert!(
        on.product_blocking_root(&FileSecurityGuard::norm(
            &app_data.join("bin").join("app.exe")
        ))
        .is_some(),
        "硬保护不受模式授予影响"
    );
}

/// 0.4.6 起旧配置里的持久白名单不再生效：即使读进来的配置带着旧条目，应用配置后
/// 那个目录仍然被拦，放行只认插件创建模式。
#[test]
fn legacy_product_allowlist_in_config_never_unblocks() {
    let tmp = tempdir().expect("tempdir");
    // macOS tempdir 在 /var（→ /private/var）下，根不先规范化会与 scope 前缀失配（保护清单 §51）。
    let tmp_root = FileSecurityGuard::norm(tmp.path());
    let app_data = tmp_root.as_path();
    let user_root = app_data.join("users").join("abc");
    let plugin_root = user_root.join(crate::state::paths::PLUGIN);
    std::fs::create_dir_all(&plugin_root).unwrap();
    let plugin_dir = FileSecurityGuard::norm(&plugin_root.join("com.demo"));

    let mut guard = guard_with_app_data_layout(app_data, &user_root, false);
    let mut raw = serde_json::to_value(UserConfig::default_config(&user_root)).unwrap();
    raw["knowledge_base_path"] = serde_json::json!(user_root.join("kb"));
    raw["product_allowlist"] = serde_json::json!([plugin_root, app_data]);
    let config: UserConfig = serde_json::from_value(raw).expect("带旧字段的配置必须能解析");
    assert_eq!(config.legacy_product_allowlist.len(), 2);

    guard.apply_config(&config, &user_root);
    assert!(
        guard.product_blocking_root(&plugin_dir).is_some(),
        "旧白名单不得放行"
    );
    assert!(guard
        .product_blocking_root(&FileSecurityGuard::norm(&app_data.join("user.db")))
        .is_some());
}

/// 子代理工作树与会话目录一样落在应用数据目录内，却必须可读写；隔壁的 `user.db` 照拦。
#[test]
fn worktrees_dir_is_exempt_from_app_data_protection() {
    let tmp = tempdir().expect("tempdir");
    // macOS tempdir 在 /var（→ /private/var）下，根不先规范化会与 scope 前缀失配。
    let tmp_root = FileSecurityGuard::norm(tmp.path());
    let app_data = tmp_root.as_path();
    let user_root = app_data.join("users").join("abc");
    let worktree = user_root
        .join(crate::state::paths::WORKTREES)
        .join("0123abcd");
    std::fs::create_dir_all(&worktree).unwrap();

    let guard = guard_with_app_data_layout(app_data, &user_root, false);
    assert_eq!(
        guard.product_blocking_root(&FileSecurityGuard::norm(&worktree.join("src.rs"))),
        None
    );
    assert!(guard
        .product_blocking_root(&FileSecurityGuard::norm(&user_root.join("user.db")))
        .is_some());
    let command = format!("cd {}", worktree.display())
        .to_ascii_lowercase()
        .replace('/', "\\");
    assert_eq!(guard.command_blocking_root(&command), None);
}

/// 收窄的核心：应用数据目录内只有插件安装目录可以进白名单。
#[test]
fn validate_allowlist_entry_narrows_the_app_data_directory() {
    let tmp = tempdir().expect("tempdir");
    let app_data = tmp.path();
    let user_root = app_data.join("users").join("abc");
    let plugin_dir = user_root.join(crate::state::paths::PLUGIN);
    std::fs::create_dir_all(&plugin_dir).unwrap();
    let guard = guard_with_app_data_layout(app_data, &user_root, false);

    let rejected = guard
        .validate_allowlist_entry(app_data)
        .expect_err("整个应用数据目录不得放行");
    assert!(rejected.contains("插件安装目录"), "{rejected}");
    assert!(guard.validate_allowlist_entry(&user_root).is_err());
    assert!(guard.validate_allowlist_entry(&plugin_dir).is_ok());
}

/// 拒绝文案必须按命中的根分岸：应用数据目录不能再出现"加入产品目录白名单"。
#[test]
fn product_denial_message_never_points_app_data_at_the_allowlist() {
    let app_data = Path::new("/app-data");
    let repo = Path::new("/repo");

    let app = product_denial_message("/app-data/user.db", app_data, ProductRootKind::AppData);
    assert!(app.contains("不应由 Agent 访问"), "{app}");
    assert!(!app.contains("产品目录白名单"), "{app}");

    let dev = product_denial_message("/repo/plugin/x", repo, ProductRootKind::DevSource);
    assert!(dev.contains("插件创建模式"), "{dev}");

    let exe = product_denial_message(
        "/app-data/bin/app.exe",
        app_data,
        ProductRootKind::Executable,
    );
    assert!(!exe.contains("插件创建模式"), "{exe}");
}

#[test]
fn validate_path_fails_closed_before_projects_home_configuration() {
    let tmp = tempdir().expect("tempdir");
    let user_root = tmp.path();
    let kb = user_root.join("kb");
    let conv = user_root.join("conversations");
    std::fs::create_dir_all(&kb).unwrap();
    let mut config = UserConfig::default_config(user_root);
    config.access_scope = AccessScope::Full;
    config.knowledge_base_path = kb;
    let guard = FileSecurityGuard::new(&config, user_root, &conv);
    let error = guard
        .validate_path(user_root.to_str().unwrap())
        .expect_err("unconfigured global home must fail closed");
    assert!(matches!(error, SecurityError::PathTraversal(_)));
}

#[test]
fn validate_path_rejects_dot_dot_traversal() {
    let tmp = tempdir().expect("tempdir");
    let user_root = tmp.path();
    let kb = user_root.join("kb");
    let conv = user_root.join("conversations");
    std::fs::create_dir_all(&kb).unwrap();
    let guard = make_restricted_guard(user_root, &kb, &conv);

    let err = guard
        .validate_path("foo/../etc/passwd")
        .expect_err("must reject .. in path");
    assert!(matches!(err, SecurityError::PathTraversal(_)));
}

#[test]
fn validate_path_accepts_existing_file_inside_knowledge_base() {
    let tmp = tempdir().expect("tempdir");
    let user_root = tmp.path();
    let kb = user_root.join("kb");
    let conv = user_root.join("conversations");
    std::fs::create_dir_all(&kb).unwrap();
    std::fs::write(kb.join("note.md"), "hi").unwrap();
    let guard = make_restricted_guard(user_root, &kb, &conv);

    let ok = guard
        .validate_path(kb.join("note.md").to_str().unwrap())
        .expect("file inside kb is allowed");
    assert!(ok.ends_with("note.md"));
}

#[test]
fn validate_path_rejects_private_data_components() {
    let tmp = tempdir().expect("tempdir");
    let user_root = tmp.path();
    let kb = user_root.join("kb");
    let conv = user_root.join("conversations");
    std::fs::create_dir_all(kb.join(".stabledge")).unwrap();
    std::fs::write(kb.join(".sd"), "private").unwrap();
    let guard = make_restricted_guard(user_root, &kb, &conv);

    for path in [kb.join(".sd"), kb.join(".stabledge").join("state.json")] {
        let err = guard
            .validate_path(path.to_str().unwrap())
            .expect_err("private data paths must be rejected");
        assert!(matches!(err, SecurityError::PathTraversal(_)));
    }
}

/// Agent 自己生成的会话产物（截图 / 粘贴图片 / 渠道入站附件）落在
/// `{conversations_dir}/{thread_id}/in/`，**必须**过得了路径校验。
///
/// 这条锁的是一个真实回归：截图曾落在工作区 `.stabledge/.cache/image/`，被上面
/// [`validate_path_rejects_private_data_components`] 那道硬拦截拒掉，于是 Agent 读不到自己
/// 刚截的图，复制、登记产物、发到远端全部失败——唯一碰得到它的是绕过网关直接 `open()` 的
/// `analyze_image`。落点回到 `in/` 才让这条链成立，所以两条断言要一起看：`in/` 放行，
/// `.stabledge` 照旧拒绝。
#[test]
fn validate_path_allows_session_input_dir_but_still_rejects_private_data() {
    let tmp = tempdir().expect("tempdir");
    let user_root = tmp.path();
    let kb = user_root.join("kb");
    let conv = user_root.join("conversations");
    std::fs::create_dir_all(&kb).unwrap();
    let in_dir = crate::commands::file_manager::manifest::thread_in_dir(&conv, "t-1");
    std::fs::create_dir_all(&in_dir).unwrap();
    let shot = in_dir.join("screenshot-20260812-101500.png");
    std::fs::write(&shot, b"png").unwrap();
    let guard = make_restricted_guard(user_root, &kb, &conv);

    let ok = guard
        .validate_path(shot.to_str().unwrap())
        .expect("screenshots must be readable by the agent that produced them");
    assert!(ok.ends_with("screenshot-20260812-101500.png"));

    // 修好落点不等于放松那道闸：工作区里的私有数据目录仍然不可达。
    let private = kb.join(".stabledge").join(".cache").join("image");
    std::fs::create_dir_all(&private).unwrap();
    let leaked = private.join("shot.png");
    std::fs::write(&leaked, b"png").unwrap();
    assert!(guard.validate_path(leaked.to_str().unwrap()).is_err());
}

#[test]
fn validate_path_rejects_absolute_path_outside_allowed_roots_in_restricted_mode() {
    let tmp = tempdir().expect("tempdir");
    let user_root = tmp.path();
    let kb = user_root.join("kb");
    let conv = user_root.join("conversations");
    std::fs::create_dir_all(&kb).unwrap();
    let guard = make_restricted_guard(user_root, &kb, &conv);

    // A sibling tempdir that lives *outside* kb / user_root.
    let outside = tempdir().expect("outside tempdir");
    let outside_file = outside.path().join("data.txt");
    std::fs::write(&outside_file, "x").unwrap();

    let err = guard
        .validate_path(outside_file.to_str().unwrap())
        .expect_err("must reject path outside allowed roots");
    assert!(matches!(err, SecurityError::PathTraversal(_)));
}

/// 回归：多级缺失父目录的路径必须能通过校验（纯解析、零写盘副作用），
/// 目录物化推迟到 `write_file_bytes`。旧行为要求绝对路径的直接父目录已存在，
/// Agent 在工作区新建 `plugin-src/payload/ui/…` 文件树时 file_write
/// 一律 404，无法准备插件源码目录。
#[test]
fn validate_path_resolves_missing_subdirs_without_side_effects() {
    let tmp = tempdir().expect("tempdir");
    let user_root = tmp.path();
    let kb = user_root.join("kb");
    let conv = user_root.join("conversations");
    std::fs::create_dir_all(&kb).unwrap();
    let guard = make_restricted_guard(user_root, &kb, &conv);

    for base in [&conv, &kb] {
        let new_file = base
            .join("com.example.demo")
            .join("payload")
            .join("ui")
            .join("index.html");
        let resolved = guard
            .validate_path(new_file.to_str().unwrap())
            .expect("missing multi-level parents must still validate");
        // 校验是纯解析：不建目录（写入层 write_file_bytes 才 create_dir_all）。
        assert!(!resolved.parent().unwrap().exists());
        assert!(resolved.ends_with("com.example.demo/payload/ui/index.html"));
    }
}

/// 远程白名单：无 scope 拒绝、profile 不匹配拒绝、`..` 拒绝、根内放行。
#[test]
fn validate_remote_path_enforces_profile_and_root_scope() {
    let tmp = tempdir().expect("tempdir");
    let user_root = tmp.path();
    let kb = user_root.join("kb");
    let conv = user_root.join("conversations");
    std::fs::create_dir_all(&kb).unwrap();
    let mut guard = make_restricted_guard(user_root, &kb, &conv);

    // 未激活远程工作区：一律拒绝。
    assert!(guard.validate_remote_path("p1", "/srv/proj/a.txt").is_err());

    guard.set_remote_scope(Some(("p1".into(), "/srv/proj".into())));

    // 根本身与根内路径放行。
    assert!(guard.validate_remote_path("p1", "/srv/proj").is_ok());
    assert!(guard
        .validate_remote_path("p1", "/srv/proj/src/main.rs")
        .is_ok());
    // 根外 / 前缀伪装（/srv/project ≠ /srv/proj/）拒绝。
    assert!(guard.validate_remote_path("p1", "/srv/project/a").is_err());
    assert!(guard.validate_remote_path("p1", "/etc/passwd").is_err());
    // `..` 段拒绝。
    assert!(guard
        .validate_remote_path("p1", "/srv/proj/../etc")
        .is_err());
    // 其它 profile 拒绝。
    assert!(guard.validate_remote_path("p2", "/srv/proj/a").is_err());

    // 清除 scope 后恢复拒绝。
    guard.set_remote_scope(None);
    assert!(guard.validate_remote_path("p1", "/srv/proj/a").is_err());
}
