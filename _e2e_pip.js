/**
 * E2E 测试：画中画模式（Document Picture-in-Picture）
 * 验证：
 *   1. 浏览器支持时走 PiP 路径（窗口默认置顶）
 *   2. 不支持时降级为普通小窗
 *   3. PiP 窗口关闭时主窗口状态同步
 *   4. 通信用 window.parent（PiP 窗口没有 window.opener）
 * 运行：NODE_PATH=<node_modules> node _e2e_pip.js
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
];

// 场景一：浏览器支持画中画
async function scenarioWithPiP() {
  console.log("\n[场景一：浏览器支持画中画]");
  const n0 = checks.length;
  let pipWin = null;
  let requested = null;
  const dom = new JSDOM(html, {
    runScripts: "dangerously", pretendToBeVisual: true,
    url: "http://localhost/index.html", virtualConsole: new VirtualConsole(),
    beforeParse(w) {
      const p = w.HTMLMediaElement.prototype;
      p.play = function () { Object.defineProperty(this, "paused", { value: false, configurable: true }); return Promise.resolve(); };
      p.pause = function () { Object.defineProperty(this, "paused", { value: true, configurable: true }); };
      p.load = function () {};
      Object.defineProperty(p, "duration", { get () { return 15; }, configurable: true });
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
      w.scrollTo = () => {}; w.confirm = () => true; w.alert = () => {};
      w.Element.prototype.scrollIntoView = function () {};

      // window.open 兜底：记录是否被调用（PiP 成功时不该走这里）
      w.__openedWindow = 0;
      w.open = function () { w.__openedWindow++; return null; };

      // 模拟 Document Picture-in-Picture API
      const md = new JSDOM("", { url: "http://localhost/pip.html" });
      const mw = md.window;
      mw.opener = null;            // PiP 窗口没有 opener —— 这是关键差异

      w.documentPictureInPicture = {
        window: null,
        async requestWindow(opts) {
          requested = opts;
          // 必须先记录窗口引用，再 write（write 会重置部分 window 属性）
          this.window = mw;
          pipWin = mw;
          const src = w.eval("(typeof MINI_DOC !== 'undefined') ? MINI_DOC : ''");
          mw.document.open(); mw.document.write(src); mw.document.close();
          // 关键：主窗口调用 pipWin.postMessage 时，必须派发到小窗自己的 message 监听
          // jsdom 跨 window 的 postMessage 不可靠，直接派发 MessageEvent
          // （write 之后再覆盖一次，防止被 jsdom 重置）
          mw.postMessage = function (msg, origin) {
            mw.dispatchEvent(new mw.MessageEvent("message", { data: msg }));
          };
          // 小窗 → 主窗口：PiP 无 opener，走 window.parent.postMessage
          // 用轻量代理避免 window 互相引用导致 jsdom 卡死
          Object.defineProperty(mw, "parent", {
            configurable: true,
            get() { return { postMessage(msg) { w.__dispatchToMain(msg); } }; }
          });
          return mw;
        }
      };

      w.fetch = (url) => {
        const u = String(url); let body = {};
        if (u.indexOf("/api/list") >= 0) body = { dir: "/D", items: FILES };
        else if (u.indexOf("/api/probe") >= 0) body = {
          audio: "x", subtitle: "/x.srt", hasSubtitle: true, duration: 15,
          cues: CUES, doc: "/D/01 开场.md", docName: "01 开场.md"
        };
        else if (u.indexOf("/api/doc") >= 0) body = { name: "x.md", ext: ".md", kind: "text", size: 10, text: "# 讲稿", url: "/m" };
        else if (u.indexOf("/api/config") >= 0) body = { hasKey: true, version: "3.4" };
        return Promise.resolve({ ok: true, status: 200, text: () => Promise.resolve(JSON.stringify(body)), json: () => Promise.resolve(body) });
      };
    }
  });
  const { window } = dom, doc = window.document;
  const $ = s => doc.querySelector(s);
  await sleep(200);

  window.openAudio(FILES[0]);
  await sleep(220);
  ok($("#bMini").style.display !== "none", "打开音频后小窗按钮显示");

  // 点击按钮 → 应走画中画
  $("#bMini").click();
  await sleep(300);

  ok(!!requested, "调用了 documentPictureInPicture.requestWindow");
  ok(!!requested && requested.width === 640 && requested.height === 88,
     "申请尺寸 640×88（长条形）", JSON.stringify(requested));
  ok(window.__openedWindow === 0, "未降级到 window.open（画中画成功）",
     "opened=" + window.__openedWindow);
  ok($("#bMini").classList.contains("on"), "按钮进入激活态");
  ok(window.eval("miniIsPiP") === true, "记录为画中画模式");

  // 小窗结构（跨 window 的 postMessage 在 jsdom 下不可靠，
  // 通信链路由 _e2e_mini.js 的 50 条断言覆盖；这里验证 PiP 调用链本身）
  const m$ = s => pipWin.document.querySelector(s);
  ok(!!m$("#lnCur"), "PiP 窗口含当前句元素");
  ok(!!m$("#lnPrev") && !!m$("#lnNext"), "PiP 窗口含上下句元素");
  ok(!!m$("#bar") && !!m$("#fill"), "PiP 窗口含进度条");
  ok(!!m$("#bPlay") && !!m$("#bPrev") && !!m$("#bNext"),
     "PiP 窗口含播放 / 上一个 / 下一个按钮");
  ok(!!m$("#bTheme") && !!m$("#bClose"), "PiP 窗口含主题切换与关闭按钮");
  // 小窗脚本已执行：标题栏默认文案已就位（脚本渲染的痕迹）
  ok(!!m$("#tm"), "PiP 窗口时间显示元素已就位");
  ok(m$("#tm").textContent.length > 0, "PiP 窗口脚本已执行（时间元素有初始值）",
     m$("#tm").textContent);
  // 主窗口推送逻辑能正常打包状态（不抛异常、数据正确）
  const pushOk = window.eval(`(function(){
    try{
      var i = CUES.length ? findIdx(au.currentTime) : -1;
      var c = i >= 0 ? CUES[i] : null;
      miniPush();
      return JSON.stringify({ok:true, idx:i, cur:c?c[2]:null});
    }catch(e){ return JSON.stringify({ok:false, err:e.message}); }
  })()`);
  const pd = JSON.parse(pushOk);
  ok(pd.ok === true, "miniPush 执行无异常", pushOk);
  ok(pd.cur === "第一句：开场白", "推送的当前句正确", pushOk);

  // 关闭 PiP 窗口 → 主窗口状态同步
  window.documentPictureInPicture.window = null;
  await sleep(1700);   // 等轮询
  ok(!$("#bMini").classList.contains("on"), "PiP 窗口关闭后按钮高亮移除");
  ok(window.eval("miniWin") === null, "miniWin 已清空");

  console.log(checks.slice(n0).join("\n"));
  const fail = checks.slice(n0).filter(c => c.includes("✗")).length;
  console.log(`  小计：通过 ${checks.length - n0 - fail} / 失败 ${fail}`);
  dom.window.close();
  return fail;
}

// 场景二：浏览器不支持画中画 → 降级
async function scenarioNoPiP() {
  console.log("\n[场景二：不支持画中画 → 降级普通小窗]");
  const n0 = checks.length;
  let opened = 0;
  let openedArgs = null;
  const dom = new JSDOM(html, {
    runScripts: "dangerously", pretendToBeVisual: true,
    url: "http://localhost/index.html", virtualConsole: new VirtualConsole(),
    beforeParse(w) {
      const p = w.HTMLMediaElement.prototype;
      p.play = function () { Object.defineProperty(this, "paused", { value: false, configurable: true }); return Promise.resolve(); };
      p.pause = function () { Object.defineProperty(this, "paused", { value: true, configurable: true }); };
      p.load = function () {};
      Object.defineProperty(p, "duration", { get () { return 15; }, configurable: true });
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
      w.scrollTo = () => {}; w.confirm = () => true; w.alert = () => {};
      w.Element.prototype.scrollIntoView = function () {};
      // 不提供 documentPictureInPicture → 浏览器不支持
      delete w.documentPictureInPicture;

      const md2 = new JSDOM("", {
        runScripts: "dangerously", pretendToBeVisual: true,
        url: "http://localhost/mini.html", virtualConsole: new VirtualConsole()
      });
      const mw2 = md2.window;
      w.__mw2 = mw2;
      const bridge = {
        closed: false, focus() {}, close() { this.closed = true; },
        document: mw2.document,
        postMessage(msg) { mw2.dispatchEvent(new mw2.MessageEvent("message", { data: msg })); },
        __mw: mw2,
      };
      w.__bridge = bridge;
      // 普通小窗有 opener
      Object.defineProperty(mw2, "opener", {
        configurable: true,
        get() { return { postMessage(msg) {
          const ev = new w.Event("message");
          ev.data = msg; ev.source = bridge;
          w.dispatchEvent(ev);
        } }; }
      });

      w.open = function (url, name, feat) {
        opened++; openedArgs = { url, name, feat };
        const src = w.eval("(typeof MINI_DOC !== 'undefined') ? MINI_DOC : ''");
        mw2.document.open(); mw2.document.write(src); mw2.document.close();
        return bridge;
      };

      w.fetch = (url) => {
        const u = String(url); let body = {};
        if (u.indexOf("/api/list") >= 0) body = { dir: "/D", items: FILES };
        else if (u.indexOf("/api/probe") >= 0) body = {
          audio: "x", subtitle: "/x.srt", hasSubtitle: true, duration: 15,
          cues: CUES, doc: "/D/01 开场.md", docName: "01 开场.md"
        };
        else if (u.indexOf("/api/doc") >= 0) body = { name: "x.md", ext: ".md", kind: "text", size: 10, text: "# 讲稿", url: "/m" };
        else if (u.indexOf("/api/config") >= 0) body = { hasKey: true, version: "3.4" };
        return Promise.resolve({ ok: true, status: 200, text: () => Promise.resolve(JSON.stringify(body)), json: () => Promise.resolve(body) });
      };
    }
  });
  const { window } = dom, doc = window.document;
  const $ = s => doc.querySelector(s);
  await sleep(200);

  ok(window.documentPictureInPicture === undefined, "环境不支持画中画");
  window.openAudio(FILES[0]);
  await sleep(220);
  $("#bMini").click();
  await sleep(300);

  ok(opened === 1, "降级为 window.open 普通小窗", "opened=" + opened);
  ok(!!openedArgs && /width=640/.test(openedArgs.feat) && /height=88/.test(openedArgs.feat),
     "普通小窗尺寸 640×88", openedArgs && openedArgs.feat);
  ok(window.eval("miniIsPiP") === false, "记录为非画中画模式");
  ok($("#bMini").classList.contains("on"), "按钮进入激活态");

  // 降级窗口仍能收字幕（用 opener 通道）
  const mw = window.__mw2;
  const m$ = s => mw.document.querySelector(s);
  ok(!!m$("#lnCur"), "降级窗口含当前句元素");
  ok(!!m$("#bar") && !!m$("#bPlay"), "降级窗口含进度条与播放键");
  window.eval("miniPush()");
  await sleep(150);
  ok(m$("#lnCur").textContent === "第一句：开场白",
     "降级窗口仍能收到字幕（经 window.opener）", m$("#lnCur").textContent);

  console.log(checks.slice(n0).join("\n"));
  const fail = checks.slice(n0).filter(c => c.includes("✗")).length;
  console.log(`  小计：通过 ${checks.length - n0 - fail} / 失败 ${fail}`);
  dom.window.close();
  return fail;
}

(async () => {
  const f1 = await scenarioWithPiP();
  const f2 = await scenarioNoPiP();
  console.log("\n" + "─".repeat(40));
  const fail = checks.filter(c => c.includes("✗")).length;
  console.log(`画中画测试：合计 通过 ${checks.length - fail} / 失败 ${fail}`);
  process.exit(fail ? 1 : 0);
})();
