//! OAuth 用的 HTTP 调用：复用远程 MCP 的 reqwest Client（出站规则、DNS 过滤、代理开关、只跟同源
//! 307/308），每个请求另加总超时与响应体上限。表单体手工编码（reqwest013 没开 `form` 特性）。
//! 错误只带步骤名，不带 URL 参数、请求体或响应原文。

use super::super::client::http_client::build_client;
use super::super::client::remote_plan::RemotePlan;
use super::super::codes::{McpError, McpResult, LOCAL_MCP_URL_BLOCKED};
use super::super::constants_oauth::{OAUTH_HTTP_TIMEOUT, OAUTH_RESPONSE_MAX_BYTES};
use super::discovery::{parse_www_authenticate, Challenge};
use super::failed;
use crate::security::outbound_mcp::{check_mcp_url, McpOutboundRules};
use reqwest013::header::{ACCEPT, CONTENT_TYPE, WWW_AUTHENTICATE};
use serde::de::DeserializeOwned;
use url::Url;

const FORM_CONTENT_TYPE: &str = "application/x-www-form-urlencoded";
const JSON_CONTENT_TYPE: &str = "application/json";
const PROBE_ACCEPT: &str = "application/json, text/event-stream";
const SSE_ACCEPT: &str = "text/event-stream";
/// 探测 401 用的 initialize（服务器要鉴权时在读这个请求体之前就回 401）。
const PROBE_BODY: &str = r#"{"jsonrpc":"2.0","id":0,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"StablEdge","version":"0"}}}"#;

/// 一次请求的结果：状态码 + 有上限的响应体。
pub struct Reply {
    pub status: u16,
    pub body: Vec<u8>,
}

pub struct OAuthHttp {
    client: reqwest013::Client,
    rules: McpOutboundRules,
}

impl OAuthHttp {
    pub fn new(plan: &RemotePlan) -> McpResult<Self> {
        Ok(Self {
            client: build_client(plan)?,
            rules: McpOutboundRules::new(plan.allow_private_network),
        })
    }

    fn check(&self, url: &Url) -> McpResult<()> {
        check_mcp_url(url, &self.rules).map_err(|_| {
            McpError::new(
                LOCAL_MCP_URL_BLOCKED,
                "oauth endpoint is blocked by outbound rules",
            )
        })
    }

    async fn send(&self, step: &str, request: reqwest013::RequestBuilder) -> McpResult<Reply> {
        let run = async {
            let mut response = request
                .send()
                .await
                .map_err(|_| failed(step, "request failed"))?;
            let status = response.status().as_u16();
            let mut body = Vec::new();
            while let Some(chunk) = response
                .chunk()
                .await
                .map_err(|_| failed(step, "response read failed"))?
            {
                if body.len() + chunk.len() > OAUTH_RESPONSE_MAX_BYTES {
                    return Err(failed(step, "response too large"));
                }
                body.extend_from_slice(&chunk);
            }
            Ok(Reply { status, body })
        };
        tokio::time::timeout(OAUTH_HTTP_TIMEOUT, run)
            .await
            .map_err(|_| failed(step, "request timed out"))?
    }

    /// GET JSON 元数据：非 2xx 或解析不了返回 `Ok(None)`（换下一个候选地址），网络错误返回 `Err`。
    pub async fn get_json<T: DeserializeOwned>(
        &self,
        step: &str,
        url: &Url,
    ) -> McpResult<Option<T>> {
        self.check(url)?;
        let request = self
            .client
            .get(url.clone())
            .header(ACCEPT, JSON_CONTENT_TYPE);
        let reply = self.send(step, request).await?;
        if !(200..300).contains(&reply.status) {
            return Ok(None);
        }
        Ok(serde_json::from_slice(&reply.body).ok())
    }

    /// 不带凭据请求 MCP 端点：401 时取 Bearer 质询；服务器不要求鉴权或没给质询时 `None`。
    /// 只读响应头，不读响应体（旧 HTTP+SSE 的 GET 可能是长连接）。
    pub async fn probe_challenge(
        &self,
        url: &Url,
        legacy_sse: bool,
    ) -> McpResult<Option<Challenge>> {
        self.check(url)?;
        let request = if legacy_sse {
            self.client.get(url.clone()).header(ACCEPT, SSE_ACCEPT)
        } else {
            self.client
                .post(url.clone())
                .header(ACCEPT, PROBE_ACCEPT)
                .header(CONTENT_TYPE, JSON_CONTENT_TYPE)
                .body(PROBE_BODY)
        };
        let response = tokio::time::timeout(OAUTH_HTTP_TIMEOUT, request.send())
            .await
            .map_err(|_| failed("probe", "request timed out"))?
            .map_err(|_| failed("probe", "request failed"))?;
        if response.status().as_u16() != 401 {
            return Ok(None);
        }
        Ok(response
            .headers()
            .get_all(WWW_AUTHENTICATE)
            .iter()
            .filter_map(|value| value.to_str().ok())
            .find_map(parse_www_authenticate))
    }

    /// POST 表单（令牌端点 / 吊销端点）。
    pub async fn post_form(
        &self,
        step: &str,
        url: &Url,
        pairs: &[(&str, &str)],
    ) -> McpResult<Reply> {
        self.check(url)?;
        let body = encode_form(pairs);
        let request = self
            .client
            .post(url.clone())
            .header(ACCEPT, JSON_CONTENT_TYPE)
            .header(CONTENT_TYPE, FORM_CONTENT_TYPE)
            .body(body);
        self.send(step, request).await
    }

    /// POST JSON（动态注册端点）。
    pub async fn post_json(
        &self,
        step: &str,
        url: &Url,
        body: &serde_json::Value,
    ) -> McpResult<Reply> {
        self.check(url)?;
        let request = self
            .client
            .post(url.clone())
            .header(ACCEPT, JSON_CONTENT_TYPE)
            .header(CONTENT_TYPE, JSON_CONTENT_TYPE)
            .body(body.to_string());
        self.send(step, request).await
    }
}

/// `application/x-www-form-urlencoded`；空值的参数不发。
pub fn encode_form(pairs: &[(&str, &str)]) -> String {
    let mut serializer = url::form_urlencoded::Serializer::new(String::new());
    for (key, value) in pairs.iter().filter(|(_, v)| !v.is_empty()) {
        serializer.append_pair(key, value);
    }
    serializer.finish()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn form_encoding_escapes_and_skips_empty_values() {
        let body = encode_form(&[
            ("grant_type", "authorization_code"),
            ("redirect_uri", "http://127.0.0.1:5/callback"),
            ("code_verifier", "a+b/c=d"),
            ("client_secret", ""),
        ]);
        assert_eq!(
            body,
            "grant_type=authorization_code&redirect_uri=http%3A%2F%2F127.0.0.1%3A5%2Fcallback&code_verifier=a%2Bb%2Fc%3Dd"
        );
    }

    #[test]
    fn blocked_endpoints_are_refused_before_sending() {
        let http =
            OAuthHttp::new(&super::super::super::client::remote_plan::test_plan(&[])).unwrap();
        let metadata = Url::parse("http://169.254.169.254/latest").unwrap();
        assert_eq!(
            http.check(&metadata).unwrap_err().code,
            LOCAL_MCP_URL_BLOCKED
        );
        let insecure = Url::parse("http://auth.example.com/token").unwrap();
        assert!(http.check(&insecure).is_err());
        assert!(http
            .check(&Url::parse("https://auth.example.com/token").unwrap())
            .is_ok());
    }
}
