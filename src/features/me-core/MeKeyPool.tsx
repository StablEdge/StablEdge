import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { logger } from "../../platform/log";
import { Check, Plus, SlidersHorizontal, Trash2 } from "../../shared/ui/icons";
import { SecretInput } from "../../shared/ui/SecretInput";
import { meConfigErrorText } from "./meConfigErrorText";
import { listKeys, patchKey, testKey } from "./meCoreApi";
import { ME_RESOURCE_STATUS, type MeKey } from "./meCoreTypes";
import { addMeProviderKey, keyLabel, removeMeProviderKey } from "./meKeyPoolOps";
import { ME_PROVIDER_STATUS_DOT } from "./MeProviderCard";
import { testFailure, testResultText } from "./meProviderStatus";
import { ME_DOT_TONE, MeStatusDot } from "./MeStatusDot";
import { MeAnchoredPanel } from "./model-config/MeAnchoredPanel";
import {
  ME_BTN_PRIMARY,
  ME_HINT,
  ME_ICON_BTN_SM,
  ME_INPUT,
  ME_TEXT_BTN,
  ME_TEXT_BTN_DANGER,
} from "./model-config/meConfigStyles";

type Note = { ref: string | null; ok: boolean; text: string };

/** 「配置 Key」按钮：底色 + 浮层阴影，不描边（inline-v4）。 */
const CONFIG_BTN =
  "inline-flex h-8 shrink-0 items-center gap-2 rounded-lg bg-surface-overlay px-3 text-body text-fg shadow-chat-pop transition-colors hover:bg-surface-hover";
/** 行内操作平时藏着，悬停这一行或键盘聚焦到行里时才出。 */
const REVEAL = "opacity-0 group-hover:opacity-100 group-focus-within:opacity-100";
const ROW =
  "group flex min-h-9 items-center gap-2 rounded-lg px-2 hover:bg-surface-hover focus-within:bg-surface-hover";

/**
 * 服务商详情头部的 Key（inline-v4）：「N 把已启用」加「配置 Key」按钮，按钮下面锚定一个浮层。
 * 浮层里一行一把 Key（名字只写「Key 1/2/3」，不读回密钥），左边勾号就是启停，悬停出「停用 / 启用」和删除，
 * 删除要再点「确认删除」；底部「添加 API Key」展开输入框，明文只进钥匙串，加完自动测一次。
 * Key 按列表顺序用，一把失败换下一把（核心负责轮换）。
 */
export function MeKeyPool({
  providerId,
  canTest,
  onChanged,
}: {
  providerId: string;
  canTest: boolean;
  onChanged: () => void;
}) {
  const { t } = useTranslation("settings");
  const [keys, setKeys] = useState<MeKey[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<Note | null>(null);
  const [confirmRef, setConfirmRef] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [secret, setSecret] = useState("");

  const reload = useCallback(async () => {
    try {
      setKeys(await listKeys(providerId));
    } catch (reason) {
      setNote({ ref: null, ok: false, text: meConfigErrorText(t, reason) });
    }
  }, [providerId, t]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const run = async (ref: string | null, task: () => Promise<Note | null>) => {
    setBusy(true);
    setNote(null);
    try {
      setNote(await task());
      await reload();
      onChanged();
    } catch (reason) {
      logger.warn("[me-core] key action failed", { provider: providerId, error: reason });
      setNote({ ref, ok: false, text: meConfigErrorText(t, reason) });
    } finally {
      setBusy(false);
      setConfirmRef(null);
    }
  };

  const toggle = (key: MeKey) =>
    void run(
      key.key_ref,
      async () => (await patchKey(providerId, key.key_ref, { enabled: !key.enabled }), null),
    );

  const add = () =>
    void run(null, async () => {
      const ref = await addMeProviderKey(providerId, keys ?? [], secret);
      setSecret("");
      setAdding(false);
      if (!canTest) return null;
      const result = await testKey(providerId, ref).catch(testFailure);
      return { ref, ok: result.ok, text: testResultText(t, result) };
    });

  const noteFor = (ref: string | null) =>
    note && note.ref === ref ? (
      <div className="px-2 pb-1">
        {note.ok ? (
          <p className={ME_HINT} role="status">
            {note.text}
          </p>
        ) : (
          <MeStatusDot tone={ME_DOT_TONE.ERROR} role="alert">
            {note.text}
          </MeStatusDot>
        )}
      </div>
    ) : null;

  const enabledCount = keys?.filter((key) => key.enabled).length ?? 0;

  return (
    <span className="flex shrink-0 items-center gap-3" data-testid="me-key-pool">
      {/* 只有一把 Key 时不写数量（用户 12-17 Q-615）。 */}
      {keys && keys.length > 1 ? (
        <span className="text-caption text-fg-muted">
          {t("meCore.keys.enabledCount", { count: enabledCount })}
        </span>
      ) : null}
      <MeAnchoredPanel
        label={
          <>
            <SlidersHorizontal size={16} />
            {t("meCore.keys.configure")}
          </>
        }
        triggerClassName={CONFIG_BTN}
        widthClassName="w-96"
        testId="me-key-config"
      >
        {() => (
          <div className="flex flex-col">
            {keys && keys.length === 0 ? (
              <p className={`px-2 py-2 ${ME_HINT}`}>{t("meCore.keys.empty")}</p>
            ) : null}
            {keys?.map((key, index) => {
              const { slot, ref } = keyLabel(key);
              const name = slot ? t("meCore.keys.label", { n: index + 1 }) : ref;
              const dot = key.enabled ? ME_PROVIDER_STATUS_DOT[key.status] : undefined;
              const failed = key.status === ME_RESOURCE_STATUS.ERROR && key.last_error?.message;
              return (
                <div key={ref} data-testid="me-key-row">
                  <div className={ROW}>
                    <button
                      type="button"
                      className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded text-fg hover:bg-chat-inset"
                      aria-label={t("meCore.cfg.manage.enable", { name })}
                      aria-pressed={key.enabled}
                      disabled={busy}
                      onClick={() => toggle(key)}
                    >
                      {key.enabled ? <Check size={16} /> : null}
                    </button>
                    <span
                      className={`min-w-0 flex-1 truncate text-body ${key.enabled ? "text-fg" : "text-fg-subtle"}`}
                    >
                      {name}
                    </span>
                    {dot ? (
                      <MeStatusDot tone={dot}>
                        {t(`meCore.provider.status.${key.status}`)}
                      </MeStatusDot>
                    ) : null}
                    {confirmRef === ref ? (
                      <>
                        <button
                          type="button"
                          className={`${ME_TEXT_BTN} px-1`}
                          onClick={() => setConfirmRef(null)}
                        >
                          {t("meCore.form.cancel")}
                        </button>
                        <button
                          type="button"
                          className={`${ME_TEXT_BTN_DANGER} px-1`}
                          disabled={busy}
                          autoFocus
                          onClick={() =>
                            void run(
                              null,
                              async () => (await removeMeProviderKey(providerId, ref), null),
                            )
                          }
                        >
                          {t("meCore.keys.deleteConfirm")}
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          type="button"
                          className={`${ME_TEXT_BTN} px-1 ${REVEAL}`}
                          disabled={busy}
                          onClick={() => toggle(key)}
                        >
                          {t(key.enabled ? "meCore.provider.disable" : "meCore.provider.enable")}
                        </button>
                        <button
                          type="button"
                          className={`${ME_ICON_BTN_SM} ${REVEAL}`}
                          aria-label={`${t("meCore.provider.delete")} ${name}`}
                          title={t("meCore.provider.delete")}
                          disabled={busy}
                          onClick={() => setConfirmRef(ref)}
                        >
                          <Trash2 size={16} />
                        </button>
                      </>
                    )}
                  </div>
                  {note?.ref === ref ? (
                    noteFor(ref)
                  ) : failed ? (
                    <div className="px-2 pb-1">
                      <MeStatusDot tone={ME_DOT_TONE.ERROR}>{key.last_error?.message}</MeStatusDot>
                    </div>
                  ) : null}
                </div>
              );
            })}
            {adding ? (
              <div className="flex items-center gap-2 px-1 pt-1">
                <SecretInput
                  className={ME_INPUT}
                  autoComplete="off"
                  autoFocus
                  placeholder={t("meCore.form.keyHint")}
                  value={secret}
                  onChange={(event) => setSecret(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && !event.nativeEvent.isComposing && secret.trim())
                      add();
                  }}
                  data-testid="me-key-pool-input"
                />
                <button
                  type="button"
                  className={ME_BTN_PRIMARY}
                  disabled={busy || !secret.trim()}
                  onClick={add}
                >
                  {t("meCore.keys.add")}
                </button>
              </div>
            ) : (
              <button
                type="button"
                className={`${ROW} text-body text-fg-secondary hover:text-fg`}
                onClick={() => setAdding(true)}
                data-testid="me-key-add"
              >
                <Plus size={16} />
                {t("meCore.keys.addKey")}
              </button>
            )}
            {noteFor(null)}
          </div>
        )}
      </MeAnchoredPanel>
    </span>
  );
}
