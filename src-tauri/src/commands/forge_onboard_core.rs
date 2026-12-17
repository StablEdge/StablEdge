//! 从本机命令行工具导入代码托管账号的命令体（方案 C 支10b）：图形版 `forge_gh_import` /
//! `forge_glab_import` 与终端桥 `forge.onboard.cli_import` 共用，两种宿主都编。
//!
//! 能导入哪些工具由 [`IMPORTERS`] 数据表声明（平台、显示名、可执行文件、接受的参数、读令牌的
//! 函数、账号来源），调用方按平台查表分派，不写厂商分支。
//!
//! 流程分两段，中间由调用方拿账号写锁：[`prepare`] 读令牌并联网校验（不持锁），
//! [`save`] 写 Keyring 与索引（持锁）。令牌只在宿主内存与 OS Keyring 之间流转。

use std::future::Future;
use std::pin::Pin;

use zeroize::Zeroizing;

use super::forge::store;
use crate::forge::accounts::{verify_account, AccountAddInput};
use crate::forge::cli::CliHost;
use crate::forge::codes;
use crate::forge::store::AccountStore;
use crate::forge::types::{
    ForgeAccountInfo, ForgeAccountOrigin, ForgeError, ForgePlatform, ForgeResult,
};
use crate::forge::{gh_import, gh_reference, gh_reference_health, glab_import};
use crate::state::AppState;

/// 导入请求接受的参数名（也是终端桥上的字段名）。
pub mod params {
    pub const HOST: &str = "host";
    pub const REFERENCE: &str = "reference";
    pub const ALLOW_INSECURE_HTTP: &str = "allow_insecure_http";
}

/// 工具本身的失败归成这几类（终端桥放进错误对象的 `reason`，客户端按它选文案，不认厂商码）。
pub mod reasons {
    pub const NOT_INSTALLED: &str = "not_installed";
    pub const NOT_LOGGED_IN: &str = "not_logged_in";
    pub const TOOL_FAILED: &str = "tool_failed";
    pub const TOKEN_EXPIRING: &str = "token_expiring";
}

/// 读令牌的异步函数。
pub type TokenFuture<'a> = Pin<Box<dyn Future<Output = ForgeResult<String>> + Send + 'a>>;
type ReadToken = for<'a> fn(&'a CliHost) -> TokenFuture<'a>;

/// 一个可导入登录的命令行工具。
pub struct CliImporter {
    /// 按它分派（终端桥的 `platform`）。
    pub platform: ForgePlatform,
    /// 工具的显示名（产品名，不翻译）。
    pub display_name: &'static str,
    /// 可执行文件名。
    pub program: &'static str,
    /// 接受的参数（[`params`]）。不在表里的参数给了会被拒绝。
    pub params: &'static [&'static str],
    /// 作用域守卫日志里的操作名（沿用图形版命令名）。
    pub operation: &'static str,
    /// 这个工具自己的错误码 → [`reasons`]（码原样透传，这里只给归类）。
    pub errors: &'static [(&'static str, &'static str)],
    read: ReadToken,
    /// 普通导入的账号来源。
    origin: ForgeAccountOrigin,
    /// `reference: true`（跟随登录）时的账号来源；不支持跟随的为 `None`。
    reference_origin: Option<ForgeAccountOrigin>,
}

impl CliImporter {
    pub fn accepts(&self, param: &str) -> bool {
        self.params.contains(&param)
    }

    /// 工具本身的失败归类；不是它的码（网络、令牌无效等）为 `None`。
    pub fn failure_reason(&self, code: &str) -> Option<&'static str> {
        self.errors
            .iter()
            .find(|(c, _)| *c == code)
            .map(|(_, reason)| *reason)
    }

    fn origin_for(&self, reference: bool) -> ForgeResult<ForgeAccountOrigin> {
        match (reference, self.reference_origin) {
            (false, _) => Ok(self.origin),
            (true, Some(origin)) => Ok(origin),
            (true, None) => Err(ForgeError::new(
                codes::INVALID_INPUT,
                format!("{} 不支持跟随登录", self.display_name),
            )),
        }
    }
}

fn read_gh(host: &CliHost) -> TokenFuture<'_> {
    Box::pin(gh_import::read_token(host))
}

fn read_glab(host: &CliHost) -> TokenFuture<'_> {
    Box::pin(glab_import::read_token(host))
}

/// 可导入的工具（顺序即终端列表顺序）。
pub const IMPORTERS: &[CliImporter] = &[
    CliImporter {
        platform: ForgePlatform::Github,
        display_name: "GitHub CLI",
        program: crate::forge::constants::GH_PROGRAM,
        params: &[params::HOST, params::REFERENCE, params::ALLOW_INSECURE_HTTP],
        operation: "forge_gh_import",
        errors: &[
            (codes::GH_NOT_INSTALLED, reasons::NOT_INSTALLED),
            (codes::GH_NOT_LOGGED_IN, reasons::NOT_LOGGED_IN),
            (codes::GH_FAILED, reasons::TOOL_FAILED),
            (codes::GH_TOKEN_EXPIRING, reasons::TOKEN_EXPIRING),
        ],
        read: read_gh,
        origin: ForgeAccountOrigin::GhImport,
        reference_origin: Some(ForgeAccountOrigin::GhReference),
    },
    CliImporter {
        platform: ForgePlatform::Gitlab,
        display_name: "GitLab CLI",
        program: crate::forge::constants::GLAB_PROGRAM,
        params: &[params::HOST, params::ALLOW_INSECURE_HTTP],
        operation: "forge_glab_import",
        errors: &[
            (codes::GLAB_NOT_INSTALLED, reasons::NOT_INSTALLED),
            (codes::GLAB_NOT_LOGGED_IN, reasons::NOT_LOGGED_IN),
            (codes::GLAB_FAILED, reasons::TOOL_FAILED),
            (codes::GLAB_TOKEN_EXPIRING, reasons::TOKEN_EXPIRING),
        ],
        read: read_glab,
        origin: ForgeAccountOrigin::GlabImport,
        reference_origin: None,
    },
];

/// 按平台查表；没有对应工具时为 `None`。
pub fn importer(platform: ForgePlatform) -> Option<&'static CliImporter> {
    IMPORTERS.iter().find(|i| i.platform == platform)
}

/// 一次导入的入参。
pub struct ImportRequest<'a> {
    pub host: &'a str,
    pub reference: bool,
    pub allow_insecure_http: bool,
}

/// 读到并校验过、还没保存的账号。
pub struct Prepared {
    store: AccountStore,
    account: ForgeAccountInfo,
    token: Zeroizing<String>,
}

/// 读令牌，按个人令牌同样的规则校验身份与权限范围（联网，不持账号写锁）。
/// 存储的用户作用域在这里固定，之后切换账号也不会写到别的账号下。
pub async fn prepare(
    state: &AppState,
    importer: &CliImporter,
    request: ImportRequest<'_>,
) -> ForgeResult<Prepared> {
    let origin = importer.origin_for(request.reference)?;
    let host = CliHost::parse(request.host, request.allow_insecure_http)?;
    let token = Zeroizing::new((importer.read)(&host).await?);
    let store = store(state);
    let input = AccountAddInput {
        platform: importer.platform,
        host: host.as_str(),
        token: &token,
        allow_insecure_http: request.allow_insecure_http,
    };
    let account = verify_account(&store, &input, origin).await?;
    Ok(Prepared {
        store,
        account,
        token,
    })
}

/// 写 Keyring 与索引（调用方持账号写锁）。跟随登录的账号：刚从工具读到的不用马上再核对，
/// 之前核对不了的记录也清掉。
pub fn save(prepared: Prepared) -> ForgeResult<ForgeAccountInfo> {
    let Prepared {
        store,
        account,
        token,
    } = prepared;
    store.save(account.clone(), &token)?;
    if account.origin == ForgeAccountOrigin::GhReference {
        let entry = store.entry_name(&account.key);
        gh_reference::mark_checked(&entry);
        gh_reference_health::record(&entry, None);
    }
    Ok(account)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_importer_takes_host_and_insecure_flag() {
        for importer in IMPORTERS {
            assert!(importer.accepts(params::HOST), "{}", importer.display_name);
            assert!(importer.accepts(params::ALLOW_INSECURE_HTTP));
            assert_eq!(
                importer.accepts(params::REFERENCE),
                importer.reference_origin.is_some(),
                "声明了 reference 就要有跟随登录的来源"
            );
        }
    }

    #[test]
    fn importer_lookup_is_by_platform() {
        assert_eq!(
            importer(ForgePlatform::Github).map(|i| i.origin),
            Some(ForgeAccountOrigin::GhImport)
        );
        assert_eq!(
            importer(ForgePlatform::Gitlab).map(|i| i.origin),
            Some(ForgeAccountOrigin::GlabImport)
        );
        assert!(importer(ForgePlatform::Gitee).is_none());
    }

    #[test]
    fn every_importer_classifies_all_four_tool_failures() {
        for importer in IMPORTERS {
            let mut got: Vec<&str> = importer.errors.iter().map(|(_, r)| *r).collect();
            got.sort_unstable();
            let mut want = vec![
                reasons::NOT_INSTALLED,
                reasons::NOT_LOGGED_IN,
                reasons::TOOL_FAILED,
                reasons::TOKEN_EXPIRING,
            ];
            want.sort_unstable();
            assert_eq!(got, want, "{}", importer.display_name);
            assert_eq!(importer.failure_reason(codes::NETWORK), None);
        }
    }

    #[test]
    fn reference_only_where_declared() {
        let gh = importer(ForgePlatform::Github).unwrap();
        assert_eq!(
            gh.origin_for(true).unwrap(),
            ForgeAccountOrigin::GhReference
        );
        let glab = importer(ForgePlatform::Gitlab).unwrap();
        assert_eq!(
            glab.origin_for(true).unwrap_err().code,
            codes::INVALID_INPUT
        );
    }
}
