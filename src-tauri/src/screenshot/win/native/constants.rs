//! 原生覆盖层（Windows）的常量。

use windows::core::{w, PCWSTR};
use windows::Win32::UI::WindowsAndMessaging::WM_APP;

/// UI 线程名（崩溃转储和调试器里认得出来）。
pub(super) const UI_THREAD_NAME: &str = "stabledge-screenshot-ui";
/// UI 线程栈：显式给定，不依赖链接器 /STACK 的缺省值。消息处理里嵌着 D2D / DirectWrite / WIC 调用和
/// 系统回调，0.4.6 在缺省栈上出过 0xc00000fd，这里按 4 MB 留足余量。
pub(super) const UI_THREAD_STACK_BYTES: usize = 4 * 1024 * 1024;

/// 覆盖窗口的窗口类名；W② 的窗口吸附按它滤掉覆盖层自己。
pub(super) const WINDOW_CLASS_NAME: PCWSTR = w!("StablEdgeScreenshotOverlay");

/// 线程消息：会话结束，销毁全部覆盖窗口并退出消息循环。
pub(super) const WM_SESSION_CLOSE: u32 = WM_APP + 1;
/// 线程消息：已有会话时又触发截图，把覆盖层提到前面。
pub(super) const WM_SESSION_RAISE: u32 = WM_APP + 2;
/// 线程消息：宿主拒了这次提交，显示失败提示。
pub(super) const WM_COMMIT_REJECTED: u32 = WM_APP + 3;
/// 线程消息：阻塞线程编好了结果（见 `commit.rs`）。
pub(super) const WM_EXPORT_READY: u32 = WM_APP + 4;
/// 线程消息：窗口过程当场处理不了的取消（重入时收到关窗请求），回到消息循环再取消。
pub(super) const WM_CANCEL_DEFERRED: u32 = WM_APP + 5;
/// 窗口消息：丢了鼠标捕获但状态正被借着（重入），回到消息循环再收尾拖动。
pub(super) const WM_CAPTURE_LOST_DEFERRED: u32 = WM_APP + 6;
/// 窗口消息：读屏点了工具条按钮（wparam = 按钮稳定编号）。UIA 要求 Invoke 立刻返回，
/// 真正执行（可能同步导出、销毁窗口）回到消息循环再做，不压在读屏那次跨套间调用的栈上。
pub(super) const WM_UIA_INVOKE: u32 = WM_APP + 7;

/// 一次性定时器的编号（`SetTimer` 的 nIDEvent，按窗口区分）：悬停提示、「已复制」闪现。
pub(super) const TIMER_ID_TOOLTIP: usize = 1;
pub(super) const TIMER_ID_COPIED_FLASH: usize = 2;

/// 窗口吸附时读窗口类名的缓冲长度（类名上限 256 个字符）。
pub(super) const CLASS_NAME_CAPACITY: usize = 256;
/// 桌面本身的窗口类：不当成可吸附的窗口（空白处整屏吸附由引擎兜底）。
pub(super) const DESKTOP_CLASS_NAMES: [&str; 2] = ["Progman", "WorkerW"];

/// 渲染目标固定 96 DPI：Direct2D 的 DIP 就等于物理像素，坐标不再二次缩放，冻结帧 1:1 落像素。
pub(super) const RENDER_DPI: f32 = 96.0;

/// 界面字体；DirectWrite 缺字时走系统字体回退（中日韩由系统补），和 WebView 里 `system-ui` 的效果一致。
pub(super) const UI_FONT_FAMILY: &str = "Segoe UI";

/// 冻结帧与导出位图的每像素字节数（BGRA）。
pub(super) const BYTES_PER_PIXEL: usize = 4;

/// 结果 PNG 用快速压缩：交结果在用户等待的路径上，体积比旧版略大但远在 40 MB 上限内。
pub(super) const PNG_COMPRESSION: image::codecs::png::CompressionType =
    image::codecs::png::CompressionType::Fast;

/// `lParam` 里低、高 16 位各放一个坐标（`GET_X_LPARAM` / `GET_Y_LPARAM`）。
pub(super) const WORD_BITS: u32 = 16;
pub(super) const WORD_MASK: isize = 0xFFFF;
