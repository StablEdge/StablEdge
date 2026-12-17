"""``subagent_tool`` 的工具描述正文（主 Agent 的 system 前段，改动会触发一次缓存重建）。"""

from __future__ import annotations

from app.tools.delegate_constants import (
    SUBAGENT_INTEGRATION_BRANCH,
    SUBAGENT_MAX_BACKGROUND,
    SUBAGENT_MAX_PARALLEL_CALLS,
    SUBAGENT_SANDBOX_POOL_SIZE,
)


def _workspace_section() -> str:
    """可写子代理的写入方式与分支工作流（方案 §2.4）。"""
    return (
        "[Write mode: workspace] Writable subagents only (operator / builder); default sandbox:\n"
        f"- sandbox: edits on one branch in its own worktree from the host sandbox pool; branches never overwrite each other and can run in parallel in the same turn. Each project has {SUBAGENT_SANDBOX_POOL_SIZE} slots (shared by all chats), "
        "reusing dependencies and build caches; when full it queues (the card shows queued) and starts automatically when a slot frees up. Uncommitted changes in the main workspace are not in the sandbox. "
        "Without branch, the system creates a task-… branch and, when done, returns the branch name, diff --stat and merge hints.\n"
        "- direct: writes the main workspace directly and changes are visible at once; only one at a time per chat, and another dispatch returns direct_busy. Use it only for small things like a one- or two-line config change.\n"
        "- isolated=true is the legacy form and equals sandbox; a read-only subagent given workspace or branch returns workspace_operable_only.\n"
        "In multi-project workspaces, SSH and global chats, sandbox is unavailable; use direct. When a local project is not a git repository, the host runs the same flow with a shadow repository, "
        "and no git files appear in the project directory; then branch_create cannot take base and integration_apply cannot use commit=true (not_a_git_repo).\n"
        "When the execution root is the parent of several repositories, pick one with repo (relative to the execution root). If branch_create or a sandbox run omits it, "
        "a single repository below is used; with several it returns repo_required with candidates. The subagent can write only the chosen repository; the others are read-only. "
        "Each repository has its own integration branch; branch_merge merges into the one in the task branch's repository, so you can run a round in several repositories at once. "
        f'integration_apply, branch_delete and run(branch="{SUBAGENT_INTEGRATION_BRANCH}") need repo when there are several integration branches; '
        "each repository is applied and undone separately (they are not guaranteed to succeed together).\n\n"
        "[Branch workflow] For larger or parallel changes, follow this order:\n"
        '1. branch_create(branch="login-refresh", base?, include_uncommitted?): create a branch; base defaults to the current HEAD. '
        "With uncommitted changes in the main workspace it returns base_dirty; pass include_uncommitted=true to bring them along. A duplicate name returns branch_exists.\n"
        '2. run(name="builder", branch="login-refresh", task=…): the subagent edits on this branch and may commit on its own. '
        "Only one writable subagent per branch at a time (branch_busy); a branch not from this chat returns unknown_branch. The slot is kept after delivery; for rework, run the same branch again.\n"
        '3. Review the returned diff, then branch_merge(branch, strategy="merge"|"squash"): merges into this chat\'s integration branch (merged in the sandbox, without touching the user\'s workspace or branches). '
        f'On conflict it returns conflict_files; dispatch a writable subagent to branch="{SUBAGENT_INTEGRATION_BRANCH}" to resolve them, then merge the next one.\n'
        "4. integration_apply(): writes the integration branch's changes into the workspace without committing; they land in this chat's changes and can be undone as a batch, and the user reviews and commits them. "
        "Overlap with the user's own uncommitted changes returns workspace_conflict; if the user switched branches it returns base_branch_changed, and after asking the user you can pass target_branch_override=true. "
        "commit=true commits directly to the current branch and needs user approval; in unattended runs it does not execute (apply_unattended) and stops at the integration branch.\n"
        "5. Remove unwanted branches with branch_delete; branch_list shows this chat's branches, slots and integration branches. "
        "When queued with many held slots, free slots first by running branch_merge or branch_delete on delivered branches. "
        "Do not git merge these branches yourself in the main workspace.\n\n"
    )


def subagent_tool_description(catalog: str, max_result_chars: int) -> str:
    return (
        "Manage and run subagents in isolated contexts; the main Agent decides on its own whether to delegate. "
        "action defaults to run; list returns only the reusable instances with an instance_id under this main chat, "
        "plus the presets and model tiers. It does not include one-off background subagents (delivered or still running), "
        "chats created by conversation(create), or mesh chats "
        "(for those, rely on the worker conclusions delivered this turn and the conversation tool); "
        "reset clears an instance's memory. Subagents are read-only or writable: "
        "researcher is read-only, can run in parallel in the same turn, and writes its conclusion as a Markdown report; "
        "the result carries only report_path, title, summary and an outline with line numbers. For details, read the report in sections by outline with text_file "
        "(the report is read-only and also shown to the user as an artifact card; without a report the result is marked report_missing and includes the conclusion). "
        "quick has the same tools as researcher but writes no report and returns the conclusion directly; it suits short lookups that finish in a few steps. "
        "operator and builder are writable and run only in Agent chats (in unattended runs they share this turn's permission level with you); "
        "operator suits well-scoped changes and returns the conclusion directly, builder suits larger changes, writes a report, and the user can also discuss with it directly. "
        'By default they edit on sandbox branches and can run in parallel (see below). Only run with workspace="direct" and reset need a stable instance_id.\n\n'
        "[Memory: inherit_context] Optional for both kinds, independent of type; default false, and keep false for almost all tasks:\n"
        "- false: the subagent starts from a blank context and knows only what task says; the context is small. "
        "A direct writable subagent also has instance memory across rounds.\n"
        "- true: the subagent inherits your full conversation as of now, task only says what this branch does, and it uses your model. "
        "A researcher with memory writes no report and returns the conclusion directly. "
        "Its first request reads the main chat's cache and later ones read its own cache, but every round carries the whole main conversation (compacted only at the compaction threshold, like the main chat): "
        "the longer the main chat and the longer it runs, the more it costs compared with a cold start. A writable subagent with memory neither reads nor changes instance memory.\n"
        "- Choose true only when the task depends on background in the main chat that is hard to write into task (e.g. changing code per the plan just discussed, "
        "or checking whether a conclusion matches earlier context).\n"
        "- Must use false: tasks that run many rounds or produce lots of intermediate output, such as scanning or searching a whole codebase, multi-source web research, or a first read of long documents; "
        "tasks whose background fits in a few sentences; when the main chat is already long (every round carries it); when the chat holds sensitive information that should not go to a subagent "
        "(true passes the whole conversation as is, with no way to pick).\n\n"
        f"{_workspace_section()}"
        "[Steer, follow-up and reply] Subagents marked steerable / follow-up in the catalog support:\n"
        "- steer(worker_id, message): adds requirements to a running subagent; it is not interrupted and sees them at its next step. Use it only when the requirements really changed. "
        "Returns not_running once it has finished.\n"
        "- message(worker_id, message): one follow-up round on the same instance after delivery; it keeps its earlier context and report "
        "(a sandbox subagent returns to its original branch), and like run the answer is delivered in the background by default. Returns instance_unavailable if the instance is gone and not_idle if it is still running.\n"
        "- reply(worker_id, question_id, message): answers a question a background subagent asked via ask_main (questions are delivered to you automatically). "
        "By default answer on your own judgment. Optional: when the user really must decide, first reply(worker_id, question_id, hold=true) to extend the wait to 10 minutes after the question, "
        "then ask the user with ask_user and reply with the answer. If it already timed out and continued, the answer is delivered as a steer instead (answer_as_steer); "
        "if it is not waiting, it returns not_waiting.\n"
        "- After a subagent marked user can chat directly (analyst, builder) delivers, the user can follow up directly in its tab, "
        "and next turn you see the latest conclusion in foot's subagent_user_dialog.\n\n"
        "[Overrides and model tier] Optional for run; omitted values use the preset defaults (list returns each preset's defaults and the current model of the three tiers):\n"
        '- deliver="inline"|"document", steerable, dialog, interactive: override delivery, steering, follow-up and user chat individually. '
        "With memory, document is not allowed (deliver_inherit_context) and dialog / interactive cannot be enabled (instance_unavailable); "
        "in unattended runs interactive=true is not allowed (interactive_unattended); these parameters apply only to run (override_run_only).\n"
        '- tier="fast"|"standard"|"deep": model tier. Omit by default: quick uses fast, builder uses deep, the rest use standard. '
        "Override only when the task is clearly simpler or harder than the preset. With memory it uses your model, and passing tier returns tier_inherit_context.\n\n"
        "[When to use subagents]\n"
        "quick: find a definition, look up one config value, confirm one fact.\n"
        "researcher:\n"
        "- Deep web research: multi-source information gathering, searching materials / docs / competitors, when the main chat needs only the conclusion.\n"
        "- Pre-analysis of large context: overview of many files, directory scans, first read of long documents / large codebases.\n"
        "- Searches that tend to produce huge tool results (e.g. recursive directory listings, whole-codebase searches): hand them to a subagent "
        "so the raw output does not flood the main context.\n\n"
        "[Writable subagents: when and limits]\n"
        "- Suits well-bounded file changes, code execution and testing that can be verified independently.\n"
        "- Tools are only read-only tools + text_file + terminal.execute + report_result (builder also has write_report); "
        "no subagent_tool/skill/plugin, no recursive spawning, and no creating, switching or merging branches.\n\n"
        "[Do not use subagents] for single-step reads, simple operations, or tasks whose decisions must stay close to the main context.\n\n"
        "[Limits]\n"
        f"- At most {SUBAGENT_MAX_PARALLEL_CALLS} subagent calls per turn, all in parallel; only one direct writable subagent at a time "
        "(with or without memory), sandbox ones are not limited by this; "
        f"at most {SUBAGENT_MAX_BACKGROUND} background subagents running at once per chat (can be lowered in Settings).\n"
        "- Runs in the background by default (wait=false): the call returns running at once; keep doing work that does not depend on its conclusion, "
        "and the conclusion is delivered automatically. Do not poll or dispatch the same task again. Only wait=true blocks for the conclusion.\n"
        "- Without memory, task must be self-contained (background + goal + expected output); the subagent cannot see the main chat history. "
        "With memory, task only says what this branch does.\n"
        f"- quick / operator results are capped at about {max_result_chars // 1000}k characters; "
        "ask them in the task to return only a structured conclusion (key points + key paths/URLs). researcher / builder details are in the report and not subject to this limit.\n"
        "- Instances (and their memory), reports, sandbox branches and integration branches belong only to this chat; another chat cannot use them, "
        "and the same instance_id there is a new, empty instance. Another chat reading a report file gets SUBAGENT_REPORT_OTHER_THREAD: "
        "when another chat needs it, or before switching chats, save it with save_report(worker_id) (copies it to docs/subagent-reports/<title>.md in the project, "
        "returns relative_path, undoable in this chat's changes; the report card's Save to project does the same), then the other chat reads it as a normal project file; "
        'continue an old branch in the new chat with branch_create(base="stabledge/<short id>/<name>").\n\n'
        f"Available subagents:\n{catalog}\n\n"
        "With wait=true, returns the subagent's structured report."
    )
