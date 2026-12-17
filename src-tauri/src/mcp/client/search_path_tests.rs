use super::*;
use crate::mcp::constants_launch::PATH_LIST_SEPARATOR;
use crate::runtime_bin::{node_exe, npm_global_bin_dir};
use tempfile::tempdir;

/// 小写：定位时拼成 `npx` + 扩展名，路径比较区分大小写，须与伪造的 `npx.cmd` 一致。
pub(crate) const TEST_PATHEXT: &str = ".exe;.cmd";
const NPX: &str = "npx";
const NPX_SHIM_WINDOWS: &str = "npx.cmd";
const OTHER_ENV: (&str, &str) = ("TEMP", "C:\\tmp");
const HOST_PATH_KEY_MIXED_CASE: &str = "Path";

/// 伪造的安装包资源目录：按平台布局放一个 npx 入口（Windows `node\npx.cmd`），返回它的路径。
pub(crate) fn fake_bundled_npx(resource_dir: &Path) -> PathBuf {
    let node_dir = node_exe(resource_dir)
        .parent()
        .expect("node dir")
        .to_path_buf();
    std::fs::create_dir_all(&node_dir).unwrap();
    write_npx(&node_dir)
}

/// 在 `dir` 里放一个 npx 入口（Windows 为 `.cmd` shim），返回它的路径。
pub(crate) fn write_npx(dir: &Path) -> PathBuf {
    let file = dir.join(if cfg!(windows) { NPX_SHIM_WINDOWS } else { NPX });
    std::fs::write(&file, b"").unwrap();
    file
}

fn text(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

#[test]
fn without_resource_dir_falls_back_to_host_path() {
    let host = tempdir().unwrap();
    let user = tempdir().unwrap();
    let search = SearchPath::compose(
        None,
        user.path(),
        Some(text(host.path())),
        Some(TEST_PATHEXT.into()),
    );
    assert_eq!(search.path, Some(text(host.path())));
    assert_eq!(search.pathext.as_deref(), Some(TEST_PATHEXT));
}

#[test]
fn bundled_runtime_is_appended_after_host_path() {
    let res = tempdir().unwrap();
    let host = tempdir().unwrap();
    let user = tempdir().unwrap();
    let npx = fake_bundled_npx(res.path());
    let search = SearchPath::compose(Some(res.path()), user.path(), Some(text(host.path())), None);
    let joined = search.path.expect("path");
    let parts: Vec<&str> = joined.split(PATH_LIST_SEPARATOR).collect();
    assert_eq!(parts.first().copied(), Some(text(host.path()).as_str()));
    assert_eq!(
        parts.last().copied(),
        Some(text(npx.parent().unwrap()).as_str())
    );
}

#[test]
fn bundled_npx_is_found_when_host_path_has_none() {
    let res = tempdir().unwrap();
    let host = tempdir().unwrap();
    let user = tempdir().unwrap();
    let npx = fake_bundled_npx(res.path());
    let host_only = SearchPath::compose(
        None,
        user.path(),
        Some(text(host.path())),
        Some(TEST_PATHEXT.into()),
    );
    assert_eq!(host_only.resolve(NPX), None);
    let search = SearchPath::compose(
        Some(res.path()),
        user.path(),
        Some(text(host.path())),
        Some(TEST_PATHEXT.into()),
    );
    assert_eq!(search.resolve(NPX), Some(npx));
}

#[test]
fn host_command_wins_over_bundled_one() {
    let res = tempdir().unwrap();
    let host = tempdir().unwrap();
    let user = tempdir().unwrap();
    fake_bundled_npx(res.path());
    let system_npx = write_npx(host.path());
    let search = SearchPath::compose(
        Some(res.path()),
        user.path(),
        Some(text(host.path())),
        Some(TEST_PATHEXT.into()),
    );
    assert_eq!(search.resolve(NPX), Some(system_npx));
}

/// 顺序：宿主 PATH → npm 全局 prefix → 随包运行时；两处都有同名命令时先命中 prefix 里的。
#[test]
fn npm_prefix_sits_between_host_path_and_bundled_runtime() {
    let res = tempdir().unwrap();
    let host = tempdir().unwrap();
    let user = tempdir().unwrap();
    let bundled = fake_bundled_npx(res.path());
    let prefix = npm_global_bin_dir(user.path());
    std::fs::create_dir_all(&prefix).unwrap();
    let installed = write_npx(&prefix);
    let search = SearchPath::compose(
        Some(res.path()),
        user.path(),
        Some(text(host.path())),
        Some(TEST_PATHEXT.into()),
    );
    let joined = search.path.clone().expect("path");
    let parts: Vec<&str> = joined.split(PATH_LIST_SEPARATOR).collect();
    let expected = [
        text(host.path()),
        text(&prefix),
        text(bundled.parent().unwrap()),
    ];
    assert_eq!(
        parts,
        expected.iter().map(String::as_str).collect::<Vec<_>>()
    );
    assert_eq!(search.resolve(NPX), Some(installed));
}

#[test]
fn child_env_replaces_path_case_insensitively() {
    let search = SearchPath {
        path: Some("injected".into()),
        pathext: None,
    };
    let host = vec![
        (HOST_PATH_KEY_MIXED_CASE.to_owned(), "original".to_owned()),
        (OTHER_ENV.0.to_owned(), OTHER_ENV.1.to_owned()),
    ];
    let env = search.child_env(host.into_iter());
    let paths: Vec<&(String, String)> = env
        .iter()
        .filter(|(key, _)| key.eq_ignore_ascii_case(ENV_PATH))
        .collect();
    assert_eq!(paths, vec![&(ENV_PATH.to_owned(), "injected".to_owned())]);
    assert!(env
        .iter()
        .any(|(key, value)| key == OTHER_ENV.0 && value == OTHER_ENV.1));
}
