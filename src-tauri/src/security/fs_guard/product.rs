//! 产品目录保护：文件通道 / 命令通道 / 插件创建模式授予共用的判定与拒绝文案。

use super::*;

impl FileSecurityGuard {
    /// 产品目录判定的**唯一**入口。
    ///
    /// `conversations_dir` 物理上位于 `<config_dir>/StablEdge` 之下（软保护
    /// 层），但它是 Agent 文件产出的落盘目标，必须始终可写；这条豁免与
    /// 白名单无关，因此留在这里而不是下沉到 `ProductScope`。
    pub(super) fn product_blocking_root(&self, resolved: &Path) -> Option<&Path> {
        self.product_blocking_root_kind(resolved)
            .map(|(root, _)| root)
    }

    /// 同 [`Self::product_blocking_root`]，额外给出命中根的类别，供拒绝文案分岸。
    pub(super) fn product_blocking_root_kind(
        &self,
        resolved: &Path,
    ) -> Option<(&Path, ProductRootKind)> {
        if self
            .product_exempt_subtrees()
            .iter()
            .any(|dir| Self::path_starts_with(resolved, dir))
        {
            return None;
        }
        self.product_scope.blocking_root_kind(resolved)
    }

    /// 位于应用数据目录内、却必须可读写的子树：对话产出、子代理工作树、当前账号默认知识库，
    /// 以及本地模型核心的 `config.yaml` 与 `providers/`（只在有本地核心的形态）。
    /// 文件通道、命令通道与 Skill 脚本沙箱的可写根检查共用这一份，口径不能分叉。
    pub fn product_exempt_subtrees(&self) -> Vec<PathBuf> {
        let mut exempt = vec![self.conversations_dir.clone(), self.worktrees_dir.clone()];
        exempt.extend(self.account_kb_exempt_dir());
        exempt.extend(crate::storage::paths_ext::me_core_agent_editable(
            &self.user_root,
        ));
        exempt
    }

    /// 当前账号的默认知识库 `<user_root>/KnowledgeBase`（0.4.5 起按账号存放）。
    ///
    /// 它与 `conversations_dir` 一样物理上位于应用数据目录内，却是 Agent 的知识库根，必须可读写。
    /// 只在知识库正在用这个账号默认路径时豁免，且只认本 guard 绑定账号的 `user_root`：
    /// 其他账号目录下的 `KnowledgeBase`、本账号 `user_root` 的其余部分仍受保护。
    pub(super) fn account_kb_exempt_dir(&self) -> Option<PathBuf> {
        let account_kb = crate::storage::paths_ext::default_kb_path(&self.user_root);
        crate::storage::paths_ext::paths_equivalent(&self.knowledge_base_path, &account_kb)
            .then_some(account_kb)
    }

    /// 校验一个待放行的目录（插件创建模式授予前调用，见 `plugin_studio_grant_open`）。
    /// 名字沿用旧版持久白名单（0.4.6 已删）的叫法。
    ///
    /// 除 `ProductScope` 的通用规则外，这里额外收窄应用数据目录：只允许其中的
    /// 插件安装目录（"Agent 修改已安装插件"的场景），整目录放行会把登录凭据与
    /// `user.db` 一并交出去。这条规则留在 guard 层是因为只有它知道 `user_root`。
    pub fn validate_allowlist_entry(&self, path: &Path) -> Result<PathBuf, String> {
        let resolved = self
            .product_scope
            .validate_entry(path)
            .map_err(|reason| reason.message(path))?;

        if let Some(app_data) = self.product_scope.app_data_root() {
            let plugin_root = self.plugin_install_root();
            if Self::path_starts_with(&resolved, app_data)
                && !Self::path_starts_with(&resolved, &plugin_root)
            {
                return Err(AllowlistRejection::InsideAppDataRoot.message(path));
            }
        }

        Ok(resolved)
    }

    /// 判定一条 shell 命令文本是否引用了受保护产品目录。
    ///
    /// 入参需已转小写并把 `/` 归一为 `\`。`conversations_dir` 与文件通道同口径豁免：
    /// 生图、截图等产物落在这里，Agent 必须能用命令处理它们；当前账号默认知识库同理。
    pub fn command_blocking_root(&self, command: &str) -> Option<&Path> {
        let exempt = self.product_exempt_subtrees();
        self.product_scope.command_blocking_root(command, &exempt)
    }
}

/// 产品目录拒绝文案，按命中的根分岸。
///
/// 历史文案不分类别地追加"若这是插件源码或开发仓库，请加入产品目录白名单"。正式
/// 安装包下软保护只剩应用数据目录（`dev_source_root` 只认 cargo 布局），于是这句
/// 提示实际是在教用户放行自己的登录凭据与 `user.db`——必须按类别给不同出路。
pub(super) fn product_denial_message(path: &str, root: &Path, kind: ProductRootKind) -> String {
    match kind {
        ProductRootKind::Executable => format!(
            "Path '{}' is inside the running application directory ('{}'). \
             该目录任何情况下都不可访问。",
            path,
            root.display()
        ),
        ProductRootKind::DevSource => format!(
            "Path '{}' is inside the StablEdge source repository ('{}'). \
             开启「能力 > 插件 > 插件创建模式」后可访问。",
            path,
            root.display()
        ),
        ProductRootKind::AppData => format!(
            "Path '{}' is inside the StablEdge application data directory ('{}'). \
             该目录含登录凭据与本地数据库，不应由 Agent 访问；\
             如需修改已安装的插件，请开启「能力 > 插件 > 插件创建模式」。",
            path,
            root.display()
        ),
    }
}
