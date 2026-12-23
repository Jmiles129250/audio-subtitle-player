/**
 * 多文件夹「定位」验证：切换文件夹后，定位按钮应定位到「当前文件夹的播放位置」
 *
 * 场景：加载 A、B 两个文件夹 → 在 B 播第 2 首 → 切到 A（没播过）→ 回 B
 * 期望：
 *   - 切到 A 时 trkIdx=-1、定位目标为空、点定位给出「还没有播放记录」
 *   - 切回 B 时定位目标恢复成 B 的 part1.mp3（不是全局 trkPlaying 的 A 文件）
 *   - 在 A 播一首后切到 B，B 仍定位到 B 自己的记录
 */
const fs = require("fs");
const { JSDOM, VirtualConsole } = require("jsdom");

const DIR = __dirname;
const html = fs.readFileSync(DIR + "/index.html", "utf8");

const A = "/data/usershare/测试A";
const B = "/data/usershare/测试B";
const FILES = {
  [A]: [
    { kind: "audio", name: "a1.mp3", path: A + "/a1.mp3", hasSubtitle: false },
    { kind: "audio", name: "a2.mp3", path: A + "/a2.mp3", hasSubtitle: false },
  ],
  [B]: [
    { kind: "audio", name: "b1.mp3", path: B + "/b1.mp3", hasSubtitle: false },
    { kind: "audio", name: "b2.mp3", path: B + "/b2.mp3", hasSubtitle: false },
  ],
};

function makeDom(state) {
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
      window.localStorage.clear();
      window.fetch = function (url, opt) {
        const u = String(url);
        let body = {};
        if (u.indexOf("/api/state") >= 0) {
          // GET：回状态；POST：把增量合进 state（保持同一对象引用）
          if (opt && (opt.method || "").toUpperCase() === "POST") {
            try {
              const d = JSON.parse(opt.body || "{}");
              if (Array.isArray(d.dirs)) state.dirs = d.dirs;
              if (d.activeDir !== undefined) state.activeDir = d.activeDir;
              if (d.lastFile !== undefined) state.lastFile = d.lastFile;
              for (const k of ["positions", "finished"]) {
                if (d[k]) {
                  state[k] = state[k] || {};
                  for (const [kk, vv] of Object.entries(d[k])) {
                    if (vv === null) delete state[k][kk];
                    else state[k][kk] = vv;
                  }
                }
              }
            } catch (e) {}
          }
          body = JSON.parse(JSON.stringify(state));
        } else if (u.indexOf("/api/list") >= 0) {
          const m = u.match(/dir=([^&]*)/);
          const dir = m ? decodeURIComponent(m[1]) : "";
          body = { dir, items: FILES[dir] || [] };
        } else if (u.indexOf("/api/probe") >= 0) {
          body = { audio: "x", subtitle: "/x.srt", hasSubtitle: true, duration: 600,
                   cues: [[0, 100, "第一句"], [100, 250, "第二句"], [250, 600, "第三句"]] };
        } else if (u.indexOf("/api/config") >= 0) {
          body = { hasKey: true, version: "3.5" };
        }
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
  console.log("[场景] 加载 A/B 两文件夹 → 在 B 播第 2 首 → 切到 A → 回 B");
  const state = {
    dirs: [A, B],
    activeDir: B,
    lastFile: B + "/b2.mp3",
    positions: { [B + "/b2.mp3"]: { pos: 45, dur: 600, at: Date.now() } },
    finished: {},
  };
  const dom = makeDom(state);
  const { window } = dom;
  const doc = window.document;
  const V = n => window.eval(n);
  const $ = s => doc.querySelector(s);
  await sleep(600);

  ok(V("curDir") === B, "启动了当前文件夹 B", V("curDir"));
  ok(V("trkIdx") === 1, "B 当前曲目下标为 1（b2）", V("trkIdx"));
  ok(V("locateTarget()") === B + "/b2.mp3", "B 的定位目标 = b2", V("locateTarget()"));

  // 切到从没播过的 A
  await V(`selectDir(${JSON.stringify(A)})`);
  await sleep(300);
  ok(V("curDir") === A, "切到 A 成功", V("curDir"));
  ok(V("trkIdx") === -1, "A 没播过 → trkIdx=-1", V("trkIdx"));
  ok(V("locateTarget()") === "", "A 的定位目标为空", V("locateTarget()"));
  ok($("#btnLocate").style.display === "", "切到 A 后定位按钮仍显示");
  $("#btnLocate").click();
  await sleep(120);
  ok($("#toast").textContent.includes("还没有播放记录"), "A 无记录时给出明确提示", $("#toast").textContent);

  // 切回 B
  await V(`selectDir(${JSON.stringify(B)})`);
  await sleep(300);
  ok(V("trkIdx") === 1, "切回 B → trkIdx 恢复为 1", V("trkIdx"));
  ok(V("locateTarget()") === B + "/b2.mp3", "B 的定位目标恢复为 b2", V("locateTarget()"));
  $("#btnLocate").click();
  await sleep(300);
  const flashes = [...doc.querySelectorAll("#files .fi.locate-flash")].map(x => x.dataset.path);
  ok(flashes.length === 1 && flashes[0] === B + "/b2.mp3", "定位高亮的是 B 的 b2", flashes.join(","));
  ok($("#toast").textContent.includes("已定位"), "定位成功有提示", $("#toast").textContent);

  // 在 A 播一首 → 切到 B：B 的定位仍用 B 自己的记录（不是全局正在播的 A 文件）
  await V(`openAudio(${JSON.stringify(FILES[A][0])}, false, false)`);
  await sleep(300);
  V(`posSet(${JSON.stringify(A + "/a1.mp3")}, 30, 600)`);
  await V(`selectDir(${JSON.stringify(B)})`);
  await sleep(300);
  ok(V("trkPlaying").indexOf(A) >= 0, "全局正在播放的是 A 的音频", V("trkPlaying"));
  ok(V("locateTarget()") === B + "/b2.mp3", "B 仍定位到 B 自己的 b2", V("locateTarget()"));
  $("#btnLocate").click();
  await sleep(300);
  const fl2 = [...doc.querySelectorAll("#files .fi.locate-flash")].map(x => x.dataset.path);
  ok(fl2.length === 1 && fl2[0] === B + "/b2.mp3", "高亮的仍是 B 的 b2", fl2.join(","));

  // 定位时也要清掉搜索关键词
  const box = $("#searchBox");
  box.value = "不存在的关键词";
  box.dispatchEvent(new window.Event("input", { bubbles: true }));
  await sleep(80);
  V("locatePlaying(false)");
  await sleep(80);
  ok(V("filterKw") === "", "定位时清空搜索关键词", V("filterKw"));

  console.log("\n────────────────────────────");
  console.log(`通过 ${pass} / 失败 ${fail}`);
  process.exit(fail ? 1 : 0);
})();
