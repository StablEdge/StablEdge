/**
 * 手机随行：模型目录（`models.list`）与发消息时带的模型 / 档位 / 模式
 * （docs/手机随行配对方案.md §6.6）。读写都走桌面输入框的同一套 store 动作。
 */
import type { MobileAck } from "../../api/mobile";
import type { UiChatMode } from "../../entities/chat/types";
import { tChat } from "../../i18n/t";
import { useChatStore } from "../../stores/chatStore";
import { resolveThreadModelKey, useModelStore } from "../../stores/modelStore";
import { resolveThreadEffort, threadEffortOverlay } from "../../stores/threadEffort";
import {
  ACCESS_SCOPE_DEDICATED,
  companyForModel,
  sortEfforts,
} from "../../components/Chat/modelSelectorBranding";
import { ACK, DEFAULT_CHAT_MODE, fail, str, type Body } from "./bridgeAck";
import {
  DESKTOP_ONLY_MODES,
  conversationModel,
  effortIdFor,
  isMobileMode,
  modelCatalog,
  type CatalogHelpers,
} from "./models";
import type { ConversationSetting } from "./snapshot";

/** 与输入框模型选择器同一套分组 / 排序规则。 */
const SELECTOR_RULES: CatalogHelpers = {
  isDedicated: (model) => model.accessScope === ACCESS_SCOPE_DEDICATED,
  vendorOf: (model) =>
    model.accessScope === ACCESS_SCOPE_DEDICATED
      ? tChat("model.dedicatedGroup")
      : companyForModel(model),
  sortEfforts,
};

/** 对话当前的模型 / 档位 / 模式，进快照与增量。 */
export function conversationSetting(threadId: string): ConversationSetting {
  const models = useModelStore.getState();
  const modelKey = resolveThreadModelKey(models, threadId);
  return {
    ...conversationModel(
      models.models,
      modelKey,
      threadEffortOverlay(
        models.effortByModel,
        modelKey,
        resolveThreadEffort(models, threadId, modelKey) ?? undefined,
      ),
    ),
    mode: useChatStore.getState().modeByThread[threadId] || DEFAULT_CHAT_MODE,
  };
}

/** 手机等回执 8 秒；留 2 秒余量给网络。 */
const CATALOG_WAIT_MS = 6000;

/**
 * 电脑刚启动或刚换账号时，手机常常先于模型目录到达（实测相差约 0.4 秒）。
 * 等目录加载出来再答，免得手机拿到失败后就一直没有模型、发消息时也因 model_key 被拒。
 */
export function modelCatalogReady(waitMs = CATALOG_WAIT_MS): Promise<boolean> {
  if (useModelStore.getState().models.length > 0) return Promise.resolve(true);
  return new Promise((resolve) => {
    const done = (ready: boolean) => {
      clearTimeout(timer);
      unsubscribe();
      resolve(ready);
    };
    const timer = setTimeout(() => done(false), waitMs);
    const unsubscribe = useModelStore.subscribe((state) => {
      if (state.models.length > 0) done(true);
    });
  });
}

export async function handleModels(body: Body): Promise<MobileAck> {
  await modelCatalogReady();
  const models = useModelStore.getState();
  if (models.models.length === 0) {
    return fail(ACK.DESKTOP_UNAVAILABLE, "model catalog is not loaded on the desktop");
  }
  const catalog = modelCatalog(
    models.models,
    models.effortByModel,
    models.selectedModelKey,
    SELECTOR_RULES,
  );
  if (str(body.etag) === catalog.etag) {
    return { ok: true, body: { not_modified: true, etag: catalog.etag } };
  }
  return { ok: true, body: catalog };
}

export type SendSetting = { modelKey?: string; effortId?: string; mode?: UiChatMode };

const given = (value: unknown) => value !== undefined && value !== null;

/** 校验手机带来的模型 / 档位 / 模式；不认识的值直接拒绝，不换成默认值。 */
export function parseSendSetting(body: Body, threadId: string | null): SendSetting | MobileAck {
  const setting: SendSetting = {};
  const models = useModelStore.getState();
  if (given(body.model_key)) {
    const key = str(body.model_key).trim();
    if (!models.models.some((model) => model.key === key)) {
      return fail(ACK.BAD_REQUEST, "unknown model_key");
    }
    setting.modelKey = key;
  }
  if (given(body.effort)) {
    const key = setting.modelKey ?? resolveThreadModelKey(models, threadId);
    const model = models.models.find((candidate) => candidate.key === key);
    const effortId = model ? effortIdFor(model, str(body.effort)) : null;
    if (!effortId) return fail(ACK.BAD_REQUEST, "effort does not belong to the model");
    setting.modelKey = key;
    setting.effortId = effortId;
  }
  if (given(body.mode)) {
    if (!isMobileMode(body.mode)) return fail(ACK.BAD_REQUEST, "unknown mode");
    // 专注要在桌面上写好提示词才能开始；已经在专注里的对话照常发。
    const current = threadId
      ? useChatStore.getState().modeByThread[threadId] || DEFAULT_CHAT_MODE
      : null;
    if (DESKTOP_ONLY_MODES.has(body.mode) && body.mode !== current) {
      return fail(ACK.REJECTED, "switch to this mode on the desktop");
    }
    setting.mode = body.mode;
  }
  return setting;
}

/** 写进对话设置，与桌面上在输入框里切模型 / 档位 / 模式是同一条路。拒绝时返回回执。 */
export async function applySendSetting(
  threadId: string,
  setting: SendSetting,
): Promise<MobileAck | null> {
  if (setting.mode) {
    if (!(await useChatStore.getState().setThreadMode(threadId, setting.mode))) {
      return fail(ACK.REJECTED, "desktop refused the mode switch");
    }
  }
  const models = useModelStore.getState();
  if (setting.modelKey && setting.effortId) {
    models.selectThreadModelEffort(threadId, setting.modelKey, setting.effortId);
  } else if (setting.modelKey) {
    models.setThreadModel(threadId, setting.modelKey);
  }
  return null;
}
