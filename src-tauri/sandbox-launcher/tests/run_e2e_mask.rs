//! `run` 子命令的端到端测试（遮住目录）：`--mask` 真的经过 bwrap 以后，沙箱里看到什么、
//! 动得了什么，跑完以后磁盘上那几处是不是原样。运行前提和方式与 run_e2e.rs 相同（被测
//! 二进制从 STABLEDGE_SBX_E2E_BIN 读，全部用例默认忽略）：
//!
//! ```text
//! STABLEDGE_SBX_E2E_BIN=<路径> cargo test --test run_e2e_mask -- --ignored
//! ```
//!
//! 布置的是宿主的典型情形，只是把「主目录」换成测试自己的临时目录：整个目录可写地交给
//! 沙箱，里面有两处应用数据要遮，本次调用的临时目录在其中一处里面、单独交进来。
//! 不碰测试用户真的主目录。每条「遮住了」的结论都带一个不遮的对照。

#![cfg(all(target_os = "linux", target_arch = "x86_64"))]

mod support;

use std::ffi::OsString;
use std::fs;
use std::os::unix::fs::symlink;
use std::path::{Path, PathBuf};
use std::process::Output;

use support::e2e::*;
use support::*;

const SECRET: &str = "SECRET";
const OTHER_CALL: &str = "OTHER-CALL";

fn require_e2e() {
    let _ = e2e_bin();
    require(BWRAP);
    require(PYTHON);
    assert_eq!(
        probe_value(&e2e_bin(), "usable"),
        "yes",
        "被测二进制的 probe 应报可用"
    );
}

fn text(path: &Path) -> &str {
    path.to_str().expect("测试路径应是 UTF-8")
}

fn names_in(dir: &Path) -> Vec<String> {
    let entries = fs::read_dir(dir).expect("列目录");
    let mut names: Vec<String> = entries
        .map(|entry| entry.expect("读目录项").file_name())
        .map(|name| name.to_string_lossy().into_owned())
        .collect();
    names.sort();
    names
}

/// 假的主目录（就是 `E2eEnv` 的 `work`）和里面的几处：
///
/// ```text
/// work/.config/app/db                               要遮（应用数据）
/// work/.config/other/                               不遮，和被遮目录并排
/// work/.local/share/app/sandbox-tmp/call-other/     要遮（别的调用的临时目录）
/// work/.local/share/app/sandbox-tmp/call-me/        本次调用的临时目录，单独交进来
/// ```
struct Home {
    env: E2eEnv,
    config: PathBuf,
    app_config: PathBuf,
    app_data: PathBuf,
    call_temp: PathBuf,
}

impl Home {
    fn new(tag: &str) -> Self {
        let env = E2eEnv::new(tag);
        let work = env.work().to_path_buf();
        let config = work.join(".config");
        let app_config = config.join("app");
        let app_data = work.join(".local/share/app");
        let calls = app_data.join("sandbox-tmp");
        let call_temp = calls.join("call-me");
        for dir in [
            app_config.join("accounts"),
            config.join("other"),
            calls.join("call-other"),
            call_temp.clone(),
        ] {
            fs::create_dir_all(dir).expect("建测试目录");
        }
        fs::write(app_config.join("db"), SECRET).expect("写测试文件");
        fs::write(calls.join("call-other/secret"), OTHER_CALL).expect("写测试文件");
        Home {
            env,
            config,
            app_config,
            app_data,
            call_temp,
        }
    }

    fn work(&self) -> &Path {
        self.env.work()
    }

    /// 调用临时目录单独交进来；`masked` 时再把两处应用数据遮住。
    fn rules(&self, masked: bool) -> Vec<OsString> {
        let mut rules: Vec<OsString> = vec!["--rw".into(), self.call_temp.clone().into()];
        if masked {
            for dir in [&self.app_config, &self.app_data] {
                rules.push("--mask".into());
                rules.push(dir.into());
            }
        }
        rules
    }

    fn python(&self, net: &str, masked: bool, script: &str) -> Output {
        let args = ["-c", script, text(self.work()), text(&self.call_temp)];
        self.env
            .command_net(net, self.rules(masked), PYTHON, &args)
            .output()
            .expect("启动被测 stabledge-sandbox 失败")
    }

    /// 磁盘上那几处是不是还在原位、内容没变。
    fn assert_untouched(&self) {
        let db = fs::read_to_string(self.app_config.join("db"));
        assert_eq!(db.expect("应用数据应在原位"), SECRET);
        assert_eq!(names_in(&self.app_config), ["accounts", "db"]);
        let other = self.app_data.join("sandbox-tmp/call-other/secret");
        let other = fs::read_to_string(other);
        assert_eq!(other.expect("别的调用的临时目录应在原位"), OTHER_CALL);
        assert_eq!(names_in(&self.app_data), ["sandbox-tmp"]);
        // 上级目录没被改名：主目录下还是这三样加脚本自己建的那一个文件。
        let expected = [".config", ".local", "new.txt"];
        assert_eq!(names_in(self.work()), expected);
    }
}

/// 遮住以后脚本看到什么、动得了什么。脚本经命令行参数传给 python，注释只用 ASCII。
const MASKED_VIEW: &str = r#"
import ctypes, errno, os, sys
work, temp = sys.argv[1], sys.argv[2]
config = os.path.join(work, '.config')
app_config = os.path.join(config, 'app')
local = os.path.join(work, '.local')
share = os.path.join(local, 'share')
app_data = os.path.join(share, 'app')
calls = os.path.join(app_data, 'sandbox-tmp')

def expect(code, what, fn):
    try:
        fn()
    except OSError as err:
        if err.errno == code:
            return
        got = errno.errorcode.get(err.errno, str(err.errno))
        sys.exit('%s: want %s, got %s' % (what, errno.errorcode[code], got))
    sys.exit('%s: want %s, but it worked' % (what, errno.errorcode[code]))

def touch(path):
    with open(path, 'w') as f:
        f.write('x')

def umount(path):
    libc = ctypes.CDLL(None, use_errno=True)
    if libc.umount2(path.encode(), 0) != 0:
        raise OSError(ctypes.get_errno(), 'umount2')

# Hidden: the directories look empty, apart from this call's own temp directory.
if os.listdir(app_config):
    sys.exit('the masked config directory should look empty')
if os.listdir(app_data) != ['sandbox-tmp'] or os.listdir(calls) != ['call-me']:
    sys.exit('only this call should show up under the masked data directory')
expect(errno.ENOENT, 'read a masked file', lambda: open(os.path.join(app_config, 'db')))
other = os.path.join(calls, 'call-other', 'secret')
expect(errno.ENOENT, 'read another call', lambda: open(other))
# Read-only: nothing can be put into them (it would live in memory).
expect(errno.EROFS, 'write into a mask', lambda: touch(os.path.join(app_config, 'new')))
expect(errno.EROFS, 'add a call directory', lambda: os.mkdir(os.path.join(calls, 'x')))
# Pinned: neither the masked directories nor any parent can be moved or removed.
for path in (app_config, app_data, config, share, local):
    expect(errno.EBUSY, 'rename ' + path, lambda: os.rename(path, path + '-x'))
expect(errno.EBUSY, 'remove a mask', lambda: os.rmdir(app_config))
expect(errno.EPERM, 'unmount a mask', lambda: umount(app_config))
if os.listdir(app_config):
    sys.exit('the mask should still be there after the unmount attempt')
# Everything else in the workspace works as before.
touch(os.path.join(temp, 't'))
touch(os.path.join(work, 'new.txt'))
touch(os.path.join(config, 'other', 'new'))
"#;

fn masked_directories_are_out_of_reach(net: &str, tag: &str) {
    require_e2e();
    let home = Home::new(tag);
    let out = home.python(net, true, MASKED_VIEW);
    assert_success(&out, "被遮的目录应看不到、写不进、挪不走，别处照常");

    // 跑完以后磁盘上：被遮的两处原样在原位，没有多出东西；脚本写的三个文件落在该落的地方。
    home.assert_untouched();
    assert!(home.call_temp.join("t").is_file());
    assert!(home.config.join("other/new").is_file());
    assert_eq!(names_in(&home.config), ["app", "other"]);
}

#[test]
#[ignore = "需要已放行 user namespace 的启动器，见文件头说明"]
fn masked_directories_are_out_of_reach_without_network() {
    masked_directories_are_out_of_reach(NET_DENY, "e2e-mask-deny");
}

#[test]
#[ignore = "需要已放行 user namespace 的启动器，见文件头说明"]
fn masked_directories_are_out_of_reach_with_host_network() {
    masked_directories_are_out_of_reach(NET_HOST, "e2e-mask-host");
}

/// 对照：不遮时同一个脚本能做什么。读得到应用数据，还能把上级目录改名。
const UNMASKED_VIEW: &str = r#"
import os, sys
work = sys.argv[1]
config = os.path.join(work, '.config')
with open(os.path.join(config, 'app', 'db')) as f:
    if f.read() != sys.argv[3]:
        sys.exit('unexpected content')
os.rename(config, config + '-x')
"#;

#[test]
#[ignore = "需要已放行 user namespace 的启动器，见文件头说明"]
fn without_mask_the_same_directories_are_within_reach() {
    require_e2e();
    let home = Home::new("e2e-mask-off");
    let args = [
        "-c",
        UNMASKED_VIEW,
        text(home.work()),
        text(&home.call_temp),
        SECRET,
    ];
    let out = home.env.run(home.rules(false), PYTHON, &args);
    assert_success(&out, "不遮时应读得到应用数据、改得了上级目录的名字");
    // 应用数据已经不在应用找它的位置了：这就是 --mask 要挡住的事。
    assert!(!home.config.exists());
    assert!(home.work().join(".config-x/app/db").is_file());
}

/// 只读交进来的目录里遮一处：遮得住，上级也不会因为钉住变成可写。
const MASK_UNDER_READ_ONLY: &str = r#"
import errno, os, sys
parent = sys.argv[1]
if os.listdir(os.path.join(parent, 'hidden')):
    sys.exit('the masked directory should look empty')
with open(os.path.join(parent, 'keep')) as f:
    if f.read() != sys.argv[2]:
        sys.exit('the file next to the mask should be readable')
denied = (errno.EROFS, errno.EACCES, errno.EBUSY)
attempts = (
    ('write next to the mask', lambda: open(os.path.join(parent, 'new'), 'w')),
    ('rename the parent', lambda: os.rename(parent, parent + '-x')),
)
for what, fn in attempts:
    try:
        fn()
    except OSError as err:
        if err.errno in denied:
            continue
        sys.exit('%s: got %s' % (what, errno.errorcode.get(err.errno, err.errno)))
    sys.exit('%s: it worked' % what)
"#;

#[test]
#[ignore = "需要已放行 user namespace 的启动器，见文件头说明"]
fn mask_under_a_read_only_directory_stays_read_only() {
    require_e2e();
    let env = E2eEnv::new("e2e-mask-ro");
    let shared = env.tmp().subdir("shared");
    let parent = shared.join("a");
    let hidden = parent.join("hidden");
    fs::create_dir_all(&hidden).expect("建测试目录");
    fs::write(hidden.join("db"), SECRET).expect("写测试文件");
    fs::write(parent.join("keep"), SECRET).expect("写测试文件");

    let rules: [OsString; 4] = [
        "--ro".into(),
        shared.clone().into(),
        "--mask".into(),
        hidden.clone().into(),
    ];
    let args = ["-c", MASK_UNDER_READ_ONLY, text(&parent), SECRET];
    let out = env.run(rules, PYTHON, &args);
    assert_success(&out, "只读目录里遮一处：遮得住，旁边读得到、写不进");
    assert_eq!(names_in(&parent), ["hidden", "keep"]);
    assert_eq!(names_in(&hidden), ["db"]);
}

/// 目录不存在、或者有一级是符号链接：不执行，也不在磁盘上建任何东西。
#[test]
#[ignore = "需要已放行 user namespace 的启动器，见文件头说明"]
fn missing_or_symlinked_mask_is_refused_and_nothing_is_created() {
    require_e2e();
    require(TRUE);
    let home = Home::new("e2e-mask-refused");
    let cache = home.work().join(".cache");
    let link = home.work().join("link");
    symlink(&home.config, &link).expect("建符号链接");

    for dir in [cache.join("app"), link.join("app")] {
        let rules: [OsString; 2] = ["--mask".into(), dir.into()];
        let out = home.env.run(rules, TRUE, &[]);
        assert_failure(&out, 125, "SBX_ARGS_INVALID");
    }
    assert!(!cache.exists(), "不存在的目录不应被建出来");
    assert_eq!(names_in(home.work()), [".config", ".local", "link"]);
}
