//! 调外部程序用到的具名常量：怎么起子进程、查询命令的参数和输出格式、安装命令的参数、
//! 看哪几把锁。程序的路径、时间和大小上限在 constants.rs。
//!
//! 每条命令的参数都是写死的数组，不拼调用方给的任何内容；唯一拼进去的是管理员目录里那份
//! 拷贝的路径，它由小程序自己生成。

use crate::constants::{DPKG_FRONTEND_LOCK, RPM_TRANSACTION_LOCK};

// ---- 起子进程 ----

/// 子进程的工作目录。不沿用调用方的。
pub const CHILD_CWD: &str = "/";
/// 查询类子进程的标准输出接到临时目录里的这个文件（不用管道，不用线程也不会堵住）。
pub const QUERY_CAPTURE_NAME: &str = "query.out";
/// 查询的输出最多读这么多字节。正常只有几十个字节。
pub const QUERY_OUTPUT_MAX_BYTES: u64 = 64 * 1024;
/// 等查询类子进程结束时每隔多久看一次（毫秒）。
pub const QUERY_POLL_MILLIS: u64 = 50;
/// 临时目录名的模板，末尾六个 X 由系统换成随机字符（mkdtemp 的约定）。
pub const STAGE_DIR_TEMPLATE: &str = "stage-XXXXXX";
/// 验签时每次读这么多字节。
pub const READ_CHUNK_BYTES: usize = 64 * 1024;
/// 认文件头时读开头这么多字节（两种文件头里长的那个的长度）。
pub const MAGIC_PROBE_BYTES: u64 = 8;
/// 包管理器的输出只读最后这么多字节（结果里的 `detail` 再从中截最后一段）。
pub const INSTALL_LOG_TAIL_BYTES: u64 = 8 * 1024;

// ---- 查询输出的写法 ----

/// 我们给的查询格式里，字段之间用制表符隔开。
pub const FIELD_SEPARATOR: char = '\t';
/// 查询工具输出末尾的换行。只去一个（version.rs 见到任何空白都拒）。
pub const LINE_END: char = '\n';
/// 大小类字段最多这么多位数字。
pub const SIZE_MAX_DIGITS: usize = 15;

// ---- deb：查已装的、读包里写的、让 dpkg 再比一次版本 ----

/// `dpkg-query -W --showformat=… stabledge`：打出「状态<制表符>版本」。没装时退出码是 1。
pub const DPKG_QUERY_ARGS: [&str; 2] = ["-W", "--showformat=${Status}\\t${Version}"];
/// 上一次安装后脚本失败留下的状态。实测这时再装更高修订能装上，所以装之前放它过去；
/// 装完确认时不放（仍要求正好是 `DEB_STATUS_INSTALLED`）。
pub const DEB_STATUS_HALF_CONFIGURED: &str = "install ok half-configured";
/// 状态以它开头（第一个词是 `hold`，带着后面的空格比）：用户用 `apt-mark hold` 把包锁住不升。
/// 后两个词是什么都按「锁住」报：不解除的话 apt 什么都不肯动（实测 `apt-get install -y`
/// 退出码 100，版本不变）。
pub const DEB_STATUS_HOLD_PREFIX: &str = "hold ";
/// `dpkg-deb -f <包> 字段…`：一次要多个字段时每行是「字段名: 值」。
pub const DPKG_DEB_FIELD_ARG: &str = "-f";
pub const DEB_FIELD_PACKAGE: &str = "Package";
pub const DEB_FIELD_VERSION: &str = "Version";
pub const DEB_FIELD_ARCH: &str = "Architecture";
pub const DEB_FIELD_INSTALLED_SIZE: &str = "Installed-Size";
/// 一次问这四项。
pub const DEB_QUERY_FIELDS: [&str; 4] = [
    DEB_FIELD_PACKAGE,
    DEB_FIELD_VERSION,
    DEB_FIELD_ARCH,
    DEB_FIELD_INSTALLED_SIZE,
];
/// 字段名和值之间的分隔。
pub const DEB_FIELD_DELIMITER: &str = ": ";
/// deb 的安装后大小以 KiB 记。
pub const DEB_INSTALLED_SIZE_UNIT_BYTES: u64 = 1024;
/// `dpkg --compare-versions <新> gt <已装>`：成立时退出码 0。
pub const DPKG_COMPARE_ARG: &str = "--compare-versions";
pub const DPKG_COMPARE_GREATER: &str = "gt";

// ---- rpm：查已装的、读包里写的 ----

/// `rpm -q --qf … stabledge`：每个已装的版本一行「VERSION<制表符>RELEASE」。没装时退出码是 1，
/// 标准输出是一句「package … is not installed」。
pub const RPM_QUERY_INSTALLED_ARGS: [&str; 3] = ["-q", "--qf", "%{VERSION}\\t%{RELEASE}\\n"];
/// `rpm -qp --qf … <包>`。字段不能用方括号括起来（方括号在查询格式里是遍历数组）。
/// `EPOCHNUM` 在没有 epoch 时打 0（`EPOCH` 打的是 `(none)`）。签过名、没导入公钥的包会在标准
/// 错误多打一行警告，退出码仍是 0，所以只读标准输出。
/// 安装后大小用 `LONGSIZE`（64 位；`SIZE` 在 4 GiB 以上的包里没有）。11-23 小程序在 Fedora
/// 43、44、45 的容器里拿只有几个字节的测试包真跑过、装上了，小包上它打得出数字。
pub const RPM_QUERY_FILE_ARGS: [&str; 3] = [
    "-qp",
    "--qf",
    "%{NAME}\\t%{EPOCHNUM}\\t%{VERSION}\\t%{RELEASE}\\t%{ARCH}\\t%{LONGSIZE}\\n",
];
/// 上面那个格式打出来的字段数。
pub const RPM_FILE_FIELDS: usize = 6;

// ---- 安装命令（全程序只有 install.rs 一处用） ----

/// apt-get 的固定参数，后面再跟「交给 apt 自己等锁」的选项和拷贝的路径。
/// 不带允许降级的选项。`--no-remove`：装它不许卸掉别的包。两个 `--force-conf*`：用户改过的
/// 配置文件保持原样，不停下来问。
pub const APT_INSTALL_ARGS: [&str; 7] = [
    "install",
    "-y",
    "--no-remove",
    "-o",
    "Dpkg::Options::=--force-confdef",
    "-o",
    "Dpkg::Options::=--force-confold",
];
/// 交给 apt 自己等锁的选项名，值是 `APT_LOCK_TIMEOUT_SECS`。
pub const APT_OPTION_ARG: &str = "-o";
pub const APT_LOCK_TIMEOUT_KEY: &str = "DPkg::Lock::Timeout";
/// dnf 的固定参数，后面跟拷贝的路径。不带允许降级、跳过签名检查的选项。
/// `skip_if_unavailable`：有软件源连不上时跳过它，不让整次安装失败（星号是字面量，不经 shell）。
pub const DNF_INSTALL_ARGS: [&str; 3] = ["install", "-y", "--setopt=*.skip_if_unavailable=1"];

// ---- 装之前看哪几把锁（只查不取） ----

/// apt 系：只看前端那一把。直接跑 `dpkg -i` 的人拿的是另一把，交给 apt 自己等。
pub const DEB_BUSY_LOCKS: &[&str] = &[DPKG_FRONTEND_LOCK];
/// dnf 系：看 rpm 的事务锁。11-23 在 Fedora 43、44、45 的容器里实测：这个文件平时就在、没人
/// 锁；另一个 dnf 装包时上面有写锁，用我们的查法（`F_GETLK`）看得到。只验了「对方卡在安装后
/// 脚本里」这一个时刻，对方还在下载、算依赖时有没有锁不知道。`/run/dnf/rpmtransaction.lock`
/// 不能看：第二个 dnf 一来这个路径就被删掉重建。
///
/// 这一步只是少让用户白等，不靠它保证什么：没等到就调 dnf 时各版本表现不一（实测 43 马上
/// 失败，44、45 一直等到对方装完）。
pub const RPM_BUSY_LOCKS: &[&str] = &[RPM_TRANSACTION_LOCK];
