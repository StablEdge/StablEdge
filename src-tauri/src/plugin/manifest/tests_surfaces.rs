use super::*;
use serde_json::json;

pub(super) fn with_permissions(mut value: serde_json::Value, extra: &[&str]) -> serde_json::Value {
    let permissions = value["requested_permissions"].as_array_mut().unwrap();
    for permission in extra {
        permissions.push(json!({"permission": permission, "worker": "host", "optional": true}));
    }
    value
}

fn window(id: &str) -> serde_json::Value {
    json!({
        "id": id,
        "title": "悬浮计时器",
        "workspace": "workspace",
        "size": {"width": 480, "height": 360}
    })
}

/// 四个新数组各一项、引用全部合法的清单。
pub(super) fn surfaces_manifest() -> serde_json::Value {
    let mut value = with_permissions(super::tests::v3_manifest(), &["ui.window"]);
    let contributions = value["contributions"].as_object_mut().unwrap();
    contributions.insert("windows".into(), json!([window("float")]));
    contributions.insert(
        "pages".into(),
        json!([{"id": "home", "title": "主页", "workspace": "workspace", "icon": "icon"}]),
    );
    contributions.insert(
        "profile_items".into(),
        json!([{
            "id": "status",
            "label": "计时",
            "menu": [
                {"id": "open-window", "label": "打开窗口", "opens": {"kind": "window", "id": "float"}},
                {"id": "open-page", "label": "打开页面", "opens": {"kind": "page", "id": "home"}},
                {"id": "open-panel", "label": "打开面板", "opens": {"kind": "workspace", "id": "workspace"}}
            ]
        }]),
    );
    contributions.insert(
        "editors".into(),
        json!([{
            "id": "md",
            "title": "Markdown 预览",
            "workspace": "workspace",
            "extensions": ["md", "markdown"],
            "priority": "option",
            "mode": "readonly"
        }]),
    );
    value
}

pub(super) fn parse(value: serde_json::Value) -> Result<PluginManifest, ManifestError> {
    PluginManifest::parse(&serde_json::to_vec(&value).unwrap())
}

pub(super) fn rejected_field(value: serde_json::Value) -> &'static str {
    match parse(value) {
        Err(ManifestError::InvalidField(field)) => field,
        other => panic!("expected InvalidField, got {other:?}"),
    }
}

#[test]
fn all_surface_arrays_validate_and_apply_defaults() {
    let manifest = parse(surfaces_manifest()).expect("valid surfaces");
    let contributions = manifest.contributions.unwrap();
    let window = &contributions.windows[0];
    assert_eq!(window.chrome, PluginWindowChrome::App);
    assert_eq!(window.position, PluginWindowPosition::Cascade);
    assert!(window.resizable && window.taskbar && window.shadow);
    assert!(window.remember_bounds && window.single_instance);
    assert!(!window.always_on_top && !window.transparent && !window.open_on_startup);
    assert_eq!(
        window.content(),
        PluginWindowContent::Workspace {
            workspace_id: "workspace"
        }
    );
    assert_eq!(
        contributions.editors[0].priority,
        PluginEditorPriority::Alternative
    );
}

#[test]
fn surface_references_must_exist() {
    let mut value = surfaces_manifest();
    value["contributions"]["windows"][0]["workspace"] = json!("missing");
    assert_eq!(rejected_field(value), "contributions.windows[].workspace");

    let mut value = surfaces_manifest();
    value["contributions"]["pages"][0]["workspace"] = json!("missing");
    assert_eq!(rejected_field(value), "contributions.pages[].workspace");

    let mut value = surfaces_manifest();
    value["contributions"]["editors"][0]["workspace"] = json!("missing");
    assert_eq!(rejected_field(value), "contributions.editors[].workspace");

    for (kind, id) in [
        ("window", "missing"),
        ("page", "missing"),
        ("workspace", "float"),
    ] {
        let mut value = surfaces_manifest();
        value["contributions"]["profile_items"][0]["menu"][0]["opens"] =
            json!({"kind": kind, "id": id});
        assert_eq!(
            rejected_field(value),
            "contributions.profile_items[].menu[].opens"
        );
    }
}

#[test]
fn surface_ids_must_be_unique() {
    let mut value = surfaces_manifest();
    value["contributions"]["windows"] = json!([window("float"), window("float")]);
    assert_eq!(rejected_field(value), "contributions.windows[].id");

    let mut value = surfaces_manifest();
    value["contributions"]["windows"][0]["layouts"] = json!([
        {"id": "orb", "size": {"width": 200, "height": 200}, "anchor": "bottom_right"},
        {"id": "orb", "size": {"width": 300, "height": 200}, "anchor": "bottom_right"}
    ]);
    assert_eq!(rejected_field(value), "contributions.windows[].layouts");
}

#[test]
fn surface_arrays_respect_max_items() {
    let mut value = surfaces_manifest();
    let windows: Vec<_> = (0..=limits::MAX_WINDOWS)
        .map(|index| window(&format!("w{index}")))
        .collect();
    value["contributions"]["windows"] = json!(windows);
    assert_eq!(rejected_field(value), "contributions.windows (too many)");

    let mut value = surfaces_manifest();
    value["contributions"]["pages"] = json!([
        {"id": "home", "title": "主页", "workspace": "workspace"},
        {"id": "other", "title": "其他", "workspace": "workspace"}
    ]);
    assert_eq!(rejected_field(value), "contributions.pages (too many)");

    let mut value = surfaces_manifest();
    value["contributions"]["profile_items"] = json!([
        {"id": "a1", "label": "A"}, {"id": "b1", "label": "B"}, {"id": "c1", "label": "C"}
    ]);
    assert_eq!(
        rejected_field(value),
        "contributions.profile_items (too many)"
    );
}

#[test]
fn editor_extensions_are_bounded() {
    for extensions in [
        json!([]),
        json!(["MD"]),
        json!(["md", "md"]),
        json!([".md"]),
        // 编辑器只能认领具体扩展名：通配符与空扩展名都会让插件接管无关文件。
        json!(["*"]),
        json!(["md*"]),
        json!([""]),
    ] {
        let mut value = surfaces_manifest();
        value["contributions"]["editors"][0]["extensions"] = extensions;
        assert_eq!(rejected_field(value), "contributions.editors[].extensions");
    }
}

#[test]
fn static_topbar_with_profile_item_needs_payload_files() {
    let static_topbar = json!({
        "schema_version": 3,
        "plugin_id": "example.static-topbar",
        "name": "Static Topbar",
        "version": "1.0.0",
        "minimum_app_version": "0.4.0",
        "contributions": {
            "topbar_items": [{"id": "clock", "side": "right", "label": "Clock"}]
        },
        "platforms": super::tests::v3_manifest()["platforms"].clone(),
        "files": {},
        "publisher": "Test"
    });
    assert!(parse(static_topbar.clone()).is_ok());
    let mut value = static_topbar;
    value["contributions"]["profile_items"] = json!([{"id": "status", "label": "状态"}]);
    assert_eq!(rejected_field(value), "files");
}

/// 与 `scripts/plugin-manifest-contributions.mjs` 共用的夹具：Rust 序列化必须
/// 与 Node 打包器补齐默认值后的结果逐字节一致（JCS 前的 JSON 值相同）。
#[test]
fn surface_serialization_matches_node_packer_fixture() {
    let fixture: serde_json::Value = serde_json::from_str(include_str!(
        "../../../../scripts/fixtures/plugin-surface-contributions.json"
    ))
    .unwrap();
    let contributions: PluginContributions =
        serde_json::from_value(fixture["input"].clone()).unwrap();
    let serialized = serde_json::to_value(&contributions).unwrap();
    assert_eq!(
        serde_jcs::to_vec(&serialized).unwrap(),
        serde_jcs::to_vec(&fixture["canonical"]).unwrap()
    );
}

#[test]
fn empty_surface_arrays_are_not_serialized() {
    let manifest = parse(super::tests::v3_manifest()).unwrap();
    let serialized = serde_json::to_value(&manifest).unwrap();
    for key in ["windows", "pages", "profile_items", "editors"] {
        assert!(serialized["contributions"].get(key).is_none(), "{key}");
    }
}

#[test]
fn editor_write_permission_requires_a_readwrite_editor() {
    let value = with_permissions(surfaces_manifest(), &["editor.write_document"]);
    assert_eq!(
        rejected_field(value),
        "requested_permissions (editor.write_document requires a readwrite editor)"
    );
    let mut value = with_permissions(surfaces_manifest(), &["editor.write_document"]);
    value["contributions"]["editors"][0]["mode"] = json!("readwrite");
    assert!(parse(value).is_ok());
    // 反向不强制：readwrite 编辑器不申请写回权限仍可安装，运行时按只读处理。
    let mut value = surfaces_manifest();
    value["contributions"]["editors"][0]["mode"] = json!("readwrite");
    assert!(parse(value).is_ok());
}

#[test]
fn editor_write_grant_is_recorded_only_on_readwrite_editor_workspace() {
    use super::super::registry_permissions::{
        is_workspace_scoped_permission, records_on_workspace, PERMISSION_EDITOR_WRITE_DOCUMENT,
    };
    assert!(is_workspace_scoped_permission(
        PERMISSION_EDITOR_WRITE_DOCUMENT
    ));
    let mut value = with_permissions(surfaces_manifest(), &["editor.write_document"]);
    value["contributions"]["editors"][0]["mode"] = json!("readwrite");
    let manifest = parse(value).expect("readwrite manifest");
    let workspace = manifest.contributions.as_ref().unwrap().editors[0]
        .workspace
        .clone();
    assert!(records_on_workspace(
        &manifest,
        PERMISSION_EDITOR_WRITE_DOCUMENT,
        &workspace
    ));
    assert!(!records_on_workspace(
        &manifest,
        PERMISSION_EDITOR_WRITE_DOCUMENT,
        "other"
    ));
}
