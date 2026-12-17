/**
 * 拉模型列表的结果 → 界面文案（对齐稿 v0.2 §3.1 错误码表）。失败一律只占一行，界面退回手填，不拦保存。
 */
import { formatContextWindow } from "../../../components/Chat/modelSelectorFormatting";
import { ME_MODALITY, type MeModel } from "../meCoreTypes";
import { ME_OUTPUT_SOURCE, maxOutputOf } from "../meModelAttrs";
import {
  ME_DISCOVERY_ERROR,
  ME_MODEL_KIND,
  type MeDiscoveredModel,
  type MeDiscoveryError,
} from "./mePresetTypes";

type T = (key: string, options?: Record<string, unknown>) => string;

/** 失败原因一行字。`host` 缺失时退回接口自己的 message。 */
export function discoveryErrorText(t: T, error: MeDiscoveryError): string {
  const detail = error.detail ?? {};
  const host = detail.host || "";
  switch (error.code) {
    case ME_DISCOVERY_ERROR.CONNECTION_FAILED:
      if (detail.local && detail.port)
        return t("meCore.cfg.err.connectLocal", { port: detail.port });
      return host ? t("meCore.cfg.err.connect", { host }) : t("meCore.cfg.err.connectUnknown");
    case ME_DISCOVERY_ERROR.CONNECT_TIMEOUT:
    case ME_DISCOVERY_ERROR.READ_TIMEOUT:
      return host ? t("meCore.cfg.err.timeout", { host }) : t("meCore.cfg.err.timeoutUnknown");
    case ME_DISCOVERY_ERROR.AUTH_FAILED:
      return t("meCore.cfg.err.auth");
    case ME_DISCOVERY_ERROR.NO_ENABLED_KEY:
      return t("meCore.cfg.err.noKey");
    case ME_DISCOVERY_ERROR.NOT_SUPPORTED:
      return t("meCore.cfg.err.notSupported");
    case ME_DISCOVERY_ERROR.BAD_RESPONSE:
      return t("meCore.cfg.err.badResponse");
    default:
      return t("meCore.cfg.err.other", { message: error.message || error.code });
  }
}

/** 上下文长度缩写：和对话模型选择器同一个函数（40960 → 40K，1048576 → 1M，1000000 → 1M）。 */
export const contextLabel = formatContextWindow;

export const isChatModel = (model: MeDiscoveredModel) =>
  model.kind === ME_MODEL_KIND.CHAT || model.kind === ME_MODEL_KIND.UNKNOWN;

/**
 * 模型行上的灰色标签：只用核心给的真实字段（上下文、工具、看图、思考），不知道的不写；
 * 非对话模型只写用途；已添加的只写「已添加」。
 */
export function modelTags(t: T, model: MeDiscoveredModel): string[] {
  if (model.configured_as) return [t("meCore.cfg.model.added")];
  // 核心以后多出来的用途（没有文案）原样显示，不露出键名。
  if (!isChatModel(model))
    return [t(`meCore.cfg.kind.${model.kind}`, { defaultValue: model.kind })];
  const parts = [contextLabel(model.context_window)];
  if (model.capabilities.tools) parts.push(t("meCore.cfg.cap.tools"));
  if (model.capabilities.vision) parts.push(t("meCore.cfg.cap.vision"));
  if (model.capabilities.thinking) parts.push(t("meCore.cfg.cap.thinking"));
  return parts.filter((part): part is string => Boolean(part));
}

/** 图片输入（MH `input_modalities` 里的取值）。 */
const IMAGE_INPUT = "image";

/**
 * 已保存模型的标签：只用配置里真实的字段（上下文、最大输出、工具、看图、思考），没写的不显示；
 * 最大输出只写用户填的或能力表里的，按窗口一半估的不写；语音模型只写用途。
 */
export function savedModelTags(t: T, model: MeModel): string[] {
  if (model.modality && model.modality !== ME_MODALITY.LLM) return [t("meCore.cfg.kind.audio")];
  const config = model.config ?? {};
  const context = config.context_window;
  const inputs = config.input_modalities;
  const parts = [typeof context === "number" && context > 0 ? contextLabel(context) : null];
  const tableOutput =
    model.max_output_tokens_source === ME_OUTPUT_SOURCE.TABLE
      ? model.effective_max_output_tokens
      : null;
  const output = maxOutputOf(model) ?? (tableOutput && tableOutput > 0 ? tableOutput : null);
  if (output)
    parts.push(t("meCore.cfg.cap.maxOutput", { value: contextLabel(output) ?? String(output) }));
  if (config.supports_tools === true) parts.push(t("meCore.cfg.cap.tools"));
  if (config.is_multimodal === true || (Array.isArray(inputs) && inputs.includes(IMAGE_INPUT)))
    parts.push(t("meCore.cfg.cap.vision"));
  if (config.has_thinking === true) parts.push(t("meCore.cfg.cap.thinking"));
  return parts.filter((part): part is string => Boolean(part));
}

/** 模型行右侧的说明：「40K · 工具 · 思考」。 */
export function modelMetaText(t: T, model: MeDiscoveredModel): string {
  return modelTags(t, model).join(" · ");
}
