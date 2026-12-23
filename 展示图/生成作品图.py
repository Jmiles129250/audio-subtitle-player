#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""生成作品封面 + 展示图，共 5 张。

封面 1600×900（横版卡片），展示图 1600×1000。
风格：深色底 + 暖橙强调，瑞士风克制排版。只依赖 Pillow。
运行：python3 生成作品图.py
"""
import math
import os
from PIL import Image, ImageDraw, ImageFont, ImageFilter

OUT = os.path.dirname(os.path.abspath(__file__))
CW, CH = 1600, 900          # 封面
W, H = 1600, 1000           # 展示图

F_REG = "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc"
F_BLD = "/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc"


def f(size, bold=False):
    return ImageFont.truetype(F_BLD if bold else F_REG, size)


BG = (18, 18, 22)
BG2 = (24, 24, 29)
PANEL = (31, 31, 37)
PANEL2 = (39, 39, 46)
LINE = (58, 58, 66)
TXT = (242, 242, 245)
TX2 = (150, 150, 160)
TX3 = (104, 104, 114)
ACC = (232, 168, 124)
BLUE = (10, 132, 255)
GREEN = (48, 209, 88)


def rrect(d, box, r, fill=None, outline=None, width=1):
    d.rounded_rectangle(box, radius=r, fill=fill, outline=outline, width=width)


def text(d, xy, s, font, fill=TXT, anchor=None):
    d.text(xy, s, font=font, fill=fill, anchor=anchor)


def spaced(d, xy, s, font, gap, fill=TXT):
    """逐字绘制，手动加字间距"""
    x, y = xy
    for ch in s:
        text(d, (x, y), ch, font, fill)
        x += d.textlength(ch, font=font) + gap
    return x


def glow(im, cx, cy, r, color, strength=60):
    """柔和径向光晕"""
    layer = Image.new("RGBA", im.size, (0, 0, 0, 0))
    d = ImageDraw.Draw(layer)
    for i in range(r, 0, -4):
        a = int(strength * (1 - i / r) ** 2)
        d.ellipse((cx - i, cy - i, cx + i, cy + i), fill=(*color, a))
    layer = layer.filter(ImageFilter.GaussianBlur(30))
    im.paste(layer, (0, 0), layer)


def shadow(im, box, r=16, blur=26, alpha=110, dy=10):
    x0, y0, x1, y1 = box
    s = Image.new("RGBA", im.size, (0, 0, 0, 0))
    d = ImageDraw.Draw(s)
    d.rounded_rectangle((x0, y0 + dy, x1, y1 + dy), radius=r, fill=(0, 0, 0, alpha))
    s = s.filter(ImageFilter.GaussianBlur(blur))
    im.paste(s, (0, 0), s)


def pill(d, xy, s, fg=ACC, bg=(46, 39, 34), edge=(96, 72, 55)):
    x, y = xy
    font = f(17, True)
    bb = d.textbbox((0, 0), s, font=font)
    w = bb[2] - bb[0] + 30
    rrect(d, (x, y, x + w, y + 36), 18, fill=bg, outline=edge)
    text(d, (x + 15, y + 6), s, font, fg)
    return x + w


def play_icon(d, cx, cy, col=ACC, scale=1.0):
    s = scale
    d.polygon([(cx - 5 * s, cy - 7 * s), (cx - 5 * s, cy + 7 * s), (cx + 7 * s, cy)],
              fill=col)


def settings_icon(d, cx, cy, col=TX2):
    for yy, px in [(cy - 8, cx - 4), (cy, cx + 4), (cy + 8, cx - 7)]:
        d.line((cx - 13, yy, cx + 13, yy), fill=col, width=2)
        d.ellipse((px - 3, yy - 3, px + 3, yy + 3), fill=col)


# ================================================================ 封面
def cover():
    im = Image.new("RGB", (CW, CH), BG)
    glow(im, 1250, 430, 620, (232, 168, 124), 46)
    glow(im, 250, 780, 420, (10, 132, 255), 18)
    d = ImageDraw.Draw(im)

    # 顶部细线 + 编号
    d.line((90, 78, 1510, 78), fill=(46, 46, 54), width=1)
    text(d, (90, 96), "A U D I O   S U B T I T L E   P L A Y E R", f(15, True), TX3)
    text(d, (1510, 96), "作品展示  /  2026", f(15), TX3, anchor="ra")

    # 主标题
    spaced(d, (88, 196), "音频字幕播放器", f(78, True), 4, TXT)
    text(d, (92, 306), "本地 · 云端双引擎字幕生成", f(33, True), ACC)

    # 描述
    text(d, (92, 378), "拖入音频，自动检测字幕；没有就一键生成。", f(21), TX2)
    text(d, (92, 414), "离线识别不消耗额度，逐句高亮同步播放。", f(21), TX2)

    # 三个卖点
    cards = [
        ("01", "双引擎", "MiniMax 云端 + SenseVoice 本地"),
        ("02", "逐句高亮", "词级时间戳 · 点击跳转 · 断点续播"),
        ("03", "置顶小窗", "无边框悬浮条 · 始终在最上层"),
    ]
    y = 500
    for no, title, desc in cards:
        rrect(d, (90, y, 720, y + 96), 12, fill=(26, 26, 31), outline=(48, 48, 56))
        text(d, (112, y + 16), no, f(15, True), ACC)
        text(d, (162, y + 12), title, f(23, True), TXT)
        text(d, (162, y + 48), desc, f(16), TX3)
        y += 110

    # 技术标签
    ty = 840
    for s in ["MiniMax ASR", "SenseVoice ONNX", "sherpa-onnx", "Electron", "Python 标准库"]:
        x = pill(d, (90, ty), s, fg=TX2, bg=(28, 28, 34), edge=(46, 46, 54))
        ty += 0
        # 手动换行所有标签在一行，x 会自动累加
    # 重画为一行（上面循环 x 被重置，这里覆盖）
    d.rectangle((80, 834, 1520, 880), fill=BG)
    tx = 90
    for s in ["MiniMax ASR", "SenseVoice ONNX", "sherpa-onnx", "Electron", "Python 标准库"]:
        font = f(15)
        bb = d.textbbox((0, 0), s, font=font)
        w = bb[2] - bb[0] + 26
        rrect(d, (tx, 838, tx + w, 872), 17, fill=(28, 28, 34), outline=(46, 46, 54))
        text(d, (tx + 13, 844), s, font, TX2)
        tx += w + 10

    # 右侧：产品窗口预览
    px, py, pw, ph = 820, 190, 690, 560
    shadow(im, (px, py, px + pw, py + ph), 16, 30, 130, 14)
    rrect(d, (px, py, px + pw, py + ph), 16, fill=BG2, outline=(72, 62, 54), width=2)

    # 标题栏
    d.line((px, py + 46, px + pw, py + 46), fill=LINE)
    for i, col in enumerate([(255, 95, 86), (255, 189, 46), (40, 200, 64)]):
        d.ellipse((px + 20 + i * 18, py + 18, px + 32 + i * 18, py + 30), fill=col)
    text(d, (px + pw / 2, py + 16), "音频字幕播放器", f(15), TX2, anchor="ma")

    # 左栏
    rrect(d, (px, py + 46, px + 210, py + ph), 0, fill=(20, 20, 25))
    d.line((px + 210, py + 46, px + 210, py + ph), fill=LINE)
    rrect(d, (px + 16, py + 62, px + 194, py + 96), 8, fill=PANEL2, outline=LINE)
    text(d, (px + 30, py + 68), "扫描文件夹", f(13, True), TXT)
    for i in range(7):
        yy = py + 114 + i * 58
        on = i == 2
        if on:
            rrect(d, (px + 10, yy - 4, px + 200, yy + 44), 7, fill=(45, 38, 34))
        text(d, (px + 24, yy + 2), "0%d｜讲稿录音" % (48 - i), f(11, on), TXT if on else TX3)
        text(d, (px + 24, yy + 20), "有字幕" if i < 5 else "无字幕", f(10), TX3)

    # 右栏标题
    text(d, (px + 236, py + 66), "051｜你体内有一个被遗忘的「器官」", f(17, True), TXT)
    # 波形
    for i in range(40):
        xx = px + 236 + i * 11
        if xx > px + pw - 20:
            break
        h = 5 + abs(math.sin(i * 0.8) * math.cos(i * 0.27)) * 20
        col = ACC if i < 24 else (65, 65, 74)
        d.rounded_rectangle((xx, py + 122 - h / 2, xx + 3, py + 122 + h / 2), radius=1, fill=col)
    # 两个生成按钮
    rrect(d, (px + 236, py + 148, px + 410, py + 184), 8, fill=BLUE, outline=BLUE)
    text(d, (px + 323, py + 154), "在线生成", f(13, True), (255, 255, 255), anchor="ma")
    rrect(d, (px + 420, py + 148, px + 594, py + 184), 8, fill=PANEL2, outline=(100, 82, 66))
    text(d, (px + 507, py + 154), "本地生成", f(13, True), ACC, anchor="ma")

    # 字幕列表
    for i, (t, s, on) in enumerate([
        ("06:18", "我们一直以为，记忆储存在大脑里", False),
        ("06:26", "但最新的研究发现，事情没那么简单", True),
        ("06:34", "肠道菌群可能参与了记忆的形成", False),
        ("06:42", "这也解释了，为什么情绪会影响消化", False),
    ]):
        yy = py + 222 + i * 64
        if on:
            rrect(d, (px + 226, yy - 6, px + 670, yy + 44), 8, fill=(45, 38, 34))
            d.rounded_rectangle((px + 226, yy - 6, px + 230, yy + 44), radius=2, fill=ACC)
        text(d, (px + 242, yy + 2), t, f(11), ACC if on else TX3)
        text(d, (px + 304, yy), s[:13], f(13, on), TXT if on else TX2)
    d.line((px + 226, py + 490, px + 670, py + 490), fill=LINE)
    text(d, (px + 236, py + 504), "●  本地 SenseVoice 就绪", f(12, True), GREEN)

    return im


# ================================================================ 展示图页眉页脚
def head(d, no, title, sub):
    rrect(d, (90, 66, 300, 100), 17, fill=(44, 38, 34), outline=(90, 68, 52))
    text(d, (104, 73), no, f(16, True), ACC)
    text(d, (90, 118), title, f(48, True), TXT)
    text(d, (92, 184), sub, f(21), TX2)


def foot(d, idx):
    d.line((90, 930, 1510, 930), fill=LINE)
    text(d, (90, 948), "音频字幕播放器", f(17, True), TX3)
    text(d, (1510, 948), "作品展示  %d / 4" % idx, f(17), TX3, anchor="ra")


def base_slide():
    im = Image.new("RGB", (W, H), BG)
    glow(im, 1400, 120, 420, (232, 168, 124), 22)
    return im


# ---------------------------------------------------------------- 展示 1 双引擎
def slide1():
    im = base_slide()
    d = ImageDraw.Draw(im)
    head(d, "01  双引擎生成", "两种引擎，一键生成字幕",
         "云端识别质量更好 · 本地识别完全离线，不消耗额度")

    # 左卡：云端
    for x, title, sub, col, tag, lines in [
        (90, "在线生成", "MiniMax 云端识别", BLUE, "API Key + 网络", [
            ("长音频自动切片", "按 480 秒切分，规避 500 秒上限"),
            ("词级时间戳", "标点断句，合并为自然句"),
            ("识别质量", "中英文混合表现稳定"),
        ]),
        (810, "本地生成", "SenseVoice 离线识别", ACC, "无需 Key · 无需网络", [
            ("模型", "sherpa-onnx + SenseVoice ONNX"),
            ("运行方式", "独立 venv，子进程 JSON 行协议"),
            ("速度", "纯 CPU，10 分钟音频约 30 秒"),
        ]),
    ]:
        shadow(im, (x, 244, x + 700, 880), 16)
        rrect(d, (x, 244, x + 700, 880), 16, fill=BG2, outline=LINE, width=2)
        rrect(d, (x, 244, x + 700, 306), 16, fill=(28, 28, 34))
        d.line((x, 306, x + 700, 306), fill=LINE)
        d.ellipse((x + 26, 262, x + 38, 274), fill=col)
        text(d, (x + 52, 258), title, f(25, True), TXT)
        text(d, (x + 52, 288), sub, f(15), TX2)
        # 标签
        font = f(14)
        bb = d.textbbox((0, 0), tag, font=font)
        tw = bb[2] - bb[0] + 24
        rrect(d, (x + 700 - tw - 24, 264, x + 676, 296), 16,
              fill=(38, 38, 45), outline=(70, 70, 80))
        text(d, (x + 700 - tw - 12, 270), tag, font, TX2)

        y = 340
        for k, v in lines:
            text(d, (x + 28, y), k, f(16, True), ACC if col == ACC else BLUE)
            text(d, (x + 28, y + 28), v, f(15), TX2)
            y += 86

        # 进度条示意
        text(d, (x + 28, 806), "生成进度", f(14), TX3)
        rrect(d, (x + 28, 836, x + 672, 848), 6, fill=(58, 58, 66))
        rrect(d, (x + 28, 836, x + 28 + int(644 * 0.78), 848), 6, fill=col)
        text(d, (x + 672, 814), "78%", f(14, True), col, anchor="ra")

    foot(d, 1)
    return im


# ---------------------------------------------------------------- 展示 2 字幕同步
def slide2():
    im = base_slide()
    d = ImageDraw.Draw(im)
    head(d, "02  字幕同步", "逐句高亮，读得清楚",
         "播放到哪一句，哪一句就亮起 · 自动滚动 · 点击任意行跳转")

    box = (90, 244, 1510, 890)
    shadow(im, box, 18)
    rrect(d, box, 18, fill=BG2, outline=LINE, width=2)

    # 左侧时间轴
    d.line((140, 320, 140, 850), fill=LINE, width=2)
    for i in range(6):
        y = 340 + i * 90
        on = i == 3
        d.ellipse((130, y - 6, 150, y + 14), fill=ACC if on else (60, 60, 68))
        text(d, (170, y - 6), "0%d:%02d" % (6, 12 + i * 8), f(15), ACC if on else TX3)

    lines = [
        "我们一直以为，记忆只存在于大脑",
        "这个观点，正在被新的研究改写",
        "你的肠道里，住着数以万亿的细菌",
        "它们通过神经，与大脑持续对话",
        "这条通道，被科学家称为肠脑轴",
        "所以情绪低落时，胃口也会变差",
    ]
    y = 322
    for i, s in enumerate(lines):
        on = i == 3
        if on:
            rrect(d, (300, y - 10, 1450, y + 60), 14, fill=(48, 40, 34),
                  outline=(110, 78, 56), width=2)
        text(d, (330, y + 4), s, f(26 if on else 21, on),
             TXT if on else (TX2 if i in (2, 4) else TX3))
        if on:
            d.rounded_rectangle((330, y + 46, 620, y + 50), radius=2, fill=ACC)
        y += 90

    rrect(d, (1220, 268, 1450, 304), 17, fill=(38, 38, 45), outline=(70, 70, 80))
    text(d, (1335, 276), "词级时间戳", f(15, True), ACC, anchor="ma")
    foot(d, 2)
    return im


# ---------------------------------------------------------------- 展示 3 置顶小窗
def slide3():
    im = base_slide()
    d = ImageDraw.Draw(im)
    head(d, "03  置顶小窗", "字幕跟着你走",
         "无边框 · 真透明 · 始终置顶 · 可在任意窗口上方显示")

    rrect(d, (90, 244, 1510, 890), 18, fill=(28, 34, 44), outline=LINE, width=2)
    rrect(d, (140, 300, 940, 810), 12, fill=(36, 40, 48), outline=(70, 76, 88))
    d.line((140, 344, 940, 344), fill=(60, 66, 78))
    text(d, (170, 314), "浏览器 / 文档 / 任意程序", f(17), (130, 138, 150))
    text(d, (190, 430), "正在阅读：一篇很长的文章…", f(24), (105, 112, 124))
    text(d, (190, 494), "而字幕，始终悬浮在最上层。", f(24), (105, 112, 124))

    sx, sy, sw, sh = 660, 630, 800, 150
    shadow(im, (sx, sy, sx + sw, sy + sh), 16, 30, 150)
    rrect(d, (sx, sy, sx + sw, sy + sh), 16, fill=(30, 30, 36),
          outline=(85, 70, 58), width=2)
    # 右上角
    d.polygon([(sx + sw - 96, sy + 22), (sx + sw - 88, sy + 14), (sx + sw - 80, sy + 22)],
              outline=TX3)
    d.line((sx + sw - 88, sy + 22, sx + sw - 88, sy + 30), fill=TX3, width=2)
    d.ellipse((sx + sw - 64, sy + 14, sx + sw - 52, sy + 26), outline=TX3, width=2)
    d.pieslice((sx + sw - 64, sy + 14, sx + sw - 52, sy + 26), 180, 360, fill=(30, 30, 36))
    bd = sx + sw - 30
    d.line((bd - 5, sy + 15, bd + 5, sy + 25), fill=TX3, width=2)
    d.line((bd + 5, sy + 15, bd - 5, sy + 25), fill=TX3, width=2)

    text(d, (sx + 34, sy + 24), "它们通过神经，与大脑持续对话", f(19), TX3)
    text(d, (sx + 34, sy + 54), "这条通道，被科学家称为「肠脑轴」", f(23, True), ACC)
    text(d, (sx + 34, sy + 88), "所以情绪低落时，胃口也会变差", f(19), TX3)
    rrect(d, (sx, sy + sh - 4, sx + sw, sy + sh), 0, fill=(60, 60, 68))
    rrect(d, (sx, sy + sh - 4, sx + int(sw * 0.62), sy + sh), 0, fill=ACC)

    # 标注（面板内）
    d.line((sx + sw - 40, sy - 8, 1330, sy - 60), fill=ACC, width=2)
    text(d, (1336, sy - 78), "无边框", f(17, True), ACC)
    d.line((sx, sy + 150, 470, sy + 220), fill=BLUE, width=2)
    text(d, (300, sy + 224), "可拖动 · 可缩放", f(17, True), BLUE)
    foot(d, 3)
    return im


# ---------------------------------------------------------------- 展示 4 讲稿与设置
def slide4():
    im = base_slide()
    d = ImageDraw.Draw(im)
    head(d, "04  讲稿与设置", "音频与文字，一起看",
         "同目录讲稿自动识别 · 缩放跟随 · Key 与模型随时可改")

    # 左：讲稿
    shadow(im, (90, 244, 820, 890), 16)
    rrect(d, (90, 244, 820, 890), 16, fill=BG2, outline=LINE, width=2)
    text(d, (120, 268), "讲稿", f(22, True), ACC)
    text(d, (790, 270), "−  100%  +", f(15), TX2, anchor="ra")
    d.line((90, 306, 820, 306), fill=LINE)
    paras = [
        ("一个被遗忘的器官", 25, True),
        ("我们习惯把记忆想象成大脑里的档案柜。", 18, False),
        ("但越来越多证据表明，记忆不只属于大脑。", 18, False),
        ("", 0, False),
        ("肠道中数以万亿的微生物，通过迷走神经", 18, False),
        ("与中枢神经系统持续对话。", 18, False),
        ("", 0, False),
        ("这条双向通道，被称为「肠脑轴」。", 20, True),
    ]
    y = 336
    for s, size, strong in paras:
        if s:
            text(d, (120, y), s, f(size, strong), ACC if strong and size > 20 else TXT if strong else TX2)
        y += size + 18
    rrect(d, (112, 790, 798, 836), 9, fill=(45, 38, 34), outline=(110, 78, 56))
    text(d, (132, 800), "●  正在跟随播放位置", f(16, True), ACC)

    # 右：设置
    shadow(im, (850, 244, 1510, 890), 16)
    rrect(d, (850, 244, 1510, 890), 16, fill=BG2, outline=LINE, width=2)
    text(d, (882, 268), "识别设置", f(22, True), TXT)
    d.line((850, 306, 1510, 306), fill=LINE)
    text(d, (882, 334), "API Key", f(16, True), TX2)
    rrect(d, (882, 366, 1478, 412), 9, fill=(17, 17, 21), outline=LINE)
    text(d, (900, 377), "sk-cp-••••••••••••••••", f(16), TX3)
    text(d, (882, 424), "当前：sk-cp-…••••", f(13), TX3)
    text(d, (882, 470), "识别模型", f(16, True), TX2)
    rrect(d, (882, 502, 1478, 548), 9, fill=(17, 17, 21), outline=BLUE, width=2)
    text(d, (900, 513), "asr-1.0", f(16), TXT)
    text(d, (882, 562), "本地转写：就绪  ·  SenseVoice ONNX", f(14, True), GREEN)
    rrect(d, (882, 610, 1478, 660), 9, fill=(24, 52, 34), outline=(48, 120, 70))
    text(d, (900, 622), "✓  连接成功，Key 与模型可用", f(15, True), GREEN)
    rrect(d, (882, 694, 1150, 742), 9, fill=PANEL2, outline=LINE)
    text(d, (1016, 706), "测试连接", f(15, True), TXT, anchor="ma")
    rrect(d, (1170, 694, 1478, 742), 9, fill=BLUE, outline=BLUE)
    text(d, (1324, 706), "保存", f(15, True), (255, 255, 255), anchor="ma")
    text(d, (882, 790), "云端与本地随时切换，设置即时生效", f(14), TX3)

    foot(d, 4)
    return im


def main():
    jobs = [
        (cover, "0-作品封面.png"),
        (slide1, "1-双引擎字幕生成.png"),
        (slide2, "2-字幕逐句高亮.png"),
        (slide3, "3-置顶悬浮字幕窗.png"),
        (slide4, "4-讲稿与识别设置.png"),
    ]
    for fn, name in jobs:
        im = fn()
        path = os.path.join(OUT, name)
        im.save(path, "PNG", optimize=True)
        print("✓ %-24s %5.0f KB  %dx%d" %
              (name, os.path.getsize(path) / 1024, im.width, im.height))
    print("\n完成：1 张封面 + 4 张展示图，均 < 5MB。")


if __name__ == "__main__":
    main()
