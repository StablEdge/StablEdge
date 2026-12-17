//! 沙箱可写根落点检查的用例：等于 / 落在里面拒绝，包住则返回要遮挡的目录。
//! 全部在临时目录里模拟，不碰真实应用数据目录。

use super::*;
use crate::security::sandbox::{
    NetworkPolicy, RuntimeKind, SandboxError, SandboxPolicy, SANDBOX_DEFAULT_CPU_PERCENT,
    SANDBOX_DEFAULT_MEMORY_BYTES, SANDBOX_MAX_OUTPUT_BYTES,
};
use std::fs;
use tempfile::TempDir;

const TIMEOUT_SECS: u64 = 30;

/// `<tmp>/home` 充当用户主目录，`home/AppData/StablEdge` 充当受保护的应用数据根，
/// `home/Documents/proj` 是普通项目。
struct Layout {
    _tmp: TempDir,
    home: PathBuf,
    app_data: PathBuf,
    project: PathBuf,
}

fn layout() -> Layout {
    let tmp = tempfile::tempdir().unwrap();
    let home = tmp.path().join("home");
    let app_data = home.join("AppData").join("StablEdge");
    let project = home.join("Documents").join("proj");
    fs::create_dir_all(&app_data).unwrap();
    fs::create_dir_all(&project).unwrap();
    Layout {
        _tmp: tmp,
        home,
        app_data,
        project,
    }
}

fn protecting(roots: &[&Path]) -> ProtectedRoots {
    ProtectedRoots::new(roots.iter().map(|root| root.to_path_buf()).collect())
}

/// 可写根包住的受保护目录（规范化后的真实路径）。
fn masked(guard: &ProtectedRoots, writable: &Path) -> Vec<PathBuf> {
    guard
        .contained_in(writable)
        .into_iter()
        .map(|item| item.path)
        .collect()
}

/// 包住但不拒绝：照常执行，只把 `expected` 遮挡掉。
fn assert_masks(guard: &ProtectedRoots, writable: &Path, expected: &[&Path]) {
    assert!(
        !guard.rejects(writable),
        "{} 不应被拒绝",
        writable.display()
    );
    let expected: Vec<PathBuf> = expected.iter().map(|path| resolve(path)).collect();
    assert_eq!(masked(guard, writable), expected);
}

/// 既不拒绝，也没有要遮挡的目录。
fn assert_untouched(guard: &ProtectedRoots, writable: &Path) {
    assert!(
        !guard.rejects(writable),
        "{} 不应被拒绝",
        writable.display()
    );
    assert!(masked(guard, writable).is_empty());
}

/// 把 `link` 建成指向 `target` 的目录联接（Windows）/ 符号链接（其它平台）；建不了返回 false。
fn link_dir(target: &Path, link: &Path) -> bool {
    #[cfg(windows)]
    {
        let mut command = std::process::Command::new("cmd");
        command.args(["/c", "mklink", "/J"]).arg(link).arg(target);
        crate::process::no_window::apply_std(&mut command);
        command.output().is_ok_and(|out| out.status.success())
    }
    #[cfg(not(windows))]
    {
        std::os::unix::fs::symlink(target, link).is_ok()
    }
}

#[test]
fn writable_root_equal_to_protected_dir_is_rejected() {
    let l = layout();
    assert!(protecting(&[&l.app_data]).rejects(&l.app_data));
}

/// 隔两层、三层的祖先都不再拒绝，而是返回被包住的受保护目录交给后端遮挡（后端还要
/// 锁住中间各级，防脚本把它们改名挪走再原地造假目录）。
#[test]
fn writable_root_containing_protected_dir_is_masked_not_rejected() {
    let l = layout();
    let guard = protecting(&[&l.app_data]);
    assert_masks(&guard, &l.home, &[&l.app_data]);
    assert_masks(&guard, l.home.parent().unwrap(), &[&l.app_data]);
}

#[test]
fn ordinary_project_under_home_is_allowed() {
    let l = layout();
    let guard = protecting(&[&l.app_data]);
    assert_untouched(&guard, &l.project);
    assert_untouched(&guard, l.project.parent().unwrap());
}

/// `a` 不是 `ab` 的祖先，反过来也不是：按组件比较，不按字符串前缀。
#[test]
fn sibling_sharing_a_name_prefix_is_allowed() {
    let l = layout();
    let (short, long) = (l.home.join("a"), l.home.join("ab"));
    fs::create_dir_all(&short).unwrap();
    fs::create_dir_all(&long).unwrap();
    assert_untouched(&protecting(&[&short]), &long);
    assert_untouched(&protecting(&[&long]), &short);
}

#[test]
fn trailing_separator_does_not_hide_overlap() {
    let l = layout();
    let guard = protecting(&[&l.app_data]);
    for sep in ["/", std::path::MAIN_SEPARATOR_STR] {
        let home = PathBuf::from(format!("{}{sep}", l.home.display()));
        assert_masks(&guard, &home, &[&l.app_data]);
        let app_data = PathBuf::from(format!("{}{sep}", l.app_data.display()));
        assert!(protecting(&[&app_data]).rejects(&l.app_data));
    }
}

/// 快照基目录等受保护目录可能还没建出来：按词法规范化后比较，`..` 也要先折叠。
#[test]
fn missing_protected_dir_is_compared_lexically() {
    let l = layout();
    let local = l.home.join("AppData").join("Local");
    let missing = local.join("StablEdge").join("ss");
    let guard = protecting(&[&missing]);
    assert_masks(&guard, &l.home, &[&missing]);
    assert_masks(&guard, &l.home.join("AppData"), &[&missing]);
    assert_untouched(&guard, &l.project);
    assert!(guard.rejects(&missing.join("x")));
    let up = l.home.join("Documents").join("..");
    let dotted = up.join("AppData").join("Gone");
    let gone = l.home.join("AppData").join("Gone");
    assert_masks(&protecting(&[&dotted]), &l.home.join("AppData"), &[&gone]);
    assert_untouched(&protecting(&[&dotted]), &l.project);
}

/// 与 fs_guard 同口径：落在受保护目录里默认拒绝，只放行注入的豁免子树；豁免不能放行祖先。
#[test]
fn writable_root_inside_protected_dir_needs_an_exemption() {
    let l = layout();
    let worktrees = l.app_data.join("tenants").join("u").join("worktrees");
    let sandbox = worktrees.join("s1");
    fs::create_dir_all(&sandbox).unwrap();
    assert!(protecting(&[&l.app_data]).rejects(&sandbox));
    let exempted = protecting(&[&l.app_data]).with_exempt_subtrees(vec![worktrees.clone()]);
    assert_untouched(&exempted, &sandbox);
    assert_untouched(&exempted, &worktrees);
    assert!(exempted.rejects(worktrees.parent().unwrap()));
    let broad = protecting(&[&l.app_data]).with_exempt_subtrees(vec![l.home.clone()]);
    assert_masks(&broad, &l.home, &[&l.app_data]);
    assert!(broad.rejects(&l.app_data));
}

/// 名单里的每一项都生效：包住哪个就遮挡哪个，落在哪个里就拒绝。
#[test]
fn any_protected_dir_in_the_list_is_enforced() {
    let l = layout();
    let install = l.home.join("Programs").join("StablEdge");
    fs::create_dir_all(&install).unwrap();
    let guard = protecting(&[&l.app_data, &install]);
    assert_masks(&guard, &l.home.join("Programs"), &[&install]);
    assert!(guard.rejects(&install.join("resources")));
    assert_untouched(&guard, &l.project);
}

#[test]
fn link_to_protected_dir_is_resolved() {
    let l = layout();
    let guard = protecting(&[&l.app_data]);
    let to_parent = l.project.join("link-appdata");
    let to_root = l.project.join("link-stabledge");
    if !link_dir(l.app_data.parent().unwrap(), &to_parent) || !link_dir(&l.app_data, &to_root) {
        eprintln!("skip: 本机无法创建目录联接 / 符号链接，跳过联接解析用例");
        return;
    }
    assert_masks(&guard, &to_parent, &[&l.app_data]);
    assert!(guard.rejects(&to_root));
    assert!(guard.rejects(&to_root.join("not-yet-created")));
    assert_untouched(&guard, &l.project.join("plain"));
}

#[cfg(windows)]
#[test]
fn case_difference_is_ignored_on_windows() {
    let l = layout();
    let upper = PathBuf::from(l.home.to_string_lossy().to_uppercase());
    assert_masks(&protecting(&[&l.app_data]), &upper, &[&l.app_data]);
    let missing_lower = PathBuf::from(
        l.home
            .join("AppData")
            .join("Missing")
            .to_string_lossy()
            .to_lowercase(),
    );
    assert_eq!(masked(&protecting(&[&missing_lower]), &upper).len(), 1);
    assert!(protecting(&[&l.app_data]).rejects(&upper.join("APPDATA").join("STABLEDGE")));
}

#[cfg(windows)]
#[test]
fn verbatim_prefix_is_ignored_on_windows() {
    let l = layout();
    let verbatim = |path: &Path| PathBuf::from(format!(r"\\?\{}", path.display()));
    assert_masks(
        &protecting(&[&l.app_data]),
        &verbatim(&l.home),
        &[&l.app_data],
    );
    assert_masks(
        &protecting(&[&verbatim(&l.app_data)]),
        &l.home,
        &[&l.app_data],
    );
    let missing = verbatim(&l.home.join("AppData").join("Missing"));
    assert_eq!(masked(&protecting(&[&missing]), &l.home).len(), 1);
    assert_untouched(
        &protecting(&[&verbatim(&l.app_data)]),
        &verbatim(&l.project),
    );
}

fn policy(writable: &Path, readonly: Vec<PathBuf>) -> SandboxPolicy {
    SandboxPolicy {
        executable_roots: readonly.clone(),
        readonly_roots: readonly,
        writable_roots: vec![writable.to_path_buf()],
        temp_root: writable.to_path_buf(),
        network: NetworkPolicy::Deny,
        runtime: RuntimeKind::Python,
        timeout_secs: TIMEOUT_SECS,
        max_output_bytes: SANDBOX_MAX_OUTPUT_BYTES,
        memory_bytes: SANDBOX_DEFAULT_MEMORY_BYTES,
        cpu_percent: SANDBOX_DEFAULT_CPU_PERCENT,
    }
}

/// 落点检查挂在 `SandboxPolicy::validate` 上，原有的形状校验照旧先跑；包住时返回要遮挡的目录。
#[test]
fn policy_validation_enforces_protected_dirs() {
    let l = layout();
    let guard = protecting(&[&l.app_data]);
    let readonly = vec![l.project.clone()];
    let contained = policy(&l.home, readonly.clone()).validate(&guard).unwrap();
    assert_eq!(contained.len(), 1);
    assert_eq!(contained[0].path, resolve(&l.app_data));
    assert_eq!(contained[0].writable_root, resolve(&l.home));
    assert_eq!(contained[0].kind, ProtectedKind::AppData);
    assert!(matches!(
        policy(&l.app_data, readonly.clone()).validate(&guard),
        Err(SandboxError::WorkspaceProtected)
    ));
    assert!(matches!(
        policy(&l.app_data.join("inner"), readonly.clone()).validate(&guard),
        Err(SandboxError::WorkspaceProtected)
    ));
    assert!(policy(&l.project, readonly)
        .validate(&guard)
        .unwrap()
        .is_empty());
    assert!(matches!(
        policy(&l.home, Vec::new()).validate(&guard),
        Err(SandboxError::Policy("SANDBOX_READONLY_ROOT_REQUIRED"))
    ));
}
