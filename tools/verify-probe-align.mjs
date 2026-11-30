#!/usr/bin/env node
/**
 * 追问要点归属校验（可复算）
 * 用法（仓库根）：node tools/verify-probe-align.mjs
 * 可选环境变量：MCB_BANK_DIR=<题库目录>（默认仓库内 题库/），供变异台子指向临时副本。
 *
 * 为什么需要它：计数类门禁（verify-bank / audit）只数条数，
 * 「要点挂在别的追问下面」这种错位它们完全发现不了——
 * 2026-11-30 的独立复核就抓到两处真错位：
 *   1) 07 章 Q07-002~Q07-014 整体错位一题（39 条答非所问）；
 *   2) 08 章 Q08-019 同题内第 1、2 条要点互换。
 *
 * 判定用词项重合度，分两条规则：
 *   规则 A（题级归属）：本条要点更像邻题正文，而不是本题正文。
 *                       同一题有 >= 2 条要点指向同一邻题、且余量足够大，才报错（单条阈值必然误报）。
 *   规则 B（探针级配对）：同题内两条要点互换后反而与追问更匹配（互相偏好 + 成对增益足够大）才报错。
 *
 * 词项：ASCII 标识符（>=3 字符）+ 中文 2-gram；题级用全库题级 IDF 加权，
 *      探针级再按「被同题多条追问共享的词」降权（共享词不具区分度）。
 *
 * 阈值来自全库标定（可复算脚本：node tools/calibrate-probe-align.mjs）。
 * 2026-11-30 追问扩写为 180~220 字完整回答后重新标定过一次：
 *   规则 A：干净库最大组级次高余量 0.158（已知假阳性：Q02-012 与 Q02-013 正文互相引用），
 *           整章错位一题时每章最强组级次高余量最小 0.209 => 阈值取 0.20（安全余量 0.042）。
 *           阈值 0.25 时只有 15/17 章可检出，降到 0.20 恢复 17/17，单题级位移检出率
 *           从 36% 升到 48.5%；0.16 以下干净库开始出现告警，故不取更低。
 *   规则 B：干净库最大互惠成对增益 0.000（扩写前是 0.149），
 *           同题内两条互换时 17 章全部可检出 => 阈值取 0.35（安全余量 0.350）。
 * 阈值是标定值不是拍脑袋值：改阈值必须同时重跑
 *   node tools/calibrate-probe-align.mjs   （阈值来源与检出率）
 *   node tools/test-gates.mjs               （改坏能报错）
 */
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export const THRESHOLDS = { A_MARGIN: 0.2, A_VOTES: 2, B_GAIN: 0.35 };
export const NEIGHBOURS = [-2, -1, 1, 2]; // 只与邻近题比较：错位最常见就是整体位移一题

const STOP = new Set(["the","and","for","this","that","with","not","you","are","from","has","have","was","were","can","but","all","use","get","set","new","one","two","way","let","its","out","how","why","what","when","where","which","who"]);

export function terms(text) {
  const out = new Set();
  const low = String(text).toLowerCase();
  for (const m of low.matchAll(/[a-z_$][a-z0-9_$.-]{2,}/g)) if (!STOP.has(m[0])) out.add(m[0]);
  for (const run of low.match(/[\u4e00-\u9fa5]+/g) || []) for (let i = 0; i + 2 <= run.length; i++) out.add(run.slice(i, i + 2));
  return out;
}

/* 解析一章：题目 id / 题干 / 答案正文（去代码块）/ 追问 / 追问要点 */
export function parseChapter(text) {
  const parts = text.split(/^###\s+(Q\d{2}-\d{3})\.\s*/m);
  const out = [];
  for (let k = 1; k < parts.length; k += 2) {
    const id = parts[k], body = parts[k + 1] || "";
    const nl = body.indexOf("\n");
    const title = (nl === -1 ? body : body.slice(0, nl)).trim();
    const aIdx = body.indexOf("**参考答案**");
    const pIdx = body.indexOf("**面试官追问**", aIdx);
    const answerMd = aIdx === -1 ? "" : body.slice(aIdx + 8, pIdx === -1 ? body.length : pIdx);
    const probeMd = pIdx === -1 ? "" : body.slice(pIdx + 9);
    const probes = [], answers = [];
    for (const line of probeMd.split("\n")) {
      const top = line.match(/^[-*]\s+(.+)$/);
      const sub = line.match(/^\s{2,}[-*]\s+(.+)$/);
      if (top) probes.push(top[1].trim());
      else if (sub && probes.length && answers.length === probes.length - 1) answers.push(sub[1].trim().replace(/^要点[:：]\s*/, ""));
    }
    /* 去掉答案正文里的代码围栏（围栏用 \x60 写，避免在文档里出现反引号） */
    const noCode = answerMd.replace(/(\x60){3}[\s\S]*?(\x60){3}/g, " ");
    out.push({ id, title, body: noCode, probes, answers });
  }
  return out;
}

/* 载入整个题库并算出全库题级 IDF */
export function loadBank(bankDir) {
  const dir = bankDir || process.env.MCB_BANK_DIR || join(ROOT, "题库");
  const files = readdirSync(dir).filter((f) => f.endsWith(".md")).sort();
  const chapters = files.map((f) => ({ file: f, qs: parseChapter(readFileSync(join(dir, f), "utf8")) }));
  const docs = [];
  for (const ch of chapters) for (const q of ch.qs) docs.push(terms(q.title + " " + q.body + " " + q.probes.join(" ")));
  const df = new Map();
  for (const d of docs) for (const t of d) df.set(t, (df.get(t) || 0) + 1);
  const N = docs.length;
  const idf = (t) => Math.log((N + 1) / ((df.get(t) || 0) + 1)) + 1;
  return { dir, chapters, docs, idf, questionCount: N };
}

/* ---------- 规则 A：题级归属 ---------- */
export function analyzeRuleA(chapters, idf, opts) {
  const o = Object.assign({}, THRESHOLDS, opts || {});
  const problems = [];
  const groups = [];       // 每组：同一题的若干条要点指向同一邻题
  let answerCount = 0;
  for (const ch of chapters) {
    const ctx = ch.qs.map((q) => terms(q.title + " " + q.body + " " + q.probes.join(" ")));
    const fit = (at, j) => {
      let num = 0, den = 0;
      for (const t of at) { const w = idf(t); den += w; if (ctx[j].has(t)) num += w; }
      return den ? num / den : 0;
    };
    for (let i = 0; i < ch.qs.length; i++) {
      const votes = {};
      ch.qs[i].answers.forEach((a, k) => {
        const at = terms(a);
        if (!at.size) return;
        answerCount++;
        const own = fit(at, i);
        for (const d of NEIGHBOURS) {
          const j = i + d;
          if (j < 0 || j >= ch.qs.length) continue;
          const margin = fit(at, j) - own;
          if (margin > 0) (votes[j] = votes[j] || []).push({ k: k + 1, margin });
        }
      });
      for (const j of Object.keys(votes)) {
        const v = votes[j].sort((a, b) => b.margin - a.margin);
        const second = v.length >= 2 ? v[1].margin : 0;
        const strong = v.filter((x) => x.margin >= o.A_MARGIN);
        groups.push({ file: ch.file, from: ch.qs[i].id, to: ch.qs[+j].id, votes: v, second, strong: strong.length });
        if (strong.length >= o.A_VOTES) {
          problems.push({
            rule: "A",
            id: ch.qs[i].id,
            detail: "要点更像 " + ch.qs[+j].id + " 而不是本题（" + strong.length + " 条同向，余量 " +
              strong.map((x) => x.margin.toFixed(2)).join("/") + "）",
            text: strong.map((x) => "第" + x.k + "条要点").join("、"),
          });
        }
      }
    }
  }
  const multi = groups.filter((g) => g.votes.length >= 2);
  const maxSecond = multi.length ? Math.max(...multi.map((g) => g.second)) : 0;
  return { problems, groups, answerCount, maxSecond };
}

/* ---------- 规则 B：探针级配对（同题内两条互换） ---------- */
export function analyzeRuleB(chapters, idf, opts) {
  const o = Object.assign({}, THRESHOLDS, opts || {});
  const problems = [];
  const pairs = [];
  for (const ch of chapters) {
    for (const q of ch.qs) {
      if (q.probes.length < 2 || q.answers.length < 2) continue;
      const ps = q.probes.map((p) => terms(p));
      const cnt = new Map();
      for (const p of ps) for (const t of p) cnt.set(t, (cnt.get(t) || 0) + 1);
      const w = (t) => idf(t) / (cnt.get(t) || 1);
      const ats = q.answers.map((a) => terms(a));
      const M = [];
      for (let k = 0; k < ats.length; k++) {
        const row = [];
        for (let j = 0; j < ps.length; j++) {
          let num = 0, den = 0;
          for (const t of ps[j]) { const x = w(t); den += x; if (ats[k].has(t)) num += x; }
          row.push(den ? num / den : 0);
        }
        M.push(row);
      }
      for (let k = 0; k < ats.length; k++) {
        for (let j = k + 1; j < ats.length; j++) {
          if (j >= M[k].length || k >= M[j].length) continue;
          const base = M[k][k] + M[j][j], swp = M[k][j] + M[j][k];
          const den = M[k][k] + M[k][j] + M[j][k] + M[j][j];
          if (den <= 0) continue;
          const gain = (swp - base) / den;
          const mutual = M[k][j] > M[k][k] && M[j][k] > M[j][j];
          pairs.push({ file: ch.file, id: q.id, k: k + 1, j: j + 1, gain, mutual });
          if (gain >= o.B_GAIN && mutual) {
            problems.push({
              rule: "B",
              id: q.id,
              detail: "第" + (k + 1) + "与第" + (j + 1) + "条追问的要点疑似互换（成对增益 " + gain.toFixed(2) + "）",
              text: "互换 " + (k + 1) + "<->" + (j + 1),
            });
          }
        }
      }
    }
  }
  const mutualPairs = pairs.filter((p) => p.mutual);
  const maxMutual = mutualPairs.length ? Math.max(...mutualPairs.map((p) => p.gain)) : 0;
  return { problems, pairs, maxMutual };
}

export function analyzeAll(bankDir) {
  const bank = loadBank(bankDir);
  const a = analyzeRuleA(bank.chapters, bank.idf);
  const b = analyzeRuleB(bank.chapters, bank.idf);
  return { bank, a, b, problems: a.problems.concat(b.problems) };
}

/* ---------- CLI ---------- */
function main() {
  const r = analyzeAll();
  console.log("题库目录：" + r.bank.dir);
  console.log("章节 " + r.bank.chapters.length + " 个 / 题目 " + r.bank.questionCount + " 题 / 追问要点 " + r.a.answerCount + " 条");
  console.log("阈值：规则A 余量>=" + THRESHOLDS.A_MARGIN + " 且同向票数>=" + THRESHOLDS.A_VOTES +
    "；规则B 成对增益>=" + THRESHOLDS.B_GAIN + " 且互相偏好");
  if (r.problems.length) {
    console.log("\n发现要点归属异常 " + r.problems.length + " 处：");
    for (const p of r.problems.slice(0, 40)) console.log("  [规则" + p.rule + "] " + p.id + " " + p.detail + "（" + p.text + "）");
    if (r.problems.length > 40) console.log("  ... 其余 " + (r.problems.length - 40) + " 处省略");
    process.exit(1);
  }
  console.log("\n全部要点归属正确 ✅");
}

const invoked = process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
if (invoked) main();
