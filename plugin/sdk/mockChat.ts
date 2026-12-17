import type { PluginStarterViewApplyResult, StarterViewContext } from "./starterViewTypes";
import type {
  PluginChatApi,
  PluginChatChipDragOptions,
  PluginChatChipDragResult,
  PluginStarterViewApi,
} from "./workspace";

/** 与宿主错误码同名（`generated_workspace_protocol` / `PLUGIN_CHAT_CHIP_*`）。 */
export const MOCK_CHAT_ERROR = {
  INVALID_REQUEST: "PLUGIN_WORKSPACE_INVALID_REQUEST",
  USER_ACTIVATION_REQUIRED: "PLUGIN_WINDOW_USER_ACTIVATION_REQUIRED",
  CHIP_NOT_DECLARED: "PLUGIN_CHAT_CHIP_NOT_DECLARED",
  PERMISSION_DENIED: "PLUGIN_WORKSPACE_PERMISSION_DENIED",
  NOT_ACTIVE: "PLUGIN_WORKSPACE_NOT_ACTIVE",
} as const;

const DEFAULT_STARTER_VIEW_ACTION: PluginStarterViewApplyResult["action"] = "fill";

export interface MockChatOptions {
  /** manifest 里声明的包裹 id；给了就只认这些，缺省全部放行。 */
  chatChips?: readonly string[];
  /** 本地预览里没有主窗口输入框，由这里决定一次拖拽的结局；缺省 `inserted: false`。 */
  onChipDrag?: (
    options: PluginChatChipDragOptions,
  ) => Promise<PluginChatChipDragResult> | PluginChatChipDragResult;
  /** 模拟浏览器的瞬时激活；缺省读 `navigator.userActivation`，读不到当作已激活。 */
  userActivated?: () => boolean;
  /** 给了就当作在示例卡查看浮层里：`starterView.context()` 返回它；缺省不在浮层里。 */
  starterView?: StarterViewContext;
  /** 模拟宿主执行那张卡；返回实际动作，缺省 `fill`。 */
  onStarterViewApply?: (
    context: StarterViewContext,
  ) => Promise<PluginStarterViewApplyResult | void> | PluginStarterViewApplyResult | void;
}

function mockError(code: string, message: string) {
  return Object.assign(new Error(message), { code, retryable: false });
}

function defaultUserActivated(): boolean {
  const activation = (globalThis.navigator as { userActivation?: { isActive?: boolean } } | undefined)
    ?.userActivation;
  return activation?.isActive ?? true;
}

/**
 * 浏览器 mock 的 `starterView`：按宿主规则校验（不在浮层里拒绝、要手势、只认一次），
 * 执行结局交给 {@link MockChatOptions.onStarterViewApply}。
 */
function createMockStarterViewApi(
  options: MockChatOptions,
  userActivated: () => boolean,
): PluginStarterViewApi {
  const context = options.starterView ? Object.freeze({ ...options.starterView }) : null;
  let applied = false;
  return {
    context: () => context,
    apply: async () => {
      if (!context) {
        throw mockError(MOCK_CHAT_ERROR.PERMISSION_DENIED, "apply is only available in a view");
      }
      if (!userActivated()) {
        throw mockError(MOCK_CHAT_ERROR.USER_ACTIVATION_REQUIRED, "apply requires a user gesture");
      }
      if (applied) {
        throw mockError(MOCK_CHAT_ERROR.NOT_ACTIVE, "apply can run only once per view");
      }
      applied = true;
      const result = await options.onStarterViewApply?.(structuredClone(context));
      return { action: result?.action ?? DEFAULT_STARTER_VIEW_ACTION };
    },
  };
}

/**
 * 浏览器 mock 的 `chat` API：按宿主规则校验（手势、chip 已声明），不渲染预览、不跟随指针；
 * `insertChip` 校验通过即算放入，拖拽结局交给 {@link MockChatOptions.onChipDrag}。
 */
export function createMockChatApi(options: MockChatOptions): {
  chat: PluginChatApi;
  starterView: PluginStarterViewApi;
} {
  const userActivated = options.userActivated ?? defaultUserActivated;
  const admitChip = (method: string, chip: unknown): void => {
    if (typeof chip !== "string" || chip.length === 0) {
      throw mockError(MOCK_CHAT_ERROR.INVALID_REQUEST, `${method} needs options.chip`);
    }
    if (!userActivated()) {
      const message = `${method} requires a user gesture`;
      throw mockError(MOCK_CHAT_ERROR.USER_ACTIVATION_REQUIRED, message);
    }
    if (options.chatChips && !options.chatChips.includes(chip)) {
      throw mockError(MOCK_CHAT_ERROR.CHIP_NOT_DECLARED, `chat chip "${chip}" is not declared`);
    }
  };
  const chat: PluginChatApi = {
    insertChip: async (insertOptions) => {
      admitChip("insertChip", insertOptions?.chip);
      return { inserted: true };
    },
    startChipDrag: async (pointerEvent, dragOptions) => {
      if (typeof pointerEvent?.pointerId !== "number") {
        throw mockError(MOCK_CHAT_ERROR.INVALID_REQUEST, "startChipDrag needs the pointerdown event");
      }
      admitChip("startChipDrag", dragOptions?.chip);
      const result = await options.onChipDrag?.(structuredClone(dragOptions));
      return { inserted: result?.inserted === true };
    },
  };
  return { chat, starterView: createMockStarterViewApi(options, userActivated) };
}
