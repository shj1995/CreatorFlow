//! Read-only creator-center queries. Credentials stay local to the process serving MCP.
use std::{collections::HashSet, path::PathBuf, time::Duration};

use reqwest::{
    header::{HeaderValue, ACCEPT, COOKIE, REFERER},
    redirect::Policy,
    Client, Url,
};
use serde_json::{json, Value};

pub(super) const SEARCH: &str = "bilibili_search_topics";
pub(super) const TAGS: &str = "bilibili_recommend_tags";
const COOKIE_FILE: &str = "CREATORFLOW_BILIBILI_COOKIE_FILE";

pub(super) fn search_tool() -> Value {
    json!({
        "name": SEARCH,
        "description": "Search Bilibili creator-center topics. Review activity rules before using a topic. Does not join or publish.",
        "annotations": {"readOnlyHint":true,"openWorldHint":true},
        "inputSchema":{"type":"object","additionalProperties":false,"required":["keyword"],
            "properties":{
                "keyword":{"type":"string","minLength":1,"maxLength":100},
                "pageSize":{"type":"integer","minimum":1,"maximum":50,"default":10},
                "offset":{"type":"integer","minimum":0,"maximum":u32::MAX,"default":0,"description":"Number of items to skip"}
            }}
    })
}

pub(super) fn tags_tool() -> Value {
    json!({
        "name": TAGS,
        "description": "Send a title, description or both to Bilibili for tag suggestions. Does not change any work.",
        "annotations": {"readOnlyHint":true,"openWorldHint":true},
        "inputSchema":{"type":"object","additionalProperties":false,
            "anyOf":[{"required":["title"]},{"required":["description"]}],
            "properties":{
                "title":{"type":"string","maxLength":80},
                "description":{"type":"string","maxLength":2000},
                "subtypeId":{"type":"integer","minimum":1,"maximum":u32::MAX,"description":"Optional Bilibili subcategory ID"}
            }}
    })
}

fn error(kind: &str, message: &str) -> Value {
    json!({"kind":kind, "message":message})
}

// Both documented GETs use SESSDATA. Neither takes w_rid, wts, nor bili_jct.
// Keep the allowlist and wire names here; never take a URL or headers from MCP.
fn endpoint(name: &str, args: &Value) -> Result<Url, Value> {
    let (path, fields) = match name {
        SEARCH => ("topic/search", ["keyword", "pageSize", "offset"]),
        TAGS => ("tag/recommend", ["title", "description", "subtypeId"]),
        _ => return Err(error("invalidArguments", "Unknown Bilibili tool")),
    };
    let params = args
        .as_object()
        .ok_or_else(|| error("invalidArguments", "Expected object"))?;
    if params.keys().any(|key| !fields.contains(&key.as_str())) {
        return Err(error("invalidArguments", "Unexpected argument"));
    }
    let invalid = |key: &str| error("invalidArguments", &format!("Missing or invalid {key}"));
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
    let mut url = Url::parse(&format!("https://member.bilibili.com/x/vupre/web/{path}")).unwrap();
    {
        let mut q = url.query_pairs_mut();
        if name == SEARCH {
            let keyword = text("keyword", 100)?;
            if keyword.is_empty() {
                return Err(invalid("keyword"));
            }
            let size = number("pageSize", 1, 50)?.unwrap_or(10);
            let offset = number("offset", 0, u32::MAX as u64)?.unwrap_or(0);
            q.append_pair("keywords", keyword)
                .append_pair("page_size", &size.to_string())
                .append_pair("offset", &offset.to_string());
        } else {
            let title = text("title", 80)?;
            let description = text("description", 2000)?;
            if title.is_empty() && description.is_empty() {
                return Err(invalid("title or description"));
            }
            if !title.is_empty() {
                q.append_pair("title", title);
            }
            if !description.is_empty() {
                q.append_pair("description", description);
            }
            if let Some(id) = number("subtypeId", 1, u32::MAX as u64)? {
                q.append_pair("subtype_id", &id.to_string());
            }
        }
        q.append_pair("t", &chrono::Utc::now().timestamp_millis().to_string());
    }
    Ok(url)
}

fn session(raw: &str) -> Result<HeaderValue, Value> {
    let bad = || {
        error(
            "configuration",
            "Use one raw value or a single SESSDATA=value line in bilibili.cookie",
        )
    };
    let line = raw.trim_start_matches('\u{feff}').trim();
    if line.contains(['\r', '\n']) {
        return Err(bad());
    }
    let value = line.strip_prefix("SESSDATA=").unwrap_or(line);
    let unpadded = value.trim_end_matches('=');
    if unpadded.is_empty()
        || unpadded.contains('=')
        || !value
            .bytes()
            .all(|b| b.is_ascii_graphic() && !b"\";\\,".contains(&b))
    {
        return Err(bad());
    }
    let mut header = HeaderValue::from_str(&format!("SESSDATA={value}")).map_err(|_| bad())?;
    header.set_sensitive(true);
    Ok(header)
}

async fn cookie() -> Result<HeaderValue, Value> {
    let path = std::env::var_os(COOKIE_FILE)
        .map(PathBuf::from)
        .or_else(|| dirs::data_dir().map(|dir| dir.join("CreatorFlow/bilibili.cookie")))
        .ok_or_else(|| error("configuration", "Set CREATORFLOW_BILIBILI_COOKIE_FILE"))?;
    let raw = tokio::fs::read_to_string(path).await.map_err(|_| {
        error(
            "configuration",
            "Cannot read bilibili.cookie. Check CREATORFLOW_BILIBILI_COOKIE_FILE",
        )
    })?;
    session(&raw)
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

fn parse_response(name: &str, status: u16, body: &[u8]) -> Result<Value, Value> {
    let raw: Value = serde_json::from_slice(body).unwrap_or(Value::Null);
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

pub(super) async fn query(name: &str, args: &Value) -> Result<Value, Value> {
    let url = endpoint(name, args)?;
    let auth = cookie().await?;
    // A dedicated client prevents forwarding the session on any redirect.
    let client = Client::builder()
        .redirect(Policy::none())
        .retry(reqwest::retry::never())
        .timeout(Duration::from_secs(15))
        .user_agent(concat!("CreatorFlow/", env!("CARGO_PKG_VERSION")))
        .build()
        .map_err(|_| error("network", "Cannot initialize Bilibili client"))?;
    let mut response = client
        .get(url)
        .header(REFERER, "https://member.bilibili.com/")
        .header(ACCEPT, "application/json")
        .header(COOKIE, auth)
        .send()
        .await
        .map_err(|e| {
            error(
                "network",
                if e.is_timeout() {
                    "Bilibili request timed out"
                } else {
                    "Bilibili connection failed"
                },
            )
        })?;
    let status = response.status().as_u16();
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(
        |_| json!({"kind":"network","httpStatus":status,"message":"Bilibili body read failed"}),
    )? {
        if bytes.len() + chunk.len() > 2 * 1024 * 1024 {
            return Err(
                json!({"kind":"response","httpStatus":status,"message":"Bilibili response too large"}),
            );
        }
        bytes.extend_from_slice(&chunk);
    }
    parse_response(name, status, &bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;

    #[test]
    fn documented_queries_encode_user_text_and_apply_defaults() {
        let url = endpoint(SEARCH, &json!({"keyword":" AI & 视频#1 "})).unwrap();
        assert_eq!(url.scheme(), "https");
        assert_eq!(url.host_str(), Some("member.bilibili.com"));
        assert_eq!(url.path(), "/x/vupre/web/topic/search");
        let q: HashMap<_, _> = url.query_pairs().collect();
        assert_eq!(q["keywords"], "AI & 视频#1");
        assert_eq!(q["page_size"], "10");
        assert_eq!(q["offset"], "0");
        assert_eq!(q["t"].len(), 13);
        assert_eq!(q.len(), 4);
        let url = endpoint(TAGS, &json!({"description":"声音+图像","subtypeId":122})).unwrap();
        assert_eq!(url.path(), "/x/vupre/web/tag/recommend");
        let q: HashMap<_, _> = url.query_pairs().collect();
        assert_eq!(q["description"], "声音+图像");
        assert_eq!(q["subtype_id"], "122");
        assert_eq!(q.len(), 3);
    }

    #[test]
    fn rejects_invalid_input_before_reading_credentials() {
        for (tool, args) in [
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
                endpoint(tool, &args).unwrap_err()["kind"],
                "invalidArguments"
            );
        }
    }

    #[test]
    fn session_preserves_encoding_and_rejects_other_headers() {
        let header = session("\u{feff}SESSDATA=sample%2Ctest\r\n").unwrap();
        assert!(header.is_sensitive());
        assert_eq!(header, session("sample%2Ctest").unwrap());
        assert_eq!(header, "SESSDATA=sample%2Ctest");
        for bad in [
            "",
            "SESSDATA=",
            "other=secret",
            "a; b=secret",
            "a\r\nX: secret",
        ] {
            let err = session(bad).unwrap_err();
            assert_eq!(err["kind"], "configuration");
            assert!(!err.to_string().contains("secret"));
        }
    }

    #[test]
    fn keeps_topic_metadata_and_tag_order() {
        let raw = json!({"code":0,"data":{"result":{"page_info":{"offset":6,"has_more":true},
            "topics":[{"id":45,"name":"AI科普","mission_id":9}]}}});
        let out = parse_response(SEARCH, 200, raw.to_string().as_bytes()).unwrap();
        assert_eq!(out["topics"][0]["missionId"], 9);
        assert_eq!(out["pageInfo"], json!({"offset":6,"hasMore":true}));
        let tags = br#"{"code":0,"data":[{"tag":"B"},{"tag":"A"},{"tag":" B "}]}"#;
        assert_eq!(
            parse_response(TAGS, 200, tags).unwrap()["tags"],
            json!(["B", "A"])
        );
        assert!(parse_response(TAGS, 200, br#"{"code":0,"data":{}}"#).is_err());
    }

    #[test]
    fn propagates_risk_and_login_errors_without_raw_body() {
        for (status, code) in [(200, -101), (200, -352), (412, -412), (429, -509)] {
            let body =
                json!({"code":code,"message":"请求受限","request_id":"abc","data":{"secret":true}});
            let err = parse_response(SEARCH, status, body.to_string().as_bytes()).unwrap_err();
            assert_eq!(
                err,
                json!({"kind":"bilibili","code":code,"message":"请求受限","httpStatus":status,"requestId":"abc"})
            );
        }
        let err = parse_response(TAGS, 412, b"<html>secret</html>").unwrap_err();
        assert_eq!(err["httpStatus"], 412);
        assert!(!err.to_string().contains("secret"));
        for msg in [
            "SESSDATA=secret",
            "Authorization: secret",
            "<div>secret</div>",
        ] {
            let raw = json!({"code":-352,"msg":msg,"request_id":msg});
            let err = parse_response(TAGS, 200, raw.to_string().as_bytes()).unwrap_err();
            assert!(!err.to_string().contains("secret"));
        }
    }
}
