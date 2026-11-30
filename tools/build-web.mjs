#!/usr/bin/env node
/**
 * 把题库 Markdown 构建成单文件离线网页：web/index.html
 * 用法：node tools/build-web.mjs
 * 产物：web/index.html（HTML + CSS + JS + 题库数据全部内联，双击即可打开，无需服务器）
 */
import { readFileSync, writeFileSync, readdirSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseProbes } from "./lib/parse-probes.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const BANK = join(ROOT, "题库");
const WEB = join(ROOT, "web");
const FENCE = "\x60\x60\x60";

/* ---------- 文本工具 ---------- */
function esc(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/* 行内：代码 / 粗体 / 斜体 */
function inline(src) {
  let s = esc(src);
  const codes = [];
  s = s.replace(/(\x60+)([^\x60]+?)\1/g, (_, ticks, body) => {
    codes.push(body);
    return "%%CODE" + (codes.length - 1) + "%%";
  });
  s = s.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  s = s.replace(/(^|[^*\n])\*([^*\n]+)\*(?!\*)/g, "$1<em>$2</em>");
  s = s.replace(/%%CODE(\d+)%%/g, (_, i) => "<code>" + codes[Number(i)] + "</code>");
  return s;
}

/* ---------- 代码高亮：注释 / 字符串 / 关键字 / 数字 ---------- */
const TOKEN_RE = /(\/\/[^\n]*|\/\*[\s\S]*?\*\/)|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\x60(?:\\.|[^\x60\\])*\x60)|\b(const|let|var|function|return|if|else|for|while|do|switch|case|break|continue|class|extends|implements|new|async|await|import|export|from|default|try|catch|finally|throw|typeof|instanceof|delete|void|in|of|this|null|true|false|yield|type|interface|enum|as|readonly|public|private|protected|static|get|set|satisfies|keyof|infer|declare|namespace|abstract)\b|\b(\d+(?:\.\d+)?)\b/g;

function highlight(code) {
  let out = "";
  let last = 0;
  let m;
  TOKEN_RE.lastIndex = 0;
  while ((m = TOKEN_RE.exec(code)) !== null) {
    out += code.slice(last, m.index);
    if (m[1]) out += "<u>" + m[1] + "</u>";
    else if (m[2]) out += "<i>" + m[2] + "</i>";
    else if (m[3]) out += "<b>" + m[3] + "</b>";
    else if (m[4]) out += "<i>" + m[4] + "</i>";
    last = m.index + m[0].length;
  }
  return out + code.slice(last);
}

/* 给首段的第一句（结论句）套上荧光笔：只包住标签外的第一个句号 */
function highlightSentence(html) {
  let depth = 0;
  for (let i = 0; i < html.length; i++) {
    const c = html.charAt(i);
    if (c === "<") depth++;
    else if (c === ">") depth--;
    else if (c === "\u3002" && depth === 0) {
      return '<span class="hl">' + html.slice(0, i + 1) + "</span>" + html.slice(i + 1);
    }
  }
  return html;
}
/* ---------- Markdown -> HTML ---------- */
function mdToHtml(src) {
  const lines = String(src).replace(/\r\n/g, "\n").split("\n");
  const out = [];
  let i = 0;
  let para = [];
  let firstPara = true;

  function flushPara() {
    if (!para.length) return;
    const isFirst = firstPara;
    const cls = isFirst ? ' class="lede"' : "";
    firstPara = false;
    const body = inline(para.join(" "));
    out.push("<p" + cls + ">" + (isFirst ? highlightSentence(body) : body) + "</p>");
    para = [];
  }

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (trimmed.indexOf(FENCE) === 0) {
      flushPara();
      const lang = trimmed.slice(3).trim() || "text";
      const buf = [];
      i++;
      while (i < lines.length && lines[i].trim().indexOf(FENCE) !== 0) { buf.push(lines[i]); i++; }
      i++;
      const code = buf.join("\n");
      out.push(
        '<pre><div class="bar-code"><i></i><i></i><i></i><span>' + esc(lang) + "</span></div>" +
        "<code>" + highlight(esc(code)) + "</code></pre>"
      );
      continue;
    }

    if (trimmed === "") { flushPara(); i++; continue; }

    if (/^(-{3,}|\*{3,})$/.test(trimmed)) { flushPara(); out.push("<hr>"); i++; continue; }

    if (/^#{1,6}\s+/.test(trimmed)) {
      flushPara();
      const lv = trimmed.match(/^#+/)[0].length;
      out.push("<h" + lv + ">" + inline(trimmed.replace(/^#{1,6}\s+/, "")) + "</h" + lv + ">");
      i++; continue;
    }

    if (trimmed.charAt(0) === ">") {
      flushPara();
      const buf = [];
      while (i < lines.length && lines[i].trim().charAt(0) === ">") {
        buf.push(lines[i].trim().replace(/^>\s?/, ""));
        i++;
      }
      out.push("<blockquote><p>" + inline(buf.join(" ")) + "</p></blockquote>");
      continue;
    }

    if (trimmed.charAt(0) === "|" && i + 1 < lines.length && /^\|[\s:|-]+\|$/.test(lines[i + 1].trim())) {
      flushPara();
      const head = trimmed.split("|").slice(1, -1).map((c) => c.trim());
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].trim().charAt(0) === "|") {
        rows.push(lines[i].trim().split("|").slice(1, -1).map((c) => c.trim()));
        i++;
      }
      let t = "<table><thead><tr>";
      head.forEach((h) => { t += "<th>" + inline(h) + "</th>"; });
      t += "</tr></thead><tbody>";
      rows.forEach((r) => {
        t += "<tr>";
        r.forEach((c) => { t += "<td>" + inline(c) + "</td>"; });
        t += "</tr>";
      });
      out.push(t + "</tbody></table>");
      continue;
    }

    if (/^\s*[-*]\s+/.test(line)) {
      flushPara();
      const items = [];
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*[-*]\s+/, ""));
        i++;
      }
      out.push("<ul>" + items.map((t) => "<li>" + inline(t) + "</li>").join("") + "</ul>");
      continue;
    }
    if (/^\s*\d+\.\s+/.test(line)) {
      flushPara();
      const items = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*\d+\.\s+/, ""));
        i++;
      }
      out.push("<ol>" + items.map((t) => "<li>" + inline(t) + "</li>").join("") + "</ol>");
      continue;
    }

    para.push(trimmed);
    i++;
  }
  flushPara();
  return out.join("");
}

/* ---------- 解析章节 ---------- */
const files = readdirSync(BANK).filter((f) => f.endsWith(".md")).sort();
const chapters = [];
const questions = [];

for (const file of files) {
  const raw = readFileSync(join(BANK, file), "utf8").replace(/\r\n/g, "\n");
  const head = raw.match(/^#\s+第\s*(\d{2})\s*章\s*(.+)$/m);
  if (!head) { console.error("跳过（无章标题）：" + file); continue; }
  const chId = head[1];
  const chName = head[2].trim();
  const introMatch = raw.match(/^>\s*(.+)$/m);

  const parts = raw.split(/^###\s+(Q\d{2}-\d{3})\.\s*/m);
  let count = 0;
  for (let k = 1; k < parts.length; k += 2) {
    const id = parts[k];
    const body = parts[k + 1] || "";
    const nl = body.indexOf("\n");
    const title = (nl === -1 ? body : body.slice(0, nl)).trim();

    const pm = body.match(/\*\*考察点\*\*[：:]\s*(.+)/);
    const points = pm ? pm[1].trim() : "";

    const aIdx = body.indexOf("**参考答案**");
    const pIdx = body.indexOf("**面试官追问**", aIdx);
    const answerMd = aIdx === -1 ? "" : body.slice(aIdx + "**参考答案**".length, pIdx === -1 ? body.length : pIdx);
    const probeMd = pIdx === -1 ? "" : body.slice(pIdx + "**面试官追问**".length);

    /* 追问：顶层 bullet = 问题；缩进 bullet = 该问题的要点（与上一条追问一一对应）
       要点统一写成「要点：xxx」，解析时去掉前缀，网页上只显示答案本身。
       解析器在 tools/lib/parse-probes.mjs，tools/test-build-web.mjs 直接对它断言。 */
    const probes = parseProbes(probeMd, inline);

    questions.push({
      id: id,
      chapter: chId,
      title: title,
      points: points,
      pointList: points.split(/[，,、]/).map((s) => s.trim()).filter(Boolean),
      answerHtml: mdToHtml(answerMd),
      probes: probes,
      file: file
    });
    count++;
  }
  chapters.push({ id: chId, no: chId, name: chName, intro: introMatch ? introMatch[1].trim() : "", count: count, file: file });
}

/* ---------- 组装单文件 ---------- */
const data = {
  builtAt: new Date().toISOString().slice(0, 10),
  total: questions.length,
  chapters: chapters,
  questions: questions
};

const tpl = readFileSync(join(WEB, "template.html"), "utf8");
const css = readFileSync(join(WEB, "styles.css"), "utf8");
const js = readFileSync(join(WEB, "app.js"), "utf8");
const core = readFileSync(join(WEB, "core.js"), "utf8");
const favicon = "data:image/svg+xml," + encodeURIComponent(readFileSync(join(WEB, "favicon.svg"), "utf8").trim());

const out = tpl
  .replace("__MCB_STYLES__", () => css)
  .replace("__MCB_CORE__", () => core)
  .replace("__MCB_APP__", () => js)
  .replace("__MCB_DATA__", () => JSON.stringify(data))
  .replace("__FAVICON__", () => favicon);

const leftovers = ["__MCB_STYLES__", "__MCB_CORE__", "__MCB_APP__", "__MCB_DATA__", "__FAVICON__"].filter((p) => out.indexOf(p) >= 0);
if (leftovers.length) {
  for (const p of leftovers) {
    const i = out.indexOf(p);
    console.error("残留 " + p + " @" + i + " :: " + out.slice(Math.max(0, i - 150), i + 150));
  }
  process.exit(1);
}

writeFileSync(join(WEB, "index.html"), out, "utf8");

let codes = 0, tables = 0, lede = 0, probes = 0;
for (const q of questions) {
  codes += (q.answerHtml.match(/<pre>/g) || []).length;
  tables += (q.answerHtml.match(/<table>/g) || []).length;
  if (q.answerHtml.indexOf('class="lede"') >= 0) lede++;
  probes += q.probes.length;
}
console.log("章节 " + chapters.length + " 个，题目 " + questions.length + " 题");
console.log("代码块 " + codes + "，表格 " + tables + "，高亮首句 " + lede);
console.log("输出 " + join(WEB, "index.html") + "（" + Buffer.byteLength(out, "utf8") + " 字节）");
