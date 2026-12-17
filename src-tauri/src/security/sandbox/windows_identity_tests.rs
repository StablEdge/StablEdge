//! 固定身份：同一目录的各种写法（大小写、尾分隔符、`\\?\`、8.3 短名、联接）落到同一个 profile；
//! profile 名格式和 wfp-helper 的校验一致；文件身份能在改名后找回新位置。全部只用临时目录。

use super::*;
use std::process::Command;

/// 8.3 短名缓冲（UTF-16 单元）。
const SHORT_NAME_UNITS: usize = 1024;

#[test]
fn comparable_folds_case_trailing_separator_and_verbatim_prefix() {
    let expected = r"c:\users\me\project";
    for spelling in [
        r"C:\Users\Me\Project",
        r"C:\Users\Me\Project\",
        r"\\?\C:\Users\Me\Project",
        r"\\?\c:\users\me\project\\",
        "C:/Users/Me/Project/",
    ] {
        assert_eq!(comparable(Path::new(spelling)), expected, "{spelling}");
    }
    assert_eq!(
        comparable(Path::new(r"\\?\UNC\server\share\dir")),
        r"\\server\share\dir"
    );
}

#[test]
fn profile_name_matches_the_helper_contract_and_differs_per_workspace() {
    let first = WorkspaceIdentity::from_canonical(PathBuf::from(r"\\?\C:\work\a"));
    let second = WorkspaceIdentity::from_canonical(PathBuf::from(r"\\?\C:\work\b"));
    assert!(stabledge_wfp_helper::valid_profile_name(
        &first.profile_name
    ));
    assert!(first.profile_name.starts_with(PROFILE_PREFIX));
    assert_ne!(first.profile_name, second.profile_name);
    // `from_canonical` 不访问文件系统：同一目录的另一种写法得到同一个比较键、登记名和 profile，
    // `path` 按调用方给的原样保留（生产里只喂 `canonicalize` 的结果，见下一个用例）。
    let spelling = PathBuf::from(r"C:\WORK\A\");
    let other = WorkspaceIdentity::from_canonical(spelling.clone());
    assert_eq!(other.key, first.key);
    assert_eq!(other.digest, first.digest);
    assert_eq!(other.profile_name, first.profile_name);
    assert_eq!(other.path, spelling);
}

#[test]
fn resolve_folds_spellings_of_an_existing_dir_and_rejects_a_missing_one() {
    let tmp = tempfile::tempdir().unwrap();
    let real = tmp.path().join("Case Workspace");
    std::fs::create_dir_all(&real).unwrap();
    let base = WorkspaceIdentity::resolve(&real).unwrap();
    assert!(base.path.to_string_lossy().starts_with(VERBATIM_PREFIX));
    let text = real.to_string_lossy();
    for spelling in [
        text.to_uppercase(),
        text.to_lowercase(),
        format!("{text}\\"),
        format!("{VERBATIM_PREFIX}{text}"),
        format!("{VERBATIM_PREFIX}{}\\", text.to_uppercase()),
    ] {
        // 整个身份（含 `path`）都一致：canonicalize 按盘上实际大小写给出同一个 `\\?\` 路径。
        assert_eq!(
            WorkspaceIdentity::resolve(Path::new(&spelling)).unwrap(),
            base,
            "{spelling}"
        );
    }
    // 不存在的目录不给身份（运行按 `Setup` 失败），不会出现「同一工作区两种 path」。
    assert!(WorkspaceIdentity::resolve(&real.join("missing")).is_err());
}

fn short_name(path: &Path) -> Option<PathBuf> {
    use std::os::windows::ffi::OsStringExt;
    use windows::Win32::Storage::FileSystem::GetShortPathNameW;
    let wide = crate::security::sandbox::windows_acl_edit::wide(path.as_os_str());
    let mut buffer = vec![0_u16; SHORT_NAME_UNITS];
    let length = unsafe { GetShortPathNameW(PCWSTR(wide.as_ptr()), Some(buffer.as_mut_slice())) };
    let length = usize::try_from(length).ok()?;
    (length > 0 && length < buffer.len())
        .then(|| PathBuf::from(std::ffi::OsString::from_wide(&buffer[..length])))
}

#[test]
fn short_names_and_junctions_resolve_to_the_same_identity() {
    let tmp = tempfile::tempdir().unwrap();
    let real = tmp.path().join("Long Workspace Name");
    std::fs::create_dir_all(&real).unwrap();
    let base = WorkspaceIdentity::resolve(&real).unwrap();
    if let Some(short) = short_name(&real).filter(|short| short != &real) {
        assert_eq!(WorkspaceIdentity::resolve(&short).unwrap().key, base.key);
    }
    let link = tmp.path().join("link");
    let status = Command::new("cmd")
        .args(["/c", "mklink", "/J"])
        .arg(&link)
        .arg(&real)
        .output()
        .unwrap();
    assert!(status.status.success(), "mklink /J failed");
    assert_eq!(WorkspaceIdentity::resolve(&link).unwrap().key, base.key);
    std::fs::remove_dir(&link).unwrap();
}

#[test]
fn file_identity_survives_a_rename_and_locates_the_new_path() {
    let tmp = tempfile::tempdir().unwrap();
    let before = tmp.path().join("before");
    std::fs::create_dir_all(&before).unwrap();
    let identity = file_identity(&before).unwrap();
    let after = tmp.path().join("after");
    std::fs::rename(&before, &after).unwrap();
    assert_eq!(file_identity(&after).unwrap(), identity);
    let found = locate_by_identity(&before, identity).unwrap();
    assert_eq!(
        comparable(&found),
        comparable(&after.canonicalize().unwrap())
    );
    std::fs::remove_dir(&after).unwrap();
    assert!(locate_by_identity(&before, identity).is_none());
}
