#!/usr/bin/env python3
"""后台输入真机冒烟：TextEdit 在后台，验证 type/key/click/hotkey 生效且前台应用、真实光标不变。
用法：python3 tests/bg_live.py [path/to/pc-host]
"""
import json, subprocess, sys, time

HOST = sys.argv[1] if len(sys.argv) > 1 else "payload/worker/pc-host"
DOC = "/tmp/pc_bg_test.txt"


PROBE = "/tmp/pc-probe"  # tests/probe/probe.swift 编译产物（AppleScript 会弹自动化授权并卡住，故不用）


def probe():
    out = subprocess.run([PROBE, "com.apple.TextEdit"], capture_output=True, text=True, timeout=10).stdout
    return json.loads(out)


def front():
    return probe()["bundle"]


def mouse():
    return probe()["mouse"]


class Host:
    def __init__(self):
        self.p = subprocess.Popen([HOST], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, bufsize=1)
        self.n = 0
        print("ready:", self.p.stdout.readline().strip())

    def call(self, op, **args):
        self.n += 1
        self.p.stdin.write(json.dumps({"id": self.n, "op": op, "args": args}) + "\n")
        self.p.stdin.flush()
        line = self.p.stdout.readline().strip()
        r = json.loads(line)
        print(f"  {op} {json.dumps(args, ensure_ascii=False)} -> {json.dumps(r.get('result', r.get('error')), ensure_ascii=False)[:300]}")
        return r


def doc_text():
    return probe()["text"]


results = []


def check(name, ok, detail=""):
    results.append((name, ok))
    print(("PASS " if ok else "FAIL ") + name + (" — " + detail if detail else ""))


def quit_textedit():
    import os, signal
    for pid in subprocess.run(["pgrep", "-x", "TextEdit"], capture_output=True, text=True).stdout.split():
        os.kill(int(pid), signal.SIGTERM)


def main():
    quit_textedit()
    time.sleep(1)
    open(DOC, "w").write("")
    user_front = front()
    if user_front == "com.apple.TextEdit":
        user_front = "com.agent-desktop.app"
    print("user front app:", user_front)
    subprocess.run(["open", "-a", "TextEdit", DOC])
    time.sleep(2.0)
    subprocess.run(["open", "-b", user_front])
    time.sleep(1.0)
    f0, m0 = front(), mouse()
    print("baseline front:", f0, "mouse:", m0)

    h = Host()
    h.call("info")

    r0 = h.call("type", app="TextEdit", text="hello bg", mode="background", cursor=True)
    time.sleep(0.5)
    t = doc_text()
    check("type 后台写入", "hello bg" in t.lower(), repr(t))
    check("type 不抢前台", front() == f0, front())
    check("type 不动光标", mouse() == m0, mouse())

    h.call("key", app="TextEdit", key="enter", mode="background")
    h.call("type", app="TextEdit", text="line2", mode="background")
    time.sleep(0.5)
    t = doc_text()
    check("key enter 后台", "hello bg\nline2" in t.lower().replace("\r", "\n"), repr(t))

    # cmd+a 走菜单 AXPress，再输入覆盖
    r = h.call("hotkey", app="TextEdit", keys=["cmd", "a"], mode="background")
    time.sleep(0.3)
    h.call("type", app="TextEdit", text="replaced", mode="background")
    time.sleep(0.5)
    t = doc_text()
    check("hotkey cmd+a 菜单路径", t.strip().lower() == "replaced", repr(t) + " via=" + str(r.get("result", {}).get("via")))

    # 后台点击：点文本区域左上（第一字符前），再输入
    tpid = r0["result"]["window"]["pid"]
    wins = h.call("windows")["result"]["windows"]
    for x in wins:
        if x.get("pid") == tpid:
            print("   textedit window:", x)
    w = next((x for x in wins if x.get("handle") == r0["result"]["window"]["handle"]), None)
    if w:
        b = w.get("box") or w.get("bounds")
        print("window:", w)
        if isinstance(b, dict):
            x0, y0 = b["x"], b["y"]
        else:
            x0, y0 = b[0], b[1]
        r = h.call("click", app="TextEdit", x=x0 + 12, y=y0 + 40, mode="background")
        time.sleep(0.4)
        h.call("type", app="TextEdit", text="X", mode="background")
        time.sleep(0.5)
        t = doc_text()
        check("click 后台定位插入点", t.startswith("X"), repr(t))
        check("click 不抢前台", front() == f0, front())
        check("click 不动光标", mouse() == m0, mouse())
    else:
        check("找到 TextEdit 窗口", False)

    h.call("cursor", enabled=False)
    h.p.stdin.close()
    quit_textedit()
    print("\nsummary:", sum(ok for _, ok in results), "/", len(results), "passed")


if __name__ == "__main__":
    main()
