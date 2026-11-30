#!/usr/bin/env node
/**
 * 门禁变异台子：证明这些门禁「改坏能报错」
 * 用法（仓库根）：node tools/test-gates.mjs
 *
 * 为什么需要它：计数类门禁对「要点挂错位置」完全失明——
 * 2026-11-30 的 07 章整体错位一题，四道计数门禁全部放行。
 * 所以门禁不能只跑在干净内容上，必须拿变异内容证明它真的会红。
 *
 * 做法：把 题库/ 复制到临时目录，逐个施加变异，断言对应门禁退出码非 0 且输出命中预期标记；
 *       跑完再核对仓库里的 题库/ 一个字节都没被改（变异只发生在副本上）。
 */
import { readFileSync, writeFileSync, readdirSync, copyFileSync, mkdtempSync, mkdirSync, rmSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const BANK = join(ROOT, "题库");
const TOOLS = join(ROOT, "tools");

/* 预检：verify-probes-intact 靠 git HEAD 取基准，不在 git 仓库里它会静默恒绿，
   那样「追问原句被改动」这项变异会因为「门禁压根没跑」而不是「门禁抓到了」而失败，误导排查。 */
function inGitRepo() {
  try { execFileSync("git", ["rev-parse", "--git-dir"], { cwd: ROOT, stdio: "ignore" }); return true; }
  catch (e) { return false; }
}
if (!inGitRepo()) {
  console.error("FAIL：当前目录不是 git 仓库，无法用 HEAD 做追问原句比对，变异台子无法证明该门禁有效。");
  process.exit(1);
}

/* ---------- 工具 ---------- */
function runGate(script, bankDir) {
  const env = Object.assign({}, process.env, { MCB_BANK_DIR: bankDir });
  try {
    const out = execFileSync(process.execPath, [join(TOOLS, script)], {
      cwd: ROOT, encoding: "utf8", env, maxBuffer: 64 * 1024 * 1024,
    });
    return { code: 0, out: out };
  } catch (e) {
    return { code: typeof e.status === "number" ? e.status : -1, out: (e.stdout || "") + (e.stderr || "") };
  }
}

function splitQuestions(text) {
  return text.split(/^(?=###\s+Q\d{2}-\d{3}\.)/m);
}
function probeSection(part) {
  const lines = part.split("\n");
  const start = lines.findIndex((l) => l.includes("**面试官追问**"));
  const ansIdx = [];
  for (let i = start + 1; i < lines.length; i++) if (/^\s{2,}[-*]\s+/.test(lines[i])) ansIdx.push(i);
  return { lines, start, ansIdx };
}
function replaceLines(part, idxs, values) {
  const { lines } = probeSection(part);
  const next = lines.slice();
  idxs.forEach((li, k) => { next[li] = values[k]; });
  return next.join("\n");
}
function padCn(s, min) {
  let t = s;
  const filler = "，并在边界场景下给出可执行的判断标准与取舍理由";
  while ((t.match(/[\u4e00-\u9fa5]/g) || []).length < min) t += filler;
  return t;
}

/* ---------- 变异器 ---------- */
/* 整章要点错位一题：第 i 题的要点换成第 i+1 题的要点 */
function mutateShift(text) {
  const parts = splitQuestions(text);
  const answerLines = parts.map((p) => {
    const { lines, ansIdx } = probeSection(p);
    return ansIdx.map((i) => lines[i]);
  });
  for (let i = 0; i < parts.length - 1; i++) {
    const { ansIdx } = probeSection(parts[i]);
    const src = answerLines[i + 1];
    if (!ansIdx.length || src.length !== ansIdx.length) continue;
    parts[i] = replaceLines(parts[i], ansIdx, src);
  }
  return parts.join("");
}

/* 同题内两条要点互换 */
function mutateSwapInQuestion(text, targetId) {
  const parts = splitQuestions(text);
  const idx = parts.findIndex((p) => p.startsWith("### " + targetId + "."));
  if (idx < 0) throw new Error("找不到题目 " + targetId);
  const { ansIdx } = probeSection(parts[idx]);
  if (ansIdx.length < 2) throw new Error(targetId + " 不足两条要点");
  const { lines } = probeSection(parts[idx]);
  const a = lines[ansIdx[0]], b = lines[ansIdx[1]];
  parts[idx] = replaceLines(parts[idx], [ansIdx[0], ansIdx[1]], [b, a]);
  return parts.join("");
}

/* 改写第一条要点的内容 */
function mutateFirstAnswer(text, transform) {
  const parts = splitQuestions(text);
  for (let i = 1; i < parts.length; i++) {
    const { ansIdx } = probeSection(parts[i]);
    if (!ansIdx.length) continue;
    const { lines } = probeSection(parts[i]);
    parts[i] = replaceLines(parts[i], [ansIdx[0]], [transform(lines[ansIdx[0]])]);
    return parts.join("");
  }
  throw new Error("章里没有要点");
}

/* 改第一条追问原句 */
function mutateFirstProbe(text) {
  const parts = splitQuestions(text);
  for (let i = 1; i < parts.length; i++) {
    const lines = parts[i].split("\n");
    const pi = lines.findIndex((l) => /^[-*]\s+\S/.test(l));
    if (pi < 0) continue;
    lines[pi] = lines[pi] + "（改）";
    parts[i] = lines.join("\n");
    return parts.join("");
  }
  throw new Error("章里没有追问");
}

/* ---------- 台子 ---------- */
const files = readdirSync(BANK).filter((f) => f.endsWith(".md")).sort();
const tmp = mkdtempSync(join(tmpdir(), "mcb-gate-"));
const copy = join(tmp, "bank");
mkdirSync(copy, { recursive: true });
const bankHashes = () => files.map((f) => createHash("sha256").update(readFileSync(join(BANK, f))).digest("hex"));
const before = bankHashes();

function restore() {
  for (const f of files) copyFileSync(join(BANK, f), join(copy, f));
}
function writeChapter(name, text) {
  writeFileSync(join(copy, name), text, "utf8");
}

const results = [];
function check(name, gate, mutate, marker) {
  restore();
  const target = mutate();
  const r = runGate(gate, copy);
  const ok = r.code !== 0 && r.out.includes(marker);
  results.push({ name, gate, code: r.code, marker, ok, out: ok ? "" : r.out.slice(0, 900) });
}

/* 0) 对照组：未变异的副本，三道门禁必须全绿（否则下面的变异检出没有意义） */
restore();
for (const g of ["verify-bank.mjs", "verify-probe-align.mjs", "verify-probes-intact.mjs", "verify-probe-dup.mjs"]) {
  const r = runGate(g, copy);
  results.push({ name: "对照组（干净副本）" + g, gate: g, code: r.code, marker: "exit=0", ok: r.code === 0, out: r.code === 0 ? "" : r.out.slice(0, 900) });
}

/* 1) 整章要点错位一题 -> 归属门禁必须红 */
check("整章要点错位一题（07 章）", "verify-probe-align.mjs",
  () => writeChapter("07-Vue深入.md", mutateShift(readFileSync(join(copy, "07-Vue深入.md"), "utf8"))),
  "规则");

/* 2) 同题内两条要点互换（08 章 Q08-019）-> 归属门禁必须红 */
check("同题内两条要点互换（Q08-019）", "verify-probe-align.mjs",
  () => writeChapter("08-前端架构设计.md", mutateSwapInQuestion(readFileSync(join(copy, "08-前端架构设计.md"), "utf8"), "Q08-019")),
  "规则");

/* 3) 占位符「同上（参见上一条）」-> 题库校验必须红 */
check("要点注入「同上（参见上一条）」", "verify-bank.mjs",
  () => writeChapter("01-JavaScript语言核心.md", mutateFirstAnswer(readFileSync(join(copy, "01-JavaScript语言核心.md"), "utf8"),
    (old) => "  - 要点：" + padCn("同上（参见上一条），补充说明这里的取舍与边界条件", 40))),
  "[占位符]");

/* 3b) 占位符「结论同上：」-> 题库校验必须红（第二轮复核抓到的漏报形态） */
check("要点注入「结论同上：」", "verify-bank.mjs",
  () => writeChapter("01-JavaScript语言核心.md", mutateFirstAnswer(readFileSync(join(copy, "01-JavaScript语言核心.md"), "utf8"),
    (old) => "  - 要点：" + padCn("结论同上：补充说明这里的取舍与边界条件", 40))),
  "[占位符]");

/* 3c) 占位符「结论同上？」-> 题库校验必须红（问句式占位，第三轮复核点出的残余缺口） */
check("要点注入「结论同上？」", "verify-bank.mjs",
  () => writeChapter("01-JavaScript语言核心.md", mutateFirstAnswer(readFileSync(join(copy, "01-JavaScript语言核心.md"), "utf8"),
    (old) => "  - 要点：" + padCn("结论同上？补充说明这里的取舍与边界条件", 40))),
  "[占位符]");

/* 4) 删掉一条要点 -> 题库校验必须红 */
check("删掉一条要点", "verify-bank.mjs",
  () => {
    const text = readFileSync(join(copy, "01-JavaScript语言核心.md"), "utf8");
    const parts = splitQuestions(text);
    for (let i = 1; i < parts.length; i++) {
      const { lines, ansIdx } = probeSection(parts[i]);
      if (!ansIdx.length) continue;
      const next = lines.slice(); next.splice(ansIdx[0], 1);
      parts[i] = next.join("\n");
      writeChapter("01-JavaScript语言核心.md", parts.join(""));
      return;
    }
    throw new Error("章里没有要点");
  },
  "[追问要点]");

/* 5) 要点正文不足 40 字 -> 题库校验必须红 */
check("要点正文不足 40 字", "verify-bank.mjs",
  () => writeChapter("01-JavaScript语言核心.md", mutateFirstAnswer(readFileSync(join(copy, "01-JavaScript语言核心.md"), "utf8"),
    () => "  - 要点：太短。")),
  "[追问要点]");

/* 6) 回答正文超过 220 字（回答档上限）-> 题库校验必须红 */
check("回答正文超过 220 字", "verify-bank.mjs",
  () => writeChapter("01-JavaScript语言核心.md", mutateFirstAnswer(readFileSync(join(copy, "01-JavaScript语言核心.md"), "utf8"),
    () => "  - 回答：" + "这里写一个很长的回答用于验证长度上限门禁".repeat(12))),
  "[追问要点]");

/* 6b) 回答正文不足 180 字（回答档下限）-> 题库校验必须红 */
check("回答正文不足 180 字", "verify-bank.mjs",
  () => writeChapter("01-JavaScript语言核心.md", mutateFirstAnswer(readFileSync(join(copy, "01-JavaScript语言核心.md"), "utf8"),
    () => "  - 回答：太短了。")),
  "[追问要点]");

/* 7) 把回答写成旧格式「要点：」前缀 -> 题库校验必须红（旧档只收 40~90 字，200 字回答会出界） */
check("回答被写成旧格式「要点：」前缀", "verify-bank.mjs",
  () => writeChapter("01-JavaScript语言核心.md", mutateFirstAnswer(readFileSync(join(copy, "01-JavaScript语言核心.md"), "utf8"),
    (old) => old.replace(/回答[:：]\s*/, "要点："))),
  "[追问要点]");

/* 7b) 回答缺少「回答：」前缀 -> 题库校验必须红 */
check("回答缺少「回答：」前缀", "verify-bank.mjs",
  () => writeChapter("01-JavaScript语言核心.md", mutateFirstAnswer(readFileSync(join(copy, "01-JavaScript语言核心.md"), "utf8"),
    (old) => old.replace(/(要点|回答)[:：]\s*/, ""))),
  "[追问要点]");

/* 7c) 把一条回答复制成另一条（张冠李戴）-> 重复检测必须红 */
check("回答被复制成另一条", "verify-probe-dup.mjs",
  () => {
    const text = readFileSync(join(copy, "13-CSS与样式工程.md"), "utf8");
    const lines = text.split("\n");
    const idxs = [];
    for (let i = 0; i < lines.length; i++) if (/^\s{2,}[-*]\s+回答：/.test(lines[i])) idxs.push(i);
    if (idxs.length < 2) throw new Error("找不到两条回答");
    const srcLine = lines[idxs[0]];
    const prefix = srcLine.match(/^(\s{2,}[-*]\s+回答：)/)[1];
    lines[idxs[1]] = prefix + srcLine.slice(srcLine.indexOf("回答：") + 3);
    writeChapter("13-CSS与样式工程.md", lines.join("\n"));
  },
  "重复");

/* 7d) 把一条回答「六成相似」地复制成另一条 -> 重复检测必须红（0.75 阈值抓不到这一档） */
check("回答被部分复制成另一条（相似度约 0.5）", "verify-probe-dup.mjs",
  () => {
    const text = readFileSync(join(copy, "13-CSS与样式工程.md"), "utf8");
    const lines = text.split("\n");
    const idxs = [];
    for (let i = 0; i < lines.length; i++) if (/^\s{2,}[-*]\s+回答：/.test(lines[i])) idxs.push(i);
    if (idxs.length < 2) throw new Error("找不到两条回答");
    const srcLine = lines[idxs[0]];
    const prefix = srcLine.match(/^(\s{2,}[-*]\s+回答：)/)[1];
    const body = srcLine.slice(srcLine.indexOf("回答：") + 3);
    const pool = "策略工厂抽象单例观察者装饰代理适配外观建造命令状态责任链模板中介备忘迭代组合享元桥接访问解释器";
    let k = 0;
    const perturbed = body.replace(/[\u4e00-\u9fa5]/g, (c) => {
      k++;
      return k % 6 === 0 ? pool[(k * 7) % pool.length] : c;
    });
    lines[idxs[1]] = prefix + perturbed;
    writeChapter("13-CSS与样式工程.md", lines.join("\n"));
  },
  "重复");

/* 8) 追问原句改一个字 -> 原句比对必须红 */
check("追问原句被改动", "verify-probes-intact.mjs",
  () => writeChapter("01-JavaScript语言核心.md", mutateFirstProbe(readFileSync(join(copy, "01-JavaScript语言核心.md"), "utf8"))),
  "FAIL");

/* 收尾：仓库里的 题库/ 必须一个字节都没变 */
const after = bankHashes();
const untouched = before.length === after.length && before.every((h, i) => h === after[i]);

try { rmSync(tmp, { recursive: true, force: true }); } catch (e) { console.log("临时目录清理失败：" + tmp); }
const cleaned = !existsSync(tmp);

console.log("== 变异台子结果 ==");
for (const r of results) {
  console.log((r.ok ? "PASS " : "FAIL ") + r.name + "  [门禁 " + r.gate + "，退出码 " + r.code + "，期望命中 " + r.marker + "]");
  if (!r.ok && r.out) console.log("      输出片段：\n" + r.out.split("\n").slice(0, 12).join("\n"));
}
console.log((untouched ? "PASS " : "FAIL ") + "仓库 题库/ 未被变异污染（sha256 逐文件比对）");
console.log((cleaned ? "PASS " : "FAIL ") + "临时目录已清理");
const bad = results.filter((r) => !r.ok).length;
console.log(bad ? "\nFAIL " + bad + " 项" : "\n全部变异均被门禁捕获 ✅");
process.exit(bad || !untouched || !cleaned ? 1 : 0);
