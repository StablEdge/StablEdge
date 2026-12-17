//! 全部常量集中在这里。CLSID 和注册表路径必须和 `src-tauri/windows/hooks.nsi` 里的同名定义一致，
//! check-bundle-theme-shell 的测试会对两边做比对。

use std::time::Duration;
use windows_core::GUID;

/// 缩略图类 `{799DD6F3-0F7F-487D-9BB3-BEDDE4A5E3E2}`（`IThumbnailProvider`，跑在 dllhost 隔离进程）。
pub const CLSID_THUMBNAIL: GUID = GUID::from_u128(0x799dd6f3_0f7f_487d_9bb3_bedde4a5e3e2);
/// 悬停提示类 `{197C930B-95EF-4A4A-BBF4-E15BB2030D73}`（`IQueryInfo`，跑在 explorer 进程内）。
pub const CLSID_INFOTIP: GUID = GUID::from_u128(0x197c930b_95ef_4a4a_bbf4_e15bb2030d73);

/// 运行期止血开关所在键（HKCU）。值是 DWORD，非 0 即关闭对应功能。
pub const SETTINGS_KEY: &str = "Software\\StablEdge\\ThemeShell";
pub const DISABLE_THUMBNAIL_VALUE: &str = "DisableThumbnail";
pub const DISABLE_INFOTIP_VALUE: &str = "DisableInfoTip";
pub const SWITCH_OFF: u32 = 0;

/// 每次打开一个包，IStream / 文件句柄上累计最多读这么多字节。
pub const READ_BUDGET_BYTES: u64 = 4 * 1024 * 1024;
/// PNG 宽或高超过它就不解码（解码缓冲上限 2048×2048×4 = 16 MB）。
pub const MAX_DECODE_EDGE: u32 = 2048;
/// 输出像素固定为 32 位 BGRA。
pub const BYTES_PER_PIXEL: usize = 4;
/// png 解码器内部缓冲的上限，和最大解码尺寸同量级。
pub const DECODE_LIMIT_BYTES: usize =
    (MAX_DECODE_EDGE as usize) * (MAX_DECODE_EDGE as usize) * BYTES_PER_PIXEL;
/// 资源管理器请求的 cx 再大，HBITMAP 也只按这个边长建。
pub const MAX_THUMBNAIL_EDGE: u32 = 1024;
/// 32 位自顶向下 DIB 的固定参数。
pub const DIB_PLANES: u16 = 1;
pub const DIB_BITS_PER_PIXEL: u16 = 32;

/// 悬停提示：UI 线程最多等工作线程这么久。
pub const INFOTIP_TIMEOUT: Duration = Duration::from_millis(300);
pub const INFOTIP_WORKER_NAME: &str = "stabledge-theme-infotip";
/// 悬停提示没有额外标志（`QIF_CACHED` 等都不用）。
pub const INFOTIP_FLAGS: u32 = 0;
/// 比这大的文件不读（视频主题包等）。
pub const MAX_PACKAGE_BYTES: u64 = 2 * 1024 * 1024 * 1024;

/// 文件属性位（winnt.h）。这里自己定义，路径过滤能写成不依赖系统调用的纯函数。
pub const FILE_ATTRIBUTE_REPARSE_POINT: u32 = 0x0000_0400;
pub const FILE_ATTRIBUTE_OFFLINE: u32 = 0x0000_1000;
pub const FILE_ATTRIBUTE_RECALL_ON_OPEN: u32 = 0x0004_0000;
pub const FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS: u32 = 0x0040_0000;
/// 任一位存在就不读：符号链接 / 联接，以及会触发云下载的占位文件。
pub const SKIP_ATTRIBUTES: u32 = FILE_ATTRIBUTE_REPARSE_POINT
    | FILE_ATTRIBUTE_OFFLINE
    | FILE_ATTRIBUTE_RECALL_ON_OPEN
    | FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS;

/// 打开文件的共享方式：读、写、删除都放行，悬停时不妨碍用户删除或改名。
pub const FILE_SHARE_READ: u32 = 0x0000_0001;
pub const FILE_SHARE_WRITE: u32 = 0x0000_0002;
pub const FILE_SHARE_DELETE: u32 = 0x0000_0004;
pub const SHARE_ALL: u32 = FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE;
/// 打开时不触发云回调，碰到重解析点打开链接本身而不是目标。
pub const FILE_FLAG_OPEN_REPARSE_POINT: u32 = 0x0020_0000;
pub const FILE_FLAG_OPEN_NO_RECALL: u32 = 0x0010_0000;
pub const OPEN_FLAGS: u32 = FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_OPEN_NO_RECALL;

/// `GetDriveTypeW` 的返回值（winbase.h）：未知、无根目录、网络盘、光驱都不读。
pub const DRIVE_UNKNOWN: u32 = 0;
pub const DRIVE_NO_ROOT_DIR: u32 = 1;
pub const DRIVE_REMOTE: u32 = 4;
pub const DRIVE_CDROM: u32 = 5;

/// 路径前缀。比较时不区分大小写。
pub const UNC_PREFIX: &str = "\\\\";
pub const UNC_PREFIX_FORWARD: &str = "//";
pub const VERBATIM_PREFIX: &str = "\\\\?\\";
pub const VERBATIM_UNC_PREFIX: &str = "\\\\?\\unc\\";
pub const DEVICE_PREFIX: &str = "\\\\.\\";
/// WebDAV 重定向器路径里会出现的片段，以及 URL 形式。
pub const WEBDAV_MARKERS: [&str; 4] = ["@ssl", "davwwwroot", "http:", "https:"];
pub const DRIVE_SEPARATOR: char = ':';
pub const PATH_SEPARATOR: char = '\\';
/// 取文件名时两种分隔符都认。
pub const PATH_SEPARATORS: [char; 2] = [PATH_SEPARATOR, '/'];

/// 悬停文本格式：第一行「名称 · 作者 · 版本」，第二行描述。
pub const TIP_SEPARATOR: &str = " · ";
pub const TIP_LINE_BREAK: char = '\n';
pub const TIP_INNER_SPACE: &str = " ";
pub const MAX_TIP_LINE_CHARS: usize = 200;
pub const TIP_ELLIPSIS: char = '…';

/// 系统 UI 语言读不出来时用它去 manifest 里找名称（找不到还会回落到任意一个）。
pub const FALLBACK_LOCALE: &str = "en";
/// `LOCALE_NAME_MAX_LENGTH`（含结尾 NUL）。
pub const LOCALE_NAME_CAPACITY: usize = 85;
/// `LCIDToLocaleName` 的 dwFlags：不加标志，拿到的是 `zh-CN` 这种完整名，正好对上 manifest 的键。
pub const LOCALE_NAME_FLAGS: u32 = 0;
