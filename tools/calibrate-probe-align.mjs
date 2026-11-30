#!/usr/bin/env node
/**
 * 归属门禁阈值标定（可复算）
 * 用法（仓库根）：node tools/calibrate-probe-align.mjs
 *
 * 干什么：把 docs/superpowers/specs/2026-11-30-追问答案补齐-design.md §8.3 那张阈值表
 *        重新算一遍，并证明「阈值取在干净库与变异库之间」这件事成立。
 *
 * 三件事：
 *   1) 干净库极值：规则 A 的最大组级次高余量、规则 B 的最大互惠成对增益
 *      —— 必须都低于阈值，否则门禁会在干净内容上报错。
 *   2) 变异检出率：整章要点错位一题、同题内两条要点互换，各有多少章能被门禁抓住。
 *   3) 安全余量：阈值离干净库极值有多远（离得越远越稳）。
 *
 * 退出码 1 = 阈值不可用（干净库有告警，或变异检出率不满）。
 */
import { loadBank, analyzeRuleA, analyzeRuleB, THRESHOLDS } from "./verify-probe-align.mjs";

const bank = loadBank();

console.log("== 干净库标定值 ==");
const cleanA = analyzeRuleA(bank.chapters, bank.idf);
const cleanB = analyzeRuleB(bank.chapters, bank.idf);
console.log("规则A 干净库最大组级次高余量 = " + cleanA.maxSecond.toFixed(3) + "（阈值 " + THRESHOLDS.A_MARGIN + "，安全余量 " +
  (THRESHOLDS.A_MARGIN - cleanA.maxSecond).toFixed(3) + "）");
console.log("规则B 干净库最大互惠成对增益 = " + cleanB.maxMutual.toFixed(3) + "（阈值 " + THRESHOLDS.B_GAIN + "，安全余量 " +
  (THRESHOLDS.B_GAIN - cleanB.maxMutual).toFixed(3) + "）");
const topMutual = cleanB.pairs.filter((p) => p.mutual).sort((a, b) => b.gain - a.gain).slice(0, 3);
if (topMutual.length) {
  console.log("  干净库互惠对 top3：" + topMutual.map((p) => p.id + "#" + p.k + "<->#" + p.j + " " + p.gain.toFixed(3)).join(" | "));
}
const topGroup = cleanA.groups.filter((g) => g.votes.length >= 2).sort((a, b) => b.second - a.second).slice(0, 3);
if (topGroup.length) {
  console.log("  干净库组级 top3：" + topGroup.map((g) => g.from + "->" + g.to + " 次高余量 " + g.second.toFixed(3)).join(" | "));
}
console.log("干净库告警：规则A " + cleanA.problems.length + " 处 / 规则B " + cleanB.problems.length + " 处");

console.log("\n== 变异检出率（每章单独变异，IDF 仍取干净全库） ==");
let shiftHit = 0, swapHit = 0;
const shiftMin = [], swapMin = [];
for (const ch of bank.chapters) {
  const shifted = ch.qs.map((q, i) => ({
    ...q,
    answers: i < ch.qs.length - 1 ? ch.qs[i + 1].answers.slice() : q.answers.slice(),
  }));
  const ra = analyzeRuleA([{ file: ch.file, qs: shifted }], bank.idf);
  const bestA = ra.groups.filter((g) => g.votes.length >= 2).reduce((m, g) => Math.max(m, g.second), 0);
  shiftMin.push(bestA);
  if (ra.problems.length) shiftHit++;

  const swapped = ch.qs.map((q) => {
    const ans = q.answers.slice();
    if (ans.length >= 2) { const t = ans[0]; ans[0] = ans[1]; ans[1] = t; }
    return { ...q, answers: ans };
  });
  const rb = analyzeRuleB([{ file: ch.file, qs: swapped }], bank.idf);
  const bestB = rb.pairs.reduce((m, p) => Math.max(m, p.gain), 0);
  swapMin.push(bestB);
  if (rb.problems.length) swapHit++;
}
const n = bank.chapters.length;
const min = (a) => (a.length ? Math.min(...a) : 0);
console.log("整章要点错位一题：" + shiftHit + "/" + n + " 章被规则A 检出（每章最强组级次高余量最小 " + min(shiftMin).toFixed(3) + "）");
console.log("同题内两条要点互换：" + swapHit + "/" + n + " 章被规则B 检出（每章最大成对增益最小 " + min(swapMin).toFixed(3) + "）");

console.log("\n== 单题级检出率（门禁的已知下限，只变异一题） ==");
/* 单题级是更贴近真实事故的形态：一次只错一题，章级指标覆盖不到。
   这里逐题变异，统计「门禁能不能抓到」，用于 spec 里如实写清检出率。 */
let singleTotal = 0, singleHit = 0;
let pairTotal = 0, pairHit = 0;
let innerTotal = 0, innerHit = 0;
for (const ch of bank.chapters) {
  for (let i = 0; i < ch.qs.length - 1; i++) {
    /* 形态一：第 i 题拿到第 i+1 题的要点（单向位移一题） */
    const m1 = ch.qs.map((q, k) => ({ ...q, answers: k === i ? ch.qs[i + 1].answers.slice() : q.answers.slice() }));
    const a1 = analyzeRuleA([{ file: ch.file, qs: m1 }], bank.idf);
    const b1 = analyzeRuleB([{ file: ch.file, qs: m1 }], bank.idf);
    singleTotal++;
    if (a1.problems.length || b1.problems.length) singleHit++;

    /* 形态二：相邻两题要点对称互换 */
    const m2 = ch.qs.map((q, k) => ({
      ...q,
      answers: k === i ? ch.qs[i + 1].answers.slice()
        : k === i + 1 ? ch.qs[i].answers.slice()
        : q.answers.slice(),
    }));
    const a2 = analyzeRuleA([{ file: ch.file, qs: m2 }], bank.idf);
    const b2 = analyzeRuleB([{ file: ch.file, qs: m2 }], bank.idf);
    pairTotal++;
    if (a2.problems.length || b2.problems.length) pairHit++;
  }
  /* 形态三：某题内部第 1、2 条要点互换 */
  for (let k = 0; k < ch.qs.length; k++) {
    const ans = ch.qs[k].answers.slice();
    if (ans.length < 2) continue;
    const t = ans[0]; ans[0] = ans[1]; ans[1] = t;
    const m3 = ch.qs.map((q, j) => (j === k ? { ...q, answers: ans } : q));
    const a3 = analyzeRuleA([{ file: ch.file, qs: m3 }], bank.idf);
    const b3 = analyzeRuleB([{ file: ch.file, qs: m3 }], bank.idf);
    innerTotal++;
    if (a3.problems.length || b3.problems.length) innerHit++;
  }
}
console.log("单题单向位移一题：" + singleHit + "/" + singleTotal + "（" + (singleTotal ? Math.round((singleHit / singleTotal) * 100) : 0) + "%）");
console.log("相邻两题对称互换：" + pairHit + "/" + pairTotal + "（" + (pairTotal ? Math.round((pairHit / pairTotal) * 100) : 0) + "%）");
console.log("同题内第 1、2 条互换：" + innerHit + "/" + innerTotal + "（" + (innerTotal ? Math.round((innerHit / innerTotal) * 100) : 0) + "%）");

const ok = cleanA.problems.length === 0 && cleanB.problems.length === 0 && shiftHit === n && swapHit === n;
console.log("\n" + (ok
  ? "标定通过：阈值落在干净库极值与变异库极值之间 ✅"
  : "标定不通过：阈值不可用（干净库有告警，或变异检出率不满）"));
process.exit(ok ? 0 : 1);
