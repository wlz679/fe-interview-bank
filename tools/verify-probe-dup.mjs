#!/usr/bin/env node
/**
 * 追问回答重复检测（可复算）
 * 用法（仓库根）：node tools/verify-probe-dup.mjs
 * 可选环境变量：MCB_BANK_DIR=<题库目录>（默认仓库内 题库/），供变异台子指向临时副本。
 *
 * 为什么需要它：计数类门禁只数条数，归属门禁比的是「词项重合度」，
 * 两者都发现不了「回答是隔壁那条追问的逐字复制」这种缺陷——
 * 2026-11-30 第二轮独立复核就在试点两章里抓到 4 条这种张冠李戴：
 * 长度合规、归属检测也过（因为它和本题正文同样相关），但用户读到的答案是另一道题的。
 * 全量扩写时这类缺陷会按比例扩散，所以必须由机器守住。
 *
 * 两条规则：
 *   规则 1（精确重复）：两条回答正文完全相同 -> 必报错。
 *   规则 2（近重复）：3-gram Jaccard 相似度 >= 阈值 -> 报错（阈值可用环境变量覆盖）。
 *
 * 说明：题库里本来就有「同一问题被问两次」的追问（如两题都问 @layer 迁移、
 * 两题都问 #private 与下划线约定的差别），这类回答天然相似，属正常内容。
 * 阈值取 0.40：2026-11-30 独立复核实测，干净库里最高的一对只有 0.30 以下，
 * 而真实存在的四组跨题复用落在 0.464~0.582（旧的 0.75 阈值全部漏掉，
 * 已被本轮改写掉）。0.40 对干净库留了 0.10 以上余量，又能拦住这一档。
 */
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const BANK = process.env.MCB_BANK_DIR ? resolve(process.env.MCB_BANK_DIR) : join(ROOT, "题库");
const NEAR_DUP_JACCARD = Number(process.env.MCB_DUP_JACCARD || 0.4);

/* 只检测「回答」档（180~220 字的新契约）；旧的「要点」档不在本门禁范围内 */
const ANSWER_MIN = 180;
const ANSWER_MAX = 220;

function ngrams(text, n) {
  const s = String(text).replace(/\s+/g, "");
  const out = new Set();
  for (let i = 0; i + n <= s.length; i++) out.add(s.slice(i, i + n));
  return out;
}
function jaccard(a, b) {
  if (!a.size || !b.size) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  return inter / (a.size + b.size - inter);
}

/* 收集所有「回答」档条目：{ file, qid, index, probe, answer } */
const files = readdirSync(BANK).filter((f) => f.endsWith(".md")).sort();
const items = [];
for (const f of files) {
  const raw = readFileSync(join(BANK, f), "utf8");
  const parts = raw.split(/^###\s+(Q\d{2}-\d{3})\.\s*/m);
  for (let k = 1; k < parts.length; k++) {
    const qid = parts[k], body = parts[k + 1] || "";
    const pIdx = body.indexOf("**面试官追问**");
    if (pIdx < 0) continue;
    let idx = 0, lastProbe = "";
    for (const line of body.slice(pIdx + 9).split("\n")) {
      const top = line.match(/^[-*]\s+(.+)$/);
      const sub = line.match(/^\s{2,}[-*]\s+回答：([\s\S]*)$/);
      if (top) { idx++; lastProbe = top[1].trim(); continue; }
      if (!sub) continue;
      const answer = sub[1].trim();
      const cn = (answer.match(/[\u4e00-\u9fa5]/g) || []).length;
      if (cn < ANSWER_MIN || cn > ANSWER_MAX) continue;   // 不在回答档的条目不参与
      items.push({ file: f, qid, index: idx, probe: lastProbe, answer, grams: ngrams(answer, 3) });
    }
  }
}

/* 规则 1：精确重复 */
const byExact = new Map();
for (const it of items) {
  const key = it.answer.replace(/\s+/g, "");
  if (!byExact.has(key)) byExact.set(key, []);
  byExact.get(key).push(it);
}
const problems = [];
for (const group of byExact.values()) {
  if (group.length < 2) continue;
  problems.push({
    kind: "精确重复",
    detail: "以下 " + group.length + " 条回答正文完全相同：" +
      group.map((x) => x.file.slice(0, 2) + "/" + x.qid + "#" + x.index).join("、"),
    probes: group.map((x) => x.probe),
  });
}

/* 规则 2：近重复（两两比较；用倒排索引只比共享 3-gram 的对，避免 O(n^2) 全比） */
const inverted = new Map();
items.forEach((it, i) => {
  for (const g of it.grams) {
    if (!inverted.has(g)) inverted.set(g, []);
    inverted.get(g).push(i);
  }
});
const seen = new Set();
for (const [, idxs] of inverted) {
  if (idxs.length < 2 || idxs.length > 200) continue;   // 过于常见的 gram 不参与
  for (let a = 0; a < idxs.length; a++) {
    for (let b = a + 1; b < idxs.length; b++) {
      const key = idxs[a] + ":" + idxs[b];
      if (seen.has(key)) continue;
      seen.add(key);
      const s = jaccard(items[idxs[a]].grams, items[idxs[b]].grams);
      if (s >= NEAR_DUP_JACCARD) {
        problems.push({
          kind: "近重复",
          detail: "相似度 " + s.toFixed(3) + "（阈值 " + NEAR_DUP_JACCARD + "）：" +
            items[idxs[a]].file.slice(0, 2) + "/" + items[idxs[a]].qid + "#" + items[idxs[a]].index +
            " ↔ " + items[idxs[b]].file.slice(0, 2) + "/" + items[idxs[b]].qid + "#" + items[idxs[b]].index,
          probes: [items[idxs[a]].probe, items[idxs[b]].probe],
        });
      }
    }
  }
}

console.log("题库目录：" + BANK);
console.log("参与检测的回答条目：" + items.length + " 条（仅「回答：」档，" + ANSWER_MIN + "~" + ANSWER_MAX + " 字）");
console.log("近重复阈值：3-gram Jaccard >= " + NEAR_DUP_JACCARD);
if (problems.length) {
  console.log("\n发现回答重复 " + problems.length + " 处：");
  for (const p of problems.slice(0, 30)) {
    console.log("  [" + p.kind + "] " + p.detail);
    for (const q of p.probes) console.log("      追问：" + q.slice(0, 60));
  }
  if (problems.length > 30) console.log("  ... 其余 " + (problems.length - 30) + " 处省略");
  process.exit(1);
}
console.log("\n无重复回答 ✅");
