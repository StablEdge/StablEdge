//! 插件编辑器（`contributions.editors[]`）与写回权限 `editor.write_document` 的安装校验。
//!
//! 由 `validate_v3_surfaces` 调用，错误仍是 `ManifestError::InvalidField`；
//! 名称、id 的通用规则复用 `validate_v3_surfaces` 的辅助函数。

use std::collections::HashSet;

use super::super::registry_permissions::PERMISSION_EDITOR_WRITE_DOCUMENT;
use super::limits;
use super::surface_types::{PluginEditorContribution, PluginEditorMode};
use super::validate_v3_surfaces::{invalid, unique_ids, valid_text, SurfaceResult};
use super::{PluginContributions, PluginManifest};

fn valid_extension(value: &str) -> bool {
    (1..=limits::MAX_EDITOR_EXTENSION_CHARS).contains(&value.len())
        && value
            .bytes()
            .all(|byte| byte.is_ascii_lowercase() || byte.is_ascii_digit())
}

impl PluginManifest {
    /// 编辑器声明与写回权限。
    pub(super) fn validate_v3_editors(
        &self,
        contributions: &PluginContributions,
        workspace_ids: &HashSet<&str>,
    ) -> SurfaceResult {
        self.validate_editor_write_permission(contributions)?;
        validate_editors(&contributions.editors, workspace_ids)
    }

    /// 申请写回却没有可读写编辑器是死配置，且会让安装页多出一条无用的授权。
    /// 反向不强制：`mode=readwrite` 但未申请权限的编辑器在运行时按只读处理，
    /// 0.4.5 已安装的包不会因此失效。
    fn validate_editor_write_permission(
        &self,
        contributions: &PluginContributions,
    ) -> SurfaceResult {
        let requests_write = self
            .requested_permissions
            .iter()
            .any(|request| request.permission == PERMISSION_EDITOR_WRITE_DOCUMENT);
        let has_readwrite = contributions
            .editors
            .iter()
            .any(|editor| editor.mode == PluginEditorMode::Readwrite);
        if requests_write && !has_readwrite {
            return invalid(
                "requested_permissions (editor.write_document requires a readwrite editor)",
            );
        }
        Ok(())
    }
}

fn validate_editors(
    editors: &[PluginEditorContribution],
    workspace_ids: &HashSet<&str>,
) -> SurfaceResult {
    if editors.len() > limits::MAX_EDITORS {
        return invalid("contributions.editors (too many)");
    }
    if !unique_ids(editors.iter().map(|editor| editor.id.as_str())) {
        return invalid("contributions.editors[].id");
    }
    for editor in editors {
        if !valid_text(&editor.title, limits::MAX_EDITOR_TITLE_CHARS) {
            return invalid("contributions.editors[].title");
        }
        if !workspace_ids.contains(editor.workspace.as_str()) {
            return invalid("contributions.editors[].workspace");
        }
        let mut extensions = HashSet::new();
        if editor.extensions.is_empty()
            || editor.extensions.len() > limits::MAX_EDITOR_EXTENSIONS
            || !editor
                .extensions
                .iter()
                .all(|extension| valid_extension(extension) && extensions.insert(extension))
        {
            return invalid("contributions.editors[].extensions");
        }
    }
    Ok(())
}
