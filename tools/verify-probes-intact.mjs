#!/usr/bin/env node
/** 追问原句完整性校验：补要点的过程中，追问文字必须与 HEAD 完全一致
 * 用法（仓库根）：node tools/verify-probes-intact.mjs
 *
 * 为什么需要它：tools/edit 的模糊匹配曾把句末句号改成问号、吞掉一个字。
 * 那类改动不改变追问条数，所以 verify-bank / audit 的计数类门禁全都发现不了，
 * 而「原句不许动」恰恰是内容契约里最硬的一条——用逐字节比对兜住。
 * 说明：CI 里工作区就是 HEAD，本脚本恒为 OK；它的作用是本地提交前自检。
 */
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
/* 可选环境变量：MCB_BANK_DIR=<题库目录>，比对「工作区副本」与 HEAD 的追问原句；
   HEAD 一侧始终取 git 里的版本，供 tools/test-gates.mjs 的变异台子使用。 */
const BANK = process.env.MCB_BANK_DIR ? resolve(process.env.MCB_BANK_DIR) : join(ROOT, "题库");

/* 逐题取「**面试官追问**」段的顶层 bullet（缩进的要点行不算） */
function probeLines(text) {
  const out = [];
  for (const b of text.split(/^### /m).slice(1)) {
    const i = b.indexOf("**面试官追问**");
    if (i < 0) continue;
    for (const l of b.slice(i).split("\n")) {
      if (/^[-*]\s+\S/.test(l)) out.push(l.replace(/\s+$/, ""));
    }
  }
  return out;
}

const files = readdirSync(BANK).filter((f) => f.endsWith(".md")).sort();
let bad = 0, total = 0;
for (const f of files) {
  const rel = "题库/" + f;
  let head;
  try {
    head = execFileSync("git", ["show", "HEAD:" + rel], { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  } catch (e) {
    console.log("SKIP " + rel + "（HEAD 里没有这个文件，跳过比对）");
    continue;
  }
  const a = probeLines(head);
  const b = probeLines(readFileSync(join(BANK, f), "utf8"));
  total += b.length;
  if (a.length !== b.length) {
    bad++;
    console.log("FAIL " + rel + "：追问条数变了，HEAD=" + a.length + "，工作区=" + b.length);
    continue;
  }
  const diffs = [];
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) diffs.push({ i: i + 1, head: a[i], now: b[i] });
  if (diffs.length) {
    bad++;
    console.log("FAIL " + rel + "：有 " + diffs.length + " 条追问原句被改动");
    for (const d of diffs.slice(0, 5)) {
      console.log("  第 " + d.i + " 条 HEAD: " + d.head);
      console.log("  第 " + d.i + " 条 现在: " + d.now);
    }
  } else {
    console.log("OK   " + rel + "：" + a.length + " 条追问原句与 HEAD 逐字节一致");
  }
}
console.log("\n追问合计 " + total + " 条，异常文件 " + bad + " 个");
process.exit(bad ? 1 : 0);
