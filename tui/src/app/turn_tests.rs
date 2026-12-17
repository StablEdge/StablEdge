//! 本地标题的截断规则。

use super::{local_title, LOCAL_TITLE_CHARS};

#[test]
fn local_title_marks_clipping() {
    assert_eq!(local_title("\n  你好 世界 \n第二行"), "你好 世界");
    let long = "长".repeat(LOCAL_TITLE_CHARS + 5);
    let title = local_title(&long);
    assert_eq!(title.chars().count(), LOCAL_TITLE_CHARS + 1);
    assert!(title.ends_with('…'));
    let exact = "字".repeat(LOCAL_TITLE_CHARS);
    assert_eq!(local_title(&exact), exact);
}
