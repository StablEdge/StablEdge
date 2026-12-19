"""M7 复现 / 回归：在真实 PTY 里起 `bash --rcfile <集成脚本> -i`，按宿主的启动方式写入
bootstrap，记录每个「命令结束」标记（OSC 633;D;stabledge）出现的时刻。

两种宿主行为：
- legacy：修复前（以及 Windows）——spawn 后立刻往 PTY 写 `cd "<cwd>"\n<命令>\n`；
- fixed ：修复后 macOS / Linux——设 STABLEDGE_TERMINAL_CWD，PTY 只写 `<命令>\n`。

用法：python3 scripts/macos/repro_terminal_done.py [--check] [集成脚本路径]
`--check` 时对 fixed 行为做断言，失败退出码 1（供 pytest 调用）。
只依赖系统 bash（mac 为 3.2）与 Python 标准库，不跑项目构建。
"""

from __future__ import annotations

import base64
import os
import pty
import re
import select
import shutil
import subprocess
import sys
import tempfile
import time

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
DEFAULT_SCRIPT = os.path.join(ROOT, "src-tauri", "resources", "terminal", "bash-integration.sh")
DONE = re.compile(rb"\x1b\]633;D;stabledge;(-?\d+)\x07")
EXEC = re.compile(rb"\x1b\]633;E;stabledge;([A-Za-z0-9+/=]*)\x07")


def run(script: str, *, fixed: bool, cwd: str, command: str, later=(), seconds: float = 3.0,
        history_lines=None, profile: str | None = None):
    """返回 (D 标记列表[(秒, 对应 E 命令或 None, 退出码)], 原始输出)。"""
    home = tempfile.mkdtemp(prefix="m7home-")
    if history_lines:
        with open(os.path.join(home, ".bash_history"), "w") as fh:
            fh.write("\n".join(history_lines) + "\n")
    if profile:
        with open(os.path.join(home, ".bash_profile"), "w") as fh:
            fh.write(profile)
    env = {
        "HOME": home,
        "PATH": os.environ.get("PATH", "/usr/bin:/bin"),
        "TERM": "xterm-256color",
        "LANG": "en_US.UTF-8",
        "BASH_SILENCE_DEPRECATION_WARNING": "1",
    }
    if fixed:
        env["STABLEDGE_TERMINAL_CWD"] = cwd
        bootstrap = f"{command}\n" if command else ""
    else:
        bootstrap = f'cd "{cwd}"\n' + (f"{command}\n" if command else "")
    pid, fd = pty.fork()
    if pid == 0:
        os.chdir(home)  # 与宿主一致：进程 cwd 已是目标目录；这里故意不同，验证脚本会切过去
        os.execvpe("bash", ["bash", "--rcfile", script, "-i"], env)
    start = time.monotonic()
    if bootstrap:
        os.write(fd, bootstrap.encode())  # 宿主在 spawn 后立即写入，不等首个提示符
    pending = sorted(later)
    buf = b""
    seen = []
    scanned = 0
    while time.monotonic() - start < seconds:
        now = time.monotonic() - start
        while pending and now >= pending[0][0]:
            os.write(fd, pending.pop(0)[1].encode())
        r, _, _ = select.select([fd], [], [], 0.05)
        if r:
            try:
                chunk = os.read(fd, 65536)
            except OSError:
                break
            if not chunk:
                break
            buf += chunk
        for m in DONE.finditer(buf, scanned):
            last_e = None
            for e in EXEC.finditer(buf, scanned, m.start()):
                last_e = e
            cmd = base64.b64decode(last_e.group(1)).decode(errors="replace") if last_e else None
            seen.append((round(time.monotonic() - start, 2), cmd, int(m.group(1))))
            scanned = m.end()
    try:
        os.kill(pid, 9)
    except OSError:
        pass
    os.waitpid(pid, 0)
    shutil.rmtree(home, ignore_errors=True)
    return seen, buf


GATE = """\
for i in 1 2 3; do sh -c 'echo step $i; sleep 0.4'; bash -c 'true'; done
bash -i -c 'echo nested-interactive' 2>/dev/null
echo a | cat | (cd / && bash -c 'echo sub')
PROMPT_COMMAND='__stabledge_prompt_command' bash -c 'eval "$PROMPT_COMMAND" 2>/dev/null; echo inherited'
"""


def scenarios(script: str, fixed: bool, work: str):
    gate = os.path.join(work, "run_gates.sh")
    with open(gate, "w") as fh:
        fh.write(GATE)
    out = {}
    # 1. 创建常驻终端时带长命令（node run-cargo.mjs test 一类）
    out["create+long"] = run(script, fixed=fixed, cwd=work,
                             command="sleep 2; pwd; echo LONG_DONE", seconds=3.5)
    # 2. 门禁脚本：嵌套 sh / bash / 管道 / 子 shell / 继承 PROMPT_COMMAND 文本
    out["gate script"] = run(script, fixed=fixed, cwd=work,
                             command=f"sh {gate}; bash {gate}; echo GATE_DONE", seconds=7)
    # 3. 有 ~/.bash_history，空闲 shell
    out["idle w/ history"] = run(script, fixed=fixed, cwd=work, command="",
                                 history_lines=["ls", "git status"], seconds=1.5)
    # 4. profile 打开 ignoredups/ignorespace，重复命令、空格开头命令
    out["ignoredups"] = run(script, fixed=fixed, cwd=work, command="echo same",
                            profile="HISTCONTROL=ignoreboth\n",
                            later=[(1.0, "echo same\n"), (2.0, " echo hidden\n")], seconds=3)
    return out


def check_fixed(res) -> list[str]:
    errors = []
    seen, buf = res["create+long"]
    if len(seen) != 1 or seen[0][0] < 1.9 or seen[0][1] != "sleep 2; pwd; echo LONG_DONE":
        errors.append(f"create+long: 期望只在 ~2s 后出现 1 个 D，实际 {seen}")
    seen, buf = res["gate script"]
    if len(seen) != 1 or b"GATE_DONE" not in buf or seen[0][0] < 2.0:
        errors.append(f"gate script: 嵌套 shell 提前出 D：{seen}")
    seen, _ = res["idle w/ history"]
    if seen:
        errors.append(f"idle w/ history: 首个提示符不应出 D，实际 {seen}")
    seen, _ = res["ignoredups"]
    if len(seen) != 3 or [s[1] for s in seen] != ["echo same", None, None]:
        errors.append(f"ignoredups: 每条命令都应有 D（重复 / 隐藏命令不带 E），实际 {seen}")
    return errors


def main(argv: list[str]) -> int:
    check = "--check" in argv
    args = [a for a in argv if a != "--check"]
    script = args[0] if args else DEFAULT_SCRIPT
    ver = subprocess.run(["bash", "--version"], capture_output=True, text=True).stdout.splitlines()[0]
    print("bash:", ver)
    work = os.path.realpath(tempfile.mkdtemp(prefix="m7work-"))
    try:
        modes = [True] if check else [False, True]
        results = {}
        for fixed in modes:
            label = "fixed（env 传 cwd）" if fixed else "legacy（PTY 写 cd 行）"
            print(f"\n######## {label}")
            res = scenarios(script, fixed, work)
            results[fixed] = res
            for name, (seen, _buf) in res.items():
                print(f"== {name}")
                for t, cmd, code in seen:
                    print(f"   t={t:>5}s  D(code={code})  E={cmd!r}")
                if not seen:
                    print("   (无 D 标记)")
        if check:
            errors = check_fixed(results[True])
            for e in errors:
                print("FAIL:", e)
            return 1 if errors else 0
        return 0
    finally:
        shutil.rmtree(work, ignore_errors=True)


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
