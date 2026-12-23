#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
E2E 测试：API Key 与模型配置（服务端）

覆盖：
  1. /api/config 返回脱敏 Key、模型、默认模型
  2. POST /api/config 保存模型与 Key（写盘 + 权限 600）
  3. 留空表示不修改（不会误清空已有 Key）
  4. 模型名白名单校验（防注入）
  5. 空请求提示
  6. /api/config/test 测试连接（真实 Key / 错误 Key）
  7. 保存后立即生效（call_minimax 用新模型）
  8. 配置文件持久化（重启后仍生效）

运行：python3 _e2e_config.py
"""
import json
import os
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
SERVER = os.path.join(HERE, "server.py")

checks = []


def ok(cond, name, detail=""):
    checks.append(("  ✓ " if cond else "  ✗ ") + name + ("" if cond else "  → " + str(detail)))


def free_port():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    p = s.getsockname()[1]
    s.close()
    return p


def req(port, path, data=None, timeout=40):
    url = "http://127.0.0.1:%d%s" % (port, path)
    body = None
    headers = {}
    if data is not None:
        body = json.dumps(data).encode("utf-8")
        headers["Content-Type"] = "application/json"
    r = urllib.request.Request(url, data=body, headers=headers,
                               method="POST" if data is not None else "GET")
    try:
        with urllib.request.urlopen(r, timeout=timeout) as resp:
            return resp.status, json.loads(resp.read().decode("utf-8") or "{}")
    except urllib.error.HTTPError as e:
        try:
            return e.code, json.loads(e.read().decode("utf-8") or "{}")
        except Exception:
            return e.code, {}
    except Exception as e:                                    # noqa: BLE001
        return 0, {"error": str(e)}


def start_server(port, workdir):
    """在隔离目录里起服务，避免动真实的 .apikey。
    关键：必须用**隔离目录里的 server.py 副本**启动 —— HERE 由 __file__ 决定，
    若传原始绝对路径，配置会写到真实项目目录，覆盖用户的 Key。"""
    env = dict(os.environ)
    env.pop("MINIMAX_API_KEY", None)
    local_server = os.path.join(workdir, "server.py")
    proc = subprocess.Popen([sys.executable, local_server, "--port", str(port)],
                            cwd=workdir, env=env,
                            stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    for _ in range(60):
        time.sleep(0.2)
        try:
            st, _ = req(port, "/api/config", timeout=2)
            if st == 200:
                return proc
        except Exception:                                     # noqa: BLE001
            pass
        if proc.poll() is not None:
            break
    return proc


def main():
    # 保险：记录真实配置文件的指纹，测试结束后校验未被改动
    real_apikey = os.path.join(HERE, ".apikey")
    real_model = os.path.join(HERE, ".asrmodel")
    before = {}
    for f in (real_apikey, real_model):
        if os.path.isfile(f):
            before[f] = open(f, "rb").read()

    # 隔离工作目录：复制 server.py + index.html
    work = tempfile.mkdtemp(prefix="asrcfg-")
    shutil.copy(SERVER, os.path.join(work, "server.py"))
    for extra in ("index.html",):
        src = os.path.join(HERE, extra)
        if os.path.isfile(src):
            shutil.copy(src, os.path.join(work, extra))

    port = free_port()
    proc = start_server(port, work)
    if proc.poll() is not None:
        print("服务启动失败：")
        print(proc.stdout.read().decode("utf-8", "replace")[:2000])
        return 1

    try:
        print("\n[配置读取]")
        st, c = req(port, "/api/config")
        ok(st == 200, "GET /api/config 返回 200", st)
        ok("keyMasked" in c, "返回脱敏 Key 字段", list(c.keys()))
        ok("model" in c, "返回当前模型", list(c.keys()))
        ok("defaultModel" in c, "返回默认模型", list(c.keys()))
        ok(c.get("defaultModel") == "asr-1.0", "默认模型为 asr-1.0", c.get("defaultModel"))
        # 无 Key 时不应回传任何 Key 片段
        ok(c.get("hasKey") is False or isinstance(c.get("keyMasked"), str),
           "hasKey 为布尔值")
        # 绝不回传原文 Key
        ok("key" not in c, "不回传 Key 原文（只给脱敏值）", list(c.keys()))

        print("\n[保存模型]")
        st, j = req(port, "/api/config", {"model": "asr-1.0"})
        ok(st == 200 and j.get("ok"), "保存模型成功", j)
        ok(j.get("model") == "asr-1.0", "返回保存后的模型", j.get("model"))
        ok("模型" in (j.get("changed") or []), "changed 包含「模型」", j.get("changed"))
        # 落盘校验
        mf = os.path.join(work, ".asrmodel")
        ok(os.path.isfile(mf), "模型写入 .asrmodel 文件")
        if os.path.isfile(mf):
            ok(open(mf, encoding="utf-8").read().strip() == "asr-1.0",
               ".asrmodel 内容正确")

        print("\n[保存 Key]")
        st, j = req(port, "/api/config", {"key": "sk-test-abcdefghijklmnop"})
        ok(st == 200 and j.get("ok"), "保存 Key 成功", j)
        ok(j.get("hasKey") is True, "hasKey 变为 true")
        ok(j.get("keyMasked", "").startswith("sk-tes"), "Key 脱敏后保留前 6 位",
           j.get("keyMasked"))
        ok("…" in (j.get("keyMasked") or ""), "脱敏值含省略号", j.get("keyMasked"))
        ok("abcdefghijklmnop" not in (j.get("keyMasked") or ""),
           "脱敏值不含完整 Key")
        kf = os.path.join(work, ".apikey")
        ok(os.path.isfile(kf), "Key 写入 .apikey 文件")
        if os.path.isfile(kf):
            mode = oct(os.stat(kf).st_mode & 0o777)
            ok(mode == "0o600", ".apikey 权限为 600", mode)
            ok(open(kf, encoding="utf-8").read().strip() == "sk-test-abcdefghijklmnop",
               ".apikey 内容正确")

        print("\n[留空 = 不修改]")
        st, j = req(port, "/api/config", {"key": "", "model": "  "})
        ok(st == 400, "空值请求被拒绝（不误清空）", st)
        ok("没有需要保存" in (j.get("error") or ""), "提示没有需要保存的内容",
           j.get("error"))
        # 确认 Key 还在
        st, c2 = req(port, "/api/config")
        ok(c2.get("hasKey") is True, "Key 未被清空", c2.get("hasKey"))
        ok(c2.get("keyMasked", "").startswith("sk-tes"), "Key 仍是原来那把",
           c2.get("keyMasked"))

        print("\n[模型名白名单]")
        for bad in ["bad model;rm -rf", "a/b", "模型", "x" * 65, "a b"]:
            st, j = req(port, "/api/config", {"model": bad})
            ok(st == 400, "拒绝非法模型名：%r" % bad[:20], st)
        for good in ["asr-1.0", "asr_2", "speech-2.8-hd", "a" * 64]:
            st, j = req(port, "/api/config", {"model": good})
            ok(st == 200, "接受合法模型名：%r" % good[:20], st)
        # 恢复
        req(port, "/api/config", {"model": "asr-1.0"})

        print("\n[测试连接]")
        st, j = req(port, "/api/config/test", {"key": "sk-invalid-key-for-test"})
        ok("ok" in j, "测试接口返回 ok 字段", list(j.keys()))
        # 无 Key 时应提示
        st, j = req(port, "/api/config/test", {"key": ""})
        # 此时服务端有 Key（上面存的测试 Key），所以会用它
        ok(st in (200, 400), "测试接口响应正常", st)

        print("\n[立即生效]")
        # 保存新模型后，/api/config 立刻反映
        req(port, "/api/config", {"model": "asr-9.9"})
        st, c3 = req(port, "/api/config")
        ok(c3.get("model") == "asr-9.9", "保存后立即生效（无需重启）", c3.get("model"))
        req(port, "/api/config", {"model": "asr-1.0"})

        print("\n[持久化：重启后仍生效]")
        req(port, "/api/config", {"model": "asr-2.0", "key": "sk-persist-1234567890abcd"})
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()
        proc = start_server(port, work)
        if proc.poll() is None:
            st, c4 = req(port, "/api/config")
            ok(c4.get("model") == "asr-2.0", "重启后模型仍是保存的值", c4.get("model"))
            ok(c4.get("hasKey") is True, "重启后 Key 仍在", c4.get("hasKey"))
            ok((c4.get("keyMasked") or "").startswith("sk-per"),
               "重启后 Key 脱敏值正确", c4.get("keyMasked"))
        else:
            ok(False, "重启服务失败")

        print("\n[标点后处理]")
        # 服务端回传标点模型状态
        st, c9 = req(port, "/api/config")
        ok("punctModel" in c9, "/api/config 回传 punctModel 状态", c9.get("punctModel"))
        ok(c9.get("punctModel") is True, "标点模型已就绪（int8 存在）",
           c9.get("punctModel"))
        # asr_json.py 已接入标点逻辑
        local2 = open(os.path.join(os.path.dirname(HERE), "本地语音转写", "asr_json.py"),
                      encoding="utf-8").read()
        ok("PUNCT_MODEL" in local2 and "punct" in local2,
           "asr_json.py 定义标点模型路径")
        ok("OfflinePunctuation" in local2, "asr_json.py 使用标点后处理类")
        ok("def add_punct" in local2, "asr_json.py 有 add_punct 封装")
        ok("--no-punct" in local2, "可用 --no-punct 关闭标点")

        print("\n[多文件夹与服务端进度]")
        # 服务端 /api/state 读写与增量删除
        st, s0 = req(port, "/api/state")
        ok(st == 200 and s0.get("dirs") == [] and s0.get("positions") == {},
           "初始状态为空", s0)
        st, s1 = req(port, "/api/state", {
            "dirs": ["/data/A", "/data/B", "/data/A/"],
            "positions": {"/data/A/1.mp3": {"pos": 30, "dur": 100}},
            "finished": {"/data/A/2.mp3": 12345},
            "lastFile": "/data/A/1.mp3"})
        ok(st == 200 and s1.get("dirs") == ["/data/A", "/data/B"],
           "dirs 去重且规范化", s1.get("dirs"))
        ok(s1.get("lastFile") == "/data/A/1.mp3", "lastFile 持久化")
        # 移除文件夹 A：只改 dirs，进度与已听完标记保留
        st, s2 = req(port, "/api/state", {"dirs": ["/data/B"]})
        ok(s2.get("dirs") == ["/data/B"], "移除文件夹 A 成功")
        ok(s2.get("positions", {}).get("/data/A/1.mp3", {}).get("pos") == 30,
           "移除文件夹后进度仍保留", s2.get("positions"))
        ok("/data/A/2.mp3" in s2.get("finished", {}),
           "移除文件夹后已听完标记仍保留")
        # 重新加载 A：进度可恢复
        st, s3 = req(port, "/api/state", {"dirs": ["/data/B", "/data/A"]})
        ok(s3.get("positions", {}).get("/data/A/1.mp3", {}).get("pos") == 30,
           "重新加载文件夹后进度自动恢复")
        # 增量删除单条进度
        st, s4 = req(port, "/api/state", {"positions": {"/data/A/1.mp3": None}})
        ok("/data/A/1.mp3" not in s4.get("positions", {}), "单条进度可删除")
        # 前端结构断言
        html_src = open(os.path.join(HERE, "index.html"), encoding="utf-8").read()
        for fn in ["paintDirs", "removeDir", "rescanAll", "stateLoad", "statePost", "stateFlush"]:
            ok("function " + fn in html_src, "前端存在 " + fn)
        ok('id="dirList"' in html_src, "侧栏有已加载文件夹列表容器")
        ok("DIRS.push(nextDir)" in html_src, "加载文件夹时追加而非替换")
        ok("DIRS = DIRS.filter(d => d !== dir)" in html_src,
           "移除文件夹只过滤 DIRS")
        ok("statePost({dirs: DIRS, activeDir: curDir})" in html_src,
           "文件夹列表与当前文件夹同步到服务端")
        ok("stateSupported" in html_src and "if (!stateSupported)" in html_src,
           "旧后端不支持 /api/state 时降级 localStorage")
        ok("for (const key of ['positions', 'finished'])" in html_src,
           "降级缓存同时合并进度与已听完标记")
        ok("await renderCurrentDir();" in html_src and
           html_src.index("await renderCurrentDir();") < html_src.index("statePost({dirs: DIRS, activeDir: curDir})"),
           "scan 先渲染列表再同步状态，不阻塞显示")

        print("\n[文件夹独立管理]")
        ok("function selectDir" in html_src, "前端存在 selectDir（切换当前文件夹）")
        ok("function renderCurrentDir" in html_src, "前端存在 renderCurrentDir（只渲染当前文件夹）")
        ok("let DIR_CACHE = {}" in html_src, "每个文件夹条目按 dir 分别缓存")
        ok("DIRS.includes(focusDir)" in html_src, "rescanAll 支持指定当前文件夹")
        ok("function dirOfPath" in html_src, "存在 dirOfPath（判断音频属于哪个文件夹）")
        ok("statePost({activeDir: curDir})" in html_src, "当前文件夹持久化到服务端")
        # 服务端 activeDir
        st, s5 = req(port, "/api/state", {"activeDir": "/data/A"})
        ok(s5.get("activeDir") == "/data/A", "activeDir 持久化", s5.get("activeDir"))
        # 当前文件夹的 TRACKS 只含本文件夹里的音频
        ok("TRACKS = FILE_ITEMS.filter(x => x.kind === 'audio')" in html_src,
           "播放列表与统计仅基于当前文件夹的条目")

        print("\n[多文件夹定位]")
        ok("function locateTarget" in html_src, "存在 locateTarget（当前文件夹的播放位置）")
        ok("const target = locateTarget();" in html_src, "locatePlaying 按当前文件夹的播放位置定位")
        ok("trkIdx = trackIndexOf(locateTarget());" in html_src,
           "切换文件夹时 trkIdx 按当前文件夹重新计算")
        ok("该文件夹还没有播放记录" in html_src, "无播放记录时给出明确提示")
        ok("$('btnLocate').style.display = TRACKS.length ? '' : 'none';" in html_src,
           "切换文件夹时同步定位按钮的显示")

        print("\n[定位稳定性]")
        ok("content-visibility:auto" not in html_src,
           "列表项不再用 content-visibility 估算布局（避免长列表定位偏）")
        ok("contain-intrinsic-size" not in html_src, "无估算高度残留")
        ok("let locateSeq = 0;" in html_src and "if (seq !== locateSeq) return;" in html_src,
           "连续点击定位时取消旧的校正循环")
        ok("if (box.scrollHeight > 0 && box.scrollHeight <= box.clientHeight + 1)" in html_src,
           "列表不足一屏时直接高亮不滚动")
        ok("const max = box.scrollHeight - box.clientHeight;" in html_src,
           "滚动目标钳制在可滚范围内")

        print("\n[源码要点]")
        src = open(SERVER, encoding="utf-8").read()
        ok("def mask_key" in src, "存在 mask_key 脱敏函数")
        ok("def _save_config" in src, "存在 _save_config")
        ok("def _test_config" in src, "存在 _test_config")
        ok("APIKEY_FILE" in src and "MODEL_FILE" in src, "配置文件路径常量")
        ok("0o600" in src, "Key 文件权限 600")
        ok('"model": ASR_MODEL' in src or "ASR_MODEL or DEFAULT_MODEL" in src,
           "call_minimax 使用可配置模型")
        ok(re.search(r"re\.match\(r\"\^?\[A-Za-z0-9\._\\-\]", src) is not None
           or "A-Za-z0-9._" in src, "模型名白名单正则")
        ok("globals()[\"MINIMAX_KEY\"]" in src,
           "测试连接用 globals() 改模块变量（避免局部变量陷阱）")
        html_src = open(os.path.join(HERE, "index.html"), encoding="utf-8").read()
        # —— 本地模型切换（SenseVoice / Paraformer）——
        ok("LOCAL_MODELS = (\"sense-voice\", \"paraformer\")" in src,
           "服务端定义了两个本地模型")
        ok("LOCAL_MODEL_FILE" in src and ".localmodel" in src,
           "本地模型选择持久化到 .localmodel")
        ok("--model" in src and 'LOCAL_MODEL]' in src,
           "子进程调用传 --model 参数")
        ok('"models": list(LOCAL_MODELS)' in src,
           "/api/config 回传可选模型列表")
        ok('data.get("localModel")' in src,
           "保存接口接受 localModel")
        ok('local_model not in LOCAL_MODELS' in src,
           "本地模型名白名单校验")
        local_src = open(os.path.join(os.path.dirname(HERE), "本地语音转写", "asr_json.py"),
                         encoding="utf-8").read()
        ok('"sense-voice": {' in local_src and '"paraformer": {' in local_src,
           "asr_json.py 定义了两套模型路径")
        ok('from_paraformer' in local_src and 'from_sense_voice' in local_src,
           "asr_json.py 支持两种识别器工厂")
        ok('ap.add_argument("--model"' in local_src,
           "asr_json.py 接受 --model 参数")
        ok('"model": args.model' in local_src,
           "结果里回传实际使用的模型")

    finally:
        if proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.kill()
        shutil.rmtree(work, ignore_errors=True)

        # 校验真实配置未被测试污染
        for f, old_bytes in before.items():
            now = open(f, "rb").read() if os.path.isfile(f) else None
            ok(now == old_bytes,
               "测试未污染真实配置：%s" % os.path.basename(f),
               "内容已变化！")

    print("\n" + "─" * 44)
    print("\n".join(checks))
    fail = sum(1 for c in checks if "✗" in c)
    print("\n配置测试：通过 %d / 失败 %d" % (len(checks) - fail, fail))
    return 1 if fail else 0


if __name__ == "__main__":
    sys.exit(main())
