import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { NotifyTopic } from "../../../../generated/commands";
import { BUILD_CAPS } from "../../../../platform/buildFlavor";
import { openOsNotificationSettings } from "../../../../platform/notification";
import { InlineAlert } from "../../../../shared/ui/InlineAlert";
import { PRINCIPAL_KIND } from "../../../../stores/authPrincipal";
import { useAuthStore } from "../../../../stores/authStore";
import {
  setNotifyPreview,
  setNotifySwitch,
  stricterPreview,
  topicPrefKey,
  useNotifyPreview,
  useNotifySwitch,
} from "../../../os-notify/notifyPrefs";
import { useNotifyPolicyStore } from "../../../os-notify/notifyPolicyStore";
import {
  NOTIFY_PREF_KEY,
  NOTIFY_PREVIEW_ORDER,
  NOTIFY_TOPIC,
  NOTIFY_TOPIC_ORDER,
  type NotifyPreviewLevel,
} from "../../../os-notify/osNotifyConstants";
import {
  SettingsActionButton,
  SettingsControlRow,
  SettingsSection,
  SettingsSelectRow,
  SettingsTabLayout,
  SettingsToggleRow,
} from "../../ui/SettingsRows";
import { NotifyDndSection } from "./NotifyDndSection";

/** 「消息」的说明按身份分：个人身份没有同事，不写「同事」。 */
const MESSAGE_DESC_KEY = {
  personal: "osNotify.topic.message.descPersonal",
  team: "osNotify.topic.message.desc",
} as const;

function topicDescKey(topic: NotifyTopic, personal: boolean): string {
  if (topic !== NOTIFY_TOPIC.MESSAGE) return `osNotify.topic.${topic}.desc`;
  return personal ? MESSAGE_DESC_KEY.personal : MESSAGE_DESC_KEY.team;
}

function TopicRow({ topic, disabled }: { topic: NotifyTopic; disabled: boolean }) {
  const { t } = useTranslation("settings");
  // 没有 UB 服务的形态（Me）本来就没有同事，不看身份。
  const personal = useAuthStore(
    (s) => !BUILD_CAPS.UB_SERVICES || s.principalKind === PRINCIPAL_KIND.PERSONAL,
  );
  const key = topicPrefKey(topic);
  const on = useNotifySwitch(key);
  const warnOff = topic === NOTIFY_TOPIC.ACTION && !on;
  return (
    <SettingsToggleRow
      title={t(`osNotify.topic.${topic}.title`)}
      description={
        warnOff ? t("osNotify.topic.action.offWarning") : t(topicDescKey(topic, personal))
      }
      checked={on}
      disabled={disabled}
      onChange={(next) => setNotifySwitch(key, next)}
    />
  );
}

function PreviewRow({ disabled }: { disabled: boolean }) {
  const { t } = useTranslation("settings");
  const user = useNotifyPreview();
  const cap = useNotifyPolicyStore((s) => s.previewMax);
  const effective = stricterPreview(user, cap);
  const locked = cap !== null;
  return (
    <SettingsSelectRow<NotifyPreviewLevel>
      title={t("osNotify.preview.title")}
      description={locked ? t("osNotify.preview.locked") : undefined}
      value={effective}
      options={NOTIFY_PREVIEW_ORDER.map((level) => ({
        value: level,
        label: t(`osNotify.preview.${level}`),
      }))}
      disabled={disabled || locked}
      onChange={setNotifyPreview}
    />
  );
}

function OsSettingsRow() {
  const { t } = useTranslation("settings");
  const [fallback, setFallback] = useState(false);
  const open = () => {
    void openOsNotificationSettings().then((opened) => setFallback(!opened));
  };
  return (
    <>
      <SettingsControlRow
        title={t("osNotify.osSettings.title")}
        description={t("osNotify.osSettings.desc")}
      >
        <SettingsActionButton onClick={open}>{t("osNotify.osSettings.open")}</SettingsActionButton>
      </SettingsControlRow>
      {fallback ? (
        <InlineAlert tone="info" role="status">
          {t("osNotify.osSettings.fallback")}
        </InlineAlert>
      ) : null}
    </>
  );
}

/**
 * 通用 › 通知（0.4.6 系统通知方案第 5～8 节）：总开关、按主题的开关、逾期每日提醒、通知里显示多少、
 * 提示音、免打扰、系统通知设置入口。都写 UI 偏好，宿主（图形版和终端版）统一判断，改了最多 5 秒后生效。
 *
 * 方案写的是在「通用」里加一节；这一页的行数比一节多，单独成页（报维护者）。
 */
export function NotifySettingsPage() {
  const { t } = useTranslation("settings");
  const enabled = useNotifySwitch(NOTIFY_PREF_KEY.ENABLED);
  const todoOn = useNotifySwitch(topicPrefKey(NOTIFY_TOPIC.TODO));
  const overdueOn = useNotifySwitch(NOTIFY_PREF_KEY.OVERDUE_DIGEST);
  const soundOn = useNotifySwitch(NOTIFY_PREF_KEY.SOUND);
  const off = !enabled;

  return (
    <SettingsTabLayout>
      <SettingsSection>
        <SettingsToggleRow
          title={t("osNotify.enabled.title")}
          description={t("osNotify.enabled.desc")}
          checked={enabled}
          onChange={(next) => setNotifySwitch(NOTIFY_PREF_KEY.ENABLED, next)}
        />
      </SettingsSection>
      <SettingsSection title={t("osNotify.topics.title")}>
        {NOTIFY_TOPIC_ORDER.map((topic) => (
          <TopicRow key={topic} topic={topic} disabled={off} />
        ))}
        <SettingsToggleRow
          title={t("osNotify.overdueDigest.title")}
          description={t("osNotify.overdueDigest.desc")}
          checked={overdueOn}
          disabled={off || !todoOn}
          onChange={(next) => setNotifySwitch(NOTIFY_PREF_KEY.OVERDUE_DIGEST, next)}
        />
      </SettingsSection>
      <SettingsSection title={t("osNotify.content.title")}>
        <PreviewRow disabled={off} />
        <SettingsToggleRow
          title={t("osNotify.sound.title")}
          checked={soundOn}
          disabled={off}
          onChange={(next) => setNotifySwitch(NOTIFY_PREF_KEY.SOUND, next)}
        />
      </SettingsSection>
      <NotifyDndSection disabled={off} />
      <SettingsSection>
        <OsSettingsRow />
      </SettingsSection>
    </SettingsTabLayout>
  );
}
