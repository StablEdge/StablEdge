//! 设备码授权（forge、CLI）的二维码：画在授权浮层左边，文字挪到右边。
//! 只有窗口够大才向宿主要矩阵（`qr: true`，见 [`oauth_wants_qr`]）；拿到了但这一帧放不下就不画，
//! 地址和输入码照样有文字。

use ratatui::layout::{Rect, Size};
use ratatui::Frame;

use crate::oauth::Flow;
use crate::theme::Theme;
use crate::ui::qr::{self, QrCode};

/// 设备码地址编出来大约这么大（边长，模块数）：只用来判断要不要向宿主要矩阵。
const EXPECTED_SIDE: usize = 33;
/// 二维码右边那栏至少多宽，再窄就不画码。
const TEXT_MIN: u16 = 28;
/// 二维码和文字之间空几格。
const QR_GAP: u16 = 2;
/// 浮层之外占掉的宽：左右各一格外边、两条边框、文字两边的空白。
const CHROME_W: u16 = 1 + 1 + 1 + 1 + 2 + 2;
/// 浮层之外占掉的高：状态行、输入框、运行行、提示行、两条边框、首行空白，留点余量。
const CHROME_H: u16 = 10;

/// 这么大的窗口值不值得要二维码（按这个终端的画法算，见 [`qr::paint`]）。
pub fn oauth_wants_qr(theme: &Theme, size: Size) -> bool {
    let w = size.width.saturating_sub(CHROME_W + QR_GAP + TEXT_MIN);
    let h = size.height.saturating_sub(CHROME_H);
    qr::pick(theme, EXPECTED_SIDE, w, h).is_some()
}

/// 放得下就把二维码画在 `text` 左边（空一行起），返回剩下给文字的地方和画没画。
pub(super) fn place(frame: &mut Frame, theme: &Theme, flow: &Flow, text: Rect) -> (Rect, bool) {
    let Some(modules) = flow.qr_modules.as_deref() else {
        return (text, false);
    };
    let n = modules.len();
    let room = text.width.saturating_sub(QR_GAP + TEXT_MIN);
    let Some(shape) = qr::pick(theme, n, room, text.height.saturating_sub(1)) else {
        return (text, false);
    };
    let (cols, rows) = shape.size(n);
    let code = QrCode {
        modules,
        theme: *theme,
        shape,
    };
    frame.render_widget(code, Rect::new(text.x, text.y + 1, cols, rows));
    let x = text.x + cols + QR_GAP;
    let rest = Rect::new(x, text.y, text.right().saturating_sub(x), text.height);
    (rest, true)
}
