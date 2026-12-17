//! `ProtectedRoots::contained_in` 与遮挡链 / 通道计算的用例：类别、去重、嵌套、联接、
//! 豁免子树，以及 setup 登记的 WebView2 数据目录进名单。全部在临时目录里模拟。

use super::*;
use std::fs;
use tempfile::TempDir;

/// `<tmp>/home` 充当用户主目录；`home/AppData/Roaming/StablEdge` 是应用数据根，
/// `home/Programs/StablEdge` 是安装目录。
struct Layout {
    _tmp: TempDir,
    home: PathBuf,
    app_data: PathBuf,
    install: PathBuf,
}

fn layout() -> Layout {
    let tmp = tempfile::tempdir().unwrap();
    let home = tmp.path().join("home");
    let app_data = home.join("AppData").join("Roaming").join("StablEdge");
    let install = home.join("Programs").join("StablEdge");
    fs::create_dir_all(&app_data).unwrap();
    fs::create_dir_all(&install).unwrap();
    Layout {
        _tmp: tmp,
        home,
        app_data,
        install,
    }
}

fn kinds(roots: &ProtectedRoots, writable: &Path) -> Vec<(PathBuf, ProtectedKind)> {
    roots
        .contained_in(writable)
        .into_iter()
        .map(|item| (item.path, item.kind))
        .collect()
}

#[test]
fn each_contained_dir_keeps_its_kind() {
    let l = layout();
    let roots =
        ProtectedRoots::new(vec![l.app_data.clone()]).with_install_roots(vec![l.install.clone()]);
    assert_eq!(
        kinds(&roots, &l.home),
        vec![
            (resolve(&l.app_data), ProtectedKind::AppData),
            (resolve(&l.install), ProtectedKind::Install),
        ]
    );
    assert!(!roots.rejects(&l.home));
    assert!(roots.rejects(&l.install));
    assert!(roots.rejects(&l.install.join("resources")));
}

/// 同一目录既是应用数据根又是安装目录（例如便携版）时只列一次，按更严的应用数据类遮挡。
#[test]
fn duplicate_dir_is_listed_once_with_app_data_winning() {
    let l = layout();
    let install_first = ProtectedRoots::new(Vec::new())
        .with_install_roots(vec![l.app_data.clone()])
        .with_app_data_roots(vec![l.app_data.clone()]);
    let app_data_first =
        ProtectedRoots::new(vec![l.app_data.clone()]).with_install_roots(vec![l.app_data.clone()]);
    for roots in [install_first, app_data_first] {
        assert_eq!(
            kinds(&roots, &l.home),
            vec![(resolve(&l.app_data), ProtectedKind::AppData)]
        );
    }
}

/// 落在应用数据类目录里的受保护目录不再单列；反过来，安装目录里的应用数据根要单列（它要拒读）。
#[test]
fn nested_dirs_are_dropped_only_under_app_data() {
    let l = layout();
    let snapshot_base = l.app_data.join("ss");
    let inside_install = l.install.join("data");
    let roots = ProtectedRoots::new(vec![
        l.app_data.clone(),
        snapshot_base.clone(),
        inside_install.clone(),
    ])
    .with_install_roots(vec![l.install.clone(), l.app_data.join("bin")]);
    assert_eq!(
        kinds(&roots, &l.home),
        vec![
            (resolve(&l.app_data), ProtectedKind::AppData),
            (resolve(&inside_install), ProtectedKind::AppData),
            (resolve(&l.install), ProtectedKind::Install),
        ]
    );
}

/// 还没建出来的受保护目录也列出，由后端建好再遮挡。
#[test]
fn missing_dir_is_listed_with_its_kind() {
    let l = layout();
    let missing = l
        .home
        .join("AppData")
        .join("Local")
        .join("StablEdge")
        .join("ss");
    let roots = ProtectedRoots::new(vec![missing.clone()]);
    assert_eq!(
        kinds(&roots, &l.home),
        vec![(resolve(&missing), ProtectedKind::AppData)]
    );
    assert!(!missing.exists());
}

/// 豁免子树（落在应用数据根里的对话产出目录、子代理工作树）作可写根：不拒绝也不遮挡。
#[test]
fn exempt_subtree_as_writable_root_is_neither_rejected_nor_masked() {
    let l = layout();
    let worktrees = l.app_data.join("tenants").join("u").join("worktrees");
    let sandbox = worktrees.join("s1");
    fs::create_dir_all(&sandbox).unwrap();
    let roots = ProtectedRoots::new(vec![l.app_data.clone()])
        .with_install_roots(vec![l.install.clone()])
        .with_exempt_subtrees(vec![worktrees.clone()]);
    for writable in [&worktrees, &sandbox] {
        assert!(!roots.rejects(writable));
        assert!(roots.contained_in(writable).is_empty());
    }
}

/// 经联接进来的可写根按真实路径比较，返回的两个路径也都是真实路径。
#[cfg(windows)]
#[test]
fn junction_writable_root_reports_real_paths() {
    let l = layout();
    let link = l.home.join("link-appdata");
    let mut command = std::process::Command::new("cmd");
    command
        .args(["/c", "mklink", "/J"])
        .arg(&link)
        .arg(l.home.join("AppData"));
    crate::process::no_window::apply_std(&mut command);
    if !command.output().is_ok_and(|out| out.status.success()) {
        eprintln!("skip: 本机无法创建目录联接");
        return;
    }
    let roots = ProtectedRoots::new(vec![l.app_data.clone()]);
    let contained = roots.contained_in(&link);
    assert_eq!(contained.len(), 1);
    assert_eq!(contained[0].path, resolve(&l.app_data));
    assert_eq!(contained[0].writable_root, resolve(&l.home.join("AppData")));
    let upper = PathBuf::from(link.to_string_lossy().to_uppercase());
    assert_eq!(roots.contained_in(&upper), contained);
}

#[test]
fn passage_lists_dirs_strictly_between_protected_dir_and_run_root() {
    let l = layout();
    let snapshot = l.app_data.join("ss").join("snap-1");
    fs::create_dir_all(&snapshot).unwrap();
    let roots = ProtectedRoots::new(vec![l.app_data.clone()]);
    let item = roots.contained_in(&l.home).remove(0);
    let app_data = resolve(&l.app_data);
    assert_eq!(
        item.passage_to(&snapshot.join("skill")),
        Some(vec![
            app_data.join("ss"),
            app_data.join("ss").join("snap-1")
        ])
    );
    assert_eq!(
        item.passage_to(&l.app_data.join("direct")),
        Some(Vec::new())
    );
    assert_eq!(item.passage_to(&l.app_data), None);
    assert_eq!(item.passage_to(&l.install), None);
    assert_eq!(item.passage_to(&l.home), None);
}

/// 配到应用数据根外的插件数据根（插件网页登录态）按应用数据类：包住遮挡，落在里面拒绝。
#[test]
fn extra_app_data_root_is_masked_and_guarded() {
    let l = layout();
    let plugin_data = l.home.join("D-drive").join("plugindata");
    fs::create_dir_all(plugin_data.join("p1").join("web")).unwrap();
    let roots = ProtectedRoots::new(vec![l.app_data.clone()])
        .with_app_data_roots(vec![plugin_data.clone()]);
    assert_eq!(
        kinds(&roots, &l.home.join("D-drive")),
        vec![(resolve(&plugin_data), ProtectedKind::AppData)]
    );
    assert!(roots.rejects(&plugin_data));
    assert!(roots.rejects(&plugin_data.join("p1")));
}

/// setup 登记的以应用标识命名的目录（`app_local_data_dir` = WebView2 默认数据目录所在的根、
/// `app_data_dir`、嵌在前者里的 `app_log_dir`）进 `detect` 的名单，按应用数据类，嵌套的不单列。
/// 登记是进程级 OnceLock，只认第一次；本测试二进制里只有这一个用例登记。
#[test]
fn detect_includes_registered_app_identifier_dirs() {
    let l = layout();
    let identifier = "com.example.app";
    let local_data = l.home.join("AppData").join("Local").join(identifier);
    let roaming = l.home.join("AppData").join("Roaming").join(identifier);
    fs::create_dir_all(local_data.join("EBWebView")).unwrap();
    assert!(app_identifier_dirs().is_none(), "登记前只读入口为空");
    register_app_identifier_dirs(vec![
        local_data.clone(),
        roaming.clone(),
        local_data.join("logs"),
    ]);
    let mut expected = vec![local_data.clone(), local_data.join("logs"), roaming.clone()];
    expected.sort();
    assert_eq!(app_identifier_dirs(), Some(expected.as_slice()));
    let roots = ProtectedRoots::detect();
    assert_eq!(
        kinds(&roots, &l.home),
        vec![
            (resolve(&local_data), ProtectedKind::AppData),
            (resolve(&roaming), ProtectedKind::AppData),
        ]
    );
    assert!(roots.rejects(&local_data));
    assert!(roots.rejects(&local_data.join("EBWebView")));
    assert!(roots.rejects(&roaming));
}

/// Linux 上工作区放在本机应用目录里的任何位置都拒，不只快照基目录和调用临时目录的基目录：辅助进程的解包
/// 目录也在里面，脚本改得到它就等于让沙箱外面的应用替它执行。工作区包住本机应用目录时整个目录交后端遮，
/// 里面那两处不再单列。别的平台名单里没有这一处，同样的位置不拒。
#[test]
fn linux_rejects_a_workspace_anywhere_inside_the_local_app_dir() {
    let tmp = tempfile::tempdir().unwrap();
    let data_root = crate::storage::data_root::DataRoot::e2e(tmp.path());
    let local = data_root.local_app_dir().expect("local app dir");
    let snapshots = data_root.skill_snapshot_base().expect("snapshot base");
    let unpacked = local.join("unpack-tmp").join("run-0123456789ab");
    fs::create_dir_all(&unpacked).unwrap();
    fs::create_dir_all(&data_root.config_dir).unwrap();
    let roots = ProtectedRoots::new(data_root.sandbox_protected_app_data_roots());
    let on_linux = cfg!(target_os = "linux");

    assert_eq!(roots.rejects(&local), on_linux);
    assert_eq!(roots.rejects(&unpacked), on_linux);
    assert_eq!(roots.rejects(&local.join("not-there-yet")), on_linux);
    assert!(roots.rejects(&snapshots), "快照基目录各平台都拒");
    assert!(!roots.rejects(tmp.path()));

    let outermost = if on_linux { &local } else { &snapshots };
    assert_eq!(
        kinds(&roots, tmp.path()),
        vec![
            (resolve(&data_root.config_dir), ProtectedKind::AppData),
            (resolve(outermost), ProtectedKind::AppData),
        ]
    );
}
