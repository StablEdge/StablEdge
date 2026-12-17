/**
 * §4.6「没有身份」引导：启用版本管理时本机没有 Git 提交身份，让用户填写姓名和邮箱，
 * 并选择只写入当前仓库（默认）还是写入全局。不写占位身份，也可以取消、以后再启用。
 */
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { GitIdentityScope } from "../../generated/commands";
import { AppModal, AppModalBody, AppModalFooter, AppModalHeader } from "../../shared/ui/AppModal";
import { FIELD_TEXT_INPUT_CLASS } from "../../shared/ui/fieldControlStyles";
import { InlineAlert } from "../../shared/ui/InlineAlert";
import { rootKey } from "./gitActionsNotice";
import { useRepoInitStore } from "./repoInitStore";

const BTN = "rounded-lg px-3 py-1.5 text-body transition-colors disabled:opacity-50";
const BTN_GHOST = `${BTN} text-fg-muted hover:bg-surface-hover hover:text-fg`;
const BTN_PRIMARY = `${BTN} bg-brand font-medium text-on-accent hover:bg-brand-hover`;

export function GitIdentityDialog() {
  const prompt = useRepoInitStore((s) => s.identityPrompt);
  if (!prompt) return null;
  return <IdentityForm key={prompt.root} root={prompt.root} invalid={prompt.invalid} />;
}

function IdentityForm({ root, invalid }: { root: string; invalid: boolean }) {
  const { t } = useTranslation("workspace");
  const busy = useRepoInitStore((s) => s.busyKey === rootKey(root));
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [scope, setScope] = useState<GitIdentityScope>("local");
  const store = useRepoInitStore.getState;
  const canSubmit = !busy && name.trim().length > 0 && email.trim().includes("@");
  const submit = () => {
    if (canSubmit) void store().enable(root, { name: name.trim(), email: email.trim(), scope });
  };

  return (
    <AppModal variant="compact" onClose={() => store().dismissIdentity()}>
      <AppModalHeader
        title={t("gitActions.identity.title")}
        description={t("gitActions.identity.description")}
      />
      <AppModalBody className="space-y-3">
        <label className="block space-y-1">
          <span className="text-caption text-fg-subtle">{t("gitActions.identity.name")}</span>
          <input
            data-testid="git-identity-name"
            value={name}
            autoFocus
            onChange={(e) => setName(e.target.value)}
            className={FIELD_TEXT_INPUT_CLASS}
          />
        </label>
        <label className="block space-y-1">
          <span className="text-caption text-fg-subtle">{t("gitActions.identity.email")}</span>
          <input
            data-testid="git-identity-email"
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") submit();
            }}
            className={FIELD_TEXT_INPUT_CLASS}
          />
        </label>
        <fieldset className="space-y-1 text-caption text-fg-secondary">
          {(["local", "global"] as const).map((value) => (
            <label key={value} className="flex items-center gap-2">
              <input
                type="radio"
                name="git-identity-scope"
                data-testid={`git-identity-scope-${value}`}
                checked={scope === value}
                onChange={() => setScope(value)}
              />
              {t(`gitActions.identity.scope.${value}`)}
            </label>
          ))}
        </fieldset>
        {invalid ? (
          <InlineAlert tone="danger">{t("gitActions.identity.invalid")}</InlineAlert>
        ) : null}
      </AppModalBody>
      <AppModalFooter>
        <button type="button" className={BTN_GHOST} onClick={() => store().dismissIdentity()}>
          {t("gitActions.cancel")}
        </button>
        <button
          type="button"
          className={BTN_PRIMARY}
          data-testid="git-identity-submit"
          disabled={!canSubmit}
          onClick={submit}
        >
          {t("gitActions.identity.submit")}
        </button>
      </AppModalFooter>
    </AppModal>
  );
}
