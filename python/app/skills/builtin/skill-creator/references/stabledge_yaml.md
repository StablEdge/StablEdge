# stabledge.yaml fields (full example + rules)

`agents/stabledge.yaml` sits next to `agents/openai.yaml` and tells StablEdge how to show the skill in its skill list and skill cards: display name, short description, icon, and default prompt, with per-language overrides. Like `openai.yaml` it is read by the app, not by the agent.

## Full example

```yaml
interface:
  display_name: "Skill Creator"
  short_description: "Create or update a skill"
  icon: "assets/icon.svg"
  icon_dark: "assets/icon-dark.svg"
  default_prompt: "Use $skill-creator to scaffold a new skill for this repository."
i18n:
  zh-CN:
    display_name: "技能创作"
    short_description: "创建或更新技能"
    icon: "assets/icon-zh.svg"
  en:
    display_name: "Skill Creator"
    short_description: "Create or update a skill"
```

## Fields

- `interface.display_name`: Name shown in StablEdge skill lists and cards (max 80 chars).
- `interface.short_description`: One-line blurb shown under the name (max 64 chars).
- `interface.icon`: Icon path relative to the skill directory. Only `.svg` and `.png` inside the skill directory are accepted, up to 128 KB. SVG is sanitized before display (scripts, event handlers, external links are stripped).
- `interface.icon_dark`: Optional icon for dark theme; same rules as `icon`.
- `interface.default_prompt`: Optional example prompt; mention the skill as `$skill-name`.
- `i18n.<language-tag>`: Per-language overrides of `display_name`, `short_description`, and `icon`. Keys are BCP 47 tags such as `zh-CN`, `zh-TW`, `ja`, `en`.

## How StablEdge picks a value

Each field is resolved independently, first match wins:

1. The `i18n` entry for the current UI language: exact tag first (`zh-TW`), then the language prefix (`zh`).
2. `interface`.
3. `agents/openai.yaml`.
4. `SKILL.md` frontmatter `name` / `description`.

A missing or malformed `stabledge.yaml` only logs a warning and falls back; it never blocks installing or loading the skill.

## Writing rules

- Quote all string values; keep keys unquoted.
- Write the localized entry in the current system language, unless the user asked for a specific language in the prompt — then use the user's language.
- Always include an `en` entry. `interface` holds the English values as the language-neutral fallback.
- Generate deterministically with `scripts/generate_stabledge_yaml.py` (or `scripts/init_skill.py`, which writes it by default):

```bash
scripts/generate_stabledge_yaml.py <path/to/skill-folder> --locale zh-CN \
  --localized display_name="技能创作" --localized short_description="创建或更新技能" \
  --en display_name="Skill Creator" --en short_description="Create or update a skill" \
  --interface default_prompt="Use \$skill-creator to scaffold a new skill."
```

- Omit `--locale` to use the system language. When the system language is English, only the `en` entry is written.
- Only add icons when the user provides them or the skill already ships one under `assets/`.
