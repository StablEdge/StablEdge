pub(super) const MAX_TOPBAR_ITEMS: usize = 16;
/// `workers[].host_only_methods` 上限（项 / 单项字符），与 manifest.schema.json 一致。
pub(super) const MAX_HOST_ONLY_METHODS: usize = 16;
pub(super) const MAX_HOST_ONLY_METHOD_CHARS: usize = 128;
pub(super) const MIN_TOPBAR_WIDTH: u16 = 48;
pub(super) const MAX_TOPBAR_WIDTH: u16 = 600;
pub(super) const MIN_TOPBAR_REFRESH_SECONDS: u32 = 1;
pub(super) const MAX_TOPBAR_REFRESH_SECONDS: u32 = 300;

// 0.4.5 出现位置（与 plugin/protocol/v3/manifest.schema.json 一致）。
pub(super) const MAX_WINDOWS: usize = 8;
pub(super) const MAX_PAGES: usize = 1;
pub(super) const MAX_PROFILE_ITEMS: usize = 2;
pub(super) const MAX_PROFILE_MENU_ITEMS: usize = 6;
pub(super) const MAX_EDITORS: usize = 8;
pub(super) const MAX_WINDOW_LAYOUTS: usize = 8;
pub(super) const MAX_EDITOR_EXTENSIONS: usize = 16;
pub(super) const MAX_EDITOR_EXTENSION_CHARS: usize = 16;
pub(super) const MAX_WINDOW_TITLE_CHARS: usize = 80;
pub(super) const MAX_EDITOR_TITLE_CHARS: usize = 80;
pub(super) const MAX_PAGE_TITLE_CHARS: usize = 32;
pub(super) const MAX_PROFILE_LABEL_CHARS: usize = 32;
/// 有框外壳（app / system）的宽高下限，逻辑像素。运行时 `plugin::window::spec` 复用。
pub(crate) const MIN_FRAMED_WINDOW_DIMENSION: u32 = 120;
/// 无框外壳（none）的宽高下限：悬浮小球等形态需要更小的窗口。
pub(crate) const MIN_FRAMELESS_WINDOW_DIMENSION: u32 = 48;
pub(super) const MAX_WINDOW_DIMENSION: u32 = 3840;
/// 网页窗口 `content.url` 上限（字符）。
pub(super) const MAX_WEB_URL_CHARS: usize = 2048;
/// 网页窗口 `content.allowed_origins` 上限（项）。
pub(super) const MAX_WEB_ALLOWED_ORIGINS: usize = 16;

// 新对话示例卡（与 plugin/protocol/v3/manifest.schema.json 一致）。动态卡与静态卡同一套上限。
pub(crate) const MAX_STARTER_CARDS: usize = 3;
pub(crate) const MAX_STARTER_LABEL_CHARS: usize = 40;
pub(crate) const MAX_STARTER_PROMPT_CHARS: usize = 2000;
pub(crate) const MAX_STARTER_METHOD_CHARS: usize = 80;
pub(crate) const STARTER_METHOD_PREFIX: &str = "starter.";
pub(crate) const STARTER_PRIORITY_RANGE: std::ops::RangeInclusive<i32> = -100..=100;
pub(crate) const STARTER_GRADIENT_STOPS: std::ops::RangeInclusive<usize> = 2..=3;
pub(crate) const MAX_STARTER_GRADIENT_ANGLE: u16 = 359;
pub(crate) const MIN_STARTER_REFRESH_SECONDS: u32 = 300;
pub(crate) const MAX_STARTER_REFRESH_SECONDS: u32 = 86_400;
pub(crate) const DEFAULT_STARTER_REFRESH_SECONDS: u32 = 600;
/// 背景图只收这几种扩展名；安装时还按文件头核对（见 `plugin::starter_image`）。
pub(crate) const STARTER_IMAGE_EXTENSIONS: &[&str] = &["png", "jpg", "jpeg", "webp"];
// 示例卡「查看」浮层（0.4.6）：按钮文字、透传给页面的 ref、浮层尺寸（逻辑像素）。
pub(crate) const MAX_STARTER_VIEW_LABEL_CHARS: usize = 12;
pub(crate) const MAX_STARTER_VIEW_REF_BYTES: usize = 256;
pub(crate) const STARTER_VIEW_MIN_WIDTH: u32 = 320;
pub(crate) const STARTER_VIEW_MAX_WIDTH: u32 = 640;
pub(crate) const STARTER_VIEW_MIN_HEIGHT: u32 = 240;
pub(crate) const STARTER_VIEW_MAX_HEIGHT: u32 = 720;
pub(crate) const STARTER_VIEW_DEFAULT_WIDTH: u32 = 420;
pub(crate) const STARTER_VIEW_DEFAULT_HEIGHT: u32 = 520;

// 对话包裹（0.4.6，与 plugin/protocol/v3/manifest.schema.json 一致）。只设防卡死的上限，
// 超限拒绝、不截断；运行时 `plugin_chat_chip_resolve` 的 overrides 用同一套。
pub(crate) const MAX_CHAT_CHIPS: usize = 16;
pub(crate) const MAX_CHAT_CHIP_TITLE_CHARS: usize = 40;
pub(crate) const MAX_CHAT_CHIP_DESCRIPTION_CHARS: usize = 200;
pub(crate) const MAX_CHAT_CHIP_TEXT_CHARS: usize = 2000;
pub(crate) const MAX_CHAT_CHIP_FILES: usize = 10;
pub(crate) const MAX_CHAT_CHIP_LABEL_CHARS: usize = 40;
pub(crate) const MAX_CHAT_CHIP_REF_CHARS: usize = 256;
const MIB: u64 = 1024 * 1024;
pub(crate) const CHAT_CHIP_ICON_MAX_BYTES: u64 = MIB;
pub(crate) const CHAT_CHIP_FILE_MAX_BYTES: u64 = 32 * MIB;
/// 一个包裹（一次放入）的附件合计上限。
pub(crate) const CHAT_CHIP_FILES_TOTAL_MAX_BYTES: u64 = 64 * MIB;
