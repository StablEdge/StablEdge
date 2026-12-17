import { useState, useEffect, useMemo } from "react";
import { Tooltip } from "antd";
import { ChevronDown, CircleAlert, Check } from "../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import { resolveModelEffort, type ChatModel } from "../../stores/modelStore";
import { isDelistedModelKey, isToolCapable } from "../../stores/modelCatalog";
import type { PromptCacheTtl } from "../../stores/promptCacheTtlStore";
import { FIELD_CONTROL_TRIGGER_CLASS } from "../../shared/ui/fieldControlStyles";
import { CascaderShell } from "../../shared/ui/overlay";
import {
  CHAT_DROPDOWN_CHECK,
  CHAT_DROPDOWN_OPTION,
  CHAT_DROPDOWN_OPTION_HOVER,
  CHAT_DROPDOWN_OPTION_SELECTED,
  CHAT_DROPDOWN_PANEL,
  cascaderRowTone,
} from "./dropdownStyles";
import { useCascaderPreview } from "./useCascaderPreview";
import { useCascaderExpand } from "./useCascaderExpand";
import { ModelCascaderEmpty, ModelCascaderToolbar } from "./ModelCascaderToolbar";
import { DelistedModelRow, ModelOptionRow } from "./ModelCascaderRows";
import {
  ACCESS_SCOPE_DEDICATED,
  ModelCapBadges,
  ModelIcon,
  sortEfforts,
} from "./modelSelectorBranding";
import {
  buildCascaderGroups,
  groupNameForModel,
  isDedicatedModel,
  modelRowNames,
} from "./modelCascaderGroups";
import { ModelPriceFooter, PromptCacheTtlFooter } from "./modelSelectorFooters";
import { formatProviderName } from "./modelSelectorFormatting";
import { effortDisplayName } from "./effortDisplayName";
import { useMeProviderLabels } from "../../features/me-core/meDisabledProviders";

export interface ModelCascaderProps {
  models: ChatModel[];
  selectedKey: string;
  effortByModel?: Record<string, string>;
  compact?: boolean;
  placement?: "up" | "down";
  panelAlign?: "left" | "right";
  triggerClassName?: string;
  /** pill：聊天气泡圆角；field：设置页字段下拉（圆角矩形 + 边框 + 背景）。 */
  triggerVariant?: "pill" | "field";
  disabled?: boolean;
  /** 没选模型时触发器上的字；不传写「选择模型」。 */
  placeholder?: string;
  onSelectModel: (key: string) => void;
  onSelectEffort?: (key: string, effortId: string) => void;
  promptCacheTtl?: PromptCacheTtl;
  promptCacheTtlSaving?: boolean;
  onSelectPromptCacheTtl?: (value: PromptCacheTtl) => void;
  onRefresh?: () => void | Promise<void>;
  refreshing?: boolean;
  /** 面板开合回调。ModelSelector 用它在打开时临时隐藏会被覆盖的浏览器子 WebView。 */
  onOpenChange?: (open: boolean) => void;
}

/**
 * 级联三列的统一**固定**高度（≈10 个选项行），矮屏退让到 60vh。
 *
 * 必须是固定高度，不能是 `min-h` + `max-h`：那样算出来的是 `clamp(360px, 内容, 60vh)`，
 * 高度仍由内容决定。而每列的内容都随 hover 变——第二列随公司换列表，第三列随模型换
 * 思考强度档位数、缓存那段的形态、有无价格行。于是任一模型的内容超过 22.5rem，面板
 * 就跟着它忽高忽低：回流、闪烁，鼠标还会因为行位移点不中目标。
 *
 * 锁死高度的前提是每列自己能滚：一二列有 `overflow-y-auto`，第三列靠内部档位区滚动
 * （那里的 `min-h-0` 是必需的，否则 flex 子项的 `min-height:auto` 会让它顶高整列而
 * 不是滚动）。
 */
const CASCADER_MENU_H = "h-[min(22.5rem,60vh)]";

/**
 * 胶囊触发器常坐在输入框雾底上：悬停色与框内其它选择条一致（composerClasses 的
 * COMPOSER_CHIP_OFF_CLASS），否则雾底上再铺一层雾色看不出悬停。
 */
const PILL_TRIGGER_TONE_CLASS = "text-fg-muted hover:bg-chat-inset hover:text-fg";

/** 第一列母公司名后的小圆点：当前选中模型属于这一组，与选中行同用主色。 */
const SELECTED_DOT_CLASS = "h-1.5 w-1.5 shrink-0 rounded-full bg-chat-selected-fg";

/** 级联列里的可选行；列容器靠它分辨「指针在行上」还是「在列的空白处」。 */
const isOnRow = (target: EventTarget) =>
  target instanceof Element && target.closest("[data-cascader-row]") !== null;

export function ModelCascader({
  models,
  selectedKey,
  effortByModel = {},
  compact = false,
  placement,
  panelAlign = "left",
  triggerClassName,
  triggerVariant = "pill",
  disabled = false,
  placeholder,
  onSelectModel,
  onSelectEffort,
  promptCacheTtl,
  promptCacheTtlSaving = false,
  onSelectPromptCacheTtl,
  onRefresh,
  refreshing = false,
  onOpenChange,
}: ModelCascaderProps) {
  const { t } = useTranslation("chat");
  const dedicatedGroupName = t("model.dedicatedGroup");
  const [open, setOpen] = useState(false);

  // 通知外层面板开合（ModelSelector 据此隐藏/恢复会被覆盖的浏览器子 WebView）。
  useEffect(() => {
    if (!open) return undefined;
    onOpenChange?.(true);
    return () => onOpenChange?.(false);
  }, [open, onOpenChange]);

  const current = models.find((m) => m.key === selectedKey);
  // 目录非空才判下架（目录不可用时沿用旧目录，空目录一律不判）。
  const delistedKey =
    models.length > 0 && isDelistedModelKey(models, selectedKey) ? selectedKey.trim() : null;

  // 没接强度的调用方（回退链、下架替换、远程控制只存模型）第三列没有可接着选的，
  // 点模型就是最后一步，仍然关闭；接了强度的调用方点模型后保持打开，用户可以接着选强度（Q356）。
  const keepOpenAfterModelPick = Boolean(onSelectEffort);

  // 专属模型独立分组；其它按服务商（目录带 source 时）或目录品牌（capabilities.brand）归并。
  // Me 的服务商名和服务商页同一来源（按界面语言，P-031）；团队版目录没有 source，用不到。
  const providerLabels = useMeProviderLabels();
  const companies = useMemo(
    () => buildCascaderGroups(models, dedicatedGroupName, providerLabels),
    [models, dedicatedGroupName, providerLabels],
  );

  const preview = useCascaderPreview(
    open,
    selectedKey,
    current ? groupNameForModel(current, dedicatedGroupName) : (companies[0]?.name ?? null),
  );
  const expand = useCascaderExpand(open, preview);
  const activeCompanyModels =
    companies.find((c) => c.name === preview.shownCompany)?.models ?? models;

  const activeModel = models.find((m) => m.key === preview.shownKey);
  const activeEfforts = sortEfforts(activeModel?.thinkingEfforts || []);
  const currentEffort = current ? resolveModelEffort(models, current.key, effortByModel) : null;
  const activeEffort = activeModel
    ? resolveModelEffort(models, activeModel.key, effortByModel)
    : null;

  const currentEffortDef = current?.thinkingEfforts?.find((e) => e.id === currentEffort);
  const currentEffortLabel = currentEffortDef && effortDisplayName(currentEffortDef, t);
  const currentName = current?.source ? modelRowNames(current).title : current?.displayName;
  const triggerLabel =
    current && currentEffortLabel
      ? `${currentName} · ${currentEffortLabel}`
      : (current?.source ? currentName : current?.label) ||
        (delistedKey
          ? t("model.delisted.triggerLabel", { model: delistedKey })
          : (placeholder ?? t("model.selectPlaceholder")));

  const iconSize = compact ? 12 : 14;
  const triggerClass =
    triggerVariant === "field"
      ? [FIELD_CONTROL_TRIGGER_CLASS, triggerClassName ?? ""].filter(Boolean).join(" ")
      : compact
        ? `flex h-6 max-w-full min-w-0 items-center gap-1 px-2 rounded-full text-caption font-medium transition-colors ${PILL_TRIGGER_TONE_CLASS}`
        : `flex min-w-0 items-center gap-2 px-3 py-1.5 rounded-full text-body font-medium transition-colors ${PILL_TRIGGER_TONE_CLASS}`;
  const floatingPlacement =
    placement === "up"
      ? panelAlign === "right"
        ? "top-end"
        : "top-start"
      : panelAlign === "right"
        ? "bottom-end"
        : "bottom-start";
  return (
    <div className={`relative min-w-0 ${compact ? "max-w-64" : ""}`}>
      <CascaderShell
        within="panel"
        open={open}
        onOpenChange={setOpen}
        placement={floatingPlacement}
        className={`${CHAT_DROPDOWN_PANEL} overflow-auto`}
        // 宽度上限由 within="panel" 按所属面板（或窗口，如岛胶囊 460px）设：三列放不下时收窄、列挤压。
        style={{ maxHeight: "min(60vh, var(--overlay-available-height))" }}
        floatingProps={{ "data-testid": "model-cascader-panel", onMouseLeave: preview.leavePanel }}
        trigger={({ ref, getReferenceProps }) => (
          <button
            {...getReferenceProps()}
            ref={ref}
            type="button"
            data-testid="model-cascader-trigger"
            disabled={disabled}
            aria-expanded={open}
            className={`${triggerClass}${triggerVariant === "pill" && triggerClassName ? ` ${triggerClassName}` : ""} disabled:cursor-not-allowed disabled:opacity-50`}
          >
            <span className="text-fg">
              <ModelIcon
                brand={current?.brand}
                size={iconSize}
                dedicated={isDedicatedModel(current)}
              />
            </span>
            {/* 选中的模型/强度文字用 active 前景色（var(--fg)），与旁侧 muted 控件区分。 */}
            <span className="min-w-0 truncate text-fg">{triggerLabel}</span>
            <ChevronDown
              size={iconSize}
              className={`ml-auto shrink-0 transition-transform ${open ? "rotate-180" : ""}`}
            />
          </button>
        )}
      >
        {models.length > 0 ? (
          <>
            <ModelCascaderToolbar
              expand={expand.mode}
              onRefresh={onRefresh}
              refreshing={refreshing}
            />
            {/* 三列各有 min-w 下限：面板被 --overlay-available-width 压窄时按比例收缩，名字走 truncate。 */}
            <div className="flex min-w-0">
              {/* 第一级菜单：母公司（按 model_key 前缀归并）；悬停 / 点击展开见 useCascaderExpand。 */}
              <div
                {...expand.companyColumnProps}
                className={`ant-cascader-menu w-40 min-w-[6.5rem] border-r border-chat-divider pr-1 flex flex-col ${CASCADER_MENU_H} overflow-y-auto`}
              >
                {companies.map((c) => {
                  const isPicked = c.name === preview.pickedCompany;
                  const hasSelected = c.models.some((m) => m.key === selectedKey);
                  return (
                    <div
                      key={c.name}
                      data-cascader-row="company"
                      data-selected={isPicked || undefined}
                      onMouseEnter={(e) => expand.enterCompany(c.name, e)}
                      onClick={() => preview.pickCompany(c.name)}
                      className={`group ${CHAT_DROPDOWN_OPTION} cursor-pointer justify-between ${cascaderRowTone(isPicked, c.name === preview.hoveredCompany)}`}
                    >
                      <div className="flex items-center gap-1.5 min-w-0 flex-1">
                        {!c.bySource && (
                          <span className="text-fg">
                            <ModelIcon
                              brand={c.brand}
                              size={14}
                              dedicated={c.name === dedicatedGroupName}
                            />
                          </span>
                        )}
                        <span className="min-w-0 flex flex-col">
                          <span className="truncate">{c.label}</span>
                          {c.host && (
                            <span className="truncate text-micro text-fg-subtle" title={c.host}>
                              {c.host}
                            </span>
                          )}
                        </span>
                        {hasSelected && <span className={SELECTED_DOT_CLASS} aria-hidden />}
                      </div>
                      <ChevronDown size={12} className="-rotate-90 shrink-0 text-fg-subtle" />
                    </div>
                  );
                })}
              </div>

              {/* 第二级：所选母公司的模型。指针在空白处即作废第一列预览，行间移动不清。 */}
              <div
                ref={expand.modelsColumnRef}
                data-testid="model-cascader-models"
                onMouseOver={(e) => !isOnRow(e.target) && preview.enterModelColumn()}
                onMouseMove={(e) => !isOnRow(e.target) && preview.enterModelColumn()}
                className={`ant-cascader-menu w-48 min-w-[8rem] border-r border-chat-divider px-1 flex flex-col ${CASCADER_MENU_H} overflow-y-auto`}
              >
                {delistedKey && <DelistedModelRow modelKey={delistedKey} />}
                {activeCompanyModels.map((m) => (
                  <ModelOptionRow
                    key={m.key}
                    model={m}
                    selected={m.key === selectedKey}
                    hovered={m.key === preview.hoveredKey}
                    onHover={preview.hoverModel}
                    onPick={(picked) => {
                      // 直接选中该模型并保留其记忆档位（不强制再选强度）。
                      onSelectModel(picked.key);
                      preview.pickCompany(groupNameForModel(picked, dedicatedGroupName));
                      if (!keepOpenAfterModelPick) setOpen(false);
                    }}
                  />
                ))}
              </div>

              {/* 第三级菜单：模型详情与思考强度档位选择。指针进入即作废第二列预览，退回当前模型。 */}
              <div
                data-testid="model-cascader-detail"
                onMouseOver={preview.enterDetailColumn}
                onMouseMove={preview.enterDetailColumn}
                className={`ant-cascader-menu w-64 min-w-[10rem] pl-1 flex flex-col overflow-hidden ${CASCADER_MENU_H}`}
              >
                {activeModel ? (
                  <>
                    {/* 顶部：模型名（图标 + 名称 + 多模态标识 + 简述提示） */}
                    <div className="mb-1 px-2.5 py-2 border-b border-chat-divider shrink-0">
                      <div className="font-medium text-fg flex items-center gap-1.5">
                        <ModelIcon
                          brand={activeModel.brand}
                          size={16}
                          dedicated={isDedicatedModel(activeModel)}
                        />
                        <span className="truncate">
                          {activeModel.source
                            ? modelRowNames(activeModel).title
                            : formatProviderName(
                                activeModel.providerModelName || activeModel.displayName,
                              )}
                        </span>
                        <ModelCapBadges
                          multimodal={activeModel.isMultimodal}
                          dedicated={activeModel.accessScope === ACCESS_SCOPE_DEDICATED}
                          chatOnly={!isToolCapable(activeModel)}
                          eyeClassName="text-fg-subtle"
                        />
                        <Tooltip
                          title={activeModel.description || t("composer.noDescription")}
                          placement="top"
                        >
                          <CircleAlert
                            size={13}
                            className="text-fg-subtle hover:text-fg-muted shrink-0 ml-auto cursor-help"
                          />
                        </Tooltip>
                      </div>
                    </div>

                    {/* 中间：用户无显式选择时，勾选服务端声明的默认思考强度。
                    `min-h-0` 不可省：flex 子项的 `min-height:auto` 会让它顶高整列而不滚动。 */}
                    <div className="flex-1 min-h-0 overflow-y-auto flex flex-col">
                      {activeEfforts.length > 0 ? (
                        activeEfforts.map((eff) => {
                          const isSelected = eff.id === activeEffort;
                          return (
                            <div
                              key={eff.id}
                              onClick={() => {
                                if (onSelectEffort) {
                                  onSelectEffort(activeModel.key, eff.id);
                                } else {
                                  onSelectModel(activeModel.key);
                                }
                                setOpen(false);
                              }}
                              className={`${CHAT_DROPDOWN_OPTION} cursor-pointer justify-between ${
                                isSelected
                                  ? CHAT_DROPDOWN_OPTION_SELECTED
                                  : CHAT_DROPDOWN_OPTION_HOVER
                              }`}
                            >
                              <span>{effortDisplayName(eff, t)}</span>
                              {/* 历史选中的思考强度：右侧勾选标记。 */}
                              {isSelected && <Check size={14} className={CHAT_DROPDOWN_CHECK} />}
                            </div>
                          );
                        })
                      ) : (
                        <div className="rounded-chat-control px-2.5 py-1.5 bg-chat-block text-fg-subtle cursor-not-allowed flex items-center justify-between font-normal">
                          <span>{t("model.defaultEffort")}</span>
                        </div>
                      )}
                    </div>

                    {promptCacheTtl && onSelectPromptCacheTtl && (
                      <PromptCacheTtlFooter
                        model={activeModel}
                        value={promptCacheTtl}
                        saving={promptCacheTtlSaving}
                        onSelect={onSelectPromptCacheTtl}
                      />
                    )}

                    <ModelPriceFooter pricing={activeModel.pricing} />
                  </>
                ) : (
                  <div className="px-2.5 py-1.5 text-fg-subtle">{t("model.selectPlaceholder")}</div>
                )}
              </div>
            </div>
          </>
        ) : (
          <ModelCascaderEmpty onRefresh={onRefresh} refreshing={refreshing} setOpen={setOpen} />
        )}
      </CascaderShell>
    </div>
  );
}
