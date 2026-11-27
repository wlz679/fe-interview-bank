# 第 undefined 章 网络协议与 HTTP · 选题清单

> 本章共 20 题，题号 Q14-001 ~ Qundefined-020。
> 以对方 http/ 目录 14 题为底座，补齐 HTTP/2、HTTP/3、QUIC、TLS 握手、缓存协商、CORS 细节。
> 格式与规则见 `docs/superpowers/specs/_expansion-contract.md`（它是 `_writer-brief.md` 的增量）。

## 题目清单（必须全部覆盖，顺序可微调）

1. HTTP/1.0、1.1、2、3 的主要区别是什么？
2. 地址栏输入 URL 敲回车后发生了什么？
3. CDN 是什么？它的实现原理和调度策略有哪些？
4. DNS 是什么？完整的查询过程是怎样的？
5. GET 和 POST 的区别是什么？语义上该由方法还是由 Content-Type 决定？
6. TCP 为什么需要三次握手和四次挥手？TIME_WAIT 为什么存在？
7. HTTP 常见请求头有哪些？各自作用是什么？哪些是浏览器禁止自定义的？
8. HTTPS 为什么更安全？TLS 握手过程是怎样的？
9. HTTP 和 HTTPS 的区别？混合内容（mixed content）为什么危险？
10. OSI 七层模型是什么？TCP/IP 模型有几层？两者怎么对应？
11. HTTP 常见状态码有哪些？301/302/307/308、304、401/403、429 分别怎么用？
12. TCP/IP 协议栈是什么？各层负责什么？
13. UDP 和 TCP 的区别？各自适用什么场景？QUIC 为什么不用 TCP？
14. WebSocket 的原理是什么？握手过程、帧格式、心跳与重连怎么设计？
15. HTTP 缓存怎么工作？强缓存与协商缓存的优先级？Cache-Control 各指令含义？
16. ETag 与 Last-Modified 有什么区别？304 响应里发生了什么？
17. 跨域是什么？CORS 的预检请求在什么情况下触发？
18. Cookie 的属性有哪些？SameSite 三个取值分别对应什么场景？
19. HTTP/2 的多路复用解决了什么问题？它带来的新问题是什么？
20. HTTP/3 改了什么？QUIC 的关键设计有哪些？