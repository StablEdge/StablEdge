//! 遮住名单里和符号链接、还不存在的目录有关的用例。假的系统在
//! `linux_mask_test_support.rs`，经 `linux_mask_tests.rs` 取。

use std::path::PathBuf;

use super::tests::{machine, paths, planned, FakeDisk, APP_CONFIG, CALL_TEMP, HOME, WORKSPACE};
use super::{missing_inside, Refusal};

type Missing = Result<Vec<PathBuf>, Refusal>;

fn missing(disk: &FakeDisk, protected: &[&str], roots: &[&str]) -> Missing {
    missing_inside(&paths(protected), &paths(roots), disk.look())
}

#[test]
fn masks_are_real_paths() {
    // 要护住的目录按带链接的写法给，链接在沙箱看不到的地方。
    let mut disk = machine();
    disk.links.push(("/cfg", "/home/u/.config"));
    let plan = planned(&disk, &["/cfg/app"], &[HOME]);
    assert_eq!(plan, Ok(paths(&[APP_CONFIG])));
    // 和按真实路径给的是同一个，只遮一次。
    let plan = planned(&disk, &["/cfg/app", APP_CONFIG], &[HOME]);
    assert_eq!(plan, Ok(paths(&[APP_CONFIG])));
}

#[test]
fn link_the_script_could_replace_is_refused() {
    // `~/.config` 是指到别处的链接，主目录当工作区：链接自己在工作区里。
    let mut disk = machine();
    disk.dirs.push("/data/config/app");
    disk.links.push(("/home/u/.config", "/data/config"));

    // 链接指到的地方没交进沙箱：脚本看不到那份数据，但能把链接换成自己建的目录。
    let plan = planned(&disk, &[APP_CONFIG], &[HOME]);
    assert_eq!(plan, Err(Refusal::LinkInsideRoot));
    // 指到的地方也交进去了，一样不行。
    let plan = planned(&disk, &[APP_CONFIG], &[HOME, "/data"]);
    assert_eq!(plan, Err(Refusal::LinkInsideRoot));
    // 工作区不包住那个链接时不碍事：指到的地方看不到就不遮，看得到就按真实路径遮。
    let plan = planned(&disk, &[APP_CONFIG], &[WORKSPACE]);
    assert_eq!(plan, Ok(Vec::new()));
    let plan = planned(&disk, &[APP_CONFIG], &[WORKSPACE, "/data"]);
    assert_eq!(plan, Ok(paths(&["/data/config/app"])));
}

#[test]
fn last_level_being_a_link_counts_too() {
    // 要护住的目录自己就是链接。
    let mut disk = machine();
    disk.dirs.push("/data/app-config");
    disk.links.push((APP_CONFIG, "/data/app-config"));
    let plan = planned(&disk, &[APP_CONFIG], &[HOME]);
    assert_eq!(plan, Err(Refusal::LinkInsideRoot));
    let plan = planned(&disk, &[APP_CONFIG], &[WORKSPACE]);
    assert_eq!(plan, Ok(Vec::new()));
}

#[test]
fn link_on_the_way_to_a_links_target_counts_too() {
    // `/opt/x` 在工作区外面，指到工作区里的 `a/b`；`a` 自己又是工作区里的链接，指到 `c`。
    // 脚本换不掉 `/opt/x`，但换得掉 `a`：应用按 `/opt/x/app` 读到的就成了脚本放的东西。
    let disk = FakeDisk {
        dirs: vec!["/home/u/ws/c/b/app"],
        links: vec![
            ("/opt/x", "/home/u/ws/a/b"),
            ("/home/u/ws/a", "/home/u/ws/c"),
        ],
        ..FakeDisk::default()
    };
    let plan = planned(&disk, &["/opt/x/app"], &["/home/u/ws"]);
    assert_eq!(plan, Err(Refusal::LinkInsideRoot));
    // 交进去的路径不包住中途那个链接时不碍事，按真实路径遮。
    let plan = planned(&disk, &["/opt/x/app"], &["/home/u/ws/c"]);
    assert_eq!(plan, Ok(paths(&["/home/u/ws/c/b/app"])));
}

#[test]
fn directory_behind_a_linked_root_is_refused() {
    // 主目录本身是链接，工作区按带链接的写法给。
    let disk = FakeDisk {
        dirs: vec!["/data/home/u/.config/app", "/srv/other", "/usr/lib64"],
        links: vec![("/home/u", "/data/home/u"), ("/lib64", "/usr/lib64")],
        ..FakeDisk::default()
    };

    let plan = planned(&disk, &[APP_CONFIG], &[HOME, "/usr", "/lib64"]);
    assert_eq!(plan, Err(Refusal::BehindLinkedRoot));
    // 真实路径也交进去了也一样：链接名下面那一处遮不了。
    let plan = planned(&disk, &[APP_CONFIG], &["/data/home/u", HOME]);
    assert_eq!(plan, Err(Refusal::BehindLinkedRoot));
    // 经链接交进去的路径里没有要护住的目录时不碍事（`/lib64` 每次调用都是这样）。
    let plan = planned(&disk, &["/srv/other"], &[HOME, "/usr", "/lib64"]);
    assert_eq!(plan, Ok(Vec::new()));
    // 调用方先把工作区解析成真实路径再给，就能遮。
    let plan = planned(&disk, &[APP_CONFIG], &["/data/home/u"]);
    assert_eq!(plan, Ok(paths(&["/data/home/u/.config/app"])));
}

#[test]
fn missing_directory_is_placed_by_its_real_parent() {
    // 位置按存在的那一级上级的真实路径算：`/cache` 是指到别处的链接。
    let absent = "/cache/not-yet/app";
    let disk = FakeDisk {
        dirs: vec![HOME, "/data/cache", "/usr"],
        links: vec![("/cache", "/data/cache")],
        ..FakeDisk::default()
    };
    let plan = planned(&disk, &[absent], &[HOME, "/usr"]);
    assert_eq!(plan, Ok(Vec::new()));
    assert_eq!(missing(&disk, &[absent], &[HOME, "/usr"]), Ok(Vec::new()));

    let plan = planned(&disk, &[absent], &[HOME, "/data"]);
    assert_eq!(plan, Err(Refusal::ProtectedMissing));
    // 要先建出来的就是那个真实位置。
    let to_create = missing(&disk, &[absent], &[HOME, "/data"]);
    assert_eq!(to_create, Ok(paths(&["/data/cache/not-yet/app"])));
}

#[test]
fn missing_inside_lists_only_what_a_root_covers() {
    let absent = "/home/u/.cache/not-yet/app";
    // 在的、不在但沙箱看不到的，都不用建；同一个只列一次。
    let wanted = [APP_CONFIG, absent, "/opt/none/app", absent];
    let list = missing(&machine(), &wanted, &[HOME, CALL_TEMP]);
    assert_eq!(list, Ok(paths(&[absent])));
    let list = missing(&machine(), &wanted, &[WORKSPACE]);
    assert_eq!(list, Ok(Vec::new()));
}

#[test]
fn missing_inside_reports_what_cannot_be_looked_up() {
    let list = missing(&machine(), &["relative/app"], &[HOME]);
    assert_eq!(list, Err(Refusal::ProtectedUnresolved));
    let list = missing(&machine(), &[APP_CONFIG], &["/srv/missing"]);
    assert_eq!(list, Err(Refusal::RootUnresolved));
}
