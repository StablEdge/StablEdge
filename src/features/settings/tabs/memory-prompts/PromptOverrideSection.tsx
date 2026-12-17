import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  useConfigStore,
  type PromptOverride,
  type PromptPipeline,
} from "../../../../stores/configStore";
import {
  PROMPT_OVERRIDE_SCHEMA_VERSION,
  PROMPT_PIPELINE,
} from "../../../../generated/promptProtocol";
import { sidecarFetch, type SidecarGet } from "../../../../platform/sidecar";
import { ExpandableTextarea } from "../../../../shared/ui/ExpandableTextarea";
import { SettingsActionButton, SettingsSection } from "../../ui/SettingsRows";
import { SettingsUnsavedBar } from "../../ui/SettingsUnsavedBar";
import { SettingsLearnMore } from "../../ui/SettingsLearnMore";
import { PromptPipelineTabs } from "./PromptPipelineTabs";

/** 编辑框输入上限（沿用原 maxLength），也用作字节计数的上限；后端没有字节上限。 */
const PROMPT_OVERRIDE_MAX_LENGTH = 64 * 1024;
const EDITOR_MIN_ROWS = 6;

/** 管线列表取生成的协议常量，不手抄；顺序即协议里的声明顺序。 */
const PIPELINES: readonly PromptPipeline[] = Object.values(PROMPT_PIPELINE);

type PromptSlots = SidecarGet<"/api/v1/settings/prompt-slots">;
type Baseline = PromptSlots["slots"][number];
type Preview = PromptSlots["previews"][number];

export function PromptOverrideSection({ onError }: { onError: (message: string) => void }) {
  const { t } = useTranslation("settings");
  const config = useConfigStore((state) => state.config);
  const loadConfig = useConfigStore((state) => state.loadConfig);
  const saveConfig = useConfigStore((state) => state.saveConfig);
  const [pipeline, setPipeline] = useState<PromptPipeline>("agent");
  //: 用户本次编辑的草稿；`null` = 未编辑，编辑框显示已保存的补充内容。
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [baselines, setBaselines] = useState<Record<string, Baseline> | null>(null);
  const [previews, setPreviews] = useState<Record<string, Preview>>({});
  const [previewOpen, setPreviewOpen] = useState(false);
  const mounted = useRef(true);

  useEffect(() => {
    if (!config) void loadConfig();
  }, [config, loadConfig]);

  useEffect(
    () => () => {
      mounted.current = false;
    },
    [],
  );

  // 基底正文与完整预览都来自 sidecar：企业模板或内置默认的当前内容，以及真实
  // PromptBuilder 组装出的全文。前端不自带副本，否则内置提示词一改动这里就成了
  // 对不上的第二真源。
  const loadSlots = useCallback(async () => {
    try {
      const resp = await sidecarFetch<PromptSlots>("/api/v1/settings/prompt-slots");
      if (!mounted.current) return;
      setBaselines(
        Object.fromEntries(resp.slots.filter((s) => s.slot === "role").map((s) => [s.pipeline, s])),
      );
      setPreviews(Object.fromEntries(resp.previews.map((p) => [p.pipeline, p])));
    } catch (error) {
      if (!mounted.current) return;
      // sidecar 不可用时不能把编辑框锁死——用户仍应能写自己的补充，
      // 只是看不到基底属于哪一层、也没有全文预览。
      setBaselines({});
      onError(String(error));
    }
  }, [onError]);

  useEffect(() => {
    void loadSlots();
  }, [loadSlots]);

  const current = useMemo(
    () =>
      config?.promptOverrides.find((item) => item.pipeline === pipeline && item.slot === "role"),
    [config?.promptOverrides, pipeline],
  );
  const baseline = baselines?.[pipeline];
  const preview = previews[pipeline];
  //: 编辑框内容就是用户的追加段落本身——基底不预填，因为它不可编辑，
  //  预填只会让人误以为改动它有效。
  const saved = current?.content ?? "";
  const content = draft ?? saved;

  // 换管线等于换编辑对象，草稿不能跟过去。
  useEffect(() => {
    setDraft(null);
  }, [pipeline]);

  const baseLayer = t(
    baseline?.source === "enterprise"
      ? "memoryPrompts.prompts.layerEnterprise"
      : "memoryPrompts.prompts.layerBuiltin",
  );
  const trimmed = content.trim();
  const dirty = trimmed !== saved.trim();
  const editorTitle = t("memoryPrompts.prompts.expandTitle", {
    pipeline: t(`memoryPrompts.prompts.pipeline.${pipeline}`),
  });

  const write = async (next: PromptOverride | null) => {
    if (!config) return;
    setSaving(true);
    try {
      // 以写入时宿主的最新列表为底，只替换当前管线这一条，别的管线的改动不被旧快照盖回。
      await saveConfig((latest) => {
        const rest = latest.promptOverrides.filter(
          (item) => !(item.pipeline === pipeline && item.slot === "role"),
        );
        return { promptOverrides: next ? [...rest, next] : rest };
      });
      // 写成刚落盘的内容而不是 null：回落到 `saved` 要等 store 回传，删除补充时
      // 编辑框会先闪回旧文本。
      setDraft(next?.content ?? "");
      // 预览是保存时刻的快照，不重取的话用户刚写的补充不会出现在全文里。
      await loadSlots();
    } catch (error) {
      onError(String(error));
    } finally {
      setSaving(false);
    }
  };

  const persist = () =>
    write(
      trimmed.length > 0
        ? {
            schemaVersion: PROMPT_OVERRIDE_SCHEMA_VERSION,
            pipeline,
            slot: "role",
            content: trimmed,
            enabled: true,
            updatedAt: Date.now(),
          }
        : null,
    );

  const restore = async () => {
    setDraft("");
    if (current) await write(null);
  };

  return (
    // 页名已是「系统提示词补充」：不挂同名小节标题，说明一行（12-01）。
    <SettingsSection
      description={
        <>
          {t("memoryPrompts.prompts.description")}
          <SettingsLearnMore title={t("memoryPrompts.prompts.title")}>
            {t("memoryPrompts.prompts.descriptionDetail")}
          </SettingsLearnMore>
        </>
      }
    >
      {/* 整块套一层内边距容器：这是一个组合编辑器而不是若干独立行，逐个子元素放进
          列表容器会被 divide-y 切成四条带，也会紧贴面板描边。 */}
      <div className="space-y-3 px-4 py-3.5">
        <PromptPipelineTabs pipelines={PIPELINES} value={pipeline} onChange={setPipeline} />
        <div className="text-caption text-fg-muted">
          {t("memoryPrompts.prompts.baseLayer", { layer: baseLayer })}
        </div>
        {/* 自动长高（最少 6 行，最高 60vh），可展开到大弹窗；Ctrl+Enter 等于保存条的「保存」。
            字节数超过 64 KiB 只变红提示，不拦保存；输入仍由 maxLength 卡住。 */}
        <ExpandableTextarea
          value={content}
          onValueChange={setDraft}
          onSubmit={() => {
            if (dirty && config && !saving) void persist();
          }}
          submitAction="save"
          minRows={EDITOR_MIN_ROWS}
          maxLength={PROMPT_OVERRIDE_MAX_LENGTH}
          expandTitle={editorTitle}
          aria-label={editorTitle}
          limit={{ max: PROMPT_OVERRIDE_MAX_LENGTH, unit: "bytes" }}
          showCount
          monospace
          className="max-h-[60vh] w-full rounded-chat-control bg-chat-field px-3 py-2 text-body text-fg outline-none transition-colors focus:bg-chat-field-focus"
          placeholder={t("memoryPrompts.prompts.placeholder")}
        />
        {/* X2：多行文本走底部保存条；「撤销」丢弃草稿回到已保存内容，
            「清除我的补充」是另一件事（把已保存的补充删掉），保留在左侧。 */}
        <SettingsUnsavedBar
          dirty={dirty}
          saving={saving}
          canSave={Boolean(config)}
          onUndo={() => setDraft(null)}
          onSave={() => void persist()}
          saveLabel={t("memoryPrompts.prompts.save")}
          idle={t("memoryPrompts.prompts.safety")}
          extra={
            <SettingsActionButton
              inline
              onClick={() => void restore()}
              disabled={saving || (!current && trimmed.length === 0)}
            >
              {t("memoryPrompts.prompts.restore")}
            </SettingsActionButton>
          }
        />
        {preview ? (
          <div className="space-y-2 border-t border-chat-divider pt-3">
            <div className="flex items-center justify-between gap-3">
              <span className="min-w-0 flex-1 text-caption font-medium text-fg-secondary">
                {t("memoryPrompts.prompts.preview.title")}
              </span>
              <SettingsActionButton inline onClick={() => setPreviewOpen(!previewOpen)}>
                {previewOpen
                  ? t("memoryPrompts.prompts.preview.hide")
                  : t("memoryPrompts.prompts.preview.show")}
              </SettingsActionButton>
            </div>
            <p className="text-caption text-fg-muted">
              {t("memoryPrompts.prompts.preview.counts", {
                base: baseline?.content.length ?? 0,
                addition: trimmed.length,
                total: preview.chars,
              })}
            </p>
            {previewOpen ? (
              <>
                <p className="text-caption text-fg-subtle">
                  {t("memoryPrompts.prompts.preview.hint")}
                  <SettingsLearnMore title={t("memoryPrompts.prompts.preview.title")}>
                    {t("memoryPrompts.prompts.preview.hintDetail")}
                  </SettingsLearnMore>
                </p>
                <pre className="max-h-96 overflow-auto whitespace-pre-wrap rounded-chat-control bg-chat-inset px-3 py-2 font-mono text-caption text-fg-muted">
                  {preview.content}
                </pre>
              </>
            ) : null}
          </div>
        ) : null}
      </div>
    </SettingsSection>
  );
}
