#!/usr/bin/env python3
"""
StablEdge YAML Generator - Creates agents/stabledge.yaml for a skill folder.

agents/stabledge.yaml declares how the skill is shown inside StablEdge (display name,
short description, icon, default prompt) with per-language overrides. It is optional on
the loading side: a missing or malformed file never blocks install or loading.

Usage:
    generate_stabledge_yaml.py <skill_dir> [--name <skill_name>] [--locale <tag>]
        [--localized key=value] [--en key=value] [--interface key=value]

    --locale       Language of the --localized values. Defaults to the system UI language.
    --localized    Field for the --locale entry (display_name / short_description / icon).
    --en           Field for the `en` entry; display_name / short_description default
                   to values derived from the skill name.
    --interface    Extra language-neutral fields (default_prompt / icon / icon_dark).
"""

import argparse
import locale as std_locale
import re
import sys
from pathlib import Path

from generate_openai_yaml import (
    format_display_name,
    generate_short_description,
    read_frontmatter_name,
    write_openai_yaml,
    yaml_quote,
)

OUTPUT_DIR = "agents"
OUTPUT_NAME = "stabledge.yaml"
EN_LOCALE = "en"
FALLBACK_LOCALE = EN_LOCALE
LOCALIZED_KEYS = ("display_name", "short_description", "icon")
INTERFACE_KEYS = ("display_name", "short_description", "icon", "icon_dark", "default_prompt")
MAX_DISPLAY_NAME_CHARS = 80
MAX_SHORT_DESCRIPTION_CHARS = 64
LOCALE_RE = re.compile(r"^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$")
ENCODING_SUFFIX_RE = re.compile(r"[.@].*$")
INDENT = "  "
# init_skill.py --interface keys reused in stabledge.yaml: language-neutral ones go to
# `interface`, the English UI ones seed the `en` entry.
STABLEDGE_SHARED_KEYS = {"default_prompt"}
STABLEDGE_EN_KEYS = {"display_name", "short_description"}


def normalize_locale_tag(raw):
    """'zh_CN.UTF-8' -> 'zh-CN'; returns '' when the value is not a language tag."""
    text = ENCODING_SUFFIX_RE.sub("", (raw or "").strip()).replace("_", "-")
    if not LOCALE_RE.fullmatch(text):
        return ""
    parts = text.split("-")
    head = [parts[0].lower()]
    tail = [part.upper() if len(part) == 2 else part for part in parts[1:]]
    return "-".join(head + tail)


def _windows_ui_locale():
    try:
        import ctypes

        buffer = ctypes.create_unicode_buffer(85)
        if ctypes.windll.kernel32.GetUserDefaultLocaleName(buffer, len(buffer)):
            return buffer.value
    except (AttributeError, OSError):
        return ""
    return ""


def detect_system_locale():
    """Best-effort system UI language as a BCP 47 tag; falls back to 'en'."""
    candidates = []
    if sys.platform == "win32":
        candidates.append(_windows_ui_locale())
    try:
        candidates.append(std_locale.getlocale()[0] or "")
    except ValueError:
        pass
    for candidate in candidates:
        tag = normalize_locale_tag(candidate)
        if tag:
            return tag
    return FALLBACK_LOCALE


def parse_pairs(raw_items, allowed, flag):
    values = {}
    for item in raw_items:
        if "=" not in item:
            print(f"[ERROR] Invalid {flag} value '{item}'. Use key=value.")
            return None
        key, value = (part.strip() for part in item.split("=", 1))
        if key not in allowed:
            print(f"[ERROR] Unknown {flag} field '{key}'. Allowed: {', '.join(allowed)}")
            return None
        if value:
            values[key] = value
    return values


def validate_fields(fields, where):
    name = fields.get("display_name", "")
    if len(name) > MAX_DISPLAY_NAME_CHARS:
        print(f"[ERROR] {where}.display_name must be at most {MAX_DISPLAY_NAME_CHARS} characters.")
        return False
    description = fields.get("short_description", "")
    if len(description) > MAX_SHORT_DESCRIPTION_CHARS:
        print(f"[ERROR] {where}.short_description must be at most {MAX_SHORT_DESCRIPTION_CHARS} characters.")
        return False
    return True


def _block(fields, keys, depth):
    pad = INDENT * depth
    return [f"{pad}{key}: {yaml_quote(fields[key])}" for key in keys if fields.get(key)]


def render_stabledge_yaml(interface, entries):
    lines = ["interface:", *_block(interface, INTERFACE_KEYS, 1)]
    if entries:
        lines.append("i18n:")
        for tag, fields in entries.items():
            lines.append(f"{INDENT}{tag}:")
            lines.extend(_block(fields, LOCALIZED_KEYS, 2))
    return "\n".join(lines) + "\n"


def write_stabledge_yaml(skill_dir, skill_name, *, locale=None, localized=(), en=(), interface=()):
    localized_fields = parse_pairs(localized, LOCALIZED_KEYS, "--localized")
    en_fields = parse_pairs(en, LOCALIZED_KEYS, "--en")
    extra = parse_pairs(interface, INTERFACE_KEYS, "--interface")
    if localized_fields is None or en_fields is None or extra is None:
        return None

    tag = normalize_locale_tag(locale) if locale else detect_system_locale()
    if not tag:
        print(f"[ERROR] Invalid --locale '{locale}'. Use a language tag such as zh-CN or en.")
        return None

    is_english = tag.split("-")[0] == EN_LOCALE
    if is_english:
        en_fields = {**localized_fields, **en_fields}
    en_fields.setdefault("display_name", format_display_name(skill_name))
    en_fields.setdefault("short_description", generate_short_description(en_fields["display_name"]))
    # `interface` is the language-neutral fallback shown when no i18n entry matches,
    # so it carries the English values.
    base = {**en_fields, **extra}

    entries = {}
    if not is_english:
        if localized_fields:
            entries[tag] = localized_fields
        else:
            print(f"[WARN] No --localized values for '{tag}'; only the en entry was written.")
    entries[EN_LOCALE] = en_fields

    if not all(validate_fields(fields, f"i18n.{key}") for key, fields in entries.items()):
        return None
    if not validate_fields(base, "interface"):
        return None

    agents_dir = Path(skill_dir) / OUTPUT_DIR
    agents_dir.mkdir(parents=True, exist_ok=True)
    output_path = agents_dir / OUTPUT_NAME
    output_path.write_text(render_stabledge_yaml(base, entries), encoding="utf-8")
    print(f"[OK] Created {OUTPUT_DIR}/{OUTPUT_NAME} (locale: {tag})")
    return output_path


def _overrides_with_keys(interface_overrides, keys):
    return [item for item in interface_overrides if item.split("=", 1)[0].strip() in keys]


def stabledge_interface(interface_overrides):
    """Language-neutral openai.yaml values reused in agents/stabledge.yaml."""
    return _overrides_with_keys(interface_overrides, STABLEDGE_SHARED_KEYS)


def stabledge_en_defaults(interface_overrides):
    """openai.yaml is English UI metadata: reuse it for the stabledge.yaml `en` entry."""
    return _overrides_with_keys(interface_overrides, STABLEDGE_EN_KEYS)


def add_stabledge_arguments(parser):
    """Register init_skill.py's --locale / --localized / --en flags."""
    parser.add_argument("--locale", help="Language of --localized values for agents/stabledge.yaml")
    parser.add_argument(
        "--localized",
        action="append",
        default=[],
        help="agents/stabledge.yaml field in --locale language, key=value (repeatable)",
    )
    parser.add_argument(
        "--en",
        action="append",
        default=[],
        help="agents/stabledge.yaml English field, key=value (repeatable)",
    )


def stabledge_options_from_args(args):
    """kwargs for write_stabledge_yaml built from init_skill.py's parsed arguments."""
    return {
        "locale": args.locale,
        "localized": args.localized,
        "en": stabledge_en_defaults(args.interface) + args.en,
    }


def write_agent_metadata(skill_dir, skill_name, interface_overrides, stabledge_options=None):
    """init_skill.py step: write agents/openai.yaml, then agents/stabledge.yaml.

    Returns the stabledge.yaml path, or None after printing the error.
    """
    try:
        result = write_openai_yaml(skill_dir, skill_name, interface_overrides)
        if not result:
            return None
    except Exception as e:
        print(f"[ERROR] Error creating agents/openai.yaml: {e}")
        return None

    try:
        return write_stabledge_yaml(
            skill_dir,
            skill_name,
            interface=stabledge_interface(interface_overrides),
            **(stabledge_options or {}),
        )
    except Exception as e:
        print(f"[ERROR] Error creating agents/stabledge.yaml: {e}")
        return None


def main():
    parser = argparse.ArgumentParser(description="Create agents/stabledge.yaml for a skill directory.")
    parser.add_argument("skill_dir", help="Path to the skill directory")
    parser.add_argument("--name", help="Skill name override (defaults to SKILL.md frontmatter)")
    parser.add_argument("--locale", help="Language of --localized values (defaults to system language)")
    for flag in ("--localized", "--en", "--interface"):
        parser.add_argument(flag, action="append", default=[], help="key=value (repeatable)")
    args = parser.parse_args()

    skill_dir = Path(args.skill_dir).resolve()
    if not skill_dir.is_dir():
        print(f"[ERROR] Skill directory not found: {skill_dir}")
        sys.exit(1)
    skill_name = args.name or read_frontmatter_name(skill_dir)
    if not skill_name:
        sys.exit(1)
    result = write_stabledge_yaml(
        skill_dir,
        skill_name,
        locale=args.locale,
        localized=args.localized,
        en=args.en,
        interface=args.interface,
    )
    sys.exit(0 if result else 1)


if __name__ == "__main__":
    main()
