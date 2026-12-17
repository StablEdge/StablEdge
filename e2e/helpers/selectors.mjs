/**
 * P10-5a：登录 smoke spec 的选择器、主壳层锚点与默认账号集中点。
 *
 * 任何 E2E 选择器 / UI 文案一定走这里，原因：
 *   - 组件改 UI 文案（"欢迎来到 StablEdge" / "登 录" / 侧栏按钮等）时，只改这一处；
 *   - 默认账号通过环境变量注入，避免把测试账号硬编码进仓库。
 *
 * 字段说明：
 *   LOGIN_HEADING：LoginPage 的欢迎文案，登录前 visible。仅作为"登录页是否被
 *                  渲染"的判据，不再单独用于"是否进入主壳层"——AppShell 在
 *                  `isAuthenticated=true` 之后还有 sidecar / config / onboarding
 *                  等中间分支，欢迎文案消失只能证明 LoginPage 卸载，不能证明
 *                  抵达 AppLayout（第三轮评审 finding 1）。
 *   MAIN_SHELL_ANCHOR：AppLayout 默认 chat tab 必现的稳定锚点（侧栏"新建对话"
 *                     按钮）。LoginPage / sidecar lifecycle 分支 / 服务器异常
 *                     分支 / OnboardingWizard / loading 分支均不渲染此文案，
 *                     适合作为"已抵达主壳层"的正向判据。
 *   BLOCKING_HEADINGS：登录后 AppShell 中间分支可能停留的文案，一旦出现就
 *                     代表 smoke 不可能再前进，spec 要立刻 fail 而不是空等
 *                     `MAIN_SHELL_ANCHOR` 60s 超时。
 *                     - "本地 Sidecar 不可用"：sidecar lifecycle = failed；
 *                     - "无法连接到任何服务器"：apiClient.initialize 失败；
 *                     - "初始化 StablEdge"：OnboardingWizard 弹出（首次启动）。
 *                     注意：`正在启动本地 Sidecar...` / `加载配置中...` /
 *                     `正在连接服务器...` 是合法过渡态，不在此列；spec 等待
 *                     窗口给它们足够时间收敛到 AppLayout。
 *   USERNAME / PASSWORD：env P10_E2E_USERNAME / P10_E2E_PASSWORD；
 *                        缺失时 spec 主动 fail，不让测试装作通过。
 */
export const LOGIN_HEADING = "欢迎来到 StablEdge";

/**
 * AppLayout 默认 chat tab 必现的稳定锚点（`<button>新建对话</button>`）。
 *
 * 选它而不是 "对话" / "知识库" / "设置" 是因为后者属于侧栏导航通用文案，
 * 后续若新增页面或其它路径上出现同字符串容易误判；"新建对话" 仅在
 * `AppLayout` 默认 sidebarOpen + activeTab=chat 路径上出现，与登录前 /
 * sidecar lifecycle 分支 / OnboardingWizard 完全互斥。
 */
export const MAIN_SHELL_ANCHOR = "新建对话";

/**
 * 多企业账号登录后的身份选择页标题（auth.json `companySelection.title`）。
 * 测试账号属于多个企业时必出；login.mjs 按 `P10_E2E_COMPANY` 选，未设置时选第一个。
 */
export const COMPANY_SELECTION_HEADING = "选择登录身份";

/**
 * 全局工作目录首登页标题（shell.json `globalFolder.title`）。
 * 「选择目录」走系统目录对话框，webdriver 够不着，`__TAURI_INTERNALS__.invoke` 也不可替换；
 * 在 e2e 能预置全局工作目录之前按阻断处理，立刻报错而不是空等 180s。
 */
export const GLOBAL_FOLDER_HEADING = "选择全局工作目录";

/** OnboardingWizard 标题（onboarding.json `wizard.title`）。 */
export const ONBOARDING_HEADING = "初始化 StablEdge";

// 向导标题故意留在阻断列表里：e2e 用全新的临时数据目录，首次登录必然出向导，
// login.mjs 会先自动走完一次再检查阻断标题；向导卡住或再次出现仍按阻断报错。
export const BLOCKING_HEADINGS = [
  "本地 Sidecar 不可用",
  "无法连接到任何服务器",
  ONBOARDING_HEADING,
  GLOBAL_FOLDER_HEADING,
];

export const SELECTOR = {
  /** 用户名输入框：登录表单里唯一的文本框（占位文案已改为「请输入你的用户名」，不按文案选） */
  usernameInput: 'form input[type="text"]',
  /** 密码输入框：type=password，登录页内唯一 */
  passwordInput: 'input[type="password"]',
  /** 协议勾选框：Q236（3872af979）起默认不勾，不勾不能登录；登录表单里唯一的复选框 */
  agreementsCheckbox: 'form input[type="checkbox"]',
  /**
   * 身份选择页的企业选项（`LoginCompanySelection.tsx`）：标题块之后的列表里的按钮，
   * 不含底部「返回其他账号」。
   */
  companyOption: `//h1[normalize-space()="${COMPANY_SELECTION_HEADING}"]/../following-sibling::div[1]//button`,
  /** 登录提交按钮：type=submit，唯一 */
  submitButton: 'button[type="submit"]',
  /**
   * 主壳层正向锚点（DOM 判定，优先于 `MAIN_SHELL_ANCHOR` 文本判定）。
   * 「新建对话」现在是图标按钮，文案只出现在 title / aria-label 上
   * （`ConversationTabs.tsx` 的 tabs.newThread、`WorkspaceDrawer.tsx` 的
   * sidebar.newConversation），body innerText 读不到，所以按 aria-label 查。
   */
  mainShellButton: 'button[aria-label="新建对话"]',
  /**
   * P10-5b：聊天输入框。
   * `ChatComposer` 用 `contentEditable + role="textbox"`，整个 AppShell 中
   * 仅此一处同时具备这两个属性，定位稳定。注意：不要选 `aria-multiline`，
   * 后续若有其它多行 textbox 会冲突。
   */
  composerEditable: '[role="textbox"][contenteditable]',
  /**
   * P10-5b：发送按钮。`ChatComposer.tsx` 用 `title="发送"` 标识发送态，
   * `title="停止生成"` 标识 streaming 态。两者按 `isStreaming` 互斥渲染，
   * 因此通过 title 选择就能锁住"当前是哪一态"。
   */
  sendButton: 'button[title="发送"]',
  /** P10-5b：停止生成按钮，仅在 `isStreaming=true` 时存在。 */
  stopButton: 'button[title="停止生成"]',
  /** 首次登录功能介绍 overlay 跳过按钮。 */
  usageIntroSkip: '[data-testid="usage-intro-skip"]',
  /** 功能介绍欢迎卡「稍后再说」按钮。 */
  usageIntroWelcomeLater: '[data-testid="usage-intro-welcome-later"]',
  /** 首次登录功能介绍 overlay 容器。 */
  usageIntroOverlay: '[data-testid="usage-intro-overlay"]',
  /** 初始化向导：知识库路径输入框、「下一步」「完成设置」（OnboardingWizard / StepPaths）。 */
  onboardingKbPath: '[data-testid="onboarding-kb-path"]',
  onboardingNext: '[data-testid="onboarding-next"]',
  onboardingFinish: '[data-testid="onboarding-finish"]',
  /** viewport 碰撞检测锚点与弹层。 */
  resourceContextMenu: '[data-testid="chat-resource-context-menu"]',
  modelCascaderTrigger: '[data-testid="model-cascader-trigger"]',
  modelCascaderPanel: '[data-testid="model-cascader-panel"]',
  /** Office 编辑器里的文本 run（PPTX 段落里每段样式一致的文字，`PptxParagraphRow`）。 */
  officeEditorRun: "[data-office-editor] [data-run-id]",
  /** Office 编辑器工具栏的保存按钮（`OfficeSaveControls`，aria-label = office.save.button）。 */
  officeSaveButton: '[data-office-editor] button[aria-label="保存"]',
  /** 编辑器文件标签：tab id 就是文件路径（`newFileTab`）。 */
  workspaceTab: (id) => `[data-workspace-tab-id="${cssAttrValue(id)}"]`,
  /** 标签上的关闭按钮（title = editor file.closeTab）。 */
  workspaceTabClose: 'button[title="关闭"]',
  /** DOCX 纸面：每页一个（`DocxPaperBody`）。测量用的隐藏流在它外面，取段落一律限定在纸面里。 */
  docxPage: "[data-office-editor] [data-docx-page]",
  /** 纸面里的正文段落；块标识按文档顺序是 p0、p1……（表格单元格里的段落不在此列）。 */
  docxParagraph: (id) =>
    `[data-office-editor] [data-docx-page] [data-docx-block-id="${cssAttrValue(id)}"]`,
  /** 带标记视图下正文里的插入文字（`docxRunNode` 的 ins）。 */
  docxInsertion: "[data-office-editor] [data-docx-page] ins[data-docx-revision-id]",
  /** 批注栏里的修订气泡（被删文字、格式修订）和批注串卡片。 */
  docxRevisionBalloon: "[data-office-editor] [data-docx-revision-balloon]",
  docxCommentThread: "[data-office-editor] [data-docx-comment-thread]",
  /** 点修订弹出的「接受 / 拒绝」框（`DocxRevisionClickLayer`）。 */
  docxRevisionPopover: "[data-docx-revision-popover]",
  /** 每页的页眉页脚层（`DocxPageHeaderFooter`）。 */
  docxPageChrome: "[data-office-editor] [data-docx-page] [data-docx-page-chrome]",
  /** 修订模式开关（`DocxReviewToolbar`，aria-label = office.docx.review.revisionMode）。 */
  docxRevisionModeSwitch: '[data-office-editor] [role="switch"][aria-label="修订模式"]',
};

/** CSS 属性选择器里的字符串转义（Windows 路径里的反斜杠必须成对）。 */
export function cssAttrValue(value) {
  return String(value).replaceAll("\\", "\\\\").replaceAll('"', '\\"');
}

/** XPath 字符串字面量（路径 / 文案里不含双引号时直接包双引号）。 */
export function xpathLiteral(value) {
  const text = String(value);
  if (!text.includes('"')) return `"${text}"`;
  if (!text.includes("'")) return `'${text}'`;
  throw new Error(`XPath 字面量不支持同时含单双引号：${text}`);
}

/** Office 端到端冒烟（`specs/office-pptx-save.spec.mjs`）的固定文案与夹具命名。 */
export const OFFICE_E2E = {
  /** 夹具文件名前缀；放在当前项目根目录，测试结束删除。 */
  FIXTURE_PREFIX: "e2e-office-smoke-",
  /** `office_create_pptx` 写进第一页标题框的原文（ASCII：WebDriver 逐键输入非 ASCII 不稳定）。 */
  ORIGINAL_TITLE: "E2E original title",
  /** 编辑后的标题；校验 UI 与解包后的 slide1.xml 都包含它。 */
  EDITED_TITLE: "E2E saved title",
  /** 资源右键菜单「内置编辑器」（chat tool.openInBuiltinEditor）。 */
  OPEN_BUILTIN_LABEL: "内置编辑器",
  /** Ctrl+S 的字母，与 `OFFICE_SAVE_SHORTCUT_KEY` 同值。 */
  SAVE_SHORTCUT_KEY: "s",
  /** 人工保存版本的作用域，与宿主 `OFFICE_MANUAL_THREAD_ID` 同值。 */
  MANUAL_THREAD_ID: "office-manual",
};

/** DOCX 修订端到端用例（`specs/office-docx-review.spec.mjs`）的固定文案，与 zh-CN/editor.json 同值。 */
export const DOCX_E2E = {
  /** 夹具文件名前缀；放在当前项目根目录，测试结束删除。 */
  FIXTURE_PREFIX: "e2e-office-docx-",
  /** 修订视图切换（office.docx.review.viewLabel / viewMarkup / viewFinal / viewOriginal）。 */
  VIEW_GROUP_LABEL: "修订视图",
  VIEW_MARKUP: "带标记",
  VIEW_FINAL: "最终版",
  VIEW_ORIGINAL: "原始版",
  /** 工具栏与弹出框按钮（office.docx.review.* / office.docx.history.*）。 */
  ACCEPT: "接受",
  REJECT: "拒绝",
  ACCEPT_ALL: "全部接受",
  /** 导航条的图标按钮（aria-label = office.docx.review.nextRevision）。 */
  NEXT_REVISION: "下一处修订",
  UNDO: "撤销",
  REDO: "重做",
  /** 修订模式下往段落末尾补的字（ASCII，带前面的空格）；校验文件时只找不带空格的词。 */
  APPENDED_TEXT: " added",
  APPENDED_WORD: "added",
  /** 本地还没保存的修订的标识前缀，与 `LOCAL_REVISION_PREFIX` 同值。 */
  LOCAL_REVISION_PREFIX: "local-",
};

/**
 * P10-5b：sidecar fake 通道吐出的 token 文本前缀。
 *
 * 与 [stabledge_desktop/python/app/api/agent/stream_routes.py](../../python/app/api/agent/stream_routes.py)
 * 的 `_FAKE_TOKEN_PREFIX` 必须保持一致。任何修改都需要同步两边，因此这里
 * 抽成常量并放进 selectors 模块，让 spec 不出现裸字面量。
 */
export const FAKE_TOKEN_PREFIX = "p10-5b-fake-token";

/**
 * P10-5b：fake 通道**最后一帧** token 的完整文本。spec 把它当反向锁——
 * abort 命中预期使流在中段就 emit `done.reason="aborted"` 并 return，
 * 因此 assistant 气泡里**不**应出现该字符串。如果出现，要么 fake 帧间
 * 隔太短被一吐而尽，要么 stop 链路根本没生效。
 *
 * 与 sidecar 的 `_FAKE_TOKEN_COUNT` 关联：当 sidecar 端把 N 改大/改小，
 * 这里的尾帧索引也要跟着改。
 */
export const FAKE_TOKEN_LAST = "p10-5b-fake-token-5";

export function readDefaultAccount() {
  const username = process.env.P10_E2E_USERNAME ?? "";
  const password = process.env.P10_E2E_PASSWORD ?? "";
  if (!username || !password) {
    throw new Error(
      "P10-5a smoke 需要 P10_E2E_USERNAME / P10_E2E_PASSWORD 环境变量；" +
        "未设置时不能假装通过——请在执行前导出可用的测试账号。",
    );
  }
  return { username, password };
}

/** 多企业账号要进入的企业（名称或简称里包含的字）；不设置时选列表第一个。 */
export function readDefaultCompany() {
  return process.env.P10_E2E_COMPANY ?? "";
}
