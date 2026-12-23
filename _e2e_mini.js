/**
 * E2E 测试：字幕小窗（方案 B · 独立小窗 + 实时同步）
 * 方法：从 index.html 提取 MINI_DOC 模板 → jsdom 中执行 → 模拟主窗口推送与控制指令
 * 运行：NODE_PATH=<node_modules> node _e2e_mini.js
 */
const fs = require("fs");
const { JSDOM, VirtualConsole } = require("jsdom");
const html = fs.readFileSync(require("path").join(__dirname, "index.html"), "utf8");

const i = html.indexOf("const MINI_DOC = `");
const j = html.indexOf("`;", i);
let src = html.slice(i, j);
src = src.replace('<\\/script>', '</script>').replace('<\\script>', '<script>');
const body = src.slice(src.indexOf('`') + 1);
const miniCss = (body.match(/<style>([\s\S]*?)<\/style>/) || [""])[0];
const miniSrc = body;
const mainSrc = (html.match(/<script>([\s\S]*?)<\/script>/g) || []).pop() || "";

const dom = new JSDOM(body, {
  runScripts: "dangerously", pretendToBeVisual: true,
  url: "http://localhost/mini.html", virtualConsole: new VirtualConsole(),
  beforeParse(w) {
    w.opener = { postMessage: (m) => { w.__sent = (w.__sent || []); w.__sent.push(m); } };
  }
});
const { window } = dom, doc = window.document;
let scriptErr = null;
dom.virtualConsole.on("jsdomError", e => { scriptErr = e; });
const sleep = ms => new Promise(r => setTimeout(r, ms));

const checks = [];
const ok = (c, n, d) => checks.push((c ? "  ✓ " : "  ✗ ") + n + (c ? "" : "  → " + (d === undefined ? "" : d)));

(async () => {
  const $ = s => doc.querySelector(s);
  await sleep(150);

  ok(!!$("#lnPrev"), "存在上一句行");
  ok(!!$("#lnCur"), "存在当前句行");
  ok(!!$("#lnNext"), "存在下一句行");
  ok(!!$("#bar") && !!$("#fill"), "存在进度条");
  ok(!!$("#bPlay") && !!$("#bPrev") && !!$("#bNext"), "存在播放/上一个/下一个按钮");
  ok(!!$("#bTheme") && !!$("#bClose"), "存在主题切换与关闭按钮");
  ok($("#bPlay").classList.contains("pri"), "播放按钮为主按钮");
  ok(!!$("#bPlay svg") && !!$("#bPrev svg") && !!$("#bNext svg"), "控制按钮使用 SVG 图标");
  ok((window.__sent || []).some(m => m.cmd === "ready"), "小窗就绪后主动请求状态");

  // 模拟主窗口推送：播放中、有上下句
  window.postMessage({ mini: 1, cmd: "state", arg: {
    title: "01 开场.mp3", idx: 0, total: 3, prev: "上一句内容", cur: "当前这句是重点",
    next: "下一句内容", t: 100, dur: 300, tTxt: "1:40", dTxt: "5:00",
    playing: true, noPrev: false, noNext: false, theme: "dark" } }, "*");
  await sleep(80);

  ok($("#lnPrev").textContent === "上一句内容", "上一句内容正确");
  ok($("#lnCur").textContent === "当前这句是重点", "当前句内容正确");
  ok($("#lnNext").textContent === "下一句内容", "下一句内容正确");
  ok($("#ttl").textContent === "01 开场.mp3", "标题同步");
  ok($("#tm").textContent === "1:40 / 5:00", "时间显示同步", $("#tm").textContent);
  const w = parseFloat($("#fill").style.width);
  ok(Math.abs(w - 33.33) < 0.5, "进度条宽度 33%", "w=" + $("#fill").style.width);
  ok($("#icoPlay").innerHTML.includes('<rect x="6.8"'),
     "播放中显示暂停图标（填充矩形）", $("#icoPlay").innerHTML);
  ok($("#bNext").disabled === false, "有下一个音频时「下一个」可用");
  ok($("#bPrev").disabled === false, "「上一个」可用");
  ok($("#lnPrev").classList.contains("prev") && $("#lnCur").classList.contains("cur"),
     "三行样式类正确（prev/cur/next）");

  // 点击控制按钮应回调主窗口
  $("#bPlay").click(); $("#bPrev").click(); $("#bNext").click();
  const cmds = (window.__sent || []).map(m => m.cmd);
  ok(cmds.includes("toggle"), "点击播放回调 toggle");
  ok(cmds.includes("prev"), "点击上一个回调 prev");
  ok(cmds.includes("next"), "点击下一个回调 next");

  // 进度条点击跳转（jsdom 无布局，注入非零宽度模拟真实浏览器）
  const barEl = $("#bar");
  barEl.getBoundingClientRect = () => ({ left: 0, width: 200, top: 0, bottom: 4, height: 4, right: 200 });
  barEl.dispatchEvent(new window.MouseEvent("click", { clientX: 50, bubbles: true }));
  const seek = (window.__sent || []).find(m => m.cmd === "seek");
  ok(!!seek && Math.abs(seek.arg - 0.25) < 0.01, "点击进度条 25% 处回调 seek=0.25", JSON.stringify(seek));

  // 主题切换
  $("#bTheme").click();
  ok(doc.documentElement.getAttribute("data-theme") === "light", "主题切换为浅色");

  // 空格键
  const t0 = (window.__sent || []).filter(m => m.cmd === "toggle").length;
  doc.dispatchEvent(new window.KeyboardEvent("keydown", { key: " ", code: "Space", bubbles: true }));
  ok((window.__sent || []).filter(m => m.cmd === "toggle").length === t0 + 1, "空格键触发 toggle");

  // 暂停态 + 首尾边界
  window.postMessage({ mini: 1, cmd: "state", arg: {
    title: "末首", idx: 2, total: 3, prev: "", cur: "最后一句", next: "",
    t: 0, dur: 0, tTxt: "0:00", dTxt: "0:00",
    playing: false, noPrev: true, noNext: true, theme: "dark" } }, "*");
  await sleep(60);
  ok($("#bNext").disabled === true, "最后一个音频时「下一个」禁用");
  ok($("#bPrev").disabled === true, "第一个音频时「上一个」禁用");
  ok($("#icoPlay").innerHTML.includes("M8 5.5v13"), "暂停态显示播放图标（填充三角）",
     $("#icoPlay").innerHTML);
  ok($("#fill").style.width === "0%", "时长未知时进度条为 0", $("#fill").style.width);
  const before = (window.__sent || []).length;
  $("#bNext").click(); $("#bPrev").click();
  ok((window.__sent || []).length === before, "禁用态点击不产生回调");

  // 空字幕状态
  window.postMessage({ mini: 1, cmd: "state", arg: {
    title: "无字幕.mp3", idx: -1, total: 0, prev: "", cur: "", next: "",
    t: 5, dur: 100, tTxt: "0:05", dTxt: "1:40",
    playing: true, noPrev: false, noNext: false, theme: "dark" } }, "*");
  await sleep(60);
  ok($("#lnCur").textContent === "", "无字幕时当前句为空");
  ok($("#tm").textContent === "0:05 / 1:40", "无字幕时进度仍正常显示");

  // ---------- 字幕切换：原地交叉淡化（无位移）----------
  const trk = $("#track");
  const lineOf = id => {
    const el = $(id);
    return { el, a: el.querySelector(".a"), b: el.querySelector(".b") };
  };
  const L = { prev: lineOf("#lnPrev"), cur: lineOf("#lnCur"), next: lineOf("#lnNext") };
  ok(!!trk, "存在歌词轨道容器");
  ok(!!L.cur.a && !!L.cur.b, "每行含 .a / .b 两层文本");
  ok(L.cur.b.textContent === "", "初始 .b 为空", JSON.stringify(L.cur.b.textContent));

  // 首次推送（无旧文本）→ 直接写入，不做动画
  window.__lastIdx = undefined;
  window.postMessage({ mini: 1, cmd: "state", arg: {
    title: "x", idx: 0, total: 5, prev: "", cur: "第一句", next: "第二句",
    t: 0, dur: 25, tTxt: "0:00", dTxt: "0:25", playing: true,
    noPrev: true, noNext: false, theme: "dark" } }, "*");
  await sleep(80);
  ok(window.__lastIdx === 0, "已记录基准序号 0", "idx=" + window.__lastIdx);
  ok(L.cur.a.textContent === "第一句", "首次推送直接写入 .a", L.cur.a.textContent);
  ok(!L.cur.el.classList.contains("swap"), "首次推送不加 swap（无动画）");

  // 换句 → 交叉淡化：新文本先进 .b，再 swap
  window.postMessage({ mini: 1, cmd: "state", arg: {
    title: "x", idx: 1, total: 5, prev: "第一句", cur: "第二句", next: "第三句",
    t: 6, dur: 25, tTxt: "0:06", dTxt: "0:25", playing: true,
    noPrev: false, noNext: false, theme: "dark" } }, "*");
  await sleep(60);
  ok(L.cur.b.textContent === "第二句", "新文本写入 .b（淡入层）", L.cur.b.textContent);
  ok(L.cur.a.textContent === "第一句", "旧文本仍在 .a（淡出层）", L.cur.a.textContent);
  ok(L.cur.el.classList.contains("swap"), "加 swap 触发交叉淡化");
  // 位置不变：轨道没有任何位移类
  ok(!trk.classList.contains("up") && !trk.classList.contains("down"),
     "轨道无位移类（位置不变）", trk.className);
  const tf = (window.getComputedStyle(trk).transform || "");
  ok(!/matrix/.test(tf) || tf === "none",
     "轨道无位移 transform", tf);

  // 淡化结束后：.b 的文本搬回 .a，摘掉 swap
  await sleep(420);
  ok(L.cur.a.textContent === "第二句", "淡化后 .b 文本搬回 .a", L.cur.a.textContent);
  ok(L.cur.b.textContent === "", ".b 已清空");
  ok(!L.cur.el.classList.contains("swap"), "swap 已摘除");
  ok(L.prev.a.textContent === "第一句", "上一句已更新");
  ok(L.next.a.textContent === "第三句", "下一句已更新");

  // 后退
  window.postMessage({ mini: 1, cmd: "state", arg: {
    title: "x", idx: 0, total: 5, prev: "", cur: "第一句", next: "第二句",
    t: 1, dur: 25, tTxt: "0:01", dTxt: "0:25", playing: true,
    noPrev: true, noNext: false, theme: "dark" } }, "*");
  await sleep(60);
  ok(L.cur.el.classList.contains("swap"), "后退同样触发交叉淡化");
  await sleep(420);
  ok(L.cur.a.textContent === "第一句", "后退后当前句正确");

  // 同一句内（timeupdate 高频）→ 不动
  window.postMessage({ mini: 1, cmd: "state", arg: {
    title: "x", idx: 0, total: 5, prev: "", cur: "第一句", next: "第二句",
    t: 2, dur: 25, tTxt: "0:02", dTxt: "0:25", playing: true,
    noPrev: true, noNext: false, theme: "dark" } }, "*");
  await sleep(60);
  ok(!L.cur.el.classList.contains("swap"), "同一句内不触发淡化（防 timeupdate 抖动）");

  // 连续快速切句：应立即接上，不排队
  window.postMessage({ mini: 1, cmd: "state", arg: {
    title: "x", idx: 1, total: 5, prev: "第一句", cur: "第二句", next: "第三句",
    t: 6, dur: 25, tTxt: "0:06", dTxt: "0:25", playing: true,
    noPrev: false, noNext: false, theme: "dark" } }, "*");
  await sleep(50);
  window.postMessage({ mini: 1, cmd: "state", arg: {
    title: "x", idx: 2, total: 5, prev: "第二句", cur: "第三句", next: "第四句",
    t: 11, dur: 25, tTxt: "0:11", dTxt: "0:25", playing: true,
    noPrev: false, noNext: false, theme: "dark" } }, "*");
  await sleep(60);
  ok(L.cur.b.textContent === "第三句", "连续切句时新文本直接接上",
     L.cur.b.textContent);
  await sleep(420);
  ok(L.cur.a.textContent === "第三句", "连续切句后最终文本正确", L.cur.a.textContent);
  ok(window.__lastIdx === 2, "序号已更新为 2", "idx=" + window.__lastIdx);

  // 序号无效（无字幕）→ 不动画
  window.postMessage({ mini: 1, cmd: "state", arg: {
    title: "x", idx: -1, total: 0, prev: "", cur: "", next: "",
    t: 0, dur: 25, tTxt: "0:00", dTxt: "0:25", playing: true,
    noPrev: true, noNext: true, theme: "dark" } }, "*");
  await sleep(80);
  ok(L.cur.a.textContent === "", "无字幕时当前句清空", JSON.stringify(L.cur.a.textContent));
  await sleep(420);

  // ---------- 防闪：淡化中收到同句推送不应被截断 ----------
  const L2 = { prev: lineOf("#lnPrev"), cur: lineOf("#lnCur"), next: lineOf("#lnNext") };
  // 前面的「无字幕」测试把序号留成 -1，先推一个已知序号作基准
  window.postMessage({ mini: 1, cmd: "state", arg: {
    title: "x", idx: 2, total: 8, prev: "第一句", cur: "第二句", next: "第三句",
    t: 11, dur: 40, tTxt: "0:11", dTxt: "0:40", playing: true,
    noPrev: false, noNext: false, theme: "dark" } }, "*");
  await sleep(460);
  // 触发一次换句，让 .b 有内容、淡化进行中
  window.postMessage({ mini: 1, cmd: "state", arg: {
    title: "x", idx: 3, total: 8, prev: "第二句", cur: "第三句", next: "第四句",
    t: 16, dur: 40, tTxt: "0:16", dTxt: "0:40", playing: true,
    noPrev: false, noNext: false, theme: "dark" } }, "*");
  await sleep(60);
  ok(L2.cur.b.textContent === "第三句", "淡化中 .b 已是新文本", L2.cur.b.textContent);
  ok(L2.cur.el.classList.contains("swap"), "淡化进行中（swap 已加）");

  // 关键：淡化中同句再次推送（timeupdate 高频）→ 必须完全不动，不能重新触发 swap
  const clsBefore = L2.cur.el.className;
  const bBefore = L2.cur.b.textContent;
  const aBefore = L2.cur.a.textContent;
  window.postMessage({ mini: 1, cmd: "state", arg: {
    title: "x", idx: 3, total: 8, prev: "第二句", cur: "第三句", next: "第四句",
    t: 16.2, dur: 40, tTxt: "0:16", dTxt: "0:40", playing: true,
    noPrev: false, noNext: false, theme: "dark" } }, "*");
  await sleep(40);
  ok(L2.cur.el.className === clsBefore,
     "淡化中同句推送不改变类（不重新触发 swap）",
     clsBefore + " → " + L2.cur.el.className);
  ok(L2.cur.b.textContent === bBefore, "淡化中同句推送不动 .b");
  ok(L2.cur.a.textContent === aBefore, "淡化中同句推送不动 .a");

  // 淡化结束后正常搬运
  await sleep(460);
  ok(L2.cur.a.textContent === "第三句", "淡化后文本搬回 .a", L2.cur.a.textContent);
  ok(L2.cur.b.textContent === "", ".b 已清空");
  ok(!L2.cur.el.classList.contains("swap"), "swap 已摘除");

  // 同句高频推送不应重置定时器（否则 settle 永远排不上，停在中间态）
  window.postMessage({ mini: 1, cmd: "state", arg: {
    title: "x", idx: 4, total: 8, prev: "第三句", cur: "第四句", next: "第五句",
    t: 21, dur: 40, tTxt: "0:21", dTxt: "0:40", playing: true,
    noPrev: false, noNext: false, theme: "dark" } }, "*");
  await sleep(60);
  // 连续 5 次同句推送（模拟 timeupdate）
  for (let k = 0; k < 5; k++){
    window.postMessage({ mini: 1, cmd: "state", arg: {
      title: "x", idx: 4, total: 8, prev: "第三句", cur: "第四句", next: "第五句",
      t: 21 + k * 0.1, dur: 40, tTxt: "0:21", dTxt: "0:40", playing: true,
      noPrev: false, noNext: false, theme: "dark" } }, "*");
    await sleep(30);
  }
  await sleep(460);
  ok(L2.cur.a.textContent === "第四句",
     "高频同句推送后仍能正常搬运（定时器未被反复重置）", L2.cur.a.textContent);
  ok(L2.cur.b.textContent === "", "高频推送后 .b 已清空");
  ok(!L2.cur.el.classList.contains("swap"), "高频推送后 swap 已摘除");

  // 源码断言：目标文本判断必须兼顾 _pending（淡化中）与 .a
  ok(/var target = \(el\._pending !== undefined\) \? el\._pending : a\.textContent/.test(miniSrc),
     "目标文本判断兼顾 _pending 与 .a（淡化中不会被误判为「变了」）");
  ok(/el\._pending = text;/.test(miniSrc), "淡化时记录目标文本到 _pending（可为 ''）");
  ok(/if \(el\._pending !== undefined\) a\.textContent = el\._pending/.test(miniSrc),
     "搬运时用 _pending（空字符串也能正确搬运 → 末句 next 清空）");
  ok(!/b\.textContent !== ''/.test(miniSrc),
     "已无 textContent 空串判断（那会让末句 next 清空失败）");
  ok(/function lineText/.test(miniSrc), "存在 lineText（取当前可见文本）");
  ok(/if \(!changed\) return;/.test(miniSrc),
     "文本未变时不重置定时器（防 settle 排不上）");
  ok(/lyricTimer = setTimeout\(settleLyric, 400\)/.test(miniSrc),
     "搬运延时 400ms（淡化 340ms + 60ms 余量）");
  ok(/void el\.offsetWidth;\s*\/\/ 强制重排，让上述改动在同一帧内生效/.test(miniSrc),
     "搬运后强制重排（同一帧内生效，避免闪）");

  // ---------- CSS 语法完整性（曾因 body 规则被切断导致括号失衡、字幕消失）----------
  {
    const cssNoComment = miniCss.replace(/\/\*[\s\S]*?\*\//g, "");
    const open = (cssNoComment.match(/\{/g) || []).length;
    const close = (cssNoComment.match(/\}/g) || []).length;
    ok(open === close, "CSS 花括号配平（不配平会让后续规则全部失效）",
       `开 ${open} / 闭 ${close}`);
    ok(/body\{background:#16161a;overflow:hidden;margin:0;padding:0;\s*font:/.test(miniCss),
       "body 规则完整（声明未被切断）");
    // 关键规则必须都在
    ok(/\.song\{position:fixed;inset:0/.test(miniCss), ".song 定位规则完好");
    ok(/\.lyric\{flex:1/.test(miniCss), ".lyric 弹性布局规则完好");
    ok(/\.ln\.cur \.a,\.ln\.cur \.b\{/.test(miniCss), "当前句样式规则完好");
    // 逐行跟踪括号深度：深度为 0 时不应再出现「属性: 值;」形式的声明行
    // （那是规则被切断、声明悬空的征兆 —— 曾导致 body 后续规则全部失效）
    let depth = 0;
    const orphans = [];
    for (const raw of cssNoComment.split("\n")){
      const line = raw.trim();
      if (!line) continue;
      if (depth === 0 && /^[a-z-]+\s*:/.test(line) && !line.endsWith("{")){
        orphans.push(line.slice(0, 60));
      }
      for (const ch of line){
        if (ch === "{") depth++;
        else if (ch === "}") depth--;
      }
    }
    ok(orphans.length === 0, "无悬空的 CSS 声明（括号深度为 0 时不应有属性声明）",
       orphans.slice(0, 3).join(" | "));
  }

  // ---------- CSS 结构 ----------
  ok(/\.ln \.a,\.ln \.b\{[^}]*transition:opacity .34s ease/.test(miniCss),
     "两层文本各有 opacity 过渡（交叉淡化）");
  ok(/\.ln\.swap \.a\{opacity:0\}/.test(miniCss) &&
     /\.ln\.swap \.b\{opacity:1\}/.test(miniCss),
     "swap 时 .a 淡出、.b 淡入（同时进行）");
  ok(/\.ln \.b\{[^}]*position:absolute/.test(miniCss),
     ".b 绝对定位叠在 .a 上");
  ok(/\.ln\.snapx \.a,\.ln\.snapx \.b\{transition:none !important\}/.test(miniCss),
     "搬运文本时禁用过渡（避免闪动）");
  // 位移方案必须彻底移除
  ok(!/\.track\.up\{/.test(miniCss) && !/\.track\.down\{/.test(miniCss),
     "已移除轨道位移类（位移后瞬移归位是「回落」的根源）");
  ok(!/\.track\.snap\{/.test(miniCss), "已移除轨道 snap");
  ok(!/transition:transform .42s/.test(miniCss), "已移除轨道位移过渡");
  ok(!/__scrolling/.test(miniSrc) && !/__lyTimer/.test(miniSrc),
     "JS 中已无位移状态变量");
  ok(/function settleLyric/.test(miniSrc), "淡化结束后搬运文本");
  ok(/function setLine/.test(miniSrc), "存在单行写入函数");

  // ---------- 主题切换：本地锁定 + 三通道通信 ----------
  // 切换后必须立即本地锁定，不依赖主窗口回执（画中画通信链路可能不通）
  const th0 = doc.documentElement.getAttribute("data-theme");
  $("#bTheme").click();
  const th1 = doc.documentElement.getAttribute("data-theme");
  ok(th1 !== th0, "点击主题按钮后主题已切换", th0 + " → " + th1);
  ok(window.__themeLocked === true, "切换后立即本地锁定（防主窗口推送覆盖）");

  // 锁定后，主窗口推送的 theme 不应覆盖用户的选择
  window.postMessage({ mini: 1, cmd: "state", arg: {
    title: "x", idx: 0, total: 3, prev: "", cur: "A", next: "B",
    t: 1, dur: 15, tTxt: "0:01", dTxt: "0:15", playing: false,
    noPrev: true, noNext: false, theme: th0 } }, "*");   // 故意推相反的主题
  await sleep(80);
  ok(doc.documentElement.getAttribute("data-theme") === th1,
     "锁定后主窗口推送的 theme 不覆盖用户选择",
     "want=" + th1 + " got=" + doc.documentElement.getAttribute("data-theme"));

  // 未锁定时，推送的主题应被应用
  window.__themeLocked = false;
  window.postMessage({ mini: 1, cmd: "state", arg: {
    title: "x", idx: 0, total: 3, prev: "", cur: "A", next: "B",
    t: 1, dur: 15, tTxt: "0:01", dTxt: "0:15", playing: false,
    noPrev: true, noNext: false, theme: th0 } }, "*");
  await sleep(80);
  ok(doc.documentElement.getAttribute("data-theme") === th0,
     "未锁定时推送的主题被应用", doc.documentElement.getAttribute("data-theme"));

  // 通信通道：小窗源码必须包含三通道兜底
  ok(/window\.__host && window\.__host\.postMessage/.test(miniSrc),
     "通道①：画中画 __host 代理");
  ok(/window\.opener && !window\.opener\.closed/.test(miniSrc),
     "通道②：普通小窗 opener");
  ok(/window\.parent && window\.parent !== window/.test(miniSrc),
     "通道③：parent 兜底");

  // ---------- 画中画窗口的可点击性 ----------
  // -webkit-app-region 不是继承属性：容器和按钮都必须单独声明 no-drag，
  // 否则点击会被浏览器当成拖拽窗口
  ok(/\.corner\{[^}]*-webkit-app-region:no-drag/.test(miniCss),
     "右上角按钮容器声明 no-drag");
  ok(/\.corner button\{[^}]*-webkit-app-region:no-drag/.test(miniCss),
     "右上角按钮本身声明 no-drag（app-region 不继承）");
  ok(/\.ctl button\{[^}]*-webkit-app-region:no-drag/.test(miniCss),
     "控制条按钮本身声明 no-drag");
  ok(/\.bar\{[^}]*-webkit-app-region:no-drag/.test(miniCss),
     "进度条声明 no-drag（可点击跳转）");
  // opacity:0 会让浏览器不接收点击 → 改为淡出但仍可点
  ok(!/\.corner\{[^}]*opacity:0[^-]/.test(miniCss),
     "右上角按钮组不用 opacity:0（会导致点不到）");
  ok(/\.corner button\{[^}]*pointer-events:auto/.test(miniCss),
     "右上角按钮显式开启 pointer-events");
  ok(/\.ctl button\{[^}]*pointer-events:auto/.test(miniCss),
     "控制条按钮显式开启 pointer-events");
  // 四角不能露白：body 必须有实色底（画中画窗口默认白底）
  ok(/body\{background:#16161a/.test(miniCss),
     "小窗 body 用深色打底（防圆角露白）");
  ok(/:root\[data-theme="light"\] body\{background:#ffffff/.test(miniCss),
     "浅色主题下 body 底色同步为白");

  // ---------- 隐藏浏览器自带 UI ----------
  // requestWindow 唯一能减少浏览器 UI 的选项：disallowReturnToOpener
  ok(/disallowReturnToOpener:\s*true/.test(mainSrc),
     "画中画隐藏顶部的「返回标签页」按钮");
  ok(/preferInitialWindowPlacement:\s*false/.test(mainSrc),
     "记住用户上次拖到的位置和大小");
  // 不自绘边框与圆角（画中画窗口由系统绘制边框，自绘圆角会露底色）
  // 圆角只给普通小窗；画中画模式下强制去掉（系统窗口无圆角）
  ok(/@media all and \(display-mode: picture-in-picture\)/.test(miniCss),
     "存在画中画专用样式（display-mode 媒体查询）");
  ok(/@media not all and \(display-mode: picture-in-picture\)\{[\s\S]{0,80}\.song\{border-radius:12px\}/.test(miniCss),
     "圆角仅普通小窗生效");
  ok(/@media all and \(display-mode: picture-in-picture\)\{[\s\S]{0,260}\.song\{inset:-1px;border:0;border-radius:0/.test(miniCss),
     "画中画模式：内容溢出 1px 盖住系统边框，且去掉圆角与阴影");
  ok(/@media all and \(display-mode: picture-in-picture\)\{[\s\S]{0,200}html,body\{margin:0;padding:0/.test(miniCss),
     "画中画模式：html/body 无边距，铺满窗口");
  ok(!/\.song\{[^}]*border:1px solid/.test(miniCss),
     "小窗内容区不自绘边框");
  // 不设置 document.title：标题栏由浏览器绘制，不写更干净
  ok(!/document\.title = st\.title/.test(miniSrc),
     "小窗不设置 document.title（标题栏由浏览器控制）");

  console.log(checks.join("\n"));
  const fail = checks.filter(c => c.includes("✗")).length;
  console.log(`\n小窗自检：通过 ${checks.length - fail} / 失败 ${fail}`);
  if (scriptErr) { console.log("脚本错误:", scriptErr.message); process.exit(1); }
  process.exit(fail ? 1 : 0);
})();
