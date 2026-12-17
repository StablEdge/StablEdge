//! 平台无关的输入事件：平台层把系统消息翻成这些再交给 [`super::state::Stage`]。
//! 坐标都是该屏窗口的客户区物理像素（可能在屏外：拖动中捕获了鼠标）。

use super::geometry::Point;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Button {
    Left,
    Right,
}

/// 覆盖层关心的按键；其余键平台层直接丢掉。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Key {
    Escape,
    Enter,
    /// Ctrl+Z。
    Undo,
    /// C：放大镜显示时复制中心像素的颜色。
    CopyColor,
    /// 退格：输入文字时删最后一个字。
    Backspace,
}

/// 状态机要的一次性定时器（平台层到点后以 [`Input::Timer`] 交回；同一种重设即重新计时）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Timer {
    /// 悬停在工具按钮上够久了：出提示。
    Tooltip,
    /// 「已复制」显示够久了：换回「按 C 复制」。
    CopiedFlash,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Input {
    PointerDown {
        point: Point,
        button: Button,
    },
    PointerMove {
        point: Point,
    },
    PointerUp {
        point: Point,
        button: Button,
    },
    /// 左键双击（Win32 用它顶替第二次按下）。
    DoubleClick {
        point: Point,
    },
    Key(Key),
    /// 打出的一个字（含输入法上屏的字）；只在输入文字时有用。
    Char(char),
    /// 用户关窗（Alt+F4 等关窗请求）：整次放弃。
    Close,
    /// 拖动中鼠标捕获被别的窗口抢走：按最后一个指针位置当松手处理；没在拖动时什么也不做
    /// （我们自己释放捕获也会触发同一个系统消息）。
    CaptureLost,
    Timer(Timer),
}
