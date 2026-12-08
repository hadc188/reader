//! MCP 工具定义与实现。五个工具: 四个只读 + 一个写, 全部直接调用
//! `BookService` / `BookSourceService` 的现成方法, 这里不做"顺手修一下"的解析。
//!
//! - `list_book_sources`  → 找到要调试的 `bookSourceUrl`
//! - `get_book_source`    → 读出某个源的完整规则(改之前先拿原文)
//! - `debug_source_step`  → 单链路试跑, 返回请求地址、状态码、原始响应、解析结果
//! - `test_book_source`   → 搜索 + 发现页的完整可用性检测(不改分组)
//! - `save_book_source`   → 写回整份规则: 先预演字段级 diff, 显式确认才落库
//!
//! 写只有一个动作且必须两段式: 保存等于允许注入 `js:` 脚本, 预演先把改了什么摊开。

use serde_json::{json, Value};

use crate::api::AppState;
use crate::model::book_source::{book_source_from_value, BookSource};
use crate::service::book_service::DebugTrace;

/// 工具执行失败。与 JSON-RPC 层的错误分开: 这类错误按 MCP 规范放进
/// `result.isError = true`, 而不是 `error` 字段 —— 客户端会把后者当成协议故障。
#[derive(Debug)]
pub struct ToolError {
    pub message: String,
}

impl ToolError {
    fn bad(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
        }
    }
}

/// 已注册的工具名(设置页会展示这份列表)。
pub fn names() -> Vec<&'static str> {
    vec![
        "list_book_sources",
        "get_book_source",
        "debug_source_step",
        "test_book_source",
        "save_book_source",
    ]
}

/// `tools/list` 的返回值。
pub fn definitions() -> Value {
    json!([
        {
            "name": "list_book_sources",
            "description": "列出「阅读」里已安装的书源, 可按名称或地址过滤。只读, 不访问网络。先用它拿到 bookSourceUrl, 再调用调试工具。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "query": {
                        "type": "string",
                        "description": "按书源名称或 bookSourceUrl 做不区分大小写的子串过滤"
                    },
                    "limit": {
                        "type": "integer",
                        "minimum": 1,
                        "maximum": 500,
                        "description": "最多返回多少条, 默认 100"
                    }
                },
                "additionalProperties": false
            }
        },
        {
            "name": "get_book_source",
            "description": "读出某个已安装书源的完整规则 JSON(searchUrl、ruleSearch/ruleToc/ruleContent、header、jsLib 等全部字段)。改规则之前先用它拿原文, 再把改好的整份传给 save_book_source。只读, 不访问网络。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "bookSourceUrl": {
                        "type": "string",
                        "description": "已安装书源的 bookSourceUrl"
                    },
                    "omit": {
                        "type": "array",
                        "items": {"type": "string"},
                        "description": "要省略的字段名, 例如 jsLib / bookSourceComment。脚本太长占上下文时用, 省略的字段在回写时要原样补回"
                    }
                },
                "required": ["bookSourceUrl"],
                "additionalProperties": false
            }
        },
        {
            "name": "debug_source_step",
            "description": "按书源规则执行一条链路并返回真实运行结果(实际请求地址、HTTP 状态、原始响应正文、解析结果、反爬告警)。书源可以用已安装的 bookSourceUrl 指定, 也可以直接传 bookSource JSON(尚未导入的源)。只读: 不保存、不改库。建议按 search → bookInfo → toc → content 顺序排查。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "bookSourceUrl": {
                        "type": "string",
                        "description": "已安装书源的 bookSourceUrl。与 bookSource 二选一"
                    },
                    "bookSource": {
                        "type": "object",
                        "description": "完整书源 JSON, 用于调试还没导入的源。与 bookSourceUrl 二选一"
                    },
                    "step": {
                        "type": "string",
                        "enum": ["search", "bookInfo", "toc", "content"],
                        "description": "search=搜索列表, bookInfo=书籍详情, toc=目录, content=正文"
                    },
                    "keyword": {
                        "type": "string",
                        "description": "step=search 时的关键词; 不传则用书源自带的 checkKeyWord"
                    },
                    "bookUrl": {
                        "type": "string",
                        "description": "step=bookInfo/toc 时的书籍详情页或目录页地址"
                    },
                    "chapterUrl": {
                        "type": "string",
                        "description": "step=content 时的章节地址"
                    }
                },
                "required": ["step"],
                "additionalProperties": false
            }
        },
        {
            "name": "test_book_source",
            "description": "完整检测书源可用性: 搜索链路 + 发现页链路, 返回两条链路各自的成败和错误。只读, 不会按结果修改书源分组。耗时通常在数秒到数十秒。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "bookSourceUrl": {
                        "type": "string",
                        "description": "已安装书源的 bookSourceUrl。与 bookSource 二选一"
                    },
                    "bookSource": {
                        "type": "object",
                        "description": "完整书源 JSON, 用于检测还没导入的源。与 bookSourceUrl 二选一"
                    },
                    "keyword": {
                        "type": "string",
                        "description": "测试用关键词, 不传则用 checkKeyWord"
                    }
                },
                "additionalProperties": false
            }
        },
        {
            "name": "save_book_source",
            "description": "把改完的整份书源规则写回「阅读」。两段式: 不传 confirm 时只返回字段级 diff 预演(不写库), 核对无误后拿同一份 bookSource 再调一次并传 confirm=true 才落库。源不存在时默认拒绝, 要新建得显式传 allowCreate=true。",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "bookSource": {
                        "type": "object",
                        "description": "完整的书源 JSON(通常是把 get_book_source 的结果改几处后原样传回)。必须带 bookSourceUrl, 它是定位与覆盖的键"
                    },
                    "confirm": {
                        "type": "boolean",
                        "description": "false/不传 = 只预演并返回 diff; true = 真正写库"
                    },
                    "allowCreate": {
                        "type": "boolean",
                        "description": "bookSourceUrl 在库里不存在时是否允许新建, 默认 false"
                    }
                },
                "required": ["bookSource"],
                "additionalProperties": false
            }
        }
    ])
}

pub async fn call(state: &AppState, name: &str, args: &Value) -> Result<Value, ToolError> {
    match name {
        "list_book_sources" => list_book_sources(state, args).await,
        "get_book_source" => get_book_source(state, args).await,
        "debug_source_step" => debug_source_step(state, args).await,
        "test_book_source" => test_book_source(state, args).await,
        "save_book_source" => save_book_source(state, args).await,
        other => Err(ToolError::bad(format!("未知工具: {other}"))),
    }
}

/// 解析 `bookSource` 参数(未安装的书源)。`None` 表示调用方没传。
///
/// 走 `book_source_from_value` 而不是 `serde_json::from_value`: 它能迁移旧版字段
/// (`ruleSearchUrl`/`serialNumber` 等), 抄来的老书源也能跑。
fn inline_source(args: &Value) -> Result<Option<BookSource>, ToolError> {
    let Some(raw) = args.get("bookSource") else {
        return Ok(None);
    };
    if raw.is_null() {
        // 显式传 null 等同于没传。
        return Ok(None);
    }
    let source = book_source_from_value(raw.clone())
        .map_err(|err| ToolError::bad(format!("bookSource 解析失败: {err}")))?;
    if source.book_source_url.trim().is_empty() {
        return Err(ToolError::bad(
            "bookSource.bookSourceUrl 不能为空: 调试时要用它做 Cookie 与请求头的归属键",
        ));
    }
    Ok(Some(source))
}

/// 书源来源: 已安装的按 URL 取, 未安装的用传入 JSON; 命名空间固定 `default`(单用户)。
async fn resolve_source(state: &AppState, args: &Value) -> Result<BookSource, ToolError> {
    if let Some(source) = inline_source(args)? {
        return Ok(source);
    }

    let url = args
        .get("bookSourceUrl")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .ok_or_else(|| {
            ToolError::bad("需要 bookSourceUrl(已安装书源)或 bookSource(书源 JSON)之一")
        })?;

    state
        .book_source_service
        .get("default", url)
        .await
        .map_err(|err| ToolError::bad(err.to_string()))?
        .ok_or_else(|| {
            ToolError::bad(format!(
                "未找到书源 {url}; 先用 list_book_sources 确认地址, 或直接传 bookSource"
            ))
        })
}

async fn list_book_sources(state: &AppState, args: &Value) -> Result<Value, ToolError> {
    let query = args
        .get("query")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_lowercase);
    let limit = args
        .get("limit")
        .and_then(Value::as_u64)
        .unwrap_or(100)
        .clamp(1, 500) as usize;

    let sources = state
        .book_source_service
        .list("default")
        .await
        .map_err(|err| ToolError::bad(err.to_string()))?;
    let total = sources.len();

    let mut matched: Vec<Value> = sources
        .into_iter()
        .filter(|source| match query.as_deref() {
            None => true,
            Some(needle) => {
                source.book_source_name.to_lowercase().contains(needle)
                    || source.book_source_url.to_lowercase().contains(needle)
            }
        })
        .map(|source| {
            json!({
                "bookSourceName": source.book_source_name,
                "bookSourceUrl": source.book_source_url,
                "bookSourceGroup": source.book_source_group,
                "enabled": source.is_enabled(),
                "hasSearch": source.search_url.as_deref().is_some_and(|url| !url.trim().is_empty()),
                "hasExplore": source.explore_url.as_deref().is_some_and(|url| !url.trim().is_empty()),
            })
        })
        .collect();
    let matched_count = matched.len();
    matched.truncate(limit);

    Ok(json!({
        "total": total,
        "matched": matched_count,
        "returned": matched.len(),
        "truncated": matched_count > matched.len(),
        "sources": matched,
    }))
}

/// 只接受 `bookSourceUrl` 的工具用的必填校验。
fn required_source_url(args: &Value) -> Result<String, ToolError> {
    args.get("bookSourceUrl")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(str::to_string)
        .ok_or_else(|| ToolError::bad("需要 bookSourceUrl(已安装书源的地址)"))
}

async fn get_book_source(state: &AppState, args: &Value) -> Result<Value, ToolError> {
    let url = required_source_url(args)?;
    let source = state
        .book_source_service
        .get("default", &url)
        .await
        .map_err(|err| ToolError::bad(err.to_string()))?
        .ok_or_else(|| {
            ToolError::bad(format!("未找到书源 {url}; 先用 list_book_sources 确认地址"))
        })?;

    // 走 serde 序列化而不是回读库里的原始 json 字符串: 前者与
    // `save_book_source` 的反序列化严格对称(含字段名迁移), 传给下一步时不会
    // 因为"原文里有个已经废弃的字段名"而多出一处意外的 diff。
    let mut value = serde_json::to_value(&source)
        .map_err(|err| ToolError::bad(format!("书源序列化失败: {err}")))?;

    let mut omitted: Vec<String> = Vec::new();
    if let Some(keys) = args.get("omit").and_then(Value::as_array) {
        if let Some(obj) = value.as_object_mut() {
            for key in keys.iter().filter_map(Value::as_str).map(str::trim) {
                if !key.is_empty() && obj.remove(key).is_some() {
                    omitted.push(key.to_string());
                }
            }
        }
    }
    let hint = if omitted.is_empty() {
        Value::Null
    } else {
        json!("回写时要把省略的字段原样补回, 否则等于把它们删掉")
    };

    Ok(json!({
        "bookSourceName": source.book_source_name,
        "bookSourceUrl": source.book_source_url,
        "bookSource": value,
        "omitted": omitted,
        "hint": hint,
    }))
}

async fn debug_source_step(state: &AppState, args: &Value) -> Result<Value, ToolError> {
    let source = resolve_source(state, args).await?;
    let step = args
        .get("step")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .ok_or_else(|| ToolError::bad("缺少 step(可选 search/bookInfo/toc/content)"))?;
    if !matches!(step, "search" | "bookInfo" | "toc" | "content") {
        return Err(ToolError::bad(format!(
            "未知 step: {step}; 只支持 search/bookInfo/toc/content"
        )));
    }

    let keyword_arg = args
        .get("keyword")
        .and_then(Value::as_str)
        .map(str::trim)
        .unwrap_or("");
    // 与 `test_book_source_availability` 对齐: 不给关键词时用书源自带的
    // `checkKeyWord`, 再回退到默认值("我的")。服务层 `debug_source_step` 只在
    // 规则里找 `checkKeyWord`, 拿到空值会直接报"请输入搜索关键词" —— 那对交互式
    // 的调试面板是合理的(提示用户填), 对 AI 调用则是白白多一次往返。
    let keyword = if step == "search" && keyword_arg.is_empty() {
        source.check_keyword()
    } else {
        keyword_arg.to_string()
    };
    let book_url = args.get("bookUrl").and_then(Value::as_str).unwrap_or("");
    let chapter_url = args.get("chapterUrl").and_then(Value::as_str).unwrap_or("");

    let trace = state
        .book_service
        .debug_source_step("default", &source, step, &keyword, book_url, chapter_url)
        .await
        .map_err(|err| ToolError::bad(err.to_string()))?;

    Ok(json!({
        "bookSourceName": source.book_source_name,
        "bookSourceUrl": source.book_source_url,
        "step": step,
        "trace": trace,
        "hint": debug_hint(step, &trace),
    }))
}

/// 给模型一句"下一步看哪里"; 只在结果明显不对时给, 常态返回 `None`。
fn debug_hint(step: &str, trace: &DebugTrace) -> Option<String> {
    if trace.status >= 400 {
        return Some(format!(
            "HTTP {}: 先在浏览器里打开 {} 确认页面本身可达、是否需要登录",
            trace.status, trace.request_url
        ));
    }
    if !trace.warnings.is_empty() {
        return Some(format!(
            "站点侧异常: {}。这类情况通常不是规则写错",
            trace.warnings.join("；")
        ));
    }

    let empty = match step {
        "search" | "toc" => trace
            .result
            .as_array()
            .map(|items| items.is_empty())
            .unwrap_or(true),
        "content" => trace
            .result
            .get("content")
            .and_then(Value::as_str)
            .map(|text| text.trim().is_empty())
            .unwrap_or(true),
        _ => trace.result.is_null(),
    };
    if !empty {
        return None;
    }

    let advice = match step {
        "search" => "搜索解析为空: 检查 searchUrl 的占位符与 ruleSearch 的 bookList/name/author, 或换一个更常见的关键词",
        "bookInfo" => "详情解析为空: 检查 ruleBookInfo 的 name/author/coverUrl/intro, 并确认传入的是详情页而不是目录页",
        "toc" => "目录解析为空: 检查 ruleToc 的 chapterList/name/url; 有的站点目录需要 POST 或位于 iframe",
        "content" => "正文解析为空: 检查 ruleContent 的 content 规则; 有的站点正文由 JS 动态渲染",
        _ => "解析结果为空",
    };
    Some(advice.to_string())
}

async fn test_book_source(state: &AppState, args: &Value) -> Result<Value, ToolError> {
    let source = resolve_source(state, args).await?;
    let keyword = args
        .get("keyword")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|value| !value.is_empty());

    let availability = state
        .book_service
        .test_book_source_availability("default", &source, keyword)
        .await;

    Ok(json!({
        "bookSourceName": source.book_source_name,
        "bookSourceUrl": source.book_source_url,
        "availability": availability,
        "note": "只读检测, 不会按结果修改书源分组",
    }))
}

/// diff 时忽略的字段: 都是运行期统计量, 每次保存都可能变, 列出来只会盖住真正的改动。
const DIFF_IGNORED_FIELDS: &[&str] = &["lastUpdateTime", "respondTime"];

/// 解析 `save_book_source` 的入参并做最小校验。单独抽出是为了能单测 ——
/// "URL/名字不能为空"是唯一的准入关, 放进 async 函数就得起整个 AppState 才能验证。
fn save_source_from_args(args: &Value) -> Result<BookSource, ToolError> {
    let raw = args
        .get("bookSource")
        .filter(|value| !value.is_null())
        .ok_or_else(|| ToolError::bad("缺少 bookSource(完整书源 JSON)"))?;
    // 与 `get_book_source` 用同一套迁移: 客户端把旧字段名的源原样传回来也能存进去。
    let source = book_source_from_value(raw.clone())
        .map_err(|err| ToolError::bad(format!("bookSource 解析失败: {err}")))?;
    if source.book_source_url.trim().is_empty() {
        return Err(ToolError::bad(
            "bookSource.bookSourceUrl 不能为空: 它是定位与覆盖的键",
        ));
    }
    // 空名字的源在列表里没法辨认, 存进去等于制造一条不可管理的记录。
    if source.book_source_name.trim().is_empty() {
        return Err(ToolError::bad("bookSource.bookSourceName 不能为空"));
    }
    Ok(source)
}

async fn save_book_source(state: &AppState, args: &Value) -> Result<Value, ToolError> {
    let source = save_source_from_args(args)?;
    let url = source.book_source_url.trim().to_string();

    let confirm = args
        .get("confirm")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let allow_create = args
        .get("allowCreate")
        .and_then(Value::as_bool)
        .unwrap_or(false);

    let existing = state
        .book_source_service
        .get("default", &url)
        .await
        .map_err(|err| ToolError::bad(err.to_string()))?;

    let new_value = serde_json::to_value(&source)
        .map_err(|err| ToolError::bad(format!("书源序列化失败: {err}")))?;
    let old_value = match &existing {
        Some(old) => Some(
            serde_json::to_value(old)
                .map_err(|err| ToolError::bad(format!("旧书源序列化失败: {err}")))?,
        ),
        None => None,
    };
    let diff = match &old_value {
        Some(old) => source_diff_fields(old, &new_value),
        None => Vec::new(),
    };
    let created = existing.is_none();

    // 默认不允许"顺手新建": 把 URL 打错一个字符就变成往库里塞一条新源, 这种
    // 副作用不该跟着一次修书源的调用一起发生。
    if created && !allow_create {
        return Ok(json!({
            "applied": false,
            "created": false,
            "bookSourceUrl": url,
            "bookSourceName": source.book_source_name,
            "requiresConfirmation": true,
            "message": "库里没有这个 bookSourceUrl。确认要新建请传 allowCreate=true。",
        }));
    }

    if !confirm {
        return Ok(json!({
            "applied": false,
            "created": created,
            "bookSourceUrl": url,
            "bookSourceName": source.book_source_name,
            "changedFields": diff.len(),
            "diff": diff,
            "requiresConfirmation": true,
            "message": "预演, 未写库。核对 diff 后把同一份 bookSource 再传一次并带 confirm=true 即落库。",
        }));
    }

    // 复用命令层的保存实现: 它会在"源由不可用变可用"时清换源缓存。直接调
    // `book_source_service.save` 会漏掉那一步 —— 规则修好了, 书架里换源仍然
    // 按旧的"不可用"结论把源排在后面。
    crate::api::commands::book_source::save_book_source_core(state, new_value)
        .await
        .map_err(|err| ToolError::bad(format!("保存失败: {err}")))?;

    Ok(json!({
        "applied": true,
        "created": created,
        "bookSourceUrl": url,
        "bookSourceName": source.book_source_name,
        "changedFields": diff.len(),
        "diff": diff,
        "message": "已写入。正在进行的搜索/换源请求要重新发起才会用上新规则。",
    }))
}

/// 字段级 diff: 只比顶层字段(`ruleSearch` 这类整体比对), 值相同不列。
fn source_diff_fields(old: &Value, new: &Value) -> Vec<Value> {
    let (Some(old_obj), Some(new_obj)) = (old.as_object(), new.as_object()) else {
        return Vec::new();
    };
    let mut fields: Vec<String> = old_obj.keys().chain(new_obj.keys()).cloned().collect();
    fields.sort();
    fields.dedup();

    let mut diff = Vec::new();
    for field in fields {
        if DIFF_IGNORED_FIELDS.contains(&field.as_str()) {
            continue;
        }
        let before = old_obj.get(&field);
        let after = new_obj.get(&field);
        if before == after {
            continue;
        }
        diff.push(json!({
            "field": field,
            "before": preview_value(before),
            "after": preview_value(after),
        }));
    }
    diff
}

/// 长值截断: `jsLib` 动辄上万字符; 仍标出总字符数, 好区分"整段被换"和"改了一个字"。
fn preview_value(value: Option<&Value>) -> Value {
    const LIMIT: usize = 240;
    let Some(value) = value else {
        return Value::Null;
    };
    match value {
        Value::String(text) => {
            let chars = text.chars().count();
            if chars <= LIMIT {
                Value::String(text.clone())
            } else {
                let head: String = text.chars().take(LIMIT).collect();
                json!(format!("{head}… (共 {chars} 字符)"))
            }
        }
        other => other.clone(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn definitions_match_names_and_stay_callable() {
        let defs = definitions();
        let list = defs.as_array().expect("tools/list 必须是数组");
        assert_eq!(list.len(), names().len());

        let declared: Vec<&str> = list
            .iter()
            .filter_map(|tool| tool.get("name").and_then(Value::as_str))
            .collect();
        assert_eq!(declared, names(), "定义清单必须与 names() 一致");

        for tool in list {
            // 每个工具都要有可用 schema, 否则客户端构造不出参数。
            assert_eq!(tool["inputSchema"]["type"], "object");
        }
    }

    /// 写工具只能有一个, 而且必须带 `confirm` 开关。
    ///
    /// 这条断言不是为了数工具个数, 而是守住"读"和"写"不混在同一次调用里:
    /// 一旦有人加了第二个写工具、或者把 confirm 从 schema 里拿掉, 客户端就能
    /// 在没有 diff 可看的情况下直接改库。
    #[test]
    fn write_tools_require_two_step_confirmation() {
        let defs = definitions();
        let list = defs.as_array().expect("tools/list 必须是数组");
        let write_tools: Vec<&str> = names()
            .into_iter()
            .filter(|name| name.contains("save") || name.contains("delete") || name.contains("import"))
            .collect();
        assert_eq!(write_tools, vec!["save_book_source"], "写工具只应有 save_book_source");

        let def = list
            .iter()
            .find(|tool| tool["name"] == "save_book_source")
            .expect("save_book_source 必须出现在 tools/list 里");
        assert_eq!(def["inputSchema"]["required"], json!(["bookSource"]));
        assert!(
            def["inputSchema"]["properties"]["confirm"].is_object(),
            "写工具必须暴露 confirm 参数"
        );
        // 默认值必须是 false: 客户端漏传时只能预演, 不能落库。
        let description = def["inputSchema"]["properties"]["confirm"]["description"]
            .as_str()
            .unwrap_or("");
        assert!(description.contains("false"), "confirm 的默认行为必须是预演");
    }

    #[test]
    fn diff_only_reports_fields_that_really_changed() {
        let old = json!({
            "bookSourceUrl": "https://example.com",
            "searchUrl": "/searchb7.html?searchkey={{key}}",
            "ruleSearch": {"bookList": "#hotcontent .item"},
            "lastUpdateTime": 1,
            "respondTime": 200,
        });
        let new = json!({
            "bookSourceUrl": "https://example.com",
            "searchUrl": "/search38.html?searchkey={{key}}",
            "ruleSearch": {"bookList": "#hotcontent .item"},
            "lastUpdateTime": 2,
            "respondTime": 300,
        });

        let diff = source_diff_fields(&old, &new);
        assert_eq!(diff.len(), 1, "未变字段与运行期统计量都不该出现");
        assert_eq!(diff[0]["field"], "searchUrl");
        assert_eq!(diff[0]["before"], "/searchb7.html?searchkey={{key}}");
        assert_eq!(diff[0]["after"], "/search38.html?searchkey={{key}}");
    }

    #[test]
    fn diff_truncates_long_script_and_marks_length() {
        let long_before = "a".repeat(400);
        let long_after = "b".repeat(500);
        let diff = source_diff_fields(
            &json!({"jsLib": long_before}),
            &json!({"jsLib": long_after}),
        );
        assert_eq!(diff.len(), 1);
        let after = diff[0]["after"].as_str().unwrap();
        assert!(after.starts_with("bbb"), "要保留开头, 便于看出改的是什么");
        assert!(after.contains("共 500 字符"), "截断后必须给出原始长度");
        assert!(!after.contains(&"b".repeat(500)), "不能原样回传整段脚本");
    }

    #[test]
    fn save_rejects_missing_or_untargetable_source() {
        assert!(save_source_from_args(&json!({}))
            .unwrap_err()
            .message
            .contains("bookSource"));
        // 只有名字没有地址: 定位不到, 不能存。
        assert!(
            save_source_from_args(&json!({"bookSource": {"bookSourceName": "x"}}))
                .unwrap_err()
                .message
                .contains("bookSourceUrl")
        );
        // 只有地址没有名字: 列表里不可辨认, 也不能存。
        assert!(save_source_from_args(&json!({
            "bookSource": {"bookSourceUrl": "https://example.com"}
        }))
        .unwrap_err()
        .message
        .contains("bookSourceName"));
        // 完整的一条应当通过。
        assert!(save_source_from_args(&json!({
            "bookSource": {"bookSourceName": "示例", "bookSourceUrl": "https://example.com"}
        }))
        .is_ok());
    }

    #[test]
    fn inline_source_parses_and_migrates_legacy_fields() {
        let args = json!({
            "bookSource": {
                "bookSourceName": "示例",
                "bookSourceUrl": "https://example.com",
                // 旧版字段名, 解析后应落到 searchUrl。
                "ruleSearchUrl": "https://example.com/search?q=searchKey",
                "ruleSearch": {"bookList": "@css:li", "name": "@css:.name"}
            }
        });
        let source = inline_source(&args).unwrap().expect("应解析出书源");
        assert_eq!(source.book_source_url, "https://example.com");
        // 旧版 `searchKey` 会被迁移成 `{{key}}` 占位符, 说明走的是
        // `book_source_from_value` 而不是裸的 serde 反序列化。
        assert_eq!(
            source.search_url.as_deref(),
            Some("https://example.com/search?q={{key}}")
        );
    }

    #[test]
    fn inline_source_without_url_is_rejected() {
        let err = inline_source(&json!({"bookSource": {"bookSourceName": "x"}}))
            .expect_err("bookSourceUrl 为空应报错");
        assert!(err.message.contains("bookSourceUrl"));
    }

    #[test]
    fn absent_or_null_inline_source_means_use_url() {
        assert!(inline_source(&json!({})).unwrap().is_none());
        assert!(inline_source(&json!({"bookSource": null})).unwrap().is_none());
    }

    #[test]
    fn hints_are_quiet_on_healthy_traces() {
        let trace = DebugTrace {
            request_url: "https://example.com/search".into(),
            status: 200,
            body: "<html></html>".into(),
            result: json!([{"name": "书"}]),
            warnings: vec![],
            headers: vec![],
        };
        assert!(debug_hint("search", &trace).is_none());
    }

    #[test]
    fn hints_explain_empty_results_and_blocked_sites() {
        let empty = DebugTrace {
            request_url: "https://example.com/search".into(),
            status: 200,
            body: String::new(),
            result: json!([]),
            warnings: vec![],
            headers: vec![],
        };
        assert!(debug_hint("search", &empty).unwrap().contains("ruleSearch"));

        let blocked = DebugTrace {
            request_url: "https://example.com/".into(),
            status: 200,
            body: String::new(),
            result: json!([{"name": "书"}]),
            warnings: vec!["触发验证码(WAF), 需要真人验证".into()],
            headers: vec![],
        };
        assert!(debug_hint("search", &blocked).unwrap().contains("验证码"));
    }

    /// 正文链路的"空"不是看 result 整体, 而是看 content 字段。
    #[test]
    fn content_hint_checks_the_content_field() {
        let trace = DebugTrace {
            request_url: "https://example.com/1.html".into(),
            status: 200,
            body: String::new(),
            result: json!({"content": "", "nextContentUrl": null, "jsLogs": []}),
            warnings: vec![],
            headers: vec![],
        };
        assert!(debug_hint("content", &trace).unwrap().contains("ruleContent"));
    }
}
