//! 壁纸垫底的环境变量、gsettings 键、图片参数与原因码；改口径只改这里。

use std::time::Duration;

/// 排障 / 测试入口：值为 [`ENV_OVERRIDE_OFF`] 时关闭，为文件路径时直接用这张图。
pub const ENV_OVERRIDE: &str = "STABLEDGE_BACKDROP_WALLPAPER";
pub const ENV_OVERRIDE_OFF: &str = "off";
/// 形如 `GNOME` / `ubuntu:GNOME`，冒号分隔，不分大小写。
pub const ENV_CURRENT_DESKTOP: &str = "XDG_CURRENT_DESKTOP";
pub const DESKTOP_SEPARATOR: char = ':';
/// 目前只认 GNOME 系桌面：其他桌面的壁纸设置存放位置各不相同。
pub const SUPPORTED_DESKTOP: &str = "GNOME";

pub const GSETTINGS_PROGRAM: &str = "gsettings";
pub const GSETTINGS_GET: &str = "get";
/// gsettings 正常几十毫秒内返回；dconf / D-Bus 卡住时不能拖住调用方。
pub const GSETTINGS_TIMEOUT: Duration = Duration::from_secs(2);
pub const GSETTINGS_POLL_INTERVAL: Duration = Duration::from_millis(10);

pub const SCHEMA_INTERFACE: &str = "org.gnome.desktop.interface";
pub const KEY_COLOR_SCHEME: &str = "color-scheme";
pub const COLOR_SCHEME_DARK: &str = "prefer-dark";
pub const SCHEMA_BACKGROUND: &str = "org.gnome.desktop.background";
pub const KEY_PICTURE_URI: &str = "picture-uri";
pub const KEY_PICTURE_URI_DARK: &str = "picture-uri-dark";
pub const KEY_PICTURE_OPTIONS: &str = "picture-options";
/// `picture-options` 为它表示桌面不显示图片，只有纯色 / 渐变。
pub const PICTURE_OPTIONS_NONE: &str = "none";

pub const FILE_URI_PREFIX: &str = "file://";
/// `file://localhost/...` 与 `file:///...` 等价。
pub const FILE_URI_LOCALHOST: &str = "localhost";
pub const PATH_ROOT: char = '/';
pub const PERCENT: u8 = b'%';
pub const HEX_RADIX: u32 = 16;
/// GNOME 的幻灯片壁纸是一份 XML 描述，不是图片。
pub const SLIDESHOW_EXTENSION: &str = "xml";

/// 参与解码的原文件上限：8K PNG 也在这之内，更大的不读。
pub const SOURCE_MAX_BYTES: u64 = 64 * 1024 * 1024;
/// 解码时允许的最大边长，挡住伪造头部声明的超大尺寸。
pub const DECODE_MAX_DIMENSION: u32 = 16_384;
/// 解码缓冲区上限，挡住解压炸弹；够解 8K RGBA16。
pub const DECODE_MAX_ALLOC: u64 = 256 * 1024 * 1024;
/// 先缩到长边这么大再模糊：模糊后细节全无，前端铺满窗口时再放大也看不出差别。
pub const OUTPUT_MAX_EDGE: u32 = 256;
/// 高斯模糊 sigma 与长边之比；256 长边时约 13 像素，接近 Mica 的模糊程度。
pub const BLUR_SIGMA_PER_EDGE: f32 = 0.05;
pub const BLUR_SIGMA_MIN: f32 = 1.0;
pub const OUTPUT_JPEG_QUALITY: u8 = 70;
pub const DATA_URL_PREFIX: &str = "data:image/jpeg;base64,";

/// `sourceKey` 的输入版本：图片参数变了就改它，前端会换图。
pub const SOURCE_KEY_VERSION: &str = "backdrop-wallpaper/1";
/// 取摘要前多少字节（十六进制后翻倍）。
pub const SOURCE_KEY_BYTES: usize = 16;
/// 进程内按 `sourceKey` 缓存的条数：亮 / 暗各一张。
pub const CACHE_CAPACITY: usize = 2;

/// 原因码：稳定字符串，进日志与返回体。
pub mod reason {
    pub const OK: &str = "ok";
    #[cfg(not(target_os = "linux"))]
    pub const NOT_LINUX: &str = "not_linux";
    pub const DISABLED_BY_ENV: &str = "disabled_by_env";
    pub const DESKTOP_UNSUPPORTED: &str = "desktop_unsupported";
    pub const GSETTINGS_UNAVAILABLE: &str = "gsettings_unavailable";
    pub const PICTURE_DISABLED: &str = "picture_disabled";
    pub const PICTURE_UNSET: &str = "picture_unset";
    pub const URI_UNSUPPORTED: &str = "uri_unsupported";
    pub const URI_INVALID: &str = "uri_invalid";
    pub const SLIDESHOW_UNSUPPORTED: &str = "slideshow_unsupported";
    pub const FILE_MISSING: &str = "file_missing";
    pub const FILE_TOO_LARGE: &str = "file_too_large";
    pub const FILE_UNREADABLE: &str = "file_unreadable";
    pub const FORMAT_UNSUPPORTED: &str = "format_unsupported";
    pub const DECODE_FAILED: &str = "decode_failed";
    pub const ENCODE_FAILED: &str = "encode_failed";
    pub const TASK_FAILED: &str = "task_failed";
}

/// WebP 解码前预检用到的固定布局，取自 WebP 容器规范与 VP8 / VP8L 码流头。
pub mod webp {
    /// `RIFF` + u32 长度 + `WEBP`，第一个 chunk 紧随其后。
    pub const FILE_HEADER_LEN: usize = 12;
    pub const WEBP_MAGIC_OFFSET: usize = 8;
    pub const WEBP_MAGIC: [u8; 4] = *b"WEBP";
    /// chunk 头是 fourcc + u32 小端长度；长度为奇数时补 1 字节对齐到偶数。
    pub const FOURCC_LEN: usize = 4;
    pub const CHUNK_HEADER_LEN: usize = 8;
    pub const CHUNK_ALIGN: usize = 2;
    pub const FOURCC_VP8: [u8; 4] = *b"VP8 ";
    pub const FOURCC_VP8L: [u8; 4] = *b"VP8L";
    pub const FOURCC_VP8X: [u8; 4] = *b"VP8X";
    pub const FOURCC_ANMF: [u8; 4] = *b"ANMF";
    pub const FOURCC_ALPH: [u8; 4] = *b"ALPH";
    pub const U16_LEN: usize = 2;
    pub const U24_LEN: usize = 3;
    pub const U32_LEN: usize = 4;
    /// VP8X 画布、ANMF 帧与 VP8L 的宽高都存「实际值 - 1」。
    pub const STORED_MINUS_ONE: u32 = 1;
    /// VP8 / VP8L 的宽高各占 14 位。
    pub const DIMENSION_BITS: u32 = 14;
    pub const DIMENSION_MASK: u32 = (1 << DIMENSION_BITS) - 1;
    /// VP8：3 字节帧标签（bit0 为 0 才是关键帧）+ 3 字节起始码 + u16 宽、高。
    pub const VP8_INTERFRAME_FLAG: u8 = 0x01;
    pub const VP8_SYNC_OFFSET: usize = 3;
    pub const VP8_SYNC_CODE: [u8; 3] = [0x9d, 0x01, 0x2a];
    pub const VP8_WIDTH_OFFSET: usize = 6;
    pub const VP8_HEIGHT_OFFSET: usize = 8;
    /// VP8L：1 字节签名，之后按小端位序是 14 位宽、14 位高。
    pub const VP8L_SIGNATURE: u8 = 0x2f;
    pub const VP8L_SIZE_OFFSET: usize = 1;
    /// VP8X：1 字节标志 + 3 字节保留，之后是 u24 画布宽、高。
    pub const VP8X_WIDTH_OFFSET: usize = 4;
    pub const VP8X_HEIGHT_OFFSET: usize = 7;
    /// ANMF：u24 的 x/2、y/2、宽、高，再是 u24 时长与 1 字节标志，之后才是帧码流。
    pub const ANMF_X_OFFSET: usize = 0;
    pub const ANMF_Y_OFFSET: usize = 3;
    pub const ANMF_WIDTH_OFFSET: usize = 6;
    pub const ANMF_HEIGHT_OFFSET: usize = 9;
    pub const ANMF_OFFSET_SCALE: u32 = 2;
    pub const ANMF_HEADER_LEN: usize = 16;
    /// 解码缓冲区按 RGBA8 估算：带 alpha 的帧与动画画布都是每像素 4 字节。
    pub const BYTES_PER_PIXEL: u64 = 4;
}
