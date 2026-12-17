import { createContext, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

/**
 * 页签栏最右边的操作位（只在「服务商」页签下有）。服务商列表把「添加服务商」按钮 portal 进来；
 * 没有页签栏时为 null，按钮留在列表里。
 */
export const MeModelTabActionSlot = createContext<HTMLElement | null>(null);

export const ME_MODEL_TAB = {
  PROVIDERS: "providers",
  ROLES: "roles",
} as const;
export type MeModelTab = (typeof ME_MODEL_TAB)[keyof typeof ME_MODEL_TAB];

const TAB_ORDER: readonly MeModelTab[] = [ME_MODEL_TAB.PROVIDERS, ME_MODEL_TAB.ROLES];

/**
 * 设置 › 模型 的两个页签（StablEdge Me，P-018 #2；第一批稿 7）：「服务商」「角色与失败切换」。
 * 只有当前页签用品牌蓝下划线，其余灰字；不描边（用户 12-13）。团队版不用，模型页仍是一整页。
 */
export function MeModelPageTabs({ providers, roles }: { providers: ReactNode; roles: ReactNode }) {
  const { t } = useTranslation("settings");
  const [tab, setTab] = useState<MeModelTab>(ME_MODEL_TAB.PROVIDERS);
  const [actionSlot, setActionSlot] = useState<HTMLElement | null>(null);
  return (
    <MeModelTabActionSlot.Provider value={actionSlot}>
      {/* 页签和「添加服务商」同一排，按钮靠右（用户 12-17 Q-614 甲）。 */}
      <div className="flex items-center gap-6">
        <div
          role="tablist"
          aria-label={t("meCore.tabs.label")}
          className="flex gap-6"
          data-testid="me-model-tabs"
        >
          {TAB_ORDER.map((id) => {
            const on = id === tab;
            return (
              <button
                key={id}
                type="button"
                role="tab"
                id={`me-model-tab-${id}`}
                aria-selected={on}
                aria-controls={`me-model-panel-${id}`}
                onClick={() => setTab(id)}
                className={`-mb-px border-b-2 pb-2 text-body transition-colors ${
                  on
                    ? "border-brand font-medium text-fg"
                    : "border-transparent text-fg-muted hover:text-fg-secondary"
                }`}
              >
                {t(`meCore.tabs.${id}`)}
              </button>
            );
          })}
        </div>
        {tab === ME_MODEL_TAB.PROVIDERS ? (
          <div ref={setActionSlot} className="ml-auto pb-2" data-testid="me-model-tab-actions" />
        ) : null}
      </div>
      <div
        role="tabpanel"
        id={`me-model-panel-${tab}`}
        aria-labelledby={`me-model-tab-${tab}`}
        className="contents"
      >
        {tab === ME_MODEL_TAB.PROVIDERS ? providers : roles}
      </div>
    </MeModelTabActionSlot.Provider>
  );
}
