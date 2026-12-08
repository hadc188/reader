# 书源调试（MCP）

把「阅读」的书源调试能力，通过 [MCP（Model Context Protocol）](https://modelcontextprotocol.io) 暴露给 AI 客户端：让 Claude、Cursor 之类的工具直接跑一条书源链路，看到真实的请求地址、状态码、原始响应和解析结果，而不是靠猜。

**四个只读 + 一个写。** 写只有一个动作：替换整份书源规则，而且必须显式确认。

## 为什么做在应用里

书源不是静态配置，它的结果只有本进程算得准：

- `js:` 规则跑在本地 rquickjs 上，还能调用 `java.*` 那套 API；
- 请求头规则、Cookie 登录态、WebView 登录、编码探测、系统代理都参与最终响应；
- 同样的 JSON，在别处"跑通"、导入这里解析为空是常态。

所以这里**不复制规则引擎**，只做协议适配 —— 与 Web 访问（`src/server/`）同一套思路，复用 `BookService` / `BookSourceService` 的现成方法。

## 快速开始

1. 桌面端打开「设置 → 应用 → 书源调试（MCP）」；
2. 打开「启用 MCP 服务」，默认端口 `1123`；
3. 卡片上会显示端点地址，点「复制」即可贴进客户端配置。

服务只监听 `127.0.0.1`，也没有「允许局域网访问」开关 —— 调试接口会把原始响应正文交给客户端，没有理由让它离开本机。

### 客户端配置

Cursor（`~/.cursor/mcp.json`）：

```json
{
  "mcpServers": {
    "reader": { "url": "http://127.0.0.1:1123/mcp" }
  }
}
```

Claude Code：

```bash
claude mcp add --transport http reader http://127.0.0.1:1123/mcp
```

只支持 stdio 的客户端需要一层转发（例如 `mcp-remote`），本仓库不提供。

## 工具

| 工具 | 作用 | 访问网络 | 写库 |
|---|---|---|---|
| `list_book_sources` | 列出已安装书源，可按名称/地址过滤 | 否 | 否 |
| `get_book_source` | 读出某个源的完整规则 JSON | 否 | 否 |
| `debug_source_step` | 跑一条链路，返回请求与解析的完整轨迹 | 是 | 否 |
| `test_book_source` | 搜索 + 发现页的完整可用性检测 | 是 | 否 |
| `save_book_source` | 写回改完的整份规则（两段式） | 否 | 是 |

### `get_book_source`

| 参数 | 说明 |
|---|---|
| `bookSourceUrl` | 已安装书源的地址（必填） |
| `omit` | 要省略的字段名，例如 `["jsLib"]`；脚本太长占上下文时用 |

返回 `bookSource` 就是库里那条规则的全部字段，可以直接改几处再交给 `save_book_source`。省略过的字段回写时要原样补回，否则等于把它们删了。

### `save_book_source`

| 参数 | 说明 |
|---|---|
| `bookSource` | 完整的书源 JSON（必填），必须带 `bookSourceUrl`——它是定位与覆盖的键 |
| `confirm` | 不传/false = 只预演；true = 真正写库 |
| `allowCreate` | 库里没有这个 URL 时是否允许新建，默认 `false` |

两段式的用意是把"改了什么"摊开给人核对：第一次调用只回 `diff`（字段级，`before`/`after`，长脚本会截断并标注总字符数），`applied` 为 `false`；同一份 JSON 加 `confirm: true` 再调一次才落库。

`diff` 会跳过 `lastUpdateTime` / `respondTime` 这类运行期统计量——它们每次保存都可能变，列出来只会盖住真正的改动。

### `debug_source_step`

| 参数 | 说明 |
|---|---|
| `bookSourceUrl` | 已安装书源的地址；与 `bookSource` 二选一 |
| `bookSource` | 完整书源 JSON，用来调试**还没导入**的源；与 `bookSourceUrl` 二选一 |
| `step` | `search` / `bookInfo` / `toc` / `content` |
| `keyword` | `step=search` 的关键词，缺省用书源自带的 `checkKeyWord` |
| `bookUrl` | `step=bookInfo` / `toc` 的页面地址 |
| `chapterUrl` | `step=content` 的章节地址 |

返回值里的 `trace` 就是书源编辑器里那个调试面板的数据：

- `requestUrl` / `status`：实际请求到哪、HTTP 码是多少；
- `body`：原始响应（超过 50 KB 会截断）；
- `result`：按规则解析出来的内容；
- `warnings`：反爬特征（202 验证壳、验证码、移动站跳转、网关拦截等）；
- `hint`：仅在结果明显不对时给一句"下一步看哪里"，正常时不出现。

典型顺序：`search` 拿到 `bookUrl` → `bookInfo` → `toc` 拿到 `chapterUrl` → `content`。

## 用 curl 自查

```bash
curl -s http://127.0.0.1:1123/mcp \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

`isError: true` 表示工具本身失败（参数不对、书源没找到、站点抓取失败），错误原因在 `content[0].text` 里。

## 安全边界

**没有鉴权**，和 Web 访问一致 —— 它是「开关 + 端口」，不做账号体系。这里不加 token 的理由是：本机上能连这个端口的进程，本来就能直接读同一个 `data/` 目录，token 挡不住真实威胁，只会给客户端配置多加一步（还容易复制时带空格）。

所以边界只有一个，也必须守住：**只监听 `127.0.0.1`**，没有局域网开关，也不接受把这个端口转发出去的用法。

## 边界与代价

- **写只有一条路，且是两段式**：`save_book_source` 不传 `confirm` 时只回 diff、不落库；新建还要额外传 `allowCreate`。没有删除、没有批量导入——那些动作在书源管理界面里做更合适，也不该由一次"修这条源"的调用顺手完成。
- **只听回环**：没有局域网开关，也不打算加。
- **无状态**：不签发 `Mcp-Session-Id`，不支持 SSE 推送与批量请求。五个工具都是"查一次/改一次就走"，不需要会话。
- **能力边界**：客户端可以提交任意书源 JSON 让本进程抓取网页，效果等同于"执行一次别人写的书源"。请只连接自己信任的客户端，不要把这个端口转发出去。
- 不提供书源合集、书籍内容，也不绕过验证码、付费墙、Cloudflare 等访问控制。

## 排错

| 现象 | 原因 |
|---|---|
| 客户端连不上 | 开关没开，或端口和卡片上的不一致 |
| 启动失败：端口被占用 | `1123` 被别的程序占了，换个端口 |
| `tools/list` 正常，`tools/call` 报"未知工具" | 客户端缓存的工具清单过期，重连一次 |
| 搜索解析为空但浏览器能打开 | 先看 `warnings`；没有告警再查 `ruleSearch`，别急着判定书源失效 |
