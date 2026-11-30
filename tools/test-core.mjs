#!/usr/bin/env node
/** web/core.js 纯逻辑单测
 * 用法（仓库根）：node --test tools/test-core.mjs
 * 对应规格：docs/superpowers/specs/2026-11-27-章节目录页-design.md §5.1 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync, existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const C = require("../web/core.js");
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function q(id, ch) {
  return { id, chapter: ch, title: "题干 " + id, pointList: [], answerHtml: "<p>" + id + "</p>", probes: [] };
}
const DATA = {
  builtAt: "2026-11-27", total: 6,
  chapters: [
    { id: "01", no: "01", name: "语言核心", intro: "第一章介绍" },
    { id: "02", no: "02", name: "浏览器", intro: "" },
    { id: "03", no: "03", name: "性能", intro: "" },
  ],
  questions: [q("Q01-001", "01"), q("Q01-002", "01"), q("Q02-001", "02"), q("Q03-001", "03"), q("Q03-002", "03"), q("Q03-003", "03")],
};
const run = (state, ...actions) => actions.reduce((s, a) => C.reduce(s, a, DATA), state);
const ids = (s) => C.listOf(s, DATA).map((x) => x.id);

test("1 initial：全部章节目录态", () => {
  assert.deepEqual(C.initial(), { chapter: "all", view: "toc", pos: 0, qid: null, cursor: null, revealed: true });
});

test("2 点章 → 目录态；光标落在上次看过的题上（若属于该章）；非法章 ID 回全部", () => {
  let s = run(C.initial(), { t: "open", id: "Q03-002" }, { t: "chapter", id: "03" });
  assert.deepEqual([s.view, s.cursor, s.pos], ["toc", "Q03-002", 0]);
  s = run(s, { t: "chapter", id: "01" });
  assert.deepEqual([s.view, s.cursor], ["toc", null]);
  s = run(s, { t: "chapter", id: "99" });
  assert.equal(s.chapter, "all");
});

test("3 open → 正文态、下标、qid、光标；revealed 不变；不在列表的 id 无变化", () => {
  let s = run(C.initial(), { t: "open", id: "Q03-002" });
  assert.deepEqual([s.view, s.pos, s.qid, s.cursor, s.revealed], ["q", 4, "Q03-002", "Q03-002", true]);
  s = run(s, { t: "reveal" }, { t: "open", id: "Q01-001" });
  assert.equal(s.revealed, false);
  assert.equal(C.reduce(s, { t: "open", id: "Q99-999" }, DATA).qid, "Q01-001");
});

test("4 目录态 step(+1) 开光标题（无光标则第一题），step(-1) 无变化", () => {
  let s = run(C.initial(), { t: "step", d: 1 });
  assert.deepEqual([s.view, s.qid], ["q", "Q01-001"]);
  s = run(C.initial(), { t: "open", id: "Q02-001" }, { t: "toc" }, { t: "step", d: 1 });
  assert.equal(s.qid, "Q02-001");
  s = run(C.initial(), { t: "step", d: -1 });
  assert.deepEqual([s.view, s.qid], ["toc", null]);
});

test("5 正文态边界：首题 ← 无变化；章末 → 直接进下一章第一题且 chapter 切换；最后一章 / 全部模式末题无变化", () => {
  let s = run(C.initial(), { t: "chapter", id: "02" }, { t: "step", d: 1 }, { t: "step", d: -1 });
  assert.equal(s.qid, "Q02-001");
  s = run(s, { t: "step", d: 1 });
  assert.deepEqual([s.chapter, s.qid, s.pos, s.view], ["03", "Q03-001", 0, "q"]);
  s = run(s, { t: "step", d: 1 }, { t: "step", d: 1 }, { t: "step", d: 1 });
  assert.equal(s.qid, "Q03-003");
  s = run(C.initial(), { t: "open", id: "Q03-003" }, { t: "step", d: 1 });
  assert.equal(s.qid, "Q03-003");
  s = run(C.initial(), { t: "open", id: "Q03-003" }, { t: "step", d: -1 });
  assert.equal(s.qid, "Q03-002");
});

test("6 光标：为空时 ↓ 落首、↑ 落尾；到头停住；正文态不动", () => {
  let s = run(C.initial(), { t: "cursor", d: 1 });
  assert.equal(s.cursor, "Q01-001");
  s = run(s, { t: "cursor", d: 1 });
  assert.equal(s.cursor, "Q01-002");
  s = run(C.initial(), { t: "cursor", d: -1 });
  assert.equal(s.cursor, "Q03-003");
  s = run(s, { t: "cursor", d: 1 });
  assert.equal(s.cursor, "Q03-003");
  s = run(C.initial(), { t: "open", id: "Q01-001" }, { t: "cursor", d: 1 });
  assert.equal(s.cursor, "Q01-001");
});

test("7 enter：打开光标题；为空开第一题；正文态无变化", () => {
  let s = run(C.initial(), { t: "enter" });
  assert.equal(s.qid, "Q01-001");
  s = run(C.initial(), { t: "cursor", d: -1 }, { t: "cursor", d: -1 }, { t: "enter" });
  assert.equal(s.qid, "Q03-002");
  const before = s;
  s = run(s, { t: "cursor", d: 1 }, { t: "enter" });
  assert.deepEqual([s.cursor, s.qid], [before.cursor, before.qid]);
});

test("8 toc → 目录态且光标 = qid；目录态再按无变化", () => {
  let s = run(C.initial(), { t: "open", id: "Q02-001" }, { t: "toc" });
  assert.deepEqual([s.view, s.cursor, s.qid], ["toc", "Q02-001", "Q02-001"]);
  s = run(s, { t: "toc" });
  assert.deepEqual([s.view, s.cursor], ["toc", "Q02-001"]);
});

test("9 reveal 仅正文态生效", () => {
  let s = run(C.initial(), { t: "reveal" });
  assert.equal(s.revealed, true);
  s = run(s, { t: "open", id: "Q01-001" }, { t: "reveal" });
  assert.equal(s.revealed, false);
});

test("10 listOf：题库原序，章过滤正确", () => {
  assert.deepEqual(ids(C.initial()), ["Q01-001", "Q01-002", "Q02-001", "Q03-001", "Q03-002", "Q03-003"]);
  assert.deepEqual(ids(run(C.initial(), { t: "chapter", id: "03" })), ["Q03-001", "Q03-002", "Q03-003"]);
});

test("14 reduce 不修改传入的 state", () => {
  const s0 = run(C.initial(), { t: "chapter", id: "01" }, { t: "open", id: "Q01-002" });
  const snapshot = JSON.stringify(s0);
  for (const a of [{ t: "chapter", id: "02" }, { t: "toc" }, { t: "step", d: 1 }, { t: "cursor", d: 1 }, { t: "enter" }, { t: "reveal" }]) {
    C.reduce(s0, a, DATA);
    assert.equal(JSON.stringify(s0), snapshot);
  }
});

test("17 navState：章末「下一章 →」可用；最后一章 / 全部模式末题置灰", () => {
  const nav = (...a) => C.navState(run(C.initial(), ...a), DATA);
  assert.deepEqual(nav({ t: "chapter", id: "02" }, { t: "step", d: 1 }), { prevEnabled: false, nextEnabled: true, nextLabel: "下一章 →" });
  assert.deepEqual(nav({ t: "chapter", id: "03" }, { t: "open", id: "Q03-003" }), { prevEnabled: true, nextEnabled: false, nextLabel: "下一题 →" });
  assert.deepEqual(nav({ t: "open", id: "Q03-003" }), { prevEnabled: true, nextEnabled: false, nextLabel: "下一题 →" });
  assert.deepEqual(nav({ t: "open", id: "Q01-001" }), { prevEnabled: false, nextEnabled: true, nextLabel: "下一题 →" });
  assert.deepEqual(nav({ t: "open", id: "Q01-002" }), { prevEnabled: true, nextEnabled: true, nextLabel: "下一题 →" });
});

test("11 tocOf：全部按章分组；单章一组", () => {
  const all = C.tocOf(C.initial(), DATA);
  assert.deepEqual(all.map((g) => [g.chapter, g.name, g.items.length]), [["01", "语言核心", 2], ["02", "浏览器", 1], ["03", "性能", 3]]);
  const one = C.tocOf(run(C.initial(), { t: "chapter", id: "02" }), DATA);
  assert.equal(one.length, 1);
  assert.deepEqual(one[0].items.map((x) => x.id), ["Q02-001"]);
});

test("11b 真实题库（从 web/index.html 提取）：17 组 392 条，品牌 2026 / 392", (t) => {
  const file = resolve(ROOT, "web/index.html");
  if (!existsSync(file)) { t.skip("web/index.html 不存在，先 node tools/build-web.mjs"); return; }
  const html = readFileSync(file, "utf8");
  const m = html.match(/<script id="bank-data" type="application\/json">([\s\S]*?)<\/script>/);
  assert.ok(m, "index.html 里找不到 #bank-data");
  const data = JSON.parse(m[1]);
  const groups = C.tocOf(C.initial(), data);
  assert.equal(groups.length, 17);
  assert.equal(groups.reduce((n, g) => n + g.items.length, 0), 392);
  assert.equal(C.brandText(data), "2026 / 392");
});

test("12 tocHtml：行数、光标 aria-current、全部分组标题、单章章头", () => {
  const all = C.tocHtml(C.initial(), DATA);
  assert.equal((all.match(/class="toc-row/g) || []).length, 6);
  assert.equal((all.match(/class="toc-h"/g) || []).length, 3);
  assert.equal(all.includes("aria-current"), false);
  assert.ok(all.includes("全部章节 · 目录") && all.includes("6 题 · 3 章"));
  const cur = C.tocHtml(run(C.initial(), { t: "open", id: "Q02-001" }), DATA);
  assert.equal((cur.match(/aria-current="true"/g) || []).length, 1);
  assert.ok(cur.includes('data-id="Q02-001" aria-current="true"'));
  const one = C.tocHtml(run(C.initial(), { t: "chapter", id: "01" }), DATA);
  assert.equal((one.match(/class="toc-row/g) || []).length, 2);
  assert.equal((one.match(/class="toc-h"/g) || []).length, 0);
  for (const s of ["第 01 章 · 目录", "语言核心", "第一章介绍", "2 题"]) assert.ok(one.includes(s), s);
});

test("12b tocHtml：题干与章名做 HTML 转义", () => {
  const d2 = { ...DATA, chapters: [{ id: "01", no: "01", name: "<b>章</b>", intro: "a & b" }],
    questions: [{ ...q("Q01-001", "01"), title: '<img src=x onerror="1"> & "引号"' }] };
  const html = C.tocHtml(run(C.initial(), { t: "chapter", id: "01" }), d2);
  assert.equal(html.includes("<img"), false);
  assert.equal(html.includes("<b>章"), false);
  assert.ok(html.includes("&lt;img src=x onerror=&quot;1&quot;&gt; &amp; &quot;引号&quot;"));
  assert.ok(html.includes("a &amp; b"));
});

test("13 normalize：非法字段回退；qid 不在列表回目录；多余字段忽略", () => {
  assert.deepEqual(C.normalize(null, DATA), C.initial());
  assert.deepEqual(C.normalize({ chapter: "99", view: "x", qid: 123 }, DATA), C.initial());
  const s = C.normalize({ chapter: "03", view: "q", qid: "Q01-001", seen: { a: 1 }, mastered: { b: 1 }, mode: "random", query: "x", pos: 5 }, DATA);
  assert.deepEqual([s.chapter, s.view, s.pos, s.cursor], ["03", "toc", 0, null]);
  assert.equal("seen" in s, false);
  const t2 = C.normalize({ chapter: "03", view: "toc", qid: "Q03-002" }, DATA);
  assert.deepEqual([t2.view, t2.cursor], ["toc", "Q03-002"]);
  const t3 = C.normalize({ chapter: "03", view: "q", qid: "Q03-002" }, DATA);
  assert.deepEqual([t3.view, t3.pos], ["q", 1]);
});

test("15 brandText 取自 builtAt 年份与 total", () => {
  assert.equal(C.brandText(DATA), "2026 / 6");
  assert.equal(C.brandText({ builtAt: "", total: 0 }), " / 0");
});

test("16 存取往返：normalize(persist(s)) 恢复同一视图、同一题、同一下标", () => {
  const cases = [
    C.initial(),
    run(C.initial(), { t: "open", id: "Q02-001" }),
    run(C.initial(), { t: "chapter", id: "03" }),
    run(C.initial(), { t: "chapter", id: "03" }, { t: "open", id: "Q03-003" }),
  ];
  for (const s of cases) {
    const back = C.normalize(JSON.parse(JSON.stringify(C.persist(s))), DATA);
    assert.deepEqual([back.chapter, back.view, back.qid, back.pos], [s.chapter, s.view, s.qid, s.pos]);
  }
});

test("18 下一章为空：step 原地不动且不切章；navState「下一题」置灰（对照：下一章非空则正常进入）", () => {
  const d2 = { ...DATA, questions: DATA.questions.filter((x) => x.chapter !== "02") }; // 02 章变成空章
  const atEnd = C.reduce(C.reduce(C.initial(), { t: "chapter", id: "01" }, d2), { t: "open", id: "Q01-002" }, d2); // 01 章视图、末题
  const before = JSON.stringify(atEnd);
  assert.equal(JSON.stringify(C.reduce(atEnd, { t: "step", d: 1 }, d2)), before);
  assert.deepEqual(C.navState(atEnd, d2), { prevEnabled: true, nextEnabled: false, nextLabel: "下一题 →" });
  const normal = C.reduce(C.reduce(C.reduce(C.initial(), { t: "chapter", id: "01" }, DATA), { t: "open", id: "Q01-002" }, DATA), { t: "step", d: 1 }, DATA);
  assert.deepEqual([normal.chapter, normal.qid, normal.pos], ["02", "Q02-001", 0]);
});

/* ---------- 追问要点（2026-11-30 追问答案补齐） ---------- */

test("19 probeHtml：空/缺省返回空串；无要点只渲染问题；有要点渲染可展开结构", () => {
  assert.equal(C.probeHtml([]), "");
  assert.equal(C.probeHtml(null), "");
  assert.equal(C.probeHtml(undefined), "");
  const plain = C.probeHtml([{ q: "问题一？", a: "" }]);
  assert.ok(plain.includes("问题一？"), "问题文本要在");
  assert.equal(plain.includes("probe-a"), false, "没要点就不该有展开结构");
  assert.equal(plain.includes("probe-q"), false);
  const withA = C.probeHtml([{ q: "问题一？", a: "要点一。" }, { q: "问题二？", a: "" }]);
  assert.equal((withA.match(/class="probe-a"/g) || []).length, 1);
  assert.equal((withA.match(/class="probe-q"/g) || []).length, 1);
  assert.ok(withA.includes('aria-expanded="false"'), "要点默认收起");
  assert.ok(withA.includes("hidden"), "要点默认隐藏");
  assert.ok(withA.includes("看要点"), "要有展开入口");
  assert.ok(withA.includes("要点一。"), "要点文本要在");
});

test("20 probeHtml：兼容旧格式（字符串数组，内容补齐前的旧数据）", () => {
  const html = C.probeHtml(["旧格式问题？"]);
  assert.ok(html.includes("旧格式问题？"));
  assert.equal(html.includes("probe-a"), false);
});

test("22 probeHtml：q/a 是上游已转义的 HTML，不做二次转义（<code> 保持标签，已转义内容不被还原）", () => {
  const html = C.probeHtml([{ q: "问题里带 <code>next()</code> 吗？", a: "要点里带 <code>Promise.all</code>。" }]);
  assert.ok(html.includes("<code>next()</code>"), "行内代码要保持标签，不能被转义成字面量");
  assert.ok(html.includes("<code>Promise.all</code>"), "行内代码要保持标签，不能被转义成字面量");
  const pre = C.probeHtml([{ q: "&lt;script&gt;alert(1)&lt;/script&gt;", a: "&lt;img src=x onerror=1&gt;" }]);
  assert.equal(pre.includes("<script>"), false, "已转义的内容不能被还原成真标签");
  assert.equal(pre.includes("<img"), false, "已转义的内容不能被还原成真标签");
  assert.ok(pre.includes("&lt;script&gt;"));
});

test("21 probeHtml：多条追问顺序保持，序号动画错开", () => {
  const html = C.probeHtml([{ q: "A？", a: "a" }, { q: "B？", a: "b" }, { q: "C？", a: "c" }]);
  assert.equal((html.match(/class="probe-item/g) || []).length, 3);
  assert.ok(html.indexOf("A？") < html.indexOf("B？") && html.indexOf("B？") < html.indexOf("C？"));
  const delays = (html.match(/animation-delay:([0-9]+)ms/g) || []);
  assert.equal(delays.length, 3);
  assert.equal(new Set(delays).size, 3, "每条动画延迟应错开");
});
