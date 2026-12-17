use super::*;

#[test]
fn v3_dev_unrestricted_is_accepted_in_every_build() {
    let mut value = v3_manifest();
    value["workers"][0]["isolation"] = "dev_unrestricted".into();
    let manifest: PluginManifest = serde_json::from_value(value).unwrap();
    assert!(manifest.validate().is_ok());
}
