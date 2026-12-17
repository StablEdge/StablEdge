//! deep-link 回调收口（方案 C O1）：图形版 setup 收到 `stabledge://…` 只转给 [`on_deep_link`]，
//! 这里再交插件 OAuth broker 的 `handle_callback_url`（它校验 state、host、path）。
//! 纯终端宿主没有 deep-link 注册（Q-268 不注册）：custom_scheme 插件在终端里照常发起，用户把浏览器跳到的
//! `stabledge://…` 地址粘回来，走 `complete_manual`，校验和这里收到的回调是同一套（state、scheme、host、path）。

/// 本应用注册的 deep-link scheme（按形态取自 product.rs）。
pub const SCHEME: &str = crate::product::DEEP_LINK_SCHEME;

/// 收到一条 deep-link：不是本应用的 scheme 就忽略；是的话后台交给插件 OAuth。
/// 回调地址带 code 和 state，失败日志只记错误码。
pub fn on_deep_link(url: &str) {
    if !is_ours(url) {
        return;
    }
    let callback = url.to_owned();
    crate::runtime::spawn_background(async move {
        let Some(state) = super::try_app_state() else {
            tracing::warn!("plugin OAuth deep-link callback before AppState is ready");
            return;
        };
        if let Err(error) = state.plugin_oauth.handle_callback_url(&callback).await {
            tracing::warn!(
                code = error.code,
                "plugin OAuth deep-link callback rejected"
            );
        }
    });
}

pub(crate) fn is_ours(url: &str) -> bool {
    url::Url::parse(url).is_ok_and(|parsed| parsed.scheme() == SCHEME)
}

#[cfg(test)]
mod tests {
    use super::{is_ours, SCHEME};

    #[test]
    fn only_the_app_scheme_is_handled() {
        assert!(is_ours(&format!(
            "{SCHEME}://plugin-oauth/callback?code=a&state=b"
        )));
        assert!(!is_ours("https://example.com/callback?code=a"));
        assert!(!is_ours("stabledge-companion://pair?v=2"));
        assert!(!is_ours("not a url"));
    }
}
