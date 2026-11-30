# 第 03 章 浏览器原理与 Web 平台

> 本章共 25 题，覆盖：关键渲染路径与重排重绘、合成层提升与层爆炸、事件流与事件委托、passive 与默认行为、页面加载与导航生命周期、存储体系与 Cookie 属性、IndexedDB 封装、Web Worker 家族、Service Worker 与 Cache API、离线能力、SSE / WebSocket / WebTransport 选型、View Transitions、WebGPU、Shadow DOM 与插槽、CSP 与 XSS / CSRF 防御链路、剪贴板与拖拽 API、资源提示策略。建议投入 6~8 小时。

---

### Q03-001. 浏览器从收到 HTML 字节到用户看见第一屏，中间到底经历了什么，哪一步最可能是瓶颈？

**考察点**：关键渲染路径、HTML 解析、样式计算、布局、绘制、合成、渲染阻塞资源

**参考答案**

浏览器把「拿到 HTML 字节」到「像素上屏」拆成五步：解析、样式计算、布局、绘制、合成。前四步都在渲染主线程上串行执行，只有合成的最后一步能被甩到合成器线程，因此判断性能问题时第一步永远是先分清「哪一步的耗时条最长」，而不是凭感觉猜。

解析阶段从 HTML 到达浏览器就开始，并且是流式的：tokenizer 边收字节边构造 DOM，不必等整份文档下载完。这里有三个高频阻塞点。一是样式表，`<link rel="stylesheet">` 的 CSSOM 构造会阻塞后续脚本执行，但本身不阻塞 HTML 解析；而 `<script>` 默认是同步的，下载加执行期间解析器完全停住，`defer` 会等到解析完成按顺序执行，`async` 则下载完立刻执行且顺序不确定；CSS 里的 `@import` 更麻烦，它引入的样式表要等父样式表解析完才知道内容，会推迟整条样式链的可用时间。二是 `document.write`，它会阻塞解析器并冲掉已建好的文档，现代业务代码应该完全避免。

样式计算阶段要为每个元素匹配选择器、算出自增属性（继承、层叠、优先级、层叠层）。它的复杂度近似「元素数乘规则数」，所以 `*`、超长后代选择器、全局通配符重置这类写法在这里被放大。布局阶段计算几何信息并输出绝对坐标，它依赖文档流，任何上游尺寸变化都会让下游重算，inline 元素、float、flex、grid 容器都是重排高发区。绘制阶段把元素转成绘制指令列表交给栅格线程光栅化，阴影、圆角、滤镜、文本抗锯齿在这里吃 CPU。合成阶段把各层纹理拼成最终帧，transform 与 opacity 属于「只合成」属性，改它们通常能绕开重排和重绘。

判断卡在哪一步不要靠猜：打开 DevTools Performance 面板录制一次首屏，看 Recalc Style、Layout、Paint 三条火焰图的条带长度，长条就是瓶颈。典型结论有三个：CSS 阻塞导致脚本晚启动、一个大同步脚本吃掉首帧、首屏图片过大导致绘制吃紧。对应杠杆分别是内联关键 CSS、拆包并把非必要脚本延后到首帧之后、用合适尺寸与格式的图并给图片预留尺寸避免布局抖动。

常见的坑是「首屏慢等于网络慢」。网络只负责把字节送到，后面五步每一步都可能比下载更贵，而前端真正能控制的恰恰在后两步之外。

**面试官追问**
- 如果给你一个首屏 LCP 明显偏高的页面，你的排查顺序是什么？
  - 回答：结论是先把 LCP 拆开归因再改代码，否则会一直在错方向上优化。我先用 PerformanceObserver 订阅 largest-contentful-paint 确认 LCP 元素是哪一块，这决定后面查图片链路还是查文本渲染。再在 Performance 面板录一次首屏，看 Recalc Style、Layout、Paint 三条火焰图哪条最长，把瓶颈钉在样式计算、布局还是绘制上。随后把总时长切成 TTFB、资源下载、渲染阻塞三段，分清是网络慢还是主线程慢。落地时按设备档位、地区、页面类型切样本，找出劣化集中的一档，改完用同口径 p75 验证。边界是实验室录制只用于定位，验收必须回到线上真实用户数据。
- `defer`、`async`、`type="module"` 三者对解析阻塞的影响分别是什么？
  - 回答：结论是三者都不阻塞 HTML 解析，差别在执行时机和顺序。defer 脚本等解析完成后按文档里的出现顺序依次执行，适合有先后依赖的场景；async 脚本下载完立刻执行，顺序不确定，适合彼此独立的统计埋点；type=module 默认就是 defer 语义，同时天然模块化、作用域隔离、支持顶层 await，且只下载一次依赖图。落地时我按依赖关系选：有依赖链用 defer 或 module，互不相关且不阻塞首屏用 async。边界在于不阻塞解析不等于不占用主线程，脚本体量过大时执行本身仍会推迟首屏渲染，那时应该拆包而不是纠结属性。
- 为什么把 CSS 放进 HTML 比放在外部文件更快，这是不是绝对成立？
  - 回答：结论是不绝对，要看访问场景。内联 CSS 省掉一次请求往返，关键样式能更早可用，所以首访通常更快；但它让 HTML 变大，且这部分样式无法被单独缓存，重复访问时反而更慢。外部文件虽多一次往返，却能被浏览器长期缓存并在多次导航间复用，命中缓存后几乎是零成本。我的取舍是只内联首屏真正决定视觉的少量规则，其余保留外部文件并配合 preload 或缓存协商；如果是营销落地页这种首访为主的页面，内联收益明显，如果是工具型应用这种复访为主的，外链加长缓存更划算。边界是内联内容无法被 CDN 缓存共享，要评估这点再定。

---

### Q03-002. 重排和重绘分别由什么触发？代价如何排序？线上遇到卡顿怎么定位？

**考察点**：重排触发条件、重绘触发条件、强制同步布局、层叠上下文、批量读写

**参考答案**

结论先给：代价从高到低是「重排 > 重绘 > 只合成」，而绝大多数 DOM 卡顿的根因不是「改样式多」，而是代码在读写混合的循环里逼浏览器同步计算布局。

重排（reflow，也叫 layout）触发于几何信息发生变化，典型来源有四类：一是直接改尺寸与位置类属性，比如 width、height、padding、margin、border、font-size、line-height；二是内容变化导致尺寸变化，文本换行、图片没写尺寸导致加载后撑开容器；三是 DOM 结构变化，增删节点、写 innerHTML、重排列表顺序；四是改变影响布局的属性，display、flex-direction、position、grid 模板、writing-mode。重绘触发于外观变而几何不变，比如 background-color、color、border-color、box-shadow、text-shadow、切换背景图。只合成则只有 transform 和 opacity 这类只影响最终变换的属性。

真正的坑叫强制同步布局（layout thrashing）。脚本一旦读取 offsetWidth、offsetTop、getBoundingClientRect()、scrollTop，或者对元素调用 getComputedStyle() 拿几何值，浏览器就必须立刻把挂起的样式失效和布局算完才能回答；如果紧接着又改样式，就形成「写—读—写—读」的循环，每轮强制一次完整布局，代价与元素数成正比。反模式是循环里先读 offsetTop 再写 style.top，看起来只改一个元素，实际每次迭代都触发一次全文档布局。

定位手段有三个。Performance 面板录制最直观，会看到大量粉色 Layout 条带夹杂在黄色 Recalc Style 条带之间；可以在 console 里给可疑读取点计时，`console.time(); el.offsetHeight; console.timeEnd();`，耗时不为零就说明发生了强制同步布局；也可以用 PerformanceObserver 监听 longtask，把长任务与业务代码对应起来。

修复思路是三条：把读操作批量提到写操作之前，形成「一轮读、一轮写」的两段式；把测量放进 requestAnimationFrame 回调或 ResizeObserver 回调，此时上一帧布局已提交，读到的值是稳定的；能用 transform 表达位移就别改 top 和 left。顺带一个边界：并非所有改样式都会触发全局重排，脱离文档流的元素（position: fixed、脱离流的 absolute）以及只影响绘制的属性不会引起大范围重排；批量修改时切换 class 通常优于逐条写 style 属性，因为前者只让样式失效一次。

把改动按代价分档，排查时从轻到重试：改 `transform`、`opacity` 只触发合成；改 `background`、`color`、`box-shadow` 是纯重绘；改 `width`、`top`、`font-size` 触发重排并连带重绘，其中 `font-size` 会让整段文本重新断行、下游兄弟节点一起重算；改 `display`、`flex-direction` 这类布局属性则是大范围重排。

验证用三个面板串起来：Performance 录制一段交互，看 Main 轨道里 Layout、Recalc Style、Paint 三条条带谁最长；Rendering 打开 Paint flashing，重绘区域会闪红边，能看出改一个颜色却让整块列表重绘；FPS 表用来对齐掉帧时刻。

**面试官追问**
- 怎么在不改业务代码的前提下先判断页面里存在强制同步布局？
  - 回答：结论是不改代码也能拿到结论，办法是制造一个可观测的对照。我的做法是先在 Performance 面板录制一段交互，看 Main 轨道里是否出现密集的 Layout 条带插在 Recalc Style 条带之间，这种交错就是读写混合的信号；再开 Paint flashing 看重绘范围，判断代价集中在哪一块区域，把嫌疑缩到具体组件。同时用 PerformanceObserver 监听 longtask，把长任务时间戳与交互时刻对齐，确认卡顿是否和滚动、输入回调同期发生。还可以用 DevTools 的 Sources 面板全局搜索 offsetTop、getBoundingClientRect 这类几何读取，列出可疑读取点清单。边界是录制会改变性能表现，定位结论仍要回线上交叉验证。
- `transform: translateX()` 和改 `left` 都能移动元素，为什么前者更适合做动画？
  - 回答：结论是动画场景必须用 transform，因为二者触发的是渲染流水线的不同阶段。left 是几何属性，每改一次都要重跑布局并连带下游元素重算，连续多帧就是连续多次重排，元素一多直接掉帧；transform 只作用于合成阶段，浏览器把元素当纹理做矩阵变换，不触发重排重绘，帧率能稳在刷新率上限。落地时我统一用 translate 加 transform，配合 CSS transition 或 Web Animations API，并且只动合成属性。边界是 transform 不影响文档流，同级元素不会跟着让位，布局位置不会随动画变化，若业务依赖真实的元素占位变化就不能用它替代。
- 什么情况下重排反而比提升合成层更划算？
  - 回答：结论是当改动小、范围可控、且结果需要真实影响文档流时，一次重排远比提层划算。提升合成层要额外付出三笔账：一份与内容像素面积成正比的纹理显存、合成器向 GPU 提交小纹理的调度开销、以及层数失控后可能出现的帧率反降；而小范围重排只是把本来就要算的布局算了一遍，代价可控。落地时我会先估算涉及元素数与几何变化范围，如果只有几十个元素在局部容器内调整尺寸，一次重排通常在毫秒级，直接改更省事。边界是频繁或大面积的重排仍然昂贵，那种场景下减少节点数量往往比提层更有效，长列表优先上虚拟滚动。

---

### Q03-003. 什么是合成层提升？什么操作会导致「层爆炸」？怎么排查？

**考察点**：合成层、will-change、层爆炸、显存占用、GPU 时间

**参考答案**

结论：每个合成层在 GPU 侧都要占一份纹理内存，层数失控会让「更流畅」变成「更卡顿」。合成层不是越多越安全，它是优化手段而不是目的。

先厘清哪些操作会创建合成层：显式声明 `will-change: transform` 或 `will-change: opacity`；使用 3D 变换（translateZ、perspective）或 `transform-style: preserve-3d`；`position: fixed`、`sticky` 在多数情况下会创建新的层；CSS 过渡或动画在合成属性上运行时浏览器会做加速；`z-index` 与 `opacity` 小于 1 会创建层叠上下文并常常伴随层提升；`filter`、`backdrop-filter`、`mask`、`clip-path` 本身需要离屏渲染，天然带一层。

层的价值在于合成阶段只做纹理变换，不触发重排和重绘，所以 transform 与 opacity 动画可以稳定在刷新率上限。但层的代价有三项：每层一份纹理，内存与该层内容的像素面积成正比；层数多时合成器要向 GPU 提交大量小纹理，绘制调用激增，CPU 侧的合成调度本身变成瓶颈；层叠顺序变化时，原本被完全遮挡的内容也可能必须被绘制。

「层爆炸」就是滥用的结果：给长列表的每一项都加 `will-change: transform`，每一项都变成独立纹理，滚动时合成器要合成几十上百个纹理，帧率不升反降，内存多出几十 MB。视差滚动、卡片墙、滚动驱动的进场动画是重灾区。

排查方法：DevTools 的 Layers 面板（或 Frames 视图）能列出每个合成层的名称、内容尺寸和内存估算，判断标准是层内存总和是否接近甚至超过页面内容本身的量级，大出一两个屏幕面积就值得怀疑；Performance 面板里如果 Paint 与 Layout 都很短、但合成与 GPU 时间占比很高，说明确实是合成侧瓶颈。另一条经验法则是不要用 `will-change` 做「预防性优化」：它在动画开始前加上、结束后移除才合理，常驻声明等于一直占着层不释放。

正确做法是先确认真的是合成瓶颈，再只提升少数必要元素；长列表优先用虚拟滚动减少节点数量，这比加 `will-change` 有效一个量级；能用 opacity 就不用 filter，因为 filter 需要离屏渲染整层，代价明显更高；动画结束后用 `animationend` 监听把 `will-change` 移除。

复现层爆炸的实验很短：给两百条列表项统一加上 `will-change: transform`，Layers 面板里层数从个位数涨到两百多层，每层内存估算加起来数倍于页面本身；再录制滚动，Paint 和 Layout 都很短但合成与 GPU 段明显变长，帧率不升反降。去掉这行 `will-change`，层数回落、滚动恢复，两组截图就是证据。

阈值可以这样定：层的纹理总面积超过三倍视口面积、或者层数超过一屏元素数量，就该回头砍层。移动端更敏感，因为显存小且 GPU 是分块渲染的，每多一层就多一份纹理分配和一批合成命令。

**面试官追问**
- `will-change: transform` 和写 `transform: translateZ(0)` 有什么区别，为什么通常推荐前者？
  - 回答：结论是两者都能提层，但只有 will-change 能被精确回收。will-change 是给浏览器的预告，语义上允许我在动画开始前加上、动画结束后移除，层也随之释放；translateZ(0) 是写在变换里的永久属性，只要样式还在，元素就一直是独立层，即使几个月不动画也照样占着纹理显存。落地时我用一个只在动画期间存在的类来承载 will-change，进入动画时加上、animationend 或 pointerleave 时移除，并确保组件卸载时也清掉。边界是 will-change 并非免费，它同样会提前建层并分配显存，常驻声明等于常驻占用，所以它绝不能当预防性优化写进全局样式。
- 怎么量化一个页面的合成层内存开销，阈值定在哪里算异常？
  - 回答：结论是用 DevTools 的 Layers 面板列出每个层的名称、内容尺寸和内存估算，再把层纹理总面积与页面本身比较。判断标准有两条：总面积超过三倍视口面积，或者层数超过一屏可见元素的数量，就该回头砍层。实测时我会把层内存总和与页面内容本身的像素量放在一起比，量级接近或超过就说明存在层爆炸。落地流程是先用 Performance 录制确认 Paint 与 Layout 都短而合成与 GPU 段占比高，确认瓶颈真的在合成侧再动手。边界是移动端显存小、对层更敏感，同一套阈值要按设备档位收紧，桌面端通过不代表手机能过。
- 移动端对层数量的容忍度为什么比桌面端低？
  - 回答：结论是移动端显存更小、GPU 采用分块渲染，每多一层就多一份纹理分配和一批合成命令，内存压力与合成耗时都更容易先触顶。另外移动设备普遍存在发热降频，合成负载持续偏高时主频会被压下来，帧率波动比桌面明显得多。落地时我会把提层数量压到最少，长列表直接上虚拟滚动而不是给每项加层，滤镜类效果在移动端换成更便宜的实现。边界是阈值没有跨设备通用的绝对值，我通常在真实低端机上录一段对比再定标准，同时关注内存曲线而不是只看帧率这一项。

---

### Q03-004. 事件从触发到处理完经历哪几个阶段？currentTarget 和 target 有什么区别？

**考察点**：事件流、捕获阶段、冒泡阶段、目标阶段、stopPropagation、stopImmediatePropagation

**参考答案**

结论：一个事件从触发到处理完毕，会依次经过捕获阶段、目标阶段、冒泡阶段。顺序是 window 开始由外向内捕获（window → document → html → body → … → 目标元素的父节点），到达目标时进入目标阶段，在 DOM 规范里目标阶段既算捕获也算冒泡，此时如果同一个元素上同时注册了捕获和冒泡两个监听器，它们会按注册顺序都被调用；随后事件从目标向上冒泡回 window。

由此推出四个实用结论。第一，target 是事件最初发生的那个元素，currentTarget 是当前正在处理事件的元素，两者只在目标阶段相等。第二，注册在祖先上的冒泡监听器里，target 永远是最深的那个元素，currentTarget 是祖先自己——这正是事件委托成立的基础。第三，事件派发时传播路径已经确定，事后再往 DOM 插入节点不会改变这次派发的路径，所以「事件触发时才插入的节点收不到本次事件」。第四，`stopPropagation()` 会阻止事件继续传播到下一个节点，但**不会**阻止同一节点上剩余监听器的执行；要阻止同节点上的其他监听器，要用 `stopImmediatePropagation()`，它连同阻止传播的效果一起生效。

三个高频坑。一是很多人以为 `preventDefault()` 能阻止冒泡，实际上它只取消默认行为（表单提交、链接跳转、复选框切换、文本选中），冒泡照旧进行。二是冒泡假设对一部分事件不成立：focus、blur 不冒泡，要用 focusin、focusout；mouseenter、mouseleave 不冒泡，要用 mouseover、mouseout；元素上的 scroll 事件不冒泡，但 document 上的 scroll 冒泡。三是事件穿过 Shadow DOM 边界时 target 会被重定向，在 host 上收到的 target 是宿主本身而不是内部元素，真实节点要从 `composedPath()` 取。

面试里高频追问的是 React 的 `onClick`：React 的合成事件机制把事件统一挂到根节点上，用冒泡模拟出捕获与冒泡的语义，好处是避免每个节点都挂监听器、也避免了节点卸载时解绑的复杂度；代价是 `onClick` 拿到的是合成事件对象，`nativeEvent` 才是原始事件对象，且对非冒泡事件的模拟支持有限。

```js
for (const [label, capture] of [['capture', true], ['bubble', false]]) {
  document.addEventListener('click', (e) => {
    console.log(label, e.eventPhase, e.target.tagName, e.currentTarget.tagName)
  }, { capture })
}
```

阶段可以在页面里直接验证：document 上分别用捕获和冒泡各注册一个监听器，目标元素上再注册一个，回调里打印 `event.eventPhase`，取值 1 是捕获、2 是目标阶段、3 是冒泡；把事件源换成最深的子节点，祖先监听器里 `target` 恒为最深节点而 `currentTarget` 恒是祖先自己。

线上排查先看监听器挂了多少：DevTools 选中元素后 Event Listeners 面板分捕获、冒泡两栏列出，console 里 `getEventListeners(el)` 同样能拿到。但委托不是万能的，需要按目标做差异化处理时，祖先上的拦截已经晚了一步，必须在目标上单独挂监听器。

**面试官追问**
- `stopPropagation` 和 `stopImmediatePropagation` 分别阻止了什么，谁先发生？
  - 回答：结论是 stopPropagation 只切断传播，stopImmediatePropagation 连同当前节点上的其他监听器一起拦下。事件到达某个节点时，浏览器按注册顺序执行该节点上的监听器；stopPropagation 调用的瞬间只是标记不要再往下一个节点走，同一节点上尚未执行的监听器照常全部跑完；stopImmediatePropagation 则在标记传播的同时立刻中止后续监听器的执行，它包含前者的效果。落地时我只在需要掐断整条传播链时用前者，只有当同一节点挂了多个监听器且其中一个要独占处理时才用后者。边界是这两个方法都必须在事件派发的同步过程中调用，异步回调里调用无效。
- 在 document 上做事件委托有什么性能收益，什么情况下反而更慢？
  - 回答：结论是收益体现在监听器数量恒定与增删节点零成本，代价体现在回调里每次都要反查命中祖先。委托让容器上永远只有一个监听器，子项新增、删除、复用都不需要绑定和解绑，虚拟列表和无限滚动这类场景省得最明显；但回调必须从 event.target 往上 closest 找匹配祖先，匹配层级越深、节点越多，这笔遍历开销就越大，如果事件本身又是高频的，收益就会被抵消。我的判断标准是事件频率与命中层级：低频点击用委托最划算，高频的 mousemove、scroll 直接绑元素更快。边界是委托只对冒泡事件成立，focus、blur 这类要换成 focusin、focusout。
- Shadow DOM 里的事件冒泡到外部时，target 会变成什么？
  - 回答：结论是 target 会被重定向成宿主元素，host 上注册监听器时拿到的是 host 本身，不是 shadow 里那个真实节点。原理是重定向按监听器所在的位置逐个发生，同一个事件对 shadow 内部的监听器暴露真实节点、对边界外的监听器暴露 host，三阶段照常走完，只是每层看到的 target 不同。落地时我把事件处理拆成两层：shadow 内部自己消化，需要外部参与时再向上派发一个带业务字段的自定义事件，外面只对接这个契约，不去猜 target 指向谁。边界是不带 composed 的事件根本出不了边界，focus 与 blur 默认就是这种，所以焦点类需求要么显式打开 composed，要么改用 focusin 在外层兜住。

---

### Q03-005. 手写一个通用的事件委托方案，支持动态增删的子元素，并说明它的边界。

**考察点**：事件委托、closest、data 属性、事件对象 target、键盘可达性、委托边界

**参考答案**

事件委托的原理是事件冒泡：把监听器挂在稳定的容器上，靠 `event.target.closest('[data-action]')` 反查「是哪个子元素触发的意图」，从而做到子元素任意增删都不需要重新绑定。要注意 `event.target` 可能是最内层的文字节点或图标节点，而不是带 `data-action` 的元素本身，所以必须用 `closest` 往上找，并且要校验结果仍在容器内，避免命中容器外的同名节点。

下面这份实现同时处理了鼠标与键盘两种触发方式，并把清理函数交还给调用方：

```ts
type Action = 'toggle' | 'remove' | 'edit'

interface DelegatedListOptions {
  onAction: (action: Action, id: string, el: HTMLElement) => void
}

export function bindDelegatedList(root: HTMLElement, opts: DelegatedListOptions) {
  const resolve = (e: Event): { action: Action; id: string; el: HTMLElement } | null => {
    const raw = e.target as HTMLElement | null
    if (!raw || typeof raw.closest !== 'function') return null
    const el = raw.closest<HTMLElement>('[data-action]')
    // closest 可能越出容器，必须校验归属
    if (!el || !root.contains(el)) return null
    const action = el.dataset.action as Action | undefined
    const id = el.closest<HTMLElement>('[data-id]')?.dataset.id
    if (!action || !id) return null
    return { action, id, el }
  }

  const onClick = (e: Event) => {
    const hit = resolve(e)
    if (!hit) return
    opts.onAction(hit.action, hit.id, hit.el)
  }

  // 键盘可达性：非 button 元素没有默认的 Enter / Space 激活行为
  const onKeydown = (e: KeyboardEvent) => {
    if (e.key !== 'Enter' && e.key !== ' ') return
    const hit = resolve(e)
    if (!hit) return
    e.preventDefault()
    opts.onAction(hit.action, hit.id, hit.el)
  }

  root.addEventListener('click', onClick)
  root.addEventListener('keydown', onKeydown)

  return () => {
    root.removeEventListener('click', onClick)
    root.removeEventListener('keydown', onKeydown)
  }
}
```

用的时候，容器上是 `<ul data-id-list>`，子项上是 `<li data-id="42"><button data-action="remove">删除</button></li>`。委托的收益在于：无论列表里有一千项还是一项，容器上始终只有一个监听器；增删子项不需要绑定和解绑，天然适配虚拟列表渲染和无限滚动。

边界要说清楚。委托只对冒泡事件有效，focus、blur、mouseenter、scroll 这类不冒泡的事件不适用，需要改用 focusin / focusout / mouseover 或直接在元素上监听。委托也不适合只绑定一次的全局快捷键，因为那属于「事件目标不确定」的场景，直接挂在 document 上更省事。另外，当列表项内部含有 iframe、或者需要区分「点击图标」和「点击图标所在的整行」时，`closest` 的匹配粒度要靠更细的 data 属性或 `e.target` 判断来控制，不要靠猜层级。还有一个容易被忽略的点：委托回调里如果顺手删除了被点击的那个节点，同一次事件后续的监听器再读 `target` 的属性就已经读不到了，因为它已从文档里移除，所以正确做法是在做任何 DOM 修改之前，先把需要的数据一次性取出来。

**面试官追问**
- 如果列表项里嵌了一个 `<select>`，事件委托到容器时会不会误触发，怎么避免？
  - 回答：结论是 select 的交互事件同样会冒泡到容器，委托回调如果只认 data-action，确实会把选择操作误当成一次点击动作。避免办法是在 closest 找到委托目标之后，再判断事件源是否落在 select 这类原生控件内部，命中就直接返回不执行业务动作；更稳的做法是把 select 的变更单独用 change 事件处理，不和 click 走同一条通道。落地时我会给这类原生控件加标记，让回调优先识别并让行，事件处理里提前把需要的数据取出来，因为冒泡到容器时控件的状态可能已经被改过。边界是 stopPropagation 拦不住同一节点上其他监听器，需要隔离同节点处理时要用 stopImmediatePropagation。
- 事件委托能替代 `focusin` 委托吗，为什么？
  - 回答：结论是能替代，但必须用 focusin 而不是 focus。focus 和 blur 按规范不冒泡，挂在祖先元素上根本收不到，而 focusin、focusout 是冒泡的，正是为这种委托场景设计的，focusin 在焦点进入某个子树时触发，focusout 在离开时触发。落地时我用 focusin 在容器上做焦点联动、焦点态样式和表单校验提示，通过 closest 找到带标记的表单控件，比给每个输入框单独绑定更好维护。边界是 focusin 会连同子元素的聚焦一起捕获，回调里要判断事件源是不是自己要的那个控件。另外 shadow 内的焦点事件默认不穿透，创建 shadow root 时要指定 composed 才会往外派发。
- 虚拟列表滚动时用委托有什么额外要注意的点？
  - 回答：结论是虚拟列表的节点会被复用和卸载，所以委托必须靠 data-id 这类业务标识判断意图，绝不能依赖节点引用。滑出视口的行被回收，滑入的行复用同一个 DOM 节点，此时节点身上的属性可能还带着上一条数据，处理前必须校验命中结果仍在容器内。落地时我给每行渲染时同步刷新 data-id，回调只认这个标识去查数据源。边界是节点复用期间绑定在节点上的监听器会跟着复用，监听器里若缓存了行数据同样会串行，所以状态要放在数据层而不是节点上。

---

### Q03-006. passive 与 preventDefault 是什么关系？滚动卡顿要怎么排查和解决？

**考察点**：passive、preventDefault、touchstart、touchmove、滚动阻塞、滚动监听

**参考答案**

结论：`passive: true` 是在告诉浏览器「这个监听器不会调用 preventDefault」，于是浏览器不必等待回调执行完就能直接开始滚动。用来做滚动监听时加上 passive，能把滚动卡顿从根上消掉；反过来说，需要真正阻止滚动行为的监听器绝不能加 passive。

机制上讲，浏览器的滚动是在合成线程上跑的。如果主线程上有一个 touchmove 监听器，主线程在处理完这个回调之前，浏览器不确定页面会不会因 preventDefault 而取消滚动，于是必须等回调返回才能提交滚动——主线程一忙，滚动就卡。标记 passive 之后，浏览器获得「这个监听器不会阻止默认行为」的承诺，滚动可以立即合成，与主线程并行。

排查滚动卡顿有明确的路径。第一步在 Performance 面板录制并滚动，看 Main 轨道里是否出现密集的长任务，常见元凶是 `scroll`、`wheel`、`touchmove` 的回调里做了同步布局读取或 DOM 写入。第二步看这些回调里有没有读几何属性（getBoundingClientRect、offsetTop）造成强制同步布局。第三步看回调里有没有 `element.style` 逐条赋值或者写 innerHTML。

解法按优先级排列：滚动监听一律加 `{ passive: true }`；能用 CSS 做的不要用 JS，比如用 `position: sticky` 替代滚动时反复改 top，用 `transform: translateY()` 替代 top；高频回调用 `requestAnimationFrame` 做节流合并，把多次滚动合并成一帧一次；读操作提到写操作前面，或者改用 `ResizeObserver` / `IntersectionObserver` 这类由浏览器在合适时机回调的 API，让浏览器自己决定时机。防抖在这里通常不合适，因为防抖会让位置指示器滞后。

另一个容易踩的坑：`event.preventDefault()` 在 touchmove 里调用会阻止滚动，如果既加了 passive 又想阻止默认行为，行为是互相矛盾的——passive 下 preventDefault 不但无效，浏览器还会主动报错提醒开发者。规范做法是把需要阻止滚动的监听器单独注册成非 passive，或者干脆用 `overscroll-behavior: contain` 这类 CSS 手段在容器边界处接管滚动。

复现卡顿最省事的是 A/B 对照：同一个滚动容器，一版用默认的 `addEventListener('touchmove', handler)`，另一版加 `{ passive: true }`，handler 里刻意读一次 `getBoundingClientRect()`，两版都录 Performance。前者会出现 Scrolling took X ms 的警告、Scrolling 轨道标红、帧率下滑，后者警告消失，滚动不再等主线程。

线上排查按现象反推：先确认掉帧发生在滚动期而不是加载期，再看 Scrolling 轨道有没有 Scrolling took X ms 标记，有标记说明滚动在等主线程，然后去 Main 轨道找同一时刻的长任务。

**面试官追问**
- 为什么 `touchstart` 加 passive 会有收益，`touchmove` 呢？
  - 回答：结论是两者都能让浏览器少等一次主线程，但收益的机制不完全一样。touchstart 在手势开始时触发，浏览器要等回调执行完才知道后面会不会有滚动或缩放，加了 passive 就能让它立即返回、把主动权交回合成线程；touchmove 是在滚动过程中高频派发，每一次都要等主线程处理完才提交滚动，所以卡顿主要出在这里，加 passive 的收益也最大。我的落地做法是滚动、触摸、滚轮类监听器一律默认加 passive，只在确实需要阻止默认行为的少数位置单独注册成非 passive。边界是 passive 下调用 preventDefault 是无效的，浏览器还会主动报错提醒开发者。
- `scroll` 事件在元素上和在 document 上，冒泡行为有什么不同？
  - 回答：结论是元素上的 scroll 不冒泡，document 上的 scroll 会冒泡到 window。元素滚动事件只在滚动容器自身派发，父容器收不到，而 document 代表整个视口的滚动，它会继续向上传播到 window，所以做整页滚动监听通常挂在 document 或 window 上，元素滚动则必须直接绑在那个元素上。落地时我会把两种监听分开封装，避免同一个回调在两处重复触发，同时给 scroll 监听加 passive 标记。边界是浏览器的滚动事件合并与节流行为各内核略有差异，回调频率不能当作精确依据；另外元素上 scroll 冒泡这个差异在 Shadow DOM 里还会再叠加一层重定向，需要单独验证。
- 什么时候你需要「非 passive」的滚动监听器，举个真实例子？
  - 回答：结论是需要调用 preventDefault 改变默认行为时，就必须注册成非 passive。真实例子是图片或地图区域要接管手势、自己实现拖拽而不是让页面跟着滚动，这时必须阻止默认的滚动与缩放；另一个典型场景是表单里要拦掉某些触摸的默认行为，比如阻止长按选中文字。做法是把这一个监听器用捕获阶段或显式传 false 单独注册，其余滚动监听仍然保持 passive，两类分开写清楚，避免后人误加。边界是 passive 和 preventDefault 是互斥的承诺，混用时 preventDefault 不生效而且控制台会主动报错，所以需要阻止行为的场景要单独收拢，不要图省事统一处理。

---

### Q03-007. 从 HTML 拉取到页面卸载，前端能观察到哪些生命周期事件？页面切到后台时应该回收什么资源？

**考察点**：DOMContentLoaded、load、pagehide、unload、bfcache、visibilitychange、资源回收

**参考答案**

先给一条清晰的主线：`DOMContentLoaded` 表示 HTML 解析完成且同步脚本执行完毕，此时 DOM 树可用但样式、图片、子资源未必就绪；`load` 表示所有静态资源加载完毕、图片解码完成；`beforeunload` 是给用户最后一次挽留机会；`pagehide` 是页面真正离开时最可靠的信号；而 `visibilitychange` 则是页面在后台与前台之间切换时的唯一可靠通知。

DOMContentLoaded 适合做初始化：挂事件、渲染首屏数据。它触发的前提是解析器没有被阻塞的同步脚本卡住；如果 HTML 里有一个很大的同步 script，DOMContentLoaded 会被推迟到那个脚本执行完，开发者工具里常见的「首屏慢」就有这么一个成因。用 `defer` 的脚本不阻塞解析，因此不影响这个时间点。`load` 适合做「整页就绪」类的打点与埋点，但绝不能把关键逻辑压在它上面，否则图片多、CDN 慢的站点会迟迟不可用。

卸载阶段有一个必须讲清楚的坑：`unload` 在移动端经常不触发，而且它的存在会破坏浏览器的往返缓存（bfcache）。bfcache 是浏览器把整个页面状态（含 JS 堆、滚动位置）留在内存里，用户点返回时瞬间恢复而不是重新加载。`<meta name="viewport">` 之外，只要页面注册了 `unload` 监听器，很多浏览器就会放弃把它放进 bfcache。正确做法是弃用 `unload` 和 `beforeunload`，改用 `pagehide`，它在页面进入 bfcache 时也会触发，并带有 `event.persisted` 标志区分「进入缓存」和「真正离开」。需要在页面隐藏时同步保存状态（比如草稿）时，`pagehide` 才是对的位置。

页面切到后台由 `visibilitychange` 通知，此时 `document.visibilityState` 变为 hidden。这是最应该做资源回收的时机：暂停轮询与定时器、关闭或降频 WebSocket 心跳、让 SSE 暂停重连、把大图视频暂停、把 IndexedDB 的定时落盘改为按需落盘。用 `pagehide` 做真正的卸载清理，用 `visibilitychange` 做后台期的成本削减，两者的职责不同，不该混用。

常见坑是后台定时器被浏览器节流后依然假设它会准时触发，导致回到前台时出现数据缺口；正确做法是每次前台恢复时主动重新拉一次增量数据，而不是依赖后台轮询攒下来的结果。另外 `window.closed`、`beforeunload` 里做异步上报都不可靠——页面可能在请求发出前就被销毁，上报要走 `navigator.sendBeacon` 这类不依赖页面存活的通道。

**面试官追问**
- 什么是 bfcache，哪些写法会意外让页面失去进入 bfcache 的资格？
  - 回答：结论是 bfcache 是浏览器把整个页面状态连同 JS 堆、滚动位置一起留在内存里的往返缓存，用户点返回时瞬间恢复而不是重新加载，最容易失去资格的写法是注册 unload 监听器，很多浏览器检测到它就直接放弃缓存这个页面，改用 pagehide 就能保住，因为 pagehide 在进入缓存时同样触发并带上 persisted 标志。另一类风险是打开着未释放的 IndexedDB 连接或未结束的 fetch，这类长期连接同样会让页面无法被缓存。落地时我全局搜索 unload 与 beforeunload 逐个改造，并把 beforeunload 也降级为 pagehide。边界是 bfcache 恢复的是旧状态，回来后需要自己校验数据新鲜度。
- `visibilitychange` 和 `pagehide` 分别应该在什么场景下使用？
  - 回答：结论是两者职责不同，visibilitychange 负责页面在后台与前台之间切换时削减成本，pagehide 负责页面真正离开时的清理与同步保存。visibilitychange 是切后台唯一可靠的通知，因为页面只是被隐藏并没有被销毁，此时应当暂停轮询与定时器、关掉或降频 WebSocket 心跳、让 SSE 暂停重连、把大图与视频暂停掉，这些都属于降低后台成本的动作。pagehide 才是真正的卸载信号，用来断开长连接、释放缓存、同步保存草稿这类必须完成的动作，并按 persisted 区分是进了缓存还是真离开了。边界是两者不该混用，把卸载清理挂在 visibilitychange 上会漏掉真正离开的情况。
- 页面切后台时，哪些资源必须停，哪些可以留着？
  - 回答：结论是必须停的是轮询与定时器、WebSocket 心跳、SSE 重连、大图视频播放，IndexedDB 的定时落盘要改成按需。可以留着的是已经缓存下来的数据和 DOM 状态，回前台时不用重新拉取。落地时我在 visibilitychange 里暂停这些后台任务，回到前台再恢复，同时把长连接的心跳降频，避免服务端维持一堆空转的连接。轮询这类任务我不会停掉而是降级成低频执行，等页面重新可见时再补一次全量增量。要注意浏览器在后台会节流甚至冻结定时器，所以不能假设回调会按时触发，回前台时要主动重新对一次账，把后台这段时间漏掉的增量补齐，否则界面上的计数会一直偏小。

### Q03-008. Cookie、localStorage、sessionStorage、IndexedDB 各适合存什么？它们的容量、作用域和同步异步有什么区别？

**考察点**：Web Storage、IndexedDB、Cookie、容量与配额、作用域、同步与异步

**参考答案**

结论：按「数据量大小 + 是否需要跨标签页共享 + 是否要能被服务端读到」三个维度选，四者不是替代关系而是分工关系。Cookie 面向服务端，localStorage 面向持久化的客户端状态，sessionStorage 面向单个标签页的临时状态，IndexedDB 面向结构化的大数据。

先看最容易被忽略的差别：同步与异步。localStorage 和 sessionStorage 的读写是同步的，API 是同步阻塞的，调用返回时数据已经落盘。它在同源每个标签页都有独立副本（sessionStorage）或共享副本（localStorage），容量通常在几 MB 量级，超限会抛 QuotaExceededError。Cookie 是同步的，但每次请求都会自动带上，有大小和数量限制（单个 Cookie 通常几 KB，每域几十个），而且它的内容会在请求里明文出现在网络层。IndexedDB 是**异步**的，所有操作都返回 Promise 风格的结果但底层原生 API 是事件驱动的，容量大得多（通常按可用磁盘空间的一定比例给配额），支持结构化数据、索引、游标、事务和增量查询，是唯一能存 Blob、ArrayBuffer 以及大体积结构化对象的浏览器存储。

作用域上，Cookie 的 `Path` 和 `Domain` 决定它发给哪些请求、哪些子域；localStorage 和 sessionStorage 以 origin 为单位隔离，sessionStorage 还额外按「标签页/窗口」隔离——这意味着新开的标签页拿不到原标签页的 sessionStorage，而 `window.open` 带来的同源标签页在部分浏览器里会拿到一份拷贝，改动不互相同步，这是个常被误解的点。

再讲判断方法。什么时候用 localStorage：数据量小（几十 KB 以内）、需要在同源的所有标签页间共享、生命周期跟页面无关，例如 UI 偏好、主题、草稿、最近访问列表、对埋点队列做持久化缓冲。什么时候用 sessionStorage：只在一个标签页内有效、关闭标签页就该消失的东西，例如多步表单的中间态、临时 token、离开前的草稿备份。什么时候用 IndexedDB：结构化数据、需要索引和范围查询、数据量上百 KB 以上、需要存二进制（草稿图片、离线文件、聊天记录），或者需要真正的原子事务。什么时候不该用浏览器存储：当敏感凭证必须防 XSS 窃取时（HttpOnly Cookie 才是正解，见下一题）。

坑有三个。第一，localStorage 的写入是同步阻塞的，在长列表渲染或频繁调用 `setItem` 时会拖慢主线程，更糟的是它在磁盘写入失败时可能丢数据却毫无提示。第二，存储配额是共享的，一个站点的多个应用共用同一份配额，清缓存或无痕模式会让它随时失效，所以持久化数据要有降级路径。第三，Safari 的无痕模式下 localStorage 存在但不持久，页面刷新就丢。

**面试官追问**
- 为什么 localStorage 的写入是同步的，这在什么场景会真的造成掉帧？
  - 回答：结论是 localStorage 的读写是同步阻塞的，调用返回时数据已经落盘，所以在循环里频繁调用 setItem 会一段段占住主线程，表现为滚动和动画掉帧。真正会触发的场景是在长列表渲染、拖拽排序、输入联想这类高频交互里逐条写入，或者把整个数组序列化后反复覆盖同一个键，越大的对象每次序列化越久。落地时我改成批量攒数据、在关键节点一次写回，写之前先判断内容有没有变，值没变就不写；离线路径的数据层交给 IndexedDB，localStorage 只留少量索引与偏好。边界是容量只有几 MB 量级，超限会抛 QuotaExceededError，写入还必须包 try-catch 做降级。
- sessionStorage 在多标签页之间到底共享不共享，行为为什么不一致？
  - 回答：结论是不共享，按标签页隔离，新标签页拿不到原标签页的 sessionStorage。规范里 sessionStorage 的作用域是 origin 加上标签页维度，每个标签页有一份独立副本。之所以看起来不一致，是因为 window.open 打开的同源标签页在部分浏览器里会拿到一份初始拷贝，改动互不同步，这属于各内核的实现差异而不是规范保证。我的做法是彻底不依赖这份共享行为，需要跨标签通信就用 BroadcastChannel 或 storage 事件，需要刷新后仍在就用 localStorage。边界是同一标签页内的跳转与刷新是保留 sessionStorage 的，所以多步表单的中间态放这里正合适，但别指望它能跨标签页传数据。
- 离线场景下你为什么不能只靠 localStorage 做数据层？
  - 回答：结论是容量、同步阻塞与表达能力三条都不够，它只能当临时缓冲。容量上它只有几 MB 量级，离线场景要缓存的往往是一批带附件的记录，量级根本撑不住。写入是同步的，批量落盘会直接卡住主线程。它还只能存字符串，Blob 与 ArrayBuffer 要自己转 base64，体积会膨胀；没有索引与范围查询，数据一多只能全量读出来在内存里过滤；也没有事务，两个相关写操作失败会留下不一致的中间状态。所以离线数据层我用 IndexedDB，它容量按磁盘可用空间给配额、原生异步、支持结构化数据与索引、还提供事务与游标，只把最终结果用 localStorage 做个轻量索引。

---

### Q03-009. Cookie 的 HttpOnly、Secure、SameSite、Domain、Path 和过期分别管什么？配错会有什么后果？

**考察点**：Cookie 属性、SameSite、HttpOnly、Secure、Domain、Path、Max-Age、Secure Cookie 的跨站限制

**参考答案**

结论：这批属性可以分成三组来看——HttpOnly 与 Secure 决定「谁能读到、能不能被明文传输」，SameSite 决定「哪些站点会带上它」，Domain 与 Path 决定「它会被发到哪些请求」。漏配任何一个，都对应一类具体事故。

HttpOnly 让 JavaScript 读不到该 Cookie 的值，主要用于存会话凭证。配上它之后，即使页面存在 XSS，攻击者的脚本也拿不到会话 Cookie，这是防会话窃取的第二道防线。Secure 要求浏览器只通过 HTTPS 发送该 Cookie，HTTP 请求一律不带。它还有一个常被忽略的副作用：Secure 属性是 `SameSite=None` Cookie 的强制前提，跨站场景（例如 iframe 嵌入第三方）必须同时写 `SameSite=None; Secure`，否则浏览器会直接拒收。代价是本地开发用 http://localhost 时这个 Cookie 不生效，需要额外方案。

SameSite 决定跨站请求是否携带 Cookie，三个取值的行为是：`Strict` 完全不带，跨站导航进来的请求也没有，因此能防住大部分 CSRF，但会破坏从外部链接点进来的登录态和第三方支付回调；`Lax` 是现在的默认取值，只在「顶级导航 + GET」时携带，兼顾了可用性与 CSRF 防护，POST 型 CSRF 会被挡住；`None` 完全不限制，一定携带，跨站 iframe 和跨站 POST 都带着，只能配 Secure 使用。

Domain 和 Path 决定作用域。默认情况下浏览器会把它记在「当前 host」名下，只发给完全匹配的 host；显式设置 `Domain=.example.com` 会让它对所有子域生效，扩大了攻击面（任意子域被拿下就等于凭证泄露），收紧作用域的做法是不写 Domain。Path 默认是当前请求路径的目录，设成 `/` 表示全站生效。

过期有两套机制：`Expires` 是绝对时间点，`Max-Age` 是相对秒数，后者优先级更高。两者都不写就是会话 Cookie，浏览器关闭即失效。

配错的典型后果要能对上号：缺 HttpOnly → XSS 可直接偷走会话；缺 Secure → 混合内容或 http 链路泄露 Cookie，局域网抓包就能看到；SameSite 用成 None 且没配 Secure → 浏览器直接丢弃，表现为「跨站回调收不到 Cookie，功能莫名失效」；Domain 写太宽 → 任一子域沦陷即等于全站沦陷。

属性是否按预期下发，看 DevTools Application 面板的 Cookies 列表，每行都列出实际生效的 Domain、Path、Expires、SameSite、Secure、HttpOnly。故障从这里反推：跨站回调收不到 Cookie，先看 Set-Cookie 是否被浏览器直接拒收；子域拿不到登录态，看 Domain 与 Path 是否匹配当前请求。

线上排查同理：登录立刻掉，看请求头里 Cookie 在不在；跨站跳转回来丢状态，多半是 SameSite=Strict 连顶级导航都拦掉了；抓包看到明文会话值说明缺 Secure；Cookie 超量被浏览器静默丢弃时，表现为随机几个接口没登录态。

**面试官追问**
- 跨站支付回调时 SameSite 要怎么配，配 None 有哪些必须同时满足的条件？
  - 回答：结论是跨站支付回调必须配 SameSite=None，同时必须满足 Secure 属性和 HTTPS 这两个条件，缺任何一个浏览器会直接拒收这个 Cookie，表现是回调请求根本没带上会话。除此之外还要确认 Domain 与 Path 覆盖了回调地址的路径，否则请求同样不会带上。落地时我会让服务端在下发这个 Cookie 时把 SameSite=None、Secure、HttpOnly 三件套一起设上，并把回调域名与路径写进配置而不是硬编码。边界是跨站场景 Cookie 本身无法阻止，只能靠 SameSite=None 放行，所以回调接口必须另有独立的签名或一次性票据校验，不能把会话 Cookie 当作唯一的鉴权凭据。
- Cookie 数量和大小限制会带来什么线上问题，你会怎么处理？
  - 回答：结论是浏览器会在超出限制时静默丢弃超额的 Cookie，线上表现是随机几个接口突然没有登录态，很难定位，因为它既不报错也没有规律。常见诱因是同一域名下塞了太多 Cookie，或者某个值写得太长，比如把整份用户信息塞进单个 Cookie。落地时我把 Cookie 收敛成只存必要的会话标识，体积大的数据挪到服务端，同时在服务端日志里记录实际收到的 Cookie 数量，超过阈值就告警。边界是各浏览器的限制值不完全一致，不能把阈值当精确数字依赖，要按保守值设计，并保证被丢弃时能自动重新登录而不是让用户卡死。
- `Expires` 和 `Max-Age` 同时存在时以谁为准，为什么？
  - 回答：结论是以 Max-Age 为准，它优先级更高。Expires 是绝对的 UTC 时间点，Max-Age 是相对当前时间的秒数，两者同时存在时浏览器按相对值计算。相对值更可预测，因为它不受客户端与服务端时钟偏差影响，只要浏览器自己的计时器正常，行为就稳定；而绝对时间点一旦机器时间被调偏或时区解析有误会算出偏差较大的到期时刻。落地时我统一优先写 Max-Age，只在需要与外部系统约定某个具体日期时才用 Expires。边界是两者都不写就是会话 Cookie，浏览器关闭即失效，这对登录态通常正合适，但若希望一周内免登录就必须显式写出来。

---

### Q03-010. 登录态应该存 Cookie 还是 localStorage？JWT 放哪里？请给出选择依据。

**考察点**：选型题、Cookie 与 localStorage 对比、XSS 与 CSRF、JWT、HttpOnly、SameSite

**参考答案**

这是一个标准的选型题，先给结论：把「会话凭证」放进 HttpOnly + Secure + SameSite=Lax 的 Cookie；把「非敏感的用户偏好与展示状态」放进 localStorage；把「任何需要被服务端自动读取的凭证」放在 Cookie 里。在「访问令牌已经能被 JavaScript 读取」的前提下，就不应该再声称它是安全的。

三个方案的对比如下。Cookie 的核心优势是 HttpOnly 让脚本读不到，XSS 窃取不了；服务端在每次请求里自动收到它，不需要前端手动加 Authorization 头；配合 SameSite 后 CSRF 也有防线。代价是它受大小与数量限制、会随每个请求发送（增加请求头体积）、跨域时需要配合 withCredentials 与服务端 CORS 凭据策略，而且 Domain 配宽了会扩大泄露面。localStorage 的优势是容量大（几 MB）、不会自动随请求发送、没有跨站携带问题，读写方便。致命代价是任何 XSS 都能直接读出来，攻击者 `localStorage.getItem('token')` 就能拿到完整凭证，配合 `fetch` 带出去，完全不需要用户交互。sessionStorage 只适合单标签页临时凭证，连「刷新页面保持登录」都做不到，适用面最窄。

具体到 JWT，要清楚它只是「令牌格式」，不等于「存储方案」。把 JWT 放 localStorage 是最常见的错误示范：它把 XSS 从「偷一段会话 id」升级为「拿到完整且可能长期有效的令牌」，而且如果 JWT 里塞了敏感信息，localStorage 又把内容明文留在磁盘上。反过来，JWT 放 HttpOnly Cookie 时，CSRF 就成为主要风险，需要 SameSite + CSRF Token + Origin/Referer 校验一起上。

什么时候用 A：需要服务端自动识别身份、需要跨站请求携带、需要防 XSS 窃取时，用 HttpOnly Cookie。什么时候用 B：数据不需要被服务端读到、只在同源页面间共享、且确定不含任何凭证时，用 localStorage。什么时候都不该用：把长期有效的刷新令牌、密码、身份证号这类高敏数据放进任何前端可读存储——正确做法是刷新令牌放 HttpOnly Cookie 并强制轮换，短期访问令牌也优先走 Cookie 或走服务端 Session。

配套措施不能省：Cookie 走 HttpOnly + Secure + SameSite，Lax 或按跨站需求配 None；服务端校验 Origin/Referer；敏感操作走一次性令牌或二次验证；前端绝不把 token 打印到 console 或上报到监控。

两种方案的安全性可以在控制台里一秒验证：执行 `localStorage.getItem('token')` 和 `document.cookie`，前者直接打印出完整令牌，说明 XSS 一行代码就能取走；后者对 HttpOnly Cookie 返回空字符串，说明脚本拿不到凭证，攻击者只能诱导浏览器自动发送同源 Cookie。

线上排查路径是：抓一次真实请求，看服务端认的是 Authorization 头还是 Cookie 头；再把令牌过期后的 401 链路走一遍，确认刷新令牌是 HttpOnly 且轮换的，并做了并发去重——多个 401 同时触发会引发刷新风暴把令牌顶掉，用户表现为莫名被登出。

**面试官追问**
- 纯前端 SPA 和需要服务端渲染的站点在凭证存储上有什么不同？
  - 回答：结论是 SSR 站点可以完全绕开前端存凭证这一层，纯前端 SPA 则更容易退化成把令牌放 localStorage。SSR 在服务端渲染时就能下发 HttpOnly 的会话 Cookie，浏览器自动带上，前端根本读不到、也用不着读，XSS 窃不到、CSRF 靠 SameSite 就能挡掉大半。SPA 没有服务端渲染这一环，首屏 HTML 与脚本是分离的，登录接口返回的令牌只能交给前端保管，于是很多人顺手写进 localStorage，XSS 一行代码就能取走完整凭证。我的判断标准是看服务端是否参与渲染：有 SSR 就用 HttpOnly Cookie，没有就尽量用同源后端加 BFF 把会话收回服务端，前端只留一个不敏感的展示态。边界是跨域部署时 Cookie 需要配合 withCredentials 与服务端 CORS 凭据策略。
- 如果必须支持「多标签页同时登录同一账号」，Cookie 方案要注意什么？
  - 回答：结论是 Cookie 方案在多标签页下要防两件事：令牌轮换被并发顶掉，以及登出状态不同步。多个标签页登录同一账号时共享同一份 Cookie，但每个标签页都可能在 401 后发起刷新，而刷新令牌轮换后旧令牌立刻失效，后发的刷新请求带着已作废的旧令牌就会失败，用户表现为莫名被登出。落地时我要做刷新并发去重，同一时刻只放行一个刷新请求，其余等待它的结果复用；登出也要广播，用 BroadcastChannel 通知其他标签页清掉本地状态。边界是同源 Cookie 天然共享，这是特性也是风险，轮换与并发去重必须配套做。
- localStorage 里的用户信息在离职交接时算不算数据泄露风险？
  - 回答：结论是算，而且属于敏感信息外泄的范畴。localStorage 里的内容以明文留在磁盘上，任何能在这台机器上执行脚本的场景都可能读到它，包括一次 XSS、浏览器扩展，或者设备交接时的磁盘取证。离职交接时若设备原样交接，这些数据会跟着走。落地时我坚持两条：凭证绝不进浏览器可读存储，用户资料也做最小化与脱敏，只存渲染界面真正需要的字段，昵称可以留，身份证号、手机号、地址这类不该留。同时把清理做完整，登出时不只清内存，还要清掉 localStorage 与 sessionStorage 里的残留。边界是脱敏只降低影响面，真正的防线仍是服务端每次独立校验会话。

---

### Q03-011. 手写一个 IndexedDB 的 Promise 封装，包含打开、升级、读写和事务完成等待。

**考察点**：IndexedDB、事务生命周期、onupgradeneeded、版本变更、Promise 封装、配额

**参考答案**

IndexedDB 原生 API 是事件驱动的，写起来啰嗦，且最容易踩的坑是事务会在事件循环回到浏览器时自动提交，导致 `await` 之后的事务已经失效。下面这层封装把 open、upgrade、request、事务完成四件事都收敛成 Promise，并把「事务结束」和「请求结束」区分开。

```ts
function reqToPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error ?? new Error('IDB request failed'))
  })
}

function txToPromise(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error ?? new Error('IDB transaction failed'))
    tx.onabort = () => reject(tx.error ?? new Error('IDB transaction aborted'))
  })
}

export interface IDBStoreSchema {
  name: string
  keyPath?: string | string[]
  autoIncrement?: boolean
  indexes?: Array<{ name: string; keyPath: string | string[]; unique?: boolean }>
}

export function openDatabase(
  name: string,
  version: number,
  create: (db: IDBDatabase, oldVersion: number) => void
): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(name, version)
    req.onupgradeneeded = (event) => {
      const db = req.result
      try {
        create(db, event.oldVersion)
      } catch (err) {
        reject(err)
      }
    }
    req.onsuccess = () => {
      const db = req.result
      // 别的标签页要升级版本时，必须主动关闭，否则它会被 blocked
      db.onversionchange = () => {
        db.close()
        console.warn('[idb] 另一个标签页请求升级版本，本页连接已关闭')
      }
      resolve(db)
    }
    req.onerror = () => reject(req.error ?? new Error('IDB open failed'))
    req.onblocked = () => reject(new Error('IDB open blocked：仍有其他标签页占用旧版本'))
  })
}

export async function idbPut<T>(
  db: IDBDatabase,
  store: string,
  value: T,
  key?: IDBValidKey
): Promise<IDBValidKey> {
  const tx = db.transaction(store, 'readwrite')
  const os = tx.objectStore(store)
  const req = key === undefined ? os.put(value) : os.put(value, key)
  const keyResult = await reqToPromise(req)
  await txToPromise(tx)
  return keyResult
}

export async function idbGet<T>(
  db: IDBDatabase,
  store: string,
  key: IDBValidKey
): Promise<T | undefined> {
  const tx = db.transaction(store, 'readonly')
  const req = tx.objectStore(store).get(key)
  const value = await reqToPromise(req)
  await txToPromise(tx)
  return value as T | undefined
}

export async function idbAll<T>(db: IDBDatabase, store: string): Promise<T[]> {
  const tx = db.transaction(store, 'readonly')
  const req = tx.objectStore(store).getAll()
  const rows = await reqToPromise(req)
  await txToPromise(tx)
  return rows as T[]
}

export async function idbDelete(db: IDBDatabase, store: string, key: IDBValidKey) {
  const tx = db.transaction(store, 'readwrite')
  tx.objectStore(store).delete(key)
  await txToPromise(tx)
}
```

用法是 `openDatabase('app', 1, (db, oldVersion) => { if (oldVersion === 0) { const os = db.createObjectStore('notes', { keyPath: 'id' }); os.createIndex('updatedAt', 'updatedAt') } })`，之后所有写操作都通过上面的辅助函数。

四个必须讲清楚的机制坑。第一，事务的存活边界：事务在控制权交回事件循环时可能自动提交，因此在事务回调里 `await` 一个与 IndexedDB 无关的 Promise（比如 fetch），事务可能已经关闭，后续 request 抛 InvalidStateError；规避方式是让请求链在同一批微任务里发起，或者把网络请求放到事务之外。第二，`<all>` 与 `getAll` 对大结果集会一次性占用内存，数据量大时应该用游标（`openCursor`）逐条处理。第三，多标签页并发：每个标签页各自持有一个连接，`onversionchange` 必须关闭连接，否则别页的版本升级会被 blocked 卡住。第四，配额与持久化：用 `navigator.storage.estimate()` 查询用量与配额，用 `navigator.storage.persist()` 申请持久化，避免系统在磁盘紧张时清掉数据；无痕模式下配额极小，写入会抛异常，所以所有写操作都要有 try/catch 降级。第五，版本迁移要分段设计：版本号只增不减，在 `onupgradeneeded` 里按 `oldVersion` 做增量迁移，从 1 到 2 改什么、从 2 到 3 改什么各写一段，而不是假设从 0 一步升到当前版本，否则一个隔了很久才打开的老用户会直接撞上错误。

落地时值得单留一份边界清单。版本升级：版本号只增不减，`onupgradeneeded` 里按 `oldVersion` 分段迁移且迁移要幂等——用户清过缓存会从 0 直接跳到最新版本，库名不要把版本写进去，版本只放在 IndexedDB 的版本字段里。事务边界：一个事务只保证单事务内的原子性，跨事务没有回滚；一次事务只操作一个 store，跨 store 必须用 `db.transaction(["a", "b"], "readwrite")` 显式列出，否则第二个 store 抛 InvalidStateError。异常与配额：`QuotaExceededError` 是超配额，要走降级而不是重试；`AbortError` 是事务被中断；`VersionError` 是版本冲突，重试前必须重新 open 连接。

**面试官追问**
- 为什么在 IndexedDB 事务里 `await fetch()` 会导致事务失效，原理是什么？
  - 回答：结论是事务在控制权交回事件循环时可能自动提交，await 一个 fetch 就等于把控制权交了出去。IndexedDB 的事务靠事件驱动的活跃期维持，浏览器在当前任务结束时若发现事务里没有待处理的请求，就认为它可以提交了；而 await fetch 会把执行权让给事件循环，正好留出这个窗口，等 fetch 回来时事务早已关闭，后续的 request 就抛 InvalidStateError。落地时我的原则是绝不在事务里等网络，请求链放在事务外；确需串联时就在事务回调里同步发起所有 request，让它们进入同一批微任务。边界是跨事务没有原子性，关键数据要设计成可重试。
- 需要对某个字段做范围查询时，索引怎么建，写起来有什么代价？
  - 回答：结论是在 onupgradeneeded 里按 keyPath 建索引，范围查询用 IDBKeyRange 限定上下界，代价落在写入放大和版本迁移两处。每建一个索引，每次写入都要额外维护一份有序结构，索引越多写放大越明显，读快写慢的取舍要在数据量上来之前算清楚。索引还有个隐含要求，字段类型必须稳定，同一个索引里混进字符串和数字会直接抛错，日期最好统一存数值时间戳。版本迁移是另一笔账，索引结构属于 schema，改索引必须升版本并按 oldVersion 分段迁移，而且迁移要写成幂等的，因为清过缓存的用户会直接从 0 跳到最新版本。边界是索引不是越多越好，只给真正用于查询和排序的字段建。
- 怎么在多标签页之间同步 IndexedDB 的数据变更？
  - 回答：结论是用 BroadcastChannel 广播变更通知，各标签页收到后再各自从 IndexedDB 重新读取，而不是直接广播数据本身。让每个标签页都去读库的好处是读到的必然是权威数据，不会出现广播消息与实际落库状态不一致的时序问题。落地时我在事务 complete 之后才发通知，这样订阅方收到时数据一定已经落库；同时带上对象仓库名与主键，让订阅方知道该重读哪一块。边界是 BroadcastChannel 只在同源标签页之间有效，消息也不保证送达，所以真正的数据一致性还得靠写入时用版本号做校验，广播只用来触发重读。

---

### Q03-012. Web Worker、SharedWorker、Worklet 三者有什么区别？各自适合什么场景，什么时候都不该用？

**考察点**：选型题、Web Worker、SharedWorker、Worklet、AudioWorklet、PaintWorklet、线程模型

**参考答案**

结论：三者的区别在于「谁在跑、能不能共享、能不能访问 DOM」。普通 Web Worker 在独立线程执行 JS，无 DOM 访问；SharedWorker 在同源的多个标签页之间共享同一个实例；Worklet 是一组只能在特定阶段被浏览器调用的专用工作单元，代码跑在渲染管线的特定环节里。

先说机制。Web Worker 通过 `new Worker(url)` 创建，运行在独立线程，有独立的全局环境（self 而非 window），没有 document、window、localStorage 这些 DOM 相关能力，但可以用 postMessage 和主线程通信，也能用 `importScripts` 加载脚本或用 ES module worker 引入模块。它适合 CPU 密集的纯计算：解析大 JSON、加密哈希、图像数据处理、语法高亮、CSV 解析、以及大文件分片加密。面试里高频的「Web Worker 上传大文件」正是这个思路：把文件切片、计算哈希、压缩放进 Worker，主线程只负责发网络请求和更新进度条，避免切片时阻塞主线程导致界面假死。

SharedWorker 会在同源的所有标签页里共享同一个实例，通信方式是 `navigator.serviceWorker` 风格的 `SharedWorker` 端口，用 `new SharedWorker(url)` 拿到 `port`，通过 `port.postMessage` 通信，`.onmessage` 接收。它解决的问题是「同一个应用开在多个标签页时，重复建立连接、重复维护一份状态」，典型场景是多个标签页同时连同一个 WebSocket 后端，共享 Worker 只建一条连接并把消息广播给所有标签页，或者多个标签页共享同一份长轮询数据源。代价是调试困难（没有常规的 DevTools 断点体验，需要 MessageChannel 自建通道）、生命周期与标签页数量不一致（所有标签页关闭才终止）、以及部分浏览器支持与隔离策略的限制。

Worklet 不能像 Worker 那样自由运行，它是特定 API 的扩展点，必须在特定的时机由浏览器调用：`AudioWorklet` 在音频渲染线程执行实时 DSP 代码，`PaintWorklet` 在绘制阶段生成绘制指令，`AnimationWorklet`、`LayoutWorklet` 属于实验方向。AudioWorklet 是实战价值最高的：用 AudioWorklet 做实时音频处理、频谱分析、录音变声，代码在音频线程上按固定时间预算执行，不会像主线程那样被长任务卡住导致爆音。

选型结论。什么时候用 Web Worker：CPU 密集、可切分、结果能通过结构化克隆或 Transferable 传回的纯计算，比如大文件哈希、JSON 解析、图像处理。什么时候用 SharedWorker：同一应用多标签页、连接昂贵（WebSocket 长连接、长轮询）、状态可以共享的场景。什么时候用 Worklet：需要接入渲染或音频管线、要求与浏览器特定阶段同步执行。什么时候都不该用：任务本身很轻（比如处理几十条数据），起 Worker 的通信与序列化成本反而更高；任务依赖 DOM 或同步访问主线程状态；需要高频双向交互、延迟要求在亚毫秒级；或者只是想「让代码看起来不卡」却没有实测到主线程真的被占满——这种情况先用 Performance 面板确认瓶颈在主线程再决定。

**面试官追问**
- Worker 里能访问 localStorage 吗，如果不能要怎么共享数据？
  - 回答：结论是不能，Worker 里没有 window、document 这些 DOM 相关能力，localStorage 同样不存在。原因是 Worker 运行在独立线程和独立的全局环境里，只有 self 这个全局对象，没有任何拿到宿主页面存储的入口，这是浏览器有意为之的隔离。共享数据的办法有三条：一是 postMessage，把数据从主线程传进去、结果再传回来，大对象用 transferable 转移所有权避免拷贝；二是让 Worker 自己去读写 IndexedDB，这是它本来就能用的异步存储，适合离线场景的数据加工；三是把纯计算留在 Worker、状态仍由主线程保管，通过消息同步。边界是 postMessage 有序列化成本，频繁小消息反而比直接算还慢。
- 多个标签页各自建 WebSocket 和用 SharedWorker 建一条，账怎么算才划算？
  - 回答：结论是账要按标签页数乘以单条连接的成本去算，标签页越多、连接越贵，SharedWorker 越划算。各标签页各建一条 WebSocket，服务端连接数、内存占用、心跳流量全都乘以标签页数；改成 SharedWorker 只建一条连接，消息通过端口广播给所有标签页，连接数回到常数级。但代价也要算清：它要处理所有标签页都关闭后的回收，调试体验差，常规断点很难下进去，还受浏览器支持与隔离策略限制。我的判断标准是标签页典型数量和单条连接成本，长连接后端配十几个标签页就值得改。边界是共享实例会成为所有标签页的故障单点，要保证它能自愈。
- 什么量级的计算量才值得起一个 Worker，有没有判断标准？
  - 回答：结论是先确认主线程真的被占满，再看任务是否 CPU 密集、可切分、结果能传回来，三条都满足才值得起 Worker。第一步靠 Performance 面板录一段，确认主线程确实有长任务被占住，而不是卡在网络等待或渲染阻塞上，那两种情况起 Worker 解决不了问题。第二步看任务性质，几十条数据的排序、一次 JSON.parse 这类轻活，起 Worker 的创建、序列化与通信开销反而更高。第三步看结果能否传回，Worker 里没有 DOM，产物必须可结构化克隆或可转移，否则传回成本会吃掉收益。边界是亚毫秒级的高频交互不适合跨线程。

---

### Q03-013. 手写一个 Service Worker 的缓存策略：预缓存应用外壳、静态资源缓存优先、导航请求失败时回退到缓存页面。

**考察点**：Service Worker 生命周期、install、activate、fetch、Cache API、缓存策略、waitUntil

**参考答案**

Service Worker 的价值是让页面在网络差或完全离线时依然可用，同时把「静态资源的重复下载」交给浏览器本地缓存。核心是三个生命周期事件：`install` 时做预缓存，`activate` 时清理旧版本缓存，`fetch` 时拦截请求决定命中策略。关键约束是所有异步工作必须放进 `event.waitUntil()`，否则事件处理器返回后 Service Worker 就可能被终止，异步工作会被打断。

```js
// sw.js
const VERSION = 'v3'
const SHELL_CACHE = `shell-${VERSION}`
const RUNTIME_CACHE = `runtime-${VERSION}`
const PRECACHE_URLS = ['/', '/index.html', '/app.js', '/app.css', '/icons/logo.svg']

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL_CACHE)
    // addAll 是全有全无：一个失败整个 install 就失败
    await cache.addAll(PRECACHE_URLS)
  })())
})

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys()
    await Promise.all(
      keys
        .filter((k) => k.startsWith('shell-') || k.startsWith('runtime-'))
        .filter((k) => k !== SHELL_CACHE && k !== RUNTIME_CACHE)
        .map((k) => caches.delete(k))
    )
    // 让当前页面立即被新 SW 接管，不必等到下一次导航
    await self.clients.claim()
  })())
})

self.addEventListener('fetch', (event) => {
  const req = event.request
  if (req.method !== 'GET') return

  const url = new URL(req.url)
  if (url.origin !== self.location.origin) return

  // 导航请求：网络优先，失败回退到缓存的应用外壳
  if (req.mode === 'navigate') {
    event.respondWith((async () => {
      try {
        const fresh = await fetch(req)
        if (fresh && fresh.ok) {
          const cache = await caches.open(SHELL_CACHE)
          cache.put('/index.html', fresh.clone())
        }
        return fresh
      } catch {
        const cached = await caches.match('/index.html')
        return cached ?? Response.error()
      }
    })())
    return
  }

  // 静态资源：缓存优先 + 后台静默更新（stale-while-revalidate）
  event.respondWith((async () => {
    const cached = await caches.match(req)
    const network = fetch(req)
      .then(async (res) => {
        if (res && res.ok) {
          const cache = await caches.open(RUNTIME_CACHE)
          await cache.put(req, res.clone())
        }
        return res
      })
      .catch(() => undefined)

    if (cached) return cached
    const fresh = await network
    return fresh ?? Response.error()
  })())
})
```

主线程注册与更新的写法是：

```js
if ('serviceWorker' in navigator) {
  window.addEventListener('load', async () => {
    const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' })
    reg.addEventListener('updatefound', () => {
      const sw = reg.installing
      sw?.addEventListener('statechange', () => {
        if (sw.state === 'installed' && navigator.serviceWorker.controller) {
          // 新版本已就绪，提示用户刷新
          showUpdateBanner()
        }
      })
    })
  })
}
```

策略选择的逻辑是：应用外壳（HTML、JS、CSS）必须预缓存，因为它们版本一致、变化慢；带内容哈希的静态资源用缓存优先最划算，因为 URL 变了就是新文件；HTML 导航请求用网络优先，保证内容新鲜度，网络失败时回退到缓存的外壳，保证离线可打开。版本号必须参与缓存名，`activate` 里删掉旧缓存，否则用户会永远拿到老版本。

四个高频坑。第一，`cache.addAll` 是全有全无，一个 URL 404 就让整个 install 失败，旧版本继续服务，所以关键资源要确保可访问，或改用逐个 `cache.add` 加错误处理。第二，缓存的 Response 体是一次性的，读了之后必须 `clone()` 才能再写回缓存。第三，`cache.put` 只接受 GET 请求且要求响应状态正常，`opaque` 响应要谨慎处理。第四，不能缓存带凭据的请求或 Vary 头不匹配的响应，否则会出现跨用户串数据。第五，处理跨域请求时要检查 \`req.mode\`，\`no-cors\` 拿到的 opaque 响应读不到状态码，也没法判断成功与否，用它做缓存命中判断会得出错误结论。

再补三组边界。更新策略：浏览器在导航时检查 sw.js 的字节差异触发更新，另外还会定期检查一次，文件没变就不会更新；`skipWaiting` 让新 SW 立刻接管，但当前页面跑的仍是旧 JS，容易出现新页面配旧缓存的错配，常规做法是提示用户刷新。预缓存失效：`cache.addAll` 遇到一个 404 就让整个 install 失败，页面继续由旧版本 SW 服务，排查看 DevTools 的 Application 面板里的 Service Workers 区域。作用域：scope 必须落在 sw.js 所在目录覆盖范围内，超出会直接抛 SecurityError；另外 404 的 sw.js 返回的是 HTML，浏览器会当无效脚本拒绝注册，表现是代码上线了却一点缓存都没有。

**面试官追问**
- 预缓存用 `addAll` 还是逐个 `add`，分别适合什么场景？
  - 回答：结论是资源少且必须全部可用时用 addAll，资源多或某个资源可能失败时用逐个 add 并各自兜住错误。addAll 是全有全无的语义，只要有一个 URL 返回 404 或者网络失败，整个 install 就失败，Service Worker 进不了 active，页面继续由旧版本服务，用户看到的是代码上线了却一点变化都没有。逐个 add 则是每个请求独立处理，某个失败不影响其他资源进入缓存，安装照样能完成。落地时我的做法是应用外壳这类数量少且必须齐全的资源用 addAll，第三方脚本、带签名的资源用逐个 add 加错误处理。边界是无论哪种方式，URL 必须和后续真实请求完全一致，缓存了也命中不了。
- 怎么保证一个带 hash 的静态资源在版本更新后一定能拿到新的？
  - 回答：结论是内容哈希变了 URL 就变了，缓存键天然绕开旧缓存，关键是要让版本号参与缓存名并在 activate 里清掉旧缓存。我把静态资源和运行时缓存都按版本前缀命名，activate 时列出所有缓存键，只保留当前版本对应的那些，其余全部删掉，避免旧文件长期占着配额也避免新旧混在一起。我还会在构建时把哈希打进文件名，这样每次内容变化 URL 必变，天然实现内容寻址。落地时要校验发布顺序，新 HTML 必须和新 JS 同一次发布，否则会出现新壳子配旧脚本的组合，运行时报错。边界是 HTML 本身通常不带哈希，需要靠精确失效或版本化来管理，不能指望内容寻址自动解决。
- Service Worker 缓存的响应和 HTTP 缓存的响应，浏览器是怎么配合的？
  - 回答：结论是两层缓存各管一段，命中 Service Worker 缓存时根本不会进 HTTP 缓存那一层。fetch 事件里如果 caches.match 命中，我直接返回缓存里的响应，浏览器不会再去发网络请求，HTTP 缓存完全没参与；只有未命中时才真正发起 fetch，响应回来后它同时可能被写进 HTTP 缓存，也被 cache.put 写进 Cache API，两份副本各自独立失效。所以策略上要让它们分工：版本化的静态资源交给 HTTP 缓存长缓存，Service Worker 只保留应用外壳和离线兜底那份，避免两套缓存都存同一份内容还要分别维护清理。落地时还要注意响应体是一次性的，读了之后必须 clone 才能再写回缓存，否则写进去的是一个空体。

---

### Q03-014. Service Worker 更新后什么时候生效？skipWaiting 和 clients.claim 的代价是什么？离线兜底怎么做？

**考察点**：Service Worker 更新流程、skipWaiting、clients.claim、离线兜底、版本控制、缓存清理

**参考答案**

结论：Service Worker 的更新是「安装新的、等旧的退出」的两段式，默认情况下新版本要等所有受它控制的页面关闭或刷新后才接管，这个「等待期」是很多「我改了 sw.js 为什么没生效」问题的根源。

完整时序是这样的：浏览器定期检查 sw.js 是否变了（受 HTTP 缓存影响，通常需要服务器对 sw.js 返回 `Cache-Control: no-cache`），发现变了就下载并安装一个新的 Service Worker，进入 `installing` 状态；此时 `install` 事件触发，新 Service Worker 处于「waiting」状态，但**不会**立刻接管页面，因为旧实例还在控制现有页面。新实例会进入 `activate` 阶段做初始化（通常是清旧缓存），然后它要么等旧实例不再控制任何页面才成为 active，要么调用 `skipWaiting()` 立刻取代旧实例。取代之后，`clients.claim()` 让它把当前已打开的页面也接管过来——这一步是可选的，代价是它会让**正在运行的页面**中途换了控制者：正在进行的 fetch 拦截逻辑、已建立的流式连接、缓存命中行为都会在无感知中改变，如果新旧版本的外壳 HTML 结构不一致，用户会看到样式错乱或运行时报错。

所以工程上的推荐做法是分两步：`install` 里只做预缓存，绝不 `skipWaiting`；`activate` 里清理旧版本缓存并且**不要**默认 `clients.claim()`；新版本就绪后，通过 `registration.waiting` 或 `updatefound` 通知前端弹一个「有新版本，是否刷新」的提示，由用户在合适的时机调用 `skipWaiting()`，然后 `location.reload()` 让页面在新版本下重新加载。这样用户不会在操作进行到一半时被换掉。对于长会话应用（编辑器、看板），更稳妥的是让用户自己决定何时刷新。

离线兜底的做法分两层。第一层是导航兜底：上面代码里已经写了，导航请求网络失败时返回缓存的应用外壳 `/index.html`，让 SPA 能正常启动，然后由前端路由渲染对应页面。必须注意缓存的外壳必须包含最新的 JS，否则会出现「HTML 是旧的但 JS 是新的」甚至反过来导致的运行时错误，通常靠统一版本号解决。第二层是数据兜底：把请求过的接口响应也缓存起来（配合 `Cache-Control` 策略），离线时返回缓存数据并在前端标记「数据来自缓存」，让用户知道这是陈旧数据；涉及写操作时必须提示「当前离线，操作已排队」并用 IndexedDB 记录待同步队列，联网后再补发，不能假装成功。

另一个易错点是版本号要出现在缓存名里，并且 `activate` 里按前缀清理，否则旧缓存会一直占着配额。多标签页场景下，一个标签页更新 SW 会让其他标签页等待，这是规范行为而非 bug。

**面试官追问**
- 什么时候应该用 `skipWaiting()`，什么时候绝对不要用？
  - 回答：结论是由用户明确点了刷新才用，绝不能在有未保存状态时自动用。skipWaiting 让新的 Service Worker 立刻取代旧的，但当前页面跑的仍然是旧版本的 JavaScript，而新旧版本的外壳结构、缓存键名一旦不一致，就会出现新页面配旧缓存的组合，表现为样式错乱或运行时报错。我的做法是 install 里只做预缓存、绝不 skipWaiting，新版本进入 waiting 后由前端监听 updatefound，弹出有新版本是否刷新的提示，用户点了才调 skipWaiting 然后 reload。长会话应用比如编辑器、有未保存表单的页面更不能自动切换。边界是即便配了 clients.claim，当前页面也不会因此换掉已加载的脚本。
- 离线时写操作失败了，前端应该怎么设计才不会丢数据？
  - 回答：结论是把待同步的写操作记录到本地队列，前端明确提示已排队，联网后自动补发，绝不能假装成功。落地时我给每条记录生成唯一标识，服务端按它做幂等去重，重试不会造成重复下单；队列项还要记下操作类型、参数和发生时间，涉及库存这类有时序要求的要带版本号做冲突校验。交互上我把状态拆成已提交、等待网络、失败待人工三种，失败要给出重试入口而不是自动吞掉。另外要考虑多次离线的合并，连续改同一条记录时队列里只保留最新值。边界是队列本身也要有上限和过期策略，否则长期离线会把本地存储撑满。
- 怎么保证「缓存的外壳 HTML」和「被缓存的 JS」版本始终一致？
  - 回答：结论是靠统一的版本标识同时命名缓存和产物，让外壳 HTML 与它引用的脚本出自同一次发布。构建时我生成一个发布标识，既写进产物的文件哈希也写进缓存名，把 HTML 和 JS 打进同一组缓存桶，activate 时按前缀整体替换，这样就不会只换一边。另一条防线是主动校验，install 时把外壳 HTML 取回来，检查里面引用的脚本路径与当前构建产出的清单是否一致，不一致就当安装失败、继续用旧版本服务。落地时还要让页面启动时上报它自己的发布标识，出问题时能一眼看出用户跑的是哪一版。边界是外壳里若有服务端动态注入的内容，同样要受版本控制约束。

### Q03-015. 实时推送该用 SSE、WebSocket 还是长轮询？请给出选择依据和边界。

**考察点**：选型题、SSE、WebSocket、长轮询、WebTransport、代理与网关限制

**参考答案**

结论先给：服务端到浏览器的单向推送用 SSE，需要双向实时交互用 WebSocket，只有在极老的客户端或网络环境受限时才退到长轮询。三者的差异不只是「协议不同」，而是连接模型、运维成本和失败模式的差别。

SSE（Server-Sent Events）是 HTTP 响应流：服务端返回 `text/event-stream`，用 `data:`、`event:`、`id:`、`retry:` 四个字段分行推送。浏览器端一行 `new EventSource(url)` 就能用，内建断线自动重连、重连时自动带上 `Last-Event-ID` 请求头让服务端续传，服务端还能用 `retry:` 控制重连间隔。代价是它只能服务端到客户端单向推，客户端要发数据得另开一个普通 HTTP 请求通道；而且因为它是普通 HTTP 响应，任何一层网关的响应缓冲没关掉就会导致推送被攒住不下发——这是实践中最常见的「SSE 不动」原因，需要服务端设置 `X-Accel-Buffering: no` 或等价配置并关闭压缩中间层。

WebSocket 是独立的全双工协议，走 HTTP/1.1 升级握手，之后是二进制帧。适合聊天、双人协同编辑、在线游戏状态同步、需要客户端高频上行（音频流、指针位置、实时协作光标）这类场景。代价是它穿不过很多企业网关和 CDN（部分环境不支持 Upgrade 头），需要额外的负载均衡配置，且浏览器 API 没有内建重连，断线重连、心跳保活、消息序号去重、离线消息补拉全都要自己实现。

长轮询是客户端发起一个服务端挂起、直到有数据或超时才返回的请求，拿到响应后立刻再发下一个。它的价值只在两个场景：客户端环境不支持 SSE/WebSocket；或者需要在不引入长连接基础设施的前提下穿越某些严格代理。缺点是每个用户都占住一个服务端连接和内存，超时值难调，太短浪费请求、太长延迟高。

WebTransport 是基于 HTTP/3 的双向传输接口，支持多路流、无连接模式以及类似 UDP 的 datagram 模式，并允许应用层介入拥塞控制。它更接近「浏览器里的 QUIC 客户端」，适合对延迟和丢包语义有精细要求的场景，比如实时音视频、游戏状态同步、边缘计算下发任务。但它的落地程度明显落后于 SSE 和 WebSocket，绝大多数生产环境还不具备条件接入，因此当下面三个问题的答案都是「是」时再考虑它。

选择依据。什么时候用 SSE：只需要服务端单向推，消息量中等偏低（比如通知、任务进度、监控指标、LLM 逐 token 输出），团队想省掉长连接网关的运维成本。什么时候用 WebSocket：需要双向且上行频繁，或者消息是二进制协议，或者需要房间、广播、在线状态这类连接级能力。什么时候用长轮询：没有别的选择时，或者需要兼容极老环境。什么时候都不该用：消息本身不实时（可以走轮询接口或 Webhook 回调）；只需要在页面可见时更新，后台不关心；高频刷新的场景该降采样；以及为了「实时」而牺牲接口幂等性——实时通道推的通常是提示，真正的数据仍要走幂等的查询接口确认。

**面试官追问**
- SSE 在网关后面推不出去时，你会按什么顺序排查？
  - 回答：结论是按从外到内的顺序查，三步能定位。第一步确认响应头确实是 text/event-stream，如果返回的是别的类型，说明服务端或网关这一层就已经不对。第二步查网关与 CDN 的响应缓冲，这是实践中最常见的原因，反向代理默认会缓冲上游响应，把推送攒成一大块再发出来，现象就是连接建立着但数据迟迟不来，需要关掉缓冲或设置 X-Accel-Buffering 为 no。第三步确认服务端真的按行 flush 了，很多框架要显式刷缓冲才把行推出来。落地时我还会加一条心跳行，防止网关在空闲超时后悄悄掐断连接。边界是跨域鉴权和负载均衡超时也要按环境逐个排除。
- WebSocket 断了以后，怎么保证客户端不丢也不重收消息？
  - 回答：结论是靠序号加客户端去重两侧配合。服务端给每条消息带上递增序号或业务 id，客户端记录已经确认到的位置，重连时把这个位置带上请求续传，服务端按序号只补发缺口的部分。客户端收到消息后按 id 去重，重复的直接丢弃，因为重连时的边界消息很容易被发两遍。落地时我把 lastEventId 或自维护的游标持久化到 sessionStorage，这样页面刷新后还能续上；同时服务端要保留一段可回溯的消息日志，否则超出保留窗口的位置只能让客户端重新拉一次全量快照。边界是补发窗口有限，超出范围的缺口要靠接口重新拉取对齐。
- 什么信号说明一个业务场景其实不需要实时通道？
  - 回答：结论是出现这几类信号就说明该退回轮询或者幂等查询接口。第一个信号是消息本身不实时，比如只是通知某个任务完成了，用户过几分钟自己会去看结果，那用轮询更省。第二个信号是只在页面可见时才需要更新，后台并不关心，没必要维持长连接。第三个信号是更新频率高到可以降采样，每秒刷新一次价格完全可以改成按分钟。第四个也是最关键的一个：如果为了实时而放弃了接口的幂等性，把实时通道当成了数据来源，那就不该走实时，应该让实时只负责推提示，数据仍然走幂等的查询接口确认。

---

### Q03-016. 手写一个健壮的 SSE 客户端：自动重连、指数退避、抖动、携带 Last-Event-ID，并支持手动关闭。

**考察点**：手写、SSE、EventSource、重连退避、指数退避加抖动、lastEventId、主动关闭

**参考答案**

SSE 的原生 `EventSource` 自带断线重连，但它有两个不足：重连间隔不可控（虽然服务端可以用 `retry:` 指定，但很多后端没实现），以及无法携带自定义请求头（比如 Authorization）。因此生产环境通常要自己封装一层，既能控制退避策略，又能统一管理生命周期。

```ts
export interface SseClientOptions {
  url: string
  withCredentials?: boolean
  onOpen?: () => void
  onMessage: (payload: { data: string; event: string; id: string | null }) => void
  onError?: (err: unknown) => void
  maxDelay?: number
  baseDelay?: number
}

export function createSseClient(opts: SseClientOptions) {
  let source: EventSource | null = null
  let retryTimer: number | undefined
  let attempt = 0
  let lastEventId: string | null = null
  let manuallyClosed = false

  function connect() {
    if (manuallyClosed) return

    source = new EventSource(opts.url, {
      withCredentials: opts.withCredentials ?? false,
    })

    source.onopen = () => {
      attempt = 0 // 连上就重置退避，避免成功后再次失败时又等很久
      opts.onOpen?.()
    }

    source.onmessage = (e: MessageEvent) => {
      if (e.lastEventId) lastEventId = e.lastEventId
      opts.onMessage({ data: e.data, event: e.type, id: lastEventId })
    }

    source.onerror = () => {
      // readyState === CLOSED 表示浏览器放弃重连，需要自己接管
      if (source?.readyState === EventSource.CLOSED) {
        scheduleReconnect()
      }
    }
  }

  function scheduleReconnect() {
    if (manuallyClosed || retryTimer !== undefined) return

    attempt += 1
    const base = opts.baseDelay ?? 1000
    const cap = opts.maxDelay ?? 30_000
    const delay = Math.min(base * 2 ** (attempt - 1), cap)
    // 加抖动，避免服务端恢复瞬间所有客户端同时涌入
    const jittered = delay * (0.7 + Math.random() * 0.6)

    retryTimer = window.setTimeout(() => {
      retryTimer = undefined
      connect()
    }, jittered)
  }

  function close() {
    manuallyClosed = true
    if (retryTimer !== undefined) {
      clearTimeout(retryTimer)
      retryTimer = undefined
    }
    source?.close()
    source = null
  }

  connect()

  return { close, get lastEventId() { return lastEventId } }
}
```

设计要点有四个。指数退避必须配抖动，否则服务端重启后所有客户端会在同一毫秒一起重连，把刚恢复的服务端再次打垮，这也是「重连风暴」的典型成因。`lastEventId` 要在应用层也存一份，因为浏览器自动重连时会把 `Last-Event-ID` 放进请求头，但如果你自己重连（比如用 fetch 实现），就必须手动带上这个头，服务端据此续传。手动 `close()` 必须置一个标记，否则 `onerror` 里排的重连定时器会把它又拉起来，形成「关了还在连」的泄漏。

什么时候不该用原生 `EventSource`：需要 Authorization 头、需要自定义请求体、需要在服务端推送二进制帧。这三种情况要换成 `fetch` 加 `ReadableStream` 手写 SSE 解析——按行切分、识别 `data:`、`event:`、`id:` 前缀、以空行作为事件边界，并配合 `AbortController` 实现取消。

另外要和页面生命周期联动：用 `visibilitychange` 在页面转后台时主动断开（减少服务端无效连接和费用），回到前台再重建连接；重建时带上保存的 `lastEventId`，服务端就能从断点继续，而不是从头推一遍。这条在直播、监控看板、日志流类场景里几乎是必备的。还有一条实务建议：让服务端定期发心跳（心跳行的格式是单独一行的冒号注释），否则中间的 NAT 或网关会在空闲超时后悄悄掐断长连接，前端看到的现象却是「连接状态还是打开，但再也收不到数据」，排查起来非常费时间。

**面试官追问**
- 为什么要给指数退避加抖动，去掉会出什么问题？
  - 回答：结论是指数退避只按失败次数递增间隔，所有客户端的重连时刻会高度对齐，去掉抖动就等于埋下一场重连风暴。服务端恢复的瞬间，成千上万个客户端按同一个节奏同时重连，刚起来的实例再次被压垮，然后客户端继续退避、服务端再次变慢，形成恶性循环。抖动就是在这个基础上乘一个随机比例，把重连时刻打散开。落地时我给退避设一个基数和一个上限，再乘上大约正负三成的随机浮动。边界是抖动不能盖过上限，也不能让第一次重试就随机得离谱，否则弱网设备的首次连接成功率会被拖低。另外连上之后要立刻清零计数。
- 服务端没有下发 `id:` 字段时，断点续传还能怎么做？
  - 回答：结论是没有 id 就没有 Last-Event-ID，浏览器自动重连也带不上，只能自己在应用层维护一个游标。我会用最后一条消息的业务字段做游标，比如单调递增的消息序号，重连时把它作为查询参数或自定义请求头带上，服务端据此从那个位置之后继续推。这个游标必须由服务端保证单调且不重复，否则续传会漏或者重。如果服务端连序号都不给，只能退而用内容哈希这类近似办法，准确性就打折了，这种情况下更实际的做法是让客户端重连后主动拉一次快照接口补齐状态。边界是游标要和服务端的日志保留窗口对齐，超出窗口要能退回全量快照。
- 用 `fetch` 手写 SSE 解析，最容易写错的边界是什么？
  - 回答：结论是最容易错的是把响应一次性读完，而不是按行流式解析。fetch 的 body 是 ReadableStream，必须用读取器增量取数据、按行切分、以空行作为事件边界，再逐条识别 data、event、id 这几个前缀，多行 data 还要按规范拼接。另一个常见错处是忽略注释行，以冒号开头的心跳行必须跳过；再一个是列号与偏移没算准，data 后面只有一个空格时要剥掉，空格的位置决定了值从哪里开始。落地时我会写一个小的解析器把行缓冲、事件边界和字段解析分开处理，配上心跳与取消两条测试用例兜底。边界是取消要用 AbortController 而不是靠标志位，否则读取器会一直挂着，页面切走时连接和内存都释放不掉。

---

### Q03-017. View Transitions API 解决了什么问题？什么时候该用，什么时候不该用？它的代价在哪？

**考察点**：View Transitions、document.startViewTransition、快照与形变动画、跨文档视图过渡、限制

**参考答案**

结论：View Transitions 把「DOM 更新前后的视觉过渡」交给浏览器原生处理，开发者只需要描述「哪些元素在变化」，浏览器自动完成旧状态截图、新状态截图、元素匹配、差异形变与动画。它最大的价值是消掉了过去手写 FLIP 动画时最麻烦的一段——在不知道新布局尺寸的情况下怎么补间。

同一文档内的用法是把状态更新包进 `document.startViewTransition(callback)`：

```js
function switchTab(next) {
  const update = () => {
    currentTab = next
    renderTabs()
    renderPanel()
  }
  if (!document.startViewTransition) {
    update()
    return
  }
  document.startViewTransition(update)
}
```

回调里只做「同步地」改完 DOM，浏览器会在改之前抓一张旧状态的快照，改之后抓一张新快照，再按元素身份和 `view-transition-name` 做匹配，形变过渡用 transform 与 opacity 补间，位置与尺寸对不上时会做缩放形变。

跨文档（MPA）之间的过渡则用 CSS 声明：

```css
@view-transition {
  navigation: auto;
}
::view-transition-old(root),
::view-transition-new(root) {
  animation-duration: 240ms;
}
```

配合给需要单独动画的元素加 `view-transition-name`。这是页面级导航过渡（列表页到详情页）最自然的用法。

代价要说清楚。快照是要占内存的，多个大面积快照同时存在会造成内存压力，移动端低端机更明显；动画期间浏览器需要接管合成，页面上如果有持续变化的元素（视频、实时图表、正在滚动的列表）会出现快照冻结或明显卡顿；`startViewTransition` 的回调必须是同步完成的 DOM 更新，异步数据要提前准备好，否则过渡会等到数据到达才发生，甚至被取消；而且当前实现以 Chromium 系为主流可用，其余内核在逐步跟进，跨浏览器体验一致性需要产品侧接受差异——具体支持情况以 MDN 的兼容性表为准，不要凭记忆写版本号。

什么时候该用：页面级或区块级的状态切换，比如路由跳转、Tab 切换、列表筛选排序后的重排、模态框与抽屉的进出、图片的加载前后占位过渡。这些场景里旧布局与新布局差异明显、手写 FLIP 成本高，而原生过渡能自动完成匹配与补间，代码量能降到几行。

什么时候不该用：高频连续更新（实时数据刷新、拖拽、动画跟随鼠标），每次更新都触发一次快照与合成，代价远超收益；需要逐帧精确控制的动效（用 Web Animations API 或 CSS 动画）；列表项数量大且在滚动中（快照一个长列表几乎必然卡顿）；以及低端设备优先的页面——此时应该先保证功能与首屏，而不是加过渡。

**面试官追问**
- 手写 FLIP 要做哪四步，原生 View Transitions 帮你省掉了哪一步？
  - 回答：结论是 FLIP 四步是 First、Last、Invert、Play：量旧位置、量新位置、把元素反向位移回视觉上的原位、再播放动画补间到新位置。原生 View Transitions 帮你省掉的是 Invert 里补间所需的计算，也就是在不知道新布局尺寸的情况下怎么算出位移和缩放，这恰恰是手写 FLIP 最难也最容易写出抖动的地方，因为布局一改就要重算。原生做法是浏览器在 DOM 更新前抓一张旧状态的快照、更新后抓一张新快照，再按元素身份和 view-transition-name 做匹配，形变过渡直接用 transform 与 opacity 补间。落地时我只在路由切换、Tab 切换这类明确的状态切换上用。边界是回调必须同步完成 DOM 更新，异步数据要提前准备好，否则过渡会推迟甚至被取消。
- `view-transition-name` 必须唯一吗，不唯一会怎样？
  - 回答：结论是必须唯一，它是浏览器匹配新旧快照里同一个元素的唯一依据。重复的名字会让浏览器无法确定元素身份，结果是过渡被跳过或者直接报错，元素不会被正确配对动画，视觉上就变成没有过渡或者错乱地动。实践中最常见的踩坑是给一个列表里的多个同类元素都写了同一个 view-transition-name，或者在多个组件里复用了同一个命名。落地时我保证名字在整页范围内唯一，需要动画的元素动态分配名字并在渲染前统一生成。边界是默认的 root 是浏览器自动分配的，不需要手动写，但自己显式指定时不能和 root 撞名；另外名字数量过多会增加快照开销。
- 动画执行期间用户在页面上点了按钮，会发生什么？
  - 回答：结论是交互会照常派发，不会被屏蔽，但很可能打断当前过渡。浏览器在动画期间接管合成，页面被拍成静态位图，而 startViewTransition 的回调要求同步完成 DOM 更新，如果异步数据这时才到，过渡会被推迟甚至直接取消，用户看到的就是点了之后动画卡住或者跳过去。落地时我把需要的数据在触发过渡之前就准备好，回调里只做同步的 DOM 更新；过渡期间用 pointer-events 把旧快照屏蔽掉，避免用户点到被冻结的旧元素上；同时给过渡设置超时兜底，超过预期没结束就放弃动画进入新状态。边界是用户主动点击导致的取消是可接受的降级，不能接受的是过渡无限期挂着。

---

### Q03-018. WebGPU 的现状和适用边界是什么？什么场景值得上，什么时候完全不该上？

**考察点**：选型题、WebGPU、着色器与管线、计算着色器、兼容性降级、迁移成本

**参考答案**

结论：WebGPU 是浏览器暴露 GPU 能力的一套现代接口，用命令式管线、着色器、绑定组、资源视图的方式把图形与通用计算暴露给网页，是 WebGL 之后的一次能力升级。但它不是「WebGL 的替代品必须立刻迁移」，判断标准应该落在「你是否有真实的 GPU 计算需求」。

机制上要讲清它多出了什么。WebGL 是建立在 OpenGL ES 之上的即时管线接口，只能做图形，着色器只有顶点与片元两类，且很多状态是全局的。WebGPU 提供了显式的管线对象、独立的着色器阶段、统一的资源绑定模型，并且支持计算着色器——这意味着网页里可以做通用并行计算：机器学习推理的前向计算、粒子系统的大规模模拟、图像与视频的像素级处理、密码学运算、蒙特卡洛采样，这些在 WebGL 里只能绕道模拟成纹理运算。其次是资源与内存模型更清晰，可以避免一些「纹理单元不够」「状态切换抖动」这类管线状态导致的瓶颈。

现状要诚实。WebGPU 在 Chromium 系桌面浏览器上已经可用并被主流引擎库支持，其他内核的落地进度明显更慢；移动端的支持情况又是另一档。具体兼容矩阵以 MDN 和 caniuse 为准，不要凭记忆写版本号。这直接影响结论：面向全量用户的产品不能把它作为唯一渲染路径。

什么时候用：已经有 WebGL 项目且遇到明确的管线状态瓶颈、或者有明确的通用 GPU 计算需求（本地推理、图像处理、科学计算）；需要一致的跨平台 API 而不想分别维护 WebGL 与 Metal 转译层；以及正在做渲染引擎或复杂可视化产品的团队。

什么时候不该用：只是画图表、画简单动画、处理 2D 画布——Canvas 2D 和 WebGL 完全够用，WebGPU 只会增加复杂度；已有的 WebGL 实现稳定流畅，重写收益低于成本；需要覆盖大量旧设备或非 Chromium 内核用户，却没有精力维护降级路径；团队缺乏图形学基础而业务并不需要自定义渲染；以及「听说 WebGPU 更快」就先重写一遍——WebGPU 的优势是能力而非自动提速，在相同负载下未必更快。

落地时必须有工程约束：用 `navigator.gpu` 做特性检测，并保留 WebGL 或 Canvas 2D 的回退路径；着色器编译在运行时发生，首次进入要处理编译延迟与失败；移动端 GPU 差异大，需要按能力分级降级而不是按浏览器版本判断；不要假设 `timestamp-query` 这类可选能力一定可用，必须单独检测；最后，图形应用的稳定性问题往往比性能问题更难查，务必做长时间运行的资源回收检查——纹理、缓冲、着色器模块用完要显式销毁。

**面试官追问**
- WebGPU 相比 WebGL，除了「更快」之外还有哪些结构性差异？
  - 回答：结论是不止更快，还包括接口模型本身的结构性升级。WebGL 是建立在 OpenGL ES 之上的即时管线接口，着色器只有顶点与片元两类，很多状态是全局的、切换管线要靠一堆调用去改，容易撞上纹理单元不够和状态切换抖动这类瓶颈。WebGPU 提供显式的管线对象、独立的着色器阶段和统一的资源绑定模型，资源与内存模型也更清晰。落地时这几条差异直接决定了代码组织方式：着色器模块、绑定组布局、管线对象都要显式创建和管理，资源用完要显式销毁。边界是它的优势是能力而非自动提速，同样负载下未必更快，也不能作为唯一渲染路径。
- 计算着色器能解决哪些 WebGL 很难做的问题？
  - 回答：结论是计算着色器能做通用并行计算，这是 WebGL 里很难干净表达的一类需求。WebGL 只能把数据塞进纹理、用纹理采样去模拟矩阵运算，写起来别扭而且带宽开销大，像机器学习推理的前向计算、粒子系统的大规模模拟、图像与视频的像素级处理这些都只能绕道模拟。而计算着色器提供的是真正的工作组并行模型，同一个算法能写成几十行而不是用纹理运算硬凑。落地时我会先确认瓶颈确实是并行计算缺失，而不是某处实现写得低效。边界是着色器编译在运行时发生，首次进入有明显延迟还要处理编译失败，移动端要按能力分级降级。
- 如果让你给一个现有 WebGL 项目做迁移评估，你会看哪些指标？
  - 回答：结论是看四类指标，不看听说更快。第一是现有实现里有没有明确的管线状态瓶颈，表现是每帧大量状态切换、着色器编译或纹理单元不够，如果帧时间主要花在提交命令而不是算力上，迁移才有意义。第二是有没有通用 GPU 计算需求，本地推理、图像处理是这类需求的典型场景。第三是要覆盖的设备与浏览器比例，非 Chromium 内核与移动端占比很高时，收益会被降级路径的维护成本吃掉。第四是现有 WebGL 实现的稳定性，已经跑稳的项目重写等于把已解决的问题重新引入一遍风险。落地时我会把评估结论写成带数字的收益与成本对照再决定立项。

---

### Q03-019. Shadow DOM 解决了什么问题？插槽的机制是什么？它的代价和边界在哪？

**考察点**：Shadow DOM、attachShadow、样式隔离、slot、slotchange、事件重定向、CSS 变量

**参考答案**

结论：Shadow DOM 提供两样东西——样式隔离和 DOM 封装；插槽（slot）提供这两者之间的「内容分发」通道。代价是隔离同时也是阻隔：全局样式进不去，事件语义被重定向，很多依赖全局 DOM 查询和全局 CSS 的第三方组件库会失效。

机制上，`attachShadow({ mode: 'open' })` 会在宿主元素下挂一棵 shadow tree，shadow tree 里的节点不属于文档树，`document.querySelector` 查不到。样式上，shadow tree 内部的规则不会泄漏到外部，外部样式也默认进不去，能作用到 shadow 内部的选择器只有三类：`:host`（选中宿主本身）、`::slotted(x)`（选中被分配进插槽的 light DOM 元素）、以及 `host-context` 这类带祖先条件的变体。真正的穿透通道是 CSS 自定义属性：自定义属性是继承的，会自然穿过 shadow 边界，这是目前做主题定制和设计系统下传的标准做法。

插槽机制是：shadow tree 里写 `<slot name="header"></slot>`，light DOM 里写 `<div slot="header">…</div>`，浏览器就把这个 div 渲染到 slot 的位置。没写 `slot` 属性的默认内容会落到没有 `name` 的默认插槽里。未被分配的节点默认不显示（要保留兜底内容就写在 `<slot>` 内部）。插槽内容变化时会在 slot 上派发 `slotchange` 事件，Shadow DOM 的内容分发是实时的。可以用 `assignedNodes()` 拿到被分配的节点。注意一个限制：插槽只分配 light DOM 的**直接子节点**，不能把深层子树分发到嵌套插槽里。

事件的边界是第二个坑。事件从 shadow 内部向外冒泡时会跨越边界，但 `event.target` 会被**重定向**成宿主元素（这是为了不泄露内部结构），所以在宿主上监听时拿到的 target 是宿主，而 `event.composedPath()` 才是真实路径。用 `event.target.closest()` 在宿主上做委托时要意识到这一点。另外 `focus`、`blur`、`mouseenter` 这些不冒泡的事件默认不会穿透边界，需要在创建 shadow root 时指定 `composed: true`（焦点相关事件默认 composed 为 false）。

实践上的成本必须讲。页面的全局 reset 样式、字体声明、主题变量不会自动进入 shadow tree，需要通过 CSS 变量或 `adoptedStyleSheets` 注入；表单控件的自动填充、原生校验气泡在 shadow 内的表现和外部不一致；无障碍方面，跨 shadow 边界的焦点顺序和屏幕阅读器播报需要专门验证；服务端渲染与 hydration 对 shadow DOM 的支持在各框架里成熟度不同，需要实测而不是想当然。

什么时候用：设计系统的组件库、需要隔离样式避免污染的嵌入式控件（富文本编辑器、地图控件、日期选择器）、以及明确要求封装内部结构的第三方组件。什么时候不该用：一个简单到没有样式隔离需求的应用，为了「高级」而全部套上 shadow，结果是主题、字体、无障碍全面返工。

**面试官追问**
- 为什么说 CSS 自定义属性是穿透 shadow 边界的标准通道，限制条件是什么？
  - 回答：结论是自定义属性是继承的，继承天然穿过 shadow 边界，而普通选择器不会，所以它成了主题定制与设计系统下传的标准通道。限制条件有三层：一是它只能传值不能传规则，跨边界改变的是变量本身而不是选择器匹配行为，复杂的主题切换逻辑仍要靠 adoptedStyleSheets 注入样式表；二是它传的是最终值不是语义，shadow 内部如果写死了颜色，外部再传变量也覆盖不掉，组件内部必须全部引用变量而不是硬编码色值；三是继承链上任意一层都能覆盖，链路深了排查费劲。落地时我给变量定一套统一命名约定并集中维护。边界是它只传值不传行为。
- `slotchange` 事件能用来做什么，怎么用它做懒渲染？
  - 回答：结论是 slotchange 能在插槽分配结果发生变化时通知我，用来做按需渲染和尺寸自适应。落地时我先在 shadow 内部只放一个轻量占位，真正的重内容留到 slotchange 触发、确认 assignedNodes 里确实有内容了再渲染，这样用户没传内容的组件就完全不付出渲染代价；当 light DOM 里的内容宽度变化、需要 shadow 内部跟着调整布局时，也靠这个事件来触发重算。配套的是用 assignedNodes 拿到被分配的节点，注意它默认只返回元素节点，需要文本节点时要传 flatten 选项。边界是 slotchange 只报告分配结果的变化，不报告内容自身的尺寸变化，后者要用 ResizeObserver 来感知，两者配合才能既省渲染又不漏布局调整。
- 事件穿透 shadow 边界时，`target` 变成了什么，怎么拿到真实元素？
  - 回答：结论是 target 会被重定向成宿主元素，外部在 host 上监听时拿到的是 host 而不是内部那个真实节点。浏览器这么设计是为了不把组件的内部结构泄露给外部脚本，代价是外部拿到的 target 失去了精度。真实路径要用 event.composedPath 取，它返回从最内层一路到 window 的完整节点数组，第一项就是最初的触发节点。落地时如果要在 host 上做委托，不能对 target 直接 closest，要遍历 composedPath 找出真正的业务节点；更省事的做法是让 shadow 内部处理完再向上冒泡一个自定义事件，外部只认这个自定义事件，接口就干净了。边界是 focus、blur 默认不穿透边界，创建 shadow root 时要显式指定 composed 才会往外派发。

---

### Q03-020. CSP 与 XSS、CSRF 的防御链路是什么？前端能做什么，服务端必须做什么？

**考察点**：CSP、nonce、hash、unsafe-inline、XSS 防御、CSRF Token、SameSite、边界划分

**参考答案**

结论：这一层的分工原则是——**服务端负责设置策略与校验，前端负责不制造漏洞、正确使用策略**。CSP、SameSite Cookie、CSRF Token 都是服务端下发的策略，前端只是遵守它们的一方；前端真正能主动做的是减少注入面与安全编码。

先看 XSS 的链路。前端能做的：一是输出转义，用框架默认的文本插值而不是 `innerHTML`，把富文本需求交给成熟的净化库而不是自己写正则；二是消灭危险执行点，不使用 `eval`、`new Function`、`setTimeout` 传字符串、`document.write` 插入外部数据；三是控制 URL 跳转，对后端返回的跳转地址做协议白名单校验（只允许 http/https 和站内相对路径），避免 `javascript:` 伪协议；四是依赖完整性，给 CDN 脚本加 SRI 与 `crossorigin`，防 CDN 被投毒；五是 iframe 慎用并加 `sandbox`，打开新窗口用 `rel="noopener noreferrer"`；六是把 CSP 违规上报到监控端，让策略在生产环境里持续可见。

服务端必须做的：设置 CSP 响应头，并且要用 nonce 或 hash 形式，而不是图省事写 `unsafe-inline`；配合 `default-src 'self'` 收紧资源来源；设置 `X-Content-Type-Options: nosniff`、`frame-ancestors` 或 `X-Frame-Options`、`Referrer-Policy`；服务端模板默认转义并做输入校验；会话 Cookie 加 HttpOnly、Secure、SameSite；登出时真正失效服务端会话。Trusted Types 这类由浏览器强制执行的能力也需要服务端下发策略。

再看 CSRF 的链路。前端的职责很有限：保证请求带上服务端分配的 CSRF Token（通常从接口读一次存在内存而不是 localStorage，避免 XSS 直接读取），以及不要用 GET 承载有副作用的操作。后端必须在写操作上校验 CSRF Token 或校验 `Origin`/`Referer` 是否在白名单内；Cookie 必须设 SameSite，`Lax` 是合理默认，跨站 iframe 场景才被迫用 `None`。CORS 不是 CSRF 防线——CORS 管的是「能不能读响应」，而 CSRF 关心的是「浏览器会不会自动带上你的身份」，这是两个不同的问题，很多人在这里混淆。

必须点出的误区有三个。一是「用了 CORS 就没有 CSRF」，错，CORS 不阻止请求被发出。二是「用了 JWT 就没有 CSRF」，错，如果 JWT 存在 Cookie 里，浏览器依然会自动带上，CSRF 依然成立，只能靠 SameSite 与 Token 缓解。三是「前端做校验就够了」，错，攻击者完全可以绕开前端直接发请求，所有权威校验必须在服务端。

CSP 有没有生效看两处：Network 面板响应头里有没有 content-security-policy 及其 report-uri；Console 里出现 Refused to execute inline script 这类提示，说明策略正在拦截，提示里会写明拦截原因和被拦截的 URL，违规上报则用来统计是哪类资源在漏。

CSRF 不用复杂工具就能复现：外部页面放一个自动提交的表单指向目标站点的写接口，在既没有 SameSite 保护、服务端也没校验 CSRF Token 时，目标接口会真的执行，因为浏览器自动带上了 Cookie。这恰好说明 CORS 拦不住请求本身，读不到响应不等于请求没发生。

**面试官追问**
- nonce 形式的 CSP 有什么缺点，静态页面站点怎么用？
  - 回答：结论是 nonce 每次响应都要重新生成并注入到页面里每一个内联脚本上，只有能动态拼装响应的服务端才做得到，静态页面站点基本用不上。纯静态站点没有响应时生成的过程，只能改用 hash 形式，把允许执行的脚本内容哈希写进响应头，或者干脆把脚本改成外链。nonce 的另一个缺点是它把策略的执行绑定在了模板渲染链路上，每加一个内联脚本就要同步改模板和响应头，两处对不上就会出现难以理解的拦截报错。落地时我更愿意把内联脚本尽量外链，实在要内联的小片段用 hash 固定住。边界是两者都不能配 unsafe-inline，否则整条策略的强度就降级了。
- CSRF Token 存 localStorage 和存内存，对 XSS 场景的影响差在哪？
  - 回答：结论是存 localStorage 时防线基本被绕过，存内存时只是好一些但并没有根本解决。XSS 脚本能直接读走 localStorage 里的 token，拿到就能构造出带正确凭据的请求去调接口，CSRF Token 就失去了意义。存内存时当前页面的脚本同样能读到，只是刷新页面就丢、不会长期留在磁盘上，持久化的窃取脚本和浏览器扩展拿不到，价值在于缩短暴露窗口而不是杜绝。我的做法是根本不用前端可读的 token 承担防线，会话凭证放 HttpOnly Cookie 让脚本读不到，再用 SameSite 加服务端校验 Origin 与 Referer 兜住跨站请求。边界是攻击者可以在事件处理器里直接读内存里的变量，所以内存存储只降低持久化窃取的风险。
- 为什么 SameSite=Lax 挡不住某些 CSRF 变体？
  - 回答：结论是 Lax 只在顶级导航加 GET 时携带 Cookie，跨站 POST 提交和 iframe 嵌入这两种形态照样会带上。这类变体很常见，比如一个隐藏表单自动提交到目标站点的写接口，属于典型 POST 型 CSRF；把目标页面塞进 iframe 也是同理。所以光靠 SameSite 不够，SameSite 能挡的只是通过导航发起的跨站请求。我落地时会再加两道：写操作上校验服务端下发的 CSRF Token，或者校验 Origin 与 Referer 是否在白名单内；并且约定有副作用的操作一律不用 GET，把状态变更只放在 POST 与 PUT 上。边界是 SameSite=None 配了 Secure 之后跨站请求全都带 Cookie，这时候 CSRF Token 就是唯一防线，不能省。

---

### Q03-021. 剪贴板 API 和 HTML5 拖拽 API 各自有什么限制？正确用法和常见坑是什么？

**考察点**：navigator.clipboard、权限与用户手势、execCommand、dragstart、dragover、drop、DataTransfer、移动端

**参考答案**

结论：这两组 API 的共同点是「都强依赖用户意图」，浏览器出于安全会设置各种门槛；差异是剪贴板是系统级资源，读写要权限，拖拽只作用于浏览器内部和部分外部目标。

剪贴板方面，现代做法是 `navigator.clipboard.writeText(text)` 与 `navigator.clipboard.readText()`，它们返回 Promise，好处是不会阻塞主线程。限制有五条。第一，必须在安全上下文（https 或 localhost）下才可用，http 页面直接不可用。第二，写入通常需要用户手势，页面初始化时静默调用会被拒绝或者被浏览器拦截。第三，读取权限在 Firefox 上默认是关闭的，在 Safari 上也需要明确的用户手势与授权弹窗。第四，写入不会同步系统剪贴板状态，需要配合 `navigator.clipboard.readText`（用户授权后）或者监听 `paste` 事件来感知外部粘贴。第五，老办法 `document.execCommand('copy')` 依然广泛使用，但它是同步 API、执行后文档的选中状态可能被清空，而且在新浏览器里可用性在收窄；它的前提是页面里存在选区，所以「选中一段文本再复制」的旧交互反而可能更稳。

三个真实坑：一是复制失败时必须给用户明确反馈，`navigator.clipboard.writeText` 会 reject，静默失败会让用户以为复制成功然后粘贴出空内容；二是在 `await` 之后调用写剪贴板可能已经丢失用户手势，稳妥做法是在事件回调里同步发起写操作；三是不要用定时轮询去抢剪贴板内容，那既不可靠也涉及隐私。

拖拽方面，标准流程是：`dragstart` 里 `event.dataTransfer.setData('text/plain', text)` 并设置 `effectAllowed`；`dragover` 里必须调用 `event.preventDefault()` 才会允许放下，不调用的话 drop 根本不触发，这是新手最常见的失败；`drop` 里 `event.preventDefault()` 并用 `getData` 取数据；`dragend` 做清理。三个细节：一是 `setData` 的类型决定能拖到哪里，想拖到外部应用（编辑器、IDE）必须用 `text/plain`；二是拖拽图片或文件要设置 `effectAllowed = 'copyMove'`，否则浏览器不会显示复制光标；三是文件拖入要用 `dataTransfer.files`，不能靠 `getData`。

最重要的边界是移动端：iOS Safari 与 Android Chrome 对 HTML5 拖拽的支持非常有限，触摸不会触发 `dragstart`。所以移动端要拖拽排序，必须自己用 Pointer Events 实现——在 `pointerdown` 里记录起点，`pointermove` 里判断位移超过阈值就进入拖拽态，用 transform 移动占位元素，`pointerup` 时计算落点并提交排序。

安全上有一条硬规则：拖入和粘贴进来的内容一律是不可信输入，绝不能因为它来自本地操作就直接 `innerHTML` 插入。

**面试官追问**
- `navigator.clipboard.writeText` 失败时你会怎么设计降级路径？
  - 回答：结论是降级到 execCommand 的复制路径，两条路都要给用户明确反馈。writeText 是异步接口会 reject，失败时页面不能静默，否则用户以为复制成功、粘贴出来是空的。降级做法是先在页面上创建选区选中要复制的文本，再调 document.execCommand 的 copy 命令，执行完把选区恢复原状；这个老接口虽然在新浏览器里可用性在收窄，但降级路径上仍是最稳的。落地时两条路我都包一层 try catch，失败就提示用户手动复制，并且提示里直接给出可全选的文本框。边界是 execCommand 依赖页面存在选区，在没有可复制内容的场景里降级也用不上。
- 为什么 `dragover` 里不调 `preventDefault` 就收不到 drop？
  - 回答：结论是 dragover 是浏览器判定这里能不能放下的信号，不调 preventDefault 就等于告诉浏览器拒绝放下，drop 事件因此根本不触发。这是新手最常见的失败，而且因为没有报错，只是静默不工作，排查起来很费时间。preventDefault 放在 dragover 里其实是标准流程的一部分。落地时我会给可放置区域加一个 CSS 类来标识，拖拽开始时用 dataTransfer 的类型判断能不能放，不能放的地方就不拦，从而把 preventDefault 的范围收到最小，避免到处阻止默认行为影响页面滚动。边界是 drop 事件里同样要调 preventDefault，否则浏览器会执行默认行为，比如把文件当成链接打开或者导航走。
- 移动端上你怎么做原生拖拽排序，关键的阈值判断在哪里？
  - 回答：结论是移动端的触摸不触发 dragstart，必须自己用 Pointer Events 实现，关键判断就在位移阈值这一步。流程是 pointerdown 记录起点，pointermove 里累计位移，超过阈值才判定进入拖拽态，否则就当作普通滚动交还给浏览器；pointerup 时按当前指针位置算出落点，插入到目标位置。阈值不能太小，否则用户想滚动列表时会被误判成拖拽；也不能太大，否则拖拽手感迟钝，通常取一个明显大于手指抖动幅度、又明显小于一屏距离的值，还要和系统边缘返回手势的判定区隔开。落地时进入拖拽态后要阻止页面滚动，用 touch-action 约束手势归属。边界是长按会触发系统菜单，长按判定和拖拽判定要做时间区分。

---

### Q03-022. preload、prefetch、preconnect、dns-prefetch 有何区别？用错了会有什么代价？

**考察点**：资源提示、preload、prefetch、preconnect、dns-prefetch、优先级、带宽竞争

**参考答案**

结论：这几个提示的差别在于「做到哪一步」和「有多着急」。`dns-prefetch` 只做域名解析；`preconnect` 建立连接（TCP + TLS）；`preload` 立刻下载当前页面确定要用的资源，优先级高；`prefetch` 在浏览器空闲时下载「可能下一步才用」的资源，优先级低，放进 HTTP 缓存等待使用。

展开说。`dns-prefetch` 只触发 DNS 查询，不建连，适合「域名多、但不确定是否会连」的批量场景，比如页面里有十几个来自同一批第三方域的图标或头像域名，一次性把 DNS 都解析掉，省掉后面的解析等待。它几乎零带宽成本，副作用也最小。`preconnect` 更进一步，把 TCP 握手和 TLS 握手都提前做掉，请求发出时就不用等建连，适合「确定要访问某个第三方域、但希望省下建连时间」的场景，比如字体 CDN、统计脚本。它不消耗请求体带宽，但每个域都要占用一个连接和一定的握手资源，滥用会挤占并发连接数。`preload` 是「现在就要用，请优先下载」，它的作用是抢在 HTML 解析发现资源之前就发起下载，因为 preload scanner 虽然会自动发现 HTML 里的 `<img>`、`<script>`、`<link>`，但发现不了 CSS 背景图、`@import` 引入的样式表、以及 JavaScript 动态插入的资源，这些正是 preload 的用武之地。`prefetch` 是「可能要用，但不急」，在浏览器空闲时低优先级下载，通常落在 HTTP 缓存里，典型用途是路由级代码分割的下一个页面 chunk，或者鼠标悬停后才可能打开的详情页资源。

代价与坑是这道题的真正考点。第一，`preload` 是高优先级，如果预加载了一堆当前页面用不到的资源，它们会抢走带宽，把 LCP 资源挤到后面，页面反而更慢——「preload 越多越快」是错的。第二，同一个资源同时写 `preload` 和 `prefetch` 是典型的配置冲突，浏览器可能重复下载或行为不确定。第三，preload 的资源必须能在页面早期被真实用上，否则浏览器会打印警告并浪费带宽；反过来说，写了 preload 却在 JS 里用不同的 URL 取用（比如带了不同 query），等于 preload 白做。第四，预加载字体必须带 `crossorigin` 属性，即使字体在同源也要加——因为字体请求始终以 CORS 模式发起，不加 `crossorigin` 就会下载两次，一份被丢弃，这是线上预加载字体不生效的经典原因。第五，跨域的 `prefetch` 在多数浏览器里不会真正执行，因为预取不带凭证也不带完整的跨域策略。

什么时候用哪个：首屏的关键图（LCP 候选）、关键字体、关键 CSS 里引用的资源用 `preload`；下一个路由的 JS chunk 和可能打开的详情页数据用 `prefetch`；确定要访问的第三方域用 `preconnect`；域名多但不确定要不要连的用 `dns-prefetch`。什么时候都不该用：对同一资源重复 preload 与 prefetch；把首屏用不到的图片全部 preload；在移动端弱网下 preload 多个大文件；以及在 React/Vue 项目里同时依赖框架的懒加载和手工 preload 同一 chunk——两者会打架，应该二选一。

**面试官追问**
- preload 预加载的字体一定要加 `crossorigin` 吗，为什么？
  - 回答：结论是必须加，即使字体与页面同源也要加。原因是字体请求始终以 CORS 模式发起，而浏览器把带 crossorigin 和不带 crossorigin 的请求当成两次不同的请求，预加载的那份和页面实际引用的那份 URL 相同但模式不同，匹配不上就等于下载两次、丢掉一份，用户看到的就是字体下载了却没生效，控制台还会打出 preload 未被消费的警告。落地时我在 preload 上写 as=font 和正确的 type，同时给实际引用字体的那个 link 也加上 crossorigin，两边保持一致。边界是跨域字体还需要对方返回允许跨域的响应头，否则即便属性写对了响应也不可用。
- 怎么验证 preload 是真的生效了而不是被浏览器丢弃？
  - 回答：结论是看三处信号，缺一不可。在 Network 面板里看这个资源是否提前出现且优先级标为高，如果它和普通请求混在一起排在后面，说明提示没有起到插队作用；在控制台看有没有 preload 未被消费的警告，有警告说明地址或者 as 类型与真实请求对不上，这段预加载纯属浪费带宽；还要看它的开始时间与 HTML 下载完成时间的先后，如果晚于 HTML 下载完成才发起，那它根本没有起到提前发现的作用。落地时我把这三项做成一条排查清单，每次上线新 preload 都要过一遍。边界是跨域且对方不给 CORS 头的资源浏览器会直接忽略预加载，这类场景要换成其他方案。
- prefetch 在移动端上有什么不同表现？
  - 回答：结论是移动端的收益更不稳定、成本更明显。移动网络带宽小且流量敏感，prefetch 拉下来的下一个页面资源在当前页面上完全没有用处，却会实打实地占用带宽和流量，弱网下更可能把当前页面需要的资源挤掉，而用户未必真的会点到那个页面，于是变成纯浪费。另外跨域的 prefetch 在多数浏览器里不会真正执行，因为预取不带凭证也缺少完整的跨域策略。落地时我的取舍是移动端只对明确的下一跳做预取，比如列表页到详情页这种路径确定的场景，并且给它加体积上限。边界是弱网下预取的时机也不可控，不能指望它一定在用户点之前就绪。

### Q03-023. DOM 常用操作有哪些？为什么读写分离和批量操作比"少用 API"更重要？

**考察点**：DOM 读写分离、强制同步布局、DocumentFragment、批量插入、布局属性缓存、事件委托、innerHTML 与 XSS

**参考答案**

结论先给：DOM 操作真正贵的地方不在"用哪个 API"，而在于**代码有没有逼浏览器在写操作的间隙里同步算布局**。一次 DOM 调用本身是微秒级的，但只要一次几何属性的读取插在两次写之间，浏览器就必须立刻结算掉挂起的样式与布局，代价从"一次"放大成"每个元素一次"。

DOM API 按代价可以分三档。第一档是查询与遍历：`getElementById` 最快；`querySelector`/`querySelectorAll` 走选择器引擎并返回静态 NodeList；`getElementsByClassName` 返回的却是 live 的 HTMLCollection——这个差异是典型的坑，live 集合的 `length` 会随 DOM 变化实时更新，缓存引用后继续用会读到意料之外的结果。第二档是属性与类名写入：`classList`、`dataset`、`style` 只做样式失效标记，代价被推迟到渲染阶段统一结算。第三档是结构变更：创建、插入、删除节点会触发重排或重绘，是循环里最容易失控的一类。

常用操作按用途归口：查询用 `querySelector` 配 `closest` 找祖先、用 `matches` 做条件判断；创建用 `createElement` 与 `createDocumentFragment`；插入替换用 `append`/`prepend`/`before`/`after`/`replaceWith`，批量字符串插入用 `insertAdjacentHTML`；删除用 `remove`，整块清空用 `replaceChildren`；读写文本优先 `textContent`，它不解析 HTML、不触发布局，`innerHTML` 会重新解析 HTML 并销毁旧节点及其上挂的事件监听，`innerText` 读的是渲染后的可见文本，读取它反而会强制一次布局。

**读写分离**是核心。渲染流水线把"样式失效"和"布局计算"拆成两个阶段：写操作只做失效标记，可以攒到渲染前一起算；读操作必须拿到当前最终几何值，如果此时还有未结算的写，浏览器只能先结算再回答。

**为什么在循环里读 `offsetTop` 会触发强制同步布局**：`offsetTop` 的语义是"元素相对定位父元素边框的顶部距离"，这个值只存在于布局结果里，不存在于样式声明里。上一轮刚写的 `style.top` 已经让布局失效，此刻读 `offsetTop`，浏览器没有别的办法，只能立刻重算布局。于是循环 N 次、页面 M 个元素，代价是 N×M 量级的全文档布局，而不是一次。现象是主线程被布局计算占满、滚动掉帧，在 Performance 面板上表现为紫色 Layout 条带密集插在黄色 Recalc Style 之间。

修法三条按优先级排：两段式——先在循环外把所有要测的值一次性读完存进数组，再开第二个循环统一写，写操作只做失效标记，渲染前结算一次；把测量挪进 `requestAnimationFrame` 回调，此时上一帧布局已提交，读到的值稳定，配合 `transform` 位移就不触发重排；切 class 而不是逐条写 `style`，把 N 次样式失效合并成 1 次。

**批量操作**的核心工具是 DocumentFragment。它是内存中的离屏容器，在 fragment 上 `append` 的节点不进入文档树、不触发重排，全部构建完再一次性挂到真实节点上，只产生一次插入和一次布局；批量删除同理，用 `replaceChildren()` 顶掉逐个 `removeChild` 更省。还有个反直觉但实用的点：构造大段结构化 HTML 时，一次性 `innerHTML` 赋值通常比逐个 `createElement` + `appendChild` 更快，因为解析器在 C++ 侧，省掉了大量跨 JS 边界调用——前提是内容完全可信、且不需要保留旧节点。

**缓存布局属性**指的是 `offsetWidth`、`offsetTop`、`clientHeight`、`scrollHeight`、`getBoundingClientRect()` 这些值在同一次布局内不变，测一次存下来复用；真要跟随尺寸变化，用 `ResizeObserver` 接收通知，而不是在循环里反复测。

边界与坑要点出来。DOM 操作不是"越少越好"而是"顺序要对"：事件用委托，一个监听器管住动态增删的子节点，从事件目标用 `closest` 往上找匹配祖先，比给每个子节点绑监听更省，也天然兼容列表复用。框架与原生 DOM 的边界同样要说清：Vue 和 React 的更新都基于数据驱动，绕过框架直接改 DOM，下一次 patch 会按虚拟 DOM 重新覆盖，手改内容会被冲掉——框架项目里正确做法是改数据，裸 DOM 只适合框架不管的孤立区域（第三方富文本、图表）。最后，`innerHTML` 插入的 `<script>` 不会执行，但 `<img src=x onerror="alert(1)">` 这类事件属性仍可能触发内联代码，把服务端数据塞进 `innerHTML` 是典型的 XSS 高危路径。

选型判据：结构化、可信、大批量 → DocumentFragment 或一次性 `innerHTML`；需要保留节点引用、事件或局部状态 → DocumentFragment 逐个构建；单次少量、要精确控制 → 直接 DOM API；框架项目 → 优先改数据而不是改 DOM。

```js
// 反例：写后立刻读，每轮迭代都强制一次全文档布局
for (const row of rows) {
  row.style.height = row.offsetHeight * 2 + 'px'; // 写 → 布局失效
  const top = row.offsetTop;                      // 读 → 必须立刻结算布局
}

// 正例 A：两段式，先批量读再批量写
const heights = rows.map((r) => r.offsetHeight);   // 只结算一次布局
rows.forEach((r, i) => {
  r.style.height = heights[i] * 2 + 'px';          // 写只做失效标记
});

// 正例 B：DocumentFragment 批量插入，文档只被改动一次
const frag = document.createDocumentFragment();
for (const item of items) {
  const li = document.createElement('li');
  li.textContent = item.title;                    // 纯文本用 textContent
  frag.appendChild(li);
}
list.replaceChildren(frag);

// 正例 C：测量挪进 rAF，读到的是上一帧已提交的结果
requestAnimationFrame(() => {
  const h = box.offsetHeight;
  box.style.transform = `translateY(${h}px)`;     // 只合成，不触发重排
});
```

**面试官追问**

- 除了 `offsetTop`，还有哪些 DOM 读取会意外触发强制同步布局？哪些不会？
  - 回答：结论是凡是会返回几何数值的读取都会触发强制同步布局，纯粹读属性值和数据不会。除了 offsetTop，offsetWidth、offsetHeight、clientHeight、clientWidth、scrollTop、scrollHeight 以及 getBoundingClientRect 都属于前者，getComputedStyle 取到几何值时同样会触发。不会触发的读取有 textContent、getAttribute、dataset、classList 这些，它们只读节点自身的数据而不需要向排版引擎要答案。区别在于这些几何值只存在于布局结果里，样式声明里没有，脚本一读浏览器就必须把挂起的样式失效和布局先算完才能回答。落地时我把这些几何读取集中到循环之外先测一遍存进数组，第二轮再统一写，同时把需要跟随尺寸变化的测量挪进 ResizeObserver 回调，那时上一帧布局已经提交，读到的值是稳定的。
- DocumentFragment 里的节点什么时候真正进入文档树？它什么时候会引起一次重排？
  - 回答：结论是节点在 fragment 上追加时还不属于文档树，只有把 fragment 整体挂到真实节点上的那一刻才真正进入文档树，也只有这一次插入会引起重排。这一次挂载之所以比逐个插入省，是因为 fragment 本身是离屏容器，在它上面构建结构不触发重排也不参与样式计算，构建完一次性挂载只需要一次插入和一次布局结算。批量删除同理，用 replaceChildren 顶掉逐个 removeChild 更省，但它会移除旧子节点并丢掉它们身上挂的事件监听，需要保留监听或局部状态时就得换一种策略。另外要留意 fragment 里的节点虽然不参与布局，但几何测量仍然拿不到有意义的值，测量要放到挂载之后做。
- 在 React 或 Vue 项目里直接操作 DOM 会发生什么，为什么框架会覆盖你的修改？
  - 回答：结论是手改的 DOM 会在下一次更新时被框架覆盖掉。原因是 React 与 Vue 的更新都是数据驱动的，框架用虚拟 DOM 或者新旧树做比对，只把差异应用到真实 DOM 上，它并不记得你手动改过什么，所以你改的内容要么被新状态覆盖，要么因为和内部记录不一致而产生异常表现。我的做法是改数据而不是改 DOM，让声明式渲染去产出结果。只有在框架不管的孤立区域才用裸 DOM，比如第三方富文本编辑器、图表库自己管理的画布。即便如此，也要保证框架永远不重新渲染这个容器，比如给它一个稳定的 key 或者放在框架管辖范围之外。

---

### Q03-024. 上拉加载和下拉刷新怎么实现？触底、误触、重复请求这些边界怎么处理？

**考察点**：IntersectionObserver、scroll 节流、触底阈值、请求去重与乱序、加载中锁、失败重试、空数据、手势判定、overscroll-behavior

**参考答案**

结论先给：上拉加载（触底分页）推荐用 `IntersectionObserver` 观察一个哨兵元素，而不是监听 `scroll` 算距离；下拉刷新只能自己用 Touch/Pointer 事件实现手势判定。两者的难点都不在"怎么触发"，而在**状态机**：加载中锁、重复请求去重、乱序响应丢弃、失败可重试、到底状态终态化。

**为什么 scroll 监听要节流而 IntersectionObserver 不用**：`scroll` 是主线程上的高频同步派发事件，一次滚动手势里能连续触发几十次，处理器又跑在主线程，处理器里再读 `scrollHeight`、`clientHeight` 这类几何属性，等于把布局计算塞进滚动热路径，主线程一忙就掉帧、滚动变卡，所以必须节流——而且节流要按帧对齐，用 `requestAnimationFrame` 每帧最多处理一次，并给监听器加 `{ passive: true }` 以免阻塞滚动。`IntersectionObserver` 完全不同：它由浏览器在渲染流水线的"更新渲染"阶段统一计算并批量投递回调，不在 scroll 事件的同步派发路径上，而且只在元素与根的交叉状态越过阈值时才回调，不随像素连续触发；回调执行时布局已是最新状态，读几何值不会额外引发强制同步布局。用 IO 的代价是"失去控制权"——拿不到精确滚动距离，也拿不到滚动方向，这些要靠额外记录 `scrollTop` 或哨兵位置来补。

**触底阈值**要做成常量而不是精确等于零。IO 用 `rootMargin: '0px 0px 200px'` 提前一段距离就发起下一页，滚动流畅的用户不会看到"已经到底了还在转圈"的空白期；scroll 方案对应 `scrollHeight - scrollTop - clientHeight < 200`。阈值太小会频繁触发并浪费请求，太大会让用户先看到空白。提前量的代价是用户快速滚动时会请求用不上的数据，200~300px 是常见折中。

**重复请求去重**和**加载中锁**是两件事，必须都做。锁是一次只允许一个请求在飞，用状态位或状态机 `idle | loading | error | noMore` 拦住并发进入；去重防的是"同一个页码被请求两次"，除了靠锁，还要靠**请求序号**：每次发请求记一个自增 token，响应回来先比对是否仍是最新，不是就丢弃。这一条防的是网络乱序——用户快速上滑再下滑，旧请求可能后到，不做序号校验，旧响应会覆盖新数据或造成列表重复。也可以用 `AbortController` 直接取消上一次请求，但取消只是释放资源，真正的正确性保障仍要靠序号校验，因为取消请求不代表响应一定不会到达。

**请求失败重试**的正确语义是"不推进页码，重试同一页"。失败后把状态置为 `error` 并展示重试入口，用户点击时重新请求当前页，而不是跳过这页往下拉，否则数据会缺一段。IO 在这里有个容易忽略的行为：哨兵元素仍在视口内，但交叉状态没有变化，**IO 不会再次回调**，所以失败后必须由重试按钮显式调用加载函数，不能指望 IO 自己再触发。

**空数据与不足一屏**是两件事。空数据是接口返回条数为零或总数用尽，此时必须进入 `noMore` 终态并停止一切加载尝试，否则会变成无限请求。不足一屏是内容装不满一屏：IO 方案天然能处理，哨兵仍在视口内、交叉状态不变，浏览器会在下一帧继续投递回调，于是自动加载下一页直到填满或到终态；scroll 方案则必须自己判断 `document.documentElement.scrollHeight <= window.innerHeight` 时主动触发一次加载，否则用户会停在一屏内容上、永远不触底。

**误触下拉的手势判定**是下拉刷新最容易出问题的地方。要点三个：一是先判方向，`touchmove` 里比较纵向与横向位移，只有纵向明显大于横向且方向向下才进入"下拉"候选态，否则横向滑动的列表会被误判成下拉；二是要判滚动位置，只有 `scrollTop === 0` 时下拉才成立，否则用户在页中间随手一滑就触发刷新；三是设位移阈值，达到阈值才真正刷新，未达到要平滑回弹。另外要在 `touchstart` 记录起点、在 `touchend` 依据最终位移决定"刷新"还是"回弹"，不能只看 `touchmove` 中途的状态。还有一个平台层面的坑：iOS 的橡皮筋回弹是系统行为，前端无法用 `preventDefault` 拦掉原生下拉刷新，只能用 CSS `overscroll-behavior-y: contain` 关掉滚动容器的溢出行为，再用 `touch-action` 约束手势归属。

选型判据：原生列表、元素数量可控 → IO 哨兵，代码最少、掉帧风险最低；需要精确控制加载时机或需要知道滚动方向 → scroll + rAF 节流，但必须加 `passive: true` 且不在处理器里做重活；内容行高不固定且条目上千 → 在分页之上再叠虚拟列表，否则 DOM 节点本身会成为新瓶颈；下拉刷新只在移动端有意义，桌面端不要为了统一而做。

```js
// 上拉加载：状态机 + 序号防乱序 + IO 哨兵
const PAGE_SIZE = 20;
let state = 'idle';        // idle | loading | error | noMore
let page = 0;
let seq = 0;

async function loadMore() {
  if (state === 'loading' || state === 'noMore') return;  // 加载中锁 + 终态拦截
  state = 'loading';
  const token = ++seq;
  try {
    const res = await fetch(`/api/list?page=${page + 1}&size=${PAGE_SIZE}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const { items = [], total = 0 } = await res.json();
    if (token !== seq) return;                              // 过期响应丢弃，防乱序覆盖
    if (items.length === 0) { state = 'noMore'; renderEmpty(); return; }
    page += 1;
    appendItems(items);
    state = page * PAGE_SIZE >= total ? 'noMore' : 'idle'; // 到底即终态
  } catch (err) {
    state = 'error';                                        // page 不推进，重试同一页
    renderError(() => loadMore());                          // 手动重试，IO 不会自己再触发
  }
}

const io = new IntersectionObserver(([entry]) => {
  if (entry.isIntersecting) loadMore();
}, { root: null, rootMargin: '0px 0px 200px', threshold: 0 });
io.observe(document.querySelector('#sentinel'));
```

```js
// 下拉刷新：方向判定 + 滚动位置判定 + 阈值回弹
const MAX_PULL = 80;
const TRIGGER = 40;
let startY = 0, startX = 0, pulling = false, decided = false;

scroller.addEventListener('touchstart', (e) => {
  startY = e.touches[0].clientY;
  startX = e.touches[0].clientX;
  pulling = false;
  decided = false;
}, { passive: true });

scroller.addEventListener('touchmove', (e) => {
  const dy = e.touches[0].clientY - startY;
  const dx = e.touches[0].clientX - startX;
  if (!decided) {
    if (Math.abs(dy) < 8 && Math.abs(dx) < 8) return;     // 小位移先观望
    decided = true;
    pulling = dy > 0 && Math.abs(dy) > Math.abs(dx);        // 纵向占优且向下才算下拉
  }
  if (!pulling || scroller.scrollTop > 0) return;           // 已滚起来就不是下拉
  const pull = Math.min(dy, MAX_PULL);
  indicator.style.transition = 'none';
  indicator.style.transform = `translateY(${pull}px)`;
}, { passive: true });

scroller.addEventListener('touchend', async () => {
  if (!pulling) return;
  pulling = false;
  const pulled = parseFloat(/translateY\(([-\d.]+)px\)/.exec(indicator.style.transform)?.[1] ?? '0');
  indicator.style.transition = 'transform .2s';
  if (pulled >= TRIGGER) {
    indicator.style.transform = `translateY(${TRIGGER}px)`;
    await refresh();
  } else {
    indicator.style.transform = 'translateY(0)';
  }
});
```

**面试官追问**

- `IntersectionObserver` 的回调为什么不会触发强制同步布局，它在流水线的哪个阶段被投递？
  - 回答：结论是它的回调由浏览器在渲染流水线的更新渲染阶段统一计算并批量投递，不在 scroll 的同步派发路径上。scroll 事件是主线程上的高频同步派发，处理器里读几何值就会立刻结算布局，代价直接砸在滚动热路径上；IntersectionObserver 则由浏览器在渲染时机统一算好交集状态再投递回调，此时布局已经是最新状态，回调里读几何值不会再引发强制同步布局。这也解释了它只在交叉状态越过阈值时触发一次，而不是随像素连续触发。代价是失去了控制力：拿不到精确滚动距离与滚动方向，需要自己记录 scrollTop 或者靠哨兵的位置来补。
- 请求返回乱序时，除了请求序号还有什么手段能保证列表顺序正确？
  - 回答：结论是可以用 AbortController 取消上一次请求释放资源，但取消不代表响应一定不会到达，正确性还是得靠序号校验兜底。另外也可以按页码把数据插到确定位置，而不是无脑追加到末尾，这样即使乱序到达列表顺序也不会错，代价是插入成本比追加高一些。还有一种做法是让服务端返回带版本号的快照，客户端只接受版本号不小于当前值的响应。我的取舍是以序号校验为主线，它是唯一能挡住响应已到达才被取消这一种情况的手段。另外要保证序号比较覆盖的是同一次查询，切换筛选条件后旧的响应即使序号更大也不该被采纳。
- 用 IO 时如果接口失败，哨兵还在视口内，为什么它不会自动重试？你怎么补上这个缺口？
  - 回答：结论是哨兵仍在视口内、交叉状态没有变化时 IO 不会再次回调，所以它不会自己重试。缺口要靠显式补上：失败时把状态置为 error、页码不推进，由重试按钮直接调用加载函数重试同一页；因为重试是显式调用，不依赖 IO 的回调，所以即使哨兵状态没变也能正常重发。状态机同时承担去重与终态两个职责，loading 状态下拦截并发进入，返回空结果时进入 noMore 停止一切加载尝试。失败与空结果必须区分处理，否则重试会变成无限请求。另一个容易忽略的点是失败时要把哨兵移出视口或者临时断开观察，否则用户滚动一次就会触发一轮新的请求。

---

### Q03-025. 单点登录（SSO）是怎么实现的？前端到底承担哪些职责？

**考察点**：OIDC 授权码流程、PKCE、state 防登录 CSRF、Cookie 跨域属性、第三方 Cookie 限制、BFF 会话、静默续期、登出、前端职责边界

**参考答案**

结论先给：**SSO 的实现主体在服务端和身份中心，前端只做两件事——发起登录跳转和携带凭据**。面试里最该先澄清的误解是"前端能不能自己实现登录"：不能。登录是身份认证问题，必须由服务端校验凭据、签发并管理会话或令牌，前端在 `localStorage` 里写一个 `userInfo`、或者自己签一个 JWT，都只是"前端认为用户已登录"，任何敏感接口仍要服务端独立校验令牌签名、有效期和权限范围。前端自造登录状态等于没做认证。

先分清三个常被混用的词。SSO 是用户体验目标——用户在系统 A 登录一次，访问系统 B、C 不再重复输入；OAuth 2.0 是授权协议，解决"这个应用能访问我在那边的什么资源"；OIDC 是建立在 OAuth 之上的认证协议，用 `id_token` 把身份信息带给客户端。绝大多数 SSO 落地用的是 OIDC，而 OIDC 的规范流程是授权码流程加 PKCE。

授权码流程的步骤是：前端把用户重定向到身份中心的授权端点，带上 `client_id`、`redirect_uri`、`scope`（含 `openid`）、`state` 和 PKCE 的 `code_challenge`；身份中心认证成功后带着 `code` 重定向回业务系统的回调页；回调页把 `code` 连同 `code_verifier` 交给后端换取令牌，再立刻用 `history.replaceState` 把 URL 里的 `code` 清掉——这一步不能省，否则授权码会泄漏到 Referer、浏览器历史和前端监控日志里。PKCE 用 `code_verifier` 与其哈希 `code_challenge` 绑定，保证即使授权码在重定向途中被截获也换不到令牌；`state` 用于防登录 CSRF，回调时必须比对，不一致直接拒绝。

Cookie 的跨域属性是前端必须讲清的一层，因为它直接决定"凭据能不能被自动带上"。`Domain` 决定 Cookie 发往哪些域，设成父域可以让兄弟子域共享会话，但同时也让父域下所有子域都吃得到这份 Cookie，XSS 的影响面被放大；`Path` 限定路径。`SameSite` 决定跨站请求是否携带：`Lax` 是合理默认，允许顶级导航的 GET 带上、挡掉大多数跨站写请求；`Strict` 更严，但会导致从外部链接跳进来时第一次请求不带 Cookie，出现"登录态丢失"的怪现象；`None` 允许跨站携带，但必须同时是 `Secure`，且只对真正的跨站场景有意义。`HttpOnly` 让 JS 读不到会话 Cookie，`Secure` 强制只走 HTTPS。还需要知道 `credentials: 'include'` 才能让跨站 XHR 带上 Cookie，默认的 `same-origin` 不会。

第三方 Cookie 的现状是这道题的时代感所在。Safari 早就通过智能防跟踪对第三方 Cookie 做了限制和分区，Firefox 的严格 Cookie 隔离实际上让第三方 Cookie 失去了原本的跨站语义，Chrome 则沿着隐私沙箱的方向推进第三方 Cookie 的弃用，同时提供用户侧的开关与新的替代 API；推进节奏一直在调整，但趋势已经明确：**不能把"依赖第三方 Cookie 维持会话"当作可靠假设**。这直接打掉了两个经典方案：一是跨域共享会话 Cookie，二是用隐藏 iframe 做静默续期——后者在严格分区下拿不到身份中心的会话，静默登录会静默失败。因此现在的工程取向是往回撤：能用同源后端会话就不要跨域；跨域场景改用 OIDC 授权码加 PKCE 的可见跳转，把续期做成后端会话续期而不是前端隐藏 iframe；第三方场景用隐私增强的联邦凭据这类新 API 作为方向，而不是硬扛分区。

前端的具体职责可以列成七条：发起登录跳转并生成 `state` 与 PKCE 参数；处理回调页的 `code`、校验 `state`、清空 URL；决定令牌放哪——内存（最防 XSS，但刷新即丢，需要配合刷新令牌）、`localStorage`（XSS 可读）、`sessionStorage`（关标签页即失）、HttpOnly Cookie（JS 读不到但会被自动带上，换来的是 CSRF 风险，需要 `SameSite` 加 CSRF Token 配合）；携带凭据，即带上 Cookie 或 `Authorization` 头；处理令牌过期与 401，用一次性重定向重登并防止重定向循环；处理登出，前端清本地状态只是第一步，真正的登出要走身份中心的 `end_session` 端点销毁会话，多应用场景还需要 `front-channel` 或 `back-channel` 通知其他应用清状态，并处理多标签页之间的登出同步（`BroadcastChannel` 或 `storage` 事件）。

**边界与坑**：跨子域共享 Cookie 时，父域 Cookie 会被所有子域共享，XSS 的爆炸半径变大；令牌放 `localStorage` 后任何 XSS 都能直接偷走令牌并以用户身份调用接口，放 HttpOnly Cookie 则要防 CSRF——这是一个此消彼长的权衡，没有两全；多应用登出常常只清了本应用的令牌，身份中心的会话还在，用户回来依然自动登录，表现为"登出后又进去了"；静默续期失败必须有可见跳转的降级路径，否则用户会遇到毫无提示的白屏。

选型判据：同域多应用（`a.example.com`、`b.example.com`）→ 统一身份中心加父域共享会话 Cookie，最简单；纯前端 SPA 配自有后端 → 走 BFF 或后端会话，用 HttpOnly Cookie 同源携带，最稳也最省心；接入第三方 SaaS → OIDC 授权码加 PKCE，必要时用后端代理换令牌；跨完全不同的域做 SSO → 依赖身份中心加可见跳转续期，不要指望第三方 Cookie。什么时候都不该用：implicit flow、把 JWT 放 `localStorage` 再自造"已登录"标志、用前端 `localStorage` 跨应用共享登录态。

```js
// 发起授权码登录：state 防登录 CSRF，PKCE 防授权码被截获后盗用
const state = crypto.randomUUID();
const codeVerifier = crypto.randomUUID().replace(/-/g, '');
sessionStorage.setItem('oidc_state', state);
sessionStorage.setItem('oidc_verifier', codeVerifier);

const url = new URL('https://idp.example.com/authorize');
url.searchParams.set('response_type', 'code');
url.searchParams.set('client_id', 'spa');
url.searchParams.set('redirect_uri', `${location.origin}/callback`);
url.searchParams.set('scope', 'openid profile');
url.searchParams.set('state', state);
url.searchParams.set('code_challenge', await sha256Base64Url(codeVerifier));
url.searchParams.set('code_challenge_method', 'S256');
location.href = url.toString();
```

```js
// 回调页：校验 state → 换令牌 → 立刻清掉 URL 里的 code
const params = new URLSearchParams(location.search);
const code = params.get('code');
if (!code || params.get('state') !== sessionStorage.getItem('oidc_state')) {
  throw new Error('state 校验失败，拒绝该授权码');
}
history.replaceState(null, '', location.pathname); // 清掉 code，避免泄漏到 Referer 与日志

// 用 code + verifier 换令牌走自己的后端，由后端持有会话 Cookie
const res = await fetch('/api/session', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  credentials: 'include',
  body: JSON.stringify({
    code,
    code_verifier: sessionStorage.getItem('oidc_verifier'),
  }),
});
```

**面试官追问**

- `SameSite=Lax` 和 `Strict` 在"从外部链接跳进来"这个场景下分别会出现什么现象？
  - 回答：结论是 Strict 下从外部链接点进来的第一个请求完全不带 Cookie，页面会短暂表现成未登录态，Lax 因为允许顶级导航携带 Cookie，从外部链接进来登录态通常还在。这个差异会影响登录态的判定时点，Strict 下首次渲染拿不到用户信息，页面可能先闪一下游客态再补上。我的取舍是默认用 Lax，需要更严格隔离的关键操作改用 Strict 配合 CSRF Token，同时让前端不把登录态的渲染绑死在首屏那一次请求上。还要注意 Lax 也拦不住顶级导航的 GET 型请求，如果服务端有副作用的接口用了 GET 方法，跨站点一下同样会带上 Cookie，所以写操作应当一律使用 POST 并校验 Token。
- 令牌放 `localStorage` 和放 HttpOnly Cookie，XSS 与 CSRF 两个风险各自怎么变化？
  - 回答：结论是放 localStorage 时 XSS 能直接读走完整令牌，风险高，但请求不会自动带凭证所以 CSRF 风险低；放 HttpOnly Cookie 时 XSS 读不到，CSRF 风险却上升。放 localStorage 时任何 XSS 都能直接读出令牌并以用户身份调用接口，完全不需要用户交互，而且令牌在磁盘上是明文长期留存的，这比一次性窃取更糟。放 HttpOnly Cookie 时脚本拿不到凭证，攻击者只能诱导浏览器自动发送同源 Cookie，防护要转而依赖 SameSite、CSRF Token 与 Origin 校验。我的取舍是会话凭证放 HttpOnly Cookie 并配 SameSite=Lax，短期访问令牌也优先走 Cookie 或者服务端 Session，绝不把长期有效的刷新令牌放进任何前端可读的存储里。
- 为什么隐藏 iframe 的静默续期在第三方 Cookie 受限后会静默失败，前端要怎么发现并降级？
  - 回答：结论是静默续期依赖隐藏 iframe 加载身份中心页面并借用它的会话 cookie，而浏览器收紧第三方 cookie 之后，那个 iframe 里的请求不再被视为身份中心的第一方上下文，拿不到会话，于是刷新令牌拿不到、续期就静默失败了。前端必须主动检测这种失败：续期请求返回时区分是没有刷新令牌、刷新被拒还是网络错误，确认是会话侧不可用时降级成一次可见跳转，把用户带到身份中心重新登录并带上回跳地址，不要让用户停在没有提示的白屏。检测上可以给续期接口设一个较短的超时，超时或返回未授权都直接触发降级，同时在两条路径上都上报埋点。

---

> 本章部分题干参考自 [febobo/web-interview](https://github.com/febobo/web-interview)（JS每日一题 社群维护的前端面试题库，其声明允许注明出处后转载）；答案、追问与取舍分析为本库原创重写。

---

