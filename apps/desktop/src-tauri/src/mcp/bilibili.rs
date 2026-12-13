//! Read-only creator-center queries routed to one paired Chrome profile.
use crate::state::AppState;
use serde_json::{json, Value};
use std::collections::HashSet;

pub(super) const SEARCH: &str = "bilibili_search_topics";
pub(super) const TAGS: &str = "bilibili_recommend_tags";
fn account_field() -> Value {
    json!({"type":"string","minLength":1,"maxLength":128,
        "description":"CreatorFlow account from list_accounts. Omit only when one compatible Chrome profile is connected."})
}

pub(super) fn search_tool() -> Value {
    json!({
        "name": SEARCH,
        "description": "Search Bilibili creator-center topics via the connected Chrome extension. Review activity rules before using a topic. Does not join or publish.",
        "annotations": {"readOnlyHint":true,"openWorldHint":true},
        "inputSchema":{"type":"object","additionalProperties":false,"required":["keyword"],
            "properties":{
                "accountId":account_field(),
                "keyword":{"type":"string","minLength":1,"maxLength":100},
                "pageSize":{"type":"integer","minimum":1,"maximum":50,"default":10},
                "offset":{"type":"integer","minimum":0,"maximum":u32::MAX,"default":0,"description":"Number of items to skip"}
            }}
    })
}

pub(super) fn tags_tool() -> Value {
    json!({
        "name": TAGS,
        "description": "Request tag suggestions from Bilibili through the connected Chrome extension. Does not change any work.",
        "annotations": {"readOnlyHint":true,"openWorldHint":true},
        "inputSchema":{"type":"object","additionalProperties":false,
            "anyOf":[{"required":["title"]},{"required":["description"]}],
            "properties":{
                "accountId":account_field(),
                "title":{"type":"string","maxLength":80},
                "description":{"type":"string","maxLength":2000},
                "subtypeId":{"type":"integer","minimum":1,"maximum":u32::MAX,"description":"Optional Bilibili subcategory ID"}
            }}
    })
}

fn error(kind: &str, message: &str) -> Value {
    json!({"kind":kind, "message":message})
}

// Only pass validated tool arguments to the browser. Account selection stays local.
fn validate(name: &str, mut args: Value) -> Result<(Option<String>, Value), Value> {
    let invalid = |key: &str| error("invalidArguments", &format!("Missing or invalid {key}"));
    let params = args.as_object_mut().ok_or_else(|| invalid("arguments"))?;
    let account = match params.remove("accountId") {
        None => None,
        Some(Value::String(id)) if !id.trim().is_empty() && id.chars().count() <= 128 => {
            Some(id.trim().to_owned())
        }
        _ => return Err(invalid("accountId")),
    };
    let fields = match name {
        SEARCH => ["keyword", "pageSize", "offset"],
        TAGS => ["title", "description", "subtypeId"],
        _ => return Err(invalid("tool")),
    };
    if params.keys().any(|key| !fields.contains(&key.as_str())) {
        return Err(error("invalidArguments", "Unexpected argument"));
    }
    let text = |key: &str, max| match params.get(key) {
        None => Ok(""),
        Some(v) => v
            .as_str()
            .filter(|s| s.chars().count() <= max)
            .map(str::trim)
            .ok_or_else(|| invalid(key)),
    };
    let number = |key: &str, min, max| match params.get(key) {
        None => Ok(None),
        Some(v) => v
            .as_u64()
            .filter(|n| (min..=max).contains(n))
            .map(Some)
            .ok_or_else(|| invalid(key)),
    };
    if name == SEARCH {
        if text("keyword", 100)?.is_empty() {
            return Err(invalid("keyword"));
        }
        number("pageSize", 1, 50)?;
        number("offset", 0, u32::MAX as u64)?;
    } else {
        let title = text("title", 80)?;
        let description = text("description", 2000)?;
        if title.is_empty() && description.is_empty() {
            return Err(invalid("title or description"));
        }
        number("subtypeId", 1, u32::MAX as u64)?;
    }
    Ok((account, args))
}

fn public_text(field: &Value) -> Option<&str> {
    let text = field
        .as_str()
        .filter(|s| !s.is_empty() && s.len() <= 1024)?;
    let lower = text.to_ascii_lowercase();
    let markers = [
        "sessdata",
        "bili_jct",
        "cookie:",
        "authorization:",
        "://",
        "<",
    ];
    (!markers.iter().any(|m| lower.contains(m))).then_some(text)
}

fn parse_response(name: &str, status: u16, raw: &Value) -> Result<Value, Value> {
    let code = raw["code"].as_i64();
    if !(200..300).contains(&status) || code != Some(0) {
        // Do not return HTML, challenges, upstream credential material or the request URL.
        let message = public_text(&raw["message"])
            .or_else(|| public_text(&raw["msg"]))
            .unwrap_or("Bilibili did not return a successful JSON response");
        return Err(json!({"kind":"bilibili","httpStatus":status,"code":code,
            "message":message,"requestId":public_text(&raw["request_id"])}));
    }
    let bad = || error("response", "Unexpected Bilibili response schema");
    let data = &raw["data"];
    if name == SEARCH {
        let result = &data["result"];
        let mut topics = vec![];
        for item in result["topics"].as_array().ok_or_else(bad)? {
            let topic = item["name"]
                .as_str()
                .filter(|x| !x.is_empty())
                .ok_or_else(bad)?;
            let id = item["id"].as_u64().ok_or_else(bad)?;
            topics.push(
                json!({"id":id,"name":topic,"description":item["description"],
                "missionId":item["mission_id"],"activitySign":item["activity_sign"],
                "actProtocol":item["act_protocol"],"state":item["state"]}),
            );
        }
        let info = &result["page_info"];
        Ok(json!({"topics":topics,"tips":result["tips"],
            "pageInfo":{"offset":info["offset"],"hasMore":info["has_more"]}}))
    } else {
        let mut seen = HashSet::new();
        let mut tags = vec![];
        for item in data.as_array().ok_or_else(bad)? {
            let tag = item["tag"]
                .as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(bad)?;
            if seen.insert(tag) {
                tags.push(tag);
            }
        }
        Ok(json!({"tags":tags}))
    }
}

fn decode_reply(name: &str, reply: Value) -> Result<Value, Value> {
    if let Some(reason) = reply.get("error") {
        return Err(match reason.as_str() {
            Some("timeout") => error("network", "B 站查询超时，请检查网络连接"),
            Some("network") => error("network", "Chrome 无法连接 B 站创作中心"),
            Some("disabled" | "cancelled") => error("browser", "浏览器连接已断开或配对账号已变更"),
            Some("busy") => error("browser", "浏览器正在处理其他查询，请稍后再试"),
            Some("invalidArguments") => error("invalidArguments", "浏览器拒绝了查询参数"),
            _ => error("response", "浏览器未返回有效的 B 站查询结果"),
        });
    }
    let status = reply["httpStatus"]
        .as_u64()
        .filter(|s| (100..=599).contains(s))
        .ok_or_else(|| error("response", "Missing HTTP status"))?;
    parse_response(name, status as u16, &reply["data"])
}

pub(super) async fn query(state: &AppState, name: &str, args: Value) -> Result<Value, Value> {
    let (account, args) = validate(name, args)?;
    let reply = state
        .query_bilibili(account.as_deref(), name, &args)
        .await?;
    decode_reply(name, reply)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn account_is_local_and_only_known_fields_are_relayed() {
        let (account, args) = validate(
            SEARCH,
            json!({"keyword":"自然观察","accountId":"acc-1","pageSize":5}),
        )
        .unwrap();
        assert_eq!(account.as_deref(), Some("acc-1"));
        assert_eq!(args, json!({"keyword":"自然观察","pageSize":5}));
        assert_eq!(
            validate(TAGS, json!({"description":"视频"})).unwrap().0,
            None
        );
    }

    #[test]
    fn rejects_invalid_input_before_dispatch() {
        for (tool, args) in [
            (SEARCH, json!({"keyword":"x","accountId":" "})),
            (TAGS, json!({"title":"x","accountId":1})),
            (SEARCH, json!({})),
            (SEARCH, json!({"keyword":" "})),
            (SEARCH, json!({"keyword":"x","offset":-1})),
            (SEARCH, json!({"keyword":"x","pageSize":51})),
            (SEARCH, json!({"keyword":"x","url":"other"})),
            (TAGS, json!({"description":" "})),
            (TAGS, json!({"title":"a".repeat(81)})),
            (TAGS, json!({"title":"x","subtypeId":0})),
            (TAGS, json!({"title":"x","cookie":"other"})),
        ] {
            assert_eq!(
                validate(tool, args).unwrap_err()["kind"],
                "invalidArguments"
            );
        }
    }

    #[test]
    fn client_errors_are_bounded() {
        for reason in [
            "timeout",
            "network",
            "disabled",
            "cancelled",
            "busy",
            "invalidArguments",
            "unexpected",
        ] {
            let err = decode_reply(TAGS, json!({"error":reason,"message":"secret"})).unwrap_err();
            assert!(!err.to_string().contains("secret"));
        }
        assert!(decode_reply(SEARCH, json!({})).is_err());
    }

    #[test]
    fn keeps_topic_metadata_and_tag_order() {
        let raw = json!({"code":0,"data":{"result":{"page_info":{"offset":6,"has_more":true},
            "topics":[{"id":45,"name":"AI科普","mission_id":9}]}}});
        let out = parse_response(SEARCH, 200, &raw).unwrap();
        assert_eq!(out["topics"][0]["missionId"], 9);
        assert_eq!(out["pageInfo"], json!({"offset":6,"hasMore":true}));
        let tags = json!({"code":0,"data":[{"tag":"B"},{"tag":"A"},{"tag":" B "}]});
        assert_eq!(
            parse_response(TAGS, 200, &tags).unwrap()["tags"],
            json!(["B", "A"])
        );
        assert!(parse_response(TAGS, 200, &json!({"code":0,"data":{}})).is_err());
    }

    #[test]
    fn propagates_risk_and_login_errors_without_raw_body() {
        for (status, code) in [(200, -101), (200, -352), (412, -412), (429, -509)] {
            let body =
                json!({"code":code,"message":"请求受限","request_id":"abc","data":{"secret":true}});
            let err = parse_response(SEARCH, status, &body).unwrap_err();
            assert_eq!(
                err,
                json!({"kind":"bilibili","code":code,"message":"请求受限","httpStatus":status,"requestId":"abc"})
            );
        }
        let err = parse_response(TAGS, 412, &json!("<html>secret</html>")).unwrap_err();
        assert_eq!(err["httpStatus"], 412);
        assert!(!err.to_string().contains("secret"));
        for msg in [
            "SESSDATA=secret",
            "Authorization: secret",
            "<div>secret</div>",
        ] {
            let raw = json!({"code":-352,"msg":msg,"request_id":msg});
            let err = parse_response(TAGS, 200, &raw).unwrap_err();
            assert!(!err.to_string().contains("secret"));
        }
    }
}
