//! `linux_edge_resize` 挂载范围的单测；热区几何的单测在 `linux_edge_resize/geometry_tests.rs`。

use super::*;

#[test]
fn only_workspace_windows_and_web_tabs_get_hot_zones() {
    assert!(wants_edge_resize("main"));
    assert!(wants_edge_resize("workspace-1"));
    assert!(wants_edge_resize("browser-tab-g1-abc"));
    assert!(!wants_edge_resize("plugin-window-1-1"));
    assert!(!wants_edge_resize("plugin-web-1-1"));
    assert!(!wants_edge_resize("browser-cookie-g1-abc"));
    assert!(!wants_edge_resize("focus-picker-1"));
}
