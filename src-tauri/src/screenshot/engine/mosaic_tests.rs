//! 移植 `mosaic.test.ts`；测试图按 BGRA 摆字节，验证取色时通道没读反。

use super::*;

fn p(x: i32, y: i32) -> Point {
    Point { x, y }
}

/// width × height 的 BGRA 图，每个像素由 `pick(x, y)` 给出 RGB。
fn image(width: i32, height: i32, pick: impl Fn(i32, i32) -> (u8, u8, u8)) -> Vec<u8> {
    let mut data = Vec::with_capacity((width * height) as usize * BYTES_PER_PIXEL);
    for y in 0..height {
        for x in 0..width {
            let (r, g, b) = pick(x, y);
            data.extend_from_slice(&[b, g, r, u8::MAX]);
        }
    }
    data
}

fn source(data: &[u8], width: i32, height: i32) -> PixelSource<'_> {
    PixelSource {
        bgra: data,
        size: Size { width, height },
    }
}

const BOUNDS: Size = Size {
    width: 120,
    height: 120,
};

#[test]
fn averages_each_block_and_rounds_half_up() {
    // 左两列黑、其余白：第 0 格（x 0..3）一半黑一半白。
    let data = image(8, 4, |x, _| if x < 2 { (0, 0, 0) } else { (255, 255, 255) });
    let src = source(&data, 8, 4);
    assert_eq!(block_average(&src, 0, 0, 4), Color::rgb(128, 128, 128));
    assert_eq!(block_average(&src, 1, 0, 4), Color::rgb(255, 255, 255));
}

#[test]
fn edge_blocks_only_count_pixels_on_screen() {
    let data = image(5, 5, |x, _| if x == 4 { (10, 20, 30) } else { (0, 0, 0) });
    assert_eq!(
        block_average(&source(&data, 5, 5), 1, 0, 4),
        Color::rgb(10, 20, 30)
    );
}

#[test]
fn reads_pixels_as_bgra() {
    let data = image(1, 1, |_, _| (1, 2, 3));
    assert_eq!(source(&data, 1, 1).pixel(0, 0), Some(Color::rgb(1, 2, 3)));
    assert_eq!(source(&data, 1, 1).pixel(1, 0), None);
}

#[test]
fn blocks_follow_the_screen_grid_not_the_stroke() {
    assert_eq!(stroke_block_keys(&[p(18, 18)], 4, 12, BOUNDS), vec![10 + 1]);
}

#[test]
fn a_brush_on_a_grid_line_takes_both_neighbours() {
    let mut keys = stroke_block_keys(&[p(24, 6)], 4, 12, BOUNDS);
    keys.sort_unstable();
    assert_eq!(keys, vec![1, 2]);
}

#[test]
fn strokes_are_interpolated_so_no_block_is_skipped() {
    let keys = stroke_block_keys(&[p(6, 6), p(66, 6)], 2, 12, BOUNDS);
    assert_eq!(keys, vec![0, 1, 2, 3, 4, 5]);
}

#[test]
fn off_screen_parts_are_ignored() {
    assert_eq!(stroke_block_keys(&[p(0, 0)], 4, 12, BOUNDS), vec![0]);
}

#[test]
fn samples_include_both_ends_within_the_step() {
    let samples = sample_stroke(&[p(0, 0), p(10, 0)], 4.0);
    assert_eq!(samples.first(), Some(&(0.0, 0.0)));
    assert_eq!(samples.last(), Some(&(10.0, 0.0)));
    assert_eq!(samples.len(), 4);
}

#[test]
fn cells_carry_position_size_and_colour_with_edges_cut() {
    let data = image(30, 30, |_, _| (40, 50, 60));
    let mut cache = ColorCache::new();
    let cells = stroke_cells(&source(&data, 30, 30), &[p(29, 29)], 2, 12, &mut cache);
    assert_eq!(
        cells,
        vec![Cell {
            rect: Rect {
                x: 24,
                y: 24,
                width: 6,
                height: 6
            },
            color: Color::rgb(40, 50, 60)
        }]
    );
}

#[test]
fn each_block_colour_is_computed_once() {
    let data = image(24, 24, |_, _| (1, 2, 3));
    let src = source(&data, 24, 24);
    let mut cache = ColorCache::new();
    stroke_cells(&src, &[p(6, 6)], 2, 12, &mut cache);
    assert_eq!(cache.len(), 1);
    cache.insert(0, Color::rgb(9, 9, 9));
    let cells = stroke_cells(&src, &[p(6, 6)], 2, 12, &mut cache);
    assert_eq!(cells[0].color, Color::rgb(9, 9, 9));
}

#[test]
fn a_box_covers_every_grid_block_it_touches_row_first() {
    let rect = Rect {
        x: 10,
        y: 0,
        width: 20,
        height: 13,
    };
    assert_eq!(rect_block_keys(rect, 12, BOUNDS), vec![0, 1, 2, 10, 11, 12]);
}

#[test]
fn box_edges_on_grid_lines_do_not_take_an_extra_block() {
    let at = |x, y, width, height| Rect {
        x,
        y,
        width,
        height,
    };
    assert_eq!(rect_block_keys(at(0, 0, 24, 12), 12, BOUNDS), vec![0, 1]);
    assert_eq!(rect_block_keys(at(110, 110, 50, 50), 12, BOUNDS), vec![99]);
    assert!(rect_block_keys(at(5, 5, 0, 9), 12, BOUNDS).is_empty());
}

#[test]
fn box_cells_are_coloured_and_cut_at_the_screen_edge() {
    let data = image(30, 30, |_, _| (7, 8, 9));
    let rect = Rect {
        x: 20,
        y: 20,
        width: 10,
        height: 10,
    };
    let mut cache = ColorCache::new();
    let cells = rect_cells(&source(&data, 30, 30), rect, 12, &mut cache);
    let rects: Vec<(i32, i32, i32, i32)> = cells
        .iter()
        .map(|cell| (cell.rect.x, cell.rect.y, cell.rect.width, cell.rect.height))
        .collect();
    assert_eq!(
        rects,
        vec![
            (12, 12, 12, 12),
            (24, 12, 6, 12),
            (12, 24, 12, 6),
            (24, 24, 6, 6)
        ]
    );
    assert!(cells.iter().all(|cell| cell.color == Color::rgb(7, 8, 9)));
}
