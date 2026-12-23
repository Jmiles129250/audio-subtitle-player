/**
 * 真实场景验证：模拟「听一半 → 关闭页面 → 重新打开」
 * 走完整的 init() 流程，验证 localStorage 里的记录能正确恢复
 */
const fs = require("fs");
const { JSDOM, VirtualConsole } = require("jsdom");

const DIR = __dirname;
const html = fs.readFileSync(DIR + "/index.html", "utf8");

const D = "/data/usershare/音乐/专辑A";
const FILES = [
  { kind: "audio", name: "01 开场.mp3", path: D + "/01 开场.mp3", hasSubtitle: true },
  { kind: "audio", name: "02 主体.mp3", path: D + "/02 主体.mp3", hasSubtitle: true },
];

// 预置的「上次会话」记录
const SEED = {
  "asr.lastDir": D,
  "asr.lastNav": D,
  "asr.lastFile": FILES[0].path,
  "asr.rate": "1",
  "asr.positions": JSON.stringify({
    [FILES[0].path]: { pos: 204.5, dur: 600, at: Date.now() },
  }),
};

const SEED_positions = () => JSON.parse(SEED["asr.positions"]);
function makeDom(seed, state) {
  return new JSDOM(html, {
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
      Object.defineProperty(proto, "duration", { get() { return 600; }, configurable: true });
      let srcSetter = Object.getOwnPropertyDescriptor(window.HTMLMediaElement.prototype, "src");
      Object.defineProperty(proto, "src", {
        configurable: true,
        get() { return srcSetter && srcSetter.get ? srcSetter.get.call(this) : ""; },
        set(v) {
          if (srcSetter && srcSetter.set) srcSetter.set.call(this, v);
          Object.defineProperty(this, "readyState", { value: 4, configurable: true });
          setTimeout(() => this.dispatchEvent(new window.Event("canplay")), 0);
        },
      });
      window.scrollTo = () => {};
      window.Element.prototype.scrollIntoView = function () {};
      // 预置 localStorage
      window.localStorage.clear();
      Object.entries(seed).forEach(([k, v]) => window.localStorage.setItem(k, v));
      window.fetch = function (url, opt) {
        const u = String(url);
        let body = {};
        if (u.indexOf("/api/state") >= 0) body = state || { dirs: [D], positions: {}, finished: {} };
        else if (u.indexOf("/api/list") >= 0) body = { dir: D, items: FILES };
        else if (u.indexOf("/api/probe") >= 0)
          body = { audio: "x", subtitle: "/x.srt", hasSubtitle: true, duration: 600,
                   cues: [[0, 100, "第一句"], [100, 250, "第二句"], [250, 600, "第三句"]] };
        else if (u.indexOf("/api/config") >= 0) body = { hasKey: true, version: "3.4" };
        return Promise.resolve({
          ok: true, status: 200,
          text: () => Promise.resolve(JSON.stringify(body)),
          json: () => Promise.resolve(body),
        });
      };
    },
  });
}

const sleep = ms => new Promise(r => setTimeout(r, ms));
let pass = 0, fail = 0;
function ok(c, n, d) {
  if (c) { pass++; console.log("  ✓ " + n); }
  else { fail++; console.log("  ✗ " + n + (d ? " → " + d : "")); }
}

(async () => {
console.log("[场景] 上次听到 3:24，重新打开页面");
const dom = makeDom(SEED, { dirs: [D], positions: SEED_positions(), finished: {} });
const { window } = dom;
const doc = window.document;
await sleep(500);

ok(doc.querySelector("#curDir").textContent === D, "自动恢复了文件夹",
   doc.querySelector("#curDir").textContent);
ok(doc.querySelector("#ttl").textContent === "01 开场.mp3", "自动打开了上次的音频",
   doc.querySelector("#ttl").textContent);
const t = window.eval("au.currentTime");
ok(Math.abs(t - 204.5) < 3, "跳到了上次进度 204.5s", "t=" + t);
ok(window.eval("trkIdx") === 0, "曲目下标正确");

// 字幕列表应高亮到对应位置（204.5s 落在第 2 句）
const onIdx = [...doc.querySelectorAll("#list .it")].findIndex(e => e.classList.contains("on"));
ok(onIdx === 1, "字幕高亮到第 2 句", "idx=" + onIdx);

const playing = [...doc.querySelectorAll("#files .fi.playing")];
ok(playing.length === 1 && playing[0].textContent.includes("01 开场.mp3"),
   "左侧列表标记了正在播放的文件");
// 页面加载后应自动定位到当前播放项（定位时打 locate-flash 标记）
ok(playing.length === 1 && playing[0].classList.contains("locate-flash"),
   "页面加载后自动定位到当前播放项");
ok(doc.querySelector("#btnLocate").style.display !== "none",
   "有播放列表时显示定位按钮");

// 「另一个音频」未听过 → 不应显示进度徽标
const badges = [...doc.querySelectorAll("#files .badge.pos")];
ok(badges.length === 0, "当前播放项不显示进度徽标（显示「播放中」）", "n=" + badges.length);

console.log("\n[场景] 播完后重新打开 → 应从头开始");
const dom2 = makeDom(SEED, {
  dirs: [D],
  positions: { [FILES[0].path]: { pos: 595, dur: 600, at: Date.now() } }, // 99% 视为听完
  finished: {},
});
await sleep(500);
const t2 = dom2.window.eval("au.currentTime");
ok(t2 < 5, "播完的音频从头开始", "t=" + t2);

console.log("\n[场景] 记住的音频已被删除 → 回退到只恢复文件夹");
const dom3 = makeDom({ ...SEED, "asr.lastFile": "/已删除/xxx.mp3" }, { dirs: [D], positions: {}, finished: {} });
await sleep(500);
ok(dom3.window.document.querySelector("#curDir").textContent === D, "文件夹仍被恢复");
ok(dom3.window.document.querySelector("#ttl").textContent === "", "不会打开不存在的音频",
   dom3.window.document.querySelector("#ttl").textContent);

console.log("\n[场景] 播完停止 → 播放头移到下一首 → 刷新页面");
const dom4 = makeDom({ ...SEED, "asr.lastFile": FILES[1].path }, {
  dirs: [D],
  positions: { [FILES[0].path]: { pos: 600, dur: 600, at: Date.now() } }, // 第 1 首已听完
  finished: {},
});
await sleep(500);
const d4 = dom4.window.document;
ok(d4.querySelector("#ttl").textContent.includes("02 主体.mp3"),
   "刷新后恢复的是下一首", d4.querySelector("#ttl").textContent);
const firstEl = [...d4.querySelectorAll("#files .fi")]
  .find(x => x.dataset.path === FILES[0].path);
ok(firstEl && firstEl.textContent.includes("✓ 听完"),
   "刷新后上一首仍标记为「✓ 已听完」");
ok(firstEl && !firstEl.textContent.includes("播放中"),
   "上一首不再被误标为「播放中」");
ok(d4.querySelector("#statNum").textContent.startsWith("1"),
   "统计里计入 1 个已听完", d4.querySelector("#statNum").textContent);
const playing4 = [...d4.querySelectorAll("#files .fi.playing")];
ok(playing4.length === 1 && playing4[0].textContent.includes("02 主体.mp3"),
   "当前播放标记落在下一首");

console.log("\n[场景] 已听完标记独立持久化 → 刷新后重新播放不消除");
const dom5 = makeDom({ ...SEED, "asr.lastFile": FILES[1].path }, {
  dirs: [D],
  positions: {},                                   // 重新播放把续播进度清空了
  finished: { [FILES[0].path]: Date.now() },       // 已听完标记独立保留
});
await sleep(500);
const d5 = dom5.window.document;
const first5 = [...d5.querySelectorAll("#files .fi")]
  .find(x => x.dataset.path === FILES[0].path);
ok(first5 && first5.textContent.includes("✓ 听完"),
   "进度已清空，刷新后仍显示「✓ 听完」");
ok(d5.querySelector("#statNum").textContent.startsWith("1"),
   "统计仍计入 1 个已听完", d5.querySelector("#statNum").textContent);
// 重新点开这一首从头播放，标记不能消失
first5.click();
await sleep(200);
dom5.window.eval("posSet(" + JSON.stringify(FILES[0].path) +
                 ", 2, 600); renderFiles(FILE_ITEMS)");
const replay5 = [...d5.querySelectorAll("#files .fi")]
  .find(x => x.dataset.path === FILES[0].path);
ok(replay5 && replay5.textContent.includes("✓ 听完"),
   "刷新后重新播放，已听完标记不被消除");

console.log("\n────────────────────────────");
console.log(`通过 ${pass} / 失败 ${fail}`);
process.exit(fail ? 1 : 0);
})();
