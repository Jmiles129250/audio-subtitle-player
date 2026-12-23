#!/usr/bin/env python3
"""
音频字幕播放器 — 本机服务

职责：
  1. 提供网页界面（单文件，无需构建）
  2. 扫描音频所在文件夹，检测是否存在同名字幕文件（.srt/.vtt/.json）
  3. 调用 MiniMax 语音识别生成字幕（长音频自动切片）
  4. 列出本地音频文件供浏览

运行：
  MINIMAX_API_KEY=sk-xxx python3 server.py [--port 8760]
"""
import argparse
import json
import mimetypes
import os
import re
import shutil
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))
AUDIO_EXT = {".mp3", ".m4a", ".wav", ".flac", ".aac", ".ogg", ".opus", ".alac", ".aiff"}
# mimetypes 在部分系统上猜不出音频类型，这里显式兜底
AUDIO_MIME = {
    ".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".alac": "audio/mp4",
    ".wav": "audio/wav", ".flac": "audio/flac", ".aac": "audio/aac",
    ".ogg": "audio/ogg", ".opus": "audio/opus", ".aiff": "audio/aiff",
}
SUB_EXT = {".srt", ".vtt"}
# 讲稿文件扩展名，按优先级排列（数字越小越优先）
DOC_EXT = [".md", ".txt", ".pdf", ".html", ".htm", ".png", ".jpg", ".jpeg", ".webp"]
# 可以在浏览器内直接打开的讲稿（其余走下载/外部程序）
DOC_INLINE = {".md", ".txt", ".html", ".htm"}
# —— 可在网页里修改的配置 ——
# API Key 持久化到 .apikey（权限 600），模型持久化到 .asrmodel。
# 环境变量优先级低于文件：这样网页改过之后，重启服务也不会丢。
APIKEY_FILE = os.path.join(HERE, ".apikey")
MODEL_FILE = os.path.join(HERE, ".asrmodel")
DEFAULT_MODEL = "asr-1.0"


def _read_file(path, default=""):
    try:
        with open(path, encoding="utf-8") as fp:
            return fp.read().strip()
    except (OSError, UnicodeDecodeError):
        return default


def _write_file(path, text):
    """写入配置并收紧权限（Key 属敏感信息，600 = 仅属主可读写）。"""
    with open(path, "w", encoding="utf-8") as fp:
        fp.write(text)
    try:
        os.chmod(path, 0o600)
    except (OSError, AttributeError, NotImplementedError):
        # Windows 上 chmod 只能改只读位、无法设 600，忽略即可；
        # Windows 的权限模型本来就按用户隔离，不影响安全性。
        pass


def remove_dir(path):
    """递归删除目录，跨平台（Windows 没有 rm 命令）。"""
    if not path or not os.path.isdir(path):
        return
    shutil.rmtree(path, ignore_errors=True)


MINIMAX_KEY = os.environ.get("MINIMAX_API_KEY", "") or _read_file(APIKEY_FILE)
ASR_MODEL = _read_file(MODEL_FILE, DEFAULT_MODEL) or DEFAULT_MODEL
API_HOSTS = [
    "https://api.minimax.cn/v1/speech_to_text",
    "https://api.minimax.chat/v1/speech_to_text",
    "https://api.minimax.io/v1/speech_to_text",
]
CHUNK_SEC = 480          # 每片音频时长（API 上限 500s，留安全余量）
TEMP_ROOT = os.path.join(HERE, ".tmp")
VERSION = "3.5"
# 代码版本标记：改动 server.py 后同步递增，启动脚本用它判断在跑的是不是旧代码
CODE_VERSION = "2026.12.13-win-portable"

# ---------------------------------------------------------------- 本地转写
# 本地 SenseVoice 与 server.py 不在同一个 Python 环境里（sherpa-onnx 装在
# 独立 venv 中），所以通过子进程调用 asr_json.py，用 JSON 行协议取回结果。
#
# 路径解析顺序（后者优先）：
#   1. 打包时的默认相对位置  ./本地语音转写      （Windows 便携包）
#   2. 本机开发时的绝对位置  /data/usershare/工作空间/本地语音转写
#   3. 环境变量 LOCAL_ASR_ROOT 显式指定
IS_WIN = os.name == "nt"


def _default_local_root():
    """按平台给出默认的本地转写目录。"""
    sibling = os.path.join(os.path.dirname(HERE), "本地语音转写")
    if os.path.isdir(sibling):
        return sibling
    if IS_WIN:
        # 便携包：播放器与本地语音转写平级放在同一目录下
        return os.path.join(HERE, "本地语音转写")
    return "/data/usershare/工作空间/本地语音转写"


LOCAL_ASR_ROOT = os.environ.get("LOCAL_ASR_ROOT") or _default_local_root()
# venv 里的解释器路径在两个平台上目录结构不同
_LOCAL_PY_REL = (".venv", "Scripts", "python.exe") if IS_WIN else (".venv", "bin", "python")


def _resolve_local_py():
    """定位能 import sherpa_onnx 的解释器（后者优先被环境变量覆盖）。

    Windows 便携包：依赖是直接解压进包内 python\Lib\site-packages 的，
    所以必须用包内那个 python.exe，而不是去找不存在的 .venv。
    开发机：本地语音转写 项目自带 .venv。
    """
    env = os.environ.get("LOCAL_ASR_PY")
    if env and os.path.isfile(env):
        return env
    if IS_WIN:
        bundled = os.path.join(HERE, "python", "python.exe")
        if os.path.isfile(bundled):
            return bundled
    return os.path.join(LOCAL_ASR_ROOT, *_LOCAL_PY_REL)


LOCAL_ASR_PY = _resolve_local_py()
LOCAL_ASR_SCRIPT = os.path.join(LOCAL_ASR_ROOT, "asr_json.py")
# 本地模型选择：sense-voice（快、多语种）或 paraformer（中文更准、有热词潜力）
LOCAL_MODEL_FILE = os.path.join(HERE, ".localmodel")
LOCAL_MODEL_DEFAULT = "sense-voice"
LOCAL_MODELS = ("sense-voice", "paraformer")
# 「本地」引擎相对「云端」在进度条上的权重：本地先切段再识别，切段占 5%
LOCAL_PROGRESS_BASE = 5
LOCAL_PROGRESS_SPAN = 90

# 本地模型名：环境变量 > 文件 > 默认（网页保存优先于环境变量）
LOCAL_MODEL = (_read_file(LOCAL_MODEL_FILE, "") or
               os.environ.get("LOCAL_ASR_MODEL", "") or LOCAL_MODEL_DEFAULT)
if LOCAL_MODEL not in LOCAL_MODELS:
    LOCAL_MODEL = LOCAL_MODEL_DEFAULT
# 持久化状态：多个已加载文件夹 + 续播进度 + 已听完标记
# 按完整文件路径索引，存在服务端 → 换端口 / 换浏览器 / 切目录都不丢
STATE_FILE = os.path.join(HERE, ".state.json")
STATE_LOCK = threading.Lock()

# 任务状态： task_id -> {status, progress, message, files, log}
TASKS = {}
TASK_LOCK = threading.Lock()


# ---------------------------------------------------------------- 工具

def state_load():
    """读取持久化状态，始终返回完整的三个键。"""
    try:
        d = json.loads(_read_file(STATE_FILE, "{}") or "{}")
    except (ValueError, TypeError):
        d = {}
    if not isinstance(d, dict):
        d = {}
    for k in ("dirs", "positions", "finished"):
        if not isinstance(d.get(k), (list if k == "dirs" else dict)):
            d[k] = [] if k == "dirs" else {}
    return d


def state_save(d):
    _write_file(STATE_FILE, json.dumps(d, ensure_ascii=False))


def state_update(data):
    """增量更新状态。

    dirs: 整体替换（已去重、规范化）
    positions / finished: 按键合并；值为 None 表示删除该键
    """
    with STATE_LOCK:
        st = state_load()
        if "dirs" in data and isinstance(data["dirs"], list):
            seen, out = set(), []
            for x in data["dirs"]:
                p = clean_path(str(x))
                if p and p not in seen:
                    seen.add(p)
                    out.append(p)
            st["dirs"] = out
        if "lastFile" in data:
            st["lastFile"] = str(data["lastFile"] or "")
        if "activeDir" in data:
            st["activeDir"] = clean_path(str(data["activeDir"] or ""))
        for key in ("positions", "finished"):
            if key in data and isinstance(data[key], dict):
                for k, v in data[key].items():
                    if v is None:
                        st[key].pop(k, None)
                    else:
                        st[key][k] = v
        state_save(st)
        return st


def srt_stamp(sec):
    h = int(sec // 3600)
    m = int((sec % 3600) // 60)
    s = sec % 60
    return "%02d:%02d:%06.3f" % (h, m, s)


def probe_duration(path):
    """读取媒体时长（秒）。失败返回 0.0，不抛异常。

    优先用 ffprobe（快、准）；没有 ffprobe 时退到 ffmpeg 解析 stderr，
    这样便携包只需带一个 ffmpeg.exe 就能工作。
    """
    if shutil.which("ffprobe"):
        try:
            out = subprocess.run(
                ["ffprobe", "-v", "error", "-show_entries", "format=duration",
                 "-of", "csv=p=0", path],
                capture_output=True, text=True, timeout=60).stdout.strip()
            if out:
                return float(out)
        except Exception:
            pass
    # 兜底：ffmpeg -i 会把 Duration 打到 stderr。
    # 必须用 bytes 模式 —— 中文路径下 ffmpeg 的 stderr 含非 UTF-8 字节，
    # text=True 会抛 UnicodeDecodeError（Windows 上是 GBK，Linux 上也可能是裸字节）。
    try:
        err = subprocess.run(
            ["ffmpeg", "-hide_banner", "-i", path],
            capture_output=True, timeout=60).stderr.decode("utf-8", "replace")
        m = re.search(r"Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)", err)
        if m:
            h, mi, s = int(m.group(1)), int(m.group(2)), float(m.group(3))
            return h * 3600 + mi * 60 + s
    except Exception:
        pass
    return 0.0


def clean_path(raw):
    """把用户可能输入的各种形式统一成绝对路径。

    支持：file:///a/b、file://a/b、/a/b、~/a/b、带引号/空白、末尾斜杠、
    Windows 风格反斜杠与盘符（file:///C:/x、file:///C:\\x）。
    """
    if not raw:
        return ""
    p = str(raw).strip().strip("'\"")
    # 剥离 file:// 前缀（大小写不敏感），兼容 file:/a 与 file:///a
    low = p.lower()
    if low.startswith("file:"):
        p = p[5:]
        while p.startswith("//"):
            p = p[2:]
            break
        # file:// 后若直接是 / 则补回被吃掉的斜杠
        if not p.startswith("/"):
            p = "/" + p
    # Windows 盘符：file:///C:/x 剥完前缀会变成 /C:/x，需去掉开头的斜杠，
    # 否则在 Windows 上会被当成 \C:\x 这种不存在的路径。
    if re.match(r"^/[A-Za-z]:[/\\]", p):
        p = p[1:]
    # Windows 风格分隔符
    if "\\" in p and "/" not in p:
        p = p.replace("\\", "/")
    # 展开 ~ 与环境变量
    p = os.path.expanduser(os.path.expandvars(p))
    # 归一化：去重复斜杠、解析 . 与 ..、去掉末尾斜杠
    p = os.path.normpath(p)
    if p == ".":
        p = os.getcwd()
    return p


def dir_error(path):
    """返回目录不可用的原因（None 表示可用）。"""
    if not path:
        return "路径为空"
    if not os.path.exists(path):
        return "路径不存在：%s" % path
    if not os.path.isdir(path):
        return "不是文件夹：%s" % path
    if not os.access(path, os.R_OK | os.X_OK):
        return "无读取权限：%s" % path
    return None


def find_subtitle(audio_path, names=None):
    """在音频同目录查找同名字幕文件（只生成/依赖 .srt，.vtt 仅作读取兼容）。

    names: 可选的目录文件名列表。递归扫描时由 os.walk 提供，避免重复 IO。
    """
    stem = os.path.splitext(audio_path)[0]
    for ext in (".srt", ".vtt"):
        p = stem + ext
        if os.path.isfile(p):
            return p
    # 容错：忽略大小写与部分命名差异
    folder = os.path.dirname(audio_path)
    if names is None:
        try:
            names = os.listdir(folder)
        except OSError:
            return None
    s_stem = os.path.splitext(os.path.basename(audio_path))[0].lower()
    for name in names:
        if not name.lower().endswith(tuple(SUB_EXT)):
            continue
        if os.path.splitext(name)[0].lower() == s_stem:
            return os.path.join(folder, name)
    return None


def find_doc(audio_path, names=None):
    """在音频同目录查找同名讲稿文件。

    规则：文件名主干相同、扩展名不同。优先级：文本类 > 图片类。
    例：001.mp3 匹配 001.md / 001.txt / 001.pdf / 001.png
    names: 可选的目录文件名列表，递归扫描时复用 os.walk 的结果。
    """
    folder = os.path.dirname(audio_path)
    base = os.path.basename(audio_path)
    s_stem = os.path.splitext(base)[0].lower()
    if names is None:
        try:
            names = os.listdir(folder)
        except OSError:
            return None
    # 先收集所有候选，再按扩展名优先级挑选
    found = []
    for name in names:
        ext = os.path.splitext(name)[1].lower()
        if ext not in DOC_EXT:
            continue
        if os.path.splitext(name)[0].lower() != s_stem:
            continue
        found.append((DOC_EXT.index(ext), os.path.join(folder, name)))
    if not found:
        return None
    found.sort()
    return found[0][1]


def read_subtitle(path):
    """解析 SRT 字幕为 [[start_sec, end_sec, text], ...]"""
    try:
        raw = open(path, encoding="utf-8-sig", errors="replace").read()
    except OSError:
        return []
    def to_sec(t):
        t = t.replace(",", ".").strip()
        parts = t.split(":")
        try:
            parts = [float(p) for p in parts]
        except ValueError:
            return 0.0
        while len(parts) < 3:
            parts.insert(0, 0.0)
        return parts[0] * 3600 + parts[1] * 60 + parts[2]

    cues = []
    for block in re.split(r"\n\s*\n", raw):
        lines = [ln.strip() for ln in block.splitlines() if ln.strip()]
        if not lines:
            continue
        if lines[0].upper().startswith("WEBVTT") or lines[0].startswith("NOTE"):
            continue
        idx = next((i for i, ln in enumerate(lines) if "-->" in ln), -1)
        if idx < 0:
            continue
        start_s, _, end_s = lines[idx].partition("-->")
        text = " ".join(lines[idx + 1:]).strip()
        text = re.sub(r"<[^>]+>", "", text)
        if text:
            cues.append([to_sec(start_s), to_sec(end_s), text])
    return cues


# ---------------------------------------------------------------- 导出格式
# 全部从已有 .srt 现场转换，不在音频目录写任何额外文件。
# 音频目录始终只有 .srt 一种文件，导出只是「换个格式下载」。

EXPORT_FORMATS = {
    "srt":  {"ext": ".srt",  "mime": "text/plain; charset=utf-8",
             "label": "SRT 字幕"},
    "md":   {"ext": ".md",   "mime": "text/markdown; charset=utf-8",
             "label": "Markdown 全文（无时间戳）"},
    "txt":  {"ext": ".txt",  "mime": "text/plain; charset=utf-8",
             "label": "纯文本全文（无时间戳）"},
}


def _para_join(cues):
    """把字幕条目拼成段落。

    策略：连续条目累积到约 200 字或 6 条就分段；遇到长停顿（>1.2s）强制分段。
    纯靠字数分段会把完整句子切碎，所以只在句号处断。
    """
    paras, buf, count = [], [], 0
    for i, (st, en, text) in enumerate(cues):
        buf.append(text.strip())
        count += 1
        nxt = cues[i + 1][0] if i + 1 < len(cues) else None
        gap = (nxt - en) if nxt is not None else 99
        chars = sum(len(x) for x in buf)
        if nxt is None or gap > 1.2 or chars >= 200 or count >= 6:
            paras.append("".join(buf))
            buf, count = [], 0
    return paras


def subtitle_to_markdown(cues, title=""):
    """字幕 → Markdown 全文，不含时间戳。

    首行是 H1 标题（音频文件名），正文按语义停顿分段，便于阅读与二次编辑。
    """
    lines = []
    if title:
        lines.append("# %s" % title)
        lines.append("")
    if not cues:
        lines.append("（无字幕内容）")
        return "\n".join(lines) + "\n"
    lines.append("> 全文由字幕转写生成，共 %d 句。" % len(cues))
    lines.append("")
    for p in _para_join(cues):
        lines.append(p)
        lines.append("")
    return "\n".join(lines).rstrip() + "\n"


def subtitle_to_plain(cues):
    """字幕 → 纯文本，每句一行，不含时间戳。"""
    return "\n".join(c[2].strip() for c in cues if c[2].strip()) + "\n"


def build_export(path, fmt):
    """按格式生成导出内容，返回 (bytes, 扩展名, MIME)。

    srt 直接读原文件（保持与磁盘一致），其余格式由字幕现场转换。
    """
    spec = EXPORT_FORMATS.get(fmt)
    if not spec:
        raise ValueError("不支持的格式：%s" % fmt)
    if fmt == "srt":
        with open(path, "rb") as fh:
            return fh.read(), spec["ext"], spec["mime"]
    cues = read_subtitle(path)
    title = os.path.splitext(os.path.basename(path))[0]
    body = (subtitle_to_markdown(cues, title) if fmt == "md"
            else subtitle_to_plain(cues))
    # 带 BOM：Windows 记事本按 GBK 猜测编码，纯 UTF-8 中文会显示乱码
    return body.encode("utf-8-sig"), spec["ext"], spec["mime"]


# ---------------------------------------------------------------- 识别

def set_task(tid, **kw):
    with TASK_LOCK:
        if tid in TASKS:
            TASKS[tid].update(kw)


def get_task(tid):
    with TASK_LOCK:
        return dict(TASKS.get(tid, {}))


def _encode_multipart(fields, filename, filedata, content_type):
    """手工构造 multipart/form-data 请求体，返回 (body, boundary)。"""
    boundary = "----SonicBoundary%s" % uuid.uuid4().hex
    sep = ("--" + boundary + "\r\n").encode("utf-8")
    out = []
    for k, v in fields.items():
        out.append(sep)
        out.append(('Content-Disposition: form-data; name="%s"\r\n\r\n' % k).encode("utf-8"))
        out.append(("%s\r\n" % v).encode("utf-8"))
    out.append(sep)
    out.append(('Content-Disposition: form-data; name="file"; filename="%s"\r\n'
                % filename).encode("utf-8"))
    out.append(("Content-Type: %s\r\n\r\n" % content_type).encode("utf-8"))
    out.append(filedata)
    out.append(("\r\n--" + boundary + "--\r\n").encode("utf-8"))
    return b"".join(out), boundary


def _http_post_multipart(url, headers, body, boundary, timeout):
    """用标准库 urllib 发 multipart POST，返回 (status, text)。"""
    hdrs = dict(headers)
    hdrs["Content-Type"] = "multipart/form-data; boundary=%s" % boundary
    hdrs["Content-Length"] = str(len(body))
    req = urllib.request.Request(url, data=body, headers=hdrs, method="POST")
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        raw = resp.read()
        return resp.status, raw.decode("utf-8", "replace")


def mask_key(key):
    """脱敏显示 API Key：sk-abcd...wxyz。只用于回传前端，绝不返回原文。"""
    if not key:
        return ""
    if len(key) <= 8:
        return "*" * len(key)
    return key[:6] + "…" + key[-4:]


def call_minimax(audio_path, language="zh"):
    """调用 MiniMax 语音识别。只依赖标准库 urllib，避免第三方包缺失。"""
    headers = {"Authorization": "Bearer " + MINIMAX_KEY}
    if language and language != "auto":
        headers["language"] = language          # 语种按官方文档走请求头，不是表单字段
    # response_format 决定返回结构；verbose_json + timestamp_level=word
    # 才会返回词级时间戳（segments），断句依赖它拼接成自然句
    fields = {"model": ASR_MODEL or DEFAULT_MODEL,
              "response_format": "verbose_json",
              "timestamp_level": "word"}
    content_type = mimetypes.guess_type(audio_path)[0] or AUDIO_MIME.get(
        os.path.splitext(audio_path)[1].lower(), "application/octet-stream")
    last = ""
    for url in API_HOSTS:
        for attempt in range(3):
            try:
                with open(audio_path, "rb") as fp:
                    raw = fp.read()
                body, boundary = _encode_multipart(fields,
                                                  os.path.basename(audio_path),
                                                  raw, content_type)
                status, text = _http_post_multipart(url, headers, body, boundary, 300)
                if status == 200:
                    try:
                        return json.loads(text)
                    except ValueError:
                        last = "返回内容不是合法 JSON：%s" % text[:200]
                        continue
                last = "HTTP %s: %s" % (status, text[:200])
                if status in (401, 403):
                    break                       # 鉴权问题重试无意义，直接换域名
                if status == 429:
                    time.sleep(5 * (attempt + 1))
                    continue
            except urllib.error.HTTPError as exc:
                body_txt = ""
                try:
                    body_txt = exc.read().decode("utf-8", "replace")[:200]
                except Exception:                # noqa: BLE001
                    pass
                last = "HTTP %s: %s" % (exc.code, body_txt or exc.reason)
                if exc.code in (401, 403):
                    break
            except Exception as exc:              # noqa: BLE001
                last = "%s: %s" % (type(exc).__name__, str(exc)[:180])
            time.sleep(3)
    raise RuntimeError("识别接口调用失败：" + last)


def split_audio(src, workdir, duration):
    """按 CHUNK_SEC 切片，返回 [(文件, 偏移秒), ...]"""
    parts = []
    idx = 0
    while idx * CHUNK_SEC < duration:
        off = idx * CHUNK_SEC
        dst = os.path.join(workdir, "part%d.mp3" % idx)
        length = min(CHUNK_SEC, duration - off)
        subprocess.run(
            ["ffmpeg", "-v", "error", "-y", "-ss", str(off), "-t", str(length),
             "-i", src, "-ac", "1", "-ar", "16000", "-b:a", "64k", dst],
            check=True, timeout=600)
        parts.append((dst, float(off)))
        idx += 1
        if length < CHUNK_SEC:
            break
    return parts


def generate_subtitle(audio_path, language="zh"):
    """识别 + 合并为句子级字幕，返回 (cues, srt_text, duration)。"""
    task = get_task(CURRENT_TASK["id"])
    duration = probe_duration(audio_path)
    if duration <= 0:
        raise RuntimeError("无法读取音频时长，请确认文件有效")

    os.makedirs(TEMP_ROOT, exist_ok=True)
    workdir = os.path.join(TEMP_ROOT, uuid.uuid4().hex[:10])
    os.makedirs(workdir)

    try:
        n_chunks = max(1, int(duration // CHUNK_SEC) + 1)
        set_task(CURRENT_TASK["id"], message="正在切片（%d 段）…" % n_chunks)
        parts = split_audio(audio_path, workdir, duration)

        words = []
        for i, (path, offset) in enumerate(parts, 1):
            set_task(CURRENT_TASK["id"],
                     progress=round(5 + 85 * (i - 1) / len(parts), 1),
                     message="识别中 %d/%d 段…" % (i, len(parts)))
            js = call_minimax(path, language)
            for seg in js.get("segments", []):
                words.append({
                    "start": round(float(seg.get("start", 0)) + offset, 3),
                    "end": round(float(seg.get("end", 0)) + offset, 3),
                    "text": (seg.get("text") or "").strip(),
                })

        set_task(CURRENT_TASK["id"], progress=93, message="正在合并断句…")
        cues = merge_cues(words)
        set_task(CURRENT_TASK["id"], progress=97, message="正在写入文件…")
        return cues, render_srt(cues), duration
    finally:
        remove_dir(workdir)


CURRENT_TASK = {"id": None}


# ---------------------------------------------------------------- 本地转写
def local_asr_status():
    """本地转写是否可用，以及不可用的原因。"""
    if not os.path.isfile(LOCAL_ASR_PY):
        return {"available": False,
                "reason": "未找到本地转写环境：%s" % LOCAL_ASR_PY}
    if not os.path.isfile(LOCAL_ASR_SCRIPT):
        return {"available": False,
                "reason": "未找到本地转写脚本：%s" % LOCAL_ASR_SCRIPT}
    if LOCAL_MODEL == "paraformer":
        model = os.path.join(LOCAL_ASR_ROOT, "models", "paraformer", "model.int8.onnx")
        tokens = os.path.join(LOCAL_ASR_ROOT, "models", "paraformer", "tokens.txt")
    else:
        model = os.path.join(LOCAL_ASR_ROOT, "models", "sense-voice", "model_q8.onnx")
        tokens = os.path.join(LOCAL_ASR_ROOT, "models", "sense-voice", "tokens.txt")
    if not os.path.isfile(model):
        return {"available": False, "model": LOCAL_MODEL,
                "reason": "未找到本地模型（%s）：%s" % (LOCAL_MODEL, model)}
    if not os.path.isfile(tokens):
        return {"available": False, "model": LOCAL_MODEL,
                "reason": "未找到词表文件：%s" % tokens}
    if IS_WIN:
        # Windows 上解释器存在不代表依赖已装好：便携包的依赖是解压进
        # site-packages 的，没跑过「安装依赖.bat」时这里会是空的。
        sp = os.path.join(os.path.dirname(os.path.dirname(LOCAL_ASR_PY)),
                          "Lib", "site-packages", "sherpa_onnx")
        if not os.path.isdir(sp):
            return {"available": False,
                    "reason": "本地转写依赖未安装，请先运行「安装依赖.bat」"}
    return {"available": True, "reason": "", "root": LOCAL_ASR_ROOT,
            "model": LOCAL_MODEL}


def generate_subtitle_local(audio_path, language="zh"):
    """本地 SenseVoice 识别，返回 (cues, srt_text, duration)。

    与云端 generate_subtitle 返回结构完全一致，前端无需区分。
    进度通过 CURRENT_TASK 实时回传。
    """
    st = local_asr_status()
    if not st["available"]:
        raise RuntimeError(st["reason"])

    tid = CURRENT_TASK["id"]
    lang = language if language in ("auto", "zh", "en", "ja", "ko", "yue") else "zh"
    set_task(tid, progress=LOCAL_PROGRESS_BASE, message="正在加载本地模型…")

    cmd = [LOCAL_ASR_PY, LOCAL_ASR_SCRIPT, audio_path,
           "--language", lang, "--model", LOCAL_MODEL]
    try:
        proc = subprocess.Popen(
            cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE,
            text=True, bufsize=1, env=dict(os.environ))
    except OSError as exc:
        raise RuntimeError("无法启动本地转写进程：%s" % exc)

    cues, duration, final = [], 0.0, None
    try:
        for line in proc.stdout:
            line = line.strip()
            if not line:
                continue
            try:
                msg = json.loads(line)
            except ValueError:
                continue
            if msg.get("type") == "progress":
                done, total = msg.get("done", 0), msg.get("total", 1) or 1
                pct = LOCAL_PROGRESS_BASE + LOCAL_PROGRESS_SPAN * done / total
                set_task(tid, progress=round(min(pct, 95), 1),
                         message="本地识别中 %d/%d 段…" % (done, total))
            elif msg.get("type") == "result":
                final = msg
                break
        proc.wait(timeout=30)
    finally:
        if proc.poll() is None:
            proc.kill()

    if final is None:
        err = (proc.stderr.read() if proc.stderr else "") or ""
        raise RuntimeError("本地转写未返回结果：%s" % err.strip()[:300])
    if not final.get("ok"):
        raise RuntimeError(final.get("error") or "本地转写失败")

    duration = float(final.get("duration") or 0.0)
    for c in final.get("cues", []):
        text = (c.get("text") or "").strip()
        if text:
            cues.append({"start": float(c.get("start", 0)),
                         "end": float(c.get("end", 0)), "text": text})

    set_task(tid, progress=97, message="正在写入文件…")
    return cues, render_srt(cues), duration


END_PUNCT = "。！？；…"
CLOSERS = "”』」）)》〉】"
MAX_CHARS = 34
MAX_DUR = 9.0
GAP = 0.6


def merge_cues(words):
    """把词级时间戳合并成自然句子。"""
    merged, buf, b_start, b_end = [], [], None, None
    for w in words:
        text = w["text"].strip()
        if not text:
            continue
        st, en = w["start"], w["end"]
        if buf:
            gap = st - b_end
            soft = buf[-1][-1] in "，、,：" or buf[-1][-1].isalnum()
            hard = (gap > GAP or (b_end - b_start) > MAX_DUR
                    or sum(len(x) for x in buf) >= MAX_CHARS)
            if hard and (soft or sum(len(x) for x in buf) >= MAX_CHARS or gap > 1.5):
                merged.append({"start": b_start, "end": b_end, "text": "".join(buf)})
                buf, b_start = [], None
        if b_start is None:
            b_start = st
        buf.append(text)
        b_end = en
        joined = "".join(buf)
        if joined and (joined[-1] in END_PUNCT or joined[-1] in CLOSERS) and len(joined) >= 6:
            merged.append({"start": b_start, "end": b_end, "text": joined})
            buf, b_start = [], None
    if buf:
        merged.append({"start": b_start, "end": b_end, "text": "".join(buf)})

    def clean(t):
        t = re.sub(r"\s+", "", t)
        return re.sub(r"^[,，。、；：！？]+", "", t).strip()

    out = [{"start": m["start"], "end": m["end"], "text": clean(m["text"])} for m in merged]
    return [m for m in out if m["text"] and len(m["text"]) > 1]


def render_srt(cues):
    blocks = []
    for i, c in enumerate(cues, 1):
        blocks.append("%d\n%s --> %s\n%s\n" % (
            i, srt_stamp(c["start"]).replace(".", ","),
            srt_stamp(c["end"]).replace(".", ","), c["text"]))
    return "\n".join(blocks)


def run_job(tid, audio_path, language, engine="cloud"):
    """后台生成字幕。

    engine: ``cloud`` 走 MiniMax 云端识别；``local`` 走本机 SenseVoice。
    两条链路共用同一套任务状态与 SRT 写出逻辑，前端无差别。
    """
    CURRENT_TASK["id"] = tid
    try:
        set_task(tid, status="running", progress=2, message="准备中…")
        if engine == "local":
            cues, srt_text, duration = generate_subtitle_local(audio_path, language)
        else:
            cues, srt_text, duration = generate_subtitle(audio_path, language)
        srt_path = os.path.splitext(audio_path)[0] + ".srt"
        with open(srt_path, "w", encoding="utf-8") as fh:
            fh.write(srt_text)
        set_task(tid, status="done", progress=100,
                 message="完成，共 %d 条字幕" % len(cues),
                 files={"srt": srt_path}, engine=engine,
                 duration=duration, count=len(cues))
    except Exception as exc:                              # noqa: BLE001
        set_task(tid, status="error", message=str(exc)[:400], engine=engine)


# ---------------------------------------------------------------- HTTP

class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *_a):
        pass

    # -- 工具 --
    def _json(self, obj, code=200):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store, must-revalidate")
        self.end_headers()
        self.wfile.write(body)

    def _send(self, data, ctype, code=200, filename=None):
        if isinstance(data, str):
            data = data.encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        # 页面是单文件应用，禁用缓存以保证改动即时生效
        self.send_header("Cache-Control", "no-store, no-cache, must-revalidate, max-age=0")
        self.send_header("Pragma", "no-cache")
        self.send_header("Expires", "0")
        self.send_header("Content-Length", str(len(data)))
        if filename:
            quoted = urllib.parse.quote(filename)
            self.send_header("Content-Disposition",
                             "attachment; filename*=UTF-8''" + quoted)
        self.send_header("Accept-Ranges", "bytes")
        self.end_headers()
        self.wfile.write(data)

    def _body(self):
        n = int(self.headers.get("Content-Length") or 0)
        return json.loads(self.rfile.read(n) or b"{}")

    # ---------- 配置：保存 / 测试 ----------
    def _save_config(self):
        """保存 API Key 与模型。
        传 key 才更新 Key（留空表示不改，避免误清空）；model 同理。"""
        global MINIMAX_KEY, ASR_MODEL
        data = self._body()
        global LOCAL_MODEL
        key = (data.get("key") or "").strip()
        model = (data.get("model") or "").strip()
        local_model = (data.get("localModel") or "").strip()
        changed = []
        if key:
            MINIMAX_KEY = key
            _write_file(APIKEY_FILE, key)
            changed.append("API Key")
        if model:
            # 模型名只允许字母数字点连字符，防止写入异常内容
            if not re.match(r"^[A-Za-z0-9._\-]{1,64}$", model):
                return self._json({"error": "模型名只能包含字母、数字、点、下划线、连字符"}, 400)
            ASR_MODEL = model
            _write_file(MODEL_FILE, model)
            changed.append("模型")
        if local_model:
            if local_model not in LOCAL_MODELS:
                return self._json({"error": "未知的本地模型：%s" % local_model}, 400)
            LOCAL_MODEL = local_model
            _write_file(LOCAL_MODEL_FILE, local_model)
            changed.append("本地模型")
        if not changed:
            return self._json({"error": "没有需要保存的内容"}, 400)
        print("[%s] 配置已更新：%s" % (time.strftime("%H:%M:%S"), "、".join(changed)))
        return self._json({
            "ok": True, "changed": changed,
            "hasKey": bool(MINIMAX_KEY), "keyMasked": mask_key(MINIMAX_KEY),
            "model": ASR_MODEL, "localModel": LOCAL_MODEL,
        })

    def _test_config(self):
        """用给定（或已保存的）Key 与模型发一次轻量请求验证有效性。
        不传 key 时用已保存的；这样既能测新填的，也能测现有的。"""
        data = self._body()
        key = (data.get("key") or "").strip() or MINIMAX_KEY
        model = (data.get("model") or "").strip() or ASR_MODEL
        if not key:
            return self._json({"ok": False, "error": "未填写 API Key"}, 400)
        # 生成一段极短静音 WAV（约 0.2s），体积小、不产生实际费用
        import wave as _wave
        tmp = os.path.join(TEMP_ROOT, "probe-%s.wav" % uuid.uuid4().hex[:8])
        os.makedirs(TEMP_ROOT, exist_ok=True)
        try:
            with _wave.open(tmp, "wb") as wf:
                wf.setnchannels(1)
                wf.setsampwidth(2)
                wf.setframerate(16000)
                wf.writeframes(b"\x00\x00" * 3200)          # 0.2s 静音
            # 用 globals() 显式改模块级变量 —— 直接赋值会被 Python 当成局部变量
            saved = (globals()["MINIMAX_KEY"], globals()["ASR_MODEL"])
            globals()["MINIMAX_KEY"] = key
            globals()["ASR_MODEL"] = model
            try:
                call_minimax(tmp, "zh")
            finally:
                globals()["MINIMAX_KEY"], globals()["ASR_MODEL"] = saved
            return self._json({"ok": True, "model": model,
                               "message": "连接成功，Key 与模型可用"})
        except Exception as exc:                              # noqa: BLE001
            msg = str(exc)
            # 把常见的 HTTP 错误翻译成人话
            if "401" in msg or "403" in msg:
                hint = "API Key 无效或已过期"
            elif "429" in msg:
                hint = "请求过于频繁或余额不足"
            elif "404" in msg:
                hint = "模型不存在：%s" % model
            else:
                hint = msg[:200]
            return self._json({"ok": False, "error": hint, "detail": msg[:400]}, 200)
        finally:
            try:
                os.remove(tmp)
            except OSError:
                pass

    # -- 路由 --
    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        path = parsed.path
        q = urllib.parse.parse_qs(parsed.query)
        try:
            if path in ("/", "/index.html"):
                return self._send(open(os.path.join(HERE, "index.html"),
                                       encoding="utf-8").read(), "text/html; charset=utf-8")
            if path == "/api/config":
                local = local_asr_status()
                return self._json({
                    "hasKey": bool(MINIMAX_KEY),
                    # 脱敏：只让前端能确认「填的是哪把 Key」，不回传原文
                    "keyMasked": mask_key(MINIMAX_KEY),
                    "model": ASR_MODEL,
                    "defaultModel": DEFAULT_MODEL,
                    "version": VERSION, "cwd": HERE,
                    "codeVersion": CODE_VERSION,
                    # 前端据此判断是否支持本地模型切换（旧服务没有这两个字段）
                    "localModelUI": True,
                    # 标点后处理模型（仅 Paraformer 需要；缺失时退化无标点）
                    "punctModel": os.path.isfile(os.path.join(
                        LOCAL_ASR_ROOT, "models", "punct", "model.int8.onnx")),
                    # 本地转写（SenseVoice）是否就绪
                    "localAsr": {"available": local["available"],
                                 "reason": local.get("reason", ""),
                                 "root": LOCAL_ASR_ROOT,
                                 "model": LOCAL_MODEL,
                                 "models": list(LOCAL_MODELS)},
                })
            if path == "/api/debug":
                target = clean_path(q.get("path", [""])[0])
                err = dir_error(target)
                if err:
                    return self._json({"input": q.get("path", [""])[0],
                                       "normalized": target, "ok": False,
                                       "reason": err, "exists": os.path.exists(target),
                                       "isDir": os.path.isdir(target),
                                       "readable": os.access(target, os.R_OK)}, 200)
                names = sorted(os.listdir(target))
                exts = {}
                for n in names:
                    e = os.path.splitext(n)[1].lower() or "(无扩展名)"
                    exts[e] = exts.get(e, 0) + 1
                return self._json({
                    "input": q.get("path", [""])[0], "normalized": target, "ok": True,
                    "reason": None, "total": len(names), "exts": exts,
                    "audioExts": sorted(AUDIO_EXT),
                    "matched": sum(1 for n in names
                                   if os.path.splitext(n)[1].lower() in AUDIO_EXT),
                    "sample": names[:8],
                }, 200)
            if path == "/api/list":
                folder = clean_path(q.get("dir", [""])[0])
                err = dir_error(folder)
                if err:
                    return self._json({"dir": folder, "items": [], "error": err}, 400)
                return self._json({"dir": folder, "items": scan_folder(folder)})
            if path == "/api/dirs":
                p = clean_path(q.get("path", [""])[0])
                err = dir_error(p)
                if err:
                    return self._json({"path": p, "parent": "", "dirs": [],
                                       "error": err}, 400)
                return self._json({"path": p,
                                   "parent": os.path.dirname(p.rstrip("/")) or "/",
                                   "dirs": list_dirs(p)})
            if path == "/api/search":
                root = clean_path(q.get("root", [""])[0])
                err = dir_error(root)
                if err:
                    return self._json({"dirs": [], "error": err}, 400)
                return self._json({"dirs": search_audio(root, q.get("q", [""])[0])})
            if path == "/api/probe":
                audio = clean_path(q.get("path", [""])[0])
                if not os.path.isfile(audio):
                    return self._json({"error": "文件不存在：%s" % audio}, 404)
                sub = find_subtitle(audio)
                cues = read_subtitle(sub) if sub else []
                duration = probe_duration(audio)
                doc = find_doc(audio)
                return self._json({
                    "audio": audio, "subtitle": sub, "hasSubtitle": bool(sub),
                    "duration": duration, "cues": cues,
                    "doc": doc, "docName": os.path.basename(doc) if doc else "",
                })
            if path == "/api/doc":
                return self._read_doc(clean_path(q.get("path", [""])[0]))
            if path == "/api/docpages":
                return self._doc_pages(clean_path(q.get("path", [""])[0]))
            if path == "/api/task":
                return self._json(get_task(q.get("id", [""])[0]))
            if path == "/api/state":
                with STATE_LOCK:
                    return self._json(state_load())
            if path == "/media":
                return self._serve_file(clean_path(q.get("path", [""])[0]), partial=True)
            if path == "/download":
                return self._serve_file(clean_path(q.get("path", [""])[0])), None
            if path == "/api/export":
                return self._export(clean_path(q.get("path", [""])[0]),
                                    (q.get("format", ["srt"])[0] or "srt").lower())
            return self._json({"error": "not found"}, 404)
        except Exception as exc:                          # noqa: BLE001
            return self._json({"error": str(exc)}, 500)

    def do_POST(self):
        parsed = urllib.parse.urlparse(self.path)
        try:
            if parsed.path == "/api/config":
                return self._save_config()
            if parsed.path == "/api/config/test":
                return self._test_config()
            if parsed.path == "/api/state":
                return self._json(state_update(self._body()))
            if parsed.path == "/api/generate":
                data = self._body()
                audio = clean_path(data.get("path", ""))
                if not os.path.isfile(audio):
                    return self._json({"error": "文件不存在：%s" % audio}, 400)
                engine = (data.get("engine") or "cloud").strip()
                if engine not in ("cloud", "local"):
                    return self._json({"error": "未知的转写引擎：%s" % engine}, 400)
                if engine == "cloud" and not MINIMAX_KEY:
                    return self._json({"error": "服务端未配置 MINIMAX_API_KEY"}, 400)
                if engine == "local":
                    st = local_asr_status()
                    if not st["available"]:
                        return self._json({"error": st["reason"]}, 400)
                # 已有字幕时不重复生成，避免无意义的 API 开销
                existing = find_subtitle(audio)
                if existing and data.get("force") is not True:
                    return self._json({
                        "error": "该音频已有字幕：%s" % os.path.basename(existing),
                        "hasSubtitle": True, "subtitle": existing,
                    }, 409)
                tid = uuid.uuid4().hex[:12]
                stamp = time.strftime("%H:%M:%S")
                print("[%s] 手动触发生成（%s）：%s"
                      % (stamp, "本地" if engine == "local" else "云端",
                         os.path.basename(audio)))
                with TASK_LOCK:
                    TASKS[tid] = {"id": tid, "status": "queued", "progress": 0,
                                  "message": "排队中", "files": {},
                                  "engine": engine}
                threading.Thread(target=run_job,
                                 args=(tid, audio, data.get("language", "zh"), engine),
                                 daemon=True).start()
                return self._json({"taskId": tid, "engine": engine})
            if parsed.path == "/api/upload":
                return self._handle_upload()
            return self._json({"error": "not found"}, 404)
        except Exception as exc:                          # noqa: BLE001
            return self._json({"error": str(exc)}, 500)

    # -- 上传（拖入文件但拿不到真实路径时的兜底） --
    def _handle_upload(self):
        ctype = self.headers.get("Content-Type", "")
        if "multipart/form-data" not in ctype:
            return self._json({"error": "需要 multipart/form-data"}, 400)
        m = re.search(r'boundary="?([^";]+)"?', ctype)
        if not m:
            return self._json({"error": "缺少 boundary"}, 400)
        raw = self.rfile.read(int(self.headers.get("Content-Length") or 0))
        chunks = raw.split(("--" + m.group(1)).encode())
        uploads = os.path.join(HERE, "uploads")
        os.makedirs(uploads, exist_ok=True)
        saved = []
        for chunk in chunks:
            if b"filename=" not in chunk or b"\r\n\r\n" not in chunk:
                continue
            head, _, body = chunk.partition(b"\r\n\r\n")
            body = body.rsplit(b"\r\n", 1)[0]
            name = re.search(rb'filename="([^"]*)"', head)
            if not name:
                continue
            fname = os.path.basename(name.group(1).decode("utf-8", "replace"))
            if not fname:
                continue
            dst = os.path.join(uploads, fname)
            open(dst, "wb").write(body)
            saved.append(dst)
        if not saved:
            return self._json({"error": "未解析到文件"}, 400)
        return self._json({"files": saved})

    # -- 讲稿读取 --
    def _doc_pages(self, path):
        """把 PDF 讲稿逐页转成 PNG，返回页图 URL 列表。

        浏览器对 PDF 内嵌预览的支持不一致（有的直接下载或开新窗口），
        转成图片后可用 <img> 100% 在当前页显示。按文件修改时间 + 大小做缓存键，
        命中缓存就不再重复转换。
        """
        path = clean_path(path)
        if not os.path.isfile(path):
            return self._json({"error": "文件不存在"}, 404)
        if not path.lower().endswith(".pdf"):
            return self._json({"error": "仅支持 PDF"}, 400)
        try:
            st = os.stat(path)
        except OSError as exc:
            return self._json({"error": str(exc)}, 500)
        import hashlib
        key = hashlib.md5(("%s|%d|%d" % (path, st.st_size, st.st_mtime_ns)).encode("utf-8")).hexdigest()
        outdir = os.path.join(TEMP_ROOT, "docpages", key)
        pages = []
        if os.path.isdir(outdir):
            pages = sorted(f for f in os.listdir(outdir) if f.endswith(".png"))
        if not pages:
            try:
                os.makedirs(outdir, exist_ok=True)
                # pdftoppm 输出 p-1.png / p-2.png ...（90 DPI 兼顾清晰度与体积）
                subprocess.run(
                    ["pdftoppm", "-png", "-r", "90", path, os.path.join(outdir, "p")],
                    check=True, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE,
                    timeout=180,
                )
                pages = sorted(f for f in os.listdir(outdir) if f.endswith(".png"))
            except FileNotFoundError:
                return self._json({"error": "缺少 pdftoppm，无法转换 PDF"}, 500)
            except subprocess.CalledProcessError as exc:
                return self._json({"error": "PDF 转换失败：%s" %
                                   exc.stderr.decode("utf-8", "replace")[:200]}, 500)
            except subprocess.TimeoutExpired:
                return self._json({"error": "PDF 转换超时（页数过多）"}, 500)
        if not pages:
            return self._json({"error": "PDF 没有可显示的页面"}, 500)
        return self._json({
            "name": os.path.basename(path),
            "count": len(pages),
            "pages": ["/media?path=" + urllib.parse.quote(os.path.join(outdir, f))
                      for f in pages],
        })

    def _read_doc(self, path):
        """读取讲稿内容，返回纯文本 + 元信息，供页内阅读面板使用。"""
        path = clean_path(path)
        if not os.path.isfile(path):
            return self._json({"error": "讲稿不存在"}, 404)
        ext = os.path.splitext(path)[1].lower()
        if ext not in DOC_EXT:
            return self._json({"error": "不支持的讲稿格式：%s" % ext}, 400)
        name = os.path.basename(path)
        try:
            size = os.path.getsize(path)
        except OSError:
            size = 0
        # 非文本类不读内容，只回元信息。区分 pdf / image：
        # pdf 要用 <iframe> 内嵌（<img> 无法显示 PDF），图片才用 <img>
        if ext not in DOC_INLINE:
            kind = "pdf" if ext == ".pdf" else "image"
            return self._json({"name": name, "ext": ext, "kind": kind,
                               "url": "/media?path=" + urllib.parse.quote(path),
                               "size": size})
        try:
            with open(path, "r", encoding="utf-8", errors="replace") as fh:
                raw = fh.read()
        except OSError as exc:
            return self._json({"error": "读取失败：%s" % exc}, 500)
        text = raw
        if ext == ".html" or ext == ".htm":
            # 去掉标签，保留可读文本
            text = re.sub(r"(?is)<(script|style)[^>]*>.*?</\1>", " ", raw)
            text = re.sub(r"(?s)<[^>]+>", " ", text)
            text = (text.replace("&nbsp;", " ").replace("&amp;", "&")
                        .replace("&lt;", "<").replace("&gt;", ">")
                        .replace("&quot;", '"').replace("&#39;", "'"))
        return self._json({"name": name, "ext": ext, "kind": "text",
                           "text": text, "size": size,
                           "url": "/media?path=" + urllib.parse.quote(path)})

    # -- 文件服务 --
    def _export(self, path, fmt):
        """按格式导出字幕：现场从 .srt 转换，不在音频目录落地任何文件。"""
        if not path or not os.path.isfile(path):
            return self._json({"error": "文件不存在"}, 404)
        if not path.lower().endswith((".srt", ".vtt")):
            return self._json({"error": "仅支持字幕文件"}, 400)
        try:
            data, ext, mime = build_export(path, fmt)
        except ValueError as exc:
            return self._json({"error": str(exc)}, 400)
        except OSError as exc:
            return self._json({"error": "读取失败：%s" % exc}, 500)
        stem = os.path.splitext(os.path.basename(path))[0]
        # RFC 5987：中文文件名在部分浏览器下需转义才能正确落盘
        name = stem + ext
        quoted = urllib.parse.quote(name)
        self.send_response(200)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Content-Disposition",
                         "attachment; filename*=UTF-8''%s" % quoted)
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def _serve_file(self, path, partial=False):
        path = clean_path(path)
        if not os.path.isfile(path):
            return self._json({"error": "文件不存在"}, 404)
        ctype = mimetypes.guess_type(path)[0] or "application/octet-stream"
        if path.endswith(".srt"):
            ctype = "text/plain; charset=utf-8"
        size = os.path.getsize(path)
        start, end = 0, size - 1
        code = 200
        rng = self.headers.get("Range")
        if partial and rng and rng.startswith("bytes="):
            spec = rng[6:].split("-")
            try:
                start = int(spec[0]) if spec[0] else 0
                end = int(spec[1]) if len(spec) > 1 and spec[1] else size - 1
                end = min(end, size - 1)
                code = 206
            except ValueError:
                start, end, code = 0, size - 1, 200
        with open(path, "rb") as fh:
            fh.seek(start)
            data = fh.read(end - start + 1)
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Accept-Ranges", "bytes")
        if code == 206:
            self.send_header("Content-Range", "bytes %d-%d/%d" % (start, end, size))
        self.end_headers()
        self.wfile.write(data)


SKIP_DIRS = {".git", "node_modules", "__pycache__", ".tmp", ".cache",
             "venv", ".venv", "site-packages", ".Trash-0", "proc", "sys"}


def natural_key(s):
    """自然排序 key：数字段按数值比较（2026.4 < 2026.11，001 < 010 < 100）。

    返回由 (类型标记, 值, 原文) 组成的列表，保证元素间可直接比较：
      数字段 → (0, int值, 原文)
      文本段 → (1, 小写文本)
    """
    out = []
    for t in re.split(r'(\d+)', s or ''):
        if not t:
            continue
        if t.isdigit():
            out.append((0, int(t), t))
        else:
            out.append((1, t.lower(), ''))
    return out


def scan_folder(folder):
    """递归列出文件夹内（含所有子目录）的音频及字幕 / 讲稿匹配。

    与参考程序 audio-player 的 walkDir 一致：整棵目录树都在播放列表里，
    按「子目录 → 文件名」自然排序。每个音频项带 relPath / dir 字段，
    供前端展示相对路径、按目录名筛选。跳过隐藏目录与系统目录。
    """
    items = []
    if not folder or not os.path.isdir(folder):
        return items
    root = os.path.abspath(folder)
    try:
        for dirpath, dirnames, filenames in os.walk(root):
            # 原地裁剪，避免走进无关目录
            dirnames[:] = [d for d in dirnames
                           if d not in SKIP_DIRS and not d.startswith('.')]
            rel_dir = os.path.relpath(dirpath, root)
            if rel_dir == '.':
                rel_dir = ''
            for name in filenames:
                ext = os.path.splitext(name)[1].lower()
                full = os.path.join(dirpath, name)
                rel = (rel_dir + '/' + name) if rel_dir else name
                if ext in AUDIO_EXT:
                    # 复用 os.walk 已读到的文件名，避免每个音频重复扫描目录
                    sub = find_subtitle(full, filenames)
                    doc = find_doc(full, filenames)
                    items.append({"name": name, "path": full, "kind": "audio",
                                  "hasSubtitle": bool(sub), "subtitle": sub,
                                  "doc": doc,
                                  "docName": os.path.basename(doc) if doc else "",
                                  "relPath": rel.replace(os.sep, '/'),
                                  "dir": rel_dir.replace(os.sep, '/')})
                elif ext in SUB_EXT:
                    items.append({"name": name, "path": full, "kind": "subtitle",
                                  "relPath": rel.replace(os.sep, '/'),
                                  "dir": rel_dir.replace(os.sep, '/')})
    except OSError:
        pass
    # 先按子目录、再按文件名，数字按数值比较
    items.sort(key=lambda x: (natural_key(x.get("dir", "")),
                              natural_key(x.get("name", ""))))
    return items


def list_dirs(path):
    """列出子目录（供目录树导航）。"""
    out = []
    if not path or not os.path.isdir(path):
        return out
    try:
        for name in sorted(os.listdir(path), key=str.lower):
            if name in SKIP_DIRS or name.startswith("."):
                continue
            full = os.path.join(path, name)
            if os.path.isdir(full) and os.access(full, os.R_OK | os.X_OK):
                out.append({"name": name, "path": full})
    except OSError:
        pass
    return out


def search_audio(root, keyword="", limit=60):
    """在 root 下递归查找可作为扫描起点的目录，供「选择文件夹」使用。

    与递归扫描保持一致：一个目录即使顶层没有音频，只要子树里有也算候选，
    并且 count 显示的是「含子目录在内」的音频总数（点进去会全部加载）。
    全程只遍历一次目录树，字幕判断复用已读到的文件名，不做重复 IO。
    """
    root = (root or "").strip()
    if not root or not os.path.isdir(root):
        return []
    kw = (keyword or "").strip().lower()
    root_norm = os.path.normpath(root)
    direct = {}  # dirpath -> (音频数, 有字幕数)
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = [d for d in dirnames
                       if d not in SKIP_DIRS and not d.startswith(".")]
        audios = [f for f in filenames
                  if os.path.splitext(f)[1].lower() in AUDIO_EXT]
        if audios:
            with_sub = sum(1 for f in audios
                           if find_subtitle(os.path.join(dirpath, f), filenames))
            direct[dirpath] = (len(audios), with_sub)

    # 自底向上累加，得到每个目录「含子树」的音频数
    recursive = {}
    for d in sorted(direct, key=lambda p: p.count(os.sep), reverse=True):
        c, s = direct[d]
        rc, rs = recursive.get(d, (0, 0))
        total_c, total_s = c + rc, s + rs
        recursive[d] = (total_c, total_s)
        parent = os.path.dirname(d)
        if parent:
            pc, ps = recursive.get(parent, (0, 0))
            recursive[parent] = (pc + total_c, ps + total_s)

    # 候选：直接含音频的目录 + root 自身（若其子树有音频）
    candidates = set(direct)
    if recursive.get(root, (0, 0))[0] > 0:
        candidates.add(root)
    found = []
    for d in candidates:
        if kw and kw not in os.path.basename(d).lower() and kw not in d.lower():
            continue
        c, s = recursive.get(d, direct.get(d, (0, 0)))
        found.append({"name": os.path.basename(d) or d, "path": d,
                      "count": c, "withSubtitle": s,
                      "isRoot": os.path.normpath(d) == root_norm})
    # 当前目录自身排最前，其余按音频数降序
    found.sort(key=lambda x: (not x["isRoot"], -x["count"], natural_key(x["name"])))
    return found[:limit]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=8760)
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--open", action="store_true",
                    help="启动后自动打开浏览器（等端口就绪再开，避免抢跑）")
    args = ap.parse_args()

    if not MINIMAX_KEY:
        print("[警告] 未检测到 MINIMAX_API_KEY，云端生成字幕功能不可用。")
        print("       设置方式：MINIMAX_API_KEY=sk-xxx python3 server.py")
    _local = local_asr_status()
    if _local["available"]:
        print("[本地转写] SenseVoice 已就绪：%s" % _local.get("root", ""))
    else:
        print("[本地转写] 不可用：%s" % _local["reason"])
    print("=" * 56)
    print("  音频字幕播放器")
    print("  打开浏览器访问：  http://%s:%d" % (args.host, args.port))
    print("=" * 56)
    srv = ThreadingHTTPServer((args.host, args.port), Handler)
    srv.daemon_threads = True
    url = "http://%s:%d" % (args.host, args.port)
    if args.open:
        # 端口已绑定成功才开浏览器，页面不会因为服务还没起来而白屏
        threading.Timer(0.6, lambda: webbrowser.open(url)).start()
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print("\n已退出")


if __name__ == "__main__":
    main()