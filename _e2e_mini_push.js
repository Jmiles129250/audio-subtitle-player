/**
 * 集成测试：主窗口 miniPush() → 小窗接收渲染
 * 目的：守住「字幕推不过去」这类 bug —— 小窗自检只能证明小窗能接收，
 *       这里验证主窗口真的能推送（曾因 cur.title 抛异常导致推送中断）。
 * 注意：小窗每行有 .a（当前文本）和 .b（淡入中的新文本）两层，
 *       断言读 .a 层；淡化结束后 .b 的文本会搬回 .a。
 * 运行：NODE_PATH=<node_modules> node _e2e_mini_push.js
 */
const fs = require("fs"), path = require("path");
const { JSDOM, VirtualConsole } = require("jsdom");

const DIR = __dirname;
const html = fs.readFileSync(path.join(DIR, "index.html"), "utf8");
const sleep = ms => new Promise(r => setTimeout(r, ms));

const checks = [];
const ok = (c, n, d) => checks.push((c ? "  ✓ " : "  ✗ ") + n + (c ? "" : "  → " + (d === undefined ? "" : d)));

const FILES = [{
  kind: "audio", name: "01 开场.mp3", path: "/D/01 开场.mp3",
  hasSubtitle: true, doc: "/D/01 开场.md", docName: "01 开场.md"
}];
const CUES = [
  [0, 5, "第一句：开场白"],
  [5, 10, "第二句：主题引入"],
  [10, 15, "第三句：核心观点"],
  [15, 20, "第四句：举例说明"],
  [20, 25, "第五句：总结收尾"],
];

let PIPWIN = null;             // 画中画窗口的 window（由 mock 的 requestWindow 赋值）
const errors = [];

// 读 .a 层文本
const readA = (sel) => {
  if (!PIPWIN) return "";
  const e = PIPWIN.document.querySelector(sel + " .a");
  return e ? e.textContent : "";
};
const readB = (sel) => {
  if (!PIPWIN) return "";
  const e = PIPWIN.document.querySelector(sel + " .b");
  return e ? e.textContent : "";
};

const dom = new JSDOM(html, {
  runScripts: "dangerously", pretendToBeVisual: true,
  url: "http://localhost/index.html", virtualConsole: new VirtualConsole(),
  beforeParse(w) {
    const p = w.HTMLMediaElement.prototype;
    p.play = function () { Object.defineProperty(this, "paused", { value: false, configurable: true }); return Promise.resolve(); };
    p.pause = function () { Object.defineProperty(this, "paused", { value: true, configurable: true }); };
    p.load = function () {};
    Object.defineProperty(p, "duration", { get () { return 25; }, configurable: true });
    const ss = Object.getOwnPropertyDescriptor(w.HTMLMediaElement.prototype, "src");
    Object.defineProperty(p, "src", {
      configurable: true,
      get () { return ss && ss.get ? ss.get.call(this) : ""; },
      set (v) {
        if (ss && ss.set) ss.set.call(this, v);
        Object.defineProperty(this, "readyState", { value: 4, configurable: true });
        setTimeout(() => this.dispatchEvent(new w.Event("canplay")), 0);
      }
    });
    w.scrollTo = () => {};
    w.confirm = () => true; w.alert = () => {};
    w.Element.prototype.scrollIntoView = function () {};

    // 画中画窗口：必须在 beforeParse 阶段建好并挂好 postMessage
    // （放在 requestWindow 内部会被 jsdom 的 window 属性重置吃掉）
    const md = new JSDOM("", {
      runScripts: "dangerously", pretendToBeVisual: true,
      url: "http://localhost/pip.html", virtualConsole: new VirtualConsole()
    });
    const mw = md.window;
    mw.postMessage = function (msg) {
      mw.dispatchEvent(new mw.MessageEvent("message", { data: msg }));
    };
    // 小窗 → 主窗口：测试里统一用 opener 通道（覆写 parent 会破坏 jsdom window 结构）
    Object.defineProperty(mw, "opener", {
      configurable: true,
      get() { return { postMessage(msg) {
        const ev = new w.Event("message");
        ev.data = msg; ev.source = mw;
        w.dispatchEvent(ev);
      } }; }
    });
    w.documentPictureInPicture = {
      window: null,
      async requestWindow() {
        const src = w.eval("(typeof MINI_DOC !== 'undefined') ? MINI_DOC : ''");
        mw.document.open(); mw.document.write(src); mw.document.close();
        this.window = mw;
        PIPWIN = mw;
        return mw;
      }
    };
    w.open = function () { return null; };

    w.fetch = (url) => {
      const u = String(url); let body = {};
      if (u.indexOf("/api/list") >= 0) body = { dir: "/D", items: FILES };
      else if (u.indexOf("/api/probe") >= 0) body = {
        audio: "x", subtitle: "/x.srt", hasSubtitle: true, duration: 25,
        cues: CUES, doc: "/D/01 开场.md", docName: "01 开场.md"
      };
      else if (u.indexOf("/api/doc") >= 0) body = { name: "x.md", ext: ".md", kind: "text", size: 10, text: "# 讲稿", url: "/m" };
      else if (u.indexOf("/api/config") >= 0) body = { hasKey: true, version: "3.4" };
      return Promise.resolve({ ok: true, status: 200, text: () => Promise.resolve(JSON.stringify(body)), json: () => Promise.resolve(body) });
    };
  }
});
dom.virtualConsole.on("jsdomError", e => errors.push("主窗口脚本错误: " + e.message));

(async () => {
  const { window } = dom, doc = window.document;
  const $ = s => doc.querySelector(s);
  await sleep(200);

  ok(!!$("#bMini"), "控制栏存在小窗按钮");
  window.openAudio(FILES[0]);
  await sleep(250);
  ok($("#bMini").style.display !== "none", "打开音频后小窗按钮显示");

  $("#bMini").click();
  await sleep(300);
  ok(!!PIPWIN, "画中画窗口已创建");
  if (!PIPWIN) { report(); return; }

  const m$ = s => PIPWIN.document.querySelector(s);
  ok(!!m$("#lnCur .a") && !!m$("#lnCur .b"), "当前句含 .a / .b 两层");
  ok(!!m$("#bar") && !!m$("#bPlay"), "小窗含进度条与播放键");

  // 首次推送 → 直接写入 .a（无动画）
  window.eval("miniPush()");
  await sleep(150);
  ok(readA("#lnCur") === "第一句：开场白", "首次推送写入 .a", readA("#lnCur"));
  ok(readB("#lnCur") === "", "首次推送 .b 为空");
  ok(readA("#lnNext") === "第二句：主题引入", "下一句正确", readA("#lnNext"));
  ok(readA("#lnPrev") === "", "首句时上一句为空");
  ok(m$("#ttl").textContent.length > 0, "标题已同步", m$("#ttl").textContent);

  // 跳到第 3 句 → 交叉淡化
  window.eval("au.currentTime = 12");
  window.eval("miniPush()");
  await sleep(120);
  ok(readB("#lnCur") === "第三句：核心观点", "换句时新文本进 .b（淡入层）", readB("#lnCur"));
  ok(m$("#lnCur").classList.contains("swap"), "换句触发交叉淡化");
  await sleep(450);
  ok(readA("#lnCur") === "第三句：核心观点", "淡化后文本搬回 .a", readA("#lnCur"));
  ok(readB("#lnCur") === "", ".b 已清空");
  ok(readA("#lnPrev") === "第二句：主题引入", "第 3 句时上一句正确", readA("#lnPrev"));
  ok(readA("#lnNext") === "第四句：举例说明", "第 3 句时下一句正确", readA("#lnNext"));

  // 末句：真实场景下播放到末句会派发 timeupdate，这里显式触发
  window.eval("au.currentTime = 22");
  window.eval("au.dispatchEvent(new Event('timeupdate'))");
  await sleep(500);
  ok(readA("#lnCur") === "第五句：总结收尾", "末句当前句正确", readA("#lnCur"));
  ok(readA("#lnNext") === "", "末句时下一句为空");

  // 进度与时间
  window.eval("au.currentTime = 12.5");
  window.eval("miniPush()");
  await sleep(100);
  const w = parseFloat(m$("#fill").style.width);
  ok(Math.abs(w - 50) < 1, "进度条 50%", "w=" + m$("#fill").style.width);
  ok(/^\d{1,2}:\d{2} \/ \d{1,2}:\d{2}$/.test(m$("#tm").textContent),
     "时间显示格式正确", m$("#tm").textContent);

  // 小窗控制 → 主窗口（播放 / 暂停）
  window.eval("au.pause()");
  await sleep(60);
  const p0 = window.eval("au.paused");
  m$("#bPlay").click();
  await sleep(150);
  const p1 = window.eval("au.paused");
  ok(p0 === true && p1 === false, "小窗播放键能控制主窗口（暂停 → 播放）",
     "p0=" + p0 + " p1=" + p1);
  m$("#bPlay").click();
  await sleep(150);
  ok(window.eval("au.paused") === true, "再次点击切回暂停");

  // 小窗 seek → 主窗口跳转（先把播放头归零，避免假通过）
  window.eval("au.currentTime = 0");
  await sleep(60);
  ok(window.eval("au.currentTime") === 0, "前置：播放头已归零");
  const barEl = m$("#bar");
  barEl.getBoundingClientRect = () => ({ left: 0, width: 200, top: 0, bottom: 2, height: 2, right: 200 });
  barEl.dispatchEvent(new PIPWIN.MouseEvent("click", { clientX: 100, bubbles: true }));
  await sleep(150);
  const t = window.eval("au.currentTime");
  ok(Math.abs(t - 12.5) < 0.6, "小窗点击进度条中点 → 主窗口跳到 50%", "t=" + t);

  // 来源校验：伪造来源的消息必须被拒绝
  window.eval("au.currentTime = 5");
  await sleep(40);
  window.dispatchEvent(new window.MessageEvent("message", {
    data: { mini: 1, cmd: "seek", arg: 0.9 }, source: {}
  }));
  await sleep(100);
  ok(window.eval("au.currentTime") === 5, "伪造来源的消息被拒绝（防误触）",
     "t=" + window.eval("au.currentTime"));

  // 关闭小窗
  $("#bMini").click();
  await sleep(120);
  ok(!$("#bMini").classList.contains("on"), "关闭后按钮高亮移除");

  report();
})();

function report() {
  console.log(checks.join("\n"));
  const fail = checks.filter(c => c.includes("✗")).length;
  console.log(`\n集成测试：通过 ${checks.length - fail} / 失败 ${fail}`);
  if (errors.length) { console.log("\n脚本错误:"); errors.forEach(e => console.log("  · " + e)); }
  process.exit(fail || errors.length ? 1 : 0);
}
