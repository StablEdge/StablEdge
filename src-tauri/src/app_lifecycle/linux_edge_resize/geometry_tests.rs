//! `linux_edge_resize` 热区划分的纯函数单测。

use super::*;

const WIDTH: f64 = 1280.0;
const HEIGHT: f64 = 800.0;

fn at(x: f64, y: f64) -> Option<Edge> {
    edge_at(x, y, WIDTH, HEIGHT, Grip::for_scale(1))
}

#[test]
fn top_and_left_are_a_thin_band_inside_the_window() {
    assert_eq!(at(640.0, 0.0), Some(Edge::North));
    assert_eq!(at(640.0, EDGE_GRIP), None);
    assert_eq!(at(0.0, 400.0), Some(Edge::West));
    assert_eq!(at(EDGE_GRIP, 400.0), None);
    assert_eq!(at(640.0, 400.0), None);
}

#[test]
fn scrollbar_sides_take_no_more_than_upstream() {
    assert_eq!(at(WIDTH - SCROLLBAR_EDGE_GRIP, 400.0), Some(Edge::East));
    assert_eq!(at(WIDTH - SCROLLBAR_EDGE_GRIP - 1.0, 400.0), None);
    assert_eq!(at(640.0, HEIGHT - SCROLLBAR_EDGE_GRIP), Some(Edge::South));
    assert_eq!(at(640.0, HEIGHT - SCROLLBAR_EDGE_GRIP - 1.0), None);
}

#[test]
fn corners_are_an_l_reaching_along_both_edges() {
    assert_eq!(at(0.0, 0.0), Some(Edge::NorthWest));
    let (near, deep) = (CORNER_REACH - 1.0, CORNER_DEPTH - 1.0);
    assert_eq!(at(near, deep), Some(Edge::NorthWest));
    assert_eq!(at(WIDTH - 1.0 - deep, near), Some(Edge::NorthEast));
    assert_eq!(at(deep, HEIGHT - 1.0 - near), Some(Edge::SouthWest));
    assert_eq!(at(WIDTH - 1.0, HEIGHT - 1.0), Some(Edge::SouthEast));
    assert_eq!(at(CORNER_REACH, 1.0), Some(Edge::North));
    assert_eq!(at(CORNER_DEPTH, CORNER_DEPTH), None);
}

#[test]
fn points_outside_the_window_are_ignored() {
    assert_eq!(at(-1.0, 400.0), None);
    assert_eq!(at(WIDTH, 400.0), None);
}

#[test]
fn grip_covers_the_upstream_band_on_hidpi() {
    let normal = Grip::for_scale(1);
    assert!((normal.edge - EDGE_GRIP).abs() < f64::EPSILON);
    assert!((normal.scroll_edge - SCROLLBAR_EDGE_GRIP).abs() < f64::EPSILON);
    let double = Grip::for_scale(2);
    let upstream = f64::from(UPSTREAM_INSET * 2);
    assert!((double.scroll_edge - upstream).abs() < f64::EPSILON);
    assert!(double.depth >= double.edge && double.reach >= double.depth);
}
