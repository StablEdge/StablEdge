//! 本地路径「长什么样才收」，每种系统一份。
//!
//! `file://` URL 本身的检查（主机名、编码过的分隔符、多出来的斜杠）各系统都一样，在 [`super::url`]；
//! 这里只放随系统变的那一段：路径从哪起头、每一段名字里不许有什么。范围判定不在这里（见
//! [`super::FileAccessJudge`]）。
//!
//! - `drive`：Windows。路径必须从盘符起头；设备名、备用数据流、末尾的点和空格这些 Windows 才有的
//!   别名写法在这里拒。
//! - `rooted`：没有盘符的系统（Linux、macOS）。路径必须从根 `/` 起头；没有上面那些别名写法，
//!   段名里只拒控制字符。
//!
//! 两份对外是同样的四个名字，调用方不判断系统。

#[cfg(windows)]
mod drive;
#[cfg(not(windows))]
mod rooted;

#[cfg(windows)]
pub use drive::{check_local_path, check_path_root, check_url_shape, UNMAPPABLE_URL};
#[cfg(not(windows))]
pub use rooted::{check_local_path, check_path_root, check_url_shape, UNMAPPABLE_URL};
