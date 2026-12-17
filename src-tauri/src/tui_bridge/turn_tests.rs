use super::store::title_of;

#[test]
fn title_is_first_non_blank_line_clipped() {
    assert_eq!(title_of("\n  你好 世界 \n第二行"), "你好 世界");
    assert_eq!(title_of(&"长".repeat(50)).chars().count(), 30);
    assert_eq!(title_of("   "), "");
}
