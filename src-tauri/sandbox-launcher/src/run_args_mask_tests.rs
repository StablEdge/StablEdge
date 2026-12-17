//! `run` 的 `--mask` 选项：只查写法（规则和缘由见 mask.rs）。目录本身的检查在 mask_tests.rs，
//! 命令行怎么拼在 bwrap_cmd_mask_tests.rs。

use super::*;

use crate::args::parse_inner;

const TAIL: [&str; 6] = ["--net", "deny", "--cwd", "/tmp/work", "--", "/usr/bin/true"];

const HOME: &str = "/home/u";
const APP_DATA: &str = "/home/u/.local/share/app";

fn parse_with(extra: &[&str]) -> Result<RunArgs, SbxError> {
    let items = extra.iter().chain(TAIL.iter()).map(OsString::from);
    parse_run(items.collect())
}

fn assert_rejected(extra: &[&str]) {
    match parse_with(extra) {
        Err(SbxError::ArgsInvalid(_)) => {}
        other => panic!("期望 ArgsInvalid，实际 {other:?}，参数 {extra:?}"),
    }
}

fn masks_of(extra: &[&str]) -> Vec<PathBuf> {
    match parse_with(extra) {
        Ok(parsed) => parsed.mask,
        Err(error) => panic!("应能解析，实际 {error:?}，参数 {extra:?}"),
    }
}

fn paths(items: &[&str]) -> Vec<PathBuf> {
    items.iter().map(PathBuf::from).collect()
}

/// 主目录交进沙箱、应用数据目录遮住，后面再接 `more`。
fn masked_home<'a>(more: &[&'a str]) -> Vec<&'a str> {
    let mut extra = vec!["--rw", HOME, "--mask", APP_DATA];
    extra.extend_from_slice(more);
    extra
}

#[test]
fn mask_defaults_to_empty() {
    assert!(masks_of(&["--rw", HOME]).is_empty());
}

#[test]
fn masks_are_collected_in_order_and_normalized() {
    let extra = [
        "--rw",
        HOME,
        "--mask",
        "/home/u//.local/share/app/",
        "--mask",
        "/home/u/.cache/app",
    ];
    let parsed = parse_with(&extra).expect("应能解析");
    assert_eq!(parsed.mask, paths(&[APP_DATA, "/home/u/.cache/app"]));
    // 它不混进交给沙箱的那几类路径：内层的规则里没有它。
    assert_eq!(parsed.inner.rw, paths(&[HOME]));
    assert!(parsed.inner.ro.is_empty() && parsed.inner.rx.is_empty());
}

#[test]
fn the_same_mask_given_twice_counts_once() {
    // 宿主是从框架要来几处目录再交过来的，其中两处是同一个目录很常见。写法不同也算同一个。
    let extra = [
        "--rw",
        HOME,
        "--mask",
        APP_DATA,
        "--mask",
        "/home/u/.cache/app",
        "--mask",
        "/home/u/.local//share/app/",
    ];
    assert_eq!(masks_of(&extra), paths(&[APP_DATA, "/home/u/.cache/app"]));
}

#[test]
fn mask_needs_a_value() {
    let items = ["--rw", HOME, "--net", "deny", "--cwd", "/tmp", "--mask"];
    match parse_run(items.iter().map(OsString::from).collect()) {
        Err(SbxError::ArgsInvalid(_)) => {}
        other => panic!("期望 ArgsInvalid，实际 {other:?}"),
    }
    assert_rejected(&["--rw", HOME, "--mask", ""]);
}

#[test]
fn mask_follows_the_bind_path_rules() {
    // 和 --ro / --rx / --rw 同一套：绝对路径，不含 . 和 ..，不是 /，不在 /proc、/dev 下面。
    for path in [
        "home/u/x",
        "/home/u/../u/x",
        "/home/u/./x",
        "/",
        "/proc/self",
        "/dev",
        "/dev/shm",
    ] {
        assert_rejected(&["--rw", HOME, "--mask", path]);
    }
}

#[test]
fn mask_must_sit_below_a_path_handed_to_the_sandbox() {
    // 三类路径下面都可以遮。
    for option in ["--ro", "--rx", "--rw"] {
        let masks = masks_of(&[option, "/srv/data", "--mask", "/srv/data/a/b"]);
        assert_eq!(masks, paths(&["/srv/data/a/b"]));
    }
    // 选项的先后不影响结论。
    assert_eq!(masks_of(&["--mask", APP_DATA, "--rw", HOME]).len(), 1);

    // 什么都没交进来。
    assert_rejected(&["--mask", APP_DATA]);
    // 在别处。
    assert_rejected(&["--rw", HOME, "--mask", "/home/v/x"]);
    // 按分量比较：/home/u-x 不在 /home/u 下面。
    assert_rejected(&["--rw", HOME, "--mask", "/home/u-x/y"]);
    // 是某条路径的上级，自己不在任何一条下面。
    assert_rejected(&["--rw", "/home/u/work", "--mask", HOME]);
}

#[test]
fn mask_cannot_also_be_handed_to_the_sandbox() {
    // 又要给又要遮，自相矛盾。即使它同时在另一条路径下面也不行。
    assert_rejected(&["--rw", HOME, "--mask", HOME]);
    for option in ["--ro", "--rx", "--rw"] {
        assert_rejected(&["--ro", "/home", option, HOME, "--mask", HOME]);
        assert_rejected(&["--mask", HOME, option, HOME, "--ro", "/home"]);
    }
}

#[test]
fn masks_cannot_be_nested() {
    let inside = "/home/u/.local/share/app/webview";
    assert_rejected(&masked_home(&["--mask", inside]));
    assert_rejected(&["--rw", HOME, "--mask", inside, "--mask", APP_DATA]);
    // 中间隔着一条单独交进来的路径也不行：规则只有一句「不能一个在另一个下面」。
    let call = "/home/u/.local/share/app/call";
    let deep = "/home/u/.local/share/app/call/x";
    assert_rejected(&masked_home(&["--rw", call, "--mask", deep]));

    // 并排的不算嵌套；按分量比较，app-cache 不在 app 下面。
    let sibling = "/home/u/.local/share/app-cache";
    let masks = masks_of(&masked_home(&["--mask", sibling]));
    assert_eq!(masks, paths(&[APP_DATA, sibling]));
}

#[test]
fn paths_inside_a_mask_can_still_be_handed_in() {
    // 宿主的放法：每次调用的临时目录在应用数据目录里面，单独用 --rw 交进来；Skill 自己的
    // 文件也在里面，用 --ro 交进来。
    let call = "/home/u/.local/share/app/sandbox-tmp/call-1";
    let skill = "/home/u/.local/share/app/skills/demo";
    let extra = masked_home(&["--rw", call, "--ro", skill]);
    let parsed = parse_with(&extra).expect("应能解析");
    assert_eq!(parsed.mask, paths(&[APP_DATA]));
    assert_eq!(parsed.inner.rw, paths(&[HOME, call]));
    assert_eq!(parsed.inner.ro, paths(&[skill]));
}

#[test]
fn shm_dir_and_cwd_may_sit_inside_a_mask() {
    // --shm-dir 是宿主上的源目录，沙箱里它只出现在 /dev/shm；--cwd 是不是够得着由挂载的
    // 结果说了算（够不着时 bwrap 自己会失败），这里都不管。
    let call = "/home/u/.local/share/app/sandbox-tmp/call-1";
    let shm = "/home/u/.local/share/app/sandbox-tmp/call-1/shm";
    let extra = masked_home(&["--rw", call, "--shm-dir", shm]);
    let parsed = parse_with(&extra).expect("应能解析");
    assert_eq!(parsed.shm_dir, Some(PathBuf::from(shm)));
    assert_eq!(parsed.mask, paths(&[APP_DATA]));

    let items = [
        "--rw",
        HOME,
        "--mask",
        APP_DATA,
        "--net",
        "deny",
        "--cwd",
        APP_DATA,
        "--",
        "/usr/bin/true",
    ];
    let parsed = parse_run(items.iter().map(OsString::from).collect());
    assert!(parsed.is_ok(), "{parsed:?}");
}

#[test]
fn inner_does_not_accept_mask() {
    // --mask 只属于 run：遮住是外层用挂载做的，内层收不到它，收到了就按不认识的选项报。
    let items = ["--mask", "/var/x", "--net", "deny", "--", "/usr/bin/true"];
    match parse_inner(items.iter().map(OsString::from).collect()) {
        Err(SbxError::ArgUnknown(option)) => assert_eq!(option, "--mask"),
        other => panic!("期望 ArgUnknown，实际 {other:?}"),
    }
}
