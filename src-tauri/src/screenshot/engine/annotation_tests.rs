//! 移植 `annotationModel.test.ts` 与 `useTextDraft` 的落定规则。

use super::*;

fn p(x: i32, y: i32) -> Point {
    Point { x, y }
}

/// 从 (x1, y1) 到 (x2, y2) 的矩形。
fn rect(x1: i32, y1: i32, x2: i32, y2: i32) -> Annotation {
    Annotation::Rect {
        from: p(x1, y1),
        to: p(x2, y2),
        ink: Ink::Red,
        width: 3,
    }
}

fn items(annotations: &Annotations) -> Vec<Annotation> {
    annotations.items.clone()
}

#[test]
fn shapes_move_their_end_point() {
    let mut shape = rect(10, 10, 10, 10);
    assert!(shape.extend(p(50, 40)));
    assert_eq!(shape, rect(10, 10, 50, 40));
}

#[test]
fn mosaic_appends_points_but_skips_a_repeat() {
    let mut mosaic = Annotation::Mosaic {
        points: vec![p(1, 1)],
        brush: 20,
    };
    assert!(mosaic.extend(p(5, 5)));
    assert!(!mosaic.extend(p(5, 5)));
    assert_eq!(
        mosaic,
        Annotation::Mosaic {
            points: vec![p(1, 1), p(5, 5)],
            brush: 20
        }
    );
}

#[test]
fn shapes_must_be_big_enough_to_keep() {
    assert!(rect(0, 0, MIN_SHAPE_PX, MIN_SHAPE_PX).is_meaningful());
    assert!(!rect(0, 0, 100, MIN_SHAPE_PX - 1).is_meaningful());
    let arrow = Annotation::Arrow {
        from: p(0, 0),
        to: p(1, 1),
        ink: Ink::Red,
        width: 3,
    };
    assert!(!arrow.is_meaningful());
    let small_box = Annotation::MosaicBox {
        from: p(0, 0),
        to: p(MIN_SHAPE_PX - 1, 40),
    };
    assert!(!small_box.is_meaningful());
}

#[test]
fn press_drag_release_keeps_a_stroke() {
    let mut annotations = Annotations::default();
    annotations.begin(rect(10, 10, 10, 10));
    assert!(annotations.extend(p(60, 40)));
    assert!(annotations.finish());
    assert!(annotations.draft().is_none());
    assert_eq!(items(&annotations), vec![rect(10, 10, 60, 40)]);
}

#[test]
fn a_tiny_stroke_is_dropped_on_release() {
    let mut annotations = Annotations::default();
    annotations.begin(rect(10, 10, 10, 10));
    annotations.extend(p(11, 11));
    annotations.finish();
    assert!(!annotations.any());
}

#[test]
fn the_draft_is_drawn_and_counts_as_annotated() {
    let mut annotations = Annotations::default();
    assert!(!annotations.any());
    annotations.begin(rect(1, 1, 1, 1));
    assert_eq!(annotations.visible().count(), 1);
    assert!(annotations.any());
    assert!(annotations.draft().is_some());
}

#[test]
fn undo_drops_the_draft_first_then_pops_in_order() {
    let (a, b) = (rect(0, 0, 50, 50), rect(100, 100, 150, 150));
    let mut annotations = Annotations::default();
    for shape in [a.clone(), b] {
        annotations.begin(shape);
        annotations.finish();
    }
    annotations.begin(rect(5, 5, 5, 5));
    assert!(annotations.undo());
    assert!(annotations.draft().is_none());
    assert_eq!(annotations.visible().count(), 2);
    assert!(annotations.undo());
    assert_eq!(items(&annotations), vec![a]);
    assert!(annotations.undo());
    assert!(!annotations.undo());
}

#[test]
fn without_a_draft_drag_and_release_change_nothing() {
    let mut annotations = Annotations::default();
    assert!(!annotations.extend(p(1, 1)));
    assert!(!annotations.finish());
    annotations.begin(rect(0, 0, 50, 50));
    annotations.finish();
    annotations.reset();
    assert!(!annotations.any());
}

#[test]
fn a_mosaic_box_is_kept_whole_and_undone_at_once() {
    let mut annotations = Annotations::default();
    let shape = Annotation::MosaicBox {
        from: p(0, 0),
        to: p(40, 40),
    };
    annotations.begin(shape.clone());
    annotations.finish();
    assert_eq!(items(&annotations), vec![shape]);
    annotations.undo();
    assert!(!annotations.any());
}

/// 在 (10, 20) 打一段字（字号 18）。
fn typed(value: &str) -> Annotations {
    let mut annotations = Annotations::default();
    annotations.open_text(p(10, 20), Ink::Blue, 18);
    let draft = annotations.text_mut().expect("text opened");
    value.chars().for_each(|ch| {
        draft.push(ch);
    });
    annotations
}

#[test]
fn typed_text_is_kept_on_commit_and_blank_text_is_dropped() {
    let mut annotations = typed("你好 A");
    assert!(annotations.any());
    assert_eq!(annotations.visible().count(), 0);
    assert!(annotations.commit_text());
    assert_eq!(
        items(&annotations),
        vec![Annotation::Text {
            at: p(10, 20),
            text: "你好 A".to_owned(),
            ink: Ink::Blue,
            font_px: 18,
        }]
    );
    let mut blank = typed("  ");
    assert!(blank.commit_text());
    assert!(!blank.any());
    assert!(!blank.commit_text());
}

#[test]
fn control_characters_are_not_typed_and_backspace_removes_one_char() {
    let mut annotations = typed("ab\r\t\u{8}字");
    let draft = annotations.text_mut().expect("text opened");
    assert_eq!(draft.value, "ab字");
    assert!(draft.backspace());
    assert_eq!(draft.value, "ab");
    draft.value.clear();
    assert!(!draft.backspace());
}

#[test]
fn undo_and_reset_drop_the_text_being_typed_first() {
    let mut annotations = Annotations::default();
    annotations.begin(rect(0, 0, 50, 50));
    annotations.finish();
    annotations.open_text(p(1, 1), Ink::Red, 18);
    assert!(annotations.undo());
    assert!(annotations.text().is_none());
    assert_eq!(annotations.visible().count(), 1);
    annotations.open_text(p(1, 1), Ink::Red, 18);
    assert!(annotations.discard_text());
    assert!(!annotations.discard_text());
    annotations.open_text(p(1, 1), Ink::Red, 18);
    annotations.reset();
    assert!(!annotations.any());
}
