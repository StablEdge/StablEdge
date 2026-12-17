use std::collections::BTreeMap;

use super::attach_tests::installed;
use super::package::{
    chip_icon_data_url, require_pack_chat_chip_resources, verify_chat_chip_resources,
};
use super::resolve_tests::{chip_manifest_json, chip_record, FILE, ICON, PLUGIN_ID, VERSION};
use crate::plugin::manifest::{
    ManifestError, PluginManifest, CHAT_CHIP_FILE_MAX_BYTES, CHAT_CHIP_ICON_MAX_BYTES,
};
use crate::plugin::trust::TRUST_OFFICIAL;

const SVG: &[u8] = b"<?xml version=\"1.0\"?>\n<svg xmlns=\"http://www.w3.org/2000/svg\"/>";
const PNG: &[u8] = b"\x89PNG\r\n\x1a\nsample";

fn manifest() -> PluginManifest {
    serde_json::from_value(chip_manifest_json()).unwrap()
}

fn payload(icon: &[u8], file: Vec<u8>) -> BTreeMap<String, Vec<u8>> {
    BTreeMap::from([(ICON.to_owned(), icon.to_vec()), (FILE.to_owned(), file)])
}

#[test]
fn pack_accepts_svg_icon_and_small_files() {
    assert!(require_pack_chat_chip_resources(&manifest(), &payload(SVG, PNG.to_vec())).is_ok());
}

#[test]
fn pack_rejects_missing_non_image_and_oversized_resources() {
    let manifest = manifest();
    let mut missing = payload(SVG, PNG.to_vec());
    missing.remove(FILE);
    assert!(matches!(
        require_pack_chat_chip_resources(&manifest, &missing),
        Err(ManifestError::ChatChipResourceInvalid(message)) if message.contains("missing")
    ));
    assert!(matches!(
        require_pack_chat_chip_resources(&manifest, &payload(b"<html/>", PNG.to_vec())),
        Err(ManifestError::ChatChipResourceInvalid(_))
    ));
    let mut big_icon = PNG.to_vec();
    big_icon.resize(CHAT_CHIP_ICON_MAX_BYTES as usize + 1, 0);
    assert!(matches!(
        require_pack_chat_chip_resources(&manifest, &payload(&big_icon, PNG.to_vec())),
        Err(ManifestError::ChatChipTooLarge(_))
    ));
    let big_file = vec![0u8; CHAT_CHIP_FILE_MAX_BYTES as usize + 1];
    assert!(matches!(
        require_pack_chat_chip_resources(&manifest, &payload(SVG, big_file)),
        Err(ManifestError::ChatChipTooLarge(_))
    ));
}

#[test]
fn install_checks_staged_package_files() {
    let temp = tempfile::tempdir().unwrap();
    let staging = temp.path().join(PLUGIN_ID).join(VERSION);
    installed(temp.path(), &[(ICON, SVG), (FILE, PNG)]);
    assert!(verify_chat_chip_resources(&manifest(), &staging).is_ok());
    std::fs::write(staging.join(ICON), b"plain text").unwrap();
    assert!(matches!(
        verify_chat_chip_resources(&manifest(), &staging),
        Err(ManifestError::ChatChipResourceInvalid(_))
    ));
}

#[test]
fn icon_data_url_uses_sniffed_type_and_falls_back_to_none_without_plugin_icon() {
    let temp = tempfile::tempdir().unwrap();
    let record = installed(temp.path(), &[(ICON, SVG), (FILE, PNG)]);
    let chips = &record.manifest.contributions.as_ref().unwrap().chat_chips;
    let url = chip_icon_data_url(&record, temp.path(), &chips[0]).unwrap();
    assert!(url.starts_with("data:image/svg+xml;base64,"), "{url}");
    // 没声明图标、插件也没有图标：交给前端回退。
    assert_eq!(chip_icon_data_url(&record, temp.path(), &chips[1]), None);
    // 图标被改（哈希对不上）：同样回退。
    let tampered = chip_record(chip_manifest_json(), TRUST_OFFICIAL);
    assert_eq!(chip_icon_data_url(&tampered, temp.path(), &chips[0]), None);
}
