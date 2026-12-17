use super::*;

#[test]
fn a_bare_number_picks_from_the_listing_and_anything_else_is_an_id() {
    let ids = ["com.a".to_owned(), "com.b".to_owned()];
    assert_eq!(pick_plugin("2", &ids), Ok("com.b"));
    assert_eq!(pick_plugin("com.a", &ids), Ok("com.a"));
    // 越界与 0 都不是清单上的位置，猜一个插件过去比回一句提示危险。
    assert!(pick_plugin("3", &ids)
        .unwrap_err()
        .contains("只有 2 个插件"));
    assert!(pick_plugin("0", &ids).is_err());
}
