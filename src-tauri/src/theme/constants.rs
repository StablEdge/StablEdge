//! 用户主题（`.sdt`）的格式常量与资源上限。数字的出处是《全量可自定义主题方案》3.3 / 3.4。
//! 前端同名常量由 codegen 带出，改这里要同步跑 `scripts/user-theme-codegen.mjs`。

const KIB: u64 = 1024;
const MIB: u64 = 1024 * KIB;

pub const THEME_FORMAT: &str = "stabledge-theme";
/// 宿主认识的最高 manifest 版本；更高的包拒绝并提示更新应用。
pub const THEME_SCHEMA_VERSION: u32 = 1;
pub const ACTIVE_SCHEMA_VERSION: u32 = 1;
#[cfg(feature = "gui")]
pub const META_SCHEMA_VERSION: u32 = 1;
#[cfg(feature = "gui")]
pub const LOGIN_SOURCE_SCHEMA_VERSION: u32 = 1;

pub const THEMES_DIR: &str = "themes";
#[cfg(feature = "gui")]
pub const LOGIN_THEME_DIR: &str = "login-theme";
pub const MANIFEST_FILE: &str = "manifest.json";
pub const META_FILE: &str = "meta.json";
pub const ACTIVE_FILE: &str = "active.json";
#[cfg(feature = "gui")]
pub const SOURCE_FILE: &str = "source.json";
pub const PREVIEW_FILE: &str = "preview.png";
pub const ICON_FILE: &str = "icon.png";
pub const ASSETS_DIR: &str = "assets";
#[cfg(feature = "gui")]
pub const STAGING_PREFIX: &str = ".staging-";
#[cfg(feature = "gui")]
pub const TRASH_PREFIX: &str = ".trash-";
#[cfg(feature = "gui")]
pub const STAGING_RAW_DIR: &str = "raw";
#[cfg(feature = "gui")]
pub const STAGING_THEME_DIR: &str = "theme";
pub const TMP_SUFFIX: &str = ".tmp";
pub const THEME_PACKAGE_EXTENSION: &str = "sdt";

/// 主题 id：`t` + 16 位小写十六进制，由宿主生成，作者写的 id 只作展示。
pub const THEME_ID_PREFIX: &str = "t";
pub const THEME_ID_HEX_LEN: usize = 16;
#[cfg(feature = "gui")]
pub const STAGING_SUFFIX_HEX_LEN: usize = 12;

// ---- 包与条目 ----
pub const MAX_MANIFEST_BYTES: u64 = 256 * KIB;
pub const MAX_ENTRIES: usize = 400;
pub const MAX_COMPRESSION_RATIO: u64 = 100;
/// 字体和视频以外的资源解压后合计上限。
pub const MAX_NON_STREAM_ASSET_BYTES: u64 = 80 * MIB;
pub const MAX_ENTRY_DEPTH: usize = 3;
/// 磁盘剩余空间按解压后大小 × 11 / 10 预留。
#[cfg(feature = "gui")]
pub const DISK_RESERVE_NUMERATOR: u64 = 11;
#[cfg(feature = "gui")]
pub const DISK_RESERVE_DENOMINATOR: u64 = 10;

// ---- 图片 ----
pub const MAX_IMAGE_SOURCE_BYTES: u64 = 20 * MIB;
pub const MAX_IMAGE_DIMENSION: u32 = 8192;
/// 解码内存上限：8192² RGBA 再留一点余量。
pub const IMAGE_DECODE_MAX_ALLOC: u64 = 320 * MIB;
pub const BACKGROUND_MAX_EDGE: u32 = 2560;
pub const JPEG_QUALITY: u8 = 85;
pub const MAX_REGION_IMAGES: usize = 6;
pub const PREVIEW_MAX_WIDTH: u32 = 1280;
pub const PREVIEW_MAX_HEIGHT: u32 = 800;
pub const THEME_ICON_MAX_EDGE: u32 = 512;
pub const WINDOW_ICON_EDGE: u32 = 256;

// ---- 图标 ----
pub const MAX_SVG_BYTES: u64 = 64 * KIB;
pub const MAX_ICON_PNG_BYTES: u64 = 256 * KIB;
pub const ICON_PNG_MAX_EDGE: u32 = 256;
pub const MAX_ICONS: usize = 400;
pub const MAX_SVG_DEPTH: usize = 32;
pub const MAX_SVG_ELEMENTS: usize = 4096;

// ---- 字体与视频（大小不限） ----
pub const MAX_FONTS: usize = 2;
pub const MAX_VIDEOS: usize = 4;
/// 超过这个大小的视频在导入报告里提示「较大」，不拦。
pub const LARGE_VIDEO_HINT_BYTES: u64 = 100 * MIB;
pub const MAX_FONT_NAME_TABLE_BYTES: u64 = MIB;
pub const MAX_FONT_TABLES: usize = 512;

// ---- manifest 取值 ----
pub const MAX_TEXT_CHARS: usize = 200;
pub const MAX_LOCALES: usize = 16;
pub const MAX_LOCALE_TAG_CHARS: usize = 16;
pub const MAX_TOKEN_VALUE_CHARS: usize = 256;
pub const MAX_SHADOW_LAYERS: usize = 3;
pub const MAX_SHADOW_OFFSET_PX: f64 = 64.0;
pub const MAX_SHADOW_BLUR_PX: f64 = 96.0;
pub const MAX_SHADOW_SPREAD_PX: f64 = 64.0;
pub const TYPE_OFFSET_MIN: i32 = -2;
pub const TYPE_OFFSET_MAX: i32 = 4;
pub const TYPE_SCALE_STEPS: &[&str] = &["micro", "caption", "body", "body-lg", "subtitle", "title"];

// ---- 布局 ----
pub const SIDEBAR_WIDTH_MIN: f64 = 200.0;
pub const SIDEBAR_WIDTH_MAX: f64 = 360.0;
pub const COMPOSER_MIN_HEIGHT_MIN: f64 = 40.0;
pub const COMPOSER_MIN_HEIGHT_MAX: f64 = 72.0;
pub const BUBBLE_MAX_WIDTH_MIN: f64 = 60.0;
pub const BUBBLE_MAX_WIDTH_MAX: f64 = 100.0;
pub const MAX_CHAT_COLUMN_CHARS: usize = 32;
pub const WORKSPACE_MAX_DEPTH: usize = 6;
pub const WORKSPACE_MAX_LEAVES: usize = 12;
pub const WORKSPACE_RATIO_MIN: f64 = 0.1;
pub const WORKSPACE_RATIO_MAX: f64 = 0.9;
pub const WORKSPACE_MAX_PLUGIN_SLOTS: usize = 1;
#[cfg(feature = "gui")]
pub const MAX_LAYOUT_BACKUP_BYTES: usize = 64 * 1024;
pub const MAX_LAYOUT_SECTION_BYTES: usize = 64 * 1024;

// ---- 区块背景（照《皮肤常量化方案》10.4 / 10.5） ----
pub const REGION_OPACITY_MIN: f64 = 0.2;
pub const REGION_OPACITY_MAX: f64 = 1.0;
pub const REGION_BLUR_MAX: f64 = 24.0;
pub const REGION_VEIL_MAX: f64 = 0.95;
pub const REGION_FOCUS_MAX: f64 = 100.0;
/// 主题明暗两套都设了 AI 回复底板（直写颜色且不透明度 > 0）时放宽的面纱下限（用户 12-01）。
pub const REGION_VEIL_FLOORS_WITH_PANEL: &[(&str, f64)] = &[("conversation", 0.0)];
pub const ASSISTANT_PANEL_BG_TOKEN: &str = "--assistant-message-bg";
/// 区块名与面纱下限。
pub const REGION_VEIL_FLOORS: &[(&str, f64)] = &[
    ("app", 0.35),
    ("conversation", 0.72),
    ("file", 0.6),
    ("editor", 0.72),
    ("terminal", 0.72),
    ("page", 0.6),
];
pub const REGION_FITS: &[&str] = &["cover", "contain"];
pub const LOGIN_VEIL_MIN: f64 = 0.3;
pub const LOGIN_VEIL_MAX: f64 = 1.0;

// ---- 激活状态 ----
#[cfg(feature = "gui")]
pub const MAX_HISTORY: usize = 5;

// ---- 读资源 ----
#[cfg(feature = "gui")]
pub const MAX_ASSET_READ_BYTES: u64 = 8 * MIB;
/// 导入进度事件的最小间隔。
#[cfg(feature = "gui")]
pub const PROGRESS_INTERVAL_MS: u64 = 100;
/// `ui_theme_inspect` 内联预览图的原始字节上限（与 theme-peek 一致）。
pub const INSPECT_PREVIEW_MAX_BYTES: u64 = MIB;
