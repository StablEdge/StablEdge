//! stabledge-update-helper：Linux 上装应用内更新的提权小程序。
//!
//! 宿主下好更新包以后这样调它（授权框由 pkexec 弹，只能用户本人点）：
//!
//! ```text
//! pkexec /usr/libexec/stabledge/stabledge-update-helper install \
//!     --package <绝对路径> --signature <签名字符串>
//! ```
//!
//! 它以管理员身份做一件事：确认这个包是我们签的、是这个产品的、比已装的新，然后交给
//! apt-get 或 dnf 装上。它只装包，不联网，不重启应用，不删调用方的文件。
//!
//! 它防的是：本机一个普通权限的程序，想借它以管理员身份装上不是我们发布的东西，或者读到、
//! 弄坏它本来碰不到的东西。所以调用方给的每一样东西都不可信，步骤的先后不能调：
//!
//! | 步 | 做什么 | 在哪 |
//! |---|---|---|
//! | 0 | 确认自己是管理员身份、读 `PKEXEC_UID`、查参数、确认构建里有公钥 | identity.rs、args.rs |
//! | 1 | 清空环境变量（之后每个子进程的环境都是新建的）| identity.rs |
//! | 2 | 加锁，同一时间只跑一个 | sys.rs |
//! | 3 | 核对管理员目录，清上次的残留 | staging.rs |
//! | 4 | 按发起人的身份打开调用方的文件，在描述符上核对，拷进管理员目录 | staging.rs |
//! | 5 | 验签 | verify.rs |
//! | 6 | 核对包：类型、包名、架构、版本、磁盘 | package.rs、package_parse.rs、version.rs |
//! | 7 | 等包管理器空闲，安装 | install.rs |
//! | 8 | 装完再查一次已装的版本 | install.rs |
//! | 9 | 清理，解锁，输出一行结果 | flow.rs、report.rs |
//!
//! **第 5 步通过之前，不调任何外部程序去碰这个文件，也不解析它的内容。** 调包管理器安装的
//! 地方全程序只有一处。整个顺序写在 flow.rs 的一个函数里；碰系统的动作收在 sys.rs 的接口后面，
//! 外部程序的参数在 constants_cmd.rs。
//!
//! 结果是标准输出上的一行 JSON 加退出码，见 report.rs。
//!
//! # 以后改不了的东西
//!
//! 装新包的是用户机器里旧版本带的小程序，用户可以从首版直接跳到任何一个新版。所以这个
//! 程序对包做的每一条检查（版本写法、包名、公钥、文件头、架构名、大小上限……）都等于对以后
//! 每一个包的永久要求，见 constants.rs 里标了【冻结】的常量。调用参数和退出码只加不改，
//! 是另一个原因：应用开着时用户自己升了包，会是旧宿主调新小程序。
//!
//! 只支持 Linux x86_64。静态链接后不得调用「按名字查用户」「解析主机名」这一类函数
//! （glibc 静态链接时它们要在运行时再去加载系统的库），身份只比数字 uid。

#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
mod args;
#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
mod constants;
#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
mod constants_cmd;
#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
mod flow;
#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
mod identity;
#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
mod install;
#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
mod package;
#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
mod package_parse;
#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
mod report;
#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
mod staging;
#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
mod sys;
#[cfg(all(test, target_os = "linux", target_arch = "x86_64"))]
mod test_support;
#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
mod verify;
#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
mod version;

#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
mod linux_main {
    use crate::constants::{ENV_PKEXEC_UID, MAX_PACKAGE_BYTES, UPDATER_PUBKEY};
    use crate::flow::{self, Request};
    use crate::identity;
    use crate::sys::{Layout, RealSystem};

    pub fn main() -> ! {
        // 环境变量只在这里读这一个，主流程第 1 步就把环境清空。
        let request = Request {
            euid: identity::effective_uid(),
            pkexec_uid: std::env::var_os(ENV_PKEXEC_UID),
            raw_args: std::env::args_os().skip(1).collect(),
            pubkey: UPDATER_PUBKEY,
            max_package_bytes: MAX_PACKAGE_BYTES,
        };
        let report = flow::run(request, &Layout::production(), &RealSystem);
        report.emit_and_exit()
    }
}

#[cfg(all(target_os = "linux", target_arch = "x86_64"))]
fn main() {
    linux_main::main();
}

/// 其他平台只编出一个报错退出的空壳，让 Windows / macOS 上对这个 crate 做 `cargo check`
/// 时不会因为找不到 Linux 专属符号而报一堆错。
#[cfg(not(all(target_os = "linux", target_arch = "x86_64")))]
fn main() {
    use std::io::Write;
    /// 空壳的退出码。不在小程序的结果表里，也避开 pkexec 用的 126、127。
    const EXIT_PLATFORM_UNSUPPORTED: i32 = 125;
    let mut err = std::io::stderr().lock();
    let _ = writeln!(err, "stabledge-update-helper: 只支持 Linux x86_64");
    std::process::exit(EXIT_PLATFORM_UNSUPPORTED);
}
