use std::path::{Path, PathBuf};

use super::super::linux_args::SystemRoots;
use super::super::linux_worker::tests::{roots, system};
use super::super::linux_worker::WorkerRoots;
use super::{
    app_dirs, check_apart_from_temp, check_roots, protected_user_dirs, runtime_root, ProtectedDir,
    RefusalReason, RootRefusal, ROLE_DATA, ROLE_PACKAGE, ROLE_RUNTIME, USER_DIR_APP, USER_DIR_DATA,
    USER_DIR_HOME,
};
use crate::storage::data_root::{self, DataRoot};

/// 用例里充当数据根所在位置的目录（不存在，只拼路径）。
const APP_BASE: &str = "/srv/stabledge-roots-test";

/// 查 `roots`，断言被拒绝，返回「哪个目录、路径、原因」。
fn refusal(
    roots: &WorkerRoots,
    protected: &[ProtectedDir],
) -> (&'static str, String, RefusalReason) {
    let refused = check_roots(roots, &system(), protected).expect_err("本应拒绝");
    let path = refused.path.to_string_lossy().into_owned();
    (refused.role, path, refused.reason)
}

fn someones_dirs() -> [ProtectedDir; 2] {
    [
        ProtectedDir {
            kind: USER_DIR_HOME,
            path: PathBuf::from("/home/someone"),
        },
        ProtectedDir {
            kind: USER_DIR_DATA,
            path: PathBuf::from("/home/someone/.local/share"),
        },
    ]
}

#[test]
fn runtime_in_a_system_directory_needs_no_extra_root() {
    assert_eq!(runtime_root(Path::new("/usr/bin"), &system()), None);
    assert_eq!(runtime_root(Path::new("/bin"), &system()), None);
}

#[test]
fn bundled_runtime_gets_its_install_root_not_just_bin() {
    let root = runtime_root(Path::new("/opt/app/python/bin"), &system());
    assert_eq!(root, Some(PathBuf::from("/opt/app/python")));
}

#[test]
fn runtime_outside_a_bin_directory_gets_its_own_directory() {
    let root = runtime_root(Path::new("/opt/app/tools"), &system());
    assert_eq!(root, Some(PathBuf::from("/opt/app/tools")));
    // 名字只是以 bin 开头的不算。
    let root = runtime_root(Path::new("/opt/app/binaries"), &system());
    assert_eq!(root, Some(PathBuf::from("/opt/app/binaries")));
}

#[test]
fn writable_data_directory_must_stay_apart_from_executable_roots() {
    let overlap = RefusalReason::DataOverlapsExecutable;
    // 数据目录在包目录里、包目录在数据目录里、两者是同一个目录。
    let inside_package = roots("/pkg/demo", None, Some("/pkg/demo/data"));
    assert_eq!(
        refusal(&inside_package, &[]),
        (ROLE_DATA, "/pkg/demo/data".to_owned(), overlap)
    );
    let around_package = roots("/var/data/demo/pkg", None, Some("/var/data/demo"));
    assert_eq!(refusal(&around_package, &[]).2, overlap);
    let same = roots("/pkg/demo", None, Some("/pkg/demo"));
    assert_eq!(refusal(&same, &[]).2, overlap);
    // 数据目录在解释器的安装根里（安装根是 bin 的上一级）。
    let inside_runtime = roots("/pkg/demo", Some("/opt/rt/bin"), Some("/opt/rt/var"));
    assert_eq!(refusal(&inside_runtime, &[]).2, overlap);
}

#[test]
fn roots_covering_the_users_directories_are_refused_and_say_which() {
    let protected = someones_dirs();
    let covers_home = RefusalReason::CoversUserDir(USER_DIR_HOME);
    let covers_data = RefusalReason::CoversUserDir(USER_DIR_DATA);
    // 解释器在 ~/bin：安装根推出来是主目录。报的是推出来的那个目录，不是调用方给的。
    let in_home_bin = roots("/pkg/demo", Some("/home/someone/bin"), None);
    assert_eq!(
        refusal(&in_home_bin, &protected),
        (ROLE_RUNTIME, "/home/someone".to_owned(), covers_home)
    );
    // 解释器在 ~/.local/bin：安装根推出来是 ~/.local，没包住主目录，但包住了数据目录。
    let in_local_bin = roots("/pkg/demo", Some("/home/someone/.local/bin"), None);
    assert_eq!(
        refusal(&in_local_bin, &protected),
        (ROLE_RUNTIME, "/home/someone/.local".to_owned(), covers_data)
    );
    // 包目录、数据目录同样不得包住或就是这些目录。
    let package_is_home_parent = roots("/home", None, None);
    assert_eq!(
        refusal(&package_is_home_parent, &protected),
        (ROLE_PACKAGE, "/home".to_owned(), covers_home)
    );
    let data_is_home = roots("/pkg/demo", None, Some("/home/someone"));
    assert_eq!(
        refusal(&data_is_home, &protected),
        (ROLE_DATA, "/home/someone".to_owned(), covers_home)
    );
}

#[test]
fn directories_inside_the_users_directories_are_fine() {
    // 开发构建的内置解释器、装在数据目录下的插件包。
    let inside = roots(
        "/home/someone/.local/share/app/plugins/demo",
        Some("/home/someone/src/app/resources/python/bin"),
        Some("/home/someone/.local/share/app/plugin-data/demo"),
    );
    let runtime_root = check_roots(&inside, &system(), &someones_dirs()).expect("roots ok");
    assert_eq!(
        runtime_root,
        Some(PathBuf::from("/home/someone/src/app/resources/python"))
    );
}

/// 用路径直接拼一组目录（`roots` 只收字符串）。
fn roots_at(
    package_root: &Path,
    runtime_dir: Option<&Path>,
    data_dir: Option<&Path>,
) -> WorkerRoots {
    WorkerRoots {
        package_root: package_root.to_path_buf(),
        runtime_dir: runtime_dir.map(Path::to_path_buf),
        data_dir: data_dir.map(Path::to_path_buf),
    }
}

/// 本应用自己的目录也在受保护名单里。解释器装在数据根或本机应用目录的 `bin` 下时，推出来的安装根就是
/// 整个数据根或本机应用目录：不启动。包目录、数据目录就是这两个目录，或就是 Skill 快照、调用临时目录
/// 的基目录时同样。
#[test]
fn roots_covering_the_apps_own_directories_are_refused() {
    let app = DataRoot::e2e(Path::new(APP_BASE));
    let protected: Vec<ProtectedDir> = app_dirs(&app).collect();
    let covers_app = RefusalReason::CoversUserDir(USER_DIR_APP);
    let package = Path::new("/pkg/demo");
    let local_dir = app.local_app_dir().expect("local app dir");
    for app_dir in [&app.config_dir, &local_dir] {
        let shown = app_dir.to_string_lossy().into_owned();
        let runtime_in_its_bin = roots_at(package, Some(&app_dir.join("bin")), None);
        assert_eq!(
            refusal(&runtime_in_its_bin, &protected),
            (ROLE_RUNTIME, shown.clone(), covers_app)
        );
        let package_is_the_dir = roots_at(app_dir, None, None);
        assert_eq!(
            refusal(&package_is_the_dir, &protected),
            (ROLE_PACKAGE, shown.clone(), covers_app)
        );
        let data_is_it = roots_at(package, None, Some(app_dir));
        assert_eq!(
            refusal(&data_is_it, &protected),
            (ROLE_DATA, shown, covers_app)
        );
    }
    let bases = [app.skill_snapshot_base(), app.sandbox_tmp_base()];
    for base in bases.into_iter().flatten() {
        let data_is_base = roots_at(package, None, Some(&base));
        assert_eq!(refusal(&data_is_base, &protected).2, covers_app);
    }
}

/// 应用目录里面的目录照常能绑：装在数据根下的插件包和它的数据目录、装在本机应用目录下的解释器。
#[test]
fn directories_inside_the_apps_own_directories_are_fine() {
    let app = DataRoot::e2e(Path::new(APP_BASE));
    let protected: Vec<ProtectedDir> = app_dirs(&app).collect();
    let local_dir = app.local_app_dir().expect("local app dir");
    let runtime_home = local_dir.join("runtimes").join("python");
    let inside = roots_at(
        &app.config_dir.join("plugins").join("demo"),
        Some(&runtime_home.join("bin")),
        Some(&app.config_dir.join("plugin-data").join("demo")),
    );
    let runtime_root = check_roots(&inside, &system(), &protected).expect("roots ok");
    assert_eq!(runtime_root, Some(runtime_home));
}

/// 要绑的目录和临时目录的基目录叠在一起（就是它、在它里面、在它上面）都不启动，报的是叠上的那个目录；
/// 只是名字开头相同的邻居目录不算。
#[test]
fn roots_overlapping_the_temp_base_are_refused() {
    const TEMP_BASE: &str = "/var/app/sandbox-tmp";
    let base = Path::new(TEMP_BASE);
    let check = |roots: &WorkerRoots, runtime_root: Option<&str>| {
        check_apart_from_temp(roots, runtime_root.map(Path::new), base)
            .map_err(|refused| (refused.role, refused.path, refused.reason))
    };
    let overlaps = |role: &'static str, path: &str| {
        Err((role, PathBuf::from(path), RefusalReason::OverlapsTempBase))
    };
    let data_dirs = [
        TEMP_BASE,
        "/var/app",
        "/var/app/sandbox-tmp/worker-0123456789ab",
        "/var/app/sandbox-tmp/call-0123456789ab/data",
    ];
    for data in data_dirs {
        let roots = roots("/pkg/demo", None, Some(data));
        assert_eq!(check(&roots, None), overlaps(ROLE_DATA, data), "{data}");
    }
    let package_inside = roots("/var/app/sandbox-tmp/call-0123456789ab", None, None);
    let refused = overlaps(ROLE_PACKAGE, "/var/app/sandbox-tmp/call-0123456789ab");
    assert_eq!(check(&package_inside, None), refused);
    // 解释器按推出来的安装根查，不按调用方给的 bin 目录。
    let runtime_above = roots("/pkg/demo", Some("/var/app/bin"), None);
    let refused = overlaps(ROLE_RUNTIME, "/var/app");
    assert_eq!(check(&runtime_above, Some("/var/app")), refused);

    let apart = roots(
        "/var/app/plugins/demo",
        Some("/var/app/runtimes/python/bin"),
        Some("/var/app/sandbox-tmp-data/demo"),
    );
    assert_eq!(check(&apart, Some("/var/app/runtimes/python")), Ok(()));
    assert_eq!(check(&roots("/pkg/demo", None, None), None), Ok(()));
}

/// 正式入口用的名单里有当前进程的数据根。
#[test]
fn the_production_list_includes_the_apps_data_root() {
    let config_dir = data_root::config_dir();
    let expected = config_dir.canonicalize().unwrap_or(config_dir);
    let listed = protected_user_dirs();
    assert!(listed
        .iter()
        .any(|dir| dir.kind == USER_DIR_APP && dir.path == expected));
}

#[test]
fn relative_paths_and_the_root_directory_are_refused() {
    let relative = RefusalReason::NotAbsolute;
    assert_eq!(
        refusal(&roots("pkg/demo", None, None), &[]),
        (ROLE_PACKAGE, "pkg/demo".to_owned(), relative)
    );
    assert_eq!(
        refusal(&roots("/pkg/demo", Some("rt/bin"), None), &[]),
        (ROLE_RUNTIME, "rt/bin".to_owned(), relative)
    );
    assert_eq!(
        refusal(&roots("/pkg/demo", None, Some("data")), &[]),
        (ROLE_DATA, "data".to_owned(), relative)
    );
    assert_eq!(
        refusal(&roots("/", None, None), &[]),
        (ROLE_PACKAGE, "/".to_owned(), RefusalReason::FilesystemRoot)
    );
    // 解释器在 /bin 而这个系统的系统目录里没有 /bin 时，安装根推出来是根目录。
    let only_usr = SystemRoots {
        executable: vec![PathBuf::from("/usr")],
        readonly: Vec::new(),
    };
    let refused = check_roots(&roots("/pkg/demo", Some("/bin"), None), &only_usr, &[]);
    assert_eq!(
        refused,
        Err(RootRefusal {
            role: ROLE_RUNTIME,
            path: PathBuf::from("/"),
            reason: RefusalReason::FilesystemRoot,
        })
    );
}
