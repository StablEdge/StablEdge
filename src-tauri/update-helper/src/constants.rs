//! 小程序用到的全部具名常量。代码里不出现裸数字和裸路径，要改只改这里。
//!
//! 注意「首版定了以后改不了」的那几样：用户可以从首版直接跳到以后任何一个版本，
//! 装新包的是旧版本里的小程序，所以下面标了【冻结】的常量等于对以后每一个包的永久要求。
//! 想放宽只能先发过渡版本，而且拦不住跳版本的人。

//!
//! 包名和由它推出的路径分两套：默认是官方版 stabledge；feature `me` 是个人版 stabledge-me，和官方包同机
//! 并存，路径一个也不重（和 scripts/linux/linux-product.mjs 的 layoutOf 同口径）。

/// 程序名，写在报错那一行的开头。
#[cfg(not(feature = "me"))]
pub const PROGRAM_NAME: &str = "stabledge-update-helper";
#[cfg(feature = "me")]
pub const PROGRAM_NAME: &str = "stabledge-me-update-helper";

// ---- 调用方式（只加不改：应用开着时用户自己升了包，会是旧宿主调新小程序） ----

/// 唯一的子命令。
pub const SUBCOMMAND_INSTALL: &str = "install";
/// 安装包的绝对路径。
pub const OPT_PACKAGE: &str = "--package";
/// 更新清单里的签名字符串原文。
pub const OPT_SIGNATURE: &str = "--signature";
/// pkexec 放进环境里的发起人 uid。
pub const ENV_PKEXEC_UID: &str = "PKEXEC_UID";
/// 绝对路径的第一个字节。
pub const PATH_ROOT_BYTE: u8 = b'/';
/// `--package` 的长度上限（字节），和内核的路径上限一致。
pub const MAX_PATH_BYTES: usize = 4096;
/// 【冻结】签名字符串的长度上限（字节）。现在的签名是 420 字节。
pub const MAX_SIGNATURE_BYTES: usize = 4096;
/// 签名字符串里除字母数字之外允许的字符（base64 字母表）。
pub const BASE64_EXTRA_BYTES: [u8; 3] = *b"+/=";

// ---- 大小和时间 ----

const MIB: u64 = 1024 * 1024;
const GIB: u64 = 1024 * MIB;
/// 【冻结】安装包大小上限。现在的包约 327 MB。只防有人让管理员拷一个巨大的文件，
/// 磁盘够不够另有检查。
pub const MAX_PACKAGE_BYTES: u64 = 2 * GIB;
/// 查磁盘时在需要的大小之外多留的余量。
pub const DISK_MARGIN_BYTES: u64 = 64 * MIB;
/// 装之前等包管理器空闲最多等多久（秒）。看哪几把锁见 constants_cmd.rs。
pub const PKG_LOCK_WAIT_SECS: u64 = 300;
/// 等的时候每隔多久看一次（秒）。
pub const PKG_LOCK_POLL_SECS: u64 = 2;
/// 交给 apt 自己等锁的时间（秒）。
pub const APT_LOCK_TIMEOUT_SECS: u32 = 30;
/// 查询类子进程最多等多久（秒）。安装那一步不设超时。
pub const QUERY_TIMEOUT_SECS: u64 = 30;
/// 结果里 `detail` 的长度上限（字符）。
pub const DETAIL_MAX_CHARS: usize = 2000;

// ---- 路径 ----

/// 管理员目录（root，700）。升级时不删，真卸载时由包的卸载脚本删。
#[cfg(not(feature = "me"))]
pub const ADMIN_CACHE_DIR: &str = "/var/cache/stabledge";
#[cfg(feature = "me")]
pub const ADMIN_CACHE_DIR: &str = "/var/cache/stabledge-me";
/// 管理员目录下放临时目录的地方（root，700）。
#[cfg(not(feature = "me"))]
pub const ADMIN_UPDATE_DIR: &str = "/var/cache/stabledge/update";
#[cfg(feature = "me")]
pub const ADMIN_UPDATE_DIR: &str = "/var/cache/stabledge-me/update";
/// 小程序自己的锁文件：同一时间只跑一个（两个形态各一把，互不等；包管理器的锁照样互斥）。
#[cfg(not(feature = "me"))]
pub const LOCK_FILE: &str = "/run/stabledge-update-helper.lock";
#[cfg(feature = "me")]
pub const LOCK_FILE: &str = "/run/stabledge-me-update-helper.lock";
/// 包的文件都装在它下面，查「装到哪个盘」时看它。
pub const INSTALL_ROOT_DIR: &str = "/usr";
/// apt 系前端的锁文件。只查不取。
pub const DPKG_FRONTEND_LOCK: &str = "/var/lib/dpkg/lock-frontend";
/// dnf 系装包时锁着的文件（rpm 的事务锁）。只查不取。
pub const RPM_TRANSACTION_LOCK: &str = "/usr/lib/sysimage/rpm/.rpm.lock";
pub const APT_GET: &str = "/usr/bin/apt-get";
pub const DPKG: &str = "/usr/bin/dpkg";
pub const DPKG_QUERY: &str = "/usr/bin/dpkg-query";
pub const DPKG_DEB: &str = "/usr/bin/dpkg-deb";
pub const RPM: &str = "/usr/bin/rpm";
pub const DNF: &str = "/usr/bin/dnf";
/// 临时目录里那份拷贝在验签通过之前的名字。
pub const STAGED_NAME: &str = "package.bin";
/// 认出类型之后改成的名字（apt、dnf 靠扩展名认本地文件）。
pub const STAGED_DEB_NAME: &str = "package.deb";
pub const STAGED_RPM_NAME: &str = "package.rpm";
/// 包管理器的输出接到临时目录里的这个文件。
pub const INSTALL_LOG_NAME: &str = "install.log";

// ---- 权限 ----

/// 小程序建的目录的权限。
pub const DIR_MODE: u32 = 0o700;
/// 小程序建的文件的权限。
pub const FILE_MODE: u32 = 0o600;
/// 文件创建掩码。
pub const UMASK: u32 = 0o077;
/// 已存在的管理员目录不允许带的权限位：同组可写、其他人可写。
pub const DIR_FORBIDDEN_MODE_BITS: u32 = 0o022;
/// root 的 uid。
pub const ROOT_UID: u32 = 0;

// ---- 子进程的环境（全部新建，不继承） ----

pub const ENV_PATH: &str = "PATH";
pub const CHILD_PATH: &str = "/usr/sbin:/usr/bin:/sbin:/bin";
pub const ENV_LANG: &str = "LANG";
pub const CHILD_LANG: &str = "C";
pub const ENV_DEBIAN_FRONTEND: &str = "DEBIAN_FRONTEND";
pub const CHILD_DEBIAN_FRONTEND: &str = "noninteractive";

// ---- 包 ----

/// 【冻结】包名。
#[cfg(not(feature = "me"))]
pub const PACKAGE_NAME: &str = "stabledge";
#[cfg(feature = "me")]
pub const PACKAGE_NAME: &str = "stabledge-me";
/// 【冻结】两种包里写的架构名。编译时的常量，不问系统。
pub const DEB_ARCH: &str = "amd64";
pub const RPM_ARCH: &str = "x86_64";
/// 【冻结】两种包的文件头。同一把密钥也签 Windows 包，文件头这一关就过不去。
pub const DEB_MAGIC: &[u8] = b"!<arch>\n";
pub const RPM_MAGIC: &[u8] = &[0xED, 0xAB, 0xEE, 0xDB];
/// deb 装好时的状态字样，必须一字不差。用户把包锁住不升时是 `hold ok installed`，不算装好，
/// 单独报（constants_cmd.rs 的 `DEB_STATUS_HOLD_PREFIX`）。
pub const DEB_STATUS_INSTALLED: &str = "install ok installed";
/// 【冻结】rpm 的 epoch 读出来（`%{EPOCHNUM}`）必须是它：没有 epoch 和明写 0 都打这个。
pub const RPM_EPOCH_ZERO: &str = "0";

// ---- 版本格式（【冻结】，规则见 version.rs，用例见 tests/version-cases.txt） ----

/// 版本号正好这么多段。
pub const VERSION_SEGMENTS: usize = 3;
/// 段与段之间的分隔符。
pub const SEGMENT_SEPARATOR: char = '.';
/// 每段最多这么多位。
pub const SEGMENT_MAX_DIGITS: usize = 9;
/// deb 写法里版本号和修订号之间的分隔符。
pub const REVISION_SEPARATOR: char = '-';
/// 修订号的范围。
pub const REVISION_MIN: u64 = 1;
pub const REVISION_MAX: u64 = 2_147_483_647;
/// 修订号最多这么多位（上限 2147483647 的位数）。
pub const REVISION_MAX_DIGITS: usize = 10;
/// 已装的 deb 没带修订号时当作这个修订（早期试打的包是这样）。
pub const REVISION_ABSENT: u32 = 0;

// ---- 内置公钥 ----

/// 更新签名的公钥，构建时从环境变量 `STABLEDGE_UPDATER_PUBKEY` 读（和主程序同一个变量），
/// 当普通字符串编进去，不压缩不拆开（打包要在产物里搜到它）。
///
/// release 构建没设这个变量会在这里编译失败。debug 构建没设能编，值是 `None`，
/// 这时小程序拒绝一切请求。
#[cfg(not(debug_assertions))]
pub const UPDATER_PUBKEY: Option<&str> = match option_env!("STABLEDGE_UPDATER_PUBKEY") {
    Some(key) => Some(key),
    None => panic!("release 构建必须设置环境变量 STABLEDGE_UPDATER_PUBKEY"),
};
#[cfg(debug_assertions)]
pub const UPDATER_PUBKEY: Option<&str> = option_env!("STABLEDGE_UPDATER_PUBKEY");
