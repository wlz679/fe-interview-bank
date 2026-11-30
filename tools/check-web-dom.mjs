#!/usr/bin/env node
/** 产物级守卫：对 Chrome 无头 --dump-dom 落盘的真实渲染 DOM 做字面命中数检查
 * 用法（仓库根）：
 *   & 'C:\Program Files\Google\Chrome\Application\chrome.exe' --headless=new --disable-gpu \
 *     --user-data-dir="$env:TEMP\mcb_chrome_toc" --virtual-time-budget=8000 --dump-dom \
 *     'file:///D:/E/独立站/前端面试/web/index.html' | Out-File -LiteralPath "$env:TEMP\mcb_toc_dom.html" -Encoding UTF8
 *   node tools/check-web-dom.mjs "$env:TEMP\mcb_toc_dom.html" [期望题数，默认 392]
 * 期望值对应 docs/superpowers/plans/2026-11-27-章节目录页.md Task 3 Step 5（首屏 = 全部章节目录态）。
 * 口径：渲染类模式只在剥掉 <script> 之后的 DOM 上数（内联的 core.js 源码里本身就有 class="toc-row 等字面量，各多算 1 次）；
 *      __MCB_ 残留检查扫全文（含脚本）。 */
import { readFileSync } from "node:fs";

const file = process.argv[2];
if (!file) { console.error("用法：node tools/check-web-dom.mjs <dom.html> [期望题数，默认 392]"); process.exit(2); }
/* 期望题数默认 392（仓库当前契约）。CI 从构建输出解析真实题数传入，
   这样将来加题时，题数变化不会被这条渲染守卫误判成「渲染坏了」而卡住发布。
   内容契约（题目总数必须是 392）由 tools/verify-bank.mjs 负责，两条守卫互不重叠。 */
const total = Number(process.argv[3] || 392);
if (!Number.isInteger(total) || total <= 0) {
  console.error("期望题数必须是正整数，收到：" + JSON.stringify(process.argv[3]));
  process.exit(2);
}
const html = readFileSync(file, "utf8");
const dom = html.replace(/<script\b[\s\S]*?<\/script>/g, "");
const count = (needle, text) => text.split(needle).length - 1;

/* [模式, 期望命中数, 是否扫全文] */
const checks = [
  ['class="toc-row', total],
  ['class="toc-h"', 17],
  ["全部章节 · 目录", 1],
  ['id="brandCount">2026 / ' + total + '<', 1],
  ['id="qcount"', 0],
  ['class="modes"', 0],
  ['id="mark"', 0],
  ["__MCB_", 0, true],
];

let bad = 0;
for (const [needle, want, full] of checks) {
  const got = count(needle, full ? html : dom);
  const ok = got === want;
  if (!ok) bad++;
  console.log((ok ? "OK  " : "FAIL") + " " + JSON.stringify(needle) + (full ? " [全文]" : " [DOM]") + " => " + got + "（期望 " + want + "）");
}
/* 数据级守卫：直接读渲染 DOM 里的 #bank-data JSON，逐题确认每条追问都带要点 */
const dm = html.match(/<script id="bank-data" type="application\/json">([\s\S]*?)<\/script>/);
let dataNote = "", dataOk = false, rawNote = "";
if (!dm) {
  dataNote = "DOM 里找不到 #bank-data JSON";
} else {
  let data = null;
  try { data = JSON.parse(dm[1]); } catch (e) { dataNote = "JSON 解析失败：" + e.message; }
  if (data) {
    let pTotal = 0, pAns = 0;
    const rawHits = [];
    for (const q of data.questions || []) {
      for (const p of q.probes || []) {
        pTotal++;
        const a = typeof p === "string" ? "" : (p.a || "");
        if (a.trim()) pAns++;
        /* 追问的 q/a 由 build-web 的 inline() 转义过，产物里不该再有原始标签。
           on\w+= 这一条是刻意从严：宁可误报也不放行任何内联事件属性的苗头。 */
        const blob = (typeof p === "string" ? p : (p.q || "") + " " + a);
        if (/<\s*(script|iframe|object|embed)\b/i.test(blob) || /\son\w+\s*=/i.test(blob)) {
          rawHits.push(q.id);
        }
      }
    }
    const totalOk = data.total === total;
    dataOk = pTotal > 0 && pTotal === pAns && totalOk;
    dataNote = "追问要点 " + pAns + "/" + pTotal + "，data.total=" + data.total + "（期望 " + total + "）";
    rawNote = rawHits.length ? "发现原始标签 " + rawHits.length + " 处：" + rawHits.slice(0, 5).join(",") : "0 处";
  }
}
if (!dataOk) bad++;
console.log((dataOk ? "OK  " : "FAIL") + " 追问要点/题数 [数据级] => " + dataNote);
const rawOk = rawNote === "0 处";
if (!rawOk) bad++;
console.log((rawOk ? "OK  " : "FAIL") + " 追问内容无原始标签 [数据级] => " + rawNote);

console.log(bad ? "FAIL " + bad + " 项" : "ALL OK (" + (checks.length + 2) + " 项)");
process.exit(bad ? 1 : 0);
