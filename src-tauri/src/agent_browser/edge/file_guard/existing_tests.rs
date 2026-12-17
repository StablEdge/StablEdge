//! 守卫就绪：下载禁用、启动前已存在的 target 全部挂好之前 `start` 不返回，超时未挂好的被关掉。

use super::tests::{connected, deny_all_judge, FakeBrowser, QUIET_WINDOW, TEST_GUARD, THREAD};
use super::*;

/// 单测用的就绪时限：够内存传输往返，又不让超时分支拖慢测试。
const SHORT_READY: Duration = Duration::from_millis(300);
const INITIAL_PAGE: &str = "T-initial";
const EXTENSION_WORKER: &str = "T-worker";

fn targets(list: &[(&str, &str)]) -> Value {
    let infos: Vec<Value> = list
        .iter()
        .map(|(id, kind)| json!({ "targetId": id, "type": kind }))
        .collect();
    json!({ "targetInfos": infos })
}

type StartHandle = tokio::task::JoinHandle<BackendResult<FileGuard>>;

fn spawn_start(cdp: Arc<CdpClient>, ready: Duration) -> StartHandle {
    tokio::spawn(async move { FileGuard::start_within(cdp, THREAD, deny_all_judge(), ready).await })
}

/// 应答浏览器级自动附加与下载禁用，返回下载禁用那条命令。
async fn answer_preamble(browser: &mut FakeBrowser) -> Value {
    browser.expect_ok("Target.setAutoAttach", None).await;
    browser.expect_ok("Browser.setDownloadBehavior", None).await
}

async fn finished(start: StartHandle) -> BackendResult<FileGuard> {
    tokio::time::timeout(TEST_GUARD, start)
        .await
        .expect("start must resolve")
        .expect("start task must not panic")
}

#[tokio::test]
async fn downloads_are_denied_before_the_guard_is_ready() {
    let (cdp, mut browser) = connected();
    let start = spawn_start(cdp, SHORT_READY);
    let request = answer_preamble(&mut browser).await;
    assert_eq!(request["params"]["behavior"], DOWNLOAD_BEHAVIOR_DENY);
    browser
        .expect_reply("Target.getTargets", None, targets(&[]))
        .await;
    assert!(finished(start).await.is_ok());
}

#[tokio::test]
async fn start_fails_closed_when_downloads_cannot_be_denied() {
    let (cdp, mut browser) = connected();
    let start = spawn_start(cdp, SHORT_READY);
    browser.expect_ok("Target.setAutoAttach", None).await;
    browser.expect_error("Browser.setDownloadBehavior").await;
    let err = finished(start).await.unwrap_err().to_string();
    assert!(err.contains(ERROR_FILE_GUARD_UNAVAILABLE), "{err}");
}

#[tokio::test]
async fn start_fails_closed_when_targets_cannot_be_listed() {
    let (cdp, mut browser) = connected();
    let start = spawn_start(cdp, SHORT_READY);
    answer_preamble(&mut browser).await;
    browser.expect_error("Target.getTargets").await;
    let err = finished(start).await.unwrap_err().to_string();
    assert!(err.contains(ERROR_FILE_GUARD_UNAVAILABLE), "{err}");
}

#[tokio::test]
async fn start_waits_until_every_pre_existing_target_is_armed() {
    let (cdp, mut browser) = connected();
    // 就绪时限放长：这里验证的是「等」，不是超时。
    let start = spawn_start(cdp, TEST_GUARD);
    answer_preamble(&mut browser).await;
    let existing = targets(&[(INITIAL_PAGE, "page"), (EXTENSION_WORKER, "service_worker")]);
    browser
        .expect_reply("Target.getTargets", None, existing)
        .await;
    tokio::time::sleep(QUIET_WINDOW).await;
    assert!(
        !start.is_finished(),
        "guard must not be ready before the initial targets are armed"
    );

    browser.attach("S-page", INITIAL_PAGE, "page", false);
    browser.expect_ok("Fetch.enable", Some("S-page")).await;
    browser
        .expect_ok("Target.setAutoAttach", Some("S-page"))
        .await;
    assert!(
        !start.is_finished(),
        "the extension worker is still unarmed"
    );

    browser.attach("S-worker", EXTENSION_WORKER, "service_worker", false);
    browser.expect_ok("Fetch.enable", Some("S-worker")).await;
    let guard = finished(start).await.expect("guard becomes ready");
    // 已在运行的 target 不发放行命令，就绪后也不再关任何东西。
    browser.expect_quiet().await;
    drop(guard);
}

#[tokio::test]
async fn unarmed_pre_existing_target_is_closed_when_ready_times_out() {
    let (cdp, mut browser) = connected();
    let start = spawn_start(cdp, SHORT_READY);
    answer_preamble(&mut browser).await;
    let existing = targets(&[(INITIAL_PAGE, "page"), (EXTENSION_WORKER, "service_worker")]);
    browser
        .expect_reply("Target.getTargets", None, existing)
        .await;
    // 到时限后重新列一次：worker 已自行退出，只剩初始标签，只关它。
    let still_there = targets(&[(INITIAL_PAGE, "page")]);
    browser
        .expect_reply("Target.getTargets", None, still_there)
        .await;
    let close = browser.expect_ok("Target.closeTarget", None).await;
    assert_eq!(close["params"]["targetId"], INITIAL_PAGE);
    assert!(finished(start).await.is_ok());
    browser.expect_quiet().await;
}

#[tokio::test]
async fn start_fails_closed_when_an_unarmed_target_cannot_be_closed() {
    let (cdp, mut browser) = connected();
    let start = spawn_start(cdp, SHORT_READY);
    answer_preamble(&mut browser).await;
    for _ in 0..2 {
        let existing = targets(&[(INITIAL_PAGE, "page")]);
        browser
            .expect_reply("Target.getTargets", None, existing)
            .await;
    }
    browser.expect_error("Target.closeTarget").await;
    let err = finished(start).await.unwrap_err().to_string();
    assert!(err.contains(ERROR_FILE_GUARD_UNAVAILABLE), "{err}");
}
