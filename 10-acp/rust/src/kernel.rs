use std::collections::HashMap;
use std::sync::Arc;

use agent_client_protocol_schema::v1::{
    self, ContentBlock, EmbeddedResourceResource, InitializeRequest, InitializeResponse,
    JsonRpcMessage, NewSessionRequest, NewSessionResponse, Notification, PermissionOptionKind,
    PlanEntryPriority, PlanEntryStatus, PromptRequest, PromptResponse, ReadTextFileRequest,
    ReadTextFileResponse, Request, RequestId, RequestPermissionOutcome, RequestPermissionRequest,
    RequestPermissionResponse, Response, SessionNotification, SessionUpdate, StopReason,
    ToolCallContent, ToolCallLocation, ToolCallStatus, ToolKind,
};
use serde::Deserialize;
use serde_json::value::RawValue;

const P: u64 = 0x0100_0000_01b3;
const FNV0: u64 = 0xcbf2_9ce4_8422_2325;
pub const REJECTED: u64 = 0xdead_beef_dead_beef;

const M_INITIALIZE: u8 = 1;
const M_SESSION_NEW: u8 = 2;
const M_SESSION_PROMPT: u8 = 3;
const M_FS_READ: u8 = 4;
const M_REQ_PERM: u8 = 5;

#[derive(Deserialize)]
struct RawRpcEnvelope {
    jsonrpc: String,
    #[serde(default)]
    id: Option<RequestId>,
    #[serde(default)]
    method: Option<String>,
    #[serde(default)]
    params: Option<Box<RawValue>>,
    #[serde(default)]
    result: Option<Box<RawValue>>,
    #[serde(default)]
    error: Option<Box<RawValue>>,
}

#[inline]
fn mix(h: u64, v: u64) -> u64 {
    (h ^ v).wrapping_mul(P)
}

#[inline]
fn fold_bytes(mut h: u64, bs: &[u8]) -> u64 {
    for &b in bs {
        h = (h ^ (b as u64)).wrapping_mul(P);
    }
    h
}

#[inline]
fn fold_str(h: u64, s: &str) -> u64 {
    let bs = s.as_bytes();
    mix(fold_bytes(h, bs), bs.len() as u64)
}

#[inline]
fn fold_opt_str(h: u64, s: Option<&str>) -> u64 {
    match s {
        Some(v) => fold_str(mix(h, 1), v),
        None => mix(h, 0),
    }
}

#[inline]
fn fold_bool(h: u64, b: bool) -> u64 {
    mix(h, if b { 1 } else { 0 })
}

fn fold_id(h: u64, id: &RequestId) -> u64 {
    match id {
        RequestId::Number(v) => mix(mix(h, 1), *v as u64),
        RequestId::Str(s) => fold_str(mix(h, 2), s),
        RequestId::Null => mix(h, 3),
    }
}

fn fold_content_block(h: u64, cb: &ContentBlock) -> Option<u64> {
    match cb {
        ContentBlock::Text(tc) => Some(fold_str(mix(h, 1), &tc.text)),
        ContentBlock::ResourceLink(rl) => {
            Some(fold_str(fold_str(mix(h, 2), &rl.name), &rl.uri))
        }
        ContentBlock::Resource(er) => match &er.resource {
            EmbeddedResourceResource::TextResourceContents(t) => {
                Some(fold_str(fold_str(mix(h, 3), &t.uri), &t.text))
            }
            EmbeddedResourceResource::BlobResourceContents(b) => {
                Some(fold_str(fold_str(mix(h, 4), &b.uri), &b.blob))
            }
            _ => None,
        },
        ContentBlock::Image(ic) => Some(fold_str(fold_str(mix(h, 5), &ic.mime_type), &ic.data)),
        ContentBlock::Audio(ac) => Some(fold_str(fold_str(mix(h, 6), &ac.mime_type), &ac.data)),
        _ => None,
    }
}

fn tool_kind_code(k: ToolKind) -> u64 {
    match k {
        ToolKind::Read => 1,
        ToolKind::Edit => 2,
        ToolKind::Delete => 3,
        ToolKind::Move => 4,
        ToolKind::Search => 5,
        ToolKind::Execute => 6,
        ToolKind::Think => 7,
        ToolKind::Fetch => 8,
        ToolKind::SwitchMode => 9,
        ToolKind::Other => 10,
        _ => 10,
    }
}

fn tool_status_code(s: ToolCallStatus) -> Option<u64> {
    match s {
        ToolCallStatus::Pending => Some(1),
        ToolCallStatus::InProgress => Some(2),
        ToolCallStatus::Completed => Some(3),
        ToolCallStatus::Failed => Some(4),
        _ => None,
    }
}

fn fold_opt_tool_status(h: u64, s: Option<ToolCallStatus>) -> Option<u64> {
    match s {
        Some(v) => Some(mix(mix(h, 1), tool_status_code(v)?)),
        None => Some(mix(h, 0)),
    }
}

fn fold_tool_content(h: u64, tc: &ToolCallContent) -> Option<u64> {
    match tc {
        ToolCallContent::Content(b) => fold_content_block(mix(h, 1), &b.content),
        ToolCallContent::Diff(d) => {
            let p = d.path.to_str()?;
            Some(fold_str(
                fold_opt_str(fold_str(mix(h, 2), p), d.old_text.as_deref()),
                &d.new_text,
            ))
        }
        ToolCallContent::Terminal(t) => Some(fold_str(mix(h, 3), t.terminal_id.0.as_ref())),
        ToolCallContent::Session(s) => Some(fold_str(mix(h, 4), s.session_id.0.as_ref())),
        _ => None,
    }
}

fn fold_tool_locations(h: u64, locs: &[ToolCallLocation]) -> Option<u64> {
    let mut acc = mix(h, locs.len() as u64);
    for loc in locs {
        acc = fold_str(acc, loc.path.to_str()?);
        acc = mix(acc, loc.line.unwrap_or(0) as u64);
    }
    Some(acc)
}

fn stop_reason_code(r: StopReason) -> Option<u64> {
    match r {
        StopReason::EndTurn => Some(1),
        StopReason::MaxTokens => Some(2),
        StopReason::MaxTurnRequests => Some(3),
        StopReason::Refusal => Some(4),
        StopReason::Cancelled => Some(5),
        _ => None,
    }
}

fn perm_kind_code(k: PermissionOptionKind) -> Option<u64> {
    match k {
        PermissionOptionKind::AllowOnce => Some(1),
        PermissionOptionKind::AllowAlways => Some(2),
        PermissionOptionKind::RejectOnce => Some(3),
        PermissionOptionKind::RejectAlways => Some(4),
        _ => None,
    }
}

fn plan_prio_code(p: &PlanEntryPriority) -> Option<u64> {
    match p {
        PlanEntryPriority::High => Some(1),
        PlanEntryPriority::Medium => Some(2),
        PlanEntryPriority::Low => Some(3),
        _ => None,
    }
}

fn plan_status_code(s: &PlanEntryStatus) -> Option<u64> {
    match s {
        PlanEntryStatus::Pending => Some(1),
        PlanEntryStatus::InProgress => Some(2),
        PlanEntryStatus::Completed => Some(3),
        _ => None,
    }
}

fn hash_init_req(id: &RequestId, r: &InitializeRequest) -> u64 {
    let mut h = mix(fold_id(FNV0, id), 10);
    h = mix(h, r.protocol_version.as_u16() as u64);
    h = fold_bool(h, r.client_capabilities.fs.read_text_file);
    h = fold_bool(h, r.client_capabilities.fs.write_text_file);
    h = fold_bool(h, r.client_capabilities.terminal);
    match &r.client_info {
        Some(info) => {
            h = mix(h, 1);
            h = fold_str(h, &info.name);
            h = fold_str(h, &info.version);
        }
        None => h = mix(h, 0),
    }
    h
}

fn hash_init_resp(id: &RequestId, r: &InitializeResponse) -> u64 {
    let mut h = mix(fold_id(FNV0, id), 11);
    h = mix(h, r.protocol_version.as_u16() as u64);
    h = fold_bool(h, r.agent_capabilities.load_session);
    h = fold_bool(h, r.agent_capabilities.prompt_capabilities.embedded_context);
    match &r.agent_info {
        Some(info) => {
            h = mix(h, 1);
            h = fold_str(h, &info.name);
            h = fold_str(h, &info.version);
        }
        None => h = mix(h, 0),
    }
    h
}

fn hash_new_session_req(id: &RequestId, r: &NewSessionRequest) -> Option<u64> {
    let mut h = mix(fold_id(FNV0, id), 20);
    h = fold_str(h, r.cwd.to_str()?);
    h = mix(h, r.mcp_servers.len() as u64);
    Some(h)
}

fn hash_new_session_resp(id: &RequestId, r: &NewSessionResponse) -> u64 {
    let mut h = mix(fold_id(FNV0, id), 21);
    h = fold_str(h, r.session_id.0.as_ref());
    match &r.modes {
        Some(ms) => {
            h = mix(h, 1);
            h = fold_str(h, ms.current_mode_id.0.as_ref());
            h = mix(h, ms.available_modes.len() as u64);
        }
        None => h = mix(h, 0),
    }
    h
}

fn hash_prompt_req(id: &RequestId, r: &PromptRequest) -> Option<u64> {
    let mut h = mix(fold_id(FNV0, id), 30);
    h = fold_str(h, r.session_id.0.as_ref());
    h = mix(h, r.prompt.len() as u64);
    for cb in &r.prompt {
        h = fold_content_block(h, cb)?;
    }
    Some(h)
}

fn hash_prompt_resp(id: &RequestId, r: &PromptResponse) -> Option<u64> {
    let mut h = mix(fold_id(FNV0, id), 31);
    h = mix(h, stop_reason_code(r.stop_reason)?);
    Some(h)
}

fn hash_read_req(id: &RequestId, r: &ReadTextFileRequest) -> Option<u64> {
    let mut h = mix(fold_id(FNV0, id), 40);
    h = fold_str(h, r.session_id.0.as_ref());
    h = fold_str(h, r.path.to_str()?);
    h = mix(h, r.line.unwrap_or(0) as u64);
    h = mix(h, r.limit.unwrap_or(0) as u64);
    Some(h)
}

fn hash_read_resp(id: &RequestId, r: &ReadTextFileResponse) -> u64 {
    let h = mix(fold_id(FNV0, id), 41);
    fold_str(h, &r.content)
}

fn hash_perm_req(id: &RequestId, r: &RequestPermissionRequest) -> Option<u64> {
    let mut h = mix(fold_id(FNV0, id), 50);
    h = fold_str(h, r.session_id.0.as_ref());
    h = fold_str(h, r.tool_call.tool_call_id.0.as_ref());
    h = fold_opt_str(h, r.tool_call.fields.title.as_deref());
    h = fold_opt_tool_status(h, r.tool_call.fields.status)?;
    h = mix(h, r.options.len() as u64);
    for opt in &r.options {
        h = fold_str(h, opt.option_id.0.as_ref());
        h = fold_str(h, &opt.name);
        h = mix(h, perm_kind_code(opt.kind)?);
    }
    Some(h)
}

fn hash_perm_resp(id: &RequestId, r: &RequestPermissionResponse) -> Option<u64> {
    let mut h = mix(fold_id(FNV0, id), 51);
    match &r.outcome {
        RequestPermissionOutcome::Cancelled => h = mix(h, 1),
        RequestPermissionOutcome::Selected(sel) => {
            h = mix(h, 2);
            h = fold_str(h, sel.option_id.0.as_ref());
        }
        _ => return None,
    }
    Some(h)
}

fn hash_session_notification(sn: &SessionNotification) -> Option<u64> {
    let mut h = mix(FNV0, 60);
    h = fold_str(h, sn.session_id.0.as_ref());
    match &sn.update {
        SessionUpdate::AgentMessageChunk(chunk) => {
            h = mix(h, 1);
            h = fold_opt_str(h, chunk.message_id.as_ref().map(|m| m.0.as_ref()));
            h = fold_content_block(h, &chunk.content)?;
        }
        SessionUpdate::ToolCall(tc) => {
            h = mix(h, 2);
            h = fold_str(h, tc.tool_call_id.0.as_ref());
            h = fold_str(h, &tc.title);
            h = mix(h, tool_kind_code(tc.kind));
            h = mix(h, tool_status_code(tc.status)?);
            h = fold_tool_locations(h, &tc.locations)?;
            h = mix(h, tc.content.len() as u64);
            for item in &tc.content {
                h = fold_tool_content(h, item)?;
            }
        }
        SessionUpdate::ToolCallUpdate(u) => {
            h = mix(h, 3);
            h = fold_str(h, u.tool_call_id.0.as_ref());
            h = fold_opt_str(h, u.fields.title.as_deref());
            h = fold_opt_tool_status(h, u.fields.status)?;
            match &u.fields.content {
                None => h = mix(h, 0),
                Some(cs) => {
                    h = mix(mix(h, 1), cs.len() as u64);
                    for item in cs {
                        h = fold_tool_content(h, item)?;
                    }
                }
            }
        }
        SessionUpdate::Plan(p) => {
            h = mix(h, 4);
            h = mix(h, p.entries.len() as u64);
            for e in &p.entries {
                h = fold_str(h, &e.content);
                h = mix(h, plan_prio_code(&e.priority)?);
                h = mix(h, plan_status_code(&e.status)?);
            }
        }
        _ => return None,
    }
    Some(h)
}

fn record_pending(
    pending_int: &mut HashMap<i64, u8>,
    pending_str: &mut HashMap<String, u8>,
    id: &RequestId,
    code: u8,
) {
    match id {
        RequestId::Number(v) => {
            pending_int.insert(*v, code);
        }
        RequestId::Str(s) => {
            pending_str.insert(s.clone(), code);
        }
        RequestId::Null => {}
    }
}

fn take_pending(
    pending_int: &mut HashMap<i64, u8>,
    pending_str: &mut HashMap<String, u8>,
    id: &RequestId,
) -> Option<u8> {
    match id {
        RequestId::Number(v) => pending_int.remove(v),
        RequestId::Str(s) => pending_str.remove(s),
        RequestId::Null => None,
    }
}

fn roundtrip_request<T, F>(
    id: &RequestId,
    method: &str,
    params_raw: &str,
    rt_buf: &mut Vec<u8>,
    hash_fn: F,
) -> Option<u64>
where
    T: serde::de::DeserializeOwned + serde::Serialize,
    F: Fn(&RequestId, &T) -> Option<u64>,
{
    let typed: T = serde_json::from_str(params_raw).ok()?;
    let h1 = hash_fn(id, &typed)?;
    rt_buf.clear();
    let wrapped = JsonRpcMessage::wrap(Request {
        id: id.clone(),
        method: Arc::from(method),
        params: Some(&typed),
    });
    serde_json::to_writer(&mut *rt_buf, &wrapped).ok()?;
    let rt_env: RawRpcEnvelope = serde_json::from_slice(rt_buf).ok()?;
    if rt_env.jsonrpc != "2.0" || rt_env.method.as_deref() != Some(method) {
        return None;
    }
    let rt_id = rt_env.id.as_ref()?;
    let rt_params = rt_env.params.as_deref()?.get();
    let rt_typed: T = serde_json::from_str(rt_params).ok()?;
    let h2 = hash_fn(rt_id, &rt_typed)?;
    if h1 != h2 {
        return None;
    }
    Some(h2)
}

fn roundtrip_response<T, F>(
    id: &RequestId,
    result_raw: &str,
    rt_buf: &mut Vec<u8>,
    hash_fn: F,
) -> Option<u64>
where
    T: serde::de::DeserializeOwned + serde::Serialize,
    F: Fn(&RequestId, &T) -> Option<u64>,
{
    let typed: T = serde_json::from_str(result_raw).ok()?;
    let h1 = hash_fn(id, &typed)?;
    rt_buf.clear();
    let wrapped = JsonRpcMessage::wrap(Response::<&T, v1::Error>::Result {
        id: id.clone(),
        result: &typed,
    });
    serde_json::to_writer(&mut *rt_buf, &wrapped).ok()?;
    let rt_env: RawRpcEnvelope = serde_json::from_slice(rt_buf).ok()?;
    if rt_env.jsonrpc != "2.0" || rt_env.method.is_some() || rt_env.error.is_some() {
        return None;
    }
    let rt_id = rt_env.id.as_ref()?;
    let rt_res = rt_env.result.as_deref()?.get();
    let rt_typed: T = serde_json::from_str(rt_res).ok()?;
    let h2 = hash_fn(rt_id, &rt_typed)?;
    if h1 != h2 {
        return None;
    }
    Some(h2)
}

fn process_line(
    line: &[u8],
    pending_int: &mut HashMap<i64, u8>,
    pending_str: &mut HashMap<String, u8>,
    rt_buf: &mut Vec<u8>,
) -> Option<u64> {
    let env: RawRpcEnvelope = serde_json::from_slice(line).ok()?;
    if env.jsonrpc != "2.0" {
        return None;
    }
    match (env.method.as_deref(), env.id) {
        (Some(method), Some(id)) => {
            let params_raw = env.params.as_deref()?.get();
            let (code, h2) = match method {
                "initialize" => (
                    M_INITIALIZE,
                    roundtrip_request::<InitializeRequest, _>(
                        &id,
                        method,
                        params_raw,
                        rt_buf,
                        |i, r| Some(hash_init_req(i, r)),
                    )?,
                ),
                "session/new" => (
                    M_SESSION_NEW,
                    roundtrip_request::<NewSessionRequest, _>(
                        &id,
                        method,
                        params_raw,
                        rt_buf,
                        hash_new_session_req,
                    )?,
                ),
                "session/prompt" => (
                    M_SESSION_PROMPT,
                    roundtrip_request::<PromptRequest, _>(
                        &id,
                        method,
                        params_raw,
                        rt_buf,
                        hash_prompt_req,
                    )?,
                ),
                "fs/read_text_file" => (
                    M_FS_READ,
                    roundtrip_request::<ReadTextFileRequest, _>(
                        &id,
                        method,
                        params_raw,
                        rt_buf,
                        hash_read_req,
                    )?,
                ),
                "session/request_permission" => (
                    M_REQ_PERM,
                    roundtrip_request::<RequestPermissionRequest, _>(
                        &id,
                        method,
                        params_raw,
                        rt_buf,
                        hash_perm_req,
                    )?,
                ),
                _ => return None,
            };
            record_pending(pending_int, pending_str, &id, code);
            Some(h2)
        }
        (Some("session/update"), None) => {
            let params_raw = env.params.as_deref()?.get();
            let typed: SessionNotification = serde_json::from_str(params_raw).ok()?;
            let h1 = hash_session_notification(&typed)?;
            rt_buf.clear();
            let wrapped = JsonRpcMessage::wrap(Notification {
                method: Arc::from("session/update"),
                params: Some(&typed),
            });
            serde_json::to_writer(&mut *rt_buf, &wrapped).ok()?;
            let rt_env: RawRpcEnvelope = serde_json::from_slice(rt_buf).ok()?;
            if rt_env.jsonrpc != "2.0"
                || rt_env.method.as_deref() != Some("session/update")
                || rt_env.id.is_some()
            {
                return None;
            }
            let rt_typed: SessionNotification =
                serde_json::from_str(rt_env.params.as_deref()?.get()).ok()?;
            let h2 = hash_session_notification(&rt_typed)?;
            if h1 != h2 {
                return None;
            }
            Some(h2)
        }
        (None, Some(id)) => {
            if env.error.is_some() {
                return None;
            }
            let result_raw = env.result.as_deref()?.get();
            let code = take_pending(pending_int, pending_str, &id)?;
            match code {
                M_INITIALIZE => roundtrip_response::<InitializeResponse, _>(
                    &id,
                    result_raw,
                    rt_buf,
                    |i, r| Some(hash_init_resp(i, r)),
                ),
                M_SESSION_NEW => roundtrip_response::<NewSessionResponse, _>(
                    &id,
                    result_raw,
                    rt_buf,
                    |i, r| Some(hash_new_session_resp(i, r)),
                ),
                M_SESSION_PROMPT => roundtrip_response::<PromptResponse, _>(
                    &id,
                    result_raw,
                    rt_buf,
                    hash_prompt_resp,
                ),
                M_FS_READ => roundtrip_response::<ReadTextFileResponse, _>(
                    &id,
                    result_raw,
                    rt_buf,
                    |i, r| Some(hash_read_resp(i, r)),
                ),
                M_REQ_PERM => roundtrip_response::<RequestPermissionResponse, _>(
                    &id,
                    result_raw,
                    rt_buf,
                    hash_perm_resp,
                ),
                _ => None,
            }
        }
        _ => None,
    }
}

fn is_blank(line: &[u8]) -> bool {
    line.iter().all(|&b| b == b' ' || b == b'\t')
}

pub fn one_call(data: &[u8]) -> u64 {
    if data.is_empty() {
        return REJECTED;
    }
    let mut pending_int: HashMap<i64, u8> = HashMap::new();
    let mut pending_str: HashMap<String, u8> = HashMap::new();
    let mut rt_buf: Vec<u8> = Vec::with_capacity(1024);

    let mut h: u64 = FNV0;
    let mut count: u64 = 0;

    for raw_line in data.split(|&b| b == b'\n') {
        let line = match raw_line.strip_suffix(b"\r") {
            Some(s) => s,
            None => raw_line,
        };
        if is_blank(line) {
            continue;
        }
        match process_line(line, &mut pending_int, &mut pending_str, &mut rt_buf) {
            Some(lh) => {
                h = mix(h, lh);
                count += 1;
            }
            None => return REJECTED,
        }
    }

    if count == 0 {
        return REJECTED;
    }
    h = mix(h, count);
    if h == REJECTED { h ^ 1 } else { h }
}

pub fn run_kernel(data: &[u8], seed: u32, iters: u32) -> u64 {
    let mut h: u64 = 0;
    let seed64 = seed as u64;
    for i in 0..(iters as u64) {
        let payload = one_call(data);
        if payload == REJECTED {
            return REJECTED;
        }
        h = h.wrapping_mul(P) ^ (payload ^ seed64 ^ i);
    }
    h
}
