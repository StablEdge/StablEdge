/**
 * P10-5b：登录 + 等待主壳层的共享 helper。
 *
 * 拆分动机：
 *   - `smoke.spec.mjs`（P10-5a）与 `sidecar-stream.spec.mjs`（P10-5b）都要
 *     先抵达 AppLayout 主壳层才有意义；共享一份"等到 MAIN_SHELL_ANCHOR"
 *     的循环避免两份 spec 拷贝维护。
 *   - 抽 helper 后两条 spec 的 timeout / fail-fast / 双向锁参数完全等价，
 *     避免单边改动让某条 spec 默默偏离判据。
 *
 * 范围（与 P10-5a 一致，**不**变）：
 *   - 不触发 agent / chat / sidecar 流式请求；
 *   - 单一等待循环：见到主壳层锚点通过；见到 LoginPage（仅一次）触发登录
 *     子流程后继续等；见到终结性失败分支立刻 fail。
 *
 * spec 调用：
 *   ```js
 *   import { ensureLoggedInAndAtMainShell } from "../helpers/login.mjs";
 *   await ensureLoggedInAndAtMainShell(browser);
 *   ```
 */
import {
  COMPANY_SELECTION_HEADING,
  LOGIN_HEADING,
  MAIN_SHELL_ANCHOR,
  BLOCKING_HEADINGS,
  ONBOARDING_HEADING,
  SELECTOR,
  readDefaultAccount,
  readDefaultCompany,
} from "./selectors.mjs";
import { currentE2eDataDir, isInsideE2eDataDir, E2E_DATA_DIR_ENV } from "./data-dir.mjs";

/** 向导知识库输入框等宿主默认值填入的上限。 */
const ONBOARDING_KB_PREFILL_TIMEOUT_MS = 10_000;
/** 向导「完成设置」后等待其卸载的上限。 */
const ONBOARDING_DISMISS_TIMEOUT_MS = 30_000;
/** 向导从知识库页到确认页要点的「下一步」次数（TOTAL_STEPS - 1）。 */
const ONBOARDING_NEXT_CLICKS = 2;

/**
 * 主壳层等待上限：登录成功后给 AppShell 走完
 *   serverReady → tryRestoreSession → sidecarLifecycle ready → loadConfig
 * 的时间。第一次启动 + 冷 sidecar + 拉远端 config 在弱网下可能接近上限；
 * 任一终结性失败态会让 spec 在到达上限前主动失败（见
 * `findBlockingHeading`），所以这里给到 180s 是安全的。
 */
export const MAIN_SHELL_TIMEOUT_MS = 180_000;

function findBlockingHeading(text) {
  return BLOCKING_HEADINGS.find((h) => text.includes(h)) ?? null;
}

async function readBodyText(browser) {
  const body = await browser.$("body");
  return body.getText();
}

async function submitLogin(browser, { username, password }) {
  const usernameEl = await browser.$(SELECTOR.usernameInput);
  await usernameEl.setValue(username);
  const passwordEl = await browser.$(SELECTOR.passwordInput);
  await passwordEl.setValue(password);
  const agreements = await browser.$(SELECTOR.agreementsCheckbox);
  if (!(await agreements.isSelected())) {
    await agreements.click();
  }
  const submit = await browser.$(SELECTOR.submitButton);
  await submit.click();
}

/** 多企业账号：按 `P10_E2E_COMPANY` 选企业，未设置时选第一个；指定了却找不到就抛错。 */
async function selectCompany(browser) {
  const wanted = readDefaultCompany();
  const options = await browser.$$(SELECTOR.companyOption);
  if (options.length === 0) {
    throw new Error(`身份选择页没有可选的企业：${SELECTOR.companyOption}`);
  }
  let target = options[0];
  if (wanted) {
    target = null;
    for (const option of options) {
      if ((await option.getText()).includes(wanted)) {
        target = option;
        break;
      }
    }
    if (!target) {
      throw new Error(`身份选择页里没有包含 "${wanted}" 的企业（P10_E2E_COMPANY）。`);
    }
  }
  await target.click();
}

/**
 * 走完初始化向导：知识库用宿主给的账号默认目录（`<user_root>/KnowledgeBase`，覆盖生效时
 * 在 e2e 临时数据目录里），只核对它确实在 e2e 数据目录内，不在就拒绝继续；访问范围保持默认
 * 的受限模式。向导未卸载则抛错。
 * 不再改写路径：自填 `<e2e>/home` 会被补成旧整机共享目录，宿主自 e0a497214 起拒绝保存。
 */
async function completeOnboarding(browser) {
  const dataDir = currentE2eDataDir();
  if (!dataDir) {
    throw new Error(`出现初始化向导但未设置 ${E2E_DATA_DIR_ENV}，拒绝把知识库建到真实用户目录。`);
  }
  const kbInput = await browser.$(SELECTOR.onboardingKbPath);
  await browser.waitUntil(async () => (await kbInput.getValue()).trim() !== "", {
    timeout: ONBOARDING_KB_PREFILL_TIMEOUT_MS,
    timeoutMsg: `初始化向导 ${ONBOARDING_KB_PREFILL_TIMEOUT_MS / 1000}s 内没有填入宿主默认知识库路径。`,
  });
  const kbPath = await kbInput.getValue();
  if (!isInsideE2eDataDir(dataDir, kbPath)) {
    throw new Error(`向导默认知识库路径 ${kbPath} 不在 e2e 数据目录 ${dataDir} 内，拒绝继续。`);
  }
  for (let i = 0; i < ONBOARDING_NEXT_CLICKS; i += 1) {
    await (await browser.$(SELECTOR.onboardingNext)).click();
  }
  await (await browser.$(SELECTOR.onboardingFinish)).click();
  await browser.waitUntil(async () => !(await readBodyText(browser)).includes(ONBOARDING_HEADING), {
    timeout: ONBOARDING_DISMISS_TIMEOUT_MS,
    timeoutMsg: `初始化向导点「完成设置」后 ${ONBOARDING_DISMISS_TIMEOUT_MS / 1000}s 仍未关闭。`,
  });
}

async function dismissUsageIntroIfPresent(browser) {
  const later = await browser.$(SELECTOR.usageIntroWelcomeLater);
  const skip = await browser.$(SELECTOR.usageIntroSkip);
  const overlay = await browser.$(SELECTOR.usageIntroOverlay);
  if (await later.isExisting()) await later.click();
  else if (await skip.isExisting()) await skip.click();
  else return;
  await browser.waitUntil(async () => !(await overlay.isExisting()), {
    timeout: 10_000,
    timeoutMsg: "功能介绍 overlay 跳过后仍未关闭",
  });
}

/**
 * 启动后等待主壳层；如途中看到 LoginPage 则用环境变量里的默认账号登录一次。
 *
 * 双向锁：抵达主壳层后再校验 LoginPage 的密码输入框确实卸载；两层同时
 * 渲染说明 AppShell 的渲染分支选择 / 路由切换有 bug，应该立刻红。
 *
 * 功能介绍：若首次进入主壳层时弹出 usage intro overlay，自动点击跳过，
 * 避免 smoke / sidecar-stream spec 被 overlay 挡住交互。
 *
 * @returns {Promise<void>} 抵达主壳层后 resolve；否则 throw。
 */
export async function ensureLoggedInAndAtMainShell(browser) {
  const { username, password } = readDefaultAccount();

  let loginSubmitted = false;
  let onboardingCompleted = false;
  let companySelected = false;
  let blockingFailure = null;
  let onboardingError = null;

  await browser.waitUntil(
    async () => {
      // 先按 DOM 判定：「新建对话」是图标按钮，文案只在 aria-label / title 上。
      const mainShellButton = await browser.$(SELECTOR.mainShellButton);
      if (await mainShellButton.isExisting()) {
        return true;
      }

      const text = await readBodyText(browser);
      // 多企业账号登录后先选身份；只自动选一次，选完又回到这页说明进入企业失败，交给超时报错。
      if (text.includes(COMPANY_SELECTION_HEADING) && !companySelected) {
        companySelected = true;
        await selectCompany(browser);
        return false;
      }

      // 兜底：旧版 UI 把「新建对话」渲染成可见文本。
      if (text.includes(MAIN_SHELL_ANCHOR)) {
        return true;
      }
      // 全新数据目录首次登录必出向导：只自动走一次，再次出现由下面的阻断检查报错。
      if (text.includes(ONBOARDING_HEADING) && !onboardingCompleted) {
        onboardingCompleted = true;
        try {
          await completeOnboarding(browser);
        } catch (error) {
          // waitUntil 会吞掉回调里的异常并重试，记下来并进下面的阻断报错。
          onboardingError = error;
        }
        return false;
      }
      const blocking = findBlockingHeading(text);
      if (blocking) {
        blockingFailure = blocking;
        const cause = onboardingError ? `（向导自动处理失败：${onboardingError.message}）` : "";
        throw new Error(
          `登录后 AppShell 停在终结性失败分支："${blocking}"${cause}；该分支不会自动恢复，smoke 无法抵达主壳层。`,
        );
      }
      if (text.includes(LOGIN_HEADING) && !loginSubmitted) {
        // 第一次看到登录页时立刻提交，避免被反复触发；webdriver 操作
        // 写在轮询回调里只会让本次 tick 略微变长，不影响 waitUntil 节奏。
        loginSubmitted = true;
        await submitLogin(browser, { username, password });
      }
      return false;
    },
    {
      timeout: MAIN_SHELL_TIMEOUT_MS,
      timeoutMsg:
        `${MAIN_SHELL_TIMEOUT_MS / 1000}s 内未抵达主壳层：DOM 中不存在 ${SELECTOR.mainShellButton}，` +
        `页面文本中也没有 "${MAIN_SHELL_ANCHOR}"；` +
        "AppShell 仍停在登录页或合法过渡态（sidecar 启动中 / 配置加载中 / 服务器连接中）。" +
        "请检查后端可达性、sidecar 启动日志与 P10_E2E_USERNAME / P10_E2E_PASSWORD 是否仍有效。",
    },
  );

  if (blockingFailure) {
    throw new Error(`smoke 主壳层断言失败：阻塞分支 "${blockingFailure}"。`);
  }

  // 双向锁：抵达主壳层后再校验 LoginPage 确实卸载。两层同时渲染说明
  // AppShell 的渲染分支选择 / 路由切换有 bug，应该立刻红。
  //
  // 用 `input[type="password"]` 的 DOM 存在性而非 `LOGIN_HEADING` 文案：
  // ChatEmptyState 也渲染 "下午好，欢迎来到 StablEdge"（含 LOGIN_HEADING
  // 子串），文案路反向锁会被 AppLayout 顶部欢迎语误命中。`<input type=
  // "password">` 全应用唯一，只在 LoginPage 渲染，不会假阴 / 假阳。
  const passwordEl = await browser.$(SELECTOR.passwordInput);
  if (await passwordEl.isExisting()) {
    throw new Error(
      `LoginPage 的密码输入框 (${SELECTOR.passwordInput}) 仍存在于 DOM，但已抵达 "${MAIN_SHELL_ANCHOR}"；` +
        "DOM 树异常，怀疑 AppShell 渲染分支选择有 bug。",
    );
  }

  await dismissUsageIntroIfPresent(browser);
}
