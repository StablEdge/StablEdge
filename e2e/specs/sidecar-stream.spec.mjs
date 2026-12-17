/**
 * P10-5b：sidecar 最小消息链路冒烟（含 abort）。
 *
 * 范围（与 plan §P10-5b 锁齐）：
 *   1. 复用 `helpers/login.mjs` 抵达 AppLayout 主壳层；
 *   2. 在 ChatComposer 输入 "hello" 并点击发送；
 *   3. 等到 sidecar fake 通道吐出的第一帧 token 文本（`FAKE_TOKEN_PREFIX`）
 *      渲染到 DOM，证明 host `agent_send_message` → sidecar /stream → 前端
 *      `agent_stream` 事件 → `chatStore` token handler → MessageBubble 全
 *      链路通；
 *   4. 立刻点停止按钮（仅在 `isStreaming=true` 时存在）；
 *   5. **强判据（评审 finding 2 收口）**：等到 `<body data-e2e-last-stream-event>`
 *      出现一帧
 *      ```
 *      { type: "done", reason: "aborted", streamId: <非空>, e2eFakeSidecar: true }
 *      ```
 *      `e2eFakeSidecar === true` 是关键——sidecar fake stream 在
 *      `_FAKE_ABORTED_DONE_FRAME` 给 abort 帧加 `e2e_fake_sidecar=True`
 *      字段；生产路径 `_ABORTED_DONE_FRAME` 与 Tauri host
 *      `emit_abort_done` 自合成兜底帧都**不**带这个字段。该断言因此锁住：
 *
 *        a. host `agent_abort_stream` Rust 命令真触达 sidecar `/cancel`；
 *        b. sidecar fake stream 的 `cancel_event.set()` 真生效；
 *        c. sidecar 在下一 yield 边界真 emit `_FAKE_ABORTED_DONE_FRAME`；
 *        d. host SSE 转发循环（在 E2E 模式下不抢跑、等 sidecar 终结帧）
 *           把它真 emit 到前端 webview；
 *        e. 前端 `useAgentStreamE2eObserver` 旁路 listener 真注册成功并真
 *           把帧落到 dataset。
 *
 *      任一环失败均不会假绿——host 在 E2E 宽限超时（2s，常量
 *      `E2E_ABORT_SIDECAR_GRACE`，见 `src-tauri/src/commands/agent/stream.rs`）
 *      之后会自合成兜底 done 帧，但该帧 `e2eFakeSidecar` 字段为 false，
 *      spec 据此区分。
 *      详见 [useAgentStreamE2eObserver.ts](../../src/app/shell/useAgentStreamE2eObserver.ts)
 *      与 [stream_routes_fake.py](../../python/app/api/agent/stream_routes_fake.py)。
 *   6. 兼听 UI 状态：等到停止按钮消失（`isStreaming=false`）作为前端 UI
 *      副作用的次级断言；
 *   7. 双向锁：assistant 气泡里**不**应出现完整尾帧 `FAKE_TOKEN_LAST`，
 *      出现说明 stop 没在中段触发（fake 太快被一吐而尽，或 stop 链路 bug）。
 *
 * 前置：
 *   - sidecar 必须以 `STABLEDGE_E2E_FAKE_LLM=1` 启动（由 e2e/helpers/env.mjs
 *     的 `buildE2eEnv()` 注入到 wdio onPrepare / tauri-driver / 二进制；
 *     见 [stream_routes.py](../../python/app/api/agent/stream_routes.py)
 *     的 `_FAKE_E2E_MODE`）。任何一环漏注入会让 fake token 文本不出现，
 *     spec 在 `STREAM_FIRST_TOKEN_TIMEOUT_MS` 内主动 timeout，**不**会假绿。
 *
 * 不做的：
 *   - 不验证完整 SSE 帧序列（plan / status / token / tool / done 全集）：
 *     那是 sidecar 单测的范围（`python/app/api/agent/test_stream_routes.py`）；
 *   - 不验证 history → LangChain messages 转换 / scope guard / model_config
 *     等真路径分支；fake 通道刻意跳过这些，留给后续切片。
 */
import { SELECTOR, FAKE_TOKEN_PREFIX, FAKE_TOKEN_LAST } from "../helpers/selectors.mjs";
import { ensureLoggedInAndAtMainShell } from "../helpers/login.mjs";

/**
 * 等待第一帧 fake token 渲染到 DOM 的上限。fake stream 每帧 ~250ms，
 * 5s 留出冷起 webview2 / sidecar HTTP RTT 的余量；超过即认为整条
 * "host → sidecar → 前端" 流式转发链路有问题，立刻 fail-fast。
 */
const STREAM_FIRST_TOKEN_TIMEOUT_MS = 5_000;

/**
 * 点击停止后等待 `<body data-e2e-last-stream-event>` 出现 aborted done 帧
 * 的上限。abort 链路从 Rust 命令到前端 listener 的全链路时延：host slot
 * `tx.send(true)` → /cancel HTTP RTT → sidecar fake 在下一 yield 边界 emit
 * `_FAKE_ABORTED_DONE_FRAME`（fake 路径专用 abort 帧，带 `e2e_fake_sidecar=true`
 * 标记，与生产路径 `_ABORTED_DONE_FRAME` 字面层不同；详见
 * [stream_routes_fake.py](../../python/app/api/agent/stream_routes_fake.py)）→ SSE
 * 转发 → 前端 webview emit → 旁路 listener dataset 写入。实测 < 500ms；
 * 6s 是非常宽松的余量，覆盖 fake 单帧 250ms sleep 的最坏 yield 边界
 * （一帧刚 emit 完才轮到 cancel 检查的最坏排队）+ host E2E 模式下宽限
 * `E2E_ABORT_SIDECAR_GRACE=2s` 的最坏排队。
 */
const STREAM_ABORTED_DONE_TIMEOUT_MS = 6_000;

/**
 * 等待停止按钮消失（`isStreaming=false`）的上限。stop 按钮的消失只是
 * **次级**断言（`stopStreaming` 同步置 `isStreaming=false`，不依赖
 * sidecar 链路），主断言是上面的 dataset attribute——这条 timeout 给得
 * 短即可。
 */
const STREAM_UI_FLIP_TIMEOUT_MS = 4_000;

const COMPOSER_TEXT = "hello";

async function readBodyText() {
  const body = await browser.$("body");
  return body.getText();
}

/**
 * 读 `<body data-e2e-last-stream-event>`，解析为 JSON。未出现 / 解析失败
 * 一律返回 null，让 waitUntil 继续轮询。
 *
 * 旁路 listener 写入约定见 `useAgentStreamE2eObserver.ts`。
 */
async function readLastStreamEventSnapshot() {
  const raw = await browser.execute(() => {
    if (typeof document === "undefined" || !document.body) return null;
    return document.body.dataset.e2eLastStreamEvent ?? null;
  });
  if (typeof raw !== "string" || !raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

/**
 * 在 ChatComposer 的 contentEditable 里输入 `text`。
 *
 * contentEditable 不支持 `setValue`，所以走 "click 聚焦 → 用 keys 注入"
 * 的标准 webdriver 路径，让 React 的 `onInput` 与 `composingRef` 状态
 * 全部走真实路径——和真用户键入的事件序列一致。
 */
async function typeIntoComposer(text) {
  const editable = await browser.$(SELECTOR.composerEditable);
  await editable.waitForDisplayed({ timeout: 10_000 });
  await editable.click();
  await browser.keys(text);
}

describe("P10-5b smoke: send message → token rendered → stop → aborted", () => {
  it("发送一条消息后 fake token 应可见、aborted done 帧应被前端真实观察到、UI 应回到非流式态", async () => {
    await ensureLoggedInAndAtMainShell(browser);

    // 发送前先清掉旁路 listener 可能留存的快照——避免上一次会话残留的
    // aborted done 误认为本次发送的 abort 已命中。
    await browser.execute(() => {
      if (typeof document !== "undefined" && document.body) {
        delete document.body.dataset.e2eLastStreamEvent;
      }
    });

    await typeIntoComposer(COMPOSER_TEXT);

    const sendButton = await browser.$(SELECTOR.sendButton);
    await sendButton.waitForEnabled({ timeout: 10_000 });
    await sendButton.click();

    // 等首帧 token 渲染到 DOM——证明跨进程消息链路全程通。
    await browser.waitUntil(async () => (await readBodyText()).includes(FAKE_TOKEN_PREFIX), {
      timeout: STREAM_FIRST_TOKEN_TIMEOUT_MS,
      timeoutMsg:
        `${STREAM_FIRST_TOKEN_TIMEOUT_MS / 1000}s 内未在页面看到 fake token "${FAKE_TOKEN_PREFIX}"，` +
        "怀疑：(a) sidecar 未运行在 fake 模式（STABLEDGE_E2E_FAKE_LLM 未透传到 sidecar 子进程）；" +
        "(b) host agent_send_message 命令失败；(c) SSE 转发或前端 stream handler 链路阻塞。",
    });

    // 立刻点停止——必须在 fake stream 走完 5 帧之前命中。
    const stopButton = await browser.$(SELECTOR.stopButton);
    await stopButton.waitForExist({ timeout: 2_000 });
    await stopButton.click();

    // **强判据（评审 finding 2 收口）**：等旁路 listener 真正收到 sidecar
    // 真发的 `done.reason="aborted"` 帧。
    //
    // 这条断言比"停止按钮消失"严格得多：stopStreaming 同步解绑主 listener
    // + 同步置 `isStreaming=false`，UI 副作用即便 abort 链路全断也会发生。
    //
    // 比"只看 reason=aborted"也严格得多：Tauri host 在 abort 兜底分支会自
    // 合成 `done.reason="aborted"`（不经 sidecar），如果只看 reason 字段
    // 仍会假绿。这里强制 `e2eFakeSidecar===true`：该字段只在 sidecar fake
    // stream 的 `_FAKE_ABORTED_DONE_FRAME` 里塞，host 自合成 / 生产路径都
    // 不带——任一环失败 dataset 不会出现该 true 值。
    let observedSnapshot = null;
    await browser.waitUntil(
      async () => {
        const snap = await readLastStreamEventSnapshot();
        if (
          snap &&
          snap.type === "done" &&
          snap.reason === "aborted" &&
          snap.e2eFakeSidecar === true &&
          typeof snap.streamId === "string" &&
          snap.streamId.length > 0
        ) {
          observedSnapshot = snap;
          return true;
        }
        return false;
      },
      {
        timeout: STREAM_ABORTED_DONE_TIMEOUT_MS,
        timeoutMsg:
          `${STREAM_ABORTED_DONE_TIMEOUT_MS / 1000}s 内未在 <body data-e2e-last-stream-event> 观察到 ` +
          'sidecar-originated aborted done 帧（type="done", reason="aborted", e2eFakeSidecar=true）。' +
          "abort 链路可能在以下任一环卡住：" +
          "(a) host agent_abort_stream Rust 命令未触达 sidecar /cancel；" +
          "(b) sidecar fake stream 的 cancel_event 未被 set；" +
          "(c) sidecar 未在 yield 边界 emit `_FAKE_ABORTED_DONE_FRAME`；" +
          "(d) host SSE 转发未把 sidecar-originated done 帧 emit 到前端 webview" +
          "（host 在 E2E 模式下应等 sidecar 终结帧而非立即 synth；如观察到 e2eFakeSidecar=false 的 " +
          "done 帧说明已退化到 host synth 兜底，sidecar 链路实际没生效）；" +
          "(e) 前端 useAgentStreamE2eObserver 旁路 listener 注册失败。",
      },
    );

    if (!observedSnapshot) {
      throw new Error("waitUntil 已通过但 observedSnapshot 仍为 null——逻辑反常，spec 自检失败。");
    }

    // 次级断言：UI 应翻到非流式态（停止按钮消失）。这条只在 abort 主断言
    // 通过后做，作为前端状态一致性的补充检查。
    await browser.waitUntil(
      async () => {
        const stop = await browser.$(SELECTOR.stopButton);
        return !(await stop.isExisting());
      },
      {
        timeout: STREAM_UI_FLIP_TIMEOUT_MS,
        timeoutMsg:
          `${STREAM_UI_FLIP_TIMEOUT_MS / 1000}s 内 ${SELECTOR.stopButton} 仍存在——` +
          "aborted done 已被旁路 listener 观察到，但 chatStore.isStreaming 没翻到 false；" +
          "怀疑 stopStreaming 的 set 调用被异常吞掉。",
      },
    );

    // 抵达终态后做正反双向锁：
    //   - 正向：partial token 必须保留在气泡里（abort 不应擦除已渲染内容）；
    //   - 反向：尾帧 FAKE_TOKEN_LAST 不应出现，证明 abort 真在中段命中。
    const finalText = await readBodyText();
    if (!finalText.includes(FAKE_TOKEN_PREFIX)) {
      throw new Error(
        `abort 后 assistant 气泡丢失了已渲染的 partial token "${FAKE_TOKEN_PREFIX}"——` +
          "前端 streamEnd 把内容清掉了，不符合 P10-5b 判据（partial 必须保留）。",
      );
    }
    if (finalText.includes(FAKE_TOKEN_LAST)) {
      throw new Error(
        `abort 后 assistant 气泡里出现了尾帧 "${FAKE_TOKEN_LAST}"——说明 stop 没在中段命中：` +
          "fake 帧间隔过短被一吐而尽，或 host agent_abort_stream / sidecar cancel 链路实际没生效。",
      );
    }
  });
});
