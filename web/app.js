/* 高级前端面试题库 · 前端应用
   数据由 tools/build-web.mjs 注入到 #bank-data；纯逻辑在同目录 core.js（全局 MCB_CORE）
   阅读位置存在 localStorage，纯离线可用 */
(function () {
  "use strict";

  var C = window.MCB_CORE;
  var DATA = JSON.parse(document.getElementById("bank-data").textContent);
  var CHAPTERS = DATA.chapters;
  var KEY = "fe-interview-bank-v1";

  var state = C.initial();
  var stage = document.getElementById("stage");

  /* ---------- 持久化 ---------- */
  function load() {
    try {
      var raw = localStorage.getItem(KEY);
      if (raw) state = C.normalize(JSON.parse(raw), DATA);
    } catch (e) { /* 忽略损坏的本地记录 */ }
  }
  function save() {
    try { localStorage.setItem(KEY, JSON.stringify(C.persist(state))); }
    catch (e) { /* 隐私模式下写不进去也不影响使用 */ }
  }

  /* ---------- 调度：改状态 → 存 → 画 ---------- */
  /* focus：auto = 有光标行滚到视野中部否则回页首；near = 光标行出视野才滚；top = 回页首；none = 不动 */
  function dispatch(action, focus) {
    state = C.reduce(state, action, DATA);
    save();
    render(focus);
  }

  function render(focus) {
    if (state.view === "toc") {
      stage.innerHTML = C.tocHtml(state, DATA);
      bindToc();
    } else {
      renderQuestion();
    }
    renderChapters();
    applyFocus(focus);
  }

  function applyFocus(focus) {
    var row = stage.querySelector('.toc-row[aria-current="true"]');
    if ((focus === "auto" || focus === "near") && row) {
      row.scrollIntoView({ block: focus === "auto" ? "center" : "nearest" });
      return;
    }
    if (focus === "near" || focus === "none") return;
    window.scrollTo(0, 0);
  }

  /* ---------- 正文页 ---------- */
  function renderQuestion() {
    var list = C.listOf(state, DATA);
    var q = list[state.pos];
    if (!q) {
      state = C.reduce(state, { t: "toc" }, DATA);
      save();
      stage.innerHTML = C.tocHtml(state, DATA);
      bindToc();
      return;
    }
    var nav = C.navState(state, DATA);
    var html = [];
    html.push('<div class="crumb"><span>' + C.esc(q.id) + '</span><span>/</span><span>' + C.esc(C.chapterName(DATA, q.chapter)) + '</span></div>');
    html.push('<div class="tags">' + q.pointList.map(function (p, i) {
      return '<span class="' + (i < 2 ? "hot" : "") + '">' + C.esc(p) + '</span>';
    }).join("") + '</div>');
    html.push('<h1 class="qtext">' + C.esc(q.title) + '</h1>');

    html.push('<div class="actions">');
    html.push('<button class="btn ghost" id="tocBtn">目录</button>');
    html.push('<button class="btn ghost" id="reveal">' + (state.revealed ? "隐藏答案" : "显示答案") + '</button>');
    html.push('<button class="btn ghost" id="copy">复制答案</button>');
    html.push('<span class="spacer"></span>');
    html.push('<button class="btn ghost" id="prev"' + (nav.prevEnabled ? "" : " disabled") + '>← 上一题</button>');
    html.push('<button class="btn ghost" id="next"' + (nav.nextEnabled ? "" : " disabled") + '>' + nav.nextLabel + '</button>');
    html.push('</div>');

    html.push('<div class="answer-wrap' + (state.revealed ? "" : " is-collapsed") + '">');
    html.push('<div class="ans-head"><span>参考答案</span><span class="ans-tip">先出声答 3 分钟，再往下对照</span></div>');
    html.push('<div class="answer">' + q.answerHtml + '</div>');
    if (q.probes && q.probes.length) {
      html.push('<div class="probe"><h5>面试官追问</h5>' + C.probeHtml(q.probes) + "</div>");
    }
    html.push('</div>');

    stage.innerHTML = html.join("");
    bindStage(q);
  }

  function on(id, fn) {
    var el = document.getElementById(id);
    if (el) el.onclick = fn;
  }

  /* 追问要点：点「看要点」展开 / 收起（要点默认收起，不占首屏） */
  function bindProbes() {
    Array.prototype.forEach.call(stage.querySelectorAll(".probe-q"), function (btn) {
      btn.onclick = function () {
        var ans = btn.parentNode.querySelector(".probe-a");
        if (!ans) return;
        var open = btn.getAttribute("aria-expanded") === "true";
        btn.setAttribute("aria-expanded", open ? "false" : "true");
        ans.hidden = open;
        var tg = btn.querySelector(".probe-toggle");
        if (tg) tg.textContent = open ? "看要点" : "收起要点";
      };
    });
  }

  function bindStage(q) {
    on("tocBtn", function () { dispatch({ t: "toc" }, "auto"); });
    on("reveal", function () { dispatch({ t: "reveal" }, "none"); });
    on("copy", function () {
      var btn = this;
      var d = document.createElement("div");
      d.innerHTML = q.answerHtml;
      var txt = q.title + "\n\n" + (d.textContent || "");
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(txt).then(function () { flash(btn, "已复制"); }, function () { flash(btn, "复制失败"); });
      } else {
        flash(btn, "复制失败");
      }
    });
    on("prev", function () { dispatch({ t: "step", d: -1 }, "top"); });
    on("next", function () { dispatch({ t: "step", d: 1 }, "top"); });
    bindProbes();
  }

  function flash(btn, msg) {
    var old = btn.textContent;
    btn.textContent = msg;
    setTimeout(function () { btn.textContent = old; }, 1200);
  }

  /* ---------- 目录页 ---------- */
  function bindToc() {
    Array.prototype.forEach.call(stage.querySelectorAll(".toc-row"), function (b) {
      b.onclick = function () { dispatch({ t: "open", id: b.getAttribute("data-id") }, "top"); };
    });
  }

  /* ---------- 左栏 ---------- */
  function renderChapters() {
    var box = document.getElementById("chapters");
    var html = ['<button class="chap" data-ch="all" aria-pressed="' + (state.chapter === "all") + '">' +
      '<span class="row"><span class="no">ALL</span><span class="nm">全部章节</span></span></button>'];
    CHAPTERS.forEach(function (c) {
      html.push('<button class="chap" data-ch="' + C.esc(c.id) + '" aria-pressed="' + (state.chapter === c.id) + '">' +
        '<span class="row"><span class="no">' + C.esc(c.no) + '</span><span class="nm">' + C.esc(c.name) + '</span></span></button>');
    });
    box.innerHTML = html.join("");
    Array.prototype.forEach.call(box.querySelectorAll(".chap"), function (b) {
      b.onclick = function () {
        document.body.classList.remove("rail-open"); /* 窄屏：选完章就收起抽屉 */
        dispatch({ t: "chapter", id: b.getAttribute("data-ch") }, "auto");
      };
    });
  }

  /* ---------- 键盘 ---------- */
  document.addEventListener("keydown", function (e) {
    var tag = (e.target && e.target.tagName) || "";
    if (tag === "INPUT" || tag === "TEXTAREA") return;
    if (e.ctrlKey || e.metaKey || e.altKey) return; /* 带修饰键的组合（Alt+← 浏览器后退、Ctrl+K 等）不拦截 */
    var k = e.key;
    /* 焦点在按钮上（目录行 / 左栏章节 / 操作区）时，Enter 与空格交给浏览器激活该按钮，避免双触发或抢走按键 */
    if (tag === "BUTTON" && (k === "Enter" || k === " ")) return;
    if (k === "Escape") {
      e.preventDefault();
      if (state.view === "q") dispatch({ t: "toc" }, "auto");
      return;
    }
    if (k === " ") {
      if (state.view === "q") { e.preventDefault(); dispatch({ t: "reveal" }, "none"); }
      return;
    }
    if (k === "ArrowRight") { e.preventDefault(); dispatch({ t: "step", d: 1 }, "top"); return; }
    if (k === "ArrowLeft") {
      e.preventDefault();
      if (state.view === "q") dispatch({ t: "step", d: -1 }, "top");
      return;
    }
    if ((k === "ArrowDown" || k === "ArrowUp") && state.view === "toc") {
      e.preventDefault();
      dispatch({ t: "cursor", d: k === "ArrowDown" ? 1 : -1 }, "near");
      return;
    }
    if (k === "Enter") {
      if (state.view === "toc") { e.preventDefault(); dispatch({ t: "enter" }, "top"); }
      return;
    }
    if (k === "k" || k === "K") {
      var cp = document.getElementById("copy");
      if (cp) cp.click();
    }
  });

  /* ---------- 启动 ---------- */
  document.getElementById("railToggle").onclick = function () {
    document.body.classList.toggle("rail-open");
  };
  document.getElementById("brandCount").textContent = C.brandText(DATA);
  /* 顶栏实际高度 → CSS 变量，供吸顶偏移（.rail / .toc-h）使用，字体与断点差异都由实测兜住 */
  function syncTopH() {
    var top = document.querySelector(".top");
    if (top) document.documentElement.style.setProperty("--top-h", top.offsetHeight + "px");
  }
  window.addEventListener("resize", syncTopH);
  syncTopH();

  load();
  render("auto");
})();
