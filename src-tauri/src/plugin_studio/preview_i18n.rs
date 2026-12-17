//! 预览包的 UI 词表来源（8-6 宿主部分）。`plugin_i18n_messages` 收到保留 id 时只从当前有效的
//! 预览登记读：语言声明取预览包自己的 manifest，文件按清单哈希读，和预览读界面资源走同一条
//! [`read_verified`]。不查注册表，同 id 已安装插件的词表混不进来。

use std::path::Path;
use std::sync::Arc;

use crate::plugin::manifest::PluginI18n;
use crate::plugin::workspace::{read_verified, PluginWorkspaceService, PreviewBinding};

pub(crate) struct PreviewCatalogSource {
    binding: Arc<PreviewBinding>,
}

impl PreviewCatalogSource {
    /// 当前账号下仍有效的预览；停止、作废、过期或切换账号后为 `None`。
    pub(crate) fn current(workspace: &PluginWorkspaceService) -> Option<Self> {
        workspace
            .current_preview_binding()
            .map(|binding| Self { binding })
    }

    pub(crate) fn i18n(&self) -> Option<&PluginI18n> {
        self.binding.manifest().i18n.as_ref()
    }

    /// 读预览包里清单声明过的文件；没声明、超限、哈希不符或越界都返回 `None`。
    pub(crate) fn read(&self, relative: &str, max_bytes: u64) -> Option<Vec<u8>> {
        let normalized = relative.replace('\\', "/");
        let expected = self.binding.manifest().files.get(&normalized)?;
        let root = self.binding.package_root();
        read_verified(root, Path::new(&normalized), expected, max_bytes)
            .ok()
            .map(|(_, bytes)| bytes)
    }
}
