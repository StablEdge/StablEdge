//! `ProductScope` 行为级回归。
//!
//! 锁住三条纪律：硬保护不可被放行、软保护可被插件创建模式授予解除、
//! 授予条目校验拒绝会让保护整体失效的输入。

use super::*;
use tempfile::{tempdir, TempDir};

/// 造一份"exe 目录在 `<repo>/src-tauri/target/debug`"的 dev 布局。
struct DevLayout {
    _tmp: TempDir,
    repo: PathBuf,
    exe_dir: PathBuf,
    app_config: PathBuf,
}

fn dev_layout() -> DevLayout {
    let tmp = tempdir().expect("tempdir");
    // 根先规范化：macOS 的 tempdir 在 /var/folders（symlink 到 /private/var），而
    // `blocking_root` 内部一律 `norm`。尚未创建的路径（app.exe / src）canonicalize
    // 失败会原样保留 /var，与 scope 里的 /private/var 前缀比较必然失配。
    let root = norm(tmp.path());
    let repo = root.join("stabledge_desktop");
    let exe_dir = repo
        .join(TAURI_CRATE_DIR)
        .join(CARGO_TARGET_DIR)
        .join("debug");
    let app_config = root.join("config").join(APP_CONFIG_DIR);
    std::fs::create_dir_all(&exe_dir).unwrap();
    std::fs::create_dir_all(repo.join("plugin").join("com.example.demo")).unwrap();
    std::fs::create_dir_all(&app_config).unwrap();
    DevLayout {
        _tmp: tmp,
        repo,
        exe_dir,
        app_config,
    }
}

fn scope_for(layout: &DevLayout) -> ProductScope {
    ProductScope::from_roots(
        vec![norm(&layout.exe_dir)],
        vec![
            (norm(&layout.repo), ProductRootKind::DevSource),
            (norm(&layout.app_config), ProductRootKind::AppData),
        ],
    )
}

/// 只关心"拦不拦"时的便捷断言。
fn blocks(scope: &ProductScope, path: &Path) -> bool {
    scope.blocking_root_kind(path).is_some()
}

/// 正式安装包的布局：没有源码仓库根，软保护只剩应用数据目录。
fn installed_scope_for(layout: &DevLayout) -> ProductScope {
    ProductScope::from_roots(
        vec![norm(&layout.exe_dir)],
        vec![(norm(&layout.app_config), ProductRootKind::AppData)],
    )
}

/// `dev_source_root` 只认严格的 `src-tauri/target/{debug,release}` 布局，
/// 否则安装目录的父目录会被误判成源码仓库。
#[test]
fn dev_source_root_requires_the_exact_cargo_layout() {
    let layout = dev_layout();
    assert_eq!(
        dev_source_root(&layout.exe_dir).as_deref(),
        Some(layout.repo.as_path())
    );

    let installed = layout._tmp.path().join("Program Files").join("StablEdge");
    assert_eq!(dev_source_root(&installed), None);
}

/// 默认（无授予）状态必须复刻历史行为：仓库根与应用数据目录都拦。
#[test]
fn without_grants_both_tiers_block() {
    let layout = dev_layout();
    let scope = scope_for(&layout);

    assert!(blocks(&scope, &layout.exe_dir.join("app.exe")));
    assert!(blocks(
        &scope,
        &layout.repo.join("plugin").join("com.example.demo")
    ));
    assert!(blocks(&scope, &layout.app_config.join("user.db")));
}

/// 授予是按前缀生效的：只授予子目录时，同级的其它子树仍然被拦。
#[test]
fn mode_grant_only_covers_its_own_subtree() {
    let layout = dev_layout();
    let mut scope = scope_for(&layout);
    scope.set_mode_grants(&[layout.repo.join("plugin")]);

    assert!(!blocks(&scope, &layout.repo.join("plugin").join("a")));
    assert!(blocks(&scope, &layout.repo.join("src")));
}

/// 应用数据目录内的豁免子树（会话产物目录）可被命令引用，但豁免不能外溢到
/// 同级的凭据 / 数据库，也不能被 `..` 或同名前缀借道。
#[test]
fn command_exempt_subtree_unblocks_only_its_children() {
    let layout = dev_layout();
    let scope = installed_scope_for(&layout);
    let conversations_raw = layout
        .app_config
        .join("users")
        .join("u1")
        .join("conversations");
    std::fs::create_dir_all(&conversations_raw).unwrap();
    let conversations = norm(&conversations_raw);
    let exempt = std::slice::from_ref(&conversations);
    let conv_key = match_key(&conversations);
    let app_key = match_key(&norm(&layout.app_config));

    let copy_image = format!("copy {conv_key}\\t1\\out\\a.png .\\assets\\a.png");
    assert!(scope.command_blocking_root(&copy_image, &[]).is_some());
    assert_eq!(
        scope.command_blocking_root(&copy_image, exempt),
        None,
        "会话产物必须能被命令处理"
    );

    let traversal = format!("type {conv_key}\\..\\user.db");
    assert!(scope.command_blocking_root(&traversal, exempt).is_some());

    let sibling = format!("type {conv_key}_backup\\user.db");
    assert!(scope.command_blocking_root(&sibling, exempt).is_some());

    let mixed = format!("copy {conv_key}\\t1\\out\\a.png {app_key}\\user.db");
    assert!(scope.command_blocking_root(&mixed, exempt).is_some());

    let cd_up = format!("cd {conv_key}\\t1; cd ..; cd ..; type user.db");
    assert!(scope.command_blocking_root(&cd_up, exempt).is_some());

    let dotted_segment = format!("type {conv_key}\\t1\\...\\user.db");
    assert!(scope
        .command_blocking_root(&dotted_segment, exempt)
        .is_some());
}

/// 脚本里的省略号（numpy `[...,None]`、`print("...")`）不是上级目录，
/// 不能让会话产物目录的豁免失效。
#[test]
fn command_exempt_subtree_ignores_ellipsis_in_scripts() {
    let layout = dev_layout();
    let scope = installed_scope_for(&layout);
    let conversations_raw = layout
        .app_config
        .join("users")
        .join("u1")
        .join("conversations");
    std::fs::create_dir_all(&conversations_raw).unwrap();
    let conversations = norm(&conversations_raw);
    let exempt = std::slice::from_ref(&conversations);
    let conv_key = match_key(&conversations);

    let compose = format!(
        "copy-item \"{conv_key}\\t1\\out\\a.jpg\" \"d:\\work\\a.jpg\"\n\
         python -c \"a=a*np.clip(r,0.4,1.0)[...,none]; print('...')\""
    );
    assert_eq!(scope.command_blocking_root(&compose, exempt), None);
}

#[test]
fn parent_dots_only_match_directory_like_runs() {
    assert!(has_parent_dots("cd .."));
    assert!(has_parent_dots("a\\..\\b"));
    assert!(has_parent_dots("1..10"));
    assert!(has_parent_dots("a\\...\\b"));
    assert!(has_parent_dots("a\\...."));
    assert!(!has_parent_dots("x[...,none]"));
    assert!(!has_parent_dots("print('...')"));
    assert!(!has_parent_dots(".\\a.png"));
}

/// 会让保护整体失效或永远无效的条目必须在授予前就被拒。
#[test]
fn validate_entry_rejects_unsafe_or_useless_inputs() {
    let layout = dev_layout();
    let scope = scope_for(&layout);

    assert_eq!(
        scope.validate_entry(Path::new("relative/dir")),
        Err(AllowlistRejection::NotAbsolute)
    );
    assert_eq!(
        scope.validate_entry(&layout.repo.join("..").join("x")),
        Err(AllowlistRejection::HasTraversal)
    );
    assert_eq!(
        scope.validate_entry(&layout.repo.join("does-not-exist")),
        Err(AllowlistRejection::NotADirectory)
    );
    assert_eq!(
        scope.validate_entry(&layout.exe_dir),
        Err(AllowlistRejection::InsideHardRoot)
    );

    let root = Path::new(if cfg!(windows) { "C:\\" } else { "/" });
    if root.is_dir() {
        assert_eq!(
            scope.validate_entry(root),
            Err(AllowlistRejection::FilesystemRoot)
        );
    }

    assert!(scope.validate_entry(&layout.repo).is_ok());
}

/// 命中根必须带类别：拒绝文案要据此分岸，不能对应用数据目录也提示"加白名单"。
#[test]
fn blocking_root_reports_which_tier_was_hit() {
    let layout = dev_layout();
    let scope = scope_for(&layout);

    assert_eq!(
        scope
            .blocking_root_kind(&layout.exe_dir.join("app.exe"))
            .map(|(_, kind)| kind),
        Some(ProductRootKind::Executable)
    );
    assert_eq!(
        scope
            .blocking_root_kind(&layout.repo.join("plugin").join("com.example.demo"))
            .map(|(_, kind)| kind),
        Some(ProductRootKind::DevSource)
    );
    assert_eq!(
        scope
            .blocking_root_kind(&layout.app_config.join("user.db"))
            .map(|(_, kind)| kind),
        Some(ProductRootKind::AppData)
    );
}

/// 正式安装包下 `DevSource` 根根本不存在——这正是"产品目录白名单在正式版对插件
/// 开发无用"的根因：唯一还能放行的软保护根是装着凭据的应用数据目录。
#[test]
fn installed_build_has_no_dev_source_root() {
    let layout = dev_layout();
    let scope = installed_scope_for(&layout);

    assert_eq!(scope.dev_source_root(), None);
    assert_eq!(
        scope.app_data_root(),
        Some(norm(&layout.app_config).as_path())
    );
    assert_eq!(
        scope
            .blocking_root_kind(&layout.app_config.join("user.db"))
            .map(|(_, kind)| kind),
        Some(ProductRootKind::AppData)
    );
}

/// 模式授予**排在硬保护之后**：dev 构建的 exe 目录就在仓库之内，授予仓库根
/// 不得顺带放行 `target/debug/app.exe`。
#[test]
fn mode_grants_unblock_soft_roots_but_never_the_executable() {
    let layout = dev_layout();
    let mut scope = scope_for(&layout);
    scope.set_mode_grants(&[norm(&layout.repo)]);

    let plugin_src = layout.repo.join("plugin").join("com.example.demo");
    assert!(!blocks(&scope, &plugin_src));
    assert!(!blocks(&scope, &layout.repo.join("dist")));
    assert!(blocks(&scope, &layout.exe_dir.join("app.exe")));

    // 关闭模式即收回，不残留任何持久状态。
    scope.set_mode_grants(&[]);
    assert!(blocks(&scope, &plugin_src));
}

/// 模式授予同样要作用于命令文本判定，否则 dev 构建下 `plugin:pack` 仍然跑不起来；
/// 但命令引用 exe 目录时仍然硬拦。
#[test]
fn mode_grants_follow_the_command_text_check() {
    let layout = dev_layout();
    let mut scope = scope_for(&layout);
    let exe_key = match_key(&norm(&layout.exe_dir));
    let pack = format!(
        "cd {} && npm run plugin:pack",
        match_key(&norm(&layout.repo))
    );

    assert!(scope.command_blocking_root(&pack, &[]).is_some());
    scope.set_mode_grants(&[norm(&layout.repo)]);
    assert_eq!(scope.command_blocking_root(&pack, &[]), None);

    let overwrite = format!("copy evil.exe {exe_key}\\app.exe");
    assert!(
        scope.command_blocking_root(&overwrite, &[]).is_some(),
        "命令引用 exe 目录时模式授予不得放行"
    );
}

/// `/secure/config/scope` 必须如实回报"现在还拦什么"，否则用户无法验证
/// 插件创建模式的授予是否生效。
#[test]
fn effective_blocked_roots_drop_fully_granted_soft_roots() {
    let layout = dev_layout();
    let mut scope = scope_for(&layout);
    assert_eq!(scope.effective_blocked_roots().len(), 3);

    scope.set_mode_grants(std::slice::from_ref(&layout.repo));
    let remaining = scope.effective_blocked_roots();
    assert_eq!(remaining.len(), 2);
    assert!(remaining
        .iter()
        .all(|root| !path_starts_with(root, &norm(&layout.repo))
            || path_starts_with(root, &norm(&layout.exe_dir))));
}
