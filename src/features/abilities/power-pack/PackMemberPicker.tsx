import { useMemo, useState } from "react";
import { Check } from "../../../shared/ui/icons";
import { useTranslation } from "react-i18next";
import type { PowerPackMember } from "../../../platform/powerPack";
import { FIELD_TEXT_INPUT_CLASS } from "../../../shared/ui/fieldControlStyles";
import { PACK_I18N, PACK_I18N_KIND, PACK_MEMBER_LIMIT } from "../../chat/power-pack/constants";
import { PACK_CANDIDATE_KIND_ORDER, packMemberKey, type PackCandidate } from "./packCandidates";

const CHECK_ICON_SIZE = 12;
const LIST_CLASS = "max-h-72 space-y-3 overflow-y-auto rounded-lg border border-line p-2";
const GROUP_TITLE_CLASS = "px-1 text-micro font-medium text-fg-subtle";
const ROW_CLASS =
  "flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left transition-colors hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-50";
const BOX_CLASS =
  "mt-0.5 inline-flex size-3.5 shrink-0 items-center justify-center rounded border border-line-strong";
const BOX_ON_CLASS = `${BOX_CLASS} border-brand bg-brand text-on-accent`;
const MISSING_TAG_CLASS = "ml-1 text-micro text-warning";

export interface PackMemberPickerProps {
  members: PowerPackMember[];
  candidates: PackCandidate[];
  loading: boolean;
  onChange: (members: PowerPackMember[]) => void;
}

interface PickerRow {
  member: PowerPackMember;
  description: string;
  /** 包里有、本机候选里没有（没装或已卸载）。 */
  missing: boolean;
}

function matches(row: PickerRow, query: string): boolean {
  if (!query) return true;
  const q = query.toLowerCase();
  return [row.member.title, row.member.target, row.description].some((text) =>
    (text ?? "").toLowerCase().includes(q),
  );
}

/**
 * 功力包成员勾选：按种类分组，搜索过滤；已选满 {@link PACK_MEMBER_LIMIT} 项时未选的变灰。
 * 包里已有、本机却找不到的成员照样列出（标「本机没有」），可以取消勾选把它移出包。
 */
export function PackMemberPicker({
  members,
  candidates,
  loading,
  onChange,
}: PackMemberPickerProps) {
  const { t } = useTranslation("skills");
  const [query, setQuery] = useState("");
  const selected = useMemo(() => new Set(members.map(packMemberKey)), [members]);
  const full = members.length >= PACK_MEMBER_LIMIT;

  const rows = useMemo(() => {
    const byKey = new Map<string, PickerRow>();
    for (const candidate of candidates) {
      const { kind, target, title, description } = candidate;
      byKey.set(packMemberKey(candidate), {
        member: { kind, target, title, installHint: null },
        description,
        missing: false,
      });
    }
    for (const member of members) {
      const key = packMemberKey(member);
      const known = byKey.get(key);
      if (known) known.member = member;
      else byKey.set(key, { member, description: "", missing: !loading });
    }
    return Array.from(byKey.values());
  }, [candidates, members, loading]);

  const toggle = (row: PickerRow) => {
    const key = packMemberKey(row.member);
    if (selected.has(key)) onChange(members.filter((member) => packMemberKey(member) !== key));
    else if (!full) onChange([...members, row.member]);
  };

  const q = query.trim();
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between text-caption text-fg-muted">
        <span>{t(`${PACK_I18N}edit.members`)}</span>
        <span className={full ? "text-warning" : undefined}>
          {t(`${PACK_I18N}edit.count`, { count: members.length, max: PACK_MEMBER_LIMIT })}
        </span>
      </div>
      <input
        value={query}
        placeholder={t(`${PACK_I18N}edit.search`)}
        onChange={(event) => setQuery(event.target.value)}
        className={FIELD_TEXT_INPUT_CLASS}
      />
      <div className={LIST_CLASS} role="listbox" aria-multiselectable>
        {loading && rows.length === 0 && (
          <p className="px-1 text-caption text-fg-subtle">{t(`${PACK_I18N}edit.loading`)}</p>
        )}
        {PACK_CANDIDATE_KIND_ORDER.map((kind) => {
          const group = rows.filter((row) => row.member.kind === kind && matches(row, q));
          if (group.length === 0) return null;
          return (
            <div key={kind} className="space-y-0.5">
              <p className={GROUP_TITLE_CLASS}>{t(`${PACK_I18N_KIND}${kind}`)}</p>
              {group.map((row) => {
                const key = packMemberKey(row.member);
                const on = selected.has(key);
                return (
                  <button
                    key={key}
                    type="button"
                    role="option"
                    aria-selected={on}
                    disabled={!on && full}
                    onClick={() => toggle(row)}
                    className={ROW_CLASS}
                  >
                    <span className={on ? BOX_ON_CLASS : BOX_CLASS} aria-hidden>
                      {on && <Check size={CHECK_ICON_SIZE} />}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-caption text-fg">
                        {row.member.title || row.member.target}
                        {row.missing && (
                          <span className={MISSING_TAG_CLASS}>
                            {t(`${PACK_I18N}member.missing`)}
                          </span>
                        )}
                      </span>
                      {row.description && (
                        <span className="block truncate text-micro text-fg-subtle">
                          {row.description}
                        </span>
                      )}
                    </span>
                  </button>
                );
              })}
            </div>
          );
        })}
      </div>
    </div>
  );
}
