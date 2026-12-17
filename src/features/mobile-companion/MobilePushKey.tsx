import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { BellRing, Loader2, Trash2, Upload } from "../../shared/ui/icons";
import {
  getMobilePushKeyStatus,
  importMobilePushKey,
  removeMobilePushKey,
  testMobilePush,
} from "../../api/mobile";
import type { MobilePushKeyStatus } from "../../generated/commands";
import { pickFilePath } from "../../platform/dialog";
import { logger } from "../../platform/log";
import { ChannelErrorNotice } from "../remote-control/ChannelErrorNotice";
import { RemoteControlConfirm } from "../remote-control/RemoteControlConfirm";
import { channelFailureOf, type ChannelFailure } from "../remote-control/channelErrorHuman";
import {
  CHAT_BUTTON_SOFT_CLASS,
  RC_BOX_CLASS,
  RC_INPUT_CLASS,
} from "../remote-control/remoteControlStyles";

/** Apple 开发者账号的 Team ID（手机 App 的签名团队），可改。 */
const DEFAULT_TEAM_ID = "KS7U8CQZ5A";
/** Key ID 通常就在文件名里：AuthKey_XXXXXXXXXX.p8。 */
const KEY_ID_IN_NAME = /AuthKey_([A-Za-z0-9]{10})\.p8$/;

const BUTTON = CHAT_BUTTON_SOFT_CLASS;

/**
 * 远端控制 › 手机 › 推送密钥（docs/手机随行配对方案.md §6.8）：导入 APNs 的 .p8，
 * 手机不在线时由桌面直接发系统通知。密钥进钥匙串，原文件导入后不再读。
 *
 * 0.4.5 起不在 UI 渲染（Q382）：iOS 推送改走中转，宿主直连 APNs 兜底仍保留，0.4.6 评估删除。
 */
export function MobilePushKey({ refreshKey }: { refreshKey: unknown }) {
  const { t } = useTranslation("kb");
  const [status, setStatus] = useState<MobilePushKeyStatus | null>(null);
  const [keyId, setKeyId] = useState("");
  const [teamId, setTeamId] = useState(DEFAULT_TEAM_ID);
  const [busy, setBusy] = useState(false);
  // 报错走 channelErrorHuman（M10）。
  const [error, setError] = useState<ChannelFailure | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);

  const refresh = useCallback(() => {
    getMobilePushKeyStatus()
      .then(setStatus)
      .catch((reason) => logger.warn("[mobile] push key status failed", reason));
  }, []);

  useEffect(refresh, [refresh, refreshKey]);

  const run = (action: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    action()
      .catch((reason) => setError(channelFailureOf(reason)))
      .finally(() => setBusy(false));
  };

  const importKey = () =>
    run(async () => {
      const path = await pickFilePath({
        title: t("channel.mobile.push.pick"),
        filters: [{ name: "APNs key", extensions: ["p8"] }],
      });
      if (!path) return;
      const id = keyId.trim() || KEY_ID_IN_NAME.exec(path)?.[1] || "";
      setStatus(await importMobilePushKey(path, id, teamId.trim()));
      setKeyId("");
    });

  const sendTest = () =>
    run(async () => {
      const results = await testMobilePush(
        t("channel.mobile.push.testTitle"),
        t("channel.mobile.push.testBody"),
      );
      const failed = results.filter((item) => !item.ok);
      const reasons = [...new Set(failed.map((item) => item.reason).filter(Boolean))].join(", ");
      setNotice(
        t("channel.mobile.push.testResult", {
          ok: results.length - failed.length,
          failed: failed.length,
          reason: reasons ? ` (${reasons})` : "",
        }),
      );
      refresh();
    });

  const relayDevices = status?.relay_device_ids.length ?? 0;
  const tokens = (status?.device_ids.length ?? 0) + relayDevices;
  const testButton = (
    <button type="button" disabled={busy || tokens === 0} onClick={sendTest} className={BUTTON}>
      {busy ? <Loader2 size={14} className="animate-spin" /> : <BellRing size={14} />}
      {t("channel.mobile.push.test")}
    </button>
  );

  return (
    <section>
      <h3 className="mb-2 text-body font-semibold text-fg">{t("channel.mobile.push.title")}</h3>
      <div className={RC_BOX_CLASS}>
        <p className="text-caption leading-relaxed text-fg-muted">
          {t("channel.mobile.push.hint")}
        </p>
        {status?.configured ? (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
            <span className="text-caption text-fg">
              {t("channel.mobile.push.configured", { keyId: status.key_id ?? "" })}
              <span className="ml-2 text-fg-muted">
                {t("channel.mobile.push.devices", { count: tokens })}
              </span>
            </span>
            <span className="flex gap-2">
              {testButton}
              <button
                type="button"
                disabled={busy}
                onClick={() => setConfirmRemove(true)}
                className={BUTTON}
              >
                <Trash2 size={14} />
                {t("channel.mobile.push.remove")}
              </button>
            </span>
          </div>
        ) : (
          <div className="mt-3 flex flex-wrap items-end gap-3">
            <label className="flex flex-col gap-1 text-caption text-fg-muted">
              {t("channel.mobile.push.keyId")}
              <input
                value={keyId}
                onChange={(event) => setKeyId(event.target.value)}
                placeholder="AB12CD34EF"
                maxLength={10}
                className={`${RC_INPUT_CLASS} !w-36 font-mono`}
              />
            </label>
            <label className="flex flex-col gap-1 text-caption text-fg-muted">
              {t("channel.mobile.push.teamId")}
              <input
                value={teamId}
                onChange={(event) => setTeamId(event.target.value)}
                maxLength={10}
                className={`${RC_INPUT_CLASS} !w-36 font-mono`}
              />
            </label>
            <button type="button" disabled={busy || !status} onClick={importKey} className={BUTTON}>
              {busy ? <Loader2 size={14} className="animate-spin" /> : <Upload size={14} />}
              {t("channel.mobile.push.pick")}
            </button>
            {/* 交过中转句柄的手机不需要 .p8 也能测试。 */}
            {relayDevices > 0 && testButton}
          </div>
        )}
        {notice && <p className="mt-2 text-caption text-fg-muted">{notice}</p>}
        {error && <ChannelErrorNotice failure={error} className="mt-3" />}
        {confirmRemove && (
          <RemoteControlConfirm
            danger
            title={t("channel.mobile.push.removeTitle")}
            body={<p>{t("channel.mobile.push.removeBody")}</p>}
            confirmLabel={t("channel.mobile.push.remove")}
            onCancel={() => setConfirmRemove(false)}
            onConfirm={() => {
              setConfirmRemove(false);
              run(async () => setStatus(await removeMobilePushKey()));
            }}
          />
        )}
      </div>
    </section>
  );
}
