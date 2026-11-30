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
  - 要点：先用 Performance 面板录一次首屏，看 Recalc Style、Layout、Paint 三条火焰图哪条最长，判断瓶颈属于解析、样式、布局还是绘制；再定位 LCP 元素是图还是文本，最后才查网络与资源体积。
- `defer`、`async`、`type="module"` 三者对解析阻塞的影响分别是什么？
  - 要点：三者都不阻塞 HTML 解析。`defer` 脚本要等解析完成按顺序执行，`async` 下载完立刻执行且顺序不确定，`type=module` 默认就是 defer 语义，同样不阻塞解析。
- 为什么把 CSS 放进 HTML 比放在外部文件更快，这是不是绝对成立？
  - 要点：内联 CSS 省掉一次请求往返，关键样式能更早可用所以通常更快；但它让 HTML 变大且无法被单独缓存，重复访问反而更慢，所以不是绝对成立。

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
  - 要点：录制 Performance 面板，看 Main 轨道是否出现密集的粉色 Layout 条带插在黄色 Recalc Style 条带之间，这通常是读写混合的信号；也可以开 Paint flashing 看重绘范围，定位代价集中在哪块。
- `transform: translateX()` 和改 `left` 都能移动元素，为什么前者更适合做动画？
  - 要点：`transform` 属于只合成属性，改它绕开重排和重绘；`left` 是几何属性，每帧都会触发 layout 并连带下游元素重算，所以动画更贵。
- 什么情况下重排反而比提升合成层更划算？
  - 要点：改动少、范围小、且结果需要真实影响文档流时，一次重排成本很低；而提升合成层要额外付出一份纹理显存和合成调度开销，层数失控反而更卡。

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
  - 要点：`will-change` 是可以精确添加与移除的预告，只在动画期间存在，结束后能释放层；`translateZ(0)` 永久把元素提升为合成层，即使不再动画也一直占着纹理显存。
- 怎么量化一个页面的合成层内存开销，阈值定在哪里算异常？
  - 要点：用 DevTools 的 Layers 面板列出每个层的名称、内容尺寸和内存估算，把层纹理总面积与页面本身比较；总面积超过三倍视口面积、或层数超过一屏元素数量，就该回头砍层。
- 移动端对层数量的容忍度为什么比桌面端低？
  - 要点：移动端显存小，且 GPU 是分块渲染的，每多一层就多一份纹理分配和一批合成命令，内存压力和合成耗时都更容易先触顶。

---

### Q03-004. 事件从触发到处理完经历哪几个阶段？currentTarget 和 target 有什么区别？

**考察点**：事件流、捕获阶段、冒泡阶段、目标阶段、stopPropagation、stopImmediatePropagation

**参考答案**

结论：一个事件从触发到处理完毕，会依次经过捕获阶段、目标阶段、冒泡阶段。顺序是 window 开始由外向内捕获（window → document → html → body → … → 目标元素的父节点），到达目标时进入目标阶段，在 DOM 规范里目标阶段既算捕获也算冒泡，此时如果同一个元素上同时注册了捕获和冒泡两个监听器，它们会按注册顺序都被调用；随后事件从目标向上冒泡回 window。

由此推出四个实用结论。第一，target 是事件最初发生的那个元素，currentTarget 是当前正在处理事件的元素，两者只在目标阶段相等。第二，注册在祖先上的冒泡监听器里，target 永远是最深的那个元素，currentTarget 是祖先自己——这正是事件委托成立的基础。第三，事件派发时传播路径已经确定，事后再往 DOM 插入节点不会改变这次派发的路径，所以「事件触发时才插入的节点收不到本次事件」。第四，`stopPropagation()` 会阻止事件继续传播到下一个节点，但**不会**阻止同一节点上剩余监听器的执行；要阻止同节点上的其他监听器，要用 `stopImmediatePropagation()`，它连同阻止传播的效果一起生效。

三个高频坑。一是很多人以为 `preventDefault()` 能阻止冒泡，实际上它只取消默认行为（表单提交、链接跳转、复选框切换、文本选中），冒泡照旧进行。二是冒泡假设对一部分事件不成立：focus、blur 不冒泡，要用 focusin、focusout；mouseenter、mouseleave 不冒泡，要用 mouseover、mouseout；元素上的 scroll 事件不冒泡，但 document 上的 scroll 冒泡。三是事件穿过 Shadow DOM 边界时 target 会被重定向，监听器在 host 上收到的 target 是 shadow 内部那个元素而不是 host，要拿完整路径得用 `composedPath()`。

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
  - 要点：`stopPropagation()` 只阻止事件继续传播到下一个节点，同一节点上剩余监听器仍会执行；`stopImmediatePropagation()` 连同节点上其他监听器一起阻止，且它包含前者的效果。
- 在 document 上做事件委托有什么性能收益，什么情况下反而更慢？
  - 要点：委托让容器上只挂一个监听器，子元素增删都不用重新绑定；但回调里要先从 `event.target` 往上 `closest` 反查匹配祖先，匹配层级深、节点极多时这笔开销可能超过直接绑定。
- Shadow DOM 里的事件冒泡到外部时，target 会变成什么？
  - 要点：事件穿过 Shadow DOM 边界时，`target` 会被重定向成宿主元素，而不是 shadow 内部那个元素；宿主上监听到的 target 是 host，要拿完整路径得用 `composedPath()`。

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
  - 要点：会误触发，`select` 的交互也会冒泡到容器。避免办法是在 `closest` 找到委托目标后先判断事件源是否落在 `select` 这类原生控件内部，是就直接返回不执行动作。
- 事件委托能替代 `focusin` 委托吗，为什么？
  - 要点：能，但要用 `focusin` 而不是 `focus`。`focus` 和 `blur` 不冒泡，挂在祖先上收不到；`focusin`、`focusout` 是冒泡的，正是为这种委托场景设计的，委托本身仍然成立。
- 虚拟列表滚动时用委托有什么额外要注意的点？
  - 要点：虚拟列表的节点会被复用和卸载，委托必须靠 `data-id` 之类的业务标识判断意图，不能靠节点引用；同时卸载的节点不应再响应事件，要校验命中结果仍在容器内。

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
  - 要点：`touchstart` 之后浏览器要等回调执行完才知道会不会有后续滚动或缩放，加 passive 可以让它立即返回；`touchmove` 在滚动过程中高频触发，加 passive 的收益最大，卡顿也主要出在这里。
- `scroll` 事件在元素上和在 document 上，冒泡行为有什么不同？
  - 要点：元素上的 `scroll` 事件不冒泡，父容器收不到；`document` 上的 `scroll` 会冒泡到 `window`。所以做整页滚动监听通常挂在 `document` 上，元素滚动则必须直接绑在元素上。
- 什么时候你需要「非 passive」的滚动监听器，举个真实例子？
  - 要点：当你确实要调用 `preventDefault` 改变默认行为时，就必须注册成非 passive，比如阻止页面滚动或接管橡皮筋回弹。反过来 passive 下再调 `preventDefault` 不但无效，浏览器还会主动报错。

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
  - 要点：bfcache 是浏览器把整个页面状态留在内存里的往返缓存，返回时瞬间恢复而不是重新加载；只要页面注册了 `unload` 监听器，很多浏览器就会放弃把它放进 bfcache，所以要弃用 `unload` 改用 `pagehide`。
- `visibilitychange` 和 `pagehide` 分别应该在什么场景下使用？
  - 要点：`visibilitychange` 是页面在后台与前台之间切换时的唯一可靠通知，用来做资源回收与成本削减；`pagehide` 是页面真正离开的可靠信号，用来做卸载清理和同步保存状态，两者职责不同不该混用。
- 页面切后台时，哪些资源必须停，哪些可以留着？
  - 要点：必须停的是轮询与定时器、WebSocket 心跳、SSE 重连、大图视频播放，IndexedDB 定时落盘改为按需。可以留着的是已缓存的数据和 DOM 状态，但回到前台要主动重新拉一次增量数据，不能依赖后台攒下的结果。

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
  - 要点：localStorage 写入是同步阻塞的，调用返回时数据已经落盘。在长列表渲染或频繁调用 `setItem` 的循环里，每次写入都占住主线程，表现就是掉帧，写入量大时尤其明显。
- sessionStorage 在多标签页之间到底共享不共享，行为为什么不一致？
  - 要点：sessionStorage 按标签页隔离，新开的标签页拿不到原标签页的数据。但 `window.open` 打开的同源标签页在部分浏览器里会拿到一份拷贝，改动互不同步，这是各浏览器实现上的差异。
- 离线场景下你为什么不能只靠 localStorage 做数据层？
  - 要点：容量只有几 MB 量级，是同步写入会卡主线程，而且只能存字符串，存不了 Blob 和大体积结构化对象，也做不了索引和事务。离线数据层要用 IndexedDB。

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
  - 要点：跨站回调必须配 `SameSite=None`，且必须同时满足 `Secure` 属性和 HTTPS 这两个条件，否则浏览器直接拒收。还要确认 `Domain` 和 `Path` 覆盖回调地址，否则请求根本带不上 Cookie。
- Cookie 数量和大小限制会带来什么线上问题，你会怎么处理？
  - 要点：超量的 Cookie 会被浏览器静默丢弃，线上表现为随机几个接口没登录态，很难定位。处理办法是合并 Cookie、只存必要的会话标识，把体积大的数据挪到服务端或 localStorage。
- `Expires` 和 `Max-Age` 同时存在时以谁为准，为什么？
  - 要点：以 `Max-Age` 为准，它优先级更高。`Expires` 是绝对时间点，`Max-Age` 是相对秒数，后者不受客户端与服务端时钟偏差影响，所以行为更可预测。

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
  - 要点：SSR 站点可以让服务端渲染时直接下发会话 Cookie，前端只管带 Cookie，用 HttpOnly 加 SameSite 就能防 XSS 窃取与 CSRF。纯前端 SPA 没有服务端渲染这一环，更容易退化成把令牌放 localStorage，XSS 风险显著更高。
- 如果必须支持「多标签页同时登录同一账号」，Cookie 方案要注意什么？
  - 要点：Cookie 是同源共享的，多标签页登录同一账号会互相覆盖，令牌轮换时更要注意并发刷新被顶掉。要用刷新令牌轮换加并发去重，多标签页之间还要同步登录登出状态。
- localStorage 里的用户信息在离职交接时算不算数据泄露风险？
  - 要点：算。localStorage 里的内容明文留在磁盘上，任何 XSS 都能直接读走，离职交接或设备转手时都可能带出账号信息。所以敏感凭证不该放进去，用户信息也应最小化、脱敏。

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
  - 要点：事务在控制权交回事件循环时可能自动提交，`await fetch()` 把控制权交了出去，事务可能已经关闭，后续 request 会抛 `InvalidStateError`。规避办法是让请求链在同一批微任务里发起，或把网络请求放到事务之外。
- 需要对某个字段做范围查询时，索引怎么建，写起来有什么代价？
  - 要点：在 `onupgradeneeded` 里用 `createIndex` 按 `keyPath` 建索引，范围查询用 `IDBKeyRange` 限定。代价是每次写入都要维护索引，索引越多写放大越明显，而且升级时改索引要走版本迁移。
- 怎么在多标签页之间同步 IndexedDB 的数据变更？
  - 要点：最直接的是用 `BroadcastChannel` 广播变更通知，各标签页收到后再从 IndexedDB 重新读取；也可以用 IndexedDB 自身的版本变更机制，但要注意 `onversionchange` 时必须主动关闭连接。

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
  - 要点：不能。Worker 里没有 window、document 和 localStorage，只有独立的 self 全局环境，DOM 相关能力一概不可用。共享数据的办法是用 `postMessage` 传值，或者让 Worker 自己去读写 IndexedDB。
- 多个标签页各自建 WebSocket 和用 SharedWorker 建一条，账怎么算才划算？
  - 要点：多个标签页各建一条连接，成本是服务端连接数、内存和心跳流量都乘以标签页数。SharedWorker 只建一条连接并把消息广播给所有标签页，标签页越多、连接越贵时越划算。
- 什么量级的计算量才值得起一个 Worker，有没有判断标准？
  - 要点：先用 Performance 面板确认主线程真的被占满，再看任务是否 CPU 密集、可切分、结果能通过结构化克隆或 Transferable 传回。任务很轻或依赖 DOM 时，起 Worker 的通信与序列化成本反而更高。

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
  - 要点：`addAll` 是全有全无，一个 URL 404 就让整个 install 失败、页面继续由旧版本服务，适合资源少且必须全部可用的应用外壳。资源多或某个资源可能失败时，用逐个 `add` 并各自兜住错误更稳。
- 怎么保证一个带 hash 的静态资源在版本更新后一定能拿到新的？
  - 要点：内容哈希变了 URL 就变了，缓存 key 天然绕开旧缓存。关键是让版本号参与缓存名，并在 `activate` 里按前缀清掉旧缓存，防止旧资源一直占配额。
- Service Worker 缓存的响应和 HTTP 缓存的响应，浏览器是怎么配合的？
  - 要点：Service Worker 缓存是应用层自己控制的离线可用层，HTTP 缓存是浏览器标准的资源复用层。fetch 事件里命中 SW 缓存就直接返回，根本不进 HTTP 缓存；未命中时才走网络，响应体只能读一次，要写回缓存必须先 clone。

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
  - 要点：应该用的情况是用户明确点了有新版本是否刷新这类提示，由用户决定时机。绝对不要在页面有未保存状态、正在编辑或长会话应用里自动调用，因为当前页面跑的仍是旧 JS，容易出现新页面配旧缓存的错配。
- 离线时写操作失败了，前端应该怎么设计才不会丢数据？
  - 要点：把待同步的写操作记录到 IndexedDB 队列里，前端明确提示当前离线操作已排队，联网后再补发，并保证接口幂等、带上唯一标识去重，绝不能假装成功。
- 怎么保证「缓存的外壳 HTML」和「被缓存的 JS」版本始终一致？
  - 要点：靠统一版本号同时命名缓存和外壳 HTML，预缓存的外壳与 JS 必须出自同一次发布；`activate` 里按前缀清理旧缓存，否则会出现旧 HTML 配新 JS 的运行时错误。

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
  - 要点：先确认响应头是 `text/event-stream`，再查网关与 CDN 的响应缓冲是否关掉，常见要设 `X-Accel-Buffering: no` 并关掉压缩中间层，最后确认服务端确实按行 flush 了数据。
- WebSocket 断了以后，怎么保证客户端不丢也不重收消息？
  - 要点：服务端给每条消息带序号或业务 id，客户端记录已确认的位置，重连时带上这个位置请求续传。客户端按 id 去重，重复消息直接丢弃，服务端按序号只补发缺口部分。
- 什么信号说明一个业务场景其实不需要实时通道？
  - 要点：消息本身不实时、只需要页面可见时更新、频率高到可以降采样，或者为了实时牺牲了接口幂等性。出现这些信号就该退回轮询或查询接口，实时通道只用来推提示，数据仍走幂等查询确认。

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
  - 要点：指数退避只按次数递增间隔，所有客户端的重连时刻会高度对齐，服务端恢复的瞬间大家一起涌入，把刚恢复的服务端再次打垮。抖动把重连时刻打散，避免这种重连风暴。
- 服务端没有下发 `id:` 字段时，断点续传还能怎么做？
  - 要点：没有 `id:` 就没有 `Last-Event-ID`，浏览器自动重连也带不上。可以自己在应用层维护一个游标，比如用最后一条消息的内容或时间戳，重连时作为查询参数带上，由服务端从该位置续推。
- 用 `fetch` 手写 SSE 解析，最容易写错的边界是什么？
  - 要点：最容易错的是把响应一次性读完而不是按行流式解析。必须用 `ReadableStream` 增量取数据、按行切分、以空行作为事件边界，并正确识别 `data:`、`event:`、`id:` 前缀，多行 data 需要拼接。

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
  - 要点：FLIP 是 First、Last、Invert、Play，即量旧位置、量新位置、反向位移回去、再播放。原生 View Transitions 帮你省掉的是 Invert 那一步里补间所需的计算，浏览器直接完成快照匹配与形变。
- `view-transition-name` 必须唯一吗，不唯一会怎样？
  - 要点：必须唯一。重复的名字会让浏览器无法确定元素身份，新旧快照匹配不上，结果是过渡被跳过或直接报错，元素不会被正确地配对动画。
- 动画执行期间用户在页面上点了按钮，会发生什么？
  - 要点：交互会照常派发，但可能打断当前过渡：浏览器在动画期间接管合成，而 `startViewTransition` 的回调必须同步完成 DOM 更新，异步数据要提前准备好，否则过渡会等到数据到达才发生甚至被取消。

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
  - 要点：WebGPU 提供显式的管线对象、独立的着色器阶段和统一的资源绑定模型，而 WebGL 只有顶点与片元两类着色器且很多状态是全局的。另外 WebGPU 的资源与内存模型更清晰，避免纹理单元不够和状态切换抖动。
- 计算着色器能解决哪些 WebGL 很难做的问题？
  - 要点：计算着色器能做通用并行计算，比如机器学习推理的前向计算、粒子系统的大规模模拟、图像与视频的像素级处理、密码学运算、蒙特卡洛采样。这些在 WebGL 里只能绕道模拟成纹理运算。
- 如果让你给一个现有 WebGL 项目做迁移评估，你会看哪些指标？
  - 要点：看是否存在明确的管线状态瓶颈、是否有通用 GPU 计算需求、要覆盖的设备与浏览器比例有多大、现有 WebGL 实现是否稳定。还要评估降级路径的维护成本，光听说更快不构成迁移理由。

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
  - 要点：自定义属性是继承的，会自然穿过 shadow 边界，而普通选择器进不去，所以它是目前做主题定制与设计系统下传的标准做法。限制是它只能传值不能传规则，要跨边界改变样式行为仍得靠 `adoptedStyleSheets` 之类的手段。
- `slotchange` 事件能用来做什么，怎么用它做懒渲染？
  - 要点：插槽内容变化时会在 slot 上派发 `slotchange`，可以据此感知 light DOM 的分配结果。做懒渲染时先在 shadow 里放占位，等真正分配进来再渲染重内容，避免为看不见的部分付出渲染代价。
- 事件穿透 shadow 边界时，`target` 变成了什么，怎么拿到真实元素？
  - 要点：`target` 会被重定向成宿主元素，宿主上监听拿到的是 host 而不是内部那个元素；真实元素要用 `event.composedPath()` 取，用它在宿主上做委托时才能拿到真正的内部节点。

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
  - 要点：nonce 要随每次响应重新生成并注入到每个内联脚本，服务端渲染才容易实现；纯静态页面没有动态响应，只能改用 hash 形式，或者把 CSP 下发在静态资源的响应头里。
- CSRF Token 存 localStorage 和存内存，对 XSS 场景的影响差在哪？
  - 要点：存 localStorage 时 XSS 脚本能直接读走 token，等于防线被绕过；存内存里虽然当前页面也能读到，但刷新即丢、不会长期留在磁盘上。要点是 token 尽量存内存，并配合 HttpOnly 会话 Cookie 与 SameSite。
- 为什么 SameSite=Lax 挡不住某些 CSRF 变体？
  - 要点：`Lax` 只在顶级导航加 GET 时携带，跨站 POST 型提交和 iframe 嵌入仍会带上 Cookie。所以光靠 SameSite 不够，挡不住 POST 型 CSRF，必须再配 CSRF Token 或服务端校验 `Origin`/`Referer`。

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
  - 要点：降级到 `document.execCommand('copy')`，前提是页面里存在选区，所以要先创建选区再执行。两条路都要给用户明确反馈，因为 `writeText` 会 reject，静默失败会让用户粘贴出空内容。
- 为什么 `dragover` 里不调 `preventDefault` 就收不到 drop？
  - 要点：`dragover` 是浏览器判定这里能否放下的信号，不调用 `preventDefault` 就等于告诉浏览器拒绝放下，`drop` 事件因此不会触发。这是新手最常见的失败。
- 移动端上你怎么做原生拖拽排序，关键的阈值判断在哪里？
  - 要点：iOS Safari 与 Android Chrome 的触摸不会触发 `dragstart`，必须用 Pointer Events 自己实现：`pointerdown` 记录起点，`pointermove` 判断位移超过阈值才进入拖拽态，`pointerup` 计算落点。关键阈值就在位移多大才算拖拽这一步。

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
  - 要点：要加。字体请求始终以 CORS 模式发起，不加 `crossorigin` 浏览器会当成两次不同的请求各下载一份，其中一份被丢弃，表现为字体下载了却没生效。
- 怎么验证 preload 是真的生效了而不是被浏览器丢弃？
  - 要点：在 Network 面板看该资源是否提前出现并处在高优先级，同时看控制台有没有 preload 未被消费的警告。有警告说明地址或 `as` 类型与真实请求对不上，等于白白浪费了带宽。
- prefetch 在移动端上有什么不同表现？
  - 要点：移动端弱网且流量敏感，prefetch 更容易抢走当前页面需要的带宽，收益不稳定。另外跨域的 `prefetch` 在多数浏览器里不会真正执行，所以别指望它在移动端一定生效。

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
  - 要点：会触发的还有 `offsetWidth`、`offsetHeight`、`clientHeight`、`scrollTop`、`getBoundingClientRect()` 以及取几何值的 `getComputedStyle()`，它们都会逼浏览器立刻结算布局。而 `textContent`、`dataset`、`classList` 这类不涉及几何的读取不会触发，因为它们只读数据不取几何值。
- DocumentFragment 里的节点什么时候真正进入文档树？它什么时候会引起一次重排？
  - 要点：节点在 fragment 上 `append` 时还不进文档树，只有把 fragment 一次性挂到真实节点上那一刻才真正进入文档树。这次挂载会触发一次插入引起的重排，而不是每个节点一次。
- 在 React 或 Vue 项目里直接操作 DOM 会发生什么，为什么框架会覆盖你的修改？
  - 要点：手改的 DOM 会在下一次 patch 时被按虚拟 DOM 重新覆盖掉，因为框架的更新完全基于数据驱动。框架项目里正确做法是改数据，裸 DOM 只适合框架不管的孤立区域，比如第三方富文本或图表。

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
  - 要点：IO 的回调由浏览器在渲染流水线的更新渲染阶段统一计算并批量投递，不在 `scroll` 的同步派发路径上。回调执行时布局已是最新状态，读几何值不会再引发强制同步布局。
- 请求返回乱序时，除了请求序号还有什么手段能保证列表顺序正确？
  - 要点：可以用 `AbortController` 取消上一次请求释放资源，但取消不代表响应一定不会到达，正确性还得靠序号校验兜底。另外也可以按页码把数据插到确定位置，而不是无脑追加到末尾。
- 用 IO 时如果接口失败，哨兵还在视口内，为什么它不会自动重试？你怎么补上这个缺口？
  - 要点：哨兵仍在视口内、交叉状态没有变化时 IO 不会再次回调，所以它不会自己重试。缺口要靠显式补：失败时把状态置为 `error`、页码不推进，由重试按钮直接调用加载函数重试同一页。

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
  - 要点：`Strict` 下从外部链接点进来的第一个请求完全不带 Cookie，页面会短暂表现成未登录；`Lax` 因为允许顶级导航携带 Cookie，从外部链接进来登录态通常还在。
- 令牌放 `localStorage` 和放 HttpOnly Cookie，XSS 与 CSRF 两个风险各自怎么变化？
  - 要点：放 `localStorage` 时 XSS 能直接读走完整令牌，风险高，但请求不会自动带凭证所以 CSRF 风险低；放 HttpOnly Cookie 时 XSS 读不到，CSRF 风险却上升，必须靠 SameSite 加 CSRF Token 一起上。
- 为什么隐藏 iframe 的静默续期在第三方 Cookie 受限后会静默失败，前端要怎么发现并降级？
  - 要点：Firefox 的严格 Cookie 隔离让第三方 Cookie 失去跨站语义，隐藏 iframe 里就拿不到身份中心的会话，静默登录会静默失败。前端要检测续期失败并降级成可见跳转，绝不能让用户停在无提示的白屏。

---

> 本章部分题干参考自 [febobo/web-interview](https://github.com/febobo/web-interview)（JS每日一题 社群维护的前端面试题库，其声明允许注明出处后转载）；答案、追问与取舍分析为本库原创重写。

---

