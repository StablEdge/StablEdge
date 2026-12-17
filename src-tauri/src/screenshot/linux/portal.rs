//! 调 xdg-desktop-portal 的 `org.freedesktop.portal.Screenshot`（`interactive=true`）：由系统自己的
//! 截图界面让用户框选（GNOME 下是系统截图界面），X11 与 Wayland 同一条路。Wayland 不允许应用自己盖
//! 全屏覆盖层取框，所以 Linux 不走 engine/ 的覆盖层（0.4.7 再接）。
//!
//! 先订阅自己那条 Request 的 `Response` 再发调用，否则回得快时会漏掉（同
//! `focus::capture::linux::portal::dbus`）。用 zbus 的异步 API，总线 I/O 在 zbus 自己的执行器线程上跑。

use std::collections::HashMap;
use std::path::PathBuf;
use std::time::Duration;

use futures_util::StreamExt;
use zbus::proxy::{CacheProperties, SignalStream};
use zbus::zvariant::{OwnedObjectPath, OwnedValue, Value};
use zbus::{Connection, Proxy};

const DESTINATION: &str = "org.freedesktop.portal.Desktop";
const DESKTOP_PATH: &str = "/org/freedesktop/portal/desktop";
const REQUEST_PATH_PREFIX: &str = "/org/freedesktop/portal/desktop/request";
const SCREENSHOT_IFACE: &str = "org.freedesktop.portal.Screenshot";
const REQUEST_IFACE: &str = "org.freedesktop.portal.Request";
const SCREENSHOT_METHOD: &str = "Screenshot";
const RESPONSE_SIGNAL: &str = "Response";
const RESULT_URI: &str = "uri";
/// 没有父窗口句柄时传空串（portal 规范允许）。
const NO_PARENT: &str = "";
/// handle_token 只能含字母、数字、下划线。
const TOKEN_PREFIX: &str = "stabledge_shot_";
/// 每次方法调用最多等多久：调用本身只是登记请求、马上返回。
const CALL_TIMEOUT: Duration = Duration::from_secs(30);
/// 等用户在系统截图界面里操作的上限：portal 在操作期间崩了时 `Response` 永远不来。
const RESPONSE_LIMIT: Duration = Duration::from_secs(600);
/// Request.Response 的 response：0 成功、1 用户取消；其余是被拒或以别的方式结束。
const RESPONSE_OK: u32 = 0;
const RESPONSE_CANCELLED: u32 = 1;

/// 一次 portal 截图的结局。
#[derive(Debug)]
pub(super) enum Outcome {
    /// 系统存好的图片文件。
    Saved(PathBuf),
    /// 用户在系统界面里取消。
    Cancelled,
}

/// 发起交互截图，阻塞（异步）到用户在系统界面里选完或取消。错误串只进日志。
pub(super) async fn screenshot() -> Result<Outcome, String> {
    let conn = Connection::session()
        .await
        .map_err(|e| format!("no session bus: {e}"))?;
    let sender = conn
        .unique_name()
        .map(|name| name.to_string())
        .ok_or_else(|| "session bus connection has no unique name".to_owned())?;
    let token = format!("{TOKEN_PREFIX}{}", uuid::Uuid::new_v4().simple());
    let expected = request_path(&sender, &token);
    let mut responses = Box::pin(subscribe(&conn, &expected).await?);

    let portal = proxy(&conn, DESKTOP_PATH, SCREENSHOT_IFACE).await?;
    let options: HashMap<&str, Value<'_>> = HashMap::from([
        ("handle_token", Value::from(token.as_str())),
        ("interactive", Value::from(true)),
        ("modal", Value::from(true)),
    ]);
    // 参数元组要活到下面 await 完：call 返回的 future 借着它。
    let args = (NO_PARENT, options);
    let call = portal.call(SCREENSHOT_METHOD, &args);
    let handle: OwnedObjectPath = tokio::time::timeout(CALL_TIMEOUT, call)
        .await
        .map_err(|_| format!("Screenshot call: no reply within {CALL_TIMEOUT:?}"))?
        .map_err(|e| format!("Screenshot call: {e}"))?;
    if handle.as_str() != expected {
        // 很老的 portal 不认 handle_token，只能改订它给的路径；这中间回来的 Response 会漏掉。
        tracing::warn!(
            handle = handle.as_str(),
            "screenshot portal: request handle differs from handle_token"
        );
        responses = Box::pin(subscribe(&conn, handle.as_str()).await?);
    }

    let Ok(message) = tokio::time::timeout(RESPONSE_LIMIT, responses.next()).await else {
        close_request(&conn, handle.as_str()).await;
        return Err(format!("no response within {RESPONSE_LIMIT:?}"));
    };
    let message = message.ok_or_else(|| "response stream ended".to_owned())?;
    let (code, results): (u32, HashMap<String, OwnedValue>) = message
        .body()
        .deserialize()
        .map_err(|e| format!("bad Response body: {e}"))?;
    outcome(code, &results)
}

async fn proxy<'p>(
    conn: &Connection,
    path: &'p str,
    iface: &'static str,
) -> Result<Proxy<'p>, String> {
    let failed = |e: zbus::Error| format!("portal proxy {iface}: {e}");
    zbus::proxy::Builder::<Proxy<'p>>::new(conn)
        .destination(DESTINATION)
        .and_then(|builder| builder.path(path))
        .and_then(|builder| builder.interface(iface))
        .map_err(failed)?
        .cache_properties(CacheProperties::No)
        .build()
        .await
        .map_err(failed)
}

/// 订阅一条 Request 的 `Response`；流不借用 proxy，可以先订好再发调用。
async fn subscribe(conn: &Connection, path: &str) -> Result<SignalStream<'static>, String> {
    proxy(conn, path, REQUEST_IFACE)
        .await?
        .receive_signal(RESPONSE_SIGNAL)
        .await
        .map_err(|e| format!("subscribe Response: {e}"))
}

/// portal 关掉 Request 后不再发 `Response`、系统界面随之消失；关不掉只记日志。
async fn close_request(conn: &Connection, path: &str) {
    let closed = match proxy(conn, path, REQUEST_IFACE).await {
        Ok(request) => request
            .call_noreply("Close", &())
            .await
            .map_err(|e| e.to_string()),
        Err(e) => Err(e),
    };
    if let Err(error) = closed {
        tracing::debug!(%error, "screenshot portal: Request.Close failed");
    }
}

/// Request 对象的路径：发送方唯一名去掉开头的 `:`、`.` 换成 `_`，再接上 handle_token。
fn request_path(sender: &str, token: &str) -> String {
    let sender = sender.trim_start_matches(':').replace('.', "_");
    format!("{REQUEST_PATH_PREFIX}/{sender}/{token}")
}

fn outcome(code: u32, results: &HashMap<String, OwnedValue>) -> Result<Outcome, String> {
    match code {
        RESPONSE_OK => {}
        RESPONSE_CANCELLED => return Ok(Outcome::Cancelled),
        other => return Err(format!("portal refused the screenshot (response {other})")),
    }
    let uri = results
        .get(RESULT_URI)
        .and_then(|value| string(value))
        .ok_or_else(|| "portal returned no uri".to_owned())?;
    file_path(&uri).map(Outcome::Saved)
}

/// a{sv} 里的值可能被包在一层或几层 variant 里，先剥掉。
fn string(value: &Value<'_>) -> Option<String> {
    match value {
        Value::Value(inner) => string(inner),
        Value::Str(s) => Some(s.as_str().to_owned()),
        _ => None,
    }
}

/// 只认本机文件 URI（`file:///…`，带百分号转义）。
fn file_path(uri: &str) -> Result<PathBuf, String> {
    let parsed = url::Url::parse(uri).map_err(|e| format!("bad screenshot uri: {e}"))?;
    if parsed.scheme() != "file" {
        return Err(format!(
            "screenshot uri is not a local file: {}",
            parsed.scheme()
        ));
    }
    parsed
        .to_file_path()
        .map_err(|()| "screenshot uri has no local path".to_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn results(uri: &str) -> HashMap<String, OwnedValue> {
        HashMap::from([(
            RESULT_URI.to_owned(),
            OwnedValue::try_from(Value::from(uri)).unwrap(),
        )])
    }

    #[test]
    fn request_path_follows_the_portal_rule() {
        assert_eq!(
            request_path(":1.234", "stabledge_shot_x"),
            "/org/freedesktop/portal/desktop/request/1_234/stabledge_shot_x"
        );
    }

    #[test]
    fn ok_response_gives_the_decoded_file_path() {
        let got = outcome(
            RESPONSE_OK,
            &results("file:///home/u/Pictures/Screenshot%20from%201.png"),
        );
        match got {
            Ok(Outcome::Saved(path)) => {
                assert_eq!(
                    path,
                    PathBuf::from("/home/u/Pictures/Screenshot from 1.png")
                );
            }
            other => panic!("unexpected {other:?}"),
        }
    }

    #[test]
    fn cancel_and_refusal_are_told_apart() {
        assert!(matches!(
            outcome(RESPONSE_CANCELLED, &HashMap::new()),
            Ok(Outcome::Cancelled)
        ));
        assert!(outcome(2, &results("file:///tmp/a.png")).is_err());
        assert!(outcome(RESPONSE_OK, &HashMap::new()).is_err());
        assert!(outcome(RESPONSE_OK, &results("https://example.com/a.png")).is_err());
    }
}
