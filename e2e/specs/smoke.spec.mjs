/**
 * P10-5a：启动 + 登录冒烟。
 *
 * 范围（与 plan §P10-5a 锁齐）：
 *   1. 应用启动；
 *   2. 等待 **真正抵达主壳层**——即 `AppLayout` 渲染出
 *      [MAIN_SHELL_ANCHOR](../helpers/selectors.mjs)（"新建对话"按钮）。
 *      根据 keyring 是否已有 session 走两条等价路径之一：
 *        a) **未登录**：先看到 `LOGIN_HEADING`，填 `P10_E2E_USERNAME` /
 *           `P10_E2E_PASSWORD`，提交后继续等主壳层。
 *        b) **已登录**：`tryRestoreSession` 直接通过，跳过 LoginPage，
 *           直接抵达主壳层。
 *
 * 第三轮评审 finding 1 收口：
 *   旧实现只断言 `LOGIN_HEADING` 文案消失，会让 sidecar lifecycle 分支 /
 *   服务器异常分支 / OnboardingWizard / loading 分支被错判为"进入主壳层"，
 *   smoke 假绿。修订改为正向锚点 + 终结态 fail-fast + 双向锁。
 *
 * 第三轮二次评审 finding 1 收口：
 *   旧实现还假设"启动后必先看到 LoginPage"。但 keyring 已有 session 时
 *   `App.tsx` 在 `tryRestoreSession` 完成前甚至连登录页都不渲染，直接由
 *   AppShell 接管 sidecar / config 序列。spec 第 1 步硬等 LOGIN_HEADING
 *   60s 会在已登录路径上稳定 timeout，把"用户已登录后重启应用"这条最常
 *   见的使用路径误判为冒烟失败。修订改为单一等待循环。
 *
 * P10-5b 共享：单一等待循环 + fail-fast + 双向锁的实现已抽到
 * [`helpers/login.mjs`](../helpers/login.mjs) 的 `ensureLoggedInAndAtMainShell`，
 * 让 P10-5a / P10-5b 两条 spec 用同一份判据。
 *
 * 不做的：
 *   - 不触发 agent / chat / sidecar 流式请求；
 *   - 不点击"新建对话"按钮，不进入 chat 实际交互；
 *   - 不假设运行前 keyring 是否清空——同一台机器连续跑两次 smoke 必须都绿。
 *
 * 这些边界对应 plan §P10-5b（sidecar 消息链路）的延后登记。
 */
import { ensureLoggedInAndAtMainShell } from "../helpers/login.mjs";

describe("P10-5a smoke: app startup → (login if needed) → main shell", () => {
  it("启动后必须真正抵达 AppLayout（兼容已登录与未登录两条路径，不能停在 sidecar/loading/onboarding）", async () => {
    await ensureLoggedInAndAtMainShell(browser);
  });
});
