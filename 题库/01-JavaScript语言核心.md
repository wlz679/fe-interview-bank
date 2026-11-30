# 第 01 章 JavaScript 语言核心与运行时

> 本章共 28 题，覆盖：近年新增语言特性（Iterator Helpers、Promise.try、Set 运算方法、RegExp.escape、Array.fromAsync、显式资源管理）、作用域与闭包、this 的四种绑定规则、事件循环与任务队列（宏任务/微任务/rAF/requestIdleCallback、Node 与浏览器的差异）、模块系统（ESM 与 CJS、动态 import、import.meta、顶层 await、循环依赖、Tree-shaking 可行性）、Proxy 与 Reflect、Symbol 与迭代协议、生成器与异步迭代器、解构与参数默认值、尾调用优化与栈溢出、原型链与 class、垃圾回收与内存泄漏、类型转换与相等性陷阱、Number 浮点精度、正则安全与 ReDoS、structuredClone 与深拷贝的取舍。建议投入 6~8 小时，其中第 07/08/09/21 题是执行顺序类陷阱题，建议先自己推一遍再对照答案。

---

### Q01-001. Iterator Helpers 到底解决了什么问题？为什么它和数组的 map 行为不一样？

**考察点**：Iterator Helpers，惰性求值，无限迭代器，Symbol.iterator，Iterator.from

**参考答案**

先给结论：Iterator Helpers 是近两年进入标准的迭代器增强能力，它给"迭代器"补齐了 map、filter、take、drop 这类链式 API，但和数组方法有一个根本差别——**全部是惰性的**，返回的是新迭代器而不是数组，因此可以作用在无限序列上。

机制上要分两层看。第一层是协议：迭代协议由两部分组成，对象实现 `next()` 方法（迭代器协议），并在 `Symbol.iterator` 上返回自身（可迭代对象协议）。数组、Map、Set、字符串都是可迭代对象，`for...of`、解构、展开运算符都通过 `Symbol.iterator` 拿到迭代器。第二层是新增的 helper：`map`、`filter`、`take`、`drop`、`flatMap`、`reduce`、`toArray`、`forEach`、`some`、`every`、`find` 定义在迭代器原型上。因为它们返回的仍然是迭代器，所以可以继续链式调用。

惰性带来的直接收益是无限迭代器可用：

```js
function naturals() {
  let n = 0;
  return { next: () => ({ value: n++, done: false }) };
}

const first5 = naturals().map(n => n * 2).filter(n => n % 3 === 0).take(5);
console.log(first5.toArray()); // [0, 6, 12, 18, 24]
```

数组的 `map` 会立刻遍历到底并物化出一个新数组，如果源是无限的，它永远不会返回；迭代器 helper 则只在消费时才向底层要下一个值。`take(5)` 在拿到第 5 个值后就不再拉取，`drop(3)` 则先跳过 3 个。另一个细节是 `take` 的参数必须是非负整数，否则抛 RangeError。

边界与坑比 API 本身更值得追问。第一，**迭代器是一次性的**：消费完就空了，不能像数组那样重复遍历；如果要多次使用，先 `toArray()` 或用 `Iterator.from()` 重新包一层。第二，helper 不是自动挂到任意对象上的：自定义对象只有实现了 `next()` 并不够，它的原型链需要包含迭代器原型才能用 helper，`Iterator.from(obj)` 正是做这个归一化的。第三，`reduce`、`forEach`、`some`、`every`、`find` 这几个是"终止型"的，它们会消费迭代器并返回普通值而不是迭代器，链式语义在这里断掉。第四，惰性意味着错误会被推迟到消费时才抛出，写单测时要主动 `toArray()` 触发。

工程上什么时候用它：数据量未知、需要流式处理、可能无限的场景（分页游标、日志流、传感器读数）用迭代器 helper；数据量小、需要随机访问、可能要遍历多次时用数组更省事，别为了"新"而把 `[...arr]` 改写成 helper 链。

**面试官追问**
- 如果我给一个只有 `next()` 的自定义对象加上 `Symbol.iterator`，它能用 `map` 吗？还需要做什么？
  - 回答：不能直接用。helper 方法挂在内置的迭代器原型上，调用时沿原型链查找，而自定义对象的原型链末端是 Object.prototype，里面根本没有这些方法。补上 Symbol.iterator 只让 for...of 能遍历它，并不带来 helper。判定能不能用 helper，看的不是有没有 Symbol.iterator，而是原型链上有没有这些方法。落地做法是别手写继承，用 Iterator.from(obj) 做一次归一化，它会把只实现了 next 的对象包装成标准迭代器，返回值带着 helper 原型，之后就能链式调用，原对象不受影响。边界是归一化只在最外层生效，底层迭代器仍是一次性的，要重复遍历得先 toArray 或者自己再包一层。
- 惰性迭代器在 `take(5)` 之后，底层数据源会被完全读取吗？下游不消费时上游的压力如何控制？
  - 回答：不会完全读取。take 拿到第五个值就把自己标记为完成，链路上游的 map、filter 随之不再被调用，底层 next 也不会再触发，所以数据源只被拉取了前几段。我的做法是把这条链路当成真正的流来设计：分页游标每次只取一页，日志流按批消费，消费端慢的时候上游自然被背压住，不需要额外的限流开关。边界在于惰性不等于无成本，被 take 截断后，上游已经做过的映射和过滤不会回滚，所以过滤代价高的表达式要尽量贴近数据源；而下游完全不消费时惰性只保证一次都不拉取，若你手写了计数或日志埋点，那些副作用并不会被自动撤销。
- 迭代器 helper 和异步迭代器（`for await`）会不会有一套对应的异步版本？
  - 回答：目前没有对称的异步 helper 版本。机制原因是异步迭代走 Symbol.asyncIterator 这条独立协议，for await 每轮都要 await 一个 Promise，而内置那套 helper 全部是同步的，没法原样复用。落地时我在异步侧用异步生成器逐个产出，把 map、filter、take 的语义手写进生成器函数体，需要链式就把上一个生成器当作输入串起来，好处是提前 return 或 break 会触发内层的 finally 清理。边界是异步生成器在 await 期间被并发调用 next 会排队而不是并行，高吞吐场景我改成先并发收集再统一处理，同时要清楚手工实现的这套没有规范背书，行为细节得自己测。

---

### Q01-002. Promise.try 和 Array.fromAsync 分别解决了什么老问题？和手写包装有什么区别？

**考察点**：Promise.try，Array.fromAsync，同步执行语义，for await，顺序 await 与并发

**参考答案**

先给结论：`Promise.try(callbackfn, ...args)` 把"把一个可能抛错、也可能返回 Promise 的函数安全地包成 Promise"这件事标准化了，语义是**同步调用**回调；`Array.fromAsync(items, mapFn, thisArg)` 是 `Array.from` 的异步版本，等价于"用 `for await...of` 把数据收集成数组"，两者都进入标准不久，但解决的痛点都很具体。

关于 `Promise.try`。老代码里同一个需求有三种写法，各有毛病。`Promise.resolve().then(f)` 正确但会把 `f` 推迟到下一个微任务，调用者拿不到同步副作用；`new Promise(resolve => resolve(f()))` 语义正确且同步执行，但写法反直觉、容易被 reviewer 误读；`(async () => f())()` 同样同步执行，但多包一层异步函数。`Promise.try` 给出了明确的规范写法：

```js
const result = Promise.try(() => JSON.parse(raw));        // 同步抛错 -> reject
const p = Promise.try(fetchJson, '/api/user');             // 变参直接传参
```

它的判定规则是：回调**同步返回普通值**时，返回的 Promise 已经是 fulfilled 状态；同步抛错时已经是 rejected；返回 Promise 或 thenable 时按其决议异步完成。关键点是回调是在当前这一 tick 内同步调用的，这正好对齐 `async` 函数在第一个 `await` 之前的语义，也让它成为 `try/catch` 与 Promise 世界之间的桥。另外注意最终规范的形式是 `Promise.try(callbackfn, ...args)`，是**变参**形式而不是"第二个参数是错误回调"，这点常被搞混。

关于 `Array.fromAsync`。它是 `Array.from` 的异步对应物：`Array.from` 是"for 的数组版"，`Array.fromAsync` 就是"for await 的数组版"。它接受异步可迭代对象，也接受同步可迭代对象和类数组对象；传 `mapFn` 时，映射函数的返回值在放入数组前会被 await。两个输入类型的差别很关键：输入是同步可迭代对象时，元素会先被逐个 await，所以传给 `mapFn` 的元素一定不是 thenable；输入是异步可迭代对象时，每个 yield 出来的值原样传入。

最需要讲清楚的取舍是**顺序还是并发**。`Array.fromAsync` 的 await 是顺序的，和 `for await...of` 完全一致：如果元素是十个各自独立的接口请求，总耗时会叠加成十倍。所以正确做法是先并发化再交给它：

```js
// 错误：串行，耗时叠加
const rows = await Array.fromAsync(ids, id => fetchRow(id));

// 正确：并发发起，按 ids 顺序收集
const rows = await Promise.all(ids.map(id => fetchRow(id)));
```

反过来，如果元素天然有顺序依赖（比如游标分页必须拿上一个游标才能请求下一个），那 `Array.fromAsync` 的顺序语义正是你要的，用 `Promise.all` 反而会破坏顺序或直接请求失败。另一个边界是错误传播：任意一个元素 reject，整个 `Array.fromAsync` 就 reject（fail fast）；如果要"全部尝试再汇总失败项"，得在外层用 `Promise.allSettled`，或者自己在 `mapFn` 里兜底。

**面试官追问**
- `Promise.try(fn)` 和 `Promise.resolve().then(fn)` 在"副作用发生的时刻"上差一个微任务，这会带来哪些实际影响？
  - 回答：实际影响集中在副作用的可见时机。Promise.try 同步执行回调，调用语句返回时回调已经跑完，抛错同步变成 rejected，写入的全局标记、埋点事件、注册的监听器立刻可读；Promise.resolve().then 把回调推到下一个微任务，调用方这一行拿到的只是 pending 的 Promise，此刻去读副作用只会看到旧值。落地时我用 Promise.try 包装会抛错的同步解析和参数校验，让错误统一进同一条 catch 链；副作用必须紧随调用发生时用 Promise.try，只关心最终结果的话两者差别不大。边界是回调返回 thenable 时 Promise.try 也要等它决议，而微任务里抛出的异常会被上报成未捕获的拒绝，比同步抛错更难定位。
- 如果我既要并发又要保证结果顺序，有哪些写法？`Promise.all` 之外还有别的选择吗？
  - 回答：Promise.all 本身就已经同时满足并发发起和按输入顺序收集结果，它按下标建槽位，谁先完成都按原顺序落位，所以有它就不必再找别的。需要全部尝试再汇总失败项时改用 Promise.allSettled，它同样保序而且不会 fail fast，每个成员都返回自己是 fulfilled 还是 rejected 的状态。落地时我按业务语义选：要么拿到完整的结果数组，要么拿到一份成功清单加一份失败清单，配上重试和埋点。边界是这两个方法都不限制并发量，元素多时会把连接池打满，得自己加并发限制；另外顺序靠的是输入数组的下标，若在 map 之前就改了顺序，保序就没有意义了。
- `Array.fromAsync` 的 `mapFn` 里如果又返回了一个 Promise，外层还会再 await 一次吗？
  - 回答：会，而且一定会等。mapFn 的返回值在放进数组之前会被 await 一次，所以你返回 Promise 时外层必然多等一轮，这个等待是规范定下来的，不是实现细节。真正需要注意的是另一个方向：输入是同步可迭代对象时，元素会先被逐个 await，因此传给 mapFn 的元素一定不是 thenable；输入是异步可迭代对象时，yield 出来的值原样传入，才可能是 Promise。落地时我让 mapFn 尽量返回普通值，把网络请求提前并发化好再交给它，否则串行 await 会让总耗时叠加。边界是任意一个元素 reject，整个调用就 reject，前面已经成功的元素也一并丢掉。

---

### Q01-003. Set 的集合运算方法：difference 和 symmetricDifference 到底差在哪？

**考察点**：Set.prototype.union/intersection/difference/symmetricDifference/isSubsetOf/isSupersetOf/isDisjointFrom，set-like 对象，复杂度

**参考答案**

先给结论：近两年进入标准的这组 Set 方法，核心价值不是"少写几行 for 循环"，而是把**集合运算的语义一次性定义清楚**，尤其是把初学者最容易搞混的"单向差集"和"对称差集"用两个不同的方法名分开。完整的一组是七个：`union`、`intersection`、`difference`、`symmetricDifference`、`isSubsetOf`、`isSupersetOf`、`isDisjointFrom`，它们都返回新的 Set，不修改参与运算的任何一个集合。

语义逐条说清楚。`union(other)` 是并集，`intersection(other)` 是交集，这两个最直观。`difference(other)` 是**单向**差集，返回"在 this 里但不在 other 里"的元素，结果保留 this 的插入顺序。`symmetricDifference(other)` 是**双向**差集（对称差），返回"只在其中一边出现"的元素，等价于 `difference(other)` 加上 `other.difference(this)`，顺序上先按 this 的顺序，再追加 other 独有的元素。剩下三个是谓词：`isSubsetOf(other)` 判断 this 的元素是否全部包含于 other，`isSupersetOf(other)` 反之，`isDisjointFrom(other)` 判断两者是否没有交集。

最容易踩的坑就是 difference 与 symmetricDifference 的混淆。举个例子：

```js
const a = new Set([1, 2, 3]);
const b = new Set([3, 4]);

a.difference(b);            // Set { 1, 2 }    —— 去掉 b 里有的
b.difference(a);            // Set { 4 }      —— 单向，反过来结果不同
a.symmetricDifference(b);   // Set { 1, 2, 4 } —— 两边各去掉交集
```

第二个值得讲的机制是**参数不要求是真正的 Set**，而是所谓的 set-like 对象：只要同时提供 `size`、`has`、`keys` 三个能力就能参与运算。这让自定义的"类集合"对象可以直接参与运算，不需要先转成 Set。要注意数组并不满足这个约定——数组提供的是 `length` 而不是 `size`，也没有 `has`，所以传数组前一般先 `new Set(arr)` 归一化。

复杂度上，这组方法都是 O(n + m) 级别（n、m 为两个集合大小），因为每个元素都只做常数次哈希查询。手写实现通常是 `[...a].filter(x => !b.has(x))`，单看性能未必更差；真正的收益是语义明确、可读性好，以及能避免"用数组存、用 Set 去重、再转回数组"这种中间态反复横跳。

边界与坑：Set 判断成员必须用 `has` 而不是 `includes`，后者对数组是线性扫描，大数据量下差出几个数量级；Set 的元素相等性用的是 SameValueZero，对象元素是**引用相等**，两个字段相同但不同引用的对象会被当成两个元素；`isSubsetOf` 的方向别搞反（`a.isSubsetOf(b)` 是"a 是 b 的子集"）；最后，这组方法返回的都是 Set，要恢复成数组还得再展开一次，没有任何隐式转换。

**面试官追问**
- 我有一个自定义对象只有 `has` 和 `size`，没有 `keys`，能直接参与 `union` 吗？会报什么错？
  - 回答：不能。参与集合运算的对象要满足 set-like 约定，必须同时提供 size、has、keys 三个能力，has 负责判断成员，size 参与遍历次数的估算，keys 负责枚举元素，缺任何一个，规范都会在调用时抛 TypeError。落地做法是把这个对象补齐 keys，让它返回元素名构成的迭代器，若它本来就是从数组或 Map 包装来的，最省事的写法是直接暴露底层集合的 keys；补完之后就能直接参与 union，不需要先转成 Set。边界是这三个能力必须语义自洽，如果 keys 返回的名字和 has 判断的不是同一套标识，运算结果会安静地出错，所以我会补一组针对这两个方法的单元测试。
- 如果两个集合里的元素是对象，`intersection` 的结果符合预期吗？该怎么改？
  - 回答：不符合。Set 判断成员用的是 SameValueZero，对象走的是引用相等，两个字段完全相同但由不同字面量构造出来的对象会被当成两个不同元素，intersection 出来的集合往往比你预期的大，difference 也会留下本该被删掉的项。落地做法是先归一化成稳定键再运算，把对象映射成业务主键组成的 Set，算完再映射回需要的形态，并且把归一化收在一个工具函数里，别让每个调用点各写一遍。边界是对象元素一旦要按字段匹配就必须始终携带唯一标识字段，否则归一化会静默丢元素，而这类问题只有在数据里出现重复标识时才暴露出来。
- 这组方法的复杂度真的是 O(n+m) 吗？如果集合退化成大量字符串拼接会怎样？
  - 回答：在元素是短字符串或数字时是的。每个元素只做常数次哈希查询与比较，所以整体是 O(n+m)，手写 filter 版本的复杂度也差不多，真正收益在语义清晰而不是速度。退化的情形是元素本身变成很长的字符串或多次拼接的产物，这时哈希计算和相等比较都要扫完整个字符序列，成本随字符串长度线性上升，线性保证就不再成立。落地时我会在入口限制用户可控字符串的长度，把需要比较的标识先截断或者哈希成短键再放进集合。边界是这类退化不会报错，只会表现为集合运算突然变慢，所以压测时要带上真实长度的输入数据。

---

### Q01-004. 用 RegExp.escape 拼接用户输入之前，你必须知道它到底转义了什么？

**考察点**：RegExp.escape，动态正则构造，元字符集合，v flag，ReDoS

**参考答案**

先给结论：`RegExp.escape` 解决的是**一个具体且容易被忽略的环节**——把任意字符串安全地变成正则表达式里的"字面量"。它不能防 ReDoS，也不能用来转义"用户想表达的正则语法"，把它当成万能清洗函数是最典型的误用。

规范定义的转义规则一共四条，面试里能说清前两条就超过多数人。第一条：**首字符如果是十进制数字或 ASCII 字母，会被转义成 \x 形式**。例如 `RegExp.escape("foo")` 返回 `"\\x66oo"`。为什么要这么反直觉？因为如果把转义结果拼进一个更大的模式里，而它前面恰好是 `\1`、`\x0`、`\u000` 这类序列，转义后的首字符会被吞进前一个转义序列，改变语义。第二条：**正则语法字符会被加反斜杠**，包括 `^`、`$`、反斜杠本身、`.`、`*`、`+`、`?`、`(`、`)`、`[`、`]`、`{`、`}`、`|`，以及分隔符 `/`。例如 `RegExp.escape("foo.bar")` 得到 `"\\x66oo\\.bar"`，`RegExp.escape("(foo)")` 得到 `"\\(foo\\)"`。第三条：其他标点符号（逗号、连字符、等号、尖括号、井号、与号、感叹号、百分号、冒号、分号、at 号、波浪号、单引号、反引号、双引号）也走 \x 转义。第四条：落单的代理项（lone surrogate）会被转义，避免在正则里形成非法码点。

为什么不用手写 `replace`？因为"哪些字符在正则里有特殊含义"是一个会随标志位变化的集合：`u`/`v` 标志下的 Unicode 模式引入了集合运算、属性转义等新语法，手写的元字符清单永远追不上标准演进；而且上面那条"首字符"规则几乎没人会自己想到，它防的是反向引用与十六进制转义的歧义。手写转义最常见的实际错误是漏掉斜杠——如果你把结果直接塞进正则字面量源码里，就必须转义它。

但更重要的边界是：**RegExp.escape 解决的是"字面量注入"，不是"正则注入"**。如果用户输入的是一段正则表达式本身（想让你按正则去匹配），就不能转义，而应该做语法白名单校验、长度限制，并在服务端用支持线性时间正则的引擎或加超时保护。否则典型的 ReDoS 模式——嵌套量词，例如 `/(a+)+$/` 遇到长串重复的 a，或者把星号套在分组里再跟一个字符这类组合——会让回溯复杂度呈指数级膨胀，单个请求就能打满一个 CPU 核。

```js
// 安全：用户输入只当字面量
const safe = new RegExp(RegExp.escape(userInput), 'gi');

// 危险：用户输入当模式，嵌套量词 + 无边界
const unsafe = new RegExp(userInput);   // 可能被 (a+)+ 这类模式拖入灾难性回溯
```

工程建议：凡是"用户输入 → 正则"的链路，第一步先判断业务语义到底要字面量还是要模式；能字面化就一律 `RegExp.escape`；必须允许模式时，限制长度、限制嵌套层数、禁止反向引用、放到 Worker 里跑并加超时。类型上，这个 API 需要较新的 lib（TypeScript 6.0 已把 `RegExp.escape` 纳入 es2025 lib），旧工程需要自己补声明或用 polyfill。

**面试官追问**
- 如果用户输入包含十六进制转义这样的字符串，直接拼进正则会发生什么？RegExp.escape 能防住吗？
  - 回答：会出问题，而且是那种很隐蔽的问题。用户输入里形如反向引用或者十六进制转义的前缀片段，拼进更大的模式之后可能被前一个转义序列吞掉，把原本的边界吃掉，匹配结果和预期不一致，但不会报语法错。RegExp.escape 能防住，它规定首字符如果是十进制数字或者 ASCII 字母就转成十六进制形式，从而不会和前一个转义序列发生歧义。落地时我一律先把用户输入当字面量处理，再拼进模式。边界是如果业务上要的就是让用户写正则，那就不能用转义，得改走白名单校验加长度限制，并把执行放进有超时保护的隔离环境里。
- ReDoS 除了嵌套量词，还有哪些典型触发模式？在服务端怎么兜底？
  - 回答：除了嵌套量词，量词套分组再跟一个字符这种结构同样危险，交替分支里带重复内容、缺少首尾锚点导致引擎尝试所有切分方式、以及没有长度上限的输入，都会让回溯呈指数级膨胀，单个请求就能吃满一个核。服务端兜底我按四层做：先用语法白名单限定允许的构造，拒绝嵌套量词和反向引用；再限制输入长度与模式长度；然后把匹配放进 Worker 或独立进程并加超时；最后给接口加限流和并发上限。边界是超时只能止损不能替代校验，频繁被超时的请求应该单独识别出来告警，而不是当作正常流量放过。
- 我想在 Node 服务端校验一段用户提交的正则是否合法，用什么方案比直接 `new RegExp` 更安全？
  - 回答：直接 new RegExp 只回答语法是否成立，完全不回答执行是否安全，它构造成功后可以把一个灾难性回溯的模式交给引擎。安全的做法是先想清楚这份输入在业务里是字面量还是模式：是字面量就先用 RegExp.escape 处理再拼装；确实是模式就做白名单语法校验，只允许有限的构造并禁止嵌套量词与反向引用，同时限制长度。落地时我把校验放进请求入口的 schema 层，让不合规输入在到达正则之前就被挡下，再把最终模式放进 Worker 里带超时执行。边界是这一层只能防住用户直接提交的输入，若模式由服务端拼接用户的片段产生，同样要按同一套规则处理。

### Q01-005. 显式资源管理（using / await using）解决了什么问题？和 try/finally 差在哪？

**考察点**：using 声明，await using，Disposable 协议，Symbol.dispose，DisposableStack，释放顺序与异常语义

**参考答案**

先给结论：`using` 把"资源的生命周期"绑定到**块作用域**上，离开块就自动释放，而且按声明的逆序释放；它相对 `try/finally` 的核心改进不是"少写几行"，而是把清理动作变成**语言级保证**，引擎在作用域退出（含抛异常、提前 return、break）时都会触发，不再依赖人肉记得写 finally。

机制上，`using` 声明要求右侧的值实现 **Disposable 协议**——即对象上有一个 `Symbol.dispose` 方法，返回一个可选的清理函数（或 undefined）。`await using` 是异步版本，要求实现 `Symbol.asyncDispose`，引擎会在释放时 await 它。两者的差别不是风格问题：`using` 的释放是同步的，如果清理逻辑是异步的（关闭网络连接、flush 写缓冲、释放 GPU 资源），必须用 `await using`，否则引擎不会等你，清理会被截断。

```js
function readConfig() {
  using handle = openFile('config.json');   // 离开函数时自动 handle.close()
  return handle.read();
}

async function request() {
  await using conn = await pool.acquire();  // 自动 await conn.release()
  return conn.query('select 1');
}
```

第二个配套能力是 `DisposableStack` 与 `AsyncDisposableStack`：它们是栈式的容器，把多个资源集中登记，释放时按**后进先出**的顺序执行，每个 `use()` 把资源压栈、`adopt()` 接管一个已有对象的清理、`defer()` 登记一段任意清理回调。这解决的是"我要在作用域结束前释放一串东西，但它们的获取顺序和释放顺序相反"的场景。

```js
using stack = new DisposableStack();
stack.use(acquireLock());     // 后释放
stack.use(openSocket());      // 先释放
stack.defer(() => metrics.inc('done'));
```

异常语义是最值得追问的细节。如果块体抛错、同时释放过程也抛错，规范的处理是：**块体的原始错误优先抛出**，释放过程的错误被挂载为 suppressed error，可以通过错误的 `suppressed` 属性拿到。这样既不丢业务错误，也不静默吞掉清理错误——而手写 `try { ... } finally { cleanup() }` 时，如果 finally 里再抛错，原始错误会被彻底覆盖掉，这是线上排查时极难还原的故障模式。

和 try/finally 的关系可以这样定位：`try/finally` 是通用机制，`using` 是它的一个特化形式——只管"释放资源"，且释放顺序和异常合并规则被规范固定了。另外，生成器的 `return()` 方法本质上就是"提前结束生成器并触发其 finally 块"，`using` 与之配合得很好：在 `using` 块里持有生成器，离开块时生成器的 finally 会被执行。

边界与坑：`using` 声明的变量是块级 const 语义，不能重新赋值；`using` 要求运行时支持这套语法，较老的浏览器和 Node 版本需要 polyfill 或退回 try/finally；不要把"还需要长期存活的对象"登记进去（比如放进缓存的对象）；释放是同步的这一点决定了异步清理必须用 `await using`；最后，`using` 解决的是"作用域退出时释放"，它替代不了那些生命周期与作用域无关的资源（全局单例、进程级连接），那些仍然要交给显式的生命周期管理。

**面试官追问**
- 如果 `await using` 的 `Symbol.asyncDispose` 返回的是一个 rejected Promise，会发生什么？
  - 回答：释放过程会被当成一次抛错来处理。规范把块体自身的错误和释放过程的错误合并：块体没有出错时，被拒绝的释放会直接向外抛出；块体本身已经抛错时，块体的原始错误优先抛出，释放错误被挂成 suppressed error，可以从错误的 suppressed 属性上取到，不会被静默吞掉。这比手写 try/finally 更安全，因为 finally 里再抛错会把原始错误彻底覆盖。落地时我在最外层统一捕获并把 suppressed 一并打进日志，同时把清理逻辑写成幂等，避免重试清理时二次抛错。边界是同步的 using 遇到抛错同样按这套规则合并，所以不要把关键资源的释放失败当成可以忽略的噪音。
- `DisposableStack` 和 `try/finally` 组合多个资源的场景相比，好在哪？什么情况下反而更难读？
  - 回答：好在两件事被规范固定了。一是释放顺序按后进先出，你按获取顺序登记就行，不必自己倒序手写嵌套的 finally；二是异常按 suppressed 规则合并，多个资源里有一个清理失败，不会把业务错误盖掉，排查时还能把清理错误捞出来。落地时我用 use 登记资源、adopt 接管已有对象的清理、defer 登记一段任意回调，把获取和释放的对应关系集中在一处。边界是资源很少、获取和释放逻辑一眼能看完时，try/finally 其实更直白，硬上 Stack 反而多一层抽象；而清理逻辑本身有复杂分支、需要按条件跳过时，栈式登记也不如显式代码好读。
- 在 React 组件里，`using` 能替代 effect 的清理函数吗？
  - 回答：不能直接替代。using 把释放时机绑在块作用域上，而组件每次渲染都是新作用域，渲染结束块作用域就退出了，effect 的清理却要等到组件卸载才执行，两者的时机根本对不上。更麻烦的是严格模式下渲染可能被重复调用甚至丢弃，在渲染里登记资源等于把还没提交的资源也释放了。落地时我按资源性质分开处理：同步创建、不依赖 DOM 的临时资源可以在函数体内的块作用域里用 using；订阅、定时器、DOM 监听这些跟着组件生命周期走的，仍写在 effect 的清理函数里，或者用 AbortController 取消。边界是它适合函数内部的临时资源，不适合组件生命周期管理。

---

### Q01-006. 闭包到底闭住了什么？为什么循环里的闭包是个坑？

**考察点**：词法环境，作用域链，var 与 let 的差异，TDZ，IIFE，模块作用域，闭包与内存驻留

**参考答案**

先给结论：闭包不是"把某个时刻的值拷一份"，而是**函数带着它创建时的词法环境引用一起存活**。所以闭包读到的是变量**绑定**的当前值，而不是定义那一刻的快照。所有"循环里闭包取到最后一个值"的现象，都是因为循环变量只有一个绑定。

先看作用域的层次。JavaScript 有全局作用域、函数作用域、块级作用域（`let`/`const`/`class`）和模块作用域（ESM 顶层是模块作用域，不是全局对象的属性，`this` 为 undefined）。作用域链是"从当前执行上下文往外找标识符"的结构，查找沿这条链路逐层向外。

循环里的经典对比：

```js
const fns = [];
for (var i = 0; i < 3; i++) fns.push(() => i);
console.log(fns.map(f => f()));   // [3, 3, 3]

const fns2 = [];
for (let i = 0; i < 3; i++) fns2.push(() => i);
console.log(fns2.map(f => f()));  // [0, 1, 2]
```

原因是 `var i` 只有**一个**绑定，三轮循环只是反复给同一个绑定赋值，闭包捕获的是这个绑定的引用，等循环结束时它已经被写成 3。而 `let i` 在每次迭代开始时都会创建一个**新的绑定**（规范上叫 per-iteration binding），把上一轮的值复制过来再自增，三个闭包各自持有自己的环境，所以看到 0、1、2。用 `var` 时常见的修法是 IIFE 包一层或者改用 `let`，本质都是"造一个新的绑定"。

另一个高频坑是**暂时性死区（TDZ）**。`let`/`const` 在声明之前处于 TDZ，访问会抛 ReferenceError，而不是像 `var` 那样返回 undefined。特别注意 `typeof` 的"安全网"在这里不成立：

```js
console.log(typeof q);   // ReferenceError: Cannot access 'q' before initialization
let q = 1;
```

对**未声明**的标识符，`typeof` 返回 "undefined"；但对处于 TDZ 的 `let`/`const`，`typeof` 同样会抛错。这条差异是判断一个变量究竟是"没声明"还是"声明了但还没到"的关键。

闭包本身不是坏事，它是一等公民工具：私有变量、函数工厂、事件回调、模块的私有状态、React/Vue 里"记住上次渲染值"的实现，全靠它。真正要警惕的是**闭包导致的对象无法回收**：闭包持有词法环境，环境又引用着外层作用域里的大对象（一张大表格、一整份 DOM 列表），只要闭包还活着（比如挂在全局事件监听或长生命周期定时器上），那些对象就一直驻留。典型治理手段是：把大对象放进 `WeakMap`（键是对象时不会阻止回收）、把闭包所持有的引用显式置空、缩短监听器与定时器的生命周期、在 React 里用依赖数组或 ref 避免"每次渲染都新建闭包并捕获旧 state"。

性能上，闭包创建本身有成本（引擎要分配环境对象），所以不要在循环里为每个元素都创建一份闭包；数据量大时，把状态挂到同一个对象或数组上、只创建一个处理函数通常更快。同时要意识到 V8 的逃逸分析与上下文内联会优化掉一部分开销，但"为每个元素创建闭包"这种模式的分配压力是实打实的，量级上十万级就会明显。

**面试官追问**
- `var` 和 `let` 在 `for...of`、`for...in`、`forEach` 里分别有几次绑定？
  - 回答：for...of 和 for...in 里，let 每轮迭代都会新建一份绑定，把上一轮的值复制过来再更新，所以闭包各自拿到自己的那一份；var 在这两个循环里都只有一份函数级绑定，三轮只是反复赋值，闭包最终都读到最后的值。forEach 又是另一种情况：回调的形参每次调用都是一个新的参数绑定，坑不在绑定数量而在回调执行完就丢弃，你在它里面注册异步任务读到的形参值是当次调用的快照。落地时我一律用 for...of 加 let，需要在异步回调里用当前元素就把值先存进局部常量。边界是 forEach 还会跳过稀疏数组的空位，也没有 break 的语义。
- 闭包导致的内存驻留，怎么在 Chrome DevTools 里定位到具体的引用链？
  - 回答：用 Memory 面板的堆快照来查。做法是连拍三四张快照，先看对象总数和 retained size 的走势是否单调上升，再按 Detached 过滤游离节点，从可疑对象切到 Retainers 视图，沿着引用链往回看，通常一眼就能看到是哪个闭包、数组或事件监听器还指着它；如果链条太深就先在 Retainers 里把中间层折叠掉，只看直接持有者。定位到持有者之后，常见修法是缩短监听器和定时器的生命周期、把所有者改成弱引用、或者在组件卸载时显式断开。边界是快照会中断主线程而且体积不小，别在高频交互里连续拍，先用 Performance 面板确认内存增长确实存在。
- 为什么 `typeof` 对 TDZ 变量会抛错？这个行为是规范强制还是引擎实现？
  - 回答：是规范强制的，行为在语言层面写死，引擎不能自己改。规范规定 let、const 和 class 的绑定在进入块作用域时就已经被创建，但处于未初始化状态，访问这样的绑定必须抛 ReferenceError；typeof 对完全没有声明过的标识符有豁免，对已声明但未初始化的绑定没有豁免。所以 typeof 在这里不是安全网。落地时我用这条差异做判断：typeof 抛错说明变量声明了但还没走到，完全不声明才返回字符串 undefined，重构改名时它还能顺带指出哪些引用没跟着改。边界是这条规则只在词法绑定上成立，对象属性上的读取不会走到暂时性死区，直接得到 undefined。

---

### Q01-007. 这段代码里 this 到底指向谁？请按四种绑定规则逐行推导。

**考察点**：this 绑定优先级，默认绑定，隐式绑定，显式绑定，new 绑定，箭头函数，严格模式

**参考答案**

先给结论：`this` 的绑定规则只有四条，但优先级是面试官真正想考的——**new 绑定 > 显式绑定（call/apply/bind）> 隐式绑定（obj.fn()）> 默认绑定（独立调用）**，箭头函数不参与这套规则，它在定义时就捕获了外层的 `this`（词法 this），无法被 call/apply/bind 改变。

先看一段需要逐行推导的代码：

```js
function strictFn() {
  'use strict';
  return this;
}
function sloppyFn() {
  return this;
}

const obj = {
  name: 'obj',
  method() {
    console.log('1', this === undefined ? 'undefined' : this.name);
    const arrow = () => console.log('2', this.name);
    arrow();
    return this;
  },
};

const detached = obj.method;
detached();
console.log('3', strictFn() === undefined ? 'undefined' : 'not-undefined');
console.log('4', sloppyFn() === globalThis ? 'globalThis' : 'other');
obj.method.call(null);
obj.method.apply({ name: 'fake' });
obj.method.bind({ name: 'bound' })();
```

逐行推导（整体按严格模式考虑，在 CommonJS 或 ESM 中同样成立）：

第 1 行 `detached()`：这是默认绑定。`detached` 被赋值后作为独立函数调用，`this` 为 undefined，输出 `1 undefined`。如果换成非严格模式则 `this` 指向全局对象。

第 2 行 `arrow()`：箭头函数的 `this` 是词法的，定义在 `method` 内部，捕获的是 `method` 被调用时的 `this`。但此刻 `method` 是以 `detached()` 形式调用的，默认绑定下 `this` 是 undefined，所以会走到 `this.name` 这一分支而在严格模式下抛 TypeError——这正是要点：箭头函数捕获的是"当时的 this"，而那个 this 本身可能是 undefined。

第 3 行 `strictFn()`：严格模式函数中 `this` 保持 undefined，输出 `3 undefined`。

第 4 行 `sloppyFn()`：非严格模式下 `this` 被替换为全局对象，输出 `4 globalThis`。这是默认绑定唯一的两种结果，差别只在严格与否。

`obj.method.call(null)`：显式绑定，`this` 被指定为 null。严格模式下 `this` 就是 null（不会回退到全局对象），而方法体里读取 `this.name` 会抛 TypeError。`obj.method.apply({ name: 'fake' })`：显式绑定生效，输出 `1 fake`。`bind` 版本同理，输出 `1 bound`，并且 bind 后的函数永久记住第一次绑定的 this。

还要补充几条面试常追问的边界。第一，**`new` 绑定优先级最高**：`new obj.method()` 时 `this` 指向新创建的实例（原型为 `obj.prototype`），而不是 `obj`；而且构造函数如果显式返回对象，那个对象会取代实例作为结果。第二，**class 方法是严格模式的**，脱离对象调用会得到 undefined，`const m = obj.method; m()` 直接报错。第三，**箭头函数没有自己的 this**，既不能用 call/apply/bind 改，也不能被 new 调用；它在定义作用域的 this 恒定。第四，**ESM 顶层 this 与 class 字段中的 this 要分清**：class 的实例字段初始化函数里 `this` 是实例，静态字段里 `this` 是类本身。第五，浏览器里 `window.addEventListener` 的回调中 `this` 是 window，但 React 的事件处理函数里 `this` 是 undefined（React 17 之后不再自动绑定）。

实践建议是：能用箭头函数就用箭头函数，需要动态 this 才用 function 加显式绑定；不要依赖"非严格模式下 this 指向全局对象"这种行为，因为模块系统、class、严格指令都会改变它，跨环境极不稳定。

**面试官追问**
- `new` 一个 `bind` 过的函数，`this` 是什么？两者谁赢？
  - 回答：new 赢。构造函数被调用时引擎先创建一个以原型为原型的实例，再把它作为 this 传给函数体，bind 固定下来的那个 this 被完全忽略，其它被 bind 固定的参数照常传入。落地时我记住这个优先级就够用了：需要动态 this 时才用 bind，一旦确定要走构造函数语义就别再 bind，免得团队成员误以为 bind 能兜住一切。边界是这个优先级只在真正执行构造时才体现，被反射调用或者从原型上借用时又是另一套规则；另外构造函数如果显式返回了一个对象，那个对象会取代实例作为 new 的结果，这时 this 指向什么都不影响最终拿到的东西。
- class 里的箭头函数字段和普通方法字段，在 `this` 绑定上有什么区别？
  - 回答：箭头函数字段是在实例初始化阶段创建的，定义处就捕获了词法的 this，也就是那个实例，所以它永远指向实例，call、apply、bind 都改不动；而且每个实例各有一份箭头函数字段，等于每个实例一次闭包分配。普通方法挂在原型上，所有实例共享一份，this 在调用时才按四种绑定规则决定，脱离对象调用就是 undefined。落地时我把需要绑定当前实例的处理函数写成箭头函数字段，只在需要把方法当回调传给第三方、而那个第三方会以错误方式调用它时才用 bind。边界是箭头函数字段不能当构造函数用，内存开销在批量创建小对象时也会被放大。
- 为什么 React 事件处理函数里 `this` 是 undefined，而 Vue 的方法里不是？
  - 回答：两边的框架在绑定这件事上做了相反的选择。React 从版本 17 起不再自动把组件实例绑到事件处理函数上，处理函数以普通函数形式调用，类组件里 this 就是 undefined，官方推荐改用函数式组件加闭包，或者在类里手写箭头函数字段。Vue 则在初始化时把 methods 里的方法统一绑定到组件实例上，所以模板里调用时 this 指向实例。落地时我在 React 侧要么改用函数式组件，要么在类里把处理函数写成箭头函数字段；在 Vue 侧也要注意 methods 是浅的，依赖内部 this 的深层路径要用箭头函数单独包一层。边界是这套差异只针对模板与合成事件里的调用，手动把方法摘出来传参时两边都会丢掉 this。

---

### Q01-008. 【执行顺序陷阱题】下面这段代码在浏览器里按什么顺序输出？请逐行推导。

**考察点**：宏任务，微任务，queueMicrotask，Promise 回调，检查点，渲染时机

**参考答案**

先给结论：输出顺序是 `1, 6, 9, 4, 5, 7, 8, 2, 3`。规律是：**同步代码先跑完，然后清空整条微任务队列，最后才回到下一个宏任务**。

```js
console.log('1');

setTimeout(() => {
  console.log('2');
  Promise.resolve().then(() => console.log('3'));
}, 0);

queueMicrotask(() => {
  console.log('4');
  console.log('5');
});

(async () => {
  console.log('6');
  await null;
  console.log('7');
})();

Promise.resolve().then(() => console.log('8'));

console.log('9');
```

逐行推导。第一阶段是同步执行，当前执行上下文里能跑的都先跑完：`console.log('1')` 输出 1；`setTimeout` 只是注册回调，不执行；`queueMicrotask` 把回调放进微任务队列；异步 IIFE 立即开始同步执行到第一个 await，输出 6，`await null` 挂起并把它的后续注册成一个微任务；`Promise.resolve().then(...)` 把输出 8 的回调放进微任务队列；最后 `console.log('9')` 输出 9。此刻同步输出是 `1, 6, 9`，微任务队列按入队顺序是 `[4/5 的回调, async 续体的 7, then 的 8]`。

第二阶段是**微任务检查点**：脚本执行完毕后，事件循环会先把微任务队列清空。依次执行 queueMicrotask 的回调，输出 4、5；再执行 async 函数的续体，输出 7；最后执行 `then` 回调，输出 8。所以微任务部分输出 `4, 5, 7, 8`。

第三阶段回到宏任务：`setTimeout` 的回调终于执行，输出 2；它内部又创建了一个微任务（输出 3），而微任务具有"插队"特权——当前宏任务结束后会立刻清空微任务，于是输出 3。注意 3 一定在下一个宏任务之前。

几个容易答错的点。第一，`await null` 里的 `null` 不是 Promise，但 `await` 一样会挂起当前 async 函数并把续体排进微任务队列，所以 7 属于微任务而不是同步输出。第二，`queueMicrotask`、Promise 的 `then`、`await` 的续体属于同一个微任务队列，FIFO，没有优先级差异。第三，`setTimeout(fn, 0)` 的 0 只是最小延迟，不保证立刻执行；浏览器对嵌套层数超过 5 的 setTimeout 有 4ms 钳制，而顶层定时器通常还有 1ms 左右的最小间隔。第四，**微任务可以饿死渲染**：在微任务里递归 `queueMicrotask` 会让检查点永远无法结束，页面一直白屏，所以微任务里不能做重活。

浏览器还有两个和本例相关的位置：`requestAnimationFrame` 的回调在**微任务清空之后、样式计算与绘制之前**执行；而本例的宏任务队列跑完之后，事件循环才有机会进入渲染阶段。这就是为什么"把 DOM 变更放在微任务里"能保证在同一帧内完成布局读取，而"放在 setTimeout 里"就要等到下一帧。

**面试官追问**
- 如果把 `await null` 改成 `await Promise.resolve()`，输出顺序会变吗？各引擎的行为一样吗？
  - 回答：顺序不变。现代引擎里 await 一个非 Promise 值和 await 一个已经决议的原生 Promise，续体都排在微任务队列尾部，都只消耗一个微任务，续体不会被插到已经排队的微任务前面；早期版本里 await 原生 Promise 要多花两次调度，现在已经优化掉了。落地时我写代码不依赖这个差异，因为两者在业务上都是同一件事：把后续代码推到下一个检查点。边界是 await 一个 thenable，也就是带 then 方法但不是原生 Promise 的对象时，引擎要先把它转换成真正的 Promise，会多花几个微任务，所以第三方库返回的类 Promise 对象放进链路时要留意。
- 微任务里不断 `queueMicrotask` 会有什么后果？怎么避免"微任务饿死"？
  - 回答：后果是检查点永远结束不了。微任务队列在清空过程中又不断往自己尾部追加任务，事件循环就卡在这个检查点里出不去，宏任务和渲染都没机会执行，表现为页面白屏或者完全卡死。落地时我把递归式的工作拆开：能在一次微任务里做完的就做完，做不完的按批次切，批次之间用宏任务或者 requestAnimationFrame 隔开，让浏览器有机会回到渲染步骤；同时给递归加终止条件，超过最大轮次就降级。边界是这类饿死往往不在开发环境出现，因为数据量小、递归浅，长列表或者大数据量页面才暴露，所以要专门造大数据场景压一压。
- `setTimeout` 的 4ms 钳制在什么条件下生效？`MessageChannel` 为什么能绕开它？
  - 回答：钳制针对的是嵌套层数超过五层的定时器，浏览器对它们加最小延迟，前几层不受影响。MessageChannel 的消息回调属于宏任务，但它不是定时器，不参与嵌套层数计数，所以不受这条钳制约束，通常比零延迟的定时器更早执行。落地时我需要下一个宏任务但又想尽快跑，就用 MessageChannel 搭一个微型的调度原语，这也是很多框架内部调度器的做法。边界是这只解决先后顺序不解决时机保证，浏览器仍可能因为繁忙把宏任务推后，所以它不能替代真正的时间片控制。

### Q01-009. 【执行顺序陷阱题】async/await 的精确时序：await 到底消耗几个微任务？

**考察点**：await 的续体调度，forEach(async)，Promise.all 内部时序，微任务队列 FIFO

**参考答案**

先给结论：现代引擎里，`await` 一个**原生 Promise** 或**非 Promise 值**，其续体都在**下一个微任务**里恢复（早期 V8 需要 3 个微任务，现在已被优化到 1 个）。另外 `forEach` 完全不等待 `async` 回调，这是最容易写出"看起来串行、实际并发"的地方。

```js
async function withAwait() {
  console.log('A');
  await Promise.resolve();
  console.log('B');
}

async function main() {
  console.log('C');
  [1, 2].forEach(async (n) => {
    console.log('D' + n);
    await Promise.resolve();
    console.log('E' + n);
  });
  console.log('F');
  await Promise.all([Promise.resolve('x'), 'y']);
  console.log('G');
}

console.log('1');
withAwait();
main();
Promise.resolve().then(() => console.log('2'));
console.log('3');
```

逐行推导。同步阶段：`console.log('1')` 输出 1；`withAwait()` 立即执行到 await 前，输出 A，挂起并把续体 B 排进微任务队列；`main()` 输出 C，`forEach` 同步调用两个 async 回调，第一个输出 D1 后挂起、续体 E1 入队，第二个输出 D2 后挂起、续体 E2 入队，forEach 本身不等待任何回调，继续输出 F，然后 `await Promise.all(...)` 挂起 main；接着 `Promise.resolve().then(...)` 把输出 2 的回调入队；最后输出 3。此刻同步输出为 `1, A, C, D1, D2, F, 3`，微任务队列依次是 `[B, E1, E2, 输出 2 的回调, Promise.all 决议后 main 的续体]`。

微任务阶段：B 输出 B；E1 输出 E1；E2 输出 E2；then 回调输出 2；最后 `Promise.all` 拿到全部结果后，main 的续体执行，输出 G。总输出：

```
1 A C D1 D2 F 3 B E1 E2 2 G
```

这里能读出四个结论。其一，`forEach(async ...)` 里的多个回调是**并发**启动的，D1、D2 在同一轮同步阶段就都打印了；如果要串行必须用 `for...of` 加 `await`，或者用 `reduce` 串成 Promise 链。其二，`await` 的续体永远排在微任务队列的**尾部**，不会插到已经排队的微任务前面。其三，`Promise.all` 的续体要等所有子 Promise 决议后才会被排进队列，所以在有多个 await 的情况下，谁先决议谁先入队，决定了最终顺序。其四，`await` 一个非 Promise 值（例如 `await null`）和 `await` 一个已决议的原生 Promise，在现代引擎里都只消耗一个微任务；只有 await **thenable**（非原生 Promise 的带 then 对象）时会多花几个微任务，因为引擎要先把它转成真正的 Promise。

边界与坑：`forEach` 不支持 `break`、不返回 Promise、无法 await；`forEach` 对稀疏数组会跳过空位；如果只是要串行，用 `for...of` 或 `Array.prototype.reduce` 串 Promise 链更直白。另一个常见误解是"async 函数一定慢一拍"——实际上 async 函数在第一个 await 之前是同步执行的，`withAwait()` 里的 A 就是同步打印的；只有 await 之后的代码才是异步的。另外 `await` 出现在 `try` 块里而 catch 又抛错时，错误会以 rejected Promise 的形式冒泡，`try/catch` 仍然能捕获，这一点和同步 throw 一致，但要注意 `catch` 里的 `await` 会让外层的 finally 延后执行。

**面试官追问**
- 为什么老版本 V8 里 `await` 要花 3 个微任务？现在优化成 1 个是怎么做到的？
  - 回答：早期实现里，await 一个原生 Promise 也走了一遍把值转成真正 Promise 的流程，这一步先排一个微任务，再由 Promise 的 then 回调把续体接上，多出来两次调度，总共三个微任务。优化之后引擎识别出它已经是原生 Promise，直接复用内部的决议路径，续体只排一次，这条差别不影响业务语义，只影响你对时序的直觉。落地时我不再按微任务个数去推断输出顺序，而是按语义上的检查点来推：同步代码跑完，微任务队列清空，再进下一个宏任务。边界是 thenable 不适用这条优化，它仍要先被转换，所以第三方封装的类 Promise 会比原生 Promise 多占几个微任务。
- `for (const x of arr)` 配合 async 函数和 `forEach(async)` 有什么本质差别？各自的适用场景？
  - 回答：本质差别是循环体本身要不要等待，不是 await 快慢的差别。forEach 只负责同步地把回调逐个调用出去，完全不关心回调返回的是不是 Promise，所以多个异步回调在同一轮同步阶段就都启动了，表现出来就是并发。for...of 配合 await 则是每轮都等当前这个完成再进下一轮，天然是串行。落地时我按语义选：要串行、有先后依赖的用 for...of 加 await；要并发收集结果就先把任务用 map 发出去，再用 Promise.all 一次性收集，而不是用 forEach 加 await 的错误写法。边界是 forEach 不能 break，也不返回 Promise，想中途退出只能换成 for...of；真要既并发又保序，用 Promise.all 收集最直接。
- `Promise.all` 和 `Promise.allSettled` 在错误传播和时序上分别有什么差别？
  - 回答：差别在第一个失败之后的处理。Promise.all 是 fail fast：任意一个成员 reject，整个调用立刻 reject，调用方马上能拿到错误，其它成员仍在后台跑完但结果被丢弃；Promise.allSettled 等所有成员都落定才返回，给出每个成员各自是 fulfilled 还是 rejected 的状态，不会有单个失败打断整批。时序上，all 的返回时机取决于最早失败的那个，allSettled 的返回时机取决于最慢的那个。落地时我把整批必须成功的场景用 all，需要部分成功的场景用 allSettled 再在结果里分流。边界是 allSettled 只是不抛，失败原因还得自己从每个成员的状态里取出来，忽略它等于把错误藏起来。

---

### Q01-010. 事件循环全景：rAF、requestIdleCallback、MessageChannel 分别在哪个时刻执行？和 Node 有什么不同？

**考察点**：浏览器事件循环，requestAnimationFrame，requestIdleCallback，MessageChannel，Node 事件循环阶段，process.nextTick

**参考答案**

先给结论：浏览器的每一轮是"取一个宏任务 → 清空微任务 → 必要时渲染（rAF 回调 → 样式 → 布局 → 绘制）→ 有空闲就跑 requestIdleCallback"。Node 则是分阶段的循环（timers → pending callbacks → idle/prepare → poll → check → close），并且 `process.nextTick` 队列在 Promise 微任务之前执行——这是浏览器里完全不存在的概念。

浏览器的关键位置如下。**宏任务**的来源包括：定时器、事件回调（click、input）、`MessageChannel` 的 port.postMessage、`postMessage`、以及脚本本身的求值。**微任务**来源包括：Promise 的 then/catch/finally、`queueMicrotask`、`await` 的续体、`MutationObserver` 回调（它作为微任务在检查点触发，所以比 setTimeout 更早，但也早于渲染）。**requestAnimationFrame** 的回调在微任务清空之后、渲染步骤之前执行，且只有文档可见时才会运行；后台标签页里 rAF 会被暂停或节流，这正是"切到后台就掉帧、切回来就卡一下"的来源。**requestIdleCallback** 在浏览器判断当前帧还有剩余时间时执行，参数里有 `deadline.timeRemaining()` 和 `didTimeout`；如果主线程一直忙，它可能永远不执行，只能靠 `timeout` 选项兜底——所以它适合"预加载、埋点上报、预热缓存"这类可延后的工作，绝不能放关键路径。

**MessageChannel** 是一个容易被忽略的实用技巧：用它新建两个端口，把消息回调注册在其中一个端口上，然后向另一个端口发消息，它的回调属于宏任务，但**没有 setTimeout 的最小延迟和嵌套钳制**，比 `setTimeout(fn, 0)` 更早执行。React 内部调度、Vue 的 nextTick 兜底等场景都会用它来做"下一个宏任务"。

和 Node 的差异是面试里的高频对比。Node 的事件循环有明确的阶段：timers（执行到期的 setTimeout/setInterval）→ pending callbacks（被推迟到下一轮的部分 I/O 回调）→ idle、prepare（内部使用）→ poll（接收新的 I/O 事件，Node 在这里是执行 I/O 回调的地方）→ check（执行 setImmediate 的回调）→ close callbacks。关键点有三：第一，`setImmediate` 的回调在 poll 阶段之后执行，因此在 I/O 回调内部用 `setImmediate` 比 `setTimeout(fn, 0)` 更确定、更早——这是 Node 官方文档反复强调的"I/O 之后用 setImmediate"。第二，`process.nextTick` 拥有**独立于微任务队列的高优先级队列**，它总是在当前操作结束后、Promise 微任务之前执行，因此 `process.nextTick` 回调里再 `process.nextTick` 会把后面的 Promise 全部饿死。第三，微任务队列在 Node 里会在**每个阶段的回调之间**被清空，而不是只在整轮结束时清空。

工程含义：依赖"当前宏任务结束后立刻执行"的地方用微任务（`queueMicrotask`、`Promise.resolve().then`）；依赖"让出主线程、下一帧再画"的地方用 rAF；依赖"不阻塞当前帧、但要有上限"的地方用 rIC 并设置 timeout；Node 里做 I/O 后的收尾用 `setImmediate` 而不是 `setTimeout(fn, 0)`；跨环境写库时，优先用 Promise/microtask 这套语义，因为它在两端行为一致。

还要提两个调试抓手：一是浏览器 DevTools 的 Performance 面板里，紫色区域是 Layout/Paint、绿色是 Script 任务，Long task（超过 50ms）会被标红，这是判断"是不是主线程被长任务堵住"的第一现场；二是用 `PerformanceObserver` 监听 `longtask` 自行埋点。

**面试官追问**
- 为什么 `requestAnimationFrame` 在后台标签页不执行？业务上该怎么兜底？
  - 回答：因为浏览器只在文档可见时才有绘制需求，后台标签页会被暂停或者节流掉渲染相关的回调，于是这个动画回调干脆不跑。我的兜底做法是监听可见性变化事件，页面切回前台时先比对数据是否有更新再触发一次重绘，把渲染状态同步到最新，而不是盲目地重跑整段动画逻辑。落地时我把与渲染绑定的定时推进逻辑统一挂在一个自绘的调度器上，后台时暂停记账、回到前台时按时间差补齐。边界是后台节流同样影响定时器，所以后台累计的时间不能靠定时器计数来推，必须用时间戳差值来补。
- `requestIdleCallback` 一直不触发时，`deadline.didTimeout` 和 `timeout` 选项分别起什么作用？
  - 回答：timeout 选项是兜底上限，浏览器会在超过这个时长后强行安排回调执行，并把 deadline 里的 didTimeout 置为 true；didTimeout 则是回调收到后用来判断自己是不是被强行拉起来的标志。主线程一直忙时它可能永远不触发，正是这个上限保证它不会无限期饿死。我的落地做法是所有用到空闲回调的地方都设一个有限的上限，进入回调先看 didTimeout，是 true 就说明已经没有空闲窗口，直接降级执行该做的事而不是再排一次。边界是这个 API 并不是所有浏览器都有，需要准备一个基于定时器或者 MessageChannel 的替代实现。
- Node 里 `process.nextTick` 和 Promise 微任务的顺序为什么被特意设计成这样？
  - 回答：process.nextTick 拥有独立于微任务队列的高优先级队列，设计成在当前操作结束后、Promise 微任务之前执行。原因是 nextTick 表达的是立刻要看到结果的需求，比如把请求数据尽快交给后续处理，而 Promise 微任务表达的是异步任务自然推进的顺序，这是 Node 和浏览器在这一点上最容易被忽略的差异。落地时我在 Node 侧需要尽快拿到结果就用 nextTick，需要和浏览器保持一致的语义就用 Promise 微任务，跨端共享的库一律只用后者。边界是 nextTick 回调里再排 nextTick 会把后面的 Promise 全部饿死，递归下去同样有卡死风险，所以它只适合做一次性的收尾工作。

---

### Q01-011. 【手写方案】实现一个可控的任务调度器：微任务优先、宏任务并发受限、可预测。

**考察点**：调度器实现，微任务与宏任务队列，并发限制，任务取消，可测试性

**参考答案**

先给结论：面试里被问"手写一个调度器"时，考察点不是能不能写出定时器，而是你能否把**微任务优先、宏任务串行/受限并发、任务可取消、执行结果可等待**这四件事表达清楚。下面这份实现已经在本地 Node 环境跑通，输出为 `micro-1 | A-start | B-start | B-end | A-end | micro-2`。

```js
function createScheduler(concurrency = 2) {
  const microQueue = [];
  const macroQueue = [];
  let running = 0;

  // 检查点：把微任务队列清空（对应浏览器事件循环的 microtask checkpoint）
  const flushMicro = () => {
    while (microQueue.length) {
      const task = microQueue.shift();
      try {
        const ret = task.fn();
        if (ret && typeof ret.then === 'function') ret.then(task.resolve, task.reject);
        else task.resolve(ret);
      } catch (err) {
        task.reject(err);
      }
    }
  };

  const pump = () => {
    flushMicro();                       // 宏任务开始前，先清微任务
    while (macroQueue.length && running < concurrency) {
      const task = macroQueue.shift();
      running += 1;
      Promise.resolve().then(task.fn).then(
        (v) => { running -= 1; task.resolve(v); pump(); },
        (e) => { running -= 1; task.reject(e); pump(); }
      );
    }
  };

  const enqueue = (queue, fn) => {
    let resolve, reject;
    const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
    queue.push({ fn, resolve, reject });
    return promise;
  };

  return {
    micro: (fn) => enqueue(microQueue, fn),
    macro: (fn) => { const p = enqueue(macroQueue, fn); pump(); return p; },
    idle: () => new Promise((resolve) => setTimeout(resolve, 0)),
  };
}

(async () => {
  const s = createScheduler(2);
  const log = [];
  s.micro(() => log.push('micro-1'));                        // 微任务：下一个检查点执行
  const p1 = s.macro(async () => {                            // 宏任务：并发上限 2
    log.push('A-start');
    await Promise.resolve();
    log.push('A-end');
  });
  const p2 = s.macro(async () => {
    log.push('B-start');
    log.push('B-end');
  });
  s.micro(() => log.push('micro-2'));                        // 在 A 执行期间注册的微任务
  await Promise.all([p1, p2]);
  await s.idle();
  console.log(log.join(' | '));
})();
```

读懂输出需要理解三个语义。第一，`micro-1` 排在所有宏任务之前，因为第一个 `macro()` 调用会触发 `pump()`，而 `pump()` 的第一步就是清微任务队列。第二，`micro-2` 是在 A 执行**期间**注册的，所以它要等到"下一个检查点"——即 A 或 B 完成、`pump()` 再次被调用时才执行，这与浏览器事件循环一致。第三，A 和 B 并发启动（并发数未满），A 内部 await 挂起时，B 得以开始，B 先结束（没有 await），A 最后结束。

面试官通常会在这份实现上继续追问三个点，怎么答决定层次。**并发限制的必要性**：如果并发度无限，一千个请求会同时发出，服务端被打爆、浏览器也可能在同一个连接上排队；限制并发是前端限流的标准做法（p-limit 这类库的核心逻辑），配合重试与超时才是完整的请求治理。**任务取消**：生产级实现要支持 `AbortController`——每个任务持有一个 signal，在真正执行前检查 `signal.aborted`，已开始的则靠 `signal` 通知底层请求中断。**可测试性**：真实计时器会让单测变慢且不稳定，调度器把"什么时候执行"变成可注入的接口，测试里换成虚拟时钟就能断言精确顺序。

还要说清边界：这个调度器是**协作式**的，它不抢占正在执行的任务，也不真的阻塞线程；它模拟的是事件循环的排队语义，不是并发原语。什么时候不该用它：如果需求是"CPU 密集计算要并行"，需要的是 Web Worker 或 `Atomics` + SharedArrayBuffer，而不是在主线程排队。

**面试官追问**
- 如果并发上限是 1，`micro` 任务还会在宏任务之间插队吗？
  - 回答：会，而且这是设计里最要紧的一条。宏任务开始执行前必须先清空微任务队列，无论并发上限设成几都一样，所以上限只限制同时运行的宏任务数量，不影响微任务插队。落地时我把这个语义写进调度器的注释和测试里，避免后人误以为限流会把微任务也压到后面。边界是如果宏任务内部又注册了微任务，它会在当前宏任务结束后、下一个宏任务开始前的那个检查点执行，不会插到当前宏任务的中间，所以依赖微任务优先并不能让重活提前。
- 要给这个调度器加上"超时 + 重试 + 指数退避"，你会怎么改造错误处理这一层？
  - 回答：我会在入队的外层包一层执行器：每次尝试都创建一个带超时的计时器，用竞态的方式把超时当成一次失败来裁决，真正的任务完成时清掉计时器；失败后按指数退避等待再重试，每次重试把等待时间按倍数放大并加上一点抖动，避免大量客户端同时重试把服务端再打垮；超过上限再把错误 reject 给调用方。落地时我会把重试次数和退避基数做成可配置项，只对可重试的错误比如网络超时和限流响应重试，业务错误直接失败。边界是指数退避只解决重试节奏，不解决服务端的实际容量问题。
- 真实业务里限流和"防抖节流"是什么关系？什么时候用哪个？
  - 回答：两者管的不是一回事。限流约束的是同时进行的任务数量，不管触发多快，能跑多少就排队；防抖和节流约束的是触发频率，按时间窗口把密集的触发合并或者限频。落地时上传、搜索联想、窗口尺寸变化这类用户高频触发、且后一次可以覆盖前一次的操作，用防抖；滚动、拖拽这种需要固定频率采样的用节流；批量拉取、爬取、导出这种要一次发很多请求但不能把服务端打爆的用并发限流。边界是限流的排队会让用户感知到延迟，要配取消与进度提示，而防抖节流会让最后一次触发丢失实时性。

---

### Q01-012. ESM 和 CommonJS 的本质差异到底是什么？动态 import、import.meta、顶层 await 又怎么用？

**考察点**：ESM 与 CJS，静态链接，live bindings，import.meta，动态 import，顶层 await，模块缓存

**参考答案**

先给结论：ESM 与 CJS 的差别不是语法糖，而是**链接模型**不同。CommonJS 是运行时求值的"函数调用式"加载，ESM 是编译期静态分析的"链接式"加载。这一条差异衍生出后面所有区别：静态 import、live bindings、顶层 await、Tree-shaking 可能性、循环依赖的不同表现。

**加载与求值时机**。`require('a')` 在运行到这一行时才执行 a 的模块体，返回的是 `module.exports` 这个对象的**快照引用**；而 ESM 的 `import` 声明会被提升到模块顶部，在模块体执行前，依赖图就已经完成实例化（instantiate）与链接（link）。所以 ESM 的依赖是编译期可见的——打包器能据此做静态分析，这正是 Tree-shaking 的前提。

**绑定语义**。CJS 导出的是值拷贝：`module.exports.count = 1;` 之后在别处改 `exports.count` 不会同步过去（导出的是那个对象的引用，但如果导出的是基本值就是快照）。ESM 导出的是**实时绑定（live binding）**：`export let count = 1;` 之后在模块内部改变 `count`，导入方读到的是新值。这带来一个实践差异：ESM 的导入绑定是只读的，不能给导入的变量赋值（`import { count } from './a'; count = 2;` 直接是语法错误）；CJS 则可以随便改 `require` 回来的对象的属性。

**顶层 this 与严格模式**。CJS 模块顶层 `this` 是 `module.exports`；ESM 顶层 `this` 是 `undefined`，模块代码始终是严格模式。

**import.meta**。它是 ESM 独有的、指向当前模块元信息的对象，常用成员有 `import.meta.url`（当前模块的完整 URL）、`import.meta.resolve(specifier)`（解析为绝对 URL，构建工具里会被改写）、以及构建工具注入的 `import.meta.env`（如 Vite 注入的 `MODE`、`BASE_URL`、`SSR` 等）。它只能出现在模块顶层（不能出现在普通函数里，也不能出现在 CJS 里）。

**动态 import()**。`import('./x.js')` 返回一个 Promise，模块按需加载，是代码分割的基础。它的解析相对于**当前模块**而不是调用位置；失败时 Promise 会 reject，需要 try/catch。它还有一个细节：动态 import 的模块在同一个模块图中只会被求值一次，和静态 import 共用同一份模块缓存。

**顶层 await**。ESM 允许在模块顶层 `await`，这让模块本身可以是异步的，但代价是：**所有依赖它的模块都必须等待它求值完成**，等于把依赖边变成了异步边。顶层 await 不能出现在 CommonJS 里（Node 里可以用 `import()` 包装成异步入口）。CJS 侧的等价做法是导出一个 Promise 或用 `exports.ready = init()` 这种"导出一个 promise"的约定。

**模块缓存与副作用**。CJS 的缓存键是解析后的绝对路径，ESM 的缓存键是解析后的 URL（`file:///a/b.js` 与 `file:///a/./b.js` 视为不同模块，`file:///a/b.js?x=1` 也是不同模块）。ESM 的模块记录里有 `import.meta`、`import()` 等字段，且默认严格模式 + 顶层作用域隔离。

**什么时候用哪个**。新项目、应用代码优先 ESM：静态分析友好、原生支持顶层 await、浏览器可直接用 module 脚本（自动 defer、强制 CORS、严格模式）。需要被老工具链同步 `require` 的库，可以给 CJS 入口 + ESM 产物双导出（package.json 的 `exports` 字段做条件导出）。混用时注意：CJS 里用 `import()` 加载 ESM 是允许的，但反过来在 ESM 里 `require` CJS 需要 `createRequire`。Node 侧 `cjs-module-lexer` 能识别一部分 CJS 的静态导出模式，让部分 CJS 依赖也能被摇树，但不确定的写法仍会被当成有副作用。

**面试官追问**
- ESM 的 live binding 为什么不允许给导入的变量赋值？CJS 的 `module.exports` 快照和这个差别在什么场景会咬人？
  - 回答：因为 ESM 导出的是只读的实时绑定，赋值在语法层面就是非法的，想改必须回到源模块去改，这是为了让导入方与源模块之间只有一条数据流。CJS 那边导出的是 module.exports 这个对象的引用，调用方拿到的其实是同一个对象的属性视图，源模块整体替换 exports 时调用方还握着旧引用，两边就悄悄分叉了。咬人的典型场景是共享状态：一份计数器或者配置被多处 require 之后各改各的。落地时我统一用 ESM，共享可变状态时用导出的函数或者对象属性，而不是整体替换 exports。边界是 CJS 的模块缓存键是解析后的绝对路径，而 ESM 是解析后的 URL。
- 顶层 await 会怎样影响依赖它的模块的求值顺序？打包器要做什么额外工作？
  - 回答：顶层 await 把依赖边从同步边变成异步边，所有依赖它的模块都必须等它求值完成才能继续往下走，求值顺序就不能再简单按静态拓扑串联了。打包器要额外处理这种异步依赖顺序，保证被依赖的异步模块先完成再执行依赖方，同时要在产物里保留相应的异步边界，必要时还要把若干模块合并进同一个异步块来避免额外的网络往返。落地时我尽量把顶层 await 限制在入口或者确实需要等待初始化的少数模块，其余一律改成导出一个 Promise。边界是顶层 await 会拖慢整棵依赖树，依赖它的模块越多影响面越大，而且 CommonJS 里没有这个能力。
- 一个库同时提供 ESM 和 CJS 入口时，`exports` 字段该怎么配？双包风险（dual package hazard）指的是什么？
  - 回答：用 exports 字段做条件导出，把 import 和 require 分别指向各自的产物入口，同时在对应条件里给出类型入口，让类型声明和运行时实现对齐。双包风险指的是同一份库被两种模块系统分别加载，运行时会产生两个彼此独立的实例副本，于是依赖单例状态的东西失效，基于 instanceof 的类型判断也会因为原型来自不同副本而失败。落地时我在流水线里加一条检查，确认两条入口最终指向的是同一份构建产物。边界是即使产物相同，只要被分别加载成两个实例就会出问题，所以还需要额外手段保证只加载一份。

### Q01-013. 【手写方案】模块循环依赖到底怎么坏的？给出三种可落地的解法。

**考察点**：ESM 三阶段（instantiate/link/evaluate），TDZ，CJS 部分导出，依赖注入，发布订阅，动态 import 打断环

**参考答案**

先给结论：循环依赖在 ESM 里会**在求值阶段抛 ReferenceError**（访问尚未初始化的 `const`/`let` 绑定），在 CommonJS 里则**不报错但读到 undefined**（拿到的是尚未填充完成的 `module.exports` 部分导出）。前者更早暴露问题，后者更隐蔽，更容易在运行时才炸。

先看机制。ESM 处理一个模块图分三步：**实例化**——为每个模块创建模块记录，解析它的依赖并建立绑定关系（此时只有绑定，没有值）；**链接**——把依赖图连起来并检查语法与绑定是否存在；**求值**——按依赖后序顺序执行模块体。循环依赖里，链接阶段能成功（绑定都存在），但求值阶段会出问题：一个模块在**自己被求值之前**就去读另一个尚未求值的模块的 `const` 导出，那个绑定处于暂时性死区。

```js
// a.js
import { valueB } from './b.js';
export const valueA = 'A';
console.log('a 读到 b =', valueB);

// b.js
import { valueA } from './a.js';
export const valueB = 'B';
console.log('b 读到 a =', valueA);
```

实测行为是抛出 `ReferenceError: Cannot access 'a' before initialization`——注意错误里出现的是 **a**：求值顺序是先 b（因为 a 依赖 b），b 求值时它的依赖 a 已经处于"正在求值"状态，b 读取 a 的绑定就会踩到 TDZ。关键结论是：**循环依赖不是"能不能写"的问题，而是"求值顺序 + 读取时机"的问题**——如果互相访问的时机都推迟到所有模块求值完成之后（比如放进函数里在运行时才读），ESM 的循环依赖是可以正常工作的。

CJS 的表现不同：

```js
// a.js
const b = require('./b.js');
console.log('a 读到 b =', b.valueB);
module.exports = { valueA: 'A' };

// b.js
const a = require('./a.js');
console.log('b 读到 a =', a.valueA);   // undefined
module.exports = { valueB: 'B' };
```

实测输出是 `b 读到 a = undefined`，随后 `a 读到 b = B`。原因很简单：`require` 是同步的函数调用，b 先执行到一半，此时 a 的 `module.exports` 还是空对象，所以 `a.valueA` 是 undefined；等 a 执行完把 `module.exports` 整个替换掉，b 手里的那个引用也不会更新（因为 b 拿到的是替换前的旧对象）。Node 运行时还会打印一条循环依赖警告。ESM 用"报错"，CJS 用"给你一个假值"，这才是两者真正的差别。

三种可落地的解法，按推荐顺序：

**解法一：提取共享模块（最常用）**。把双方都要用的东西放进第三个模块，两边都依赖它，环自然被打破：

```js
// constants.js
export const VERSION = '1.0.0';
// a.js / b.js 都只 import { VERSION } from './constants.js'
```

**解法二：依赖倒置，把"谁需要谁"变成运行时传入**。核心模块不 import 业务模块，而是由外层把实现注入进来：

```js
// core.js —— 不依赖任何业务模块
export function createService({ fetchUser, logger }) {
  return { async load(id) { logger('loading'); return fetchUser(id); } };
}

// app.js —— 组合根，唯一允许互相认识的地方
import { createService } from './core.js';
import { fetchUser } from './api.js';
export const service = createService({ fetchUser, logger: console.log });
```

**解法三：用发布订阅把"求值期依赖"改成"运行期依赖"**。适合事件总线、插件注册这类天然异步的场景：模块之间只约定事件名，不直接 import：

```js
// bus.js
const handlers = new Map();
export const on = (evt, fn) => {
  if (!handlers.has(evt)) handlers.set(evt, []);
  handlers.get(evt).push(fn);
};
export const emit = (evt, payload) => (handlers.get(evt) || []).forEach((fn) => fn(payload));
```

第四种"取巧"做法是把静态 import 改成动态 `import()`，用异步边界打断同步的求值环——但它会把依赖变成运行时行为，失去了静态分析能力（也影响 Tree-shaking 和执行顺序），只适合确实需要动态加载的场景，不要当万能解法。

**面试官追问**
- 为什么 ESM 的循环依赖报的是"a"未初始化而不是"b"？求值顺序是怎么定的？
  - 回答：求值按依赖的后序顺序进行，也就是先算被依赖的一方。a 依赖 b，所以 b 先求值；b 在自己还没求值完的时候就去读 a 的导出绑定，而 a 此时已被标记为正在求值但绑定还没初始化，于是踩到暂时性死区，错误信息里出现的是它正在访问的那个没初始化的 a，排查时先看错误里出现的是哪一方。落地时我记住这条规则就能反推环上的问题方。边界是这个错误只在求值期直接读取对方导出时才会出现，如果互相访问都推迟到所有模块求值完成之后，环是可以正常工作的。
- 如果把 `export const valueA` 改成 `export var valueA`，循环依赖还会报错吗？为什么？
  - 回答：不会抛暂时性死区的错。var 声明的绑定在实例化阶段就被创建并初始化成 undefined，所以 b 读到的是一个 undefined，而不是访问未初始化绑定那种非法引用。但这这只是把编译期错误换成了运行时的假值，b 拿到的仍然是错的。落地时我不建议用 var 去绕开环，因为它把问题从启动即崩变成线上偶发地用错值，更难排查；正确做法还是把共享部分提到第三个模块，或者把互相访问推迟到运行时。边界是 var 在模块顶层依然会挂到全局对象上，和模块作用域隔离的原则相冲突。
- 什么情况下循环依赖是"可以接受"的？判据是什么？
  - 回答：判据是读取时机，不是依赖图长什么样。如果互相访问都推迟到所有模块求值完成之后，比如放进函数里在运行时才读，或者用事件订阅把调用推迟到下一轮，环是可以正常工作的，因为那时候两个模块的绑定都已经初始化好了。如果在模块求值期就直接读对方的导出，那就不可接受，ESM 会报错，CommonJS 会给你一个假值。落地时我把这个判据写进评审检查项，用静态分析或者构建期的依赖图去发现新引入的环。边界是读起来不报错不等于设计正确，环一旦存在，改动顺序就可能让行为悄悄变化。

---

### Q01-014. Tree-shaking 到底能不能摇？哪些写法会让它失效？

**考察点**：Tree-shaking，sideEffects，静态分析，CJS 可摇性，re-export，副作用检测

**参考答案**

先给结论：Tree-shaking 能不能生效，取决于三件事同时成立——**模块是 ESM**（有静态结构）、**打包器能做静态分析**、**包的作者声明了副作用**。任何一条不满足，摇树就变成"不敢摇"，宁可多打几 KB 也不冒险。

第一条是 ESM。CommonJS 的导出是运行时的属性赋值，打包器只能靠启发式分析（比如 Node 的 `cjs-module-lexer` 能识别 `exports.foo = ...`、`module.exports = { ... }` 这类简单模式），一旦出现 `module.exports = someFunction`、动态拼接键、条件导出，就只能保守处理——因为 CommonJS 模块被 require 时**可能产生副作用**（注册全局、连接数据库、改环境变量），删掉就等于删掉了这些副作用。这正是 `package.json` 里 `"sideEffects"` 字段存在的理由：它是一份由包作者给出的、经过人工审核的"哪些文件是纯的"清单。打包器据此跳过那些标记为有副作用的文件，同时对被标记为纯的模块放心地做死代码消除。

第二条是写法层面的"可静态分析性"。常见的破坏方式有这些：

```js
// 1. 动态属性访问：打包器无法知道会取哪个属性
export * as utils from './utils.js';
console.log(utils[someKey]);          // 整个模块必须保留

// 2. 导出整个命名空间后又当对象用
import * as ns from './ns.js';
export { ns };                        // 保留 ns.js 的全部导出

// 3. re-export 的两种写法差别很大
export { Button, Input } from './components.js';   // 可摇：未用到的会被去掉
export * from './components.js';                   // 需静态分析整个命名空间，摇得比较保守

// 4. 模块顶层有副作用语句
console.log('init');                  // 顶层语句 -> 模块不能被删
window.__APP__ = window.__APP__ || {};  // 顶层赋值，同样是副作用

// 5. IIFE / UMD 包装
(function(){ /* ... */ })();          // 顶层调用，无法证明无副作用
```

第三条是打包器的能力。基线里 Vite 8 已经把默认打包器换成 Rolldown（Rust 实现）并移除了 esbuild 与 Rollup，转换器换成 Oxc，JS 压缩也交给 Oxc，CSS 压缩默认走 Lightning CSS——新一代工具在摇树和作用域提升（scope hoisting）上更激进，但**前提条件没变**：可静态分析的 ESM 结构 + 准确的副作用声明。换句话说，工具升级能多摇掉一些边角代码，但"我把 CommonJS 写成动态导出"这类问题不会因为换了打包器就自动解决。

实践上怎么验证和治理。第一，**验证**：构建产物里 grep 一下某个已知没用到的模块名还在不在；或用打包器的可视化分析（bundle analyzer 类插件）看体积构成；也可以对比"引入了这个包前后"的产物大小差值。第二，**治理**：在 CI 里加产物体积预算（超过阈值就卡住），对新增依赖做体积评审；库作者在 `sideEffects` 里精确标注文件而不是一刀切写成 false（标错会导致运行期行为丢失）；应用代码里避免"导入命名空间后动态取属性"，改成具名导入；把有副作用的初始化（埋点、polyfill）与业务代码分文件，让 polyfill 单独声明为有副作用。

最后必须说清边界：**摇树只能删掉"没有被引用"的代码，删不掉"被引用但执行代价高"的代码**，也不能改变运行时语义；如果一个模块被 `import` 了但只用了其中一个导出，未使用的其他导出能被去掉，但该模块自身的顶层副作用仍然保留。所以"我明明没用这个包为什么产物体积没降"这类问题的答案通常是：包是 CJS、或者该文件被标记为有副作用、或者你用的是命名空间动态访问。

**面试官追问**
- `sideEffects` 字段标错了会导致什么运行时问题？举一个具体例子。
  - 回答：标成无副作用但实际有副作用时，那个模块会被摇掉，副作用随之消失，而且没有任何编译期或者运行期的报错提示。典型例子是一个 polyfill 文件，它在导入时给全局对象补方法，或者做一次初始化埋点，被错误地标成纯模块后，整个文件在构建产物里消失，目标浏览器上就直接报方法不存在。落地时我给 sideEffects 写精确的文件清单而不是一刀切成 false，并且为每个声称纯的文件写一个最小化的行为断言。边界是排查这类问题要对比构建产物与源码，产物里少了某个文件往往就是原因。
- 为什么 `export * from` 比具名 re-export 更难摇树？
  - 回答：因为具名 re-export 的键集合在源码里就是写死的，打包器扫一遍就知道哪些导出可能被引用，没被引用的直接丢掉；而 export * from 意味着导出成员是运行时的全集，打包器必须假设任何名字都可能被用到，只能保守地把整个命名空间保留下来。落地时我写库的时候优先用具名 re-export，只有确实要透传整包时才用星号导出，同时把命名空间本身当成一个普通对象整体消费，避免动态取属性。边界是即使用具名 re-export 也删不掉被引用模块自身的顶层副作用，那些副作用只能靠 sideEffects 标注和拆文件来控制。
- 一个库作者想让自己的 ESM 包能被摇树，应该做哪些事？哪些事做不到？
  - 回答：能做的是四件事：提供纯 ESM 入口，让打包器能静态分析；用具名导出而不是星号导出；把有副作用的初始化拆到单独文件并在 sideEffects 里精确标注；避免在模块顶层做赋值和立即执行调用。做不到的也有三类：没法让 CommonJS 依赖自动变成可摇的；没法删掉被引用但执行代价高的代码；没法让打包器理解运行时的动态逻辑。落地时我在库仓库里加上产物体积对比的流水线检查，发布前确认未使用的导出确实没有进包。边界是依赖方如果用命名空间动态取属性，那我这边的具名导出优化就失效了，这一点只能靠文档说明。

---

### Q01-015. Proxy 与 Reflect：怎样写才不违反引擎的不变量？什么时候根本不该用 Proxy？

**考察点**：Proxy 陷阱，Reflect，不变量约束，receiver 语义，响应式实现，私有字段与 Proxy

**参考答案**

先给结论：Proxy 的陷阱函数看似可以"随便返回任何值"，但引擎为了保证代理与目标对象语义一致，规定了**不变量（invariant）**；违反不变量时不是静默失败，而是抛 TypeError。正确写法是"用 Reflect 把默认行为转发出去"，而不是自己复刻语义。

结构上，`Proxy(target, handler)` 的 handler 可以实现十三个陷阱（`get`、`set`、`has`、`deleteProperty`、`ownKeys`、`getOwnPropertyDescriptor`、`defineProperty`、`getPrototypeOf`、`setPrototypeOf`、`isExtensible`、`preventExtensions`、`apply`、`construct`），每个陷阱都有对应的 `Reflect` 方法，签名一一对应。`Reflect` 的定位是"把默认行为原样转发"的工具箱：`Reflect.get(target, key, receiver)` 等价于直接读 `target[key]`，但多了一个 `receiver` 参数，这个参数才是关键。

`receiver` 的意义是"谁在接收这次属性访问"。在 `get` 陷阱里写 `return target[key]` 和写 `return Reflect.get(target, key, receiver)` 差别很大：前者会在 target 上求值 getter（`this` 是 target），后者会把 receiver 一路传下去，getter 里的 `this` 是 receiver。对普通对象两者等价，但对**继承链上的 getter** 和**私有字段**差别是致命的：

```js
class P {
  #v = 1;
  get v() { return this.#v; }        // 私有字段有品牌检查
}

const p = new P();
const proxy = new Proxy(p, {
  get(target, key, receiver) {
    return Reflect.get(target, key, receiver);   // getter 的 this 是 proxy
  },
});

proxy.v;   // TypeError: Cannot read private member #v from an object whose class did not declare it
```

如果陷阱里写 `return target[key]`，getter 的 `this` 就是 target（原始实例），品牌检查通过，不会报错。也就是说，**同一个代理对象，getter 的取法不同，一个能用一个不能用**——这是面试里区分"用过 Proxy"和"理解 Proxy"的好问题。

常见的不变量约束有这几条，违反了会抛 TypeError：目标上不可写且不可配置的数据属性，`set` 陷阱不能返回 true（哪怕你真的想拦截）；目标不可扩展时，`getPrototypeOf` 必须返回真实原型、`ownKeys` 不能漏掉不可配置的自有键、`has` 不能隐藏非自有属性、`getOwnPropertyDescriptor` 不能把不可配置属性报成不可配置之外的样子。这些约束的用意是防止代理"说谎"导致引擎内部状态不一致。

`ownKeys` 的结果顺序也有讲究：整数索引样式的键按数值升序在前，然后是字符串键按插入顺序，最后是 Symbol 键按插入顺序——和 `Reflect.ownKeys`、`Object.keys` 的规则一致。

性能与适用边界。Proxy 相比普通属性访问有明显开销（每次属性读写都要过一遍陷阱），V8 有优化但不会优化成零成本；所以不要为了"统一处理"给所有对象套 Proxy。Proxy 真正适合的场景有三类：一是**响应式/变更侦测**（Vue 3 的核心就是 Proxy 拦截 get/set/deleteProperty）；二是**埋点与拦截层**（统一记录所有属性访问、校验输入）；三是**API 形态适配**（把回调风格包装成 Promise、把数组包装成带额外方法的对象）。

反例是：把 Proxy 当性能优化手段（以为能缓存属性访问就更快，实际上 Proxy 更慢）；用 Proxy 包装 DOM 节点或原生对象（大量属性访问直接被拦截）；在代理里返回和目标不一致的原始值（破坏不变量）；以及用 Proxy 实现"只读保护"却忘了 `set` 陷阱必须把 `Reflect.set(...)` 的结果原样返回，否则会静默吞掉写入。

**面试官追问**
- `get` 陷阱里缓存属性值来实现"响应式"，会带来什么问题？现代实现是怎么避免的？
  - 回答：缓存会把读和写解耦掉，写入之后缓存没有失效，读取时仍然返回旧值，响应式直接失灵，这是自造响应式最经典的失败方式。另一个副作用是缓存本身要占内存，还会因为值变化而产生额外的失效逻辑。现代实现不缓存每次读取的结果，而是靠 set 和 deleteProperty 这两个陷阱来触发依赖更新，每次写都明确通知依赖方，读取路径保持原样，不引入中间状态。落地时我更倾向直接用成熟框架的响应式实现，而不是自己套 Proxy。边界是自己实现时还必须注意不变量约束，陷阱返回值不能违背目标对象上不可写与不可配置属性的语义。
- Proxy 包装的对象还能用 `instanceof` 判断吗？`Array.isArray` 对 Proxy 数组返回什么？
  - 回答：都能。instanceof 沿着代理的原型链查找，判断依据是类型信息而不是属性读取，所以对 Proxy 完全成立；Array.isArray 对代理数组同样返回 true，因为它检查的是内部的槽位类型。落地时我据此放心地把第三方对象包进代理再交给现有的类型判断逻辑，不需要为代理对象单独写一套分支，也不会因为拦截器的返回值改变判断结果，这也是代理能放心用在拦截层的原因。边界是要注意 get 陷阱返回的值会改变枚举和读取的结果，但不影响 instanceof 和 Array.isArray 这类基于类型槽位的判断；另外代理本身不能被结构化克隆，跨线程传递时得先转成普通数据。
- 除了 Proxy，实现只读保护还有哪些手段？各自的代价是什么？
  - 回答：常用的是四种。一是 Object.freeze，浅冻结，嵌套对象照样能改，代价是它同时把对象变成不可扩展，一劳永逸但粒度粗。二是 Object.defineProperty 逐个定义不可写属性，能精确到字段，但代码啰嗦，还要自己处理描述符。三是把状态藏进私有字段或者闭包里，外部根本拿不到属性，这是真正安全的做法，代价是取值要走方法，写起来别扭。四是深冻结，能递归处理嵌套，代价是性能开销大。落地时我优先用私有字段或者闭包，因为它从根本上杜绝了外部改写，只有对外暴露的配置对象才用 freeze。

---

### Q01-016. Symbol、迭代协议与生成器：为什么 for...of 能吃下任何可迭代对象？

**考察点**：Symbol.iterator，Symbol.toPrimitive，Symbol.hasInstance，Symbol.for，生成器，yield 委托，异步迭代器

**参考答案**

先给结论：`Symbol` 的作用不是"造一串不会冲突的键"，而是**给语言内置行为提供扩展点**——语言在某个位置规定"如果对象实现了以某个 Symbol 为键的方法，就按那个方法执行"。迭代协议、类型转换、`instanceof`、字符串标签、资源释放，全都是这样定义的。理解了这一点，生成器和异步迭代器就不是"语法糖"，而是这套扩展点最典型的使用者。

迭代协议有两层。可迭代对象协议：对象上有一个 `Symbol.iterator` 方法，返回一个**迭代器**。迭代器协议：迭代器上有一个 `next()` 方法，返回 `{ value, done }`。`for...of`、解构、展开、`Array.from`、`Promise.all` 都通过 `Symbol.iterator` 拿到迭代器并消费它。

```js
const range = {
  from: 1, to: 5,
  [Symbol.iterator]() {
    let cur = this.from;
    const to = this.to;
    return { next: () => (cur <= to ? { value: cur++, done: false } : { done: true, value: undefined }) };
  },
};

for (const n of range) console.log(n);      // 1 2 3 4 5
console.log(Math.max(...range));            // 5
```

注意两个易错点。其一，数组之所以可以被重复遍历，是因为 `for...of` 每次都会调用 `Symbol.iterator` **新建**一个迭代器；而上面这个对象返回的是同一个迭代器，遍历一次就耗尽了，第二次遍历会直接结束。要区分"可迭代对象（Iterable）"和"迭代器（Iterator）"。其二，解构只取第一个值（`const [first] = range;` 会消费掉第一个元素），同一个迭代器对象不能被解构两次。

其他关键 Symbol：`Symbol.toPrimitive` 接管类型转换（提示是 "default"、"number" 还是 "string"），它比 `valueOf`/`toString` 的优先级更高；`Symbol.hasInstance` 接管 `instanceof`（定义一个带静态 hasInstance 的类之后，可以对任意值判定为实例）；`Symbol.toStringTag` 影响 `Object.prototype.toString` 的输出；`Symbol.species` 决定子类化方法（如 `Array.prototype.map`）返回什么类型的实例；`Symbol.dispose`/`Symbol.asyncDispose` 是显式资源管理协议的入口；`Symbol.for`/`Symbol.keyFor` 是全局注册表（同一个 key 在任何模块拿到的都是同一个 Symbol），而直接调用 `Symbol('x')` 每次都是全新且唯一的。判断一个对象是不是可迭代，直接检查 `typeof obj[Symbol.iterator] === 'function'`。

生成器是这套协议的直接产物。生成器函数返回一个生成器对象，它实现了迭代器协议：内部是一个状态机（挂起开始、挂起 yield、执行中、完成），对外暴露 `next()`、`return()`、`throw()` 三个方法。`next()` 把状态往前推一步并返回 `{ value, done }`；`return()` 相当于提前结束，会触发生成器函数里的 `finally`；`throw()` 相当于在生成器内部抛异常。`yield` 表达式求值后暂停并交出值。`yield*` 是**委托**：把外层迭代器的后续产出全部转交给内层可迭代对象，且内层的 `return()` 也会被传递过去（所以 `yield*` 提前结束会正确触发内层的清理）。

`for await...of` 是异步版：它优先取 `Symbol.asyncIterator`，没有则退化到 `Symbol.iterator`（此时每轮会多一个 await）；对于异步可迭代对象，每一步都 await。配合异步生成器函数就能写出流式分页：

```js
async function* paginate(fetchPage) {
  let cursor = null;
  while (true) {
    const { items, next } = await fetchPage(cursor);
    for (const item of items) yield item;      // 逐个吐出，调用方按需消费
    if (!next) return;
    cursor = next;
  }
}

for await (const item of paginate(fetchPage)) {
  if (item.id === 7) break;                   // 提前 break 会触发生成器的 finally
}
```

边界：生成器是惰性的，不调用 `next()` 就一行都不执行；异步生成器在 await 期间如果被并发调用 `next()`，请求会排队而不是并行（这既是保护也是限制，做高吞吐流式读取时要留意）；生成器只消费一次，要重复遍历得重新调用生成器函数。选型上，**需要"逐个产出、调用方按需消费"时用生成器**，需要"一次性拿到全部结果"时用 `Promise.all` + 数组，后者更简单也更容易并发。

**面试官追问**
- `yield*` 委托时，内层生成器的 `finally` 一定会在外层提前 return 时执行吗？
  - 回答：会执行，这是委托语义明确保证的。yield* 把外层的迭代控制权整体转交给内层可迭代对象，外层提前结束的时候，这个结束信号会沿着委托关系传递给内层，内层生成器的 finally 块随之执行，清理不会被跳过。落地时我把外层生成器当成一个纯粹的管道来用，需要提前终止时用 break 或者 return 即可，不用担心内层的资源泄漏。边界是这个传递只覆盖到直接委托的那一层，如果中间还有一层自己写的生成器没有用 yield* 而是手写循环，那信号就得自己往下传，清理就会漏掉。
- 异步生成器被并发调用 `next()` 时的排队行为，会不会成为性能瓶颈？怎么绕开？
  - 回答：会。异步生成器在 await 期间如果被并发调用 next，请求是排队而不是并行，吞吐上限就被单次生成器的串行节奏锁死了，高并发读取场景下排队会越积越长。我的绕开方式有两条：一条是改成生产者消费者模式，自己维护一个缓冲区，消费方从缓冲区取数据，生产和消费解耦；另一条是不用生成器，直接把任务并发发出去再用 Promise.all 一次性收集。落地时我按是否需要流式来选，需要边产出边消费才用异步生成器。边界是缓冲模式要自己处理背压与关闭信号，复杂度比生成器高不少。
- `Symbol.toPrimitive`、`valueOf`、`toString` 三者的优先级和调用时机分别是什么？
  - 回答：Symbol.toPrimitive 优先级最高，命中就直接用它的返回值，后面两个不再尝试；没有它的时候才走 valueOf，再走 toString，而且只有前者的结果不是原始值时才会继续试后者。所谓调用时机，是对象被转成原始值时才会触发，典型场景是加号运算、宽松相等比较、转换成字符串。落地时我在需要自定义转换语义的对象上实现 Symbol.toPrimitive，接收提示参数来区分是想转成数字还是字符串，比同时重写两个方法更可控。边界是 Date 是特例，它的 valueOf 返回时间戳，所以两个不同时间创建的 Date 比较依然是不相等。

### Q01-017. 解构与参数默认值：四个必考的边界分别在什么时候生效？

**考察点**：解构默认值，参数默认值求值时机，TDZ，null 与 undefined 的区别，嵌套解构

**参考答案**

先给结论：解构和默认值的核心规则只有一句——**默认值只在对应值为 undefined 时才生效，而且是在求值的那一刻才计算**。其余的坑几乎都从这句话派生出来。

**规则一：只有 undefined 触发默认值，null 不触发。**

```js
const { p = 1 } = { p: null };
console.log(p);        // null —— null 不是 undefined
const { q = 1 } = {};
console.log(q);        // 1
const [r = 2] = [];
console.log(r);        // 2
```

**规则二：默认值是调用时求值，不是定义时求值。** 每次调用函数都会重新计算一遍默认值表达式，所以默认值里引用可变状态是有意义的：

```js
function makeDefault(now) {
  return { now };
}
function f(time = makeDefault(Date.now())) { return time; }
const t = f();
const t2 = f();       // 两次调用拿到不同的 now
```

这与"变量声明时求值"的直觉相反，也是为什么在模块顶层写 `const opts = { timeout: getTimeout() }` 和把它作为参数默认值 `function f(opts = { timeout: getTimeout() })` 行为不同。

**规则三：默认值表达式里不能引用尚未初始化的参数。** 参数是按顺序初始化的：

```js
function g(a = b, b = 2) { return [a, b]; }
g();    // ReferenceError: Cannot access 'b' before initialization
```

因为求 `a` 的默认值时，`b` 还没被初始化，处于 TDZ。反过来，前面参数引用后面参数也不行（同样是 TDZ）：

```js
function h(a, b = a + 1) { return [a, b]; }
h(1);   // [1, 2] —— 合法，b 的默认值可以引用已经初始化的 a
```

需要"互相依赖"的默认值，只能在函数体内部做校验与重排，不要指望参数默认值解决。

**规则四：解构源为 null/undefined 会抛 TypeError，而缺失属性只是取到 undefined。**

```js
const { a: { x = 5 } = {} } = {};
console.log(x);        // 5 —— 嵌套缺失用 = {} 兜底
const { a } = { a: null };
console.log(a);        // null（不报错），但继续解构 a 的属性就会 TypeError
```

另外几个细节值得记：数组解构的默认值同样只在 undefined 时生效（把 null 放进数组不会触发默认值）；计算属性键按书写顺序求值（解构带计算键时，键表达式先执行）；对象解构会读取属性并触发 getter，所以它不是"零成本"操作；解构赋值必须加括号（写成 `({ a } = obj)`），因为开头的花括号会被解析成块语句。

工程上的选型建议：解构适合表达"我要这个对象里的某几个字段"，能让参数签名自解释；但在**热路径**（每帧调用、每条消息处理）上要注意它会创建绑定并触发 getter，高频路径下直接用属性访问可能更划算；解构也会让"参数缺省时的行为"变得隐含，API 设计上建议在文档或类型里写清楚哪些字段可选。

**面试官追问**
- 为什么 `function g(a = b, b = 2)` 会报 TDZ 错误？如果 b 在函数体里而不是默认值里，还能引用吗？
  - 回答：参数是按顺序初始化的，求 a 的默认值时 b 还没有被初始化，处于暂时性死区，所以访问它就是非法引用。把 b 放到函数体里再引用就合法了，因为那时两个参数都已经完成初始化。落地时我把有相互依赖的参数在函数体里做校验和重排，而不去指望参数默认值做参数之间的编排；默认值只用于真正独立、可选的输入。边界是默认值的求值时机是每次调用时重新计算一次，所以默认值里引用可变的外部状态是有意义的，别把它当成定义时求值的常量。
- 解构会触发 getter 吗？如果对象有副作用的 getter，解构会带来什么风险？
  - 回答：会。对象解构本质上就是逐个读取属性，读取就会执行属性描述符里的 getter。所以一个带副作用的 getter，比如做计数、发请求或者惰性初始化，会在解构那一刻被意外触发，而写代码的人往往以为解构只是取个值。风险有两层：一是不可预期的副作用，二是在热路径上每次解构都白跑一次 getter，带来额外开销。落地时我在需要惰性数据的地方改用显式的取值方法，或者用可选链加缓存把首次计算的结果留住。边界是数组解构读的是下标对应的属性，同样可能命中自定义的访问器。
- 参数默认值里的 `this` 指向什么？在箭头函数默认值里又是什么？
  - 回答：普通函数里，默认值表达式中的 this 和函数体里的 this 是同一个，按调用方式决定，可以是实例、显式绑定的对象或者 undefined。箭头函数没有自己的 this，它捕获的是定义处外层的 this，所以写在箭头函数默认值里的 this 指向的是箭头函数所在的那个上下文，通常是模块顶层或者组件实例。落地时我需要默认值引用实例状态时用普通函数并显式声明 this 类型，需要引用外层状态时用箭头函数。边界是箭头函数的默认值不会因为调用方式而改变 this，这一点在把方法传给第三方库时特别容易出错。

---

### Q01-018. 尾调用优化：规范要求了，主流引擎实现了吗？递归爆栈该怎么改？

**考察点**：Proper Tail Calls，栈溢出 RangeError，递归改写，trampoline，显式栈

**参考答案**

先给结论：**规范里有，但主流引擎基本没实现**。ES2015 的规范引入了 Proper Tail Calls（Proper Tail Call），要求在严格模式下，位于尾位置的函数调用不会增长调用栈；然而 V8、SpiderMonkey、JavaScriptCore 都没有做完整的尾调用优化，Node 与浏览器里的深度递归照样会抛 `RangeError: Maximum call stack size exceeded`。面试里能说清"规范要求 vs 引擎现实"这个落差，基本就过了这一关。

为什么会爆栈。JavaScript 函数调用有调用帧开销（返回地址、参数、局部变量、上下文指针），每次调用都往调用栈上压一帧。栈空间有限，递归太深就溢出了。这台机器上用 Node 实测，无限递归大约在 **13950 层**触发 RangeError——注意这个数字不是硬性上限，它随引擎版本、函数帧大小、是否被优化、是否处于严格模式而变化，可以把它理解成"一万量级"的感受，而不是一个可以依赖的常数。`arguments`、大对象字面量、try/catch 都会让每帧更大，从而更早溢出。

判断递归是否安全的三条实用准则：一是**递归深度有明确上界**（树的结构深度、集合规模），并且这个上界远小于栈容量；二是**每帧占用可控**，不在栈帧里放大对象、闭包或大数组；三是**有兜底**——真的可能超深时，用 try/catch 捕获 RangeError 做降级（注意：捕获后栈可能已经接近耗尽，不能在 catch 里继续做深递归）。

改造方案按推荐顺序：

**方案一：改写成迭代**（首选）。这是最干净的，因为大多数"递归遍历"的本质是深度优先的循环：

```js
// 递归版
function sumTree(node) {
  if (!node) return 0;
  return node.value + sumTree(node.left) + sumTree(node.right);
}

// 迭代版（显式栈，无栈溢出风险）
function sumTreeIter(node) {
  let total = 0;
  const stack = [node];
  while (stack.length) {
    const cur = stack.pop();
    if (!cur) continue;
    total += cur.value;
    if (cur.left) stack.push(cur.left);
    if (cur.right) stack.push(cur.right);
  }
  return total;
}
```

**方案二：尾递归 + trampoline**。适合那些"递归结构本身就是尾递归"的场景（比如编译器、状态机、树的累加）：

```js
// 尾递归 + trampoline：栈深度恒为 1
const sum = (node, acc = 0) =>
  node ? sum(node.left, acc + node.value) : acc;

function trampoline(f, arg) {
  let v = f(arg);
  while (typeof v === 'function') v = v();
  return v;
}
```

**方案三：用生成器承载显式栈**，把递归逻辑保留在"看起来像递归"的写法里，同时把栈转移到堆上的数组里：

```js
function* walk(node) {
  if (!node) return;
  yield* walk(node.left);
  yield node.value;
  yield* walk(node.right);
}
for (const v of walk(root)) { /* 消费 */ }
```

另外还有两个工程判断：其一，如果递归深度可预期且不大（几十层），直接递归最清晰，不必改造——过度改造反而损害可读性；其二，如果确实需要处理极深结构且数据量大，可以把计算搬到 Web Worker 里做，主线程不受栈限制影响（但 Worker 的栈同样有限，只是不阻塞 UI），或者用分治 + 显式栈的迭代版本。

最后提醒一句：**不要用 try/catch 捕获 RangeError 当作正常的业务分支**，这会让"真的爆栈"和"业务异常"混在一起，排查时非常痛苦；正确做法是把深度作为显式参数传给递归函数，在接近上界时主动抛一个自定义错误。

**面试官追问**
- 为什么规范要求的尾调用优化这么久都没被主流引擎实现？实现它会带来什么代价？
  - 回答：实现它需要精确追踪每一次调用的位置是不是尾位置，然后把栈帧复用起来，这会让调试器和错误栈变得不完整，很多出错的调用链就断掉了。收益只在深递归这一种场景出现，而大多数业务代码的递归深度很浅，为了少数场景牺牲调试体验不划算，所以主流引擎都没有做完整的尾调用优化。落地时我不指望语言层面兜底，而是主动把深递归改写成迭代或者用显式栈。边界是规范里确实写了这条要求，理论上未来引擎可能实现，但我的代码不应该依赖它。
- 递归改成迭代后，性能一定更好吗？什么情况下反而更差？
  - 回答：不一定。深树改写成迭代后要显式维护一个栈数组，有额外的内存分配和出栈入栈开销；如果树很浅、几乎全命中缓存，递归的直线路径反而略快，改写只是换来了栈安全。另外改写之后可读性通常会下降一截，深层嵌套的表达式变成了循环。落地时我先量一下热点路径，如果递归不深就保留原样，超过安全深度再改，这个取舍要在评审里说明，别让改写变成一笔糊涂账。边界是原来靠递归表达得最自然的分形与树形算法，改成迭代后代码会平铺开，评审和维护的成本要一并算进去。
- 怎么在开发阶段就发现代码里存在潜在的超深递归？
  - 回答：靠工具和约定，不靠等线上爆栈。约定上，我把递归深度作为显式参数往下传，在接近上界时主动抛一个自定义错误，而不是任由它撞上栈溢出；这样错误信息能直接指出是哪条路径太深。工具上，可以用调用栈采样或者静态分析把无终止条件的自递归函数找出来，评审时重点看那些对外部数据长度没有上界约束的递归入口。落地时我还会给这类入口加测试，用构造出来的深数据验证它在预期深度上正确、在超界时给出明确错误。边界是捕获栈溢出错误来兜底并不可靠，因为捕获时栈已经接近耗尽。

---

### Q01-019. 原型链与 class：class 到底是不是"语法糖"？和函数式写法差在哪？

**考察点**：class 语义，原型链，私有字段，super 与 HomeObject，类字段初始化顺序，TDZ，Symbol.hasInstance

**参考答案**

先给结论：class 在**原型结构**上确实是函数加原型的封装，但在**语义**上它比原型写法严格得多，这些严格之处正是它存在的价值：方法默认不可枚举、类体始终严格模式、必须用 new 调用、私有字段是真正的私有、`super` 有确定的语义。这些差异在继承、重构和多人协作时会直接决定 bug 的多少。

从继承机制说起。子类通过 extends 继承父类时，会做三件事：建立原型链（子类原型对象的内部原型指向父类原型对象）、在构造函数里用 `super(...)` 调用父类构造函数、以及为实例绑定静态成员继承。查找属性时沿内部原型链向上，直到 null 为止——注意这条链和那个历史遗留的 `__proto__` 访问器不是一回事，后者早已被废弃并有性能问题。

class 与函数式写法的语义差异，逐条都能被追问：

```js
class Counter {
  static registry = [];          // 静态字段
  #count = 0;                    // 私有字段
  label = 'counter';             // 实例字段

  constructor(start = 0) {
    this.#count = start;
    Counter.registry.push(this);
  }

  get value() { return this.#count; }
  increment() { return ++this.#count; }
}

const c = new Counter(5);
console.log(c.value);            // 5
console.log(Object.keys(c));     // ["label"] —— #count 不在可枚举自有属性里
```

第一，**方法不可枚举**。函数式写法 `Counter.prototype.increment = function() {...}` 创建的是可枚举属性，会被 `for...in` 枚举到，破坏"只枚举数据属性"的常见假设；class 方法天然不可枚举。第二，**类体始终严格模式**，不需要写 `'use strict'`。第三，**必须用 new 调用**：`Counter()` 会抛 TypeError；而函数式构造函数不加 new 调用时，`this` 会变成 undefined（严格模式）或全局对象（非严格模式）。第四，**类声明存在 TDZ**：`new Counter()` 写在类声明之前会抛 ReferenceError，而函数声明会提升为 undefined。第五，**私有字段 `#count`** 是真正的私有：它不是普通的可枚举属性，不出现在 `Object.keys`、`JSON.stringify`、`Object.getOwnPropertyNames` 里，也不能通过方括号取属性访问；它的访问靠品牌检查（brand check），所以通过 Proxy 访问会抛 TypeError——这一点上一题已经演示过。私有字段的好处是彻底杜绝了"外部不小心改掉内部状态"，代价是：不能用 `Object.assign`、`JSON.parse` 直接克隆带私有字段的实例（`structuredClone` 会静默丢掉私有字段，实测结果是只剩普通字段）。

第六，**`super` 与内部槽机制**。`super.x` 不是"父类的 x"，而是"**方法定义所在对象的原型链上**的 x"，并且调用时 `this` 仍然是当前实例。规范上，每个方法都带一个内部槽指向它被定义时的原型对象。这样做的好处是即使方法被"借"给别的对象调用，`super` 的语义依然稳定。

第七，**实例字段的初始化顺序**：实例字段（`label`、`#count`）在构造函数体执行前、`super()` 之后按声明顺序初始化；静态字段在类定义求值时初始化，按声明顺序执行，且静态初始化块（`static {}`）也在类求值期间同步执行——这也是静态字段能引用类自身的原因。

第八，**`instanceof` 走 `Symbol.hasInstance`**：可以自定义（静态方法里返回自定义判定），也可以用它实现"鸭子类型"。

选型建议：写业务代码用 class，它是默认值；只有在写框架、需要控制原型链细节或做元编程时才回到原型写法。另外几条纪律值得强调：不要在 class 外部给原型对象添加可枚举属性（用 `Object.defineProperty` 保持不可枚举）；不要在子类构造函数里忘记调用 `super()`（调用前访问 `this` 会抛 ReferenceError）；继承内置类（如 `Array`、`Error`）时，构造函数的返回值语义不同（返回对象会覆盖实例）。

**面试官追问**
- 私有字段和用 Symbol 键或下划线前缀约定的"私有"，在编译产物、调试和运行时检查上有什么区别？
  - 回答：私有字段是引擎实现的，它不出现在编译产物的属性列表里，也不出现在 Object.keys、JSON.stringify、Object.getOwnPropertyNames 这些反射接口里，访问时靠品牌检查校验接收者是不是这个类构造出来的实例，接收者不对就抛 TypeError；调试时它在断点面板里显示为一个私有条目而不是普通属性。Symbol 键和下划线前缀都只是普通属性，运行时完全可见、可枚举、可反射，只是别人不太会主动去用。落地时我需要真正的封装就用私有字段，需要对外提供访问入口但避免键名冲突就用 Symbol 键。边界是私有字段不能被 Object.assign 或者结构化克隆完整复制，克隆时会被丢掉。
- 类字段会被编译成什么？它和构造函数里赋值有什么区别？
  - 回答：类字段在构造阶段按声明顺序初始化，语义上相当于在构造函数体里、调用父类构造之后依次赋值，但它是语言级的声明，可以带上类型标注和初始化器，也支持静态字段和私有字段。放在构造函数里赋值则完全由你控制顺序和条件，可以根据入参决定赋什么值、要不要赋值。落地时我按语义分：每个实例都一样、或者需要类型声明的用类字段；依赖构造参数动态计算的条件逻辑放构造函数。边界是类字段的初始化时机固定在构造函数体之前，如果子类覆写了同名字段，顺序会按基类到子类的顺序依次执行。
- 继承内置类（比如继承 Error）时，`instanceof` 和 `message` 为什么可能出问题？
  - 回答：内置类有自己的内部槽，继承它的时候 instanceof 依赖原型链，一般能正常工作；但 message 这类属性并不是内置类自动生成的，构造内置子类时如果不显式赋给 this，这个属性就不存在，读取时拿到的是 undefined，看起来就像内置类行为不一致。另外内置类的构造函数的返回值语义也特殊，返回对象会覆盖实例。落地时我继承 Error 时会显式接住参数并把 message 赋给 this，同时用 super 正确设置栈信息，所以扩展内置类时我会先写一个最小复现验证行为。边界是扩展内置类时原型链和内部槽两套机制都要照顾，比继承普通类更容易踩坑。

---

### Q01-020. 垃圾回收与内存泄漏：前端内存问题到底出在哪，怎么定位？

**考察点**：GC 算法，标记清除，分代回收，内存泄漏类型，Detached DOM，WeakMap，FinalizationRegistry，堆快照

**参考答案**

先给结论：前端绝大多数"内存泄漏"不是 GC 不工作，而是**你的代码仍然持有引用**——对象本来可以被回收，但某个闭包、监听器、定时器、缓存还指着它。定位思路因此是固定的：**先证明对象没被回收，再找到谁在引用它**。

先补机制。现代引擎主要用**可达性**（reachability）而不是引用计数来判断存活：从根对象（全局对象、栈上的变量、活跃的闭包环境）出发能到达的对象存活，到不了的回收。主流实现是**分代 + 增量/并发**的组合：新生代用 Scavenge（复制算法，代价与存活对象量成正比而不是与总量成正比，所以"少存活"回收很快），老年代用标记清除加压缩（Mark-Sweep-Compact），并配合增量标记与并发标记减少停顿。所以 GC 的开销主要由"**存活对象量**"和"**分配速率**"决定：频繁创建短命对象会造成分配压力引发频繁 GC，而积累大量长期存活对象会让老年代回收变慢。

常见的泄漏类型要能一个个认出来。第一类是**游离 DOM（Detached DOM）**：节点从文档里删掉了，但 JS 变量、数组缓存或第三方库的引用还指着它，内存不会回收。典型场景是单页应用切页时用变量保存了旧页面的 DOM 引用，或者把大表格的行放进了一个模块级数组。第二类是**未清理的事件监听**：`addEventListener` 在组件卸载时不 remove，闭包连带捕获整个组件状态。第三类是**未清理的定时器与观察器**：定时器、`IntersectionObserver`、`ResizeObserver`、`MutationObserver` 忘了 disconnect。第四类是**无限增长的缓存**：用普通 `Map`/`Set`/对象做"无限滚动"的已加载数据缓存、无限增长的日志数组、无限累积的请求去重表。第五类是**闭包持有大对象**：回调里引用了大数组或整个 store，闭包存活期比数据需要的长。第六类是 **WebSocket / SSE / 事件总线** 的订阅没有退订。

治理手段分两层。**结构上**，优先用自动释放的容器：定时器、监听器、订阅都要有明确的 owner 和 destroy 路径；在 React 里用 effect 的清理函数、在 Vue 里用 `onUnmounted`、在原生里用 `AbortController`（`addEventListener` 的 `{ signal }` 选项可以让一批监听器一起取消）统一收口。**数据上**，用 `WeakMap`/`WeakSet` 代替 `Map`/`Set` 存放"以对象为键"的附加数据（DOM 节点做键、元数据表），因为它们不会阻止键对象被回收；`WeakRef` 与 `FinalizationRegistry` 可以做"对象被回收后做清理"的场景，但 `WeakRef` 的 deref 结果随时可能变 null，必须重新判空，所以只适合缓存这类可丢失的数据。

定位方法要给出可操作步骤。一，Chrome DevTools 的 Memory 面板做 **Heap Snapshot**，连拍三到五张，观察对象数量趋势；快照里按 "Detached" 过滤就能看到游离节点。二，看 **Retainers** 视图，从可疑对象往回找引用链，通常一眼就能看到是哪个闭包或数组在持有它。三，用 **Allocation instrumentation / allocation timeline** 看分配热点，频繁分配是 GC 抖动的元凶。四，在 Performance 面板看 **JS Heap** 曲线是否呈锯齿且整体趋势不回落——锯齿是正常的 GC，趋势不回落才是泄漏。五，线上用 `PerformanceObserver` 监听 `longtask` 配合内存采样做 RUM。

面试里容易被追问的两个点：其一，**为什么不能靠"手动释放"来治泄漏**？因为 JS 没有 `free()` 这种操作，唯一的手段是解除引用，GC 是异步的、时机不可控，强行同步回收既做不到也没有意义。其二，**泄漏一定会导致崩溃吗**？不一定，泄漏的常见后果先是页面越用越卡、GC 变频繁、内存曲线持续上涨，在长会话（IM、编辑器、后台管理系统）里才会演变成崩溃。判断阈值上，移动端和低端机上单个页面的 JS 堆占用超过几百 MB 就该警惕。

**面试官追问**
- `WeakMap` 和 `Map` 在"键被回收"这件事上的区别具体是什么？为什么 `WeakMap` 不能遍历？
  - 回答：WeakMap 的键是弱引用，键对象一旦不可达就会被回收，对应的条目也随之消失，所以它没法遍历，也没法告诉你当前有哪些键；Map 则是强引用键，条目永远留着，除非你显式删除。这条差别决定了用途：WeakMap 适合拿对象当键挂附加数据，比如给 DOM 节点挂业务元数据，节点被移除后数据自动跟着消失；Map 适合做真正需要遍历和统计的缓存。落地时我凡是拿对象当键就默认用 WeakMap，避免不小心把对象钉在内存里。边界是 WeakMap 的键不能是原始值，而且它的条目随时可能消失，所以读到的值要做空值兜底。
- 怎么区分"内存泄漏"和"正常的缓存增长"？有没有可量化的判断标准？
  - 回答：看曲线形态。正常的缓存是先涨后稳，或者有明确的上限和淘汰策略；泄漏是单调上升而且从不回落，即使你清空了页面数据，基线也不降。可量化的判据是多次进出同一个页面后，堆内存的基线不降并且对象总数持续增加，说明有东西被一直持有。落地时我在自动化测试里加一条巡检：反复进入退出页面若干次，记录堆内存基线，做成趋势图挂在监控上，这样就不用靠人肉感觉判断。边界是短会话里看不出来，所以这种判据要在长会话型页面上做才有意义。
- `FinalizationRegistry` 的回调能保证在对象不可达时立刻执行吗？它适合做什么、不适合做什么？
  - 回答：不能保证。回收时机由引擎决定，回调只是对象已经被回收之后的一次通知，可能延迟，也可能因为进程退出或者页面卸载而根本不触发。它的正确用途是做可丢失的清理提示，比如对象被回收后把某个缓存条目清掉、把统计上报一下。绝不能拿它承担关键资源的释放或者正确性保证，比如文件句柄、连接、锁，这些必须有确定性的释放路径。落地时我把终结器只用于清理不影响正确性的缓存。边界是回调里不能再持有被回收对象，否则会形成新的引用链。

---

### Q01-021. 类型转换与相等性：为什么空数组和取反后的空数组相等，而两个空数组不相等？

**考察点**：抽象相等比较，ToPrimitive，ToNumber，类型转换表，Object.is，+ 号的特殊性

**参考答案**

先给结论：`==` 是一套有明确规则的"抽象相等比较"，不是"宽松到没规矩"。它的规则可以背下来：**对象与对象比较永远走引用相等（不转换）**；对象与原始值比较时，先把对象转成原始值再比；两边都是原始值时才做类型转换。所以空数组和取反后的空数组比较是 true（两边最终都变成了 0），而两个空数组比较是 false（两个不同的引用）。

先把取反那一步算出来：空数组是对象，truthy，所以取反后是 `false`；`false` 在比较时按 `ToNumber` 变成 0。于是表达式变成"空数组和 0 比较"；左边是对象，与数字比较要 `ToPrimitive`，空数组的 `valueOf` 返回自身（对象，不算原始值就放弃），`toString` 返回空字符串，最终原始值是空字符串；空字符串再 `ToNumber` 得到 0；两边都是数字 0，结果为 true。

而两个空数组走的是"对象与对象比较"这条分支，引擎比较的是两个引用是否相同，它们是两个不同的数组对象，所以 false。关键分界线是：**什么时候需要把对象转成原始值**。

完整的转换规则可以这样记：

```js
null == undefined        // true（两者在比较时特殊处理）
null == 0               // false（null 只与 undefined 相等）
undefined == 0          // false（undefined 转成 NaN）
NaN == NaN              // false（NaN 不等于任何值，包括自己）
0 == ''                 // true
0 == []                 // true
0 == false              // true
'' == false             // true
'0' == 0                // true
'0.0' == 0              // true
' \t\r\n' == 0          // true（纯空白字符串转数字是 0）
'abc' == 0              // false（NaN）
'1' == 1                // true
[1] == 1                // true
[1,2] == '1,2'          // true
null >= 0               // true
null > 0                // false
undefined >= 0          // false
```

`null >= 0` 为 true 而 `null > 0` 为 false，这组对比最能说明抽象关系比较（relational）的特殊规则：`null` 在关系比较中被当作 0，但在相等比较中只等价于 `undefined`。`undefined` 在关系比较里转成 `NaN`，所以任何比较都是 false。

对象转原始值的顺序是：先看有没有 `Symbol.toPrimitive`（有就调用它，提示可能是 "default"/"number"/"string"）；没有的话，普通对象先用 `valueOf`（对象本身不算原始值就放弃），再用 `toString`；Date 对象例外，`valueOf` 返回时间戳，所以两个不同时间创建的 Date 相比较同样是 false。两个都是对象时 `valueOf` 先于 `toString`，这决定了"重写了 valueOf 返回数字的对象和数字比较"为 true。

实操建议非常明确：**业务代码里除了和 null 比较，其他一律用严格相等**。`x == null` 是有价值的写法，因为它一次性覆盖 `null` 和 `undefined` 两种"没有值"的语义。其他场景用 `==` 只是在制造可读性灾难。另外要知道严格相等也不是"绝对相等"：它对 `NaN` 返回 false，对 `+0` 和 `-0` 则返回 true。如果需要区分 `+0`/`-0`（比如方向计算）或把 `NaN` 视为相等，用 `Object.is`。

`+` 号的转换规则也值得单独记：加号是唯一会做**字符串拼接**的算术运算符，两个操作数里只要有一个是字符串，就都转成字符串再拼接。所以 `1 + '1' === '11'`，而 `1 - '1' === 0`、`'3' * '4' === 12`（乘除强制转数字）。这就是"类型转换"最容易咬人的地方——同一个字符串参与不同的运算符，结果类型完全不同。

两个历史遗留的怪癖也要知道：`typeof null === 'object'`（这是最初实现用 0 标签表示对象、null 又共享同一标签导致的 bug，出于兼容性保留至今），以及浏览器里 `document.all` 是唯一一个 `typeof` 返回 'undefined' 的对象，同时它和 `null`、`undefined` 宽松相等（因为它有内部的 HTMLDDA 标记）。写通用库代码时，用 `== null` 判断"空值"是安全的，但用 `typeof x === 'undefined'` 判断"未定义"会漏掉 `document.all` 这种边缘情况。

**面试官追问**
- 空对象和空数组比较会怎样？为什么它们的转换结果不同？
  - 回答：结果是 false。两者都是对象，比较时先做原始值转换：空数组的 toString 返回空字符串，再转成数字是 0；空对象转成字符串是带标签的形态，再转数字得到 NaN，而 NaN 不等于任何值，哪怕另一个 NaN 也不等。落地时我写比较前先想清楚两边是不是同一个量纲，必要时显式取出字段再比，而不是指望转换规则替我判断，更不要在业务代码里依赖隐式相等，因为它几乎总是 bug 的温床。边界是这个转换路径依赖对象的默认实现，如果类重写了 toString 或者 valueOf，比较结果就会跟着变，这类隐式转换在业务代码里很危险。
- `Symbol` 参与 `+` 运算会发生什么？为什么？
  - 回答：会直接抛 TypeError。加号是唯一一个会做字符串拼接的算术运算符，只要有一个操作数是字符串就都转成字符串，否则做数值加法；而 Symbol 没有对应的原始值，也不允许被隐式转换成原始值，任何混合运算都是非法操作，这个错误信息本身就是最好的提示，不要用字符串拼接去绕开它。落地时我需要字符串化 Symbol 时显式调用它的描述方法拿文本，而不是直接放进模板字符串，因为模板字符串背后也是字符串拼接，同样会报错。边界是 Symbol 作为对象的属性键完全没问题，那才是它的正规用途。
- `typeof` 对 TDZ 变量抛错、对未声明变量返回 "undefined"，这个差异在写工具函数时有什么实际影响？
  - 回答：影响很直接。用 typeof 判断变量存不存在时，暂时性死区里的绑定会抛引用错误而不是返回布尔值；对完全没声明的标识符，typeof 才安全，会返回 undefined。同一个判断在两种场景下行为不一致，调用方要么包 try 和 catch，要么接受异常。落地时我先确认那个名字在当前作用域一定有声明，再决定用 typeof 还是直接引用；要同时处理未声明和已声明未初始化，唯一稳妥的是 try 和 catch 捕获引用错误，因为 in 的左操作数只能是属性键，拿标识符查它自己会在求值时抛引用错误；真要区分「完全没声明」，只能去 globalThis 上看有没有这个键，模块顶层不挂全局对象，这点尤其明显。

---

### Q01-022. Number 浮点精度：金额为什么不能用浮点？以及深拷贝到底该用哪种方案？

**考察点**：IEEE 754 双精度，Number.EPSILON，toFixed 与四舍五入，MAX_SAFE_INTEGER，structuredClone，深拷贝取舍

**参考答案**

先给结论：JS 的 number 是 **IEEE 754 双精度浮点**，它无法精确表示绝大多数十进制小数，所以 `0.1 + 0.2 !== 0.3`；金额必须用整数分或十进制定点库。至于深拷贝，优先用 `structuredClone`（原生、循环引用安全、保留内置类型），只有在需要保留原型、getter/setter 或函数引用时，才考虑手写方案，而手写方案的边界必须说清楚。

先讲精度。所有 Number 都用二进制浮点表示，十进制小数 0.1 在二进制里是无限循环小数，只能截断到最近的可表示值，于是 `0.1 + 0.2` 的结果是 0.30000000000000004。`Number.EPSILON`（约 2.22e-16）定义为 1 与大于 1 的最小可表示 double 之间的差值，也就是在 1 附近衡量误差的尺度。

判断两个数是否"应当相等"，常用做法是看差值是否落在误差范围内：`Math.abs(a - b) <= Number.EPSILON * Math.max(1, Math.abs(a), Math.abs(b))`。注意不能直接用严格相等，也不要用固定的 1e-6 阈值——阈值太大时会把真正不同的值判成相等。

格式化同样有坑。`toFixed` 并不是"按十进制四舍五入"，它先把二进制值缩放再取整，因此会遇到这类反直觉结果：`(1.005).toFixed(2)` 得到 '1.00'（因为 1.005 在二进制里实际略小于 1.005），而 `(0.1 + 0.2).toFixed(2)` 得到 '0.30'。如果只需要展示两位小数，`Math.round((0.1 + 0.2) * 100) / 100` 得到 0.3 这样的结果是稳的（因为先乘 100 变整数再除）。另外要注意 `toFixed` 返回的是**字符串**，参与运算前要 `Number()`。

整数也有上限：超过 `Number.MAX_SAFE_INTEGER`（2^53-1）之后无法精确表示，`2 ** 53 === 2 ** 53 + 1` 为 true。雪花 ID、订单号这类必须用字符串或 BigInt 承载。`BigInt` 不能与普通 Number 混算（会抛 TypeError），这是它的另一个边界。

金额的处理原则：后端传"分"（整数），前端展示时除以 100 并做四舍五入格式化；确实需要小数运算的场景用十进制定点库，把乘法转换成移位而不是浮点乘。绝不要用浮点比较做金额校验。

再讲深拷贝。`structuredClone(value)` 走的是结构化克隆算法，原生支持循环引用、`Map`/`Set`/`Date`/`RegExp`/`ArrayBuffer`/TypedArray/`Error`，还能配合 transfer 选项转移所有权。但它的边界很明确：函数会抛 DataCloneError；**类的实例会被拍平成普通对象，原型丢失**（实测克隆一个只有普通字段的类实例，得到的对象原型是 Object.prototype）；**私有字段被静默丢弃**；**Symbol 键的属性被丢弃**；**Proxy 无法克隆**（抛 DataCloneError）；getter 会被调用并把结果物化成数据属性。实测结论：`structuredClone` 会调用 getter，所以对带副作用的 getter 要小心。

`JSON.parse(JSON.stringify(x))` 是最常见的"伪深拷贝"，问题也最多：丢失 `undefined`、函数、Symbol；Date 变字符串；Map/Set 变空对象；RegExp 变空对象；循环引用直接抛错；BigInt 抛错。而且它会**调用 toJSON**，对某些类型产生非预期结果。

如果确实需要手写方案（比如要保留原型、保留 getter/setter 描述符、支持函数引用），下面这份实现覆盖了常见类型，并且用 `WeakMap` 处理循环引用：

```js
function deepClone(value, seen = new WeakMap()) {
  if (value === null || typeof value !== 'object') return value;   // 基本类型与函数按引用返回
  if (seen.has(value)) return seen.get(value);                    // 循环引用

  if (value instanceof Date) return new Date(value.getTime());
  if (value instanceof RegExp) return new RegExp(value.source, value.flags);
  if (value instanceof Map) {
    const out = new Map();
    seen.set(value, out);
    for (const [k, v] of value) out.set(deepClone(k, seen), deepClone(v, seen));
    return out;
  }
  if (value instanceof Set) {
    const out = new Set();
    seen.set(value, out);
    for (const v of value) out.add(deepClone(v, seen));
    return out;
  }
  if (value instanceof ArrayBuffer) return value.slice(0);
  if (ArrayBuffer.isView(value)) {
    const buf = value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength);
    return new value.constructor(buf);
  }

  const out = Array.isArray(value) ? [] : Object.create(Object.getPrototypeOf(value));
  seen.set(value, out);
  for (const key of Reflect.ownKeys(value)) {
    const desc = Object.getOwnPropertyDescriptor(value, key);
    if (!desc) continue;
    if ('value' in desc) desc.value = deepClone(desc.value, seen);
    Object.defineProperty(out, key, desc);     // 保留 getter/setter 的描述符语义
  }
  return out;
}
```

注意这份实现保留原型与属性描述符，但**函数仍然按引用共享**（函数不可克隆），getter 也不会被求值成数据（这与 `structuredClone` 相反，是两者取舍的核心差异）。

选型建议：跨线程传输、`postMessage`、Worker 通信、写 IndexedDB 或缓存——一律 `structuredClone`；需要保留类原型或访问器语义——手写克隆（注意函数与私有字段的坑）；只要纯 JSON 数据且确定没有 Date/Map/循环引用——JSON 序列化往返足够且最快，但要在代码评审里明确这是"仅限 JSON 数据"的约定。面试里如果被追问"深拷贝有没有完美的方案"，正确回答是：**没有**，因为函数引用、原型链、私有字段这三类东西要么无法复制，要么复制后语义会变，能做的只是明确声明"我支持哪些类型"。

**面试官追问**
- 为什么 `(1.005).toFixed(2)` 得到 '1.00'？要正确地保留两位小数应该怎么写？
  - 回答：因为 toFixed 不是按十进制四舍五入，而是先把二进制值缩放再取整，而 1.005 在二进制里的实际值略微小于 1.005，缩放取整后就落到了 1.00。稳妥的写法是先乘一百变成整数再除回来，这样就绕开了十进制到二进制的中间表示问题。落地时我把这个换算封成一个金额格式化函数统一使用，而不是在各个组件里各写一遍，这样全站的口径才不会飘，也不会出现两个页面显示不一致。边界是这个办法只适用于固定小数位，超过安全整数范围的金额就不能这样处理，得用整数分或者十进制定点库。
- `structuredClone` 和手写深拷贝在 getter、Symbol 键、私有字段上的行为分别是什么？
  - 回答：structuredClone 会调用 getter 并把结果物化成普通的数据属性，Symbol 键的属性被静默丢弃，类的私有字段也一起丢掉，原型同样不会保留，克隆出来的是拍平后的普通对象。手写方案正好相反，它保留属性描述符和原型，getter 不会被求值，而是把访问器语义原样搬过去；但函数无法克隆，仍然按引用共享。落地时我先用 structuredClone 覆盖绝大多数场景，只有明确需要保留原型或者访问器语义时才上手写方案，并且要在类型层面声明清楚支持哪些类型。边界是两者都无法完整复制闭包引用和私有状态。
- 后端返回的金额是元还是分？在前端做加减和展示时，你会怎么设计这一层？
  - 回答：第一步是跟后端书面约定传输单位，主流做法是传整数分，因为 JSON 里的数字直接用小数会引入浮点误差。第二步在前端做分层，接口层负责一次单位转换，业务层只用整数分做加减，不在中间层做浮点运算。第三步是展示层才除以一百并做格式化，格式化结果以字符串传给组件，组件不参与数值计算。落地时我把换算和格式化收敛到同一个工具模块，组件只接收格式化好的字符串或整数分。边界是涉及乘除、比例折扣的场景，前端就不该自己算，这类计算必须由后端完成再返回结果。

### Q01-023. 函数式编程在前端到底解决了什么问题？什么时候它反而是负收益？

**考察点**：不可变数据，纯函数，副作用隔离，引用相等与结构共享，函数式的心智成本与选型边界

**参考答案**

先给结论：函数式在前端的主要价值不是「函数是一等公民」（那早就成立了），而是三条纪律——**数据不可变、函数无副作用、副作用集中在边界**。这三条真正换来的东西只有两个：渲染结果可预测，计算结果可缓存。少了这两条，写成 `map`/`filter` 链也只是换了个语法皮。

第一条纪律是不可变数据，它带来的不是「安全」，而是一套**以引用相等为变化检测依据**的机制。React 的 `useState` 在 setter 传入新值时用 `Object.is` 与旧值比较，相等就跳过重渲染；`React.memo`、`useMemo`、`useCallback` 的依赖比较同样按引用。所以「不修改原对象」不是洁癖，它是让这一整套优化真正生效的前提。

```js
// 反例：直接改 state 再 setState，引用没变 → React 直接跳过重渲染，界面不更新
const [state, setState] = useState({ count: 0, list: [1, 2, 3] });
state.count += 1;
setState(state);

// 正例：产出新对象，未变化的分支复用旧引用（结构共享）
setState((prev) => ({ ...prev, count: prev.count + 1, list: prev.list }));
```

第二，**结构共享**才是不可变更新的收益点：它不是「全部复制」，而是只复制变化路径上的节点、共享未变分支，所以 `list` 那一行沿用旧引用时，包裹它的 memo 化子组件不会重渲染。Redux Toolkit 走的就是这条路线，用 Immer 的 `produce` 把「写起来像在改」的代码编译成「产出新对象」的结果。Vue 走的是另一条路：它的响应式基于 Proxy 做细粒度依赖收集（Vue 3.6 已把 `@vue/reactivity` 重构到 alien-signals 之上），**并不要求数据不可变**。这两条路线不冲突，因为它们回答的是不同问题：React 需要「怎么知道该重渲染」，Vue 需要「怎么知道该触发哪些更新」。

第三条纪律是副作用隔离。渲染函数保持纯、副作用集中在 effect 与事件回调里，带来两个具体好处：服务端渲染时不会出现「渲染期间顺手发了个请求」这种不确定性；单元测试不需要去 mock 一堆浏览器 API。纯函数还额外买到了可缓存与可重放——memoize、reselect 这类工具能存在，前提就是输入相同必然输出相同。

代价必须讲清楚，不然就是宣传稿。第一是**样板与心智成本**：嵌套更新要写多层展开，reducer 与 action 链有学习曲线，「纯函数」在团队里很容易退化成「到处 spread 但业务逻辑仍是过程式」。第二是**性能**：不可变更新天然是 O(n) 拷贝，`[...arr, item]`、`{...obj, k: v}` 每调一次都新建对象；高频更新场景（拖拽、输入法逐字校验、动画每帧、虚拟列表滚动）下，分配速率和 GC 压力是真实瓶颈，不是理论问题。第三是**调试成本**：值变了但引用没变、或者引用变了但值没变，这两类 bug 在时序里很难定位。第四是**库的限制**：`Object.freeze` 只冻结一层，嵌套对象照样能改；把冻结对象塞进 Vue 3 的 `reactive` 还会让 Proxy 的写入拦截失败，属于典型混用踩坑。

什么时候不该上函数式？我的判据是看**变更频率与状态形状**。状态少、变更可枚举、需要重放/持久化/时间旅行的领域收益最高：编辑器、协同、交易流水、状态机、规则引擎。每帧都在改的连续量领域收益最低：动画进度、拖拽坐标、渲染性能瓶颈上的热路径、Canvas 与 WebGL 的缓冲区、输入框的受控值——这些场景用局部可变状态加命令式更新更直接，用不可变拷贝换来的「可预测」根本没人要。中间地带最容易出错：一个大列表每改一项就整体重建，是把 O(n) 拷贝塞进了本该 O(1) 的地方。

最后一条现实约束是团队：没人愿意维护时，强行上不可变只会得到「一半不可变一半原地改」的混合体，比全过程式更难排查。所以实际落地顺序往往是：先在纯函数与 reducer 这一层建立纪律，再逐步扩大，而不是一开始就把整个状态树冻结。

**面试官追问**
- React 用 `Object.is` 比较 state，如果你的 reducer 里 mutate 了原对象又返回同一个引用，界面会发生什么？该怎么在测试里抓出这类错误？
  - 回答：界面不会更新。状态 setter 拿到的还是同一个引用，与旧值比较结果相同，React 直接跳过重渲染，组件不会重跑。测试里我用两种手段抓：一是把状态对象冻结，mutation 会直接抛错让用例失败；二是断言之后额外检查引用是否变化，把静默的 bug 变成显式的失败。落地时我更倾向于在开发环境开严格模式，冻结 reducer 的输入与输出状态，这条规则我会写进团队的组件规范里，并配一个开发开关，在测试环境直接崩给你看。边界是冻结只冻结一层，嵌套对象里的字段仍然可以改，所以深层 mutation 还需要别的方式来暴露。
- Immer 的 draft 和 Vue 3 的 reactive 分别站在「可变」与「不可变」的哪一边，为什么这两套方案能在同一个生态里共存？
  - 回答：Immer 站在可变那一侧，你写的是原地修改的代码，由它在返回时产出新的对象；Vue 的 reactive 站在另一侧，它不要求数据不可变，而是靠 Proxy 做细粒度的依赖收集，谁读了哪个属性就记录谁。两者回答的是不同的问题：React 需要知道什么时候该重渲染，Vue 需要知道该触发哪些更新。一个面向不可变更新，一个面向精确的响应式追踪，所以能在同一个生态里并存，甚至能互相配合。边界是混用时容易出现心智混乱，同一份数据在一个框架里按不可变改、在另一个里按可变改，团队最好明确一条主线。
- 什么情况下「不可变 + 结构共享」反而比原地修改更慢？给一个具体的量级判断方法。
  - 回答：结构共享虽然只复制变化路径上的节点，但这条路径本身的长度与被更新集合的规模正相关。典型场景是大列表每次改一项就整体重建，拷贝量是列表长度的量级，而原地修改只是常数级。量级判断的方法是看被更新集合的规模：几百条以内的列表做不可变更新通常无感，几万条并且高频更新时，分配速率和垃圾回收压力会明显上升。落地时我按这个尺度决定要不要用不可变，超大列表改用局部可变状态加分片渲染。边界是如果下游用了细粒度的记忆化，结构共享反而能显著减少重渲染，不能只看拷贝成本。

---

### Q01-024. 手写一个 memoize：缓存键怎么设计、什么时候必须失效、内存怎么不炸？

**考察点**：memoize，缓存键设计与序列化陷阱，TTL 与 LRU 失效策略，内存增长，SSR 下的请求级作用域与数据泄漏

**参考答案**

先给结论：memoize 本质是「用一次键构造的代价，换一次函数调用的代价」，只有当三个条件同时成立才划算——相同输入大概率重复出现、计算确实昂贵、结果在有效期内语义不变。三个条件缺一个，缓存就只是「更慢的调用」。

缓存键是手写 memoize 翻车最多的地方。原始值（number/string/boolean/null/undefined）可以直接用；对象、数组、函数就必须序列化，而序列化本身就是一堆坑：`JSON.stringify` 对键的插入顺序敏感，`{a:1,b:2}` 与 `{b:2,a:1}` 会得到不同字符串，缓存直接穿透；`JSON.stringify` 会忽略值为 `undefined` 的属性、函数和 Symbol，`Date` 变成字符串，`Map`/`Set` 变成 `{}`，`BigInt` 直接抛 TypeError，遇到循环引用也抛 TypeError。

```js
function memoize(fn, options = {}) {
  const { keyResolver = (...args) => stableKey(args), max = 500, ttl = Infinity } = options;
  const cache = new Map(); // Map 保持插入序，可直接做 LRU 淘汰

  function stableKey(args) {
    return JSON.stringify(args, (key, value) => {
      if (value instanceof Date) return { __t: 'date', v: value.getTime() };
      if (value instanceof Map) return { __t: 'map', v: [...value.entries()] };
      if (value instanceof Set) return { __t: 'set', v: [...value.values()] };
      if (typeof value === 'bigint') return { __t: 'bigint', v: String(value) };
      if (typeof value === 'function') return { __t: 'fn', v: value.name };
      if (value && typeof value === 'object') {
        // 排序键，保证 {a:1,b:2} 与 {b:2,a:1} 命中同一条目
        return Object.keys(value).sort().reduce((acc, k) => ((acc[k] = value[k]), acc), {});
      }
      return value;
    });
  }

  return function memoized(...args) {
    const key = keyResolver(...args);
    const now = Date.now();
    const hit = cache.get(key);
    if (hit && (hit.expire === Infinity || hit.expire > now)) {
      cache.delete(key);
      cache.set(key, hit);          // 重新插入，标记为最近使用
      return hit.value;
    }
    const value = fn.apply(this, args);
    cache.set(key, { value, expire: now + ttl });
    if (cache.size > max) cache.delete(cache.keys().next().value); // 淘汰最久未使用
    return value;
  };
}
```

要根治对象参数的问题，有三条路：给 memoize 开放 `keyResolver` 让调用方自己定义业务键（类似 reselect 的 inputSelectors，这是最可控的做法）；写一个处理循环引用与特殊类型的自定义序列化器；或者对需要按对象身份缓存的场景用 `WeakMap`。但 `WeakMap` 有个致命限制：它按引用做键，React 每次渲染都新建对象参数，等于永远 miss，缓存形同虚设——这是 memoize 在组件里「看起来没生效」最常见的原因。

失效策略至少有四种，通常要叠加使用：TTL（按时间过期，适合有新鲜度要求的数据）、容量上限加 LRU/FIFO 淘汰（控制内存）、手动 `invalidate`/`clear`/按前缀批量删除（响应用户登出、数据变更）、以及**依赖变化时的失效**——缓存结果是「由某些输入推导出来的」，输入变了结果就必须重算，这要求所有影响结果的输入都进键。

内存增长是默认行为，不做上限的缓存只增不减。量级感受：一条缓存条目连同键字符串大概几十到几百字节；缓存十万条就是几 MB 到几十 MB；长会话型应用（在线编辑器、后台管理系统、长时间挂着的标签页）里能一路涨到几十上百 MB，看起来没泄漏但内存单调上升。更糟的情况是缓存的闭包持有大对象，导致那些对象无法被 GC 回收。排查顺序：先看条目数与命中率计数，再在 DevTools 的 Memory 面板做 Heap snapshot 看 retained size，最后确认有没有把 DOM 节点或大数组塞进了缓存的值。

**SSR 下还有一个更严重的坑：作用域**。模块级缓存（`const cache = new Map()`）在 Node 服务端是**进程全局**的，会跨请求共享。如果缓存内容依赖当前用户——用户 A 的数据被缓存后，用户 B 命中同一个键就拿到了 A 的数据，这是数据泄漏事故；如果缓存的是「含权限判断的结果」，还会直接导致越权。正确做法是把缓存放进请求作用域（每个请求新建一份），或者把用户维度编进缓存键。框架层面 React 服务端组件提供了请求级缓存工具 `cache`（只在单次渲染请求内有效），Next.js 16 的 Cache Components 与 `use cache` 则是跨请求缓存，需要显式的缓存键与失效标签——两者的失效模型完全不同，别混用。React 19.2 的特性列表里新增了 `cacheSignal`，也说明「缓存可失效」正在从应用层技巧变成框架的一等能力。

最后说什么时候不该缓存：参数几乎不重复（命中率低，纯白占内存）；函数本身很便宜（键构造加 Map 查找可能比计算还贵）；结果依赖时间、随机数或网络（除非这些都进了键或被显式失效）；**函数有副作用**——memoize 会把「每次调用执行一次」变成「命中时不执行」，这是行为变更，比性能问题严重得多；需要实时性的数据（行情、库存）要按业务定 TTL，还要考虑后台标签页里定时器被节流导致失效不准。

**面试官追问**
- 你的 memoize 用 `JSON.stringify` 做键，遇到 `Map`、`Date`、循环引用分别会发生什么？各自的修法是什么？
  - 回答：Map 和 Set 会被序列化成空对象，不同的 Map 会得到完全相同的键，缓存直接串味；Date 变成字符串，虽然同一天能对上，但丢掉了时区和精度信息；循环引用会直接抛错，因为序列化遇到自引用就停不下来。修法有两条：一条是写自定义的序列化函数，在 replacer 里把 Map、Set、Date 和大整数都编码成带标记的结构，循环引用用 WeakSet 记录已经走过的对象；另一条更省事，是给 memoize 开放键解析器，让调用方自己给业务对象定义稳定的键，比如直接用主键。边界是自定义序列化仍然绕不开函数引用和类实例的问题，这类对象本就不适合做缓存键。
- 一个模块级缓存被 Node 服务端多个用户共享，最坏会发生什么？你会在架构上怎么避免？
  - 回答：最坏是数据泄漏和越权：用户 A 的数据被缓存后，用户 B 用同样的键命中同一条记录，直接拿到 A 的内容；如果缓存里存的是带权限判断的结果，还会直接放大成越权访问。架构上我的做法是把缓存收进请求作用域，每个请求一份，用请求上下文里的用户标识参与键的构造；或者把用户维度直接编进缓存键，让跨用户命中不可能发生。落地时我在缓存层外面包一层只接受请求上下文的封装，从接口上就不允许传一个裸键进来。边界是有些数据本来就是全局共享的，那就显式声明成共享缓存，并且别把权限判断的结果放进去。
- 缓存命中率很高但服务内存持续上涨，你会按什么顺序排查？分别看哪几个指标？
  - 回答：我按三步走。第一步看条目数与命中率的走势，确认是缓存本身在膨胀还是别的地方吃内存：如果条目数平稳而进程内存还在涨，那就不是缓存的锅。第二步在内存面板做堆快照，看缓存容器的 retained size 和它的引用链，确认没有别的东西把它一直挂着。第三步检查缓存值本身，是不是塞进了 DOM 节点、大数组，或者闭包里捕获了大对象。落地时我给缓存加上条目数、占用字节数、淘汰次数这几个指标并接进监控。边界是淘汰策略本身也会制造内存抖动，所以要连着命中率一起看。

---

### Q01-025. JavaScript 有哪些实现继承的方式？现代前端为什么越来越少用继承？

**考察点**：原型链继承，Object.create，class 与 extends，组合与 mixin，私有字段与 brand check，组合优于继承

**参考答案**

先给结论：JavaScript 里真正的继承机制**只有一个**——原型链，其余全是围绕它的封装。构造函数加 `prototype`、`Object.create`、`class` 的 `extends`、mixin 组合，本质都在操作内部的 `[[Prototype]]` 槽。现代前端更少用继承，是因为继承表达的是「is-a」这种固定关系，而组件复用真正需要的是「把若干能力装配起来」，后者是组合的语义。

四种方式要横向比。**构造函数加 prototype** 是经典写法，坑在 `Child.prototype = new Parent()` 这一行会真的执行父构造函数，父构造里的副作用被提前触发一次，且父构造写死的实例属性被所有子类实例共享污染；正确写法是 `Object.create(Parent.prototype)`，它只建对象不执行父构造。**`Object.create(proto, descriptors)`** 直接指定原型并可用属性描述符批量定义，不产生任何副作用，也支持 `Object.create(null)` 得到无原型对象——它没有 `toString`、`hasOwnProperty`，也不能被隐式转字符串，适合做纯字典（配置表、缓存键空间）；同时要记住 `__proto__` 是历史遗留的访问器属性，和 `Object.getPrototypeOf`/`setPrototypeOf` 操作的虽然是同一个内部槽，但走的是不同路径。

**class** 提供了更严格的语义：类声明有暂时性死区，不能像函数声明那样提前使用；派生构造函数在 `this` 可用之前必须调用 `super()`，否则抛 ReferenceError；`super.method()` 的 `this` 按 home object 静态解析，行为与「拷贝继承」不同；类体天然是严格模式；类方法不可枚举。而 `#私有字段` 是真正的运行时私有——语法强制加上 brand check，接收者不是该类的实例就抛 TypeError，这是 `_underscore` 约定永远做不到的。

```js
function Parent(value) { this.value = value; }
Parent.prototype.describe = function () { return 'Parent(' + this.value + ')'; };

// 1) 经典原型链继承：父构造被真的执行了一次，且 constructor 指向错了
function BadChild(value) { Parent.call(this, value); }
BadChild.prototype = new Parent();

// 2) Object.create：不执行父构造，但要手动修正 constructor
function GoodChild(value) { Parent.call(this, value); }
GoodChild.prototype = Object.create(Parent.prototype, {
  constructor: { value: GoodChild, writable: true, configurable: true },
});

// 3) class extends：super() 之前不能碰 this；#secret 是真正私有
class ClassChild extends Parent {
  #secret = 0;
  constructor(value) {
    super(value);
    this.extra = value * 2;
  }
  describe() { return 'Child(' + this.value + ') ' + super.describe(); }
}
```

**组合与 mixin** 是另一条路：浅拷贝用 `Object.assign`，链式组合用 `class X extends mixin(Base)`。两个坑很实在——`Object.assign` 是浅拷贝，嵌套对象仍是共享引用，改一处会串到别处；多个 mixin 定义同名方法时**后者静默覆盖前者**，没有任何警告，排查成本极高，而混入的来源在调用栈里往往已经看不出来了。另外注意实例字段与原型方法的内存差别：类字段（含箭头函数字段）是每实例一份，箭头函数字段意味着每个实例创建一个闭包函数；原型上的方法所有实例共享。批量创建成千上万个小对象时，这个差别是可测量的。

现代前端为什么转向组合：React 的官方思路就是「组件由组合而来」，Hooks 本身就是复用机制——组件需要什么行为就调用哪个 Hook，而不是继承某个基类；Vue 的 mixin 正是被组合式 API 取代的，理由与上面那条「命名冲突、来源不可追踪」完全一致；Vue 3 的插件体系也是组合思路（给能力、做配置），而不是让使用者去继承框架基类。库与 SDK 场景的结论更硬：给别人的东西加能力，组合的侵入性远小于要求对方继承你的基类——`provide`/`inject`、依赖注入、插件式配置都是这个模式。

JavaScript 的继承当然没有 C++ 那种虚函数表带来的菱形歧义，但问题换了个形式出现：基类一改，所有子类被动跟着变；「is-a」被滥用后层次会僵化（而组合的自由度不受单继承限制）；mixin 链越长，`super` 调用链越深，调试栈越难读。

我的选型判据是一句话：**基类会不会继续由你控制并持续演进？会，可以考虑继承；不会被你控制，或者需要多方能力自由装配，一律用组合。** 公共库、SDK、插件一律组合；业务内部那些契约稳定、确实是 is-a 的领域模型（比如自定义错误类型、框架基类），继承仍然合适。

**面试官追问**
- `Object.create(Parent.prototype)` 和 `new Parent()` 在子类实例上具体差别在哪？什么场景下必须用前者？
  - 回答：用 new Parent 会真正执行父类构造函数，父构造里的副作用被提前触发一次，而且父构造里写死的实例属性会被所有子类实例共享污染；Object.create 只按指定的原型建一个对象，完全不执行父构造。建立继承关系时必须用它，经典的直接赋值子类的 prototype 为父类实例的写法才会踩这两个坑。落地时我统一用 Object.create 加描述符来建原型关系，顺便把 constructor 指针修正回去，所以写继承时第一步就是检查父构造干了什么。边界是要显式调用父构造时仍得在子类构造里写一次，Object.create 不会替你调用。
- class 的 `#private` 字段和 `_underscore` 约定在运行时行为上差在哪？brand check 抛的是哪一类错误？
  - 回答：私有字段是运行时真正的私有，访问时引擎会做品牌检查，校验接收者是不是由这个类构造出来的实例，接收者不对就抛 TypeError；下划线约定只是普通属性，外部可以随便读和写，没有任何运行时保护，而且私有字段不能被枚举，调试时更不容易被误改，这是它比约定强的地方。落地时我用私有字段来锁住不该被改动的内部状态，只对外暴露必要的方法。边界是品牌检查只在实例上成立，代理包装的对象因为缺少品牌会报错，所以对私有字段所在的对象做代理时要小心。
- 你有 mixin 链 A、B、C 都定义了 `render`，怎么让冲突在开发期暴露而不是静默覆盖？
  - 回答：三个办法按可靠度排。第一，在最终类里显式声明一个 render 覆盖链上的实现，并在里面逐个断言每个 mixin 的行为都生效，谁被覆盖掉了断言就会失败。第二，给所有 mixin 声明统一的签名，签名不一致时类型系统会直接报错，把冲突交给编译器拦。第三，给 mixin 的方法加不同的名字，让冲突根本不会发生。落地时我会至少把这条纳入评审检查项，因为 mixin 冲突在调用栈里往往已经看不出来源。边界是类型系统只能拦住签名不兼容的情况，两个方法签名相同但语义不同，编译器是无能为力的。

---

### Q01-026. 作用域链是怎么建立的？它和执行上下文、闭包、暂时性死区分别是什么关系？

**考察点**：词法作用域与动态作用域，作用域链与 [[Scope]]，全局对象属性与全局声明环境记录，块级作用域，暂时性死区，with 与严格模式

**参考答案**

先给结论：作用域链是**函数或块被创建时冻结下来的一条「变量查找路径」**，查找时由内向外逐层走，命中即停。它在**定义时**确定，不是在调用时确定——所以 JavaScript 是词法作用域（静态作用域），不是动态作用域。闭包只是「这条链在函数返回后仍然活着」的另一种说法：闭包是作用域链被保留的结果，不是另一套机制。

机制上分三块。第一，函数对象创建时带一份内部槽 `[[Scope]]`，指向它定义位置的词法环境（环境记录链）；调用时创建执行上下文，里面有 `this` 绑定、变量环境与调用栈信息；查找变量时沿 `[[Scope]]` 链向外走。动态作用域只在两种机制里近似出现：`with` 语句把对象的属性插进查找链，直接 `eval` 把 eval 的变量环境插进链。`with` 在严格模式与 ES 模块代码里都是语法错误（模块天然是严格模式），而且它让变量名解析结果依赖运行时对象属性，引擎很难再对这段代码做静态作用域分析，通常会退到更慢的执行路径；`with` 块内也不允许 `let`/`const` 声明。

第二块是最容易被追问的分叉：**全局对象属性 vs 全局声明环境记录**。顶层 `var x = 1` 会在全局对象上创建属性（`window.x === 1`，且该属性不可配置）；顶层 `function f(){}` 同样如此。而顶层 `let`/`const`/`class` 只在全局声明环境记录里创建绑定，**不会**挂到 `window` 上——`window.x === undefined`，全局标识符 `x` 却照样能访问。推论一：顶层 `for (var i of list)` 循环完 `i` 会残留在 `window` 上（经典污染坑），`let` 不会。推论二：顶层先 `let x` 再 `var x` 会直接抛 SyntaxError（同一全局声明环境记录里重复声明），而两次 `var` 是允许的。跨环境引用全局对象用 `globalThis`（浏览器里等于 `window`，Worker 里等于 `self`，Node 里等于 `global`），比硬编码 `window` 更稳。

```js
var viaVar = 1;   // window.viaVar === 1（全局对象属性，不可配置）
let viaLet = 2;   // window.viaLet === undefined（全局声明记录里的绑定）

function scopeDemo() {
  if (true) {
    var inFunctionScope = 1;  // 函数作用域
    let inBlockScope = 2;     // 块作用域
  }
  return [typeof inFunctionScope, typeof inBlockScope]; // ['number', 'undefined']
}

console.log(typeof undeclaredName); // 'undefined'，完全未声明不报错
console.log(typeof probe);          // ReferenceError：probe 还在暂时性死区
let probe = 1;
```

第三块是块级作用域与暂时性死区。`var` 是**函数作用域**（函数体最外层），`let`/`const`/`class` 是**块作用域**。一个真实陷阱：函数声明写在块里，严格模式下是块级绑定，非严格模式下浏览器还保留 Annex B 的兼容行为（把块内函数声明也挂到函数作用域），同一段代码在严格与非严格下行为不同——写库时这是能让人抓狂的问题。暂时性死区的语义要记准：`let`/`const`/`class` 的绑定在进入块时就被创建，但处于「未初始化」状态，访问抛 **ReferenceError**，不是返回 `undefined`；`var` 则先创建、值为 `undefined`，所以提前访问不报错。而 `typeof` 对完全未声明的标识符返回 `'undefined'`，对处于暂时性死区的标识符仍然抛 ReferenceError——这个差异是判断「某个标识符到底属于哪个作用域」的实用工具。

三者的关系用三句话收住：执行上下文是「一次调用」的运行时快照（`this`、局部变量、调用栈）；作用域链是「创建时」确定的环境链，属于函数对象而不属于某次调用；闭包 = 函数 + 它捕获的那条链，链被延长到调用结束之后。

工程判据也清楚：库代码一律用 ES 模块（天然严格、顶层不污染全局），不要往 `window` 挂东西；需要「私有」就用闭包或 `#` 私有字段，而不是靠命名约定；JS 没有真正的动态作用域，`with` 是唯一近似却被禁，真需要「运行时决定上下文」的语义，就显式把上下文对象作为参数传下去——这也正是 React context 和依赖注入在做的事。`eval` 里，直接调用在当前作用域执行，间接调用在全局作用域执行，几乎总是应该换成 `JSON.parse` 或显式解析。

**面试官追问**
- 顶层 `let x = 1` 和 `var x = 1` 在 `window` 上分别表现为什么？`delete window.x` 的结果有什么差别？
  - 回答：var 会在全局对象上创建一个不可配置的属性，delete 返回 false；let 和 const 只在全局声明环境记录里建立绑定，window 上取到的是 undefined，但这个绑定本身不能通过 delete 移除，删除同样不会成功。落地时我判断某个名字是不是全局污染的，就看它有没有出现在 window 上，这个差别用一条命令就能验证：在控制台敲一个顶层用 let 声明的名字，再敲 window 上同一个名字对照，所以库代码永远不该依赖全局对象上的变量。边界是模块代码的顶层根本不会挂到全局对象上，因为模块有自己的作用域，所以这条差别只在传统脚本里才会显现。
- `typeof` 一个未声明的变量不报错，但 `typeof` 一个处于暂时性死区的变量会抛错，为什么？这个特性能用来做什么？
  - 回答：因为 typeof 只对完全没有声明过的标识符豁免；暂时性死区里的绑定在进入块时就已经被创建，只是处于未初始化状态，访问它属于非法引用，豁免不适用。这个差异可以拿来判断某个标识符到底是压根没声明，还是声明了但代码执行到这里还没走到，这在排查名字拼写错误和作用域问题的时候很有用。落地时我在工具函数里判断变量是否存在时会显式区分这两种情况。边界是这条规则只对词法绑定成立，对象上的属性读取不会进入暂时性死区。
- 除了严格模式和技术债之外，`with` 对引擎优化有什么具体影响？
  - 回答：它让变量名解析的结果依赖运行时的对象属性，引擎无法静态确定一个标识符到底指向作用域链上的哪一层，只能放弃对这段代码做静态的作用域分析，退到更慢的执行路径。它还会禁止在块内声明 let 和 const，并让代码的语义随传入对象变化。落地时我完全不用 with，需要把运行时决定的对象带进作用域时，就显式把它作为参数传下去，我一般直接用别名或者显式传参来替代它。边界是这只是历史遗留的语法，现代代码里基本不会遇到，了解它主要是为了看懂老代码。

---

### Q01-027. BOM 提供了哪些对象？在真实业务里怎么用？跨域与安全边界在哪？

**考察点**：window，location，history，navigator，screen，localStorage，postMessage 与 origin 校验，noopener 与存储安全边界

**参考答案**

先给结论：BOM 不是「一堆能用的 API」，而是**浏览器把运行环境暴露成 JS 对象**的一层封装。它同时是能力入口（剪贴板、分享、地理位置、定时器、滚动）和**跨信任边界的主要攻击面**（跨窗口通信、存储、导航）。面试里答这题只列 API 一定丢分，每一类对象都要带一句「典型用途 + 一个安全边界」。

**window** 是全局对象（等于 `globalThis`）。典型用途：`window.self`/`top`/`parent` 区分当前窗口、顶层窗口与父框架；`window.innerWidth`/`innerHeight` 是视口尺寸（别用 `screen.width`）；`window.scrollX`/`scrollY` 是滚动偏移；`devicePixelRatio` 挂在 `window` 上；`matchMedia` 监听媒体查询，用来替代 resize 轮询；`window.open` 打开新窗口。

**location** 有「读 URL」和「导航」两套语义。读：`href`/`origin`/`protocol`/`host`/`hostname`/`port`/`pathname`/`search`/`hash`。导航：`location.href = url` 会产生历史记录，`location.assign(url)` 同样，`location.replace(url)` **不产生**历史记录（适合「重定向后不让用户退回来」），`location.reload()` 重载。想改 URL 又不刷新页面，用的是 `history.pushState`，不是 `location`。

**history** 的坑最多，值得背下来。`history.length`、`back()`、`forward()`、`go(n)` 是基础；`pushState(state, title, url)` 与 `replaceState` 改 URL 不刷新，是 SPA 路由的基石。第一，`pushState` **不会**触发 `popstate`，只有前进后退才触发，所以路由实现必须在 push 之后自己同步一次渲染，漏了就会「点了没反应」；第二，`pushState` 的 URL 必须与当前同源，否则抛 SecurityError，且只能改路径与查询串；第三，`state` 必须能被结构化克隆（不能放 DOM 节点、函数），浏览器对它的体积也有上限。

```js
// 跨窗口通信：发送指定精确 origin，接收同时校验 origin 与 source
const iframe = document.querySelector('iframe');
iframe.contentWindow.postMessage({ type: 'ping' }, 'https://app.example.com');

window.addEventListener('message', (event) => {
  if (event.origin !== 'https://trusted.example.com') return; // 必须精确比较，不要用 includes
  if (event.source !== iframe.contentWindow) return;         // 防止别的窗口冒充
  if (event.data?.type === 'ping') {
    event.source.postMessage({ type: 'pong' }, event.origin);
  }
});
```

**navigator** 的实用面很宽：`navigator.userAgent` 用于 UA 嗅探已经不可靠，现代做法是用 UA Client Hints 提供的 `navigator.userAgentData` 做特性分级；`navigator.onLine` 只反映网络接口状态，不等于「真能访问外网」；`navigator.clipboard` 需要安全上下文（HTTPS）加权限再加用户手势；`navigator.share` 是移动端原生分享；`navigator.geolocation` 需要 HTTPS 与授权，耗电且涉及隐私；`navigator.permissions.query` 做权限状态查询；`navigator.sendBeacon` 在页面卸载时上报埋点，比 `fetch` 配合 `keepalive` 更可靠；`navigator.hardwareConcurrency` 与 `navigator.deviceMemory` 只能当粗略档位参考，不能当精确值。

**screen** 是最容易用错的一组。`screen.width`/`height` 是**显示器**物理尺寸，`availWidth`/`availHeight` 减去了任务栏等占位；`screen.colorDepth` 是色彩深度。响应式布局必须基于**视口**（`window.innerWidth` 或 `document.documentElement.clientWidth`），不是 `screen.width`——多显示器下 `screen.width` 指的是主屏，拖到副屏会出现布局跳变；移动端还要考虑 `visualViewport`，地址栏收起时 `window.innerHeight` 并不等于实际可视高度。

**localStorage 与 sessionStorage** 按**源（origin）**隔离，只存字符串（对象要自己 `JSON.stringify`），常见配额约 5MB（各浏览器略有差异），而且是**同步 API**，读写都发生在主线程，几百 KB 的数据就能造成可感知的卡顿。`sessionStorage` 按标签页隔离。`storage` 事件只在**其他**同源标签页触发，本页改完不会收到自己触发的事件。隐私模式或用户禁用 cookie 的环境下写入可能直接抛异常，不 try/catch 兜底就会连带崩掉整条业务流程。

安全边界是本题的分水岭。同源策略下跨源 iframe 的 DOM 读不到，但**引用本身拿得到**，所以能 `postMessage` 通信——规则是发送时必须给精确的 `targetOrigin`，绝不能用 `'*'` 承载敏感数据；接收时必须校验 `event.origin`（精确比较，`includes` 会被 `https://evil.com.trust.example` 这类构造绕过），必要时还要校验 `event.source`。反向标签劫持方面，用 `window.open` 打开的页面能拿到 `window.opener` 并改写它的地址，现代做法是 `target="_blank"` 配 `rel="noopener"`。存储边界上，`localStorage` 不可跨源共享，同源任意页面都能读，所以 XSS 一旦发生，存里面的 token 等于泄露；需要服务端读到的凭证应当放在带 `HttpOnly` 属性的 Cookie 里（JS 读不到），`SameSite` 与 `Secure` 也要设。

选型判据：路由改 URL 不刷新用 `history.pushState` 配手动处理 `popstate`；页面卸载时的埋点用 `navigator.sendBeacon`，不要用同步 XHR；复制用 `navigator.clipboard.writeText` 并准备降级；持久化只放可重建、非敏感的数据（草稿、偏好），关键数据走服务端。

**面试官追问**
- `history.pushState` 之后 `popstate` 会触发吗？SPA 路由要怎么处理才不会漏渲染？
  - 回答：不会触发。pushState 只改地址栏和历史记录里的状态对象，popstate 只在前进后退时才会触发。如果路由实现只在监听 popstate 的地方渲染，那用户点链接跳转就会点了没反应。正确做法是把渲染逻辑抽成一个统一的更新函数，既挂在 popstate 的回调里，也在每次 pushState 之后主动调用一次，让地址栏变化和界面渲染永远同步。落地时我还会在启动时读取当前地址做一次初始渲染，这个坑我一般靠把路由更新集中到一个函数来避免。边界是 pushState 的目标地址必须同源，否则会抛安全错误，而且它只能改路径和查询串，不能改协议和域名。
- 用 `postMessage` 和 iframe 通信时，`targetOrigin` 与 `event.origin` 分别防住了什么？只校验其中一个行不行？
  - 回答：targetOrigin 约束这条消息能被送往哪个源，防止敏感内容被投递到不该拿到的窗口；event.origin 校验收到的消息来自哪个源，防止别的窗口伪造消息注入。两个都要有，缺一个就留了缺口：只给 targetOrigin 不校验来源，收到方无法判断这条消息是不是伪造的；只校验来源而不限制投递目标，消息本身就可能在传输途中泄露。落地时接收端必须精确比较 origin 而不是用包含匹配，那会被构造出来的相似域名绕过；同时还要校验事件来源窗口是不是自己打开的那个。边界是同源页面之间通信其实用 postMessage 是多余的，直接调用函数更简单。
- `localStorage` 在隐私模式下为什么可能抛异常？你会怎么封装这层存储？
  - 回答：隐私模式或者用户禁用 cookie 的环境下，浏览器可能直接拒绝写入并抛异常，而且配额超限、存储被清理的情况下也可能报错。封装时我做四件事：用 try 和 catch 包住所有读写；写入前预估数据量，避免几百 KB 的同步写造成主线程卡顿；提供一份内存实现的降级方案，让功能在存储不可用时仍然可用；把解析失败也兜住，因为旧版本写进去的脏数据会让解析直接抛错，所以封装层一定要把读和写都包起来，不能只包写。边界是这层存储是同步的，放大块数据一定要走 IndexedDB。

---

### Q01-028. 判断一个元素是否进入可视区域，你该选哪种方案？

**考察点**：getBoundingClientRect，IntersectionObserver，root/rootMargin/threshold，requestAnimationFrame 节流，布局抖动与曝光埋点

**参考答案**

先给结论：**默认答案是 `IntersectionObserver`**。它的定位就是「异步、批量、由浏览器在布局阶段统一计算」的可见性观察 API，既不用你在滚动事件里自己算几何，也避开了「scroll 回调里强制同步布局」这个经典性能陷阱。`getBoundingClientRect` 依然必要，但它的正确用途是**一次性精确测量**——拖拽、碰撞检测、吸附、精确坐标计算，而不是持续观察可见性。

方案 A 是 scroll/resize 监听加 `getBoundingClientRect()`：每次滚动回调里取 `rect.top`/`rect.bottom` 与视口高度比较。它看起来简单，坑在于：读取 `getBoundingClientRect()` 会**强制浏览器同步计算样式与布局**，如果此前刚写过 DOM，就会发生 layout thrashing（一写一读反复重排）；还要注意它返回的是**相对视口**的矩形，要拿到文档坐标得加 `window.scrollX`/`scrollY`；移动端地址栏收放会让 `window.innerHeight` 变化，`resize` 事件的触发时机又不一致。量级感受：几百个元素时每帧可能触发多次布局，长列表滚动会肉眼可见地掉帧，而且这是**随 DOM 规模线性增长**的成本。

方案 B 是 `IntersectionObserver`。`new IntersectionObserver(callback, { root, rootMargin, threshold })`，回调**异步**触发，浏览器会把同一批观察目标的变化合并成一次回调，一次拿到多条 `IntersectionObserverEntry`：`isIntersecting`（是否相交）、`intersectionRatio`（相交面积占目标面积的比例）、`boundingClientRect`（目标矩形）、`intersectionRect`（相交部分矩形）、`rootBounds`（根的矩形）、`time`（时间戳）。几何计算由浏览器在布局阶段统一完成并在合成层之外批量派发，回调里通常不触发额外的同步布局。

```js
const targets = new WeakMap();
const observer = new IntersectionObserver(
  (entries) => {
    for (const entry of entries) {
      const meta = targets.get(entry.target);
      if (entry.isIntersecting) meta.onEnter?.(entry.intersectionRatio);
      else meta.onLeave?.();
    }
  },
  { root: null, rootMargin: '200px 0px', threshold: [0, 0.5, 1] }
);

const el = document.querySelector('#lazy-img');
targets.set(el, { onEnter: () => { el.src = el.dataset.src; } });
observer.observe(el);
// 组件卸载时必须清理，否则闭包持有 DOM 引用造成内存泄漏
// observer.unobserve(el); observer.disconnect();
```

三个选项怎么用是重点。`root` 默认为 `null` 表示视口；也可以指定某个祖先元素，表示「在这个滚动容器内可见」，但它必须是目标的祖先，否则会被忽略退回视口。`rootMargin` 相当于给根的矩形加外边距，**正值扩大、负值收缩**：`rootMargin: '200px'` 的典型用途是图片预取与懒加载，元素接近视口 200px 就开始加载，等到真正滚进去才加载会让用户看到一片空白。`threshold` 是数字或数组，表示相交比例的阈值线：`0` 表示「哪怕 1 像素相交也算」，`1` 表示完全可见才触发，数组形式 `[0, 0.5, 1]` 表示跨过任意一条线都回调——做「露出 50% 才算曝光」就要用数组。

有三个坑必须提。第一，`observe()` 之后浏览器会**异步回调一次初始状态**，所以代码必须能处理「第一次回调就是不相交」，很多懒加载库就漏了这一步导致首屏图片不加载。第二，`isIntersecting` 和 `intersectionRatio` 回答的是两个问题：`isIntersecting` 是「有没有相交」，`intersectionRatio` 是「露出的面积占比」；目标本身尺寸极小时这个比例没有可比性，要判断露了多少得结合绝对面积。第三，`IntersectionObserver` 只反映与根的**裁剪相交**，它不告诉你元素**被什么挡住了**——要判断遮挡得用 `document.elementFromPoint`；而 `display:none` 的元素根本没有盒子，永远不会相交，所以懒加载前要确保元素有尺寸。

方案 C 是 scroll 监听加 `requestAnimationFrame` 节流加几何量缓存：把测量合并到下一帧执行，避免一帧内多次布局，再用 `ResizeObserver` 观察尺寸变化、缓存矩形，只在尺寸或滚动时重算。它适合需要**连续位置数据**的场景（视差、吸附、拖拽跟随），因为 `IntersectionObserver` 只给「相交与否」，不给你精确滚动位置。

```js
let rafId = 0;
function onScroll() {
  if (rafId) return;
  rafId = requestAnimationFrame(() => {
    rafId = 0;
    const rect = el.getBoundingClientRect();
    const visible = rect.bottom > 0 && rect.top < window.innerHeight;
    if (visible) {
      el.src = el.dataset.src;
      window.removeEventListener('scroll', onScroll);
    }
  });
}
window.addEventListener('scroll', onScroll, { passive: true });
```

选型判据：需要「进入/离开」布尔信号或曝光比例，用 `IntersectionObserver`；需要「此刻元素距视口顶部多少像素」这类精确位置，用 `getBoundingClientRect`；需要判断遮挡，用 `elementFromPoint`；极端情况下才用 scroll 加 rAF 节流兜底，且绝不要在 scroll 回调里直接读写布局。工程上元素上千时，用**一个** observer 观察多个目标，用 `WeakMap` 把 `entry.target` 映射回业务数据，不要给每个元素建一个 observer。曝光埋点还要额外去重——元素来回滚动会反复相交，通常配一个「已上报」集合，或按业务阈值只记一次。SSR 环境下要在组件里判断有没有 DOM 再初始化。

**面试官追问**
- 判断「元素露头」时你为什么用 `isIntersecting` 而不是 `intersectionRatio > 0`？两种写法在什么情况下结果不同？
  - 回答：因为两者回答的问题不同。isIntersecting 直接回答有没有相交，完全不受目标元素尺寸的影响；intersectionRatio 是相交面积占目标面积的比例，目标本身极小时这个比例没有可比性，甚至会出现已经相交但比例算出来不可用的情况，这一点在只有几个像素的小图标上尤其容易踩。落地时判断露头与否我一律用 isIntersecting，只有在需要按露出比例做动画或者曝光打点时才看 ratio，并且会配合绝对面积一起判断。边界是相交不等于可见，元素可能被别的元素挡住，而观察器不告诉你遮挡情况。
- `rootMargin: '200px'` 用来解决什么问题？和 `threshold` 搭配使用时要注意什么？
  - 回答：它给根的矩形加上外边距，相当于把可视区域向外扩张，让元素还没滚进视口就开始触发回调，解决的是懒加载图片要等完全滚进去才加载、首屏出现一片空白的问题。配合 threshold 时要注意，threshold 传数组时每条线都会触发一次回调，元素来回滚动会在多条线之间反复穿越，回调次数比预期多，否则同一次曝光会被记成好多次。落地时我在曝光埋点里自己去重，记录已经上报过的目标，不再重复上报。边界是扩张距离不能设太大，否则一次性会拉起太多请求，反而浪费带宽。
- 懒加载图片在首屏 `observe()` 之后一直没加载，你会按什么顺序排查？
  - 回答：我按四步走。第一步确认元素有没有盒子，没有尺寸的元素永远不可能相交，而隐藏样式的元素根本没有盒子。第二步确认观察器的根是不是目标的祖先，如果根不是目标的祖先，这个观察会被忽略并退回视口，行为和预期不一样。第三步确认回调是不是只处理了相交的情况，浏览器在注册之后会异步回调一次初始状态，如果第一次回调是不相交就被忽略了，图片就再也不会加载。第四步确认真正赋给图片地址的属性有没有设置，以及设置之前源地址是不是已经有值。边界是这类问题在小图上很难复现，要拿真实长列表验证。

---

> 本章部分题干参考自 [febobo/web-interview](https://github.com/febobo/web-interview)（JS每日一题 社群维护的前端面试题库，其声明允许注明出处后转载）；答案、追问与取舍分析为本库原创重写。

---

