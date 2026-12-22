//! 引擎的圆弧段（[`Segment::Arc`]：端点 + 半径 + 方向，不超过半圈）→ 三次贝塞尔曲线。
//!
//! CoreGraphics 的 `CGContextAddArc` 要圆心和角度，且方向语义跟着坐标翻转走，容易画反；
//! 这里按 SVG 的端点式圆弧规则（large-arc = 0）自己算圆心，再按每段不超过 90° 拆成贝塞尔。
//! 纯几何：y 向下、`clockwise` = SVG sweep-flag 1，和 Direct2D 版的约定一致。
//!
//! [`Segment::Arc`]: crate::screenshot::engine::painter::Segment::Arc

use std::f64::consts::{FRAC_PI_2, PI};

/// 一段三次贝塞尔：两个控制点 + 终点（起点是上一段的终点）。
#[derive(Debug, Clone, Copy, PartialEq)]
pub(super) struct Cubic {
    pub(super) c1: (f64, f64),
    pub(super) c2: (f64, f64),
    pub(super) to: (f64, f64),
}

/// 太短（两端点重合）或半径为 0 的弧画成直线：返回空，调用方直接连线。
const DEGENERATE: f64 = 1e-9;

/// 从 `from` 画到 `to` 的小圆弧（不超过半圈）。半径不够跨过两端点时按 SVG 规则放大到刚好够。
pub(super) fn arc_to_cubics(
    from: (f64, f64),
    to: (f64, f64),
    radius: f64,
    clockwise: bool,
) -> Vec<Cubic> {
    let (hx, hy) = ((from.0 - to.0) / 2.0, (from.1 - to.1) / 2.0);
    let half_sq = hx * hx + hy * hy;
    if half_sq < DEGENERATE || radius.abs() < DEGENERATE {
        return Vec::new();
    }
    let radius = radius.abs().max(half_sq.sqrt());
    // 圆心在弦中点的法线上（SVG F.6.5）：large-arc 恒为 0，large-arc ≠ sweep 时取正号，
    // 即顺时针（sweep = 1）取正、逆时针取负。
    let coef = ((radius * radius - half_sq) / half_sq).max(0.0).sqrt();
    let sign = if clockwise { 1.0 } else { -1.0 };
    let (cx_p, cy_p) = (sign * coef * hy, sign * coef * -hx);
    let center = (cx_p + (from.0 + to.0) / 2.0, cy_p + (from.1 + to.1) / 2.0);
    let start = (from.1 - center.1).atan2(from.0 - center.0);
    let end = (to.1 - center.1).atan2(to.0 - center.0);
    let mut sweep = end - start;
    if clockwise && sweep < 0.0 {
        sweep += 2.0 * PI;
    } else if !clockwise && sweep > 0.0 {
        sweep -= 2.0 * PI;
    }
    let pieces = (sweep.abs() / FRAC_PI_2).ceil().max(1.0) as usize;
    let step = sweep / pieces as f64;
    let k = 4.0 / 3.0 * (step / 4.0).tan();
    (0..pieces)
        .map(|piece| {
            let a = start + step * piece as f64;
            let b = a + step;
            let at = |angle: f64| {
                (
                    center.0 + radius * angle.cos(),
                    center.1 + radius * angle.sin(),
                )
            };
            let (p0, p3) = (at(a), at(b));
            let last = piece + 1 == pieces;
            Cubic {
                c1: (p0.0 - k * radius * a.sin(), p0.1 + k * radius * a.cos()),
                c2: (p3.0 + k * radius * b.sin(), p3.1 - k * radius * b.cos()),
                // 最后一段落在给定终点上，不让浮点误差留缝。
                to: if last { to } else { p3 },
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn close(a: (f64, f64), b: (f64, f64)) -> bool {
        (a.0 - b.0).abs() < 1e-6 && (a.1 - b.1).abs() < 1e-6
    }

    /// 贝塞尔在 t 处的点。
    fn point(from: (f64, f64), cubic: &Cubic, t: f64) -> (f64, f64) {
        let u = 1.0 - t;
        let blend = |p0: f64, p1: f64, p2: f64, p3: f64| {
            u * u * u * p0 + 3.0 * u * u * t * p1 + 3.0 * u * t * t * p2 + t * t * t * p3
        };
        (
            blend(from.0, cubic.c1.0, cubic.c2.0, cubic.to.0),
            blend(from.1, cubic.c1.1, cubic.c2.1, cubic.to.1),
        )
    }

    #[test]
    fn a_clockwise_quarter_turn_bulges_the_screen_clockwise_way() {
        // y 向下：从 (10, 0) 顺时针到 (0, 10)，圆心应在 (0, 0)，弧中点在 (7.07, 7.07)。
        let cubics = arc_to_cubics((10.0, 0.0), (0.0, 10.0), 10.0, true);
        assert_eq!(cubics.len(), 1);
        let mid = point((10.0, 0.0), &cubics[0], 0.5);
        let expected = 10.0 / 2f64.sqrt();
        assert!((mid.0 - expected).abs() < 0.01 && (mid.1 - expected).abs() < 0.01);
        assert!(close(cubics[0].to, (0.0, 10.0)));
    }

    #[test]
    fn counter_clockwise_takes_the_other_side() {
        let cubics = arc_to_cubics((10.0, 0.0), (0.0, 10.0), 10.0, false);
        let mid = point((10.0, 0.0), &cubics[0], 0.5);
        // 圆心在 (10, 10)：弧中点靠近原点那一侧的反面。
        let expected = 10.0 - 10.0 / 2f64.sqrt();
        assert!((mid.0 - expected).abs() < 0.01 && (mid.1 - expected).abs() < 0.01);
    }

    #[test]
    fn a_half_turn_is_split_and_stays_on_the_circle() {
        let cubics = arc_to_cubics((-5.0, 0.0), (5.0, 0.0), 5.0, true);
        assert_eq!(cubics.len(), 2);
        let mut from = (-5.0, 0.0);
        for cubic in &cubics {
            for t in [0.25, 0.5, 0.75] {
                let (x, y) = point(from, cubic, t);
                assert!(((x * x + y * y).sqrt() - 5.0).abs() < 0.01);
                // 顺时针（y 向下）从左到右经过上方：y 为负。
                assert!(y <= 1e-9);
            }
            from = cubic.to;
        }
        assert!(close(from, (5.0, 0.0)));
    }

    #[test]
    fn too_small_radius_is_scaled_up_and_degenerate_arcs_are_lines() {
        let cubics = arc_to_cubics((0.0, 0.0), (10.0, 0.0), 1.0, true);
        assert!(close(cubics.last().unwrap().to, (10.0, 0.0)));
        assert!(arc_to_cubics((1.0, 1.0), (1.0, 1.0), 4.0, true).is_empty());
        assert!(arc_to_cubics((0.0, 0.0), (4.0, 0.0), 0.0, true).is_empty());
    }
}
