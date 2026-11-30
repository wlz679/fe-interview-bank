# 第 13 章 CSS 与样式工程

> 本章共 22 题，覆盖：CSS 动画与合成层（transition / animation / transform / View Transitions）、格式化上下文与层叠优先级（@layer、选择器权重、继承）、盒模型与布局选型（Flex、Grid、两栏三栏、居中）、现代 CSS 能力（容器查询、逻辑属性、原生嵌套、:has()）、渲染性能（回流重绘、contain、content-visibility）、像素与单位体系（CSS 像素、DPR、em/rem/vh/dvh）、文本溢出与纯 CSS 图形、视差滚动、样式作用域隔离（Shadow DOM、CSS Modules）、滚动驱动动画。建议投入 7 小时，其中现代 CSS 与性能两节建议实际动手验证，不要停留在背结论。

---

### Q13-001. CSS 动画有哪些实现方式？transition、transform、animation 各自适合什么场景？

**考察点**：transition 与 animation 的边界，transform 与合成层，View Transitions，prefers-reduced-motion，will-change 的代价

**参考答案**

先给结论：CSS 动画只有两种驱动方式——由「状态变化」驱动的 transition，和由「时间」驱动的 animation；transform 不是第三种动画类型，而是「应该优先被动画的属性」。选型判据是：hover、展开、勾选这类一次性状态切换用 transition；循环、分段、多阶段或需要精确编排的用 animation；跨页面或跨元素的整体转场用 View Transitions，否则就得自己手写 FLIP。

transition 的前提是「存在一个状态变化」，浏览器才能在两个关键帧之间插值。所以它天然适合 :hover、:focus、:checked、.is-open 这类切换，但如果要让 display 从 none 变到 block 这种离散属性参与过渡就必须配合 transition-behavior: allow-discrete，否则 display 是瞬间跳变的。常见误解是用 transition 做循环动画：transition 只在状态变化时触发一次，要循环就得反复切 class，成本高且节流不可控。

animation 走的是一条独立的时间轴，由 @keyframes 定义多个关键帧，支持 delay、iteration-count、fill-mode、direction、composition，还支持 animation-timeline 把时间轴换成滚动进度。凡是 transition 做不到的——多段关键帧、循环、错峰 stagger、精确到帧的编排——都应该用 animation。代价是 animation 不响应用户意图：进度条走完没法被手势打断，需要拿到 Animation 对象才能 pause / reverse / 调整 playbackRate，这时就要用 Web Animations API。

transform 是性能上的关键。渲染流水线分样式计算、布局、绘制、合成四步，只有 transform 和 opacity 能在合成阶段完成，不触发布局与重绘。left / top / width / height 会触发重排，移动一个元素可能引发整页布局重算。所以动画一律优先 transform: translate / scale / rotate，其次 clip-path（绘制成本低），最后才退到背景色（重绘）。代价要说清：transform 会创建新的层叠上下文和包含块，元素内部的 position: fixed 会突然相对它定位，z-index 关系也会变。will-change: transform 能提前提升合成层，但滥用会造出大量图层，显存暴涨，低端机反而更卡；正确做法是动画开始时加、结束时移除，绝不要在全局样式里写。

View Transitions 是页面级转场的新答案，它替代的是「自己写 FLIP：测量位置、克隆节点、用 transform 补间」。代价是过渡期间页面被拍成静态位图，元素不可交互、状态不实时更新，view-transition-name 必须全局唯一，fixed 元素与滚动位置要单独处理，深色模式与各浏览器实现细节也要逐个核对。它的正确用途是页面或大块区域切换，而不是高频交互动画。

最后是可访问性这一关。任何自动播放的循环动画都要用 @media (prefers-reduced-motion: reduce) 降级，把位移动画换成透明度过渡或直接停掉。设计里把动效当核心体验时，也应该给用户一个总开关，而不是只依赖系统偏好。

```css
/* 状态切换：交给 transition */
.card {
  transition: transform .25s cubic-bezier(.2, .8, .2, 1), box-shadow .25s;
}
.card:hover { transform: translateY(-2px); }

/* 循环与多段：交给 animation，且只动 transform */
@keyframes pulse {
  0%, 100% { transform: scale(1); }
  50%      { transform: scale(1.04); }
}
.badge { animation: pulse 2.4s ease-in-out infinite; }

/* 尊重系统的减少动态效果偏好 */
@media (prefers-reduced-motion: reduce) {
  .card, .badge { animation: none; transition: none; }
}
```

**面试官追问**
- 你说 transform 不会触发布局，那为什么在它上面写 transition 有时还是会掉帧？
  - 要点：transform 只保证自身不触发布局，掉帧常来自别处——被动画的元素若带大面积模糊、阴影或 backdrop-filter，合成器仍要整块重绘；叠加层过多、显存吃紧也会让合成排队。
- 一个按钮要同时做「hover 位移」和「点击后转圈 loading」，你怎么组织 transition 与 animation 才不会互相打断？
  - 要点：把两类效果分到不同元素上，位移交给外层容器的 transition，转圈 spinner 用内层独立元素的 animation；同一元素上不要让 transition 与 animation 同时作用同一属性，否则动画结束回落起始值会跳变。
- View Transitions 在过渡期间元素不可交互，这个限制对路由切换意味着什么？
  - 要点：过渡期间页面被拍成静态位图、元素不可交互，这段窗口内的用户输入不会被处理；所以路由切换的状态更新要放在动画之外，别把必须立刻响应的关键交互压在过渡里。

---

### Q13-002. 什么是 BFC（块级格式化上下文）？哪些属性会创建 BFC？它能解决什么问题、不能解决什么？

**考察点**：BFC 的创建条件，与层叠上下文的区别，清除浮动，外边距折叠，overflow 隐藏的副作用

**参考答案**

先给结论：BFC 是 CSS 里最容易被滥用也最容易被误解的概念，它的核心作用是「让一个元素成为独立的排版沙盒」，典型用途是包住浮动、阻断外边距折叠、让并排的块级盒子互不干扰。它不改变层叠顺序，也不等于层叠上下文——这是最常见的混淆点。

创建 BFC 的条件大致分四类。一是浮动：float 不为 none。二是绝对定位：position 为 absolute 或 fixed。三是 display 为 inline-block、table-cell、table-caption 或 flow-root 的元素。四是 overflow 不是 visible 且不是 clip，即 hidden / auto / scroll 会创建，clip 不会。此外 contain: layout / paint / strict / content 会建立独立格式化上下文，多栏容器（出现列）也算。还要补一句：flex 容器的子项与 grid 容器的子项各自在独立格式化上下文里排版，它们的外边距不会与父容器折叠。

用途上主要有三个。第一是清除浮动：父元素不设高度时浮动子元素会溢出父级，传统解法是父级 overflow: hidden 或塞一个 clearfix 空元素，现代写法是 display: flow-root，语义明确且无副作用。第二是阻断外边距折叠：相邻块级元素的 margin 会合并成一个，父与首个子元素的 margin 也会合并，做卡片间距时经常出意外，给需要隔离的容器加 flow-root 就能隔断。第三是让并排的两块互不重叠，早期用 float 加 BFC 实现两栏——这种写法今天应该换成 Flex 或 Grid。

不能解决什么同样重要。BFC 管不了 z-index 和层叠顺序，那是层叠上下文的职责；反过来 transform、filter、opacity 小于 1、position: relative 配合 z-index 只创建层叠上下文和包含块，并不创建 BFC，它们内部的外边距依然会折叠。BFC 也解决不了「父级应该多高」这个根本问题——BFC 根的高度仍然由内容决定，正因为浮动是唯一一种不计入父级高度的形态，给父级加 BFC 反而让父级把浮动包住了。

工程上的坑集中在 overflow: hidden 上。它确实创建 BFC，但副作用是父元素变成了滚动容器：内部的 position: fixed 元素不会被裁剪（除非祖先有 transform 或 filter 建立包含块）；position: sticky 会因为该容器不能被用户滚动而失效；overflow: auto 还会多出滚动条并影响移动端 100vh 的计算。能用 display: flow-root 的场合就别用 overflow: hidden，这是现在做 CSS 评审最值得卡的一条。

```css
/* 现代清浮动 + 阻断外边距折叠：不产生滚动容器 */
.card-list {
  display: flow-root;
  /* 需要圆角裁剪时才用 clip，它不创建 BFC */
  overflow: clip;
  overflow-clip-margin: 8px;
}
```

**面试官追问**
- overflow: clip 和 overflow: hidden 的实际差别有哪些？它为什么不创建 BFC？
  - 要点：clip 只裁剪绘制、不建立滚动容器，因此不产生滚动条，配合 overflow-clip-margin 还能留出裁剪余量，sticky 也不会失效；hidden 既裁剪又创建滚动容器因而创建 BFC，会连带影响 sticky 与移动端 100vh。
- 父子元素的外边距折叠在什么情况下不会发生？
  - 要点：父元素建立 BFC（display: flow-root、overflow: hidden、浮动、绝对定位等）时父子外边距不再折叠；父元素有 border、padding 或 inline 内容阻断分隔时也不折叠，flex 与 grid 容器的子项也不与父级折叠。
- 一个元素既是 flex 子项又在内部创建了 BFC，它内部子元素的外边距会折叠吗？
  - 要点：会。它作为 flex 子项只阻止自己与外部父容器外边距折叠，但它自己建立的 BFC 只是隔断内部与它之外的合并，内部兄弟之间、以及内部子元素与它之间的折叠照旧发生。

---

### Q13-003. 标准盒模型和 IE 盒模型有什么区别？box-sizing 该怎么设才对？

**考察点**：content-box 与 border-box，外边距是否计入，box-sizing 继承，全局重置的副作用，min-width: 0

**参考答案**

先给结论：现代项目应该统一用 border-box，并且用 :where() 降低全局重置的优先级；box-sizing 的默认值保持 content-box 是浏览器行为，不要改浏览器，改的是我们自己的代码。

标准盒模型是 content-box：width 只计算内容区，padding 和 border 加在宽度之外；IE 在 Quirks 模式下用的是 border-box，width 含 padding 和 border。现代浏览器一律是 content-box，所以同一段 CSS 在 Quirks 模式的老 IE 里宽度完全不同，这就是历史上大量「只在 IE 里错位」的根源。今天 IE 已经退出支持，这条历史值得知道，但不值得为它写代码。

推荐 border-box 的理由很实际：写 width: 100% 时不必再手工为 padding 做减法，content-box 下 width: 100% 加 padding 必然溢出父容器；组件的宽度语义变成「这个组件整体占多宽」，跟设计稿对得上，响应式里也更容易推理。

代价有三条。第一，border-box 不包含 margin，margin 永远额外加在外面，「盒子宽度」和「占位宽度」是两件事。第二，全局重置会影响第三方组件库：不少库内部假设自己是 content-box（例如某些表格宽度计算、进度条内层偏移），统一改成 border-box 后可能出现几像素错位，升级库时更明显。所以稳妥做法是全局重置改成 border-box，但用 :where(*) 之类把优先级压到最低，组件自身样式不受影响。第三，border-box 让 height 的依赖链更长：height: 100% 在 content-box 下是「内容区满高」，在 border-box 下是「外框满高」，同一个组件换盒子模型后高度对不上是常见事故。

有个容易被忽略的联动：Flex 与 Grid 子项的默认 min-width / min-height 是 auto，意味着子项至少要被内容的 min-content 尺寸撑住，这时父级即便 overflow: hidden 也可能看着「没裁剪」。要真正裁剪，得在子项上写 min-width: 0 配合 overflow: hidden。

顺便说一个被替代的旧写法：过去用 padding-top: 56.25% 加 height: 0 做 16:9 占位，现在直接 aspect-ratio: 16 / 9，既不依赖父级宽度，也不会被父级 padding 影响自身高度，还能和 object-fit 配合做图片占位。

```css
/* 全局重置：压低优先级，别压过组件库自身的样式 */
*, *::before, *::after { box-sizing: border-box; }

/* 明确需要 content-box 的场景：宽度按内容计算而非占位计算 */
.table { box-sizing: content-box; }

/* Flex / Grid 子项必须允许收缩，否则长英文会撑破容器 */
.flex-item { min-width: 0; overflow: hidden; text-overflow: ellipsis; }
```

**面试官追问**
- 某个第三方组件接入后整体宽度多出几个像素，你会怎么定位是 box-sizing 还是 padding 的问题？
  - 要点：先用 DevTools 看盒模型，若 box-sizing 是 content-box，多出的宽度正好等于 padding 加 border；再检查全局重置是否用 :where(*) 压低了优先级，避免它覆盖组件库自身的盒子模型假设。
- 为什么 height: 100% 在很多布局里会失效，该怎么排查？
  - 要点：百分比高度必须有高度确定的父级作参照，父级若是 height: auto 由内容撑开就没有可解析的基准，子元素高度会退化为 auto；排查时逐级向上找第一个高度确定的祖先，必要时改用 flex 或 grid 让子项拉伸。
- aspect-ratio 相比 padding-top 百分比占位，除了少写一行还带来哪些行为差异？
  - 要点：aspect-ratio 由元素自身宽高比决定，不依赖父级 padding，也不会被父级 padding 挤占尺寸；它还能与 object-fit 配合控制图片在框内的填充方式，而 padding-top 方案撑出的只是空盒子，图片得自己再处理。

---

### Q13-004. 元素水平垂直居中有哪些方法？元素宽高不确定时怎么办？

**考察点**：absolute + transform，flex margin auto，grid place-items，溢出裁切问题，inset 简写

**参考答案**

先给结论：现代首选两条路——需要「父级剩余空间内居中」用 flex 或 grid 配合 margin: auto，需要「相对定位祖先居中」用 position: absolute 加 left: 50% / top: 50% 加 transform: translate(-50%, -50%)。前者对不定宽高天然友好，后者是唯一能同时兼容不定尺寸和「相对某个祖先」的场景。

逐个说清。方案一是绝对定位加负 margin：需要已知尺寸，left: 50% top: 50% 再 margin-left: -宽度/2。宽高不定时直接失效，所以现在几乎不用，被 transform 版取代。方案二是绝对定位加 transform：left: 50% top: 50% translate(-50%, -50%)，尺寸可以任意，但 transform 不参与布局，元素在文档流里仍占原来的位置，父级高度不会因此变化；transform 还会创建层叠上下文和包含块，元素内部的 position: fixed 会相对它定位。方案三是 flex：父级 display: flex 加 justify-content: center、align-items: center。方案四是 grid：父级 display: grid 加 place-items: center，或者 grid-template-columns: 1fr 与 justify-items: center。

尺寸不定时怎么选：flex 与 grid 都不需要知道子元素尺寸，这是它们相对绝对定位方案的核心优势；绝对定位加 transform 也不需要知道尺寸，只是要确认定位基准是想要的祖先。

真正的坑有三个。第一个是溢出裁切：内容超出容器时，flex 与 grid 的居中都会把两端顶出容器外，上半部分和左侧被裁掉。解法有两种——给子元素加 margin: auto 而不是用 align-items / justify-items 居中（auto 外边距会在空间不足时退化为 0，从而不裁切），或者使用 safe 关键字（如 justify-content: safe center）。按规范，flex 容器的溢出对齐默认是 safe，grid 容器默认是 unsafe，所以同样写居中，两者的溢出行为可能不同，跨端业务必须实测。第二个坑是 fixed 定位的居中：如果祖先有 transform 或 filter，position: fixed 会相对该祖先而不是视口，于是「全屏居中」的弹层会偏。第三个坑是 transform 方案不影响父级高度，父级不会因为居中而撑开，页面结构可能塌陷。

补充一个现代写法：top: 0; left: 0; right: 0; bottom: 0; margin: auto 配合 position: fixed，可以不用 transform 就让元素在视口内居中，尺寸仍然可以不确定，而且不会创建层叠上下文。老浏览器需要把 inset 展开成四个方向。判断标准是：弹层居中优先 grid 加 place-items 加 margin auto 的组合，页面内小元素居中用 flex，只有需要相对任意祖先定位时才用 absolute 加 transform。

```css
/* 视口居中弹层：不依赖 transform，不创建层叠上下文 */
.modal {
  position: fixed;
  inset: 0;
  display: grid;
  place-items: center;
}
.modal__panel { max-width: 560px; width: min(92vw, 560px); }

/* 相对祖先居中且尺寸未知 */
.avatar-wrap {
  position: relative;
  width: 48px;
  height: 48px;
}
.avatar-wrap > img {
  position: absolute;
  left: 50%;
  top: 50%;
  transform: translate(-50%, -50%);
}
```

**面试官追问**
- 内容比容器还大时，你的居中方案会怎么表现？怎么避免两端被裁掉？
  - 要点：flex 与 grid 的居中会把内容两端顶出容器，grid 默认是 unsafe 对齐而 flex 默认是 safe；给子元素加 margin: auto 而不是用 align-items 或 justify-items 居中，空间不足时 auto 外边距退化为 0，从而不裁切。
- position: fixed 的弹层在某个祖先加了 transform 后出现了偏移，你怎么排查？
  - 要点：transform（以及 filter、perspective 等）会给祖先建立包含块，fixed 元素随即相对该祖先而非视口定位；逐层向上找出第一个带这些属性的祖先，改造是去掉该祖先的 transform，或改用绝对定位加 transform 的居中方案。
- 行内文本的垂直居中和块级元素的垂直居中，机制上有什么不同？
  - 要点：行内文本靠 vertical-align 与行盒基线对齐，行高由 line-height 撑开，没有独立的居中盒子；块级元素的垂直居中靠布局模型完成，即 flex 或 grid 的 align-items，以及 absolute 配 transform 等方式。

---

### Q13-005. 两栏布局怎么实现？三栏布局中间自适应怎么做？有哪些方案、各自代价？

**考察点**：Grid 轨道与 1fr 语义，Flex 的 flex-grow，minmax(0, 1fr)，float 淘汰原因，auto-fit 响应式网格

**参考答案**

先给结论：今天做两栏、三栏优先 Grid，因为它把「列宽规则」集中在一处声明，中间自适应写 minmax(0, 1fr)；Flex 适合一维排列，列宽分散在子项上，容易在细节处失控。float 方案已经应该从新代码里彻底移除。

Grid 的核心是轨道（track）模型。grid-template-columns 定义列轨道尺寸，三栏布局就是 240px minmax(0, 1fr) 240px。这里有个必须记住的细节：裸写 1fr 实际等价于 minmax(auto, 1fr)，auto 那一侧的最小值是内容的 min-content 尺寸，所以一段很长的 URL 或超长英文会把中间列撑破，整页出现横向滚动。写成 minmax(0, 1fr) 才会把下限压到 0，让中间列老实收缩。两栏同理写作 minmax(0, 1fr) 320px。

Flex 的做法是给中间项写 flex: 1 1 0 与 min-width: 0。flex 简写里的 flex-basis 决定初始主轴尺寸，flex-grow 分配剩余空间，flex-shrink 在溢出时按「收缩因子 × 基准尺寸」加权回收。flex: 1 等价于 1 1 0%，而不是很多人以为的 1 1 auto——这正是三栏里中间列能等分的原因。代价是 Flex 的列宽规则散落在每个子项上，两侧要写 flex: 0 0 240px，中间写 flex: 1 1 0，四栏就开始难维护；而且 Flex 没有跨列能力，想让某个元素横跨两列只能换 Grid。

第三个方案是 float 加 BFC，属于历史包袱：靠 float 让左块脱离文档流、右块用 BFC 避开它。问题是顺序敏感（源码顺序必须先左后右）、无法做等高列、垂直对齐无从谈起、clear 处理麻烦，现在没有任何理由再用。

Grid 还有两个值得掌握的能力。一是 grid-template-areas 命名区域：直接写出 "header header" / "sidebar main" 这种 ASCII 布局，再用 grid-area 引用，可读性远好于数字行列，改布局时只改模板不改子项，媒体查询里换模板就能整体改版。二是 repeat(auto-fit, minmax(240px, 1fr)) 做卡片墙：auto-fill 会保留空轨道（只有一张卡时卡片不会撑满），auto-fit 会折叠空轨道（一张卡时占满整行），这个差别在实际页面上非常直观。

选型判据：整体页面骨架、行列都要对齐、需要跨列跨行，用 Grid；一维的按钮组、卡片头尾、工具栏，用 Flex；两者都不该用的场景是「按内容自动分列的瀑布流」——Grid 的等高轨道做不出瀑布流，那是需要 masonry 的场景，要么用 CSS columns（会打乱阅读顺序），要么接受用 Grid 加 JS 排序。

```css
/* 三栏骨架：中间自适应且不会被内容撑破 */
.layout {
  display: grid;
  grid-template-columns: 240px minmax(0, 1fr) 280px;
  gap: 24px;
  grid-template-areas:
    "side  main  aside"
    "foot  foot  foot";
}
.layout > aside { grid-area: aside; position: sticky; top: 16px; align-self: start; }

/* 响应式卡片墙，无需媒体查询 */
.cards {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
  gap: 16px;
}
```

**面试官追问**
- 为什么写 1fr 会把布局撑破，minmax(0, 1fr) 到底解决了什么？
  - 要点：裸写 1fr 等价于 minmax(auto, 1fr)，auto 一侧的最小值取内容的 min-content 尺寸，超长英文或 URL 就会把轨道顶宽；写成 minmax(0, 1fr) 把下限压到 0，轨道才会老实收缩。
- Grid 的子项想在滚动时粘住顶部，为什么常常没效果？
  - 要点：Grid 子项默认 align-self: stretch，高度被拉满整行，内部没有可供滚动的高度，sticky 自然无处可粘；给这一项加 align-self: start，让它按内容高度占位。
- 同样实现三栏，Grid 和 Flex 各会在什么情况下给出不同的结果？
  - 要点：Grid 的列宽规则集中声明，minmax(0, 1fr) 能保证中间列不被内容撑破；Flex 的列宽分散在子项上，要靠 flex: 1 1 0 加 min-width: 0 达到同样效果，而且 Flex 无法跨列、列宽也难以对齐。

---

### Q13-006. CSS 这几年新增了哪些值得用的能力？@layer、:has()、容器查询、逻辑属性、原生嵌套各自解决什么问题？

**考察点**：@layer 级联层，:has() 父选择器，容器查询与 size containment，逻辑属性与 RTL，原生嵌套与预处理器，View Transitions 的边界，Lightning CSS 降级

**参考答案**

先给结论：这几年 CSS 演进的主线是「把原本要靠 JS、构建工具或团队约定解决的事下沉到平台」，但每个新能力都有明确的替代对象和明确的代价，不能因为是新语法就全盘迁移。

先说 @layer。它替代的是用选择器权重硬拼覆盖顺序的老做法：以前想覆盖第三方样式，只能堆 ID 选择器、加 !important、或者用 :root 提高优先级，样式表很快变成谁特异性高谁赢的军备竞赛。@layer 把「层序」从权重竞争里抽出来，变成显式的、有名字的层级，先声明顺序、后写内容，层内再按权重算。Tailwind CSS v4 正是靠原生级联层把 base、components、utilities 分层，业务自定义样式放进 utilities 层就能稳定覆盖组件样式。代价有两条：一是层序一旦确定就不能改，@layer a, b; 必须在样式表靠前声明，后续再出现 @layer b 只是复用已有层；二是「不在任何层里的样式优先级高于所有层内样式」——这条最容易被忽略，意味着你写了 @layer 并不会自动让未分层的老样式变弱，反过来是未分层的样式会赢。

再说 :has()，它替代的是「给每个子元素打标记再反向选中父级」的 JS 遍历。典型用法是表单校验：.form:has(input:invalid) 能给整个表单加错误态，或者 .list:has(.item:hover) 让列表整体响应子项悬停。这类需求过去要么用 JS 加类名，要么放弃。代价是性能：:has() 需要沿 DOM 向上匹配，嵌套使用时匹配范围会放大，在超长列表上要实测；老浏览器需要用 :focus-within 或 JS 做兜底，所以它是渐进增强而不是替代。

容器查询替代的是组件内部的媒体查询。媒体查询问的是「视口多宽」，容器查询问的是「我所在容器多宽」——同一个卡片组件放进 300px 的侧栏和 1200px 的主区可以自动换布局，组件因此真正可复用。写法是给容器加 container-type: inline-size，再用 @container (min-width: 480px) 写规则，配套的容器查询单位 cqi / cqw 让尺寸也能跟着容器走。代价是 container-type: inline-size 会引入内联轴的尺寸约束，容器的宽度不再由内容决定，必须由父级或显式宽度给出，否则会塌成 0；另外容器查询只能向下查询后代，不能查询祖先，所以容器元素得放在合适的位置。

逻辑属性替代的是 left / right 的方向硬编码。用 margin-inline-start、padding-block、inset-inline、text-align: start，切换 dir="rtl" 或 writing-mode: vertical-rl 时自动翻转，不需要维护两套样式。代价很小，主要是团队习惯；要注意同一元素上混用物理属性和逻辑属性时可能重复赋值同一方向。

原生嵌套替代的是 Sass 的 & 嵌套和 PostCSS 的嵌套插件，语义基本一致（相对选择器、& 拼接）。差别是原生没有 mixin、循环和条件编译，这正是预处理器至今仍有价值的地方。另外要注意嵌套选择器的具体化规则以规范为准，展开后的产物建议用构建工具核对。

View Transitions 替代的是手写 FLIP 过渡，能力在上一题已经说过：好处是省掉测量与补间，代价是过渡期间是静态位图、不可交互、view-transition-name 必须全局唯一。

最后是工具链这一层，它决定了你敢不敢写新语法：Vite 8 把默认压缩器换成了 Lightning CSS，会按项目的浏览器目标把嵌套展开、给新特性加前缀、把 oklch 近似降级成 rgb。所以「用 CSS 写新语法」不等于「炸老浏览器」，但颜色降级会有色差，必须目视核对。综合建议是：@layer、逻辑属性、原生嵌套这类低风险能力可以直接上；容器查询看组件复用价值；:has() 和 View Transitions 先按项目的浏览器矩阵评估再决定。

```css
@layer reset, vendor, components, utilities;

/* 业务样式放进最后一层，天然覆盖前面所有层 */
@layer utilities {
  .text-brand { color: var(--brand); }
}

/* 组件内部用容器查询跟随自身可用宽度 */
.card-host { container-type: inline-size; container-name: card; }
@container card (min-width: 480px) {
  .card { grid-template-columns: 200px minmax(0, 1fr); }
}

/* 逻辑属性适配 RTL，不需要第二套样式 */
.card__title { margin-inline-start: 12px; text-align: start; }
```

**面试官追问**
- 引入 @layer 之后，你项目里原来靠 !important 覆盖样式的地方该怎么迁移？
  - 要点：把项目样式整体放进声明的最后一层，层序靠后即覆盖靠前，未分层的组件库样式也能被干净盖住；随后逐条删掉残留的 !important，基础层用 :where() 写以压低权重。
- container-type: inline-size 到底对布局做了什么？为什么容器宽度会不再被内容决定？
  - 要点：container-type: inline-size 对容器施加内联轴的尺寸约束，浏览器不再用内容撑开它的宽度，宽度必须由父级布局或显式值给出，不指定时容器会塌成 0。
- 未分层的样式优先级高于所有分层样式，这条规则在真实项目里会制造什么坑？
  - 要点：写了 @layer 并不会自动让未分层的老样式变弱，反而是未分层的样式会赢；所以引入层之前必须把所有样式纳入某个层，否则覆盖第三方的预期会落空，表现为加了 layer 却没生效。

### Q13-007. 提升 CSS 性能有哪些手段？哪些做法反而是负收益？

**考察点**：样式计算与布局重算的成本来源，合成层过多，will-change 滥用，content-visibility，字体与背景图优化，测量方法

**参考答案**

先给结论：CSS 的性能问题几乎从来不是「选择器写得太复杂」，而是三类——触发布局与重绘的属性太多、合成层开得太多、CSS 产物体积与匹配规则本身太重。任何声称「把选择器改短就能提速」的说法，在真实项目里都排不进前三。

先建立成本模型。渲染流水线是样式计算 → 布局 → 绘制 → 合成，只改 transform 和 opacity 可以停在合成阶段，代价最低；改颜色、阴影、背景走绘制；改宽高、内外边距、字体尺寸甚至文本内容走布局，一次布局可能波及整棵 DOM。动画每秒 60 帧，任何一帧掉到布局或绘制阶段，就可能出现掉帧。

有效的手段按投入产出排序。第一是只动 transform 和 opacity，这一条的收益远超其它所有优化叠加。第二是减少 DOM 规模与嵌套深度，因为样式计算的成本约等于「匹配到的规则数 × 匹配到的元素数」，规则多、元素多时重算就会明显。第三是 content-visibility: auto：它让屏外子树跳过渲染，配合 contain-intrinsic-size 提供占位尺寸，长文章页和长列表的渲染时间能明显下降。坑是占位尺寸不准时滚动条长度会跳，进入视口时元素会重新布局一次，可能有轻微位移，所以要给出接近真实值的 contain-intrinsic-size。第四是控制合成层数量：DevTools 的 Layers 面板能看到层，用 Rendering 面板的 Paint flashing 看重绘范围，帧渲染统计看长任务。第五是字体：font-display: swap 配合 preload 关键字体，字体子集化减少下载与解析体积，用 unicode-range 拆分中英文。第六是背景图：CSS 背景用 image-set() 或 srcset 提供 2 倍图，避免在高分屏上拉伸模糊，大面积模糊阴影和大范围 backdrop-filter 的绘制成本很高，要控制数量。第七是 CSS 体积：Tailwind CSS v4 改成 CSS-first 配置，产物需要构建步骤参与，组件库按需引入时要注意别把整份样式打进包里；Vite 8 用 Lightning CSS 做默认压缩，压缩率和兼容性处理都在这一步。

负收益的清单要背下来，因为评审时最容易漏。全局写 will-change: transform 会让每个元素都成为合成层，显存占用暴涨，中低端机上反而更卡，常见症状是滚动时掉帧甚至页面崩溃。给静态元素加 translateZ(0) 强制提升图层是同一个错误。用 transform 绕开「本来就不该频繁变的属性」属于掩盖问题，没解决重排本身。给元素加 contain: size 但没给显式尺寸，会让元素高度塌成 0。频繁切换 filter、backdrop-filter 会不断新建和销毁合成层，成本很高。把关键 CSS 内联进 HTML 主要是针对 SSR 首屏的优化，在 React/Vue 这类客户端渲染的 SPA 里 CSS 本来就随 JS 下载，内联收益很有限，反而增加 HTML 体积和缓存复杂度。另外，用 JS 监听 scroll 再改 top/left 来做动画，占用主线程还触发布局，比纯 CSS 方案差很多。

怎么验证：Performance 面板录制一段交互，看 Recalculate Style、Layout、Paint 三条火焰图各自占多少；Layout 出现大段红色区域就是布局在挡路；Layers 面板数层数；PerformanceObserver 收集 longtask 与 layout-shift 做长期趋势。优化前后一定要用同样的操作、同样的设备对比，别凭感觉。

**面试官追问**
- 你怎么定位一次卡顿到底是样式计算、布局还是绘制造成的？
  - 要点：用 Performance 面板录制同一段交互，看 Recalculate Style、Layout、Paint 三条火焰图各占多少，Layout 出现大段红色区域就说明布局在挡路；再用 Rendering 面板的 Paint flashing 看重绘范围、Layers 面板数层数。
- content-visibility: auto 在什么页面上收益最大，代价又是什么？
  - 要点：长文章页和长列表这类屏外内容很多的页面收益最大，屏外子树可跳过渲染；代价是必须配 contain-intrinsic-size 提供占位尺寸，否则滚动条长度会跳，进入视口时还会重新布局一次、可能有轻微位移。
- 为什么给元素加 will-change 有时反而更卡？
  - 要点：will-change 会提前把元素提升为独立合成层，层数一多显存占用暴涨，中低端机上合成器反而更吃力；正确做法是只在动画开始时加、结束时移除，绝不能写进全局样式。

---

### Q13-008. 设备像素、CSS 像素、设备独立像素、DPR、PPI 有什么区别？

**考察点**：CSS 像素与物理像素，DPR 的定义，PPI 与 DPI，dp 与 DIP，dppx 媒体查询，高清图与 Canvas

**参考答案**

先给结论：CSS 里的 px 是抽象单位，一个 CSS 像素最终会被渲染成多少个物理像素由设备的缩放比例决定；DPR 就是这个换算比，PPI 描述的是屏幕的物理密度，两者不能混为一谈。

物理像素（设备像素）是屏幕真正发光的最小单元，数量固定。DPR（设备像素比）等于设备像素数除以 CSS 像素数，DPR 为 2 表示一个 CSS 像素被画成 2×2 个物理像素。CSS 规范规定 1 英寸等于 96 CSS 像素，这个换算是规范里的抽象约定，和屏幕真实 PPI 无关——一块 PPI 高达 500 的小屏，如果系统缩放仍是 1，其 DPR 依然可能是 1。

PPI（每英寸像素）衡量的是物理细腻度，数值越高同样的物理尺寸像素越密。PPI 高不代表 DPR 高：一块 27 寸 4K 显示器 PPI 约 163，但 DPR 通常只有 1~2，因为系统缩放被设成了 100% 或 150%。反过来一台高 PPI 手机如果用户把显示大小调到最大，DPR 可能被系统降到 1.5 甚至 1。DIP（设备无关像素，Android 上叫 dp）是 Android 用来表达「与物理尺寸无关的尺寸」的抽象单位，1dp 定义为 1/160 英寸，WebView 里 1dp 的几何含义等价于 1 CSS px。CSS 里没有 dp 这个单位，这是很多人混淆的地方。

由此推出几个工程结论。第一，同样声明 1px 的边框，在 DPR 为 1 的屏幕上是一个物理像素，在 DPR 为 2 的屏幕上占两个物理像素，视觉上更粗；反过来 0.5px 的边框在 DPR 为 2 的设备上会被四舍五入成一个物理像素，不会变成半透明细线。第二，做高清图要用 srcset 与 sizes 或者 CSS 的 image-set()，而不是在 JS 里判断 devicePixelRatio 之后塞一张图——因为 DPR 可能是 1.25、1.5、1.75 这种分数值，简单地判断大于 1.5 会漏掉大量设备。第三，Canvas 与 WebGL 渲染必须自己处理缩放：拿到 devicePixelRatio 后设置画布的 width / height 为 CSS 尺寸乘以 DPR，再用 context.setTransform(dpr, 0, 0, dpr, 0, 0) 把坐标系缩回 CSS 像素，否则画面会模糊；重绘时还要处理 devicePixelRatio 变化，移动端浏览器地址栏收起或页面缩放都会让它改变，ResizeObserver 里要重新计算。

媒体查询里用 dppx 而不是 dp：@media (min-resolution: 2dppx) 表示至少两倍物理像素密度，用于切换更细的边框、阴影或插图。移动端的 viewport meta 会影响 CSS 像素与布局视口的关系，改 viewport 时要注意 initial-scale 与 maximum-scale 的取舍，禁用用户缩放是明显的可访问性问题。

最后一个反直觉点：PPI 描述的是硬件，PPI 变高而 DPR 不变时，用户什么也感知不到。所以「这块屏幕 PPI 更高所以要上高清图」是错的，判断依据应该是 DPR。

```css
/* 按物理像素密度切换更精细的边框与背景图 */
@media (min-resolution: 2dppx) {
  .card { border-width: 0.5px; }
}

.card__cover {
  background-image: image-set(url(bg.png) 1x, url(bg@2x.png) 2x);
  background-size: cover;
}
```

```js
// Canvas 高清渲染：DPR 变化时必须重建缓冲区
function fitCanvas(canvas) {
  const dpr = window.devicePixelRatio || 1;
  const rect = canvas.getBoundingClientRect();
  canvas.width = Math.round(rect.width * dpr);
  canvas.height = Math.round(rect.height * dpr);
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return ctx;
}
```

**面试官追问**
- 一块 27 寸 4K 显示器 PPI 约 163，为什么手机上 6.1 英寸的 DPR 反而更高？
  - 要点：DPR 是设备像素数除以 CSS 像素数，由系统缩放决定；手机屏幕小、系统默认缩放比例高，一个 CSS 像素常对应两个以上物理像素；桌面大屏系统缩放常设为 100%，DPR 可能只有 1 到 2。
- devicePixelRatio 在什么情况下会变化？变化时你的代码要怎么处理？
  - 要点：移动端浏览器地址栏收起、页面缩放、跨不同 DPR 的屏幕拖动窗口都会改变它；Canvas 与 WebGL 必须用 ResizeObserver 监听到变化后重设画布 width 与 height 并重设 setTransform，否则画面会模糊。
- 用 devicePixelRatio 大于 1.5 来决定是否加载高清图，会在哪些设备上出错？
  - 要点：DPR 常见取值有 1.25、1.5、1.75 这类分数，用大于 1.5 判断会漏掉 1.25 和 1.5 这些设备；正确做法是用 srcset 与 sizes 或 CSS 的 image-set()，让浏览器按实际密度选图。

---

### Q13-009. em、px、rem、vh、vw、ch、ex 各是什么？该怎么选？

**考察点**：em 的双重含义，rem 与用户字号设置，vw 与滚动条，dvh 与移动端地址栏，ch 与 ex，clamp 流体排版

**参考答案**

先给结论：字号优先 rem，组件内部的相对尺寸用 em，间距按设计系统定 px 或 rem，整页高度用 dvh 或 100%，宽度约束用 ch，任何需要跟随用户偏好的字号都不能只靠 vw。

先说语义。em 在 font-size 属性上指的是父元素的字号，在其他属性上指的是元素自身的字号。这个双重含义是坑的来源：嵌套放大时会累积，字号 20px 的父元素里写 font-size: 1em 得 20px，再嵌套一层又是 20px，逐层相乘后完全失控。所以 em 适合组件内部的微调（图标随字号缩放、内边距随字号变化），不适合定义全局字号。

rem 相对根元素的字号，配合 html { font-size: 100% }（而不是写死 16px）可以保留用户在浏览器里设置默认字号的偏好，这是可访问性的硬要求。浏览器设置字号时 rem 会跟着变，写死 px 就不会。

px 是绝对单位，稳定但忽略用户偏好，适合图标尺寸、边框、极细的分隔线这类不该放大的元素。注意 px 不是物理像素，它随 DPR 变化。

vh 和 vw 是视口单位，1vw 等于视口宽度的百分之一。三个坑：一是 100vw 包含滚动条宽度，页面出现纵向滚动条时 100vw 会比可用宽度大，导致横向溢出，宽度场景优先用 100%；二是 vh 在移动端按「视口高度的最大可能值」计算，地址栏收起时内容会被裁掉或出现空白，现代做法是用 dvh（动态视口高度，随地址栏变化实时调整）、svh（最小）和 lvh（最大）；三是纯 vw 字号在超宽屏上会变得巨大、在窄屏上又小到不可读，所以流体字号必须用 clamp()，并且上下限用 rem 而不是 vw，否则用户放大设置完全失效。

ch 和 ex 是排版单位，1ch 是「0」这个字符的宽度，1ex 是小写 x 的高度。在等宽字体里 1ch 约等于 0.6em。ch 特别适合限制正文的可读宽度：max-width: 65ch 比写 720px 更贴合内容本身，中英文混排也不会失衡。ex 常用于微调上标、图标对齐。

容器查询还带来了一套新的相对单位：cqw、cqh、cqi、cqb，分别是容器查询轴向尺寸的百分之一，组件可以按自身容器宽度做等比缩放，不必再写一堆断点。

选型可以总结成一张判断表：正文与标题字号用 rem；图标与内边距这类跟字号联动的量用 em；边框、分隔线、极小控件用 px；整页高度用 dvh 或 100%；可读宽度用 ch；流体布局用 clamp() 配合 rem 与 vw。如果这条规则冲突，优先 rem，因为它是唯一能同时兼顾用户偏好和响应式缩放的单位。

```css
html { font-size: 100%; }               /* 保留用户字号偏好 */
body { font-size: 1rem; line-height: 1.6; }

.title { font-size: clamp(1.25rem, 1rem + 1.2vw, 2rem); }  /* 流体但两端受 rem 约束 */
.prose { max-width: 65ch; }                                 /* 可读宽度随字体自适应 */

.icon { width: 1em; height: 1em; }        /* 跟随字号 */
.icon-box { padding: 0.5em; }

.app-shell { min-height: 100dvh; }        /* 移动端地址栏安全 */
```

**面试官追问**
- 为什么把 html 的 font-size 写死成 16px 会带来可访问性问题？
  - 要点：用户在浏览器里设置的默认字号是明确的可访问性偏好，写死 16px 会让以 rem 排版的页面完全不响应；应该写 html { font-size: 100% } 把这份偏好保留下来。
- 100vw 在有纵向滚动条的页面上会出现什么现象？你怎么验证？
  - 要点：100vw 包含滚动条宽度，比可用宽度大，出现横向溢出与多余的横向滚动条；验证时在 DevTools 里对比 100vw 元素与父级的 clientWidth，宽高都写 100vw 与 100vh 时最容易暴露。
- 你的设计系统里应该选 rem 还是 px 作为间距单位，判据是什么？
  - 要点：判据是这个间距是否该随用户字号偏好缩放，需要随正文缩放的间距用 rem，图标与边框这类不该放大的极小尺寸用 px；两条规则冲突时优先 rem，它是唯一兼顾偏好与响应式的单位。

---

### Q13-010. Flexbox 的核心机制是什么？哪些属性最容易被误用？

**考察点**：主轴与交叉轴，flex 简写与收缩算法，min-width: auto，align-items 溢出裁切，百分比 padding 的基准

**参考答案**

先给结论：Flex 的模型只有两句话——主轴上把剩余空间按 flex-grow 分配、超出时按 flex-shrink 回收，交叉轴上按 align-items 对齐。绝大多数 Flex 的 bug 都来自三条隐含规则：子项的 min-width 默认是 auto、子项的 flex-basis 优先于 width、Flex 容器的百分比 padding 相对容器宽度而不是子项宽度。

先把轴说清。flex-direction 决定主轴（row 时水平、column 时垂直），交叉轴与之垂直。justify-content 操作主轴，align-items 操作交叉轴。这两个词在 Flex 里是「轴向」而不是「水平垂直」，写成 align-items: center 实际是交叉轴居中，在 column 方向下它就变成了水平居中——这是最常见的误读。

再说 flex 简写。flex: 1 等价于 flex-grow: 1、flex-shrink: 1、flex-basis: 0%，不是 1 1 auto。flex-basis 决定初始主轴尺寸，flex-basis: auto 时取 width，width 也是 auto 时取内容尺寸。flex-grow 只分配「正剩余空间」：容器有多余空间时按 grow 比例分；flex-shrink 处理「负剩余空间」：溢出时按「shrink 因子 × 基准尺寸」的加权比例回收，这就是为什么两个 flex: 1 的子项在内容长短不同时仍然等宽，而写成 flex: auto 的子项会按内容宽度分配。写 flex: 1 之前要清楚自己是想按比例分剩余空间，还是想按内容分配。

三条最常踩的隐含规则。第一，Flex 子项的 min-width 默认是 auto，意味着它的最小尺寸不会小于内容的 min-content 宽度。所以一个包含长 URL 的子项会把容器撑破，父级 overflow: hidden 也裁不掉（因为子项根本没收缩）。修法是给子项写 min-width: 0，必要时再配 overflow-wrap: anywhere。第二，flex-basis 的优先级高于 width，两个都写时 width 会被忽略，排查时容易看错。第三，Flex 容器内子项的百分比 padding 和 margin 是相对容器的内容宽度算的，不是相对子项自身宽度——这在纵向排列的 Flex 里尤其反直觉，因为横向宽度没变，padding-top: 10% 却算的是容器宽度。

对齐方面还有两个坑。align-items: center 在内容超出容器时会把两端顶出容器并裁切，稳妥做法是给子项 margin: auto 而不是用 align-items 居中。align-items: stretch 只在子项交叉轴尺寸为 auto 时生效，一旦你写了 height，stretch 就失效，这是「父级想等高但子级没等高」的常见原因。另外 justify-content: space-between 在子项数量动态变化时（一项时挤到左边、四项时均匀分布）视觉极不稳定，用 gap 代替更可控。

最后是 Flex 不该用的场景：需要二维对齐（行列同时控制）、需要子项跨行跨列、需要内容按列自动排布（瀑布流），这些都该用 Grid；Flex 是纯一维模型。

```css
.toolbar {
  display: flex;
  align-items: center;
  gap: 12px;
}
.toolbar__title {
  flex: 1 1 auto;      /* 想按内容分配就写 auto */
  min-width: 0;        /* 允许收缩，配合省略号 */
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.toolbar__actions { flex: 0 0 auto; }
```

**面试官追问**
- flex: 1 和 flex: 1 1 auto 在实际宽度分配上差在哪里？
  - 要点：flex: 1 即 1 1 0%，基准尺寸为 0，剩余空间按 grow 比例均分，所以两个 flex: 1 的子项永远等宽；flex: 1 1 auto 的基准取内容尺寸，剩余空间按比例分配后仍受内容长短影响。
- 为什么写 align-items: center 会让内容两端被裁掉，margin: auto 为什么不会？
  - 要点：align-items: center 是对齐式居中，内容超出交叉轴时两端被顶出容器而裁掉；margin: auto 在空间不足时会退化为 0，元素靠起始边排列，从不产生溢出。
- Flex 容器里的子项有 margin-top: 10%，这个百分比是按谁算的？
  - 要点：按 Flex 容器的内容宽度计算，不是按子项自身宽度；在纵向排列的 Flex 里尤其反直觉，因为横向宽度没变，垂直方向的 margin-top: 10% 却跟着容器宽度走。

---

### Q13-011. Grid 网格布局的定位方式有哪些？什么时候该用 Grid 而不是 Flex？

**考察点**：显式与隐式轨道，grid-auto-flow 与 dense，命名区域与 grid-area，1fr 与 minmax(0,1fr)，auto-fit 与 auto-fill，跨轨道与 subgrid

**参考答案**

先给结论：Grid 的定位分成「显式放置」和「自动放置」两类，判据是版面需要几维的控制：只要一维就选 Flex，要二维或者要跨行跨列就选 Grid。

显式放置是先把网格定义出来，再把元素摆进去。grid-template-columns 与 grid-template-rows 定义轨道尺寸，元素用 grid-column 与 grid-row 指定起止线，grid-column: 1 / 3 表示从第一条线到第三条线，即跨两列。grid-area 可以一次性写四个值（行起点 / 列起点 / 行终点 / 列终点），也可以命名引用。命名区域是 Grid 最被低估的能力：直接在 grid-template-areas 里画 ASCII 版面，例如 "header header" / "sidebar main"，元素用 grid-area: header 引用。好处是版面意图直接写在模板里，改布局只改模板，媒体查询里换一份模板就能整体改版，不用去数行列号。

自动放置是不指定位置，由算法填坑。grid-auto-flow: row 是默认，按行依次放；grid-auto-flow: column 改成按列；加上 dense 会让后续小元素回填前面留下的空洞，代价是视觉顺序与 DOM 顺序不一致，交互密集的界面要慎用。放不下的元素会生成隐式轨道，由 grid-auto-rows 和 grid-auto-columns 定义尺寸，不定义的话隐式行高由内容决定，很容易撑出意料之外的高度。

尺寸里最关键的一条是 1fr 的真实语义：裸写 1fr 等价 minmax(auto, 1fr)，auto 那一侧的最小值取内容的 min-content，所以一段长英文或 URL 会把轨道撑破、页面出现横向滚动。所有需要收缩的轨道都应该写 minmax(0, 1fr)。另一条是 auto-fit 与 auto-fill 的差别：repeat(auto-fill, minmax(240px, 1fr)) 会保留空轨道，只有一张卡片时卡片保持 240px 宽、其余留空；repeat(auto-fit, ...) 会把空轨道折叠掉，一张卡片时铺满整行。做卡片墙时这个差别一眼可见。

Grid 还能做 Flex 做不到的事：子项跨行跨列（grid-column: span 2）、用 grid-template-areas 定义不规则版面、嵌套 Grid 时用 subgrid 让内层轨道对齐外层轨道。subgrid 是新能力，主流浏览器陆续支持，落地前要按项目矩阵确认。

什么时候用 Grid：一维排列用 Flex 更省心（按钮组、卡片头尾、标签栏）；页面骨架、两侧边栏加主内容、需要行列同时对齐、需要子项跨列、卡片墙自适应列数，都用 Grid；需要瀑布流那种按内容高度错落的排布，Grid 的等高轨道做不出来，要么用 CSS 多栏（会打乱阅读顺序和 Tab 顺序），要么用 JS 计算位置。

一个实用坑：Grid 子项默认 align-self: stretch，高度会被拉到整行，于是内部写 position: sticky 时因为没有可滚动的溢出空间而粘不住，要给 sticky 的那一项加 align-self: start。

```css
.page {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 320px;
  grid-template-areas:
    "main aside"
    "foot foot";
}
.page > aside { grid-area: aside; align-self: start; position: sticky; top: 16px; }

.gallery {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
  grid-auto-flow: row dense;
  gap: 16px;
}
```

**面试官追问**
- 命名区域相比数字行列，牺牲了什么、换来了什么？
  - 要点：换来的是版面的可读性与可维护性，grid-template-areas 直接画出 ASCII 版面，改布局只改模板，不必数行列号；牺牲的是灵活性，命名区域对不规则形状的表达不如数字行列自由。
- dense 布局在什么场景下反而是坑？
  - 要点：dense 会让后续小元素回填前面留下的空洞，视觉顺序与 DOM 顺序不一致；交互密集、依赖 Tab 顺序与阅读顺序一致的界面会被打乱，对屏幕阅读器也不友好。
- 嵌套 Grid 想让内层列宽跟随外层，你会怎么做？
  - 要点：用 subgrid，让内层网格继承外层的轨道尺寸，内层列宽便与外层逐列对齐；它是新能力，主流浏览器陆续支持，落地前要按项目矩阵确认并准备回退方案。

### Q13-012. CSS 中有哪些方式可以隐藏元素？display:none、visibility:hidden、opacity:0、clip-path 的区别与可访问性影响？

**考察点**：隐藏方式的行为差异，可访问性树，焦点可达性，视觉隐藏的 sr-only，inert 属性，离散属性过渡

**参考答案**

先给结论：隐藏元素之前先问三个问题——要不要保留占位、要不要保留可访问性、要不要保留可聚焦性。这三个答案决定用哪种方式，用错的后果比样式没生效更严重：用户能 Tab 到一个看不见的按钮，或者屏幕阅读器念出一段已下架的文案。

逐个对比。display: none 会让元素完全不渲染、不占空间、不参与可访问性树、不可聚焦，同时元素上的事件监听仍然存在但不会触发；切换它会触发布局重算。它是「真的不存在」。visibility: hidden 保留占位，元素不可见也不可聚焦，但对可访问性树是隐藏的；关键细节是它可以被子元素反向覆盖，子元素写 visibility: visible 就能在隐藏的父级里显示出来，这是 visibility 能做「局部隐藏」而 display 不能的原因。opacity: 0 完全保留布局、保留命中测试（鼠标依然点得到，只是看不见）、保留在可访问性树里（屏幕阅读器照读），所以它从来不是「隐藏」，只是「透明」。clip-path: inset(50%) 是视觉裁剪，同样保留布局、保留命中与可访问性。

由此得出实践规则。第一，需要彻底移除时用 display: none。第二，需要保留占位但对用户和辅助技术都不可见时用 visibility: hidden。第三，只做视觉淡入淡出的中间态用 opacity，但必须同时处理命中测试与可访问性，比如配 pointer-events: none 和 visibility: hidden，否则会出现看不见却能点的按钮。第四，「视觉隐藏但屏幕阅读器可读」——也就是常说的 sr-only——不能用上面任何一个，要用 clip 方案：position: absolute、width 与 height 设为 1px、overflow: hidden、clip-path: inset(50%) 或旧的 clip 属性、white-space: nowrap、margin 设为 -1px，这样元素在视觉上被彻底裁掉，但仍在可访问性树里可读。这类需求典型出现在「给图标按钮加文字说明」「给图片加替代文本」上。

可聚焦性是最容易被忽略的一条。opacity: 0、clip-path 裁剪、height: 0 配合 overflow: hidden 的元素仍然可能落在 Tab 顺序里，形成「看不见但能 Tab 到」的焦点陷阱，用户按 Tab 之后焦点消失了，屏幕阅读器还在念。彻底的解法是给容器加 inert 属性，它会把子树整体移出焦点顺序并屏蔽交互，现代浏览器已支持；退一步的做法是用 :focus-visible 把隐藏元素在聚焦时显形，或者用 visibility: hidden 配合 transition 延迟。

动画上的特殊点：display 从 none 变成 block 本身无法过渡，浏览器会在瞬间切换。现代解法是 @starting-style 加上 transition-behavior: allow-discrete，让 display 和 content-visibility 这类离散属性也参与过渡，收尾时再把它们切回去。没有这一步，「淡入 + 展开」就只能用 opacity 加 visibility 硬凑。

最后一个常被滥用的地方：用隐藏技巧堆关键词骗 SEO 已经无效且有害；而像弹窗关闭后隐藏、tab 页切换这种正常交互，用 hidden 属性或 display 切换就够了，不要为了「动画顺滑」引入额外层级。

```css
/* 视觉隐藏但保留给屏幕阅读器 */
.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: -1px;
  padding: 0;
  overflow: hidden;
  white-space: nowrap;
  clip-path: inset(50%);
}

/* 真正隐藏，且不留在 Tab 顺序里 */
[hidden] { display: none; }
.panel[hidden] {
  transition: opacity .2s, display .2s allow-discrete;
}
```

**面试官追问**
- opacity: 0 的按钮为什么还能被鼠标点到？你会怎么修？
  - 要点：opacity 只影响绘制，元素仍参与命中测试，所以透明按钮照样可点；修法是配 pointer-events: none 让它不再接收指针事件，并用 visibility: hidden 或 inert 把它移出焦点顺序与可访问性树。
- 你要给一个下拉面板做「淡出后隐藏」的动画，为什么只写 transition 会被打断？
  - 要点：display 是离散属性，从可见到 none 的切换无法参与过渡，浏览器会瞬间跳变把面板藏掉，于是淡出被打断；解法是配 transition-behavior: allow-discrete 或 @starting-style，让 display 也能过渡并在收尾时切回。
- 什么时候该用 inert 而不是 visibility: hidden？
  - 要点：当整块内容需要整体退出焦点顺序并屏蔽交互时用 inert，它把子树移出 Tab 序列并屏蔽交互；visibility: hidden 虽不可聚焦却可被子元素反覆盖成 visible，也不适合做整块屏蔽。

---

### Q13-013. 回流（reflow）与重绘（repaint）分别由什么触发？contain 与 content-visibility 能做什么？

**考察点**：渲染流水线四阶段，布局抖动的成因，布局隔离，尺寸约束，contain 属性取值，content-visibility 的占位成本

**参考答案**

先给结论：回流是几何信息重算，重绘是把像素重新画出来，合成是把已有的图层拼起来。三者的成本依次下降，但触发关系不是线性的——一次回流几乎必然带来重绘和合成，而重绘不一定涉及回流。CSS 性能优化的核心，就是把每帧要做的活的范围从「布局」压缩到「合成」。

具体触发条件。回流由几何属性变化引起：width、height、margin、padding、border 宽度、字体大小与字体族、内容的增删（包括文本换行变化）、滚动位置本身（有时）、以及元素插入或移除。值得注意的是，所有这些属性写在普通盒子上都会回流；写在 transform 上则不会，因为它不改变布局位置，只改变绘制位置。transform-origin、perspective、filter 也会创建层叠上下文与包含块，进而影响固定定位子元素。

重绘由外观属性变化引起：color、background-color、border-color、box-shadow、text-shadow、outline、background-image、visibility（部分场景）。这类变化不改变几何，浏览器只需重画像素，代价远小于回流，但大面积半透明阴影、模糊滤镜、渐变叠加的绘制成本非常高，在低端机上足以吃掉整帧预算。

最常见的性能事故是布局抖动：JS 读取 offsetWidth、getBoundingClientRect、getComputedStyle 会强制浏览器立刻同步计算布局；如果在循环里先写样式再读尺寸，就会每读一次触发一次强制同步布局，代码量越大越卡。解法是把读写分离——一轮里先全部读，再全部写，用 requestAnimationFrame 包住，或者用 ResizeObserver 之类的异步观察手段。

contain 是浏览器的布局隔离机制，用它把影响范围圈起来。contain: size 让元素的尺寸完全由自身指定而不依赖内容（注意：不写尺寸就会塌成 0），contain: layout 建立独立的格式化上下文，内部的布局变化不再影响外部，contain: paint 在 layout 的基础上把溢出裁掉，相当于布局隔离加裁剪，contain: style 限制计数器等样式作用域，contain: content 是前三者的组合。典型用法是给富文本编辑器、复杂 widget、聊天消息这类内部结构不可控的区域加 contain: layout paint，既防止内部变化引发整页重排，也限制了绘制范围。

content-visibility: auto 是更进一步的手段：它让屏外子树跳过渲染工作，滚动进入视口时才真正渲染。要点是必须配合 contain-intrinsic-size 提供占位尺寸，否则元素高度会先塌成 0，滚动条长度和锚点位置都会跳；contain-intrinsic-size: auto 300px 这样的写法还能记住上一次真实渲染的尺寸，滚动回去时位置更稳定。content-visibility: hidden 则完全跳过渲染但保留布局和占位，适合折叠的折叠面板和虚拟列表里的可折叠段落。

这两个能力的代价要如实说。contain: size 用错会让内容消失；content-visibility: auto 会让屏外内容不参与查找（浏览器内的页内查找可能跳过被跳过的内容）、锚点跳转和打印可能异常；进入视口时需要一次真实的布局与绘制，元素复杂时会有轻微闪烁。验证方法是 Performance 面板录制长列表滚动，看 Layout 与 Recalculate Style 的火焰图是否变短，也可以对比元素首次进入视口时的渲染耗时。

```css
/* 把不可控的内部区域隔离起来 */
.editor {
  contain: layout paint;
  min-height: 200px;      /* 需要确定尺寸时再叠加 contain: size */
}

/* 长列表跳过屏外渲染 */
.feed > .post {
  content-visibility: auto;
  contain-intrinsic-size: auto 320px;
}
```

**面试官追问**
- 循环里交替读写 style 和 offsetWidth 为什么会卡？怎么改？
  - 要点：读 offsetWidth、getBoundingClientRect、getComputedStyle 会强制浏览器同步计算布局，交替读写就让每轮循环都触发一次强制同步布局；解法是把读写分离，一轮里先全部读再全部写，或用 requestAnimationFrame 包住。
- contain: size 不给尺寸会发生什么？
  - 要点：元素尺寸将完全由自身指定、不再依赖内容，不给尺寸就会塌成 0，内容被压扁甚至消失；所以 contain: size 必须配显式的宽高或 min-height 一起用。
- content-visibility: auto 对页面内查找和锚点跳转有什么影响？
  - 要点：屏外子树跳过渲染，浏览器内的页内查找可能搜不到被跳过的内容，锚点跳转的定位也会受影响；因此要配 contain-intrinsic-size 给出接近真实值的占位尺寸，减少位置跳变。

---

### Q13-014. 如何让 Chrome 支持小于 12px 的文字？各方案的代价是什么？

**考察点**：Chrome 最小字体设置，移动端字体放大，text-size-adjust，transform 缩放，iOS 表单聚焦缩放，可访问性底线

**参考答案**

先给结论：桌面版 Chrome 本身能渲染 10px、9px 甚至更小的文字，你看到的「小字被放大」几乎都来自另外三个原因——Chrome 设置里的最小字体大小、移动端 Chrome 的字体自动放大、以及项目自己的 UI 库写死了最小字号。所以先定位原因，再谈方案。

原因一，Chrome 的「最小字体大小」是用户级设置，在用户自己的浏览器配置里生效，页面不应该也不能绕过它；用户显式提高了最小字号，本身就是可访问性偏好，强行绕开属于不尊重用户意图。

原因二，移动端 Chrome（以及 Android WebView）会对过小的文本做字体放大（font boosting，也叫 text autosizing），页面不声明 text-size-adjust 就会触发。解法是设置 text-size-adjust: none；但更稳妥的是写 text-size-adjust: 100%，前者会连用户显式设置的字号偏好一起禁掉，破坏可访问性，后者只关闭自动放大而保留用户偏好。桌面版 Safari 与 iOS 不做这套自动放大，所以问题主要出现在安卓设备上。

原因三，框架与组件库常写死最小字号，比如 input、button 的 font-size: 12px 或 14px，这时应该改组件而不是改浏览器。

真正的「把文字变小」的方案有两个，各有明确代价。方案一是用 transform: scale() 或 zoom 缩放文字。transform 不影响布局，视觉上变小了但布局盒子仍是原尺寸，需要额外用负 margin 或 zoom 补偿，文字选择、光标定位、缩放和无障碍工具的表现都可能异常；zoom 会影响布局，在浏览器间的行为仍有差异，虽然正在进入标准流程，但老项目仍需谨慎。方案二是把文字画成 SVG 或 Canvas，这样尺寸完全自由，但文本失去可访问性、失去选择复制能力、屏幕阅读器读不到，搜索与 SEO 也会受影响，只能用在纯装饰的图标类内容上。

另外一条经常被忽略的坑：iOS Safari 上输入框的字号小于 16px 时，聚焦会自动放大整个页面并且不会自动缩回，导致表单填写体验崩溃。解决办法是给移动端表单控件设 16px 起的字号，而不是靠缩小输入框。

所以判据是：营销页的角标、版权说明这类次要信息，缩到 12px 左右是可接受的，但要保证对比度和可读性；正文、表单、按钮标签绝不能低于 14px，要通过设计手段减少信息密度，而不是靠缩小字号。整体策略应当是优先用 rem 与 clamp() 做弹性排版，尊重用户的字号设置，实在需要极小字号时优先考虑标签、徽标这类图形化表达，而不是缩正文。

```css
/* 只关闭移动端自动放大，保留用户的字号偏好 */
html { text-size-adjust: 100%; }

/* 移动端表单控件避免聚焦缩放 */
@media (max-width: 768px) {
  input, textarea, select { font-size: 16px; }
}

/* 极小字号的角标：给足对比度，而不是一味缩小 */
.badge {
  font-size: 0.75rem;
  color: var(--text-muted);   /* 对比度仍需达标 */
}
```

**面试官追问**
- text-size-adjust: none 和 100% 的区别是什么？为什么后者更安全？
  - 要点：none 会连用户显式设置的字号偏好一起禁掉，破坏可访问性；100% 只关闭移动端的字体自动放大、保留用户偏好，所以更安全。
- 用 transform: scale 把文字缩小，会带来哪些交互和可访问性问题？
  - 要点：transform 不参与布局，视觉变小了但布局盒子仍是原尺寸，要额外用负 margin 或 zoom 补偿；文字选择、光标定位与缩放的表现可能异常，无障碍工具读到的尺寸也与视觉不符。
- iOS 上输入框字号小于 16px 会发生什么，为什么？
  - 要点：iOS Safari 在聚焦时若输入框字号小于 16px 会自动放大整个页面且不自动缩回，表单体验崩溃；解法是给移动端表单控件设 16px 起的字号，而不是缩小输入框。

---

### Q13-015. 响应式设计的原理是什么？媒体查询、容器查询、弹性单位该怎么选？

**考察点**：媒体查询与用户偏好查询，断点策略，容器查询与尺寸约束，弹性单位，JS 与 CSS 断点同步，移动端视口单位

**参考答案**

先给结论：响应式的本质不是「把页面缩放」，而是「在不同可用空间下换一套排布」。现代做法的分工是：媒体查询描述设备与视口（以及用户偏好），容器查询描述组件自己的可用空间，弹性单位负责在两者之间连续过渡。选型上，页面级骨架用媒体查询，可复用组件用容器查询，尺寸用弹性单位。

先说媒体查询。除了断点，更值得掌握的是偏好与能力查询：prefers-color-scheme 做深浅色，prefers-reduced-motion 降级动效，prefers-contrast 提升对比度，pointer: coarse 与 hover: hover 区分触屏与鼠标，prefers-reduced-transparency 减少毛玻璃。这些查询读的是用户偏好而不是尺寸，往往是加分点。断点策略上推荐移动优先、从窄到宽用 min-width 叠加样式，并且断点应该按内容断点来定：当某个组件开始出现挤压或换行不自然时，那才是断点该出现的位置，而不是照着某几款机型去抄数值。

容器查询解决的正是断点策略里最麻烦的部分：一个卡片组件放进侧栏和放进主区，可用宽度完全不同，但它不该为此写两套样式。做法是给容器加 container-type: inline-size，在组件内部用 @container (min-width: 480px) 写规则，并用 container-name 给容器命名避免匹配错对象。两条限制要记住：容器查询只能向下查询后代，不能查询祖先，所以容器元素要放在合适的位置；container-type: inline-size 会引入内联轴的尺寸约束，容器宽度不再由内容撑开，必须由父级布局或显式宽度给出，否则会塌成 0。容器查询还带来 cqi / cqw 等单位，让组件尺寸可以直接跟随容器。

弹性单位是连续版的部分。% 用于相对父级的尺寸，fr 用于 Grid 的轨道分配，min() / max() / clamp() 用来表达「不小于、不大于、夹在中间」这类约束，dvh / svh / lvh 处理移动端地址栏导致的视口高度变化。注意 100vw 包含滚动条宽度，宽高都写 100vw / 100vh 很容易产生横向溢出，宽用 100%、高用 100dvh 更稳。

工程上最容易出的问题是 CSS 断点与 JS 断点不同步：CSS 写了 768px，JS 里却用 window.innerWidth < 768 判断，两边一旦不一致就会出现「样式变了但交互没变」。解法是统一用 matchMedia 监听断点变化，断点值只在一处定义；更进一步可以把断点定义成 CSS 自定义属性，再用 getComputedStyle 读回来给 JS 用，避免两处硬编码。

最后一个视角：响应式不只是屏幕尺寸，还包括输入方式（鼠标、触摸、键盘）、用户偏好（字号、动效、对比度）和网络条件（低带宽下少加载图片）。能把这几层都考虑到，才算把响应式做完整。

```css
/* 页面骨架：视口驱动 */
@media (min-width: 1024px) {
  .shell { grid-template-columns: 240px minmax(0, 1fr); }
}

/* 组件：自身容器驱动，可放进任何位置 */
.widget-host { container-type: inline-size; }
@container (min-width: 480px) {
  .widget { flex-direction: row; gap: 16px; }
}

/* 偏好查询 */
@media (prefers-color-scheme: dark) { :root { --bg: #101014; } }
@media (prefers-reduced-motion: reduce) { * { animation: none; transition: none; } }

.app-shell { min-height: 100dvh; width: 100%; }
```

**面试官追问**
- 断点应该按设备尺寸定还是按内容定？你的项目里怎么落地？
  - 要点：按内容定，断点应出现在组件开始挤压或换行不自然的位置，而不是照抄某几款机型；落地时从窄到宽用 min-width 叠加样式做移动优先，并把临界宽度抽成一处定义供 CSS 与 JS 共用。
- 容器查询为什么不能查询祖先容器？这带来什么限制？
  - 要点：容器查询只能向下查询后代，不能向上查询祖先；所以容器元素必须放在合适的位置，否则组件读不到真正的可用宽度，只能退回媒体查询或让外层显式传入尺寸。
- CSS 里的断点和 JS 里的断点怎么保证只有一处定义？
  - 要点：统一用 matchMedia 监听断点变化，并把断点值集中定义在一处；更进一步把断点写成 CSS 自定义属性，再用 getComputedStyle 读回来给 JS 用，避免与 window.innerWidth 两处硬编码而不同步。

---

### Q13-016. CSS 预处理器与 CSS 原生嵌套有什么区别？变量、函数、mixin 的取舍？

**考察点**：CSS-first 配置，CSS 变量与预处理器变量，原生嵌套与 Sass 的差异，mixin 的不可替代性，色彩与数学函数，构建链路的成本

**参考答案**

先给结论：原生 CSS 已经吃掉了预处理器一半的价值——变量和嵌套都不再需要预处理器；但 mixin、循环、条件编译这三样原生还没有，而且短期内不会完全等价。所以新项目的判断标准是「是否真的需要 mixin 与逻辑生成代码」：不需要就直接用原生 CSS 加构建工具，需要就保留预处理器，不要两套变量体系并存。

先说变量，这是差异最大的一块。预处理器变量在编译期就被替换掉，是常量，运行期不可改变，不能在媒体查询里重新赋值。CSS 自定义属性是运行时的值，能被继承、能在媒体查询和容器查询里重新赋值、能被 JS 读写（getComputedStyle 读、element.style.setProperty 写），这三点决定了主题切换、用户偏好的动态响应、组件库的多主题能力几乎只能靠 CSS 变量实现。设计系统的 token 层应当是 CSS 变量而不是预处理器变量。预处理器变量更适合做「编译期的常量与计算」，比如生成一组间距刻度。

再说嵌套。原生嵌套的语义与 Sass 基本一致：嵌套的选择器默认是相对父选择器的后代关系，& 用于拼接，配合 & 拼接出的选择器优先级规则也与 Sass 对齐。差异在于原生没有 mixin、没有函数、没有循环与条件，而且嵌套选择器在规范里如何具体化（例如是否用 :is() 包裹父选择器）要以实现为准，稳妥做法是构建后核对展开产物。嵌套之外，Tailwind CSS v4 把配置搬进了 CSS，走 CSS-first 的写法，产物仍需要 Vite 或 PostCSS 参与构建，这本身就说明「纯 CSS」并不等于「没有构建步骤」。

mixin 是预处理器当下最不可替代的能力，因为原生 CSS 还没有块级复用原语。替代路径有三条：一是把复用的样式写成组件类，靠组合而不是靠宏；二是用 CSS 变量把差异参数化，一个组件类覆盖多个变体；三是用 @layer 做变体分组。条件编译与循环则几乎无法替代——生成一整套工具类或响应式断点集合，本质上是代码生成，原生 CSS 目前做不到。现代 CSS 虽然补上了自定义函数与一些函数式能力，但可用性与工程成熟度还不足以支撑复杂宏。

颜色与数学也已经被原生覆盖得差不多。color-mix() 取代了 Sass 的 mix 颜色函数，oklch() / oklab() 提供更均匀的感知色空间，relative color syntax 和 light-dark() 取代了手写两套主题变量，calc() / min() / max() / clamp() / round() / mod() 覆盖了绝大多数数值计算。

工程的取舍要看成本。保留预处理器的收益是成熟的 mixin 生态、团队既有习惯、代码生成能力；成本是多一次编译、IDE 与调试链路需要 source map、升级成本、以及与 CSS 变量并用时的心智负担。我的建议是：把 CSS 自定义属性确立为唯一的运行时 token 源，预处理器只做编译期的结构复用，不再引入第二套变量；新项目没有既有 mixin 资产时，优先原生 CSS 加 Lightning CSS 或 PostCSS，因为 Vite 8 已经把 Lightning CSS 设为默认压缩器，新语法会按项目的浏览器目标自动展开、加前缀和降级，兼容成本被工具链吸收了。最后提醒一点：降级不是无损的，oklch 转 rgb 是近似转换，颜色必须目视核对。

```css
/* 设计 token：运行时可改，是唯一真相源 */
:root {
  --space-2: 0.5rem;
  --brand: oklch(0.62 0.19 255);
}
.theme-dark { --brand: oklch(0.72 0.16 250); }

/* 原生嵌套替代 Sass 的 & 嵌套 */
.card {
  border-radius: 8px;
  &__title { font-size: 1rem; }
  &:hover { border-color: var(--brand); }
  @media (min-width: 768px) { padding: var(--space-2); }
}
```

**面试官追问**
- CSS 变量和预处理器变量的本质差别是什么？为什么主题切换只能靠前者？
  - 要点：预处理器变量在编译期就被替换，是常量、运行期不可改；CSS 自定义属性是运行时的值，能继承、能在媒体查询与容器查询里重新赋值、也能被 JS 读写，主题切换这类动态能力只能靠它。
- 你项目里有没有既用 Sass 又用 CSS 变量的地方？会带来什么混乱？
  - 要点：两套变量并存会让人分不清编译期常量与运行时 token，同一含义的间距和颜色出现两个来源，改主题时只改一处就出现不一致；应当确立 CSS 自定义属性为唯一运行时 token 源，预处理器只做编译期的结构复用。
- 什么情况下你会坚持保留预处理器而不是切到原生 CSS？
  - 要点：当项目确实需要 mixin、循环与条件编译这类原生还没有的块级复用与代码生成能力时保留；否则直接用原生 CSS 加构建工具，因为新语法可由 Lightning CSS、PostCSS 按浏览器目标展开、加前缀与降级。

### Q13-017. CSS 选择器有哪些？优先级怎么算？哪些属性可以继承？

**考察点**：层叠的完整顺序，specificity 计算规则，:is() :where() :has() 的特异度，可继承属性表，表单控件的 UA 样式

**参考答案**

先给结论：现代 CSS 的层叠顺序不是「优先级表」，而是四步：先看级联层（@layer），再看来源与重要性（作者、用户、动画、important），再看选择器特异度，最后才看源码顺序。只会背「ID > 类 > 标签」的人会在 @layer 和 :is() 上翻车。

级联层是第一道关。@layer 声明的层之间按声明顺序决定强弱，越靠后的层越强；而且「不在任何层里的样式」优先级高于所有层内样式——这是个反直觉但很实用的规则：把项目自己的样式统统放进最后一层，就可以干净地覆盖第三方未分层的样式，而不必依赖 !important。important 声明内部的顺序是反的：未分层的重要声明高于分层的重要声明。

第二步是来源与重要性：用户代理样式（浏览器默认）最低，然后是作者样式，然后是用户样式（用户通过扩展或设置注入），然后是动画，再次是 important 声明，最后是用户 important 声明。这个顺序意味着「用户强制颜色模式」和「浏览器可访问性设置」可以压过作者的样式，作者要显式覆盖就得用 important。

第三步是特异度。把选择器拆成三元组（ID 数，类与属性与伪类数，类型与伪元素数），按字典序比较。三个容易记错的点：:not()、:is()、:has() 自身不贡献特异度，而是取参数列表里最高的那个——所以 :is(#a, .b) 的特异度等于 ID 的特异度；:where() 永远贡献 0，这是它的核心价值：@layer reset, base, components, utilities; 之后，用 :where() 写重置规则可以让任何业务选择器轻松覆盖它，而不必堆 !important；伪元素算类型那一档；属性选择器与类选择器同档。

第四步是源码顺序，同特异度时后写的赢。这是 @layer 之前的唯一调节手段，也是「为什么我改了没生效」最常见的答案。

选择器类型上要掌握新的几类：逻辑伪类 :is() :where() :not() :has()，结构伪类 :nth-child() :nth-of-type() :first-child 与 :first-of-type 的区别（前者按元素在兄弟中的位置，后者按标签类型），表单状态伪类 :checked :disabled :invalid :user-invalid :placeholder-shown，伪元素 ::before ::after ::marker（配合 ::marker 可以给列表项定制标记）、::selection、::placeholder、::backdrop（配合 dialog 元素给原生弹窗加背景）。还有一条工程纪律：不要用 JS 给 DOM 批量打递增类名做样式开关，:has() 和 :nth-child 能覆盖大部分需求，且可读性更好。

继承方面，要背的是「哪些继承、哪些不继承」的判断，而不是整张表。常见的可继承属性有 color、font 及其子属性、line-height、text-align、text-indent、text-transform、letter-spacing、word-spacing、white-space、visibility、list-style、cursor、orphans、widows、quotes、tab-size。常见的不可继承属性有 display、position、top 等偏移量、width、height、margin、padding、border、background、overflow、opacity、transform、z-index、flex 与 grid 相关的所有属性、box-shadow、text-shadow。规律是：影响盒子本身的属性基本不继承，影响内容排版的属性大多继承。

继承上的实际坑有三个。第一，表单控件不继承字体，要显式写 font: inherit，否则不同浏览器下按钮和输入框的字体和字号会不一致。第二，opacity 不可继承，而 rgba 颜色的透明度是元素自身的——想做一个半透明容器并让内部文字保持不透明，必须用 rgba 颜色而不是 opacity。第三，visibility 可继承但可被子元素反向覆盖成 visible，于是会出现「父级 visibility: hidden 里有个可见子元素」的局部可见效果，这在实现「隐藏但保留一个标记」时有用但也容易被误用。

工程建议是：用 @layer 划分 reset、vendor、components、utilities 四层，用 :where() 写低优先级的基础规则，用语义化的类名表达状态而不是用后代选择器堆叠覆盖，:hover 只作用在能交互的元素上，并且尊重 prefers-reduced-motion。

```css
@layer reset, vendor, components, utilities;

@layer reset {
  *, *::before, *::after { box-sizing: border-box; }
  :where(body) { margin: 0; font-family: system-ui, sans-serif; }
}

@layer components {
  .btn { border-radius: 6px; }
  /* :where 让嵌套里的状态类可以被外部覆盖 */
  .btn:where(:hover) { background: var(--brand-hover); }
}
```

**面试官追问**
- 引入 @layer 后，你项目里靠 !important 覆盖第三方样式的地方该怎么迁？
  - 要点：把项目样式统一放进声明的最后一层，靠层序覆盖未分层的第三方样式，再逐条删掉 !important；基础层用 :where() 写以压低权重，业务选择器不必再靠权重硬拼。
- :is() 与 :where() 在特异度上的差别，在实际项目里分别怎么用？
  - 要点：:is() 取参数列表里最高的特异度，:where() 永远贡献 0；所以 :is() 用来在一组选择器中表达取最强的那条，:where() 用来写低权重的基础规则，让业务样式能轻松覆盖。
- 为什么给 body 写 font-family 之后，按钮里的文字还是不像预期的字体？
  - 要点：表单控件不继承字体，浏览器默认给它们设了自己的 UA 样式；必须显式写 font: inherit，或逐项设 font-family 与 font-size，才能让按钮与输入框跟随正文字体。

---

### Q13-018. 单行和多行文本溢出省略怎么实现？ellipsis 在哪些场景会失效？

**考察点**：text-overflow 三件套，line-clamp 多行方案，flex 子项 min-width，失效场景，text-wrap 新特性

**参考答案**

先给结论：单行省略是三个条件缺一不可——white-space: nowrap 禁止换行、overflow: hidden 裁掉溢出部分、text-overflow: ellipsis 在裁剪边缘画省略号，并且元素必须是一个块级容器。多行省略目前依赖 -webkit-line-clamp 配合 display: -webkit-box，标准草案中的 line-clamp 属性尚未普及，所以生产环境要按这个写法来。

单行的坑最多。第一个坑是父级是 flex 子项时，min-width 的默认值 auto 会让子项不收缩，于是溢出根本不发生，ellipsis 也就无从谈起，修法是给文本元素加 min-width: 0。第二个坑是元素为 inline 或 inline-block 时 text-overflow 不生效，规范要求它作用在块容器上。第三个坑是 white-space: nowrap 与 flex-wrap: wrap 混用：flex 容器换行和 nowrap 是两套机制，同时用会出现截断位置错乱。第四个坑是容器的 padding 会影响省略号的位置——text-overflow 是作用在内容盒边缘的，实际观感上省略号离边框会有一段 padding 距离，这不是 bug，但视觉上常被当成错位。第五个坑是父容器设了固定 height 而内容超出时，多行省略会因为 overflow 计算异常而失效。

多行的写法是：display: -webkit-box、-webkit-box-orient: vertical、-webkit-line-clamp: 2、overflow: hidden。几个限制要知道：它依赖 -webkit-box 这个旧 display 值，与 display: flex 或 display: grid 冲突；必须配 overflow: hidden 才生效；line-clamp 生效后省略号由浏览器绘制；元素高度由行数决定，不要再写死 height，否则不同字体下行高不同会裁错；文本里的换行符会影响行数计算。标准化的 line-clamp 属性正在推进，各浏览器支持度不一，落地前要按项目的浏览器矩阵确认，不要想当然地只写标准写法。

失效场景还包括：文本在图片上叠加时省略号会跟着图片裁剪一起动；表格单元格里的省略需要配合 table-layout: fixed 与明确的 max-width，否则表格会按内容撑开；以及用 JavaScript 二次处理时容易与原生 ellipsis 打架。

工程上还有一个常被忽略的需求：既要控制行数又希望省略号出现的位置更自然，可以用 text-wrap: balance 让标题的换行更均衡、用 text-wrap: pretty 减少孤行，这两个新特性在逐步被浏览器实现。另外可以在保留 overflow: clip 的前提下用 overflow-clip-margin 做出渐隐裁剪效果，但这是纯视觉处理，真实文本依然完整存在。

最后回到可访问性：视觉上截断，DOM 里仍是完整文本，屏幕阅读器会读全文，这对无障碍和 SEO 都是好事，所以不要用 JS 把文本真正裁掉；反过来，如果用 aria-label 覆盖了可见文本，就会造成视觉与朗读不一致。

```css
.clamp-1 {
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.clamp-3 {
  display: -webkit-box;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 3;
  overflow: hidden;
  /* 不要写死 height，字体会影响行高 */
}

.title { text-wrap: balance; }
```

**面试官追问**
- 为什么 flex 布局里的文本加 text-overflow: ellipsis 不生效？
  - 要点：Flex 子项的 min-width 默认是 auto，最小尺寸不小于内容的 min-content 宽度，元素根本不收缩，溢出就不发生；给文本元素加 min-width: 0 才能真正触发裁剪。
- 多行省略在不同字体和不同缩放比例下为什么会错位？
  - 要点：-webkit-line-clamp 依赖 display: -webkit-box 与固定行数，行高随字体与缩放变化，若同时写死了 height 就会裁错行；正确做法是不写死高度由行数决定，并注意文本里的换行符会影响行数计算。
- 用 JS 裁文本和用 CSS 省略，在可访问性和 SEO 上分别有什么差别？
  - 要点：CSS 省略时 DOM 里仍是完整文本，屏幕阅读器会读全文、搜索引擎也能索引，对无障碍与 SEO 更好；JS 真正裁掉文本会丢失内容，朗读与收录都受影响，用 aria-label 覆盖可见文本还会造成视觉与朗读不一致。

---

### Q13-019. 用 CSS 画三角形的原理是什么？还有哪些纯 CSS 图形技巧？

**考察点**：border 造三角的原理，clip-path 与 mask，box-shadow 被裁剪的坑，transform 变形与内容隔离，@property 动画

**参考答案**

先给结论：CSS 画三角形的原理是「用一个零尺寸的盒子加上四条不同宽度、不同颜色的 border，border 与背景之间的斜边自然构成三角形」。原理并不神秘，代价是只能画四种朝向的简单形状、没法加圆角、阴影也加不上；形状需求稍微复杂一点就应该换 clip-path 或 mask，再复杂就该用 SVG。

讲清 border 三角。元素宽高设为 0，只有 border 有宽度，此时四条边的斜边相交就形成菱形，把朝外的三条 border 设为 transparent，剩下的那条就是三角形。上下三角与左右三角本质相同，区别只是保留哪一条边。它有几个真实限制：一是没法直接加 border-radius，圆角化会出现「四个角的直角漏出来」和斜边被圆角切出的缺口，常见解法是外层用 clip-path 裁一个圆角形状、内层用 border 三角拼；二是 box-shadow 加不上，因为阴影画在盒子边界而盒子是零尺寸的；三是 border 不参与命中测试，透明的那条边区域点不到，需要 pointer-events: none 处理。

clip-path 是现代替代。它用 polygon() 描述任意多边形、用 circle()、ellipse() 做形状裁剪，形状与元素尺寸解耦，可以任意组合，也能和 border-radius 一起用。代价有两个必须记住：clip-path 会把 box-shadow 一起裁掉——因为阴影本来就在盒子轮廓之外，裁剪后阴影自然消失，要保留阴影得改用 filter: drop-shadow()，它作用于最终渲染结果的轮廓，形状阴影它都能跟随；二是 clip-path 区域之外依然可以命中鼠标（视觉上没了但还能点到），需要配合 pointer-events。

其它纯 CSS 图形技巧值得掌握。圆与椭圆是 border-radius: 50%。梯形和平行四边形靠 transform: skew()，注意 skew 会连带把内容一起斜掉，通常要拆成两层，外层做形变、内层反向抵消。箭头除了 border 三角，还可以把正方形旋转 45 度做成。分割线用 linear-gradient 的硬色标。聊天气泡是圆角加一个 border 三角的组合。加载动画最省事的是 conic-gradient 配合 mask 抠成圆环，纯 CSS、无需图片。骨架屏用 linear-gradient 加 background-position 动画，配合 background-size 控制条纹宽度。图表类的环形进度用 conic-gradient 加 @property 注册自定义属性，这样角度才能被平滑过渡（自定义属性默认不可动画，注册成 <angle> 或 <percentage> 后即可）。网格背景用 repeating-linear-gradient。

工程上的判断标准很清楚：装饰性的小图形（箭头、分隔线、骨架屏）用 CSS 做最划算；需要复杂轮廓、多状态、或者需要被搜索引擎和无障碍工具理解的插画用 SVG，因为 SVG 能无损缩放、能跟随 currentColor 变色、能加 title 描述，CSS 画出来的东西对这些一概没有。另外要记住打印场景：很多浏览器在打印时会默认去掉背景图和渐变，依赖背景色的图形可能在打印稿里消失。

```css
/* border 三角：零尺寸盒子 + 保留一条边 */
.arrow-down {
  width: 0;
  height: 0;
  border: 8px solid transparent;
  border-top-color: currentColor;
}

/* clip-path 任意形状；阴影改用 drop-shadow */
.badge {
  clip-path: polygon(0 0, 100% 0, 100% 100%);
  filter: drop-shadow(0 2px 4px rgb(0 0 0 / .2));
}

/* 可动画的环形进度：注册自定义属性 */
@property --progress {
  syntax: '<percentage>';
  inherits: false;
  initial-value: 0%;
}
.ring {
  background: conic-gradient(var(--brand) var(--progress), #eee 0);
  transition: --progress .6s ease;
}
```

**面试官追问**
- 为什么给 border 三角加 box-shadow 没有效果？该换什么？
  - 要点：阴影画在盒子边界上，而 border 三角的盒子宽高为 0，边界退化成一个点，阴影无从附着；改用 filter: drop-shadow()，它作用于最终渲染结果的轮廓，能跟随三角形形状。
- transform: skew 做梯形时怎么保证里面的文字不变形？
  - 要点：skew 会连带把内容一起斜掉，通常拆成两层，外层做形变、内层用反向 skew 抵消；也可以用 position: absolute 把内容移出被变换的父级。
- 什么情况下你会放弃 CSS 画图而改用 SVG？
  - 要点：需要复杂轮廓、多状态、或要能被搜索引擎与无障碍工具理解的插画时用 SVG，它能无损缩放、跟随 currentColor 变色、还能加 title 描述；装饰性小图形则用 CSS 更划算。

---

### Q13-020. 如何实现视差滚动效果？CSS 方案与 JS 方案的取舍？

**考察点**：视差原理，transform 与 scroll 监听，position: sticky 多层，background-attachment: fixed 的问题，prefers-reduced-motion

**参考答案**

先给结论：视差的本质是「不同深度的层以不同速度移动」，现代实现有三条路——纯 CSS 的 scroll-driven animation（最省）、CSS 加少量 JS 的 transform 驱动（最可控）、以及 position: sticky 的多层滚动容器（兼容最好但设计受限）。background-attachment: fixed 看着最省事，实际上是移动端兼容最差、性能最差的一种，应该避开。

先说 background-attachment: fixed。它让背景固定在视口，滚动时内容动而背景不动，代码只有一行。但它有两个硬伤：一是移动端浏览器基本不支持或表现异常（iOS 上等于失效），二是在滚动过程中背景要持续重绘，大面积背景图时开销明显。所以它只适合极简的桌面场景。

第二条路是 sticky 多层。把不同速率的层放进各自的滚动容器，用负边距让它们错位滚动，滚动时靠 sticky 形成视差。优点是零 JS、滚动完全跟手、性能好、兼容广；缺点是布局要精心设计（每个层的负边距、层高都要手算），而且多层嵌套滚动容器在移动端会有滚动冲突。它更像是设计固定、不能动态调节的场景。

第三条路是主流做法：JS 监听 scroll，用 requestAnimationFrame 把滚动进度换算成每一层的 transform: translate3d(0, y, 0)。要用 transform 而不是 top，否则每帧都触发布局重排；要用 passive: true 的监听器；读 scrollY 之后立刻写样式，不要在同一帧里交替读写；页面滚动加上 transform 偏移时要给容器加额外的滚动高度，否则最后一层滚不到。transform 会创建层叠上下文，页面上的 position: fixed 元素会突然相对它定位，这种布局要特别小心。

最新的第四条路是 scroll-driven animation，把滚动进度直接作为动画时间轴，完全不需要 JS，主线程零参与，滚动卡顿时浏览器还能自己做进度补偿。这是目前最优雅的方案，细节见本章最后一题。

工程上必须补三件事。第一是可访问性：视差属于强制运动，容易引发前庭不适，必须用 @media (prefers-reduced-motion: reduce) 关闭或改成纯淡入淡出；第二是性能：只在视口内才启用动画，用 IntersectionObserver 判断元素是否可见，不可见时直接关闭，避免整页几十个层同时动；第三是收益判断：视差在营销页的 hero 区域值得做，在长列表、长文档页面里收益很低而成本很高，因为用户主要在读文字，不该让背景乱动。另外移动端浏览器的地址栏收起会改变视口高度，滚动到底部的计算要留出余量。

选型结论：能用原生 scroll-driven animation 就用；需要精细控制、且要兼容到较老浏览器时用 transform 加 rAF；要极致跟手又不想写 JS 时用 sticky 多层；background-attachment: fixed 只在没有移动端要求的内部工具里用。

```css
/* 视差层：只用 transform，不碰 top/left */
.parallax__layer {
  will-change: transform;
  transform: translate3d(0, var(--offset, 0px), 0);
}

/* 关闭视差时彻底移除 transform，避免残留的层叠上下文 */
@media (prefers-reduced-motion: reduce) {
  .parallax__layer { transform: none; will-change: auto; }
}
```

```js
// 用 rAF 合并滚动回调，避免每帧多次写样式
let ticking = false;
function onScroll() {
  if (ticking) return;
  ticking = true;
  requestAnimationFrame(() => {
    const y = window.scrollY;
    document.documentElement.style.setProperty('--offset', (y * 0.3) + 'px');
    ticking = false;
  });
}
window.addEventListener('scroll', onScroll, { passive: true });
```

**面试官追问**
- 为什么视差要用 transform 而不是 top？两者在性能上差多少？
  - 要点：top 属于会触发布局重排的属性，每帧都要重算布局，页面越复杂越贵；transform 走合成阶段、不触发布局与重绘，配合 translate3d 还能强制提升图层，并用 requestAnimationFrame 合并写回。
- 视差对有前庭功能障碍的用户意味着什么？你会怎么实现降级？
  - 要点：视差属于强制运动，容易引发前庭不适；降级要用 prefers-reduced-motion 媒体查询把位移动画关掉、改成纯淡入淡出或静态呈现，并配合 IntersectionObserver 在不可见时停掉动画。
- background-attachment: fixed 在移动端为什么失效，替代方案是什么？
  - 要点：移动端浏览器基本不支持或表现异常，iOS 上等于失效，且滚动时背景要持续重绘，大面积背景图开销明显；替代方案是原生 scroll-driven animation，或 JS 监听 scroll 配 requestAnimationFrame 与 transform。

---

### Q13-021. CSS 作用域隔离怎么做？Shadow DOM 的代价是什么？

**考察点**：命名约定与 BEM，CSS Modules 的构建期隔离，Shadow DOM 的样式与事件封装，@scope 的现状，设计系统的变量穿透

**参考答案**

先给结论：CSS 本身没有作用域，隔离靠三类手段——构建期重命名（CSS Modules、框架的 scoped 编译）、运行期封装（Shadow DOM）、以及人工约定（BEM、命名空间前缀）。选型取决于你要隔离的是「自家组件之间」还是「第三方样式与自家样式」：前者用 CSS Modules 或框架的 scoped 就够，后者才需要 Shadow DOM。

先说最轻的方案：命名约定。BEM 用 block__element--modifier 的结构，配合唯一前缀，适合营销页和没有构建工具的项目。它的代价完全靠人守，出错时排查困难，而且无法阻止第三方样式覆盖自有样式，只能降低概率。

CSS Modules 是工程上最稳的默认解。构建期给类名加唯一哈希，冲突在构建阶段就不可能发生，SSR 友好、零运行时开销、调试时可以用 sourcemap 或保留可读名。缺点是类名不可读，DOM 上看到的是哈希串，排查时要靠工具还原；另外它只隔离自家样式与自家样式，仍然挡不住全局 reset 或第三方样式对你的组件产生影响，所以组件库通常还要配合 CSS 变量把外部样式引入。

Shadow DOM 提供真正的封装：把子树挂到 shadow root 里，页面样式进不去，组件内部样式也出不来。代价有七条，都很实际。第一，全局样式不穿透，reset、字体、主题变量全部失效，必须在 shadow 内部重新引入一份样式，现代做法是用 constructable stylesheet 把公共 reset 放进 adoptedStyleSheets 共享，而不是每个实例复制一份。第二，好消息是 CSS 自定义属性会穿透继承，所以主题和设计 token 用 CSS 变量传递是可行且推荐的做法。第三，事件会被重定向：外部监听器在 shadow 内部事件上收到的是宿主元素，而不是真正的目标，需要用 event.composedPath() 取到真实节点。第四，slot 投影的内容要用 ::slotted 才有样式。第五，表单控件、焦点轮廓、滚动条的样式化受限制，宿主可以设置一些表单关联属性但细节多。第六，SSR 需要声明式 Shadow DOM 或者在 hydration 时按正确顺序 attachShadow，顺序错了会出现闪烁或事件失效。第七，closed 模式会让外部脚本和测试工具无法访问 shadowRoot，排查困难，建议用 open。

@scope 是规范在推的原生作用域方案，能限定规则作用范围，在实现上比 Shadow DOM 轻。但它目前仍是实验性特性，浏览器支持不完整，不能作为生产依赖，可以用于实验或配合构建工具做 polyfill 式的降级。

Vue 的单文件组件用 scoped 属性做编译期隔离，React 生态常用 CSS Modules 或者零运行时的 CSS-in-JS 方案（例如编译期抽取样式的做法）。设计系统组件库的标准做法是：内部用 CSS Modules 保证不互相污染，对外只暴露 CSS 变量作为主题接口，必要时用 Shadow DOM 配合 ::part 暴露有限的样式控制点。

微前端是另一个需要隔离的场景：不同子应用的技术栈和样式互相污染。这时要么用 Shadow DOM 做硬隔离，要么用 CSS Modules 加严格的命名空间加 @layer 把子应用的样式分层，避免互相覆盖。

```html
<!-- Shadow DOM：样式与事件双封装 -->
<div id="host"></div>
<script type="module">
  const host = document.querySelector('#host');
  const root = host.attachShadow({ mode: 'open' });
  root.innerHTML = '<style>.box{padding:8px}</style><button class="box">ok</button>';
  // 外部拿真实节点要靠 composedPath
  document.addEventListener('click', (e) => {
    const real = e.composedPath().find((n) => n?.classList?.contains('box'));
    console.log('真实目标', real);
  });
</script>
```

**面试官追问**
- Shadow DOM 内部拿不到全局 reset，你会在工程上怎么处理？
  - 要点：全局样式不穿透进 shadow root，reset、字体与主题变量都会失效；做法是用 constructable stylesheet 把公共 reset 放进 adoptedStyleSheets 共享，而不是每个实例复制一份，同时用 CSS 自定义属性穿透传入主题 token。
- 事件重定向会带来什么问题？有没有标准解法？
  - 要点：shadow 内部的事件冒泡到外部时 target 会变成宿主元素而不是真实节点，直接读 event.target 拿不到内部元素；标准解法是用 event.composedPath() 取出完整路径来定位真实节点。
- 什么场景下你会用 Shadow DOM，什么场景下坚决不用？
  - 要点：隔离第三方样式与自家样式、或做需要真正封装的组件时用；隔离自家组件之间用 CSS Modules 或框架的 scoped 就够，若组件依赖全局 reset、需要表单控件样式化或对 SSR 顺序要求高，则坚决不用。

---

### Q13-022. 滚动驱动动画（scroll-driven animation）能做什么？适合什么场景？

**考察点**：animation-timeline，scroll() 与 view()，scroll-timeline，animation-range，渐进增强与降级，可访问性

**参考答案**

先给结论：滚动驱动动画把 CSS 动画的时间轴从「文档时间」换成「滚动进度」，让动画由滚动位置直接驱动，不需要一行 JS 监听，也不占用主线程。它最适合进度指示、视差、进入视口的揭示动画、以及滚动叙事这四类场景；不适合需要精确时长、需要手势打断、或元素本身不滚动的场景。

机制上只有两个时间轴。scroll() 表示某个滚动容器的滚动进度，scroll(root block) 指页面滚动容器的块轴进度，scroll(nearest block) 指最近的祖先滚动容器；view() 表示元素自身在滚动容器可视区域中的位置。配合 animation-range 可以只取进度的一部分，例如 animation-range: entry 0% cover 40% 表示从元素刚进入视口到滚动过它 40% 的这一段，这也是揭示动画的标准写法。想要为某个容器单独定义时间轴，用 scroll-timeline-name 命名，再在动画上写 animation-timeline 引用；视图时间轴对应 view-timeline-name 与 view-timeline-inset，后者用来控制元素进入视口的判定区域。关键帧仍然是普通的 @keyframes，里面的百分比对应的是进度而不是时间。

最适合的场景有四类。第一是阅读进度条，这是最实用也最省事的：给进度条设置 animation-timeline: scroll(root block)，关键帧里把 scaleX 从 0 走到 1，一行 JS 都不需要，而且它天然跟手，不会因为主线程忙而掉进度。第二是视差，滚动进度直接映射到 translateY。第三是揭示动画，元素进入视口时淡入上移，用 view() 加 animation-range: entry 10% cover 30% 就能实现，比 IntersectionObserver 加 class 的方案更精确，而且不受主线程拥堵影响。第四是滚动叙事，用 sticky 定位配合进度时间轴，可以做出时间轴式的图文讲解。

相比 JS 方案的收益是实打实的：没有 scroll 事件回调、不触发布局与重绘、动画跑在合成路径上、主线程忙于业务逻辑时滚动动画依然流畅；滚动掉帧时浏览器会自己补偿进度，而 JS 方案会丢帧漂移。

代价和边界同样要说清。第一，只有 0% 到 100% 的进度，没有「等 300 毫秒」这种绝对时序，需要用 animation-timing-function 控制曲线形状，复杂的多段时间编排仍然要靠 JS 或多个动画叠加。第二，它必须依附于一个真实的滚动容器：overflow: hidden 的容器不产生滚动进度，页面内容不足一屏时进度条会停在某个中间位置。第三，兼容性要按项目的浏览器矩阵逐条核对，主流内核实现进度并不完全一致，落地前要实测而不是照抄示例。第四，可访问性：滚动驱动动画属于强制运动，必须用 @media (prefers-reduced-motion: reduce) 提供降级，哪怕降级方案只是让它静态显示。第五，打印和导出 PDF 时进度通常是某个中间态，需要单独处理。

渐进增强的做法是把它当增强而不是依赖：用 @supports (animation-timeline: scroll()) 包住动画声明，不支持时回落到 IntersectionObserver 加 class 的经典方案，两套实现共用同一份视觉规范。工程上还要注意 animation-timeline 与 scroll-behavior: smooth、scroll-snap 的组合行为，以及一个时间轴被多个元素引用时是否共享同一个 timeline。

最后把这几件事的分工理清：View Transitions 负责页面之间的大块转场，scroll-driven animation 负责滚动过程中的连续映射，IntersectionObserver 负责「是否进入视口」这类布尔判断而不是动画进度。三者各管一件事，不要用 IntersectionObserver 去驱动连续动画，也不要拿 View Transitions 去模拟视差。

```css
/* 阅读进度条：纯 CSS，零 JS */
.progress {
  position: sticky;
  top: 0;
  height: 3px;
  transform-origin: left center;
  transform: scaleX(0);
  animation: grow linear both;
  animation-timeline: scroll(root block);
}
@keyframes grow { from { transform: scaleX(0); } to { transform: scaleX(1); } }

/* 元素进入视口时揭示 */
.reveal {
  opacity: 0;
  translate: 0 24px;
  animation: reveal linear both;
  animation-timeline: view();
  animation-range: entry 10% cover 30%;
}
@keyframes reveal { to { opacity: 1; translate: 0 0; } }

/* 不支持时回落 */
@supports not (animation-timeline: scroll()) {
  .reveal { opacity: 1; translate: none; }
}
@media (prefers-reduced-motion: reduce) {
  .reveal { opacity: 1; translate: none; animation: none; }
}
```

**面试官追问**
- 滚动驱动动画和 IntersectionObserver 驱动的动画，精度和性能上各有什么差别？
  - 要点：滚动驱动动画由浏览器滚动进度直接驱动、跑在合成路径上，不占主线程，滚动掉帧时浏览器还能自行补偿进度；IntersectionObserver 只给出是否进入视口的布尔判断，阈值与缓动都要自己实现，精度更粗。
- animation-timeline 在什么情况下会失效或者停在中间状态？
  - 要点：它必须依附真实的滚动容器，overflow: hidden 的容器不产生滚动进度，页面内容不足一屏时进度条会停在中间位置；打印与导出 PDF 时也通常停在某个中间态，需要单独处理。
- 你的项目里哪一处最适合用滚动驱动动画？怎么验证它真的比 JS 方案更顺？
  - 要点：阅读进度条与进入视口的揭示动画最省，天然跟手且不受主线程拥堵影响；验证时在同一设备上对比两种方案的掉帧与进度偏差，用 animation-range 校准区间，并确认不支持时能回落到 IntersectionObserver 方案。

---

> 本章部分题干参考自 [febobo/web-interview](https://github.com/febobo/web-interview)（JS每日一题 社群维护的前端面试题库，其声明允许注明出处后转载）；答案、追问与取舍分析为本库原创重写。
