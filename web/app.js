/* 高级前端面试题库 · 前端应用
   数据由 tools/build-web.mjs 注入到 #bank-data
   进度存在 localStorage，纯离线可用 */
(function () {
  "use strict";

  var DATA = JSON.parse(document.getElementById("bank-data").textContent);
  var CHAPTERS = DATA.chapters;
  var ALL = DATA.questions;
  var KEY = "fe-interview-bank-v1";

  var state = {
    mode: "seq",
    chapter: "all",
    query: "",
    order: null,
    pos: 0,
    revealed: true,
    seen: {},
    mastered: {}
  };

  var stage = document.getElementById("stage");
  var railEl = document.getElementById("rail");
  var input = document.getElementById("q");
  var qcount = document.getElementById("qcount");
  var plainCache = {};

  /* ---------- 工具 ---------- */
  function esc(s) {
    return String(s)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }
  function plainOf(q) {
    if (!plainCache[q.id]) {
      var d = document.createElement("div");
      d.innerHTML = q.answerHtml;
      plainCache[q.id] = (d.textContent || "") + " " + q.title + " " + q.points;
    }
    return plainCache[q.id];
  }
  function load() {
    try {
      var raw = localStorage.getItem(KEY);
      if (!raw) return;
      var o = JSON.parse(raw);
      state.seen = o.seen || {};
      state.mastered = o.mastered || {};
      state.chapter = o.chapter || "all";
      state.mode = o.mode || "seq";
      state.query = o.query || "";
      state.pos = o.pos || 0;
    } catch (e) { /* 忽略损坏的本地记录 */ }
  }
  function save() {
    try {
      localStorage.setItem(KEY, JSON.stringify({
        seen: state.seen, mastered: state.mastered,
        chapter: state.chapter, mode: state.mode,
        query: state.query, pos: state.pos
      }));
    } catch (e) { /* 隐私模式下写不进去也不影响使用 */ }
  }

  /* ---------- 列表 ---------- */
  function matches(q, kw) {
    if (!kw) return true;
    return plainOf(q).toLowerCase().indexOf(kw) >= 0;
  }
  function listOf() {
    var kw = state.query.trim().toLowerCase();
    var out = ALL.filter(function (q) {
      if (state.chapter !== "all" && q.chapter !== state.chapter) return false;
      if (state.mode === "weak" && state.mastered[q.id]) return false;
      return matches(q, kw);
    });
    if (state.mode === "random") {
      out = out.slice();
      for (var i = out.length - 1; i > 0; i--) {
        var j = Math.floor(Math.random() * (i + 1));
        var t = out[i]; out[i] = out[j]; out[j] = t;
      }
    }
    return out;
  }

  /* ---------- 渲染 ---------- */
  function current() {
    var list = listOf();
    if (!list.length) return null;
    if (state.pos >= list.length) state.pos = list.length - 1;
    if (state.pos < 0) state.pos = 0;
    return list[state.pos];
  }

  function chapterName(id) {
    for (var i = 0; i < CHAPTERS.length; i++) if (CHAPTERS[i].id === id) return CHAPTERS[i].name;
    return "";
  }

  function render() {
    var list = listOf();
    qcount.textContent = state.query.trim() ? (list.length + "/" + ALL.length) : (list.length + " 题");

    if (!list.length) {
      stage.innerHTML =
        '<div class="empty"><h3>没有匹配的题目</h3><p>' +
        (state.mode === "weak" ? "「未掌握」模式下，已掌握的题目被过滤掉了。<br>" : "") +
        '换个关键词，或点顶栏「顺序」切回全部题目。</p></div>';
      renderChapters(); renderStats();
      return;
    }

    var q = current();
    var isMastered = !!state.mastered[q.id];
    var isSeen = !!state.seen[q.id];

    var html = [];
    html.push('<div class="crumb"><span>' + esc(q.id) + '</span><span>/</span><span>' + esc(chapterName(q.chapter)) + '</span></div>');

    var tags = q.pointList.map(function (p, i) {
      return '<span class="' + (i < 2 ? "hot" : "") + '">' + esc(p) + '</span>';
    }).join("");
    html.push('<div class="tags">' + tags + '</div>');

    html.push('<h1 class="qtext">' + esc(q.title) + '</h1>');

    html.push('<div class="actions">');
    html.push('<button class="btn ghost" id="reveal">' + (state.revealed ? "隐藏答案" : "显示答案") + '</button>');
    html.push('<button class="btn' + (isMastered ? " ghost on good" : " primary") + '" id="mark">' + (isMastered ? "已掌握" : "标记未掌握") + '</button>');
    html.push('<button class="btn ghost" id="copy">复制答案</button>');
    html.push('<span class="spacer"></span>');
    html.push('<button class="btn ghost" id="prev"' + (state.pos <= 0 ? " disabled" : "") + '>← 上一题</button>');
    html.push('<button class="btn ghost" id="next"' + (state.pos >= list.length - 1 ? " disabled" : "") + '>下一题 →</button>');
    html.push('</div>');

    html.push('<div class="answer-wrap' + (state.revealed ? "" : " is-collapsed") + '">');
    html.push('<div class="ans-head"><span>参考答案</span><span class="ans-tip">先出声答 3 分钟，再往下对照</span></div>');
    html.push('<div class="answer">' + q.answerHtml + '</div>');
    if (q.probes && q.probes.length) {
      html.push('<div class="probe"><h5>面试官追问</h5><ol>');
      q.probes.forEach(function (p, i) {
        html.push('<li style="animation-delay:' + (60 + i * 70) + 'ms">' + p + '</li>');
      });
      html.push('</ol></div>');
    }
    html.push('</div>');

    stage.innerHTML = html.join("");
    bindStage(q, list);
    renderChapters();
    renderStats();
  }

  function bindStage(q, list) {
    var reveal = document.getElementById("reveal");
    if (reveal) reveal.onclick = function () {
      state.revealed = !state.revealed;
      state.seen[q.id] = 1;
      save(); render();
    };
    var mark = document.getElementById("mark");
    if (mark) mark.onclick = function () {
      if (state.mastered[q.id]) delete state.mastered[q.id];
      else state.mastered[q.id] = 1;
      state.seen[q.id] = 1;
      save(); render();
    };
    var cp = document.getElementById("copy");
    if (cp) cp.onclick = function () {
      var d = document.createElement("div");
      d.innerHTML = q.answerHtml;
      var txt = q.title + "\n\n" + (d.textContent || "");
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(txt).then(function () { flash(cp, "已复制"); }, function () { flash(cp, "复制失败"); });
      } else {
        flash(cp, "复制失败");
      }
    };
    var prev = document.getElementById("prev");
    if (prev) prev.onclick = function () { goto(state.pos - 1, list); };
    var next = document.getElementById("next");
    if (next) next.onclick = function () { goto(state.pos + 1, list); };
  }

  function flash(btn, msg) {
    var old = btn.textContent;
    btn.textContent = msg;
    setTimeout(function () { btn.textContent = old; }, 1200);
  }

  function goto(i, list) {
    var l = list || listOf();
    if (!l.length) return;
    state.pos = Math.max(0, Math.min(i, l.length - 1));
    
    save(); render();
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function renderChapters() {
    var box = document.getElementById("chapters");
    var html = [];
    html.push('<button class="chap" data-ch="all" aria-pressed="' + (state.chapter === "all") + '"><span class="row"><span class="no">ALL</span><span class="nm">全部章节</span><span class="mini"></span></span><span class="track"><i style="width:' + pctAll() + '%"></i></span></button>');
    CHAPTERS.forEach(function (c) {
      var done = 0, tot = 0;
      ALL.forEach(function (q) {
        if (q.chapter !== c.id) return;
        tot++;
        if (state.mastered[q.id]) done++;
      });
      var p = tot ? Math.round(done / tot * 100) : 0;
      var dots = "";
      for (var i = 0; i < 5; i++) {
        var k = Math.round(p / 100 * 5);
        dots += '<i class="' + (i < k ? "on" : "") + '"></i>';
      }
      html.push('<button class="chap" data-ch="' + c.id + '" aria-pressed="' + (state.chapter === c.id) + '">' +
        '<span class="row"><span class="no">' + esc(c.no) + '</span><span class="nm">' + esc(c.name) + '</span>' +
        '<span class="mini">' + dots + '</span></span>' +
        '<span class="track"><i style="width:' + p + '%"></i></span></button>');
    });
    box.innerHTML = html.join("");
    Array.prototype.forEach.call(box.querySelectorAll(".chap"), function (b) {
      b.onclick = function () {
        state.chapter = b.getAttribute("data-ch");
        state.pos = 0; 
        save(); render();
      };
    });
  }

  function pctAll() {
    var m = 0, s = 0;
    ALL.forEach(function (q) {
      if (state.mastered[q.id]) m++;
      else if (state.seen[q.id]) s++;
    });
    return Math.round(m / ALL.length * 100);
  }

  function renderStats() {
    var m = 0, s = 0;
    ALL.forEach(function (q) {
      if (state.mastered[q.id]) m++;
      else if (state.seen[q.id]) s++;
    });
    var r = ALL.length - m - s;
    document.getElementById("bm").style.width = (m / ALL.length * 100) + "%";
    document.getElementById("bd").style.width = (s / ALL.length * 100) + "%";
    document.getElementById("br").style.width = (r / ALL.length * 100) + "%";
    document.getElementById("nums").innerHTML = "已掌握 <b>" + m + "</b> · 已看 " + s + " / " + ALL.length;
    Array.prototype.forEach.call(document.querySelectorAll(".modes button"), function (b) {
      b.setAttribute("aria-pressed", String(b.getAttribute("data-mode") === state.mode));
    });
  }

  /* ---------- 事件 ---------- */
  Array.prototype.forEach.call(document.querySelectorAll(".modes button"), function (b) {
    b.onclick = function () {
      state.mode = b.getAttribute("data-mode");
      state.pos = 0; 
      save(); render();
    };
  });

  var t = null;
  input.oninput = function () {
    clearTimeout(t);
    t = setTimeout(function () {
      state.query = input.value;
      state.pos = 0; 
      save(); render();
    }, 160);
  };

  document.getElementById("railToggle").onclick = function () {
    document.body.classList.toggle("rail-open");
  };

  document.addEventListener("keydown", function (e) {
    var tag = (e.target && e.target.tagName) || "";
    if (tag === "INPUT" || tag === "TEXTAREA") {
      if (e.key === "Escape") { input.value = ""; state.query = ""; state.pos = 0; save(); render(); input.blur(); }
      return;
    }
    var q = current();
    var list = listOf();
    if (e.key === "/") { e.preventDefault(); input.focus(); input.select(); return; }
    if (e.key === " ") {
      e.preventDefault();
      if (q) { state.revealed = !state.revealed; state.seen[q.id] = 1; save(); render(); }
      return;
    }
    if (e.key === "ArrowLeft") { e.preventDefault(); goto(state.pos - 1, list); return; }
    if (e.key === "ArrowRight") { e.preventDefault(); goto(state.pos + 1, list); return; }
    if (e.key === "r" || e.key === "R") {
      state.mode = "random"; state.pos = 0;  save(); render(); return;
    }
    if (e.key === "m" || e.key === "M") {
      if (!q) return;
      if (state.mastered[q.id]) delete state.mastered[q.id]; else state.mastered[q.id] = 1;
      state.seen[q.id] = 1; save(); render(); return;
    }
    if (e.key === "k" || e.key === "K") {
      var cp = document.getElementById("copy");
      if (cp) cp.click();
    }
  });

  /* ---------- 启动 ---------- */
  load();
  input.value = state.query;
  render();
})();
