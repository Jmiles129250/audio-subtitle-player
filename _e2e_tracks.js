/**
 * E2E 测试：音频字幕播放器 —— 曲目切换（上一个/下一个音频）+ 左侧列表当前位置
 * 方法：jsdom 载入真实 HTML → 拦截 fetch 返回真实目录数据 → 派发真实事件 → 断言可观察状态
 * 运行：NODE_PATH=<node_modules> node _e2e_tracks.js
 */
const fs = require("fs");
const path = require("path");
const { JSDOM, VirtualConsole } = require("jsdom");

const DIR = __dirname;
const HTML_PATH = path.join(DIR, "index.html");

let pass = 0, fail = 0;
const failures = [];
function ok(cond, name, detail) {
  if (cond) { pass++; console.log("  ✓ " + name); }
  else { fail++; failures.push(name + (detail ? " → " + detail : "")); console.log("  ✗ " + name + (detail ? " → " + detail : "")); }
}
function eq(a, b, name) { ok(a === b, name, "got=" + JSON.stringify(a) + " want=" + JSON.stringify(b)); }
const sleep = ms => new Promise(r => setTimeout(r, ms));

// 模拟目录：3 个音频 + 1 个字幕文件，顺序按文件名字典序
const D = "/data/usershare/音乐/专辑A";
const FILES = [
  { kind: "audio", name: "01 开场.mp3", path: D + "/01 开场.mp3", hasSubtitle: true,
    doc: D + "/01 开场.md", docName: "01 开场.md" },
  { kind: "audio", name: "02 主体.mp3", path: D + "/02 主体.mp3", hasSubtitle: true,
    doc: D + "/02 主体.md", docName: "02 主体.md" },
  { kind: "audio", name: "03 收尾.mp3", path: D + "/03 收尾.mp3", hasSubtitle: false, doc: "" },
  { kind: "subtitle", name: "01 开场.srt", path: D + "/01 开场.srt" },
];
const DOC_TEXT = "# 开场讲稿\n\n## 第一节\n\n这是**讲稿正文**。\n\n> 引用一句话\n\n- 要点一\n- 要点二\n";

(async () => {
const html = fs.readFileSync(HTML_PATH, "utf8");

/* ---------------- 语法校验 ---------------- */
const allScripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(m => m[1]);
const scriptSrc = allScripts[allScripts.length - 1];   // 最后一个才是主逻辑脚本
try { new Function(scriptSrc); console.log("✓ 语法校验通过"); pass++; }
catch (e) { console.log("✗ 语法错误: " + e.message); fail++; failures.push("syntax: " + e.message); }

const dom = new JSDOM(html, {
  runScripts: "dangerously",
  pretendToBeVisual: true,
  url: "http://localhost/index.html",
  virtualConsole: new VirtualConsole(),
  beforeParse(window) {
    const proto = window.HTMLMediaElement.prototype;
    proto.play = function () {
      Object.defineProperty(this, "paused", { value: false, configurable: true });
      this.dispatchEvent(new window.Event("play"));
      return Promise.resolve();
    };
    proto.pause = function () {
      Object.defineProperty(this, "paused", { value: true, configurable: true });
      this.dispatchEvent(new window.Event("pause"));
    };
    proto.load = function () {};
    Object.defineProperty(proto, "duration", { get() { return 300; }, configurable: true });
    // 模拟媒体就绪：设置 src 后异步派发 canplay
    let srcSetter = Object.getOwnPropertyDescriptor(window.HTMLMediaElement.prototype, "src");
    Object.defineProperty(proto, "src", {
      configurable: true,
      get() { return srcSetter && srcSetter.get ? srcSetter.get.call(this) : ""; },
      set(v) {
        if (srcSetter && srcSetter.set) srcSetter.set.call(this, v);
        // 切换 src 会隐式 load()：媒体回到暂停态、进度归零、元数据就绪
        Object.defineProperty(this, "paused", { value: true, configurable: true });
        Object.defineProperty(this, "readyState", { value: 4, configurable: true });
        Object.defineProperty(this, "currentTime",
                              { value: 0, writable: true, configurable: true });
        setTimeout(() => this.dispatchEvent(new window.Event("canplay")), 0);
      },
    });
    window.scrollTo = () => {};
    window.confirm = () => true;
    window.alert = () => {};
    window.Element.prototype.scrollIntoView = function () {};
    window.fetch = function (url) {
      const u = String(url);
      let body = {};
      if (u.indexOf("/api/state") >= 0) body = { dirs: [D], positions: {}, finished: {} };
      else if (u.indexOf("/api/list") >= 0) body = { dir: D, items: FILES };
      else if (u.indexOf("/api/probe") >= 0) {
        const noSub = decodeURIComponent(u).indexOf("03 收尾") >= 0;
        body = { audio: "x", subtitle: noSub ? "" : "/x.srt", hasSubtitle: !noSub, duration: 300,
                 cues: noSub ? [] : [[0, 3, "第一句"], [3, 6, "第二句"]],
                 doc: noSub ? "" : D + "/01 开场.md",
                 docName: noSub ? "" : "01 开场.md" };
      }
      else if (u.indexOf("/api/docpages") >= 0) {
        // PDF 逐页图片接口
        body = { name: "讲稿.pdf", count: 3,
                 pages: ["/media?path=p1.png", "/media?path=p2.png", "/media?path=p3.png"] };
      }
      else if (u.indexOf("/api/doc") >= 0) {
        if (decodeURIComponent(u).indexOf(".pdf") >= 0)
          body = { name: "讲稿.pdf", ext: ".pdf", kind: "pdf", size: 409600,
                   url: "/media?path=x.pdf" };
        else if (decodeURIComponent(u).indexOf(".png") >= 0)
          body = { name: "讲稿.png", ext: ".png", kind: "image", size: 204800,
                   url: "/media?path=x.png" };
        else
          body = { name: "01 开场.md", ext: ".md", kind: "text", size: 120,
                   text: DOC_TEXT, url: "/media?path=x" };
      }
      else if (u.indexOf("/api/config") >= 0) body = { hasKey: true, version: "3.4" };
      return Promise.resolve({
        ok: true, status: 200,
        text: () => Promise.resolve(JSON.stringify(body)),
        json: () => Promise.resolve(body),
      });
    };
  },
});
const { window } = dom;
const doc = window.document;

let evalErr = null;
dom.virtualConsole.on("jsdomError", e => { if (!evalErr) evalErr = e; });
await sleep(80);
ok(evalErr === null, "顶层脚本无异常", evalErr && evalErr.message);

const $ = s => doc.querySelector(s);
const $$ = s => [...doc.querySelectorAll(s)];
const V = name => window.eval(name);

/* ---------------- 静态结构 ---------------- */
console.log("\n[结构]");
ok(!!$("#bTrkPrev"), "存在「上一个音频」按钮");
ok(!!$("#bTrkNext"), "存在「下一个音频」按钮");
ok(!!$("#trkPos"), "存在曲目位置指示器");
ok(!!$("#trkNav"), "存在曲目导航容器");
ok($("#bTrkPrev").title.includes("上一个音频"), "按钮语义为「上一个音频」");
ok($("#bTrkNext").title.includes("下一个音频"), "按钮语义为「下一个音频」");
// script 内容也计入 textContent，这里只取可见 UI 文本
const uiText = [...doc.querySelectorAll("body *")]
  .filter(e => e.tagName !== "SCRIPT" && e.tagName !== "STYLE")
  .map(e => e.textContent).join(" ");
ok(!/节/.test(uiText), "界面文案不再出现「节」的概念");
ok(!$("#bPrev") && !$("#bNext"), "已移除 −10s / +30s 按钮");
ok(!/−10s|\+30s/.test(html), "界面无不对称快进快退文案");
ok(!/\$('bPrev')|\$('bNext')/.test(scriptSrc), "JS 无 bPrev/bNext 残留绑定");
ok(/ArrowLeft'\) au\.currentTime = Math\.max\(0, au\.currentTime - 10\)/.test(scriptSrc), "方向键后退为 10 秒");
ok(/ArrowRight'\) au\.currentTime = Math\.min\(au\.duration\|\|0, au\.currentTime \+ 10\)/.test(scriptSrc), "方向键前进为 10 秒");

/* ---------------- 网页图标 ---------------- */
console.log("\n[网页图标]");
const iconLink = doc.querySelector('link[rel="icon"]');
ok(!!iconLink, "声明了网页图标 link");
eq(iconLink && iconLink.getAttribute("type"), "image/svg+xml", "图标类型为 SVG");
const iconHref = iconLink ? iconLink.getAttribute("href") : "";
ok(iconHref.indexOf("data:image/svg+xml,") === 0, "图标内联为 data URI（无需服务端路由）");
let svgDecoded = "";
try { svgDecoded = decodeURIComponent(iconHref.slice("data:image/svg+xml,".length)); } catch (e) {}
ok(/^<svg[\s>]/.test(svgDecoded), "data URI 解码后是合法 SVG 根元素");
ok(svgDecoded.includes('viewBox="0 0 64 64"'), "图标使用 64×64 画布");
ok(svgDecoded.includes("#0a84ff"), "图标底色取界面强调色");
ok((svgDecoded.match(/<rect /g) || []).length >= 7, "图标含声波柱与字幕行");
const faviconFile = path.join(DIR, "favicon.svg");
ok(fs.existsSync(faviconFile), "存在可编辑的图标源文件 favicon.svg");
ok(fs.readFileSync(faviconFile, "utf8").includes("#0a84ff"),
   "图标源文件与内联图标使用同一强调色");
const themeMeta = doc.querySelector('meta[name="theme-color"]');
ok(!!themeMeta, "存在 theme-color meta");
window.applyTheme("light");
eq(themeMeta.getAttribute("content"), "#f5f5f7", "浅色主题同步更新浏览器配色");
window.applyTheme("dark");
eq(themeMeta.getAttribute("content"), "#16161a", "深色主题同步更新浏览器配色");

/* ---------------- 配色体系：分层灰阶 + rgba 文字层级 ---------------- */
/* ---------------- 字体体系：Apple 风格 ---------------- */
console.log("\n[字体体系]");
const cssAll = html.slice(html.indexOf("<style>"), html.indexOf("</style>"));
// body 规则跨多行，用非贪婪匹配到第一个 } 之前
const bodyRule = (cssAll.match(/body\{[\s\S]*?\n\}/) || [""])[0];
// 中文必须排在 -apple-system 之前，否则会被 SF 的西文字形接管
const fontStack = (bodyRule.match(/font:[\s\S]*?;/s) || [""])[0];
const iPingFang = fontStack.indexOf("PingFang SC");
const iNotoCJK = fontStack.indexOf("Noto Sans CJK SC");
const iAppleSys = fontStack.indexOf("-apple-system");
ok(iPingFang >= 0, "字体栈包含苹方 PingFang SC", fontStack.slice(0, 60));
ok(iNotoCJK >= 0, "字体栈包含思源黑体 Noto Sans CJK SC");
ok(iAppleSys >= 0, "字体栈保留 -apple-system（苹果设备优先用 SF）");
ok(iPingFang > 0 && iAppleSys > iPingFang,
   "中文族排在 -apple-system 之前（避免中文字形被 SF 接管）");
ok(iNotoCJK > 0 && iAppleSys > iNotoCJK,
   "思源黑体排在 -apple-system 之前");
ok(bodyRule.includes("font-synthesis-weight:none"),
   "关闭合成加粗（中文无 Semibold 时落到真 Bold，避免笔画发虚）");
ok(bodyRule.includes("font-kerning:normal"), "启用标准字距调整");

// 字距遵循 Apple 规范：中文标题不使用负字距
const negTracks = [...cssAll.matchAll(/([^{}\n]*)\{([^{}]*letter-spacing:\s*-[\d.]+em[^{}]*)\}/g)]
  .map(m => m[1].trim());
eq(negTracks.length, 0, "全站无负字距（中文收紧字距会挤字）",
   negTracks.join(" | "));

// 关键标题的字距已按 Apple 表校正
const trackOf = sel => {
  const esc = sel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const m = cssAll.match(new RegExp(esc + "\\{([^}]*)\\}"));
  const t = m && (m[1].match(/letter-spacing:\s*(-?[\d.]+)em/) || [])[1];
  return t === undefined ? null : t + "em";
};
eq(trackOf(".cur .t"), "0.000em", "动态字幕 21px 字距为 0（Apple 规范）");
eq(trackOf(".phead h2"), "0.000em", "标题 19px 字距为 0（Apple 规范）");
eq(trackOf(".brand h1"), "0.008em", "品牌名 15px 字距为 0.008em（Apple 规范）");
eq(trackOf(".fi-dir"), "0.016em", "目录分组 11px 字距为 0.016em（Apple 规范）");

/* ---------------- 图标体系：单色线性 SVG ---------------- */
console.log("\n[图标体系]");
// 文稿 / 字幕图标必须是内联 SVG，不能是 emoji
ok(!/📄/.test(html), "已移除文稿 emoji（📄）");
ok(!/≡\s*字幕/.test(html), "已移除字幕的 ≡ 字符图标");
const bDocSvg = $("#bDoc .ico svg");
const vtDocSvg = $("#vtDoc .ico svg");
const vtSubSvg = $("#vtSub .ico svg");
ok(!!bDocSvg, "「打开文稿」按钮内含 SVG 图标");
ok(!!vtDocSvg, "文稿页签内含 SVG 图标");
ok(!!vtSubSvg, "字幕页签内含 SVG 图标");
ok(!!bDocSvg && bDocSvg.getAttribute("viewBox") === "0 0 24 24",
   "文稿图标使用 24×24 画布");
ok(!!vtSubSvg && vtSubSvg.getAttribute("viewBox") === "0 0 24 24",
   "字幕图标使用 24×24 画布");
// 文稿 = 折角文档页；字幕 = 圆角字幕框（形状本身区分语义）
const docPath = bDocSvg ? (bDocSvg.innerHTML || "") : "";
ok(/M6 2\.5h8l4\.5 4\.5v13/.test(docPath),
   "文稿图标为折角文档页（带折角与文字行）");
ok(/M14 2\.5V7h4\.5/.test(docPath), "文稿图标含折角折线");
ok(/M8 12h8M8 16h5/.test(docPath), "文稿图标含两行文字");
const subPath = vtSubSvg ? (vtSubSvg.innerHTML || "") : "";
ok(/<rect x="3" y="4\.5" width="18" height="15" rx="2\.5"/.test(subPath),
   "字幕图标为圆角字幕框");
ok(/M7 9h10M7 12\.5h10M7 16h6/.test(subPath), "字幕图标含三行文字");
// 图标继承 currentColor，能跟随主题与页签选中态
const icoCss = (cssAll.match(/\.ico svg\{[^}]*\}/) || [""])[0];
ok(/currentColor/.test(icoCss), "图标描边继承 currentColor（随文字色变化）");
ok(/fill:\s*none/.test(icoCss), "图标为线框填充（单色风格）");
ok(/stroke-width:\s*1\.[0-9]/.test(icoCss), "图标描边 1.7~1.9px（与 12px 文字重量匹配）");
// 页签与按钮为 flex 布局，图标与文字才能对齐
const vtCss = (cssAll.match(/\.vt\{[^}]*\}/) || [""])[0];
ok(/display:\s*inline-flex/.test(vtCss), "页签使用 inline-flex，图标与文字对齐");
ok(/align-items:\s*center/.test(vtCss), "页签图标垂直居中");
// 无彩色 emoji 残留在界面上（文本符号如 ▶ ≡ ⏸ 跨系统一致，允许保留）
const isEmojiPresentation = cp =>
  (cp >= 0x1F300 && cp <= 0x1FAFF) || (cp >= 0x1F000 && cp <= 0x1F0FF) ||
  [0x2728, 0x274C, 0x26A0, 0x2B50, 0x231A, 0x23E9, 0x23F0, 0x23F3,
   0x2611, 0x2614, 0x2615, 0x2618, 0x261D, 0x2620, 0x2622, 0x2623, 0x2626,
   0x262A, 0x262E, 0x262F, 0x2638, 0x2639, 0x263A, 0x2640, 0x2642, 0x265F,
   0x2660, 0x2663, 0x2665, 0x2666, 0x2668, 0x267B, 0x267E, 0x2692, 0x2694,
   0x2695, 0x2696, 0x2697, 0x2699, 0x269B, 0x269C, 0x26B0, 0x26B1, 0x26C8,
   0x26CF, 0x26D1, 0x26D3, 0x26E9, 0x26F0, 0x26F1, 0x26F4, 0x26F7, 0x26F8,
   0x26F9, 0x2702, 0x2708, 0x2709, 0x270C, 0x270D, 0x270F, 0x2712, 0x2714,
   0x2716, 0x271D, 0x2721, 0x2733, 0x2734, 0x2744, 0x2747, 0x2763, 0x2764,
   0x27A1, 0x2934, 0x2935, 0x2B05, 0x2B06, 0x2B07, 0x2B1B, 0x2B1C, 0x2B55,
   0x3030, 0x303D, 0x3297, 0x3299].includes(cp);
const bodyHtml = html.replace(/<script>[\s\S]*?<\/script>/g, "");
const emojiFound = [...bodyHtml].filter(ch => isEmojiPresentation(ch.codePointAt(0)));
eq(emojiFound.length, 0, "界面 HTML 中无彩色 emoji 图标残留",
   [...new Set(emojiFound)].join(" "));
// 生成字幕按钮的 ✨ 也已换成 SVG
ok(!/✨/.test(html), "已移除生成字幕的 ✨ emoji");
ok(!!$("#btnGen .ico svg"), "生成字幕按钮内含 SVG 图标");
ok(!/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u.test($("#gLabel").textContent),
   "生成按钮文案不含 emoji", $("#gLabel").textContent);

// 拖拽区文案必须准确反映双引擎现状
ok(/同目录是否已有同名字幕/.test(html), "拖拽区说明检测同名字幕");
ok(/「在线生成」或「本地生成」/.test(html), "拖拽区同时提到两个生成按钮");
ok(!/若没有，点击「在线生成」即可/.test(html), "已移除过时的「只能在线生成」描述");

console.log("\n[配色体系]");
const rootCss = html.slice(html.indexOf(":root[data-theme=\"dark\"]"),
                            html.indexOf("*{box-sizing:border-box}"));
const darkBlock = (rootCss.match(/:root\[data-theme="dark"\]\{([\s\S]*?)\}/) || [])[1] || "";
const lightBlock = (rootCss.match(/:root\[data-theme="light"\]\{([\s\S]*?)\}/) || [])[1] || "";
ok(darkBlock.includes("--bg:#16161a"), "深色底色为 #16161a（非纯黑，避免纯黑配纯白的生硬感）");
ok(!darkBlock.includes("--bg:#000000"), "深色模式不再使用纯黑底");
ok(darkBlock.includes("--tx:#e8e8ec"), "深色正文为 #e8e8ec（非纯白）");
ok(!darkBlock.includes("--tx:#ffffff"), "深色正文不使用纯白");
ok(lightBlock.includes("--tx:#34343a"), "浅色正文为 #34343a（非纯黑）");
ok(!lightBlock.includes("--tx:#1d1d1f"), "浅色正文不再使用近纯黑 #1d1d1f");
// 文字层级必须用 rgba 叠层，而不是硬编码灰阶
const dTx2 = (darkBlock.match(/--tx2:([^;]+);/) || [])[1] || "";
const dTx3 = (darkBlock.match(/--tx3:([^;]+);/) || [])[1] || "";
const lTx2 = (lightBlock.match(/--tx2:([^;]+);/) || [])[1] || "";
const lTx3 = (lightBlock.match(/--tx3:([^;]+);/) || [])[1] || "";
ok(/^rgba\(.+,\s*\.?\d+\)$/.test(dTx2.trim()), "深色次级文字用 rgba 叠层", dTx2);
ok(/^rgba\(.+,\s*\.?\d+\)$/.test(dTx3.trim()), "深色三级文字用 rgba 叠层", dTx3);
ok(/^rgba\(.+,\s*\.?\d+\)$/.test(lTx2.trim()), "浅色次级文字用 rgba 叠层", lTx2);
ok(/^rgba\(.+,\s*\.?\d+\)$/.test(lTx3.trim()), "浅色三级文字用 rgba 叠层", lTx3);
// 层级顺序：正文 > 次级 > 三级（透明度递减）
const alpha = v => parseFloat((v.match(/,\s*(\.?\d+)\)/) || [])[1] || "0");
ok(alpha(dTx2) > alpha(dTx3), "深色模式文字层级透明度递减", dTx2 + " vs " + dTx3);
ok(alpha(lTx2) > alpha(lTx3), "浅色模式文字层级透明度递减", lTx2 + " vs " + lTx3);
// Apple 强调色与语义色保持不变
ok(darkBlock.includes("--acc:#0a84ff"), "深色强调色保持 Apple 蓝 #0a84ff");
ok(lightBlock.includes("--acc:#0071e3"), "浅色强调色保持 Apple 蓝 #0071e3");
ok(darkBlock.includes("--ok:#30d158"), "深色成功色保持 #30d158");
ok(lightBlock.includes("--ok:#248a3d"), "浅色成功色保持 #248a3d");

/* ---------------- 标签标题 ---------------- */
console.log("\n[标签标题]");
eq(doc.title, "音频字幕播放器", "未打开音频时标签显示应用名");

/* ---------------- 扫描建立播放列表 ---------------- */
console.log("\n[播放列表]");
window.scan(D);
await sleep(150);
eq($$("#files .fi").length, 4, "左侧列表渲染 4 项（含字幕文件）");
eq(V('TRACKS').length, 3, "播放列表只含 3 个音频");
eq(V('TRACKS').map(t => t.name).join(","), "01 开场.mp3,02 主体.mp3,03 收尾.mp3",
   "播放列表按文件名字典序");
eq($("#trkPos b").textContent, "—", "未播放时位置显示为 —");

/* ---------------- 打开首个音频 ---------------- */
console.log("\n[打开音频]");
// 等顶层脚本（含末尾的 const/let 声明）全部执行完再调用 openAudio ——
// 脚本里大量 const 声明在 openAudio 之后，提前调用会撞暂时性死区（TDZ）。
// 真实浏览器里脚本跑完才可能有用户交互，不受影响。
await sleep(120);
window.openAudio(FILES[0]);
await sleep(150);
eq(V('trkIdx'), 0, "当前下标为 0");
eq($("#trkPos b").textContent, "1", "位置显示 1");
eq($("#trkPos").textContent.replace(/\s/g, ""), "1/3", "显示 第1/共3");
ok($("#bTrkPrev").disabled === true, "第一个音频时「上一个」置灰");
ok($("#bTrkNext").disabled === false, "「下一个」可用");
ok($("#bTrkNext").title.includes("02 主体"), "悬停提示预告下一个曲目名");
ok(doc.title.includes("01 开场.mp3"), "标签标题跟随当前音频文件名");
ok(doc.title.includes("音频字幕播放器"), "标签标题保留应用名后缀");

/* ---------------- 下一个音频 ---------------- */
console.log("\n[切换到下一个音频]");
$("#bTrkNext").click();
await sleep(180);
eq(V('trkIdx'), 1, "切到第 2 个");
eq($("#ttl").textContent, "02 主体.mp3", "标题切换为下一个音频");
eq($("#trkPos b").textContent, "2", "位置显示 2");
ok($("#bTrkPrev").disabled === false, "「上一个」恢复可用");
ok(V('au').paused === false, "切换后自动播放");
eq(V('au').src.includes("02"), true, "音频源已切换", V('au').src);
ok(doc.title.includes("02 主体.mp3") && !doc.title.includes("01 开场.mp3"),
   "切歌后标签标题同步更新为新文件名");

/* ---------------- 再下一个 → 最后一个 ---------------- */
$("#bTrkNext").click();
await sleep(180);
eq(V('trkIdx'), 2, "切到第 3 个");
eq($("#ttl").textContent, "03 收尾.mp3", "标题切换为第三个音频");
ok(doc.title.includes("03 收尾.mp3"), "标签标题跟随第三个音频");
ok($("#bTrkNext").disabled === true, "最后一个音频时「下一个」置灰");
ok($("#bTrkPrev").disabled === false, "「上一个」可用");

/* ---------------- 边界：不能再往后 ---------------- */
console.log("\n[边界]");
$("#bTrkNext").click(); await sleep(120);
eq(V('trkIdx'), 2, "在末尾继续点「下一个」不越界");
eq($("#ttl").textContent, "03 收尾.mp3", "标题保持不变");

$("#bTrkPrev").click(); await sleep(180);
eq(V('trkIdx'), 1, "回到第 2 个");
$("#bTrkPrev").click(); await sleep(180);
eq(V('trkIdx'), 0, "回到第 1 个");
ok($("#bTrkPrev").disabled === true, "第一个音频时「上一个」置灰");
$("#bTrkPrev").click(); await sleep(120);
eq(V('trkIdx'), 0, "在开头继续点「上一个」不越界");

/* ---------------- 左侧列表位置标记 ---------------- */
console.log("\n[左侧列表位置]");
const playing = $$("#files .fi.playing");
eq(playing.length, 1, "有且仅有一项标记为正在播放");
ok(playing[0].textContent.includes("01 开场.mp3"), "标记的是当前播放文件");
ok(playing[0].textContent.includes("播放中"), "显示「播放中」徽标");
ok(!!playing[0].querySelector(".wave"), "显示声波指示器");

// 切换到下一个音频后，标记应移动
$("#bTrkNext").click();
await sleep(200);
const playing2 = $$("#files .fi.playing");
eq(playing2.length, 1, "切换后仍只有一项标记");
ok(playing2[0].textContent.includes("02 主体.mp3"), "标记已移到新播放的文件");

// 暂停后声波静止
V('au').pause();
await sleep(50);
ok($("#files .fi.playing").classList.contains("paused"), "暂停后声波静止");

/* ---------------- 键盘快捷键 ---------------- */
console.log("\n[快捷键]");
window.openAudio(FILES[0]);
await sleep(150);
doc.dispatchEvent(new window.KeyboardEvent("keydown", { key: "]", bubbles: true }));
await sleep(200);
eq(V('trkIdx'), 1, "] 键切到下一个音频");
eq($("#ttl").textContent, "02 主体.mp3", "] 键切换后标题正确");
doc.dispatchEvent(new window.KeyboardEvent("keydown", { key: "[", bubbles: true }));
await sleep(200);
eq(V('trkIdx'), 0, "[ 键回到上一个音频");

/* ---------------- 服务端已移除分节字段 ---------------- */
/* ---------------- 方向键实际行为 ---------------- */
console.log("\n[方向键]");
window.openAudio(FILES[0]);
await sleep(150);
V('au').currentTime = 100;
doc.dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
await sleep(40);
ok(Math.abs(V('au').currentTime - 90) < 0.5, "← 后退 10 秒", "t=" + V('au').currentTime);
doc.dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
await sleep(40);
ok(Math.abs(V('au').currentTime - 100) < 0.5, "→ 前进 10 秒", "t=" + V('au').currentTime);
// 对称性检查：前进与后退步长必须相等
const before = V('au').currentTime;
doc.dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
await sleep(40);
const fwd = V('au').currentTime - before;
doc.dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
await sleep(40);
doc.dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true }));
await sleep(40);
const back = before - V('au').currentTime;
ok(Math.abs(fwd - back) < 0.01, "前后步长对称", "fwd=" + fwd + " back=" + back);

/* ---------------- 播放进度记忆 ---------------- */
console.log("\n[进度记忆]");
ok(typeof window.localStorage !== "undefined", "localStorage 可用");

window.openAudio(FILES[0]);
await sleep(150);

// 模拟播放到 120 秒后暂停 → 应记录进度
V('au').currentTime = 120;
V('au').pause();
await sleep(80);
const rec1 = V('posGet')(FILES[0].path);
ok(!!rec1, "暂停后记录了续播位置");
ok(rec1 && Math.abs(rec1.pos - 120) < 2, "记录的位置正确", "pos=" + (rec1 && rec1.pos));
ok(rec1 && rec1.dur === 300, "记录了总时长", "dur=" + (rec1 && rec1.dur));

// 落盘检查
const raw = window.localStorage.getItem("asr.positions");
ok(!!raw, "进度已写入 localStorage");
ok(raw && raw.includes(FILES[0].path), "localStorage 含该音频路径");

// 左侧列表应显示进度徽标（切到别的文件后，播过的那首显示百分比）
$("#bTrkNext").click();
await sleep(200);
window.renderFiles(FILES);
await sleep(60);
const badges = $$("#files .badge.pos");
eq(badges.length, 1, "左侧列表显示 1 个进度徽标");
ok(badges[0] && badges[0].textContent.includes("%"), "徽标显示百分比",
   badges[0] && badges[0].textContent);
ok(!!$("#files .fi-bar"), "行底部显示进度条");

// 重新打开同一音频 → 应跳到上次位置
window.openAudio(FILES[0], false, true);
await sleep(200);
ok(Math.abs(V('au').currentTime - 120) < 3, "重新打开后跳到上次进度",
   "t=" + V('au').currentTime);

// 切到下一个音频时，上一个的进度应被保留
window.openAudio(FILES[0]);
await sleep(150);
V('au').currentTime = 200;
V('au').pause();
await sleep(60);
$("#bTrkNext").click();
await sleep(200);
const rec2 = V('posGet')(FILES[0].path);
ok(!!rec2 && Math.abs(rec2.pos - 200) < 3, "切换音频后上一个的进度被保留",
   "pos=" + (rec2 && rec2.pos));

// 下一个音频本身没有进度 → 不应有徽标
window.renderFiles(FILES);
await sleep(60);
eq($$("#files .badge.pos").length, 1, "只有听过的那首显示进度");

// 点击进度徽标 → 清除进度
const badge = $("#files .badge.pos");
if (badge) badge.click();
await sleep(60);
ok(!V('posGet')(FILES[0].path), "点击徽标清除了进度");
ok(!window.localStorage.getItem("asr.positions").includes(FILES[0].path),
   "localStorage 中该条已移除");

// 边界：进度 < 10 秒不记录
V('posSet')(FILES[0].path, 5, 300);
ok(!V('posGet')(FILES[0].path), "小于 10 秒的进度不记录");

// 边界：播到 97% 以上视为看完，清除
V('posSet')(FILES[0].path, 295, 300);
ok(!V('posGet')(FILES[0].path), "播到结尾的进度被清除（下次从头开始）");

// 正常中段进度应保留
V('posSet')(FILES[0].path, 150, 300);
ok(!!V('posGet')(FILES[0].path), "中段进度正常记录");

/* ---------------- 讲稿功能 ---------------- */
console.log("\n[讲稿]");
ok(!!$("#bDoc"), "存在「打开文稿」按钮");
ok(!!$("#docView"), "主区存在文稿视图容器");
ok(!!$("#viewTabs"), "存在字幕/文稿切换条");
ok(!$("#docPanel"), "已移除旧的讲稿抽屉");
ok(!$("#docMask"), "已移除旧的讲稿遮罩");

// 打开有讲稿的音频 → 按钮与切换条出现
window.openAudio(FILES[0]);
await sleep(200);
ok($("#bDoc").style.display !== "none", "有讲稿时显示「打开文稿」按钮");
ok($("#bDoc").title.includes("01 开场.md"), "按钮 title 含讲稿文件名");
ok($("#viewTabs").style.display !== "none", "有讲稿时显示切换条");
ok($("#docName").textContent.includes(".md"), "切换条显示讲稿文件名");

// 打开没有讲稿的音频 → 按钮与切换条隐藏
window.openAudio(FILES[2]);
await sleep(200);
ok($("#bDoc").style.display === "none", "没有讲稿时隐藏按钮");
ok($("#viewTabs").style.display === "none", "没有讲稿时隐藏切换条");

// 左侧列表显示讲稿标记
window.renderFiles(FILES);
await sleep(60);
eq($$("#files .badge.doc").length, 2, "左侧列表显示 2 个讲稿标记");

// 点击讲稿标记 → 直接在主区加载文稿（不再弹抽屉）
const docBadge = $$("#files .badge.doc")[0];
docBadge.click();
await sleep(200);
eq(V('viewMode'), "doc", "点击标记切到文稿视图");
ok($("#docView").style.display !== "none", "文稿视图可见");
eq($("#list").style.display, "none", "字幕列表隐藏");
ok($("#vtDoc").classList.contains("on"), "文稿页签高亮");
ok($("#vtDoc").getAttribute("aria-pressed") === "true", "文稿页签 aria-pressed=true");
ok($("#docView").innerHTML.includes("<h1"), "Markdown 标题被渲染到主区");
ok($("#docView").innerHTML.includes("<strong>"), "Markdown 粗体被渲染到主区");
ok($("#docView").innerHTML.includes("<blockquote"), "Markdown 引用被渲染到主区");
ok($("#docView").innerHTML.includes("<li>"), "Markdown 列表被渲染到主区");
ok($("#docOpen").style.display !== "none", "文稿视图显示「外部打开」可选项");

// 点字幕页签切回
$("#vtSub").click();
await sleep(60);
eq(V('viewMode'), "sub", "点字幕页签切回字幕视图");
eq($("#docView").style.display, "none", "文稿视图隐藏");
ok($("#list").style.display !== "none", "字幕列表恢复显示");
ok($("#docOpen").style.display === "none", "字幕视图隐藏外部打开按钮");

// 「打开文稿」按钮同样直接切到主区
$("#bDoc").click();
await sleep(150);
eq(V('viewMode'), "doc", "打开文稿按钮切到文稿视图");

// Esc 切回字幕
doc.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
await sleep(80);
eq(V('viewMode'), "sub", "Esc 切回字幕视图");

// 切音频时自动回到字幕视图
window.openDoc(FILES[0].doc);
await sleep(120);
eq(V('viewMode'), "doc", "先切到文稿视图");
window.openAudio(FILES[1]);
await sleep(180);
eq(V('viewMode'), "sub", "切换音频后自动回到字幕视图");

// PDF / 图片讲稿在主区渲染
await window.openDoc(D + "/讲稿.pdf");
await sleep(200);
ok($("#docView").innerHTML.includes("正在转换 PDF 为图片") ||
   $("#docView").querySelectorAll(".doc-page img").length > 0,
   "PDF 走图片转换流程");
ok($("#docView").querySelectorAll(".doc-page img").length >= 2,
   "PDF 逐页渲染为多张图片", "imgs=" + $("#docView").querySelectorAll(".doc-page img").length);
ok(!$("#docView").innerHTML.includes("<iframe"), "PDF 不再依赖 iframe 插件");
ok($("#docName").textContent.includes("PDF"), "标题显示 PDF 类型");
await window.openDoc(D + "/讲稿.png");
await sleep(150);
ok($("#docView").innerHTML.includes("<img"), "图片讲稿用 img 渲染");
ok(!$("#docView").innerHTML.includes("<iframe"), "图片讲稿不出现 iframe");

// Markdown 渲染器基础检查
const md = window.eval("mdToHtml")("# 标题\n\n**粗体** 与 `代码`\n\n- 项目");
ok(md.includes("<h1>标题</h1>"), "mdToHtml 渲染标题");
ok(md.includes("<strong>粗体</strong>"), "mdToHtml 渲染粗体");
ok(md.includes("<code>代码</code>"), "mdToHtml 渲染行内代码");
ok(md.includes("<li>项目</li>"), "mdToHtml 渲染列表");
// XSS 防护
const xss = window.eval("mdToHtml")("<script>alert(1)<\/script>\n\n<img src=x onerror=alert(1)>");
ok(!xss.includes("<script>"), "mdToHtml 过滤 script 标签");

/* ---------------- 侧栏筛选与统计 ---------------- */
console.log("\n[筛选与统计]");
ok(!!$("#searchBox"), "存在侧栏搜索框");
ok(!!$("#statBox"), "存在收听进度统计卡");

await window.scan(D);
await sleep(200);
ok($("#statBox").style.display !== "none", "有音频时显示统计卡");
ok($("#statNum").textContent.includes("/3"), "统计显示 已完成/总数", $("#statNum").textContent);
ok($("#statSub").textContent.length > 0, "统计有说明文字");

// 搜索筛选
const box = $("#searchBox");
box.value = "主体";
box.dispatchEvent(new window.Event("input", { bubbles: true }));
await sleep(80);
let names = [...doc.querySelectorAll("#files .fi .nm")].map(e => e.textContent);
eq(names.length, 1, "按文件名筛选出 1 项");
ok(names[0].includes("02 主体"), "筛中的是 02 主体", names[0]);

// 按讲稿名筛选
box.value = "开场.md";
box.dispatchEvent(new window.Event("input", { bubbles: true }));
await sleep(80);
names = [...doc.querySelectorAll("#files .fi .nm")].map(e => e.textContent);
eq(names.length, 1, "按讲稿名筛选出 1 项");
ok(names[0].includes("01 开场"), "筛中的是 01 开场", names[0]);

// 无结果
box.value = "不存在的关键词";
box.dispatchEvent(new window.Event("input", { bubbles: true }));
await sleep(80);
ok($("#files").textContent.includes("没有匹配"), "无结果时给出空状态提示");

// 清除
$("#searchClr").click();
await sleep(80);
ok(box.value === "", "清除按钮清空输入");
ok($("#searchWrap").classList.contains("has") === false, "清除后移除 has 状态");
eq(doc.querySelectorAll("#files .fi").length, 4, "清除后恢复完整列表");

// 统计随进度变化
V('posSet')(FILES[0].path, 300, 300);      // 播完
window.paintStats();
await sleep(50);
ok($("#statNum").textContent.startsWith("1"), "听完 1 个后统计更新",
   $("#statNum").textContent);
ok($("#statPct").textContent === "33%", "百分比正确", $("#statPct").textContent);
V('posDrop')(FILES[0].path);
window.paintStats();
await sleep(50);
ok($("#statNum").textContent.startsWith("0"), "清除进度后统计回落");

/* ---------------- 播放模式：播完停止 / 顺序播放 ---------------- */
console.log("\n[播放模式]");
ok(!!$("#bMode"), "存在播放模式按钮");
eq(V('playMode'), "stop", "默认模式为「播完停止」");
ok($("#bMode").textContent.includes("播完停止"), "按钮默认文案为播完停止");
eq($("#bMode").getAttribute("aria-pressed"), "false", "默认未激活态");
ok($("#bMode").title.includes("播完当前音频即停止"), "title 说明当前行为");

/* ---------------- 控制栏宽度恒定：切换状态不产生位移 ---------------- */
console.log("\n[控制栏防位移]");
// 播放按钮：图标与文案分离，切换时宽度恒定
ok(!!$("#bPlay").querySelector(".ico svg"), "播放按钮使用 SVG 图标");
ok(!!$("#bPlayLabel"), "播放按钮文案独立于图标");
ok(!/▶|⏸/.test($("#bPlay").textContent),
   "播放按钮不含 ▶ / ⏸ 字符（字宽不同会导致位移）");
// ▶ 是 Ambiguous 宽度（中文环境按全角算），⏸ 是 Neutral，两者不等宽
const playCss = (cssAll.match(/\.playbtn\{[^}]*\}/) || [""])[0];
ok(/min-width:\s*\d+px/.test(playCss), "播放按钮设定固定最小宽度", playCss);
// 播放模式按钮：⏹ / ⇢ 换成 SVG，宽度恒定
ok(!!$("#bMode").querySelector(".ico svg"), "播放模式按钮使用 SVG 图标");
ok(!/⏹|⇢/.test($("#bMode").textContent),
   "播放模式按钮不含 ⏹ / ⇢ 字符");
const modeCss = (cssAll.match(/\.modebtn\{[^}]*\}/) || [""])[0];
ok(/min-width:\s*\d+px/.test(modeCss), "播放模式按钮设定固定最小宽度");
// 两种状态的图标占位尺寸必须一致（同一 .ico 容器，仅换内部 path）
ok($("#bMode").querySelector(".ico").classList.contains("ico-stop"),
   "默认是停止图标");
// 自定义倍速标签与曲目位置：锁宽防抖
const rLabCss = (cssAll.match(/#rLab\{[^}]*\}/) || [""])[0];
ok(/min-width:\s*\d+px/.test(rLabCss), "自定义倍速标签锁定宽度");
const trkPosCss = (cssAll.match(/\.trk-pos\{[^}]*\}/) || [""])[0];
ok(/min-width:\s*\d+px/.test(trkPosCss), "曲目位置指示器锁定宽度");

// 行为验证：切换播放 / 暂停后，按钮结构与文案正确切换
window.openAudio(FILES[0]);
await sleep(150);
ok($("#bPlayLabel").textContent === "播放", "初始为「播放」文案",
   $("#bPlayLabel").textContent);
ok($("#bPlay").querySelector(".ico").classList.contains("ico-play"),
   "初始为播放图标");
V('au').play();
await sleep(80);
ok($("#bPlayLabel").textContent === "暂停", "播放后文案切为「暂停」",
   $("#bPlayLabel").textContent);
ok($("#bPlay").querySelector(".ico").classList.contains("ico-pause"),
   "播放后图标切为暂停");
ok($("#bPlay").getAttribute("aria-label") === "暂停", "aria-label 同步更新");
V('au').pause();
await sleep(80);
ok($("#bPlayLabel").textContent === "播放", "暂停后文案切回「播放」");
ok($("#bPlay").querySelector(".ico").classList.contains("ico-play"),
   "暂停后图标切回播放");
// 模式切换后图标同步
window.setPlayMode("seq");
await sleep(50);
ok($("#bMode").querySelector(".ico").classList.contains("ico-seq"),
   "顺序播放模式图标已切换");
window.setPlayMode("stop");
await sleep(50);
ok($("#bMode").querySelector(".ico").classList.contains("ico-stop"),
   "播完停止模式图标已切回");

// 切到顺序播放
$("#bMode").click();
await sleep(50);
eq(V('playMode'), "seq", "点击后切到顺序播放");
ok($("#bMode").textContent.includes("顺序播放"), "按钮文案更新为顺序播放");
eq($("#bMode").getAttribute("aria-pressed"), "true", "激活态 aria-pressed=true");
ok(window.localStorage.getItem("asr.playMode") === "seq", "模式已持久化到 localStorage");

// 播完第一首 → 自动切到第二首并播放（同时验证左侧列表自动定位）
window.openAudio(FILES[0]);
await sleep(150);
eq(V('trkIdx'), 0, "当前在第一首");

// 模拟 content-visibility:auto 的真实病因：屏幕外列表项按估算高度布局
// （目标偏 640px），一旦滚进视口就改用真实高度，目标实际偏到 900px。
// 因此只滚一次会停在错误的 640，必须靠「布局稳定后的校正」才能对准 900。
const filesBox = $("#files");
const origGBCR = window.Element.prototype.getBoundingClientRect;
let phase = 0, rawTop = 0;
filesBox.scrollTo = undefined;   // 强制产品代码走 scrollTop 分支，便于观测
Object.defineProperty(filesBox, "scrollTop", {
  configurable: true,
  get() { return rawTop; },
  set(v) { rawTop = v; if (phase === 0) phase = 1; },  // 首次滚动 = 布局变化
});
window.Element.prototype.getBoundingClientRect = function () {
  if (this.classList && this.classList.contains("fi") &&
      this.dataset.path === FILES[1].path) {
    const off = phase === 0 ? 640 : 900;
    return { top: off - rawTop, bottom: off - rawTop + 44, left: 0, right: 200,
             width: 200, height: 44, x: 0, y: 0 };
  }
  return origGBCR.call(this);
};
rawTop = 0; phase = 0;

V('au').currentTime = 300;
V('au').dispatchEvent(new window.Event("ended"));
await sleep(300);
eq(V('trkIdx'), 1, "顺序播放：播完自动切到第二首");
ok($("#ttl").textContent.includes("02 主体"), "标题更新为第二首");
eq(V('au').paused, false, "下一首自动播放");
eq(V('trkPlaying'), FILES[1].path, "自动切歌后当前播放项已更新");
ok(filesBox.scrollTop >= 0, "自动切歌后列表滚动位置有效",
   "scrollTop=" + filesBox.scrollTop);
ok(filesBox.scrollTop !== 640, "未停留在估算布局的旧位置（稳定校正已生效）");
const autoEl = [...doc.querySelectorAll("#files .fi")]
  .find(x => x.dataset.path === FILES[1].path);
ok(autoEl && autoEl.classList.contains("playing"), "新播放项带 playing 标记");
ok(autoEl && autoEl.classList.contains("locate-flash"), "新播放项带定位高亮");
window.Element.prototype.getBoundingClientRect = origGBCR;
delete filesBox.scrollTop;
delete filesBox.scrollTo;
filesBox.scrollTop = 0;

// 播完最后一首 → 停止，不越界不循环
window.openAudio(FILES[2]);
await sleep(150);
eq(V('trkIdx'), 2, "当前在最后一首");
V('au').dispatchEvent(new window.Event("ended"));
await sleep(200);
eq(V('trkIdx'), 2, "顺序播放到末尾：停在最后一首不循环");

// 切回播完停止
$("#bMode").click();
await sleep(50);
eq(V('playMode'), "stop", "再次点击切回播完停止");
ok(window.localStorage.getItem("asr.playMode") === "stop", "切回后持久化更新");

// 播完停止模式：ended 把播放头移到下一首开头，但保持暂停（不续播）
window.openAudio(FILES[0]);
await sleep(150);
V('au').currentTime = 300;         // 模拟完整听完
V('au').dispatchEvent(new window.Event("ended"));
await sleep(300);
eq(V('trkIdx'), 1, "播完停止：自动把播放头移到下一首开头");
ok($("#ttl").textContent.includes("02 主体"), "标题切到下一首");
eq(V('au').paused, true, "播完停止：不自动播放下一首");
eq(V('au').currentTime, 0, "下一首停在开头");
ok(window.localStorage.getItem("asr.lastFile") === FILES[1].path,
   "记住的是下一首，刷新后从它恢复");
const doneEl = [...doc.querySelectorAll("#files .fi")]
  .find(x => x.dataset.path === FILES[0].path);
ok(doneEl && doneEl.textContent.includes("✓ 听完"),
   "刚听完的那首显示「✓ 听完」");
ok(doneEl && !doneEl.textContent.includes("播放中"),
   "刚听完的那首不再占用「播放中」标记");

// 最后一首没有下一首可跳：停在原地，但仍要标出「✓ 听完」
window.openAudio(FILES[2]);
await sleep(150);
V('au').currentTime = 300;
V('au').dispatchEvent(new window.Event("ended"));
await sleep(200);
eq(V('trkIdx'), 2, "最后一首播完不越界");
const lastEl = [...doc.querySelectorAll("#files .fi")]
  .find(x => x.dataset.path === FILES[2].path);
ok(lastEl && lastEl.textContent.includes("✓ 听完"),
   "没有下一首时，当前项仍显示「✓ 听完」");

/* ---------------- 已听完标记 + 播完跳转可靠性 ---------------- */
console.log("\n[已听完标记与跳转]");
// 「已听完」独立持久化，不再和续播进度共用一份数据
const doneStore = JSON.parse(window.localStorage.getItem("asr.finished") || "{}");
ok(!!doneStore[FILES[0].path], "已听完标记独立持久化，不依赖进度记录");
ok(!!doneStore[FILES[2].path], "最后一首播完也写入已听完标记");

// 重新播放一个已听完的音频：进度会被清掉，但「✓ 听完」不能消失
window.openAudio(FILES[0], true, false);
await sleep(120);
V('au').currentTime = 2;
V('au').dispatchEvent(new window.Event("timeupdate"));
V('posSet')(FILES[0].path, 2, 300);      // 模拟重播开头：进度记录被清掉
await sleep(40);
window.renderFiles(FILES);
const replayEl = [...doc.querySelectorAll("#files .fi")]
  .find(x => x.dataset.path === FILES[0].path);
eq(V('posRaw')(FILES[0].path), null, "重播开头后续播进度被清空");
ok(replayEl && replayEl.textContent.includes("✓ 听完"),
   "重新播放时「✓ 听完」标识不被消除");

// 点击徽标可主动清除记录（此时 rec 为空，也要能点）
const finBadge = replayEl && replayEl.querySelector(".badge.fin");
ok(!!finBadge, "已听完项带可点击的「✓ 听完」徽标");
if (finBadge){
  finBadge.click();
  await sleep(60);
  const clearedEl = [...doc.querySelectorAll("#files .fi")]
    .find(x => x.dataset.path === FILES[0].path);
  ok(clearedEl && !clearedEl.textContent.includes("✓ 听完"),
     "点击徽标后清除「✓ 听完」标记");
  ok(!JSON.parse(window.localStorage.getItem("asr.finished") || "{}")[FILES[0].path],
     "清除标记后持久化同步");
}

// 关键回归：trkIdx 失效时，旧实现会判定「没有下一首」而不跳转
window.openAudio(FILES[0]);
await sleep(120);
window.eval("trkIdx = -1");
V('au').currentTime = 300;
V('au').dispatchEvent(new window.Event("ended"));
await sleep(280);
eq(V('trkIdx'), 1, "trkIdx 失效也能按当前文件重算下标并跳到下一首");
ok($("#ttl").textContent.includes("02 主体"), "标题已切到下一首");
ok(window.localStorage.getItem("asr.lastFile") === FILES[1].path,
   "同步记住下一首，刷新后从它恢复");

// 兜底：个别浏览器不派发 ended，播放头到末尾时由 timeupdate 补一次
window.eval("Object.defineProperty(au, 'paused', {value:false, configurable:true}); endedGuardUntil = 0;");
V('au').currentTime = 300;
V('au').dispatchEvent(new window.Event("timeupdate"));
await sleep(100);
await sleep(280);
eq(V('trkIdx'), 2, "ended 未派发时 timeupdate 兜底仍能跳到下一首");

// 模式是播放偏好，移除文件夹也不应重置
window.setPlayMode("seq");
V('setRate(1.5)');
await V('removeDir("/不存在/的目录")');
await sleep(80);
eq(V('playMode'), "seq", "移除文件夹后保留播放模式偏好");
eq(window.localStorage.getItem("asr.rate"), "1.5", "移除文件夹不重置倍速偏好");
ok($("#btnForget") === null, "已移除「清除记录」按钮");
ok(!/\$?\(['"]btnForget['"]\)/.test(scriptSrc), "JS 中无 btnForget 残留绑定");
// 侧栏底部的「刷新后自动恢复」提示也一并移除
ok($("#memTip") === null, "已移除侧栏的「刷新后自动恢复」提示");
ok(!/memTip/.test(scriptSrc), "JS 中无 memTip 残留引用");
ok(!/刷新后自动恢复/.test(html), "界面无「刷新后自动恢复」文案");
ok($(".side-ft") === null, "侧栏底部的提示条容器已移除");

/* ---------------- 递归扫描：子目录音频 ---------------- */
console.log("\n[递归扫描]");
const DIR_FILES = [
  { kind: "audio", name: "001｜内脏脂肪.mp3", path: "/L/2026.04/001.mp3",
    dir: "2026.04", relPath: "2026.04/001｜内脏脂肪.mp3", hasSubtitle: false },
  { kind: "audio", name: "002｜长寿.mp3", path: "/L/2026.04/002.mp3",
    dir: "2026.04", relPath: "2026.04/002｜长寿.mp3", hasSubtitle: false },
  { kind: "audio", name: "yy158｜HPV.mp3", path: "/L/2026.11/158.mp3",
    dir: "2026.11", relPath: "2026.11/yy158｜HPV.mp3", hasSubtitle: false },
];
window.renderFiles(DIR_FILES);
await sleep(60);
eq($$("#files .fi-dir").length, 2, "两个子目录 → 两个分组标题");
eq($$("#files .fi-dir")[0].textContent.trim(), "📁 2026.04", "第一个分组标题正确");
eq($$("#files .fi-dir")[1].textContent.trim(), "📁 2026.11", "第二个分组标题正确");
eq($$("#files .nm-dir").length, 3, "每个音频显示目录前缀");
ok($("#files .fi .nm").textContent.includes("2026.04 /"), "列表显示相对路径");
ok($("#files .fi .nm").title.includes("2026.04/"), "title 显示完整相对路径");

// 搜索可按目录名命中（applyFilter 读的是 FILE_ITEMS，先同步数据源）
window.eval("FILE_ITEMS = " + JSON.stringify(DIR_FILES));
window.eval("filterKw = '2026.11'");
window.applyFilter();
await sleep(60);
eq($$("#files .fi").length, 1, "按目录名筛选出子目录里的音频");
ok($("#files .fi .nm").textContent.includes("yy158"), "筛中的是该目录的音频");
window.eval("filterKw = ''");
window.applyFilter();

// 标题带目录
window.openAudio(DIR_FILES[2]);
await sleep(120);
ok($("#ttl").textContent.includes("2026.11 /"), "播放标题带目录前缀");

/* ---------------- 定位当前播放位置 ---------------- */
console.log("\n[定位当前播放]");
ok(!!$("#btnLocate"), "存在「定位」按钮");
ok(!!$("#searchBox"), "存在侧栏搜索框");
// 前一段测试替换过 FILE_ITEMS，这里恢复成标准列表
window.eval("FILE_ITEMS = " + JSON.stringify(FILES));
window.renderFiles(FILES);
// jsdom 的 offsetTop 恒为 0，这里验证数据与状态而非像素滚动
window.openAudio(FILES[1]);
await sleep(150);
ok($("#btnLocate").style.display !== "none", "有播放列表时显示定位按钮");
eq(V('trkPlaying'), FILES[1].path, "当前播放项已记录");
const curEl = [...doc.querySelectorAll("#files .fi")].find(x => x.dataset.path === FILES[1].path);
ok(!!curEl, "列表项带 data-path，可被定位");
ok(curEl && curEl.classList.contains("playing"), "当前播放项带 playing 标记");
// 搜索状态下点定位 → 清空搜索并定位到当前项
window.eval("filterKw = '主体'");
$("#searchBox").value = "主体";
window.applyFilter();
await sleep(60);
$("#btnLocate").click();
await sleep(80);
eq(window.eval("filterKw"), "", "定位时清空搜索关键词");
eq($("#searchBox").value, "", "搜索框被清空");
ok([...doc.querySelectorAll("#files .fi")].some(x =>
  x.dataset.path === FILES[1].path), "定位后当前项在列表中可见");
eq(doc.querySelectorAll("#files .fi").length, FILES.length,
   "定位后列表恢复为完整清单（不残留筛选态）");
// 定位函数返回成功
ok(window.locatePlaying(false) === true, "locatePlaying 成功定位返回 true");

/* ---------------- 布局：生成字幕按钮位置 + 文稿模式高度 ---------------- */
console.log("\n[布局优化]");
// 生成字幕按钮固定在控制栏，且位于自定义倍速之后
const ctl = $("#ctl") || $(".ctl");
ok(!!$("#btnGen"), "控制栏存在固定的「生成字幕」按钮");
ok($("#btnGen").closest(".ctl") !== null, "生成字幕按钮位于控制栏内");
const ctlKids = [...ctl.children];
const idxCust = ctlKids.findIndex(x => x.id === "bCust" || x.querySelector("#bCust"));
const idxGen = ctlKids.findIndex(x => x.id === "btnGen");
ok(idxCust >= 0 && idxGen >= 0 && idxGen > idxCust,
   "生成字幕按钮在自定义倍速右侧", "cust=" + idxCust + " gen=" + idxGen);
const cssText0 = html.slice(html.indexOf("<style>"), html.indexOf("</style>"));
ok($("#gen") === null, "已移除独立的生成进度面板（不再占用额外面板空间）");
ok(!/\.gen\{/.test(cssText0), "CSS 中不再有旧面板 .gen 样式");
ok(!!$("#gLabel") && !!$("#gfill"), "进度元素已收进生成按钮内部");
ok($("#gfill").closest("#btnGen") !== null, "进度填充条位于「生成字幕」按钮内");
ok($("#gLabel").closest("#btnGen") !== null, "进度文案位于「生成字幕」按钮内");

// 文稿模式：.play 加 doc-mode 类，用于压缩上方信息腾出高度
window.openAudio(FILES[0]);
await sleep(150);
window.openDoc(FILES[0].doc);
await sleep(150);
ok($("#play").classList.contains("doc-mode"), "文稿模式给播放区加 doc-mode 类");
const cssText = html.slice(html.indexOf("<style>"), html.indexOf("</style>"));
// 上部区域（标题/音频条/控制栏/动态字幕/页签）在两模式下必须完全一致，
// 否则切换时整块内容会位移 —— 只允许 doc-mode 影响下方的阅读区
ok(!/\.play\.doc-mode\s+\.phead\b/.test(cssText),
   "文稿模式不再压缩标题区间距（避免切换位移）");
ok(!/\.play\.doc-mode\s+\.ctl\b/.test(cssText),
   "文稿模式不再压缩控制栏间距（避免切换位移）");
ok(!/\.play\.doc-mode\s+\.viewtabs\b/.test(cssText),
   "文稿模式不再压缩页签行间距（避免切换位移）");
ok(/\.play\.doc-mode\s+\.doc-view\b/.test(cssText),
   "仅阅读区仍按模式区分（这是允许的）");

// 强约束：doc-mode 的选择器集合里不允许出现任何上部区域的元素
// （phead / ctl / cur / viewtabs / audio / list），否则切换必然位移
const docModeSel = [...cssText.matchAll(/\.play\.doc-mode\s+([^{,]+)\{/g)]
  .map(m => m[1].trim());
const upperSel = ['.phead', '.ctl', '.cur', '.viewtabs', 'audio', '.list'];
const offenders = docModeSel.filter(s =>
  upperSel.some(u => s === u || s.startsWith(u + ' ') || s.startsWith(u + ':') ||
                        s.startsWith(u + '.')));
eq(offenders.length, 0, "doc-mode 未作用于任何上部区域元素",
   offenders.join(" | "));
ok(docModeSel.every(s => s.startsWith('.doc-view')),
   "doc-mode 选择器只指向下方阅读区 .doc-view",
   docModeSel.join(" | "));

// 页签行高度：两模式下都必须由 .vt 决定（缩放控件 / 外部打开按钮更矮，不撑高行）
eq((cssText.match(/\.vt\{[^}]*padding:\s*([^;]+);/) || [])[1], "7px 12px 8px",
   "页签按钮内边距固定，两模式行高一致");

// 动态字幕卡片：两种模式必须共用同一套样式，切换时尺寸零变化
ok(!/\.play\.doc-mode\s+\.cur\b/.test(cssText),
   "文稿模式不再覆盖动态字幕卡片样式（与字幕模式完全一致）");
ok(!/\.play\.doc-mode\s+\.cur\s+\.t\b/.test(cssText),
   "文稿模式不再覆盖动态字幕文字样式");
const subFont = (cssText.match(/\.cur\s+\.t\{[^}]*font-size:\s*([\d.]+)px/) || [])[1];
eq(subFont, "21", "动态字幕字号为 21px");
const subRadius = (cssText.match(/\.cur\{[^}]*border-radius:\s*([\d.]+)px/) || [])[1];
eq(subRadius, "14", "动态字幕卡片圆角统一为 14px");
// .cur 基础规则只应出现一次（不存在第二套尺寸定义）
eq((cssText.match(/\.cur\{/g) || []).length, 1, "动态字幕卡片基础样式只有一份");

// 实际渲染：切换前后卡片计算样式一致
window.openAudio(FILES[0]);
await sleep(150);
window.openDoc(FILES[0].doc);
await sleep(150);
const curDocStyle = window.getComputedStyle(doc.querySelector("#curT") ? doc.querySelector(".cur") : doc.querySelector(".cur"));
const fontDoc = curDocStyle.fontSize, padDoc = curDocStyle.padding, radiusDoc = curDocStyle.borderRadius;
window.showView("sub");
await sleep(120);
const curSubStyle = window.getComputedStyle(doc.querySelector(".cur"));
eq(curSubStyle.fontSize, fontDoc, "切换到字幕模式后字号不变");
eq(curSubStyle.padding, padDoc, "切换到字幕模式后内边距不变");
eq(curSubStyle.borderRadius, radiusDoc, "切换到字幕模式后圆角不变");
ok(!$("#play").classList.contains("doc-mode"), "切回字幕后移除 doc-mode 类");

// 无字幕音频 → 显示生成按钮
window.openAudio(FILES[2]);
await sleep(200);
ok($("#btnGen").style.display !== "none", "无字幕时控制栏显示生成字幕按钮");
ok($("#btnGen").textContent.includes("在线生成"), "按钮默认文案为「在线生成」（双引擎）");
eq($("#gfill").style.width, "0%", "待生成状态进度条为空，不占空间");

// 生成过程：进度与文案全部写在按钮本体，不再出现独立面板
window.eval("runGen()");
await sleep(120);
ok($("#btnGen").classList.contains("running"), "生成中按钮进入 running 态");
ok($("#btnGen").disabled, "生成中按钮禁用，避免重复提交");
ok($("#gLabel").textContent.includes("识别中") ||
   $("#gLabel").textContent.includes("提交"),
   "进度文案显示在按钮内", $("#gLabel").textContent);
ok($("#gen") === null, "生成过程中也没有独立面板插入");
const genFill = $("#gfill").style.width;
ok(parseFloat(genFill) >= 0, "按钮内进度条宽度有效", genFill);

/* ---------------- 自定义倍速：上下键连续调整 ---------------- */
console.log("\n[自定义倍速]");
ok(!$("#rQuick"), "已移除快捷选择区");
ok(!/\.rq\b|QUICK\s*=/.test(scriptSrc), "JS 无快捷选择残留");
ok($("#rNum").title.includes("上下键"), "数字输入框提示可用上下键");

// 打开弹窗
$("#bCust").click();
await sleep(60);
ok($("#ratebox").classList.contains("show"), "点击自定义倍速打开弹窗");

// 模拟输入框上下键：连续触发 change，弹窗必须保持打开
window.setRate(1);
for (const v of ["1.05", "1.10", "1.15", "1.20"]){
  $("#rNum").value = v;
  $("#rNum").dispatchEvent(new window.Event("input", { bubbles: true }));
  $("#rNum").dispatchEvent(new window.Event("change", { bubbles: true }));
  await sleep(20);
}
ok($("#ratebox").classList.contains("show"),
   "连续点上下键后弹窗仍打开（不自动关闭）");
ok(Math.abs(V('au').playbackRate - 1.20) < 0.01,
   "连续调整后倍速为 1.20", "rate=" + V('au').playbackRate);
ok(Math.abs(parseFloat($("#rVal").textContent) - 1.20) < 0.01,
   "弹窗显示值同步为 1.20", $("#rVal").textContent);

// 滑块松手也不关闭
$("#rRange").value = "1.5";
$("#rRange").dispatchEvent(new window.Event("input", { bubbles: true }));
$("#rRange").dispatchEvent(new window.Event("change", { bubbles: true }));
await sleep(40);
ok($("#ratebox").classList.contains("show"), "滑块调整后弹窗仍打开");
ok(Math.abs(V('au').playbackRate - 1.5) < 0.01, "滑块调整生效");

// 重置也不关闭
$("#rReset").click();
await sleep(40);
ok($("#ratebox").classList.contains("show"), "重置后弹窗仍打开");
ok(Math.abs(V('au').playbackRate - 1) < 0.01, "重置为 1x");

// Esc 仍可关闭
doc.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
await sleep(40);
ok(!$("#ratebox").classList.contains("show"), "Esc 可关闭弹窗");

/* ---------------- 倍速步进按钮（方案C：横排 ▼ ▲）---------------- */
console.log("\n[倍速步进按钮]");
ok(!!$("#rDown") && !!$("#rUp"), "存在减少 / 增加两个步进按钮");
const stepRow = $("#rUp").closest(".pop-row");
ok(!!stepRow, "步进按钮位于倍速弹窗行内");
// 横排：▼ 在左、▲ 在右（两者同在 .step2 容器内并列）
const step2 = $("#rUp").closest(".step2");
ok(!!step2, "两个步进按钮同在 .step2 容器内");
const stepKids = step2 ? [...step2.children] : [];
const iDown = stepKids.findIndex(x => x.id === "rDown");
const iUp = stepKids.findIndex(x => x.id === "rUp");
ok(iDown >= 0 && iUp > iDown, "▼ 在左、▲ 在右（横排）", `down=${iDown} up=${iUp}`);
// 容器为横排布局
const s2css = (cssAll.match(/\.step2\{[^}]*\}/) || [""])[0];
ok(/display:\s*flex/.test(s2css), "步进容器为 flex 布局（横排）");
ok(/flex-direction:\s*column/.test(s2css) === false, "步进容器不是竖排");
// 按钮尺寸明显大于原生 spinner（原生约 10px）
const stepCss = (cssAll.match(/\.step2 button\{[^}]*\}/) || [""])[0];
const wm = (stepCss.match(/width:\s*(\d+)px/) || [])[1];
const hm = (stepCss.match(/height:\s*(\d+)px/) || [])[1];
ok(!!wm && parseInt(wm) >= 24, "步进按钮宽度 ≥ 24px（原生约 10px）", "w=" + wm);
ok(!!hm && parseInt(hm) >= 26, "步进按钮高度 ≥ 26px", "h=" + hm);
// 原生 spinner 已隐藏，避免与自定义按钮重复
ok(/#rNum::-webkit-outer-spin-button/.test(cssAll), "已隐藏原生 spinner");
// 箭头是 SVG 而非字符
ok(!!$("#rUp svg") && !!$("#rDown svg"), "步进按钮使用 SVG 箭头");
const upPath = $("#rUp svg") ? ($("#rUp svg").innerHTML || "") : "";
const downPath = $("#rDown svg") ? ($("#rDown svg").innerHTML || "") : "";
ok(/M6 15l6-6 6 6/.test(upPath), "▲ 箭头朝上");
ok(/M6 9l6 6 6-6/.test(downPath), "▼ 箭头朝下");

// 点击 ▼ 减少 0.05
$("#bCust").click();
await sleep(50);
window.setRate(1.00);
await sleep(30);
const r0 = V('au').playbackRate;
$("#rDown").dispatchEvent(new window.MouseEvent("mousedown", { bubbles: true }));
$("#rDown").dispatchEvent(new window.MouseEvent("mouseup", { bubbles: true }));
await sleep(60);
ok(Math.abs(V('au').playbackRate - (r0 - 0.05)) < 0.011,
   "点击 ▼ 倍速减少 0.05", "rate=" + V('au').playbackRate);
// 点击 ▲ 增加 0.05
$("#rUp").dispatchEvent(new window.MouseEvent("mousedown", { bubbles: true }));
$("#rUp").dispatchEvent(new window.MouseEvent("mouseup", { bubbles: true }));
await sleep(60);
ok(Math.abs(V('au').playbackRate - r0) < 0.011,
   "点击 ▲ 倍速恢复到原值", "rate=" + V('au').playbackRate);
// 步进不会关闭弹窗
ok($("#ratebox").classList.contains("show"), "步进后弹窗仍保持打开");
// 到达上限时 ▲ 禁用
window.setRate(3);
await sleep(40);
ok($("#rUp").disabled === true, "倍速到上限 3x 时 ▲ 禁用");
ok($("#rDown").disabled === false, "上限时 ▼ 仍可用");
// 到达下限时 ▼ 禁用
window.setRate(0.25);
await sleep(40);
ok($("#rDown").disabled === true, "倍速到下限 0.25x 时 ▼ 禁用");
ok($("#rUp").disabled === false, "下限时 ▲ 仍可用");

/* ---------------- 文稿缩放 ---------------- */
console.log("\n[文稿缩放]");
ok(!!$("#docZoom"), "存在文稿缩放控件");
ok(!!$("#docZoomIn") && !!$("#docZoomOut"), "存在放大/缩小按钮");
eq($("#docZoomVal").textContent, "100%", "默认缩放 100%");

// 进入文稿视图 → 缩放控件显示
window.openAudio(FILES[0]);
await sleep(150);
window.openDoc(FILES[0].doc);
await sleep(150);
ok($("#docZoom").style.display !== "none", "文稿视图显示缩放控件");

// 连续放大
$("#docZoomIn").click();
await sleep(30);
$("#docZoomIn").click();
await sleep(30);
ok(V('docScale') > 1, "放大后倍率 > 1", "scale=" + V('docScale'));
ok($("#docZoomVal").textContent !== "100%", "百分比文字同步变化",
   $("#docZoomVal").textContent);
ok(doc.documentElement.style.getPropertyValue("--doc-scale") === String(V('docScale')),
   "CSS 变量 --doc-scale 已应用");

// 缩小回来
const beforeShrink = V('docScale');
$("#docZoomOut").click();
await sleep(30);
ok(V('docScale') < beforeShrink, "缩小后倍率下降");
// 点击百分比恢复 100%
$("#docZoomVal").click();
await sleep(30);
eq(V('docScale'), 1, "点击百分比恢复 100%");
eq($("#docZoomVal").textContent, "100%", "百分比文字复位");

// 持久化
window.setDocScale(1.5);
await sleep(30);
ok(window.localStorage.getItem("asr.docScale") === "1.5", "缩放级别已持久化");

// 边界：到顶/到底按钮禁用
window.setDocScale(2);
await sleep(30);
ok($("#docZoomIn").disabled, "放大到 200% 后放大按钮禁用");
window.setDocScale(0.6);
await sleep(30);
ok($("#docZoomOut").disabled, "缩小到 60% 后缩小按钮禁用");
window.setDocScale(1);

// 切回字幕 → 缩放控件隐藏
window.showView("sub");
await sleep(30);
eq($("#docZoom").style.display, "none", "字幕视图隐藏缩放控件");

console.log("\n[接口契约]");
const probeBody = html.indexOf('j.sections');
ok(probeBody === -1, "前端不再依赖 sections 字段");
window.setTitle("");
eq(doc.title, "音频字幕播放器", "setTitle('') 回到应用名");
window.setTitle("02 主体.mp3");
eq(doc.title, "02 主体.mp3 · 音频字幕播放器", "setTitle 显示当前音频名");
window.setTitle("");
eq(doc.title, "音频字幕播放器", "无播放音频时标签标题回到应用名");

/* ---------------- 字幕小窗（方案 B）---------------- */
console.log("\n[字幕小窗]");
ok(!!$("#bMini"), "控制栏存在「字幕小窗」按钮");
ok(!!$("#bMini .ico svg"), "小窗按钮使用 SVG 图标");
// 入口按钮带 style="display:none"，打开音频后才显示
ok(/id="bMini"[^>]*style="display:none"/.test(html),
   "小窗按钮初始为隐藏（style=\"display:none\"）");
// 小窗模板必须完整（模板内的 script 标签已转义，不会截断主脚本）
ok(/const MINI_DOC = `/.test(scriptSrc), "存在小窗 HTML 模板");
ok(scriptSrc.includes("<\\/script>"),
   "模板内的 </script> 已转义（否则会截断主脚本）");
ok(!/<\/script>[\s\S]*<\/script>[\s\S]*<\/script>/.test(scriptSrc),
   "主脚本内无未转义的 script 结束标签");
// 模板含三行字幕 + 进度条 + 播放控制
const miniDoc = (scriptSrc.match(/const MINI_DOC = `([\s\S]*?)`;/) || [])[1] || "";
ok(/id="lnPrev"/.test(miniDoc) && /id="lnCur"/.test(miniDoc) &&
   /id="lnNext"/.test(miniDoc), "小窗含上一句 / 当前句 / 下一句三行");
ok(/class="ln prev"/.test(miniDoc) && /class="ln cur"/.test(miniDoc),
   "三行样式类分别为 prev / cur");
// 三行字号统一 17px，层次由颜色 / 字重 / 透明度区分
// 字号写在 .a / .b 上（两层文本都要生效）
ok(/\.ln\.prev \.a,\.ln\.prev \.b,\.ln\.next \.a,\.ln\.next \.b\{[^}]*font-size:17px/.test(miniDoc),
   "上下句字号 17px（与当前句一致）");
ok(/\.ln\.cur \.a,\.ln\.cur \.b\{[^}]*font-size:17px/.test(miniDoc),
   "当前句字号 17px");
ok(/\.ln\.cur \.a,\.ln\.cur \.b\{[^}]*font-weight:600/.test(miniDoc),
   "当前句用字重区分（600）");
ok(/\.ln\.prev \.a,\.ln\.prev \.b,\.ln\.next \.a,\.ln\.next \.b\{[^}]*font-weight:400/.test(miniDoc),
   "上下句字重 400");
ok(/\.ln\.cur \.a,\.ln\.cur \.b\{[^}]*color:var\(--sub\)/.test(miniDoc),
   "当前句用主题色区分");
ok(/\.ln\.prev,\.ln\.next\{[^}]*opacity:\.9/.test(miniDoc),
   "上下句透明度 .9（次要层级）");
ok(!/font-size:16px/.test(miniDoc), "已无 16px 的字号差异");
ok(/\.ln\{[^}]*line-height:21\.25px/.test(miniDoc),
   "歌词行高固定 21.25px（= 17px × 1.25）");
// 长条形窗口 + 悬停让位
ok(/const w = 640, h = 88;/.test(scriptSrc), "窗口尺寸 640×88（长条形）");
// 画中画（Document PiP）：窗口默认置顶 —— 这是普通小窗做不到的
ok(/documentPictureInPicture/.test(scriptSrc), "使用 Document Picture-in-Picture API");
ok(/async function openMiniPiP/.test(scriptSrc), "存在画中画打开函数");
ok(/api\.requestWindow/.test(scriptSrc), "通过 requestWindow 申请画中画窗口");
ok(/openMiniPiP\(\)/.test(scriptSrc) && /openMiniWindow\(\)/.test(scriptSrc),
   "画中画优先 + 普通小窗降级");
ok(/let miniIsPiP = false/.test(scriptSrc), "记录当前是否为画中画模式");
// 画中画窗口的 parent 是它自己、且没有 opener → 必须注入 __host 代理
ok(/Object\.defineProperty\(win, '__host'/.test(scriptSrc),
   "向画中画窗口注入 __host 通信代理");
ok(/function handleMiniMsg\(d, src\)/.test(scriptSrc),
   "消息处理抽为 handleMiniMsg（postMessage 与 __host 共用）");
ok(/handleMiniMsg\(e\.data, e\.source\)/.test(scriptSrc),
   "标准 postMessage 通道校验来源后转入 handleMiniMsg");
// 小窗三通道 + 主题本地锁定
ok(/window\.__host && window\.__host\.postMessage/.test(miniDoc),
   "小窗通信通道①：画中画 __host 代理");
ok(/window\.opener && !window\.opener\.closed/.test(miniDoc),
   "小窗通信通道②：普通小窗 opener");
ok(/window\.__themeLocked = true/.test(miniDoc),
   "小窗切换主题后立即本地锁定（防主窗口推送覆盖）");
ok(/win\.addEventListener\('pagehide'/.test(scriptSrc),
   "画中画窗口关闭时同步主窗口状态");
// 画中画窗口没有 window.opener，必须用 window.parent 通信
ok(/window\.parent && window\.parent !== window/.test(miniDoc),
   "小窗用 window.parent 通信（画中画无 opener）");
ok(/window\.opener && !window\.opener\.closed/.test(miniDoc),
   "同时保留 opener 通道（普通小窗兼容）");
// 轮询检测兼容两种宿主
ok(/miniIsPiP[\s\S]{0,120}documentPictureInPicture\.window/.test(scriptSrc),
   "轮询检测兼容画中画与普通小窗");
ok(/\.song:hover \.lyric/.test(miniDoc) && /translateY\(-22px\)/.test(miniDoc),
   "悬停时歌词区上移，让出控制条空间");
// 桌面歌词式：整条可拖拽、背景半透明毛玻璃、控制条默认收起
ok(/-webkit-app-region:\s*drag/.test(miniDoc), "小窗整条可拖拽移动");
ok(/backdrop-filter:\s*blur/.test(miniDoc), "小窗背景为半透明毛玻璃");
ok(/\.ctl\{[^}]*opacity:0/.test(miniDoc), "控制条默认收起（不占视觉）");
ok(/\.song:hover \.ctl/.test(miniDoc), "鼠标移入时控制条浮现");
ok(/id="bar"/.test(miniDoc) && /id="fill"/.test(miniDoc), "小窗含进度条");
ok(/id="bPlay"/.test(miniDoc) && /id="bPrev"/.test(miniDoc) &&
   /id="bNext"/.test(miniDoc), "小窗含播放 / 上一个 / 下一个按钮");
ok(/id="bTheme"/.test(miniDoc) && /id="bClose"/.test(miniDoc),
   "小窗含主题切换与关闭按钮");
// 播放键：圆底加亮，暂停双竖线才看得清
ok(/\.ctl button\.pri\{[^}]*border-radius:50%/.test(miniDoc),
   "播放键为圆形按钮（醒目）");
ok(/\.ctl button\.pri\{[^}]*background:var\(--sub\)/.test(miniDoc),
   "播放键用主题色作底（对比度高）");
// 暂停图标必须是填充矩形（描边路径在 stroke:none 下画不出来）
ok(/ICON_PAUSE = '<rect x="6\.8"/.test(miniDoc),
   "暂停图标为填充矩形（描边路径在 fill 模式下不可见）");
// 字幕切换：原地交叉淡化（无位移）
ok(/class="ln prev" id="lnPrev"><span class="a">/.test(miniDoc),
   "每行含 .a / .b 两层文本");
ok(/\.ln \.a,\.ln \.b\{[^}]*transition:opacity .34s ease/.test(miniDoc),
   "两层文本各有 opacity 过渡（交叉淡化）");
ok(/\.ln\.swap \.a\{opacity:0\}/.test(miniDoc) &&
   /\.ln\.swap \.b\{opacity:1\}/.test(miniDoc),
   "swap 时 .a 淡出、.b 淡入（同时进行，无先消失再出现的闪烁）");
ok(/\.ln \.b\{[^}]*position:absolute/.test(miniDoc), ".b 绝对定位叠在 .a 上");
ok(/\.ln\.snapx \.a,\.ln\.snapx \.b\{transition:none !important\}/.test(miniDoc),
   "搬运文本时禁用过渡（避免闪动）");
// 位移方案必须彻底移除 —— 位移后瞬移归位是「上去后又回落」的根源
ok(!/\.track\.up\{/.test(miniDoc) && !/\.track\.down\{/.test(miniDoc),
   "已移除轨道位移类");
ok(!/\.track\.snap\{/.test(miniDoc), "已移除轨道 snap");
ok(!/transition:transform .42s/.test(miniDoc), "已移除轨道位移过渡");
ok(!/__scrolling/.test(scriptSrc) && !/__lyTimer/.test(scriptSrc),
   "JS 中已无位移状态变量");
ok(/function settleLyric/.test(miniDoc) && /function setLine/.test(miniDoc),
   "淡化结束后搬运文本（settleLyric / setLine）");
ok(/window\.__lastIdx/.test(scriptSrc), "按句子序号判断滚动方向");
ok(/noCues/.test(scriptSrc),
   "序号无效（无字幕 / 切歌瞬间）时直接写入不做动画");
// 通信协议
ok(/postMessage\(\{mini:1, cmd:'state'/.test(scriptSrc),
   "主窗口通过 postMessage 推送状态");
ok(/case 'toggle'/.test(scriptSrc) && /case 'prev'/.test(scriptSrc) &&
   /case 'next'/.test(scriptSrc) && /case 'seek'/.test(scriptSrc),
   "主窗口接收 toggle / prev / next / seek 指令");
ok(/e\.source !== miniWin/.test(scriptSrc), "校验消息来源（只接受小窗的指令）");
ok(/miniWin\.closed/.test(scriptSrc), "检测小窗是否被手动关闭");
console.log("\n────────────────────────────");
console.log(`通过 ${pass} / 失败 ${fail}`);
if (failures.length) { console.log("\n失败明细:"); failures.forEach(f => console.log("  · " + f)); }
process.exit(fail ? 1 : 0);
})();
