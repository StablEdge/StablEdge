//! 二维码模块矩阵：终端里用半块字符自己画（手机配对 `tui_bridge::mobile`，以后还有授权浮层）。
//!
//! 不依赖界面，图形版和纯终端宿主共用；SVG 渲染只有图形版要，留在 `mobile::payload`。
use qrcode::{EcLevel, QrCode};

/// 编码。纠错档取 L：码画在终端里、不会污损，手机扫哪一档都认；长期配对链接约 370 字节，
/// M 档要 73 模块（半块画法加静区约 81 × 41 格），L 档 65 模块，默认大小的终端更容易放下。
/// 图形版的 SVG（`mobile::payload::render_svg`）自己编码，纠错档各自独立。
fn encode(data: &str) -> Result<QrCode, String> {
    QrCode::with_error_correction_level(data.as_bytes(), EcLevel::L)
        .map_err(|error| error.to_string())
}

/// 模块矩阵（行优先，`true` 为深色，不含静区）。
pub fn render_modules(data: &str) -> Result<Vec<Vec<bool>>, String> {
    let code = encode(data)?;
    let width = code.width();
    Ok(code
        .to_colors()
        .chunks(width)
        .map(|row| {
            row.iter()
                .map(|color| matches!(color, qrcode::Color::Dark))
                .collect()
        })
        .collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn module_matrix_is_square_qr_sized_and_has_finder_corners() {
        let uri = format!(
            "stabledge-companion://pair?v=2&a=com.agent-desktop.app&h=192.168.1.20&p=47321&f={}&t={}",
            "A".repeat(43),
            "t_-".repeat(14)
        );
        let modules = render_modules(&uri).expect("modules");
        let side = modules.len();
        // 版本 v 的边长是 17 + 4v。
        assert!(side >= 21 && (side - 17).is_multiple_of(4), "side {side}");
        assert!(modules.iter().all(|row| row.len() == side));
        // 三个定位图形的外框角都是深色，右下角那块不是定位图形。
        assert!(modules[0][0] && modules[0][side - 1] && modules[side - 1][0]);
        assert!(modules[0][..7].iter().all(|dark| *dark));
    }
}
