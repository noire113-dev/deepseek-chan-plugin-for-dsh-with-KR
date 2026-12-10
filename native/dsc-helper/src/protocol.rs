//! JSON-line IPC protocol matching `plugin/mutter-worker.js` plus the M3 `hello` handshake
//! and per-request cancellation registry.

use std::collections::{HashMap, HashSet};
use std::io::{self, BufRead, Write};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};

/// Wire protocol version checked by `native-runtime.js` (`verifyHello`).
pub const PROTOCOL_VERSION: u32 = 1;

/// Helper crate version reported in the startup `hello` message.
pub const HELPER_VERSION: &str = env!("CARGO_PKG_VERSION");

/// Maximum accepted single JSON line length (1 MiB) to guard against malformed huge input.
pub const MAX_IPC_LINE_BYTES: usize = 1024 * 1024;

/// Maximum remembered pre-aborted IDs (for aborts that arrive slightly ahead of a request).
const MAX_PRE_ABORTED_IDS: usize = 256;

/// Inbound JSON messages received on stdin (one JSON object per line).
#[derive(Debug, Deserialize, PartialEq)]
#[serde(tag = "type")]
pub enum InboundMessage {
    #[serde(rename = "load")]
    Load {
        id: u64,
        #[serde(rename = "modelPath")]
        model_path: String,
    },
    #[serde(rename = "translate")]
    Translate {
        id: u64,
        #[serde(rename = "modelPath")]
        model_path: String,
        text: String,
        #[serde(default)]
        temperature: Option<f32>,
        #[serde(rename = "maxTokens", default)]
        max_tokens: Option<usize>,
        #[serde(default)]
        seed: Option<u32>,
        #[serde(rename = "includeTokens", default)]
        include_tokens: Option<bool>,
    },
    #[serde(rename = "abort")]
    Abort { target: u64 },
}

/// Immediate startup handshake printed to stdout on launch.
#[derive(Debug, Serialize)]
pub struct HelloMessage {
    #[serde(rename = "type")]
    pub msg_type: &'static str,
    pub protocol: u32,
    pub version: &'static str,
}

impl HelloMessage {
    pub const fn new() -> Self {
        Self {
            msg_type: "hello",
            protocol: PROTOCOL_VERSION,
            version: HELPER_VERSION,
        }
    }
}

/// Reply to `{"id":N,"type":"load",...}`.
/// Always serializes `"problem": null` on success to match `mutter-worker.js`.
#[derive(Debug, Serialize)]
pub struct LoadReply {
    pub id: u64,
    pub problem: Option<String>,
}

/// Success reply to `{"id":N,"type":"translate",...}`.
/// `promptTokens` / `outputTokens` are omitted unless requested via `"includeTokens": true`.
#[derive(Debug, Serialize)]
pub struct TranslateReply {
    pub id: u64,
    pub text: String,
    #[serde(rename = "promptTokens", skip_serializing_if = "Option::is_none")]
    pub prompt_tokens: Option<Vec<i32>>,
    #[serde(rename = "outputTokens", skip_serializing_if = "Option::is_none")]
    pub output_tokens: Option<Vec<i32>>,
}

/// Error reply to `{"id":N,"type":"translate",...}`.
#[derive(Debug, Serialize)]
pub struct ErrorReply {
    pub id: u64,
    pub error: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub code: Option<&'static str>,
}

/// Thread-safe registry mapping request IDs to cancellation flags shared between
/// the non-blocking stdin reader thread and the blocking inference worker thread.
#[derive(Debug, Default)]
pub struct AbortRegistry {
    inner: Mutex<AbortState>,
}

#[derive(Debug, Default)]
struct AbortState {
    active: HashMap<u64, Arc<AtomicBool>>,
    pre_aborted: HashSet<u64>,
    shutdown: bool,
}

impl AbortRegistry {
    pub fn new() -> Self {
        Self::default()
    }

    /// Register a new translate request ID and return its cancellation token.
    /// If an `abort` for this ID already arrived or shutdown has started, the flag
    /// is pre-set to `true`.
    pub fn register(&self, id: u64) -> Arc<AtomicBool> {
        let mut state = self.inner.lock().expect("abort registry mutex poisoned");
        let already_cancelled = state.shutdown || state.pre_aborted.remove(&id);
        let flag = Arc::new(AtomicBool::new(already_cancelled));
        state.active.insert(id, Arc::clone(&flag));
        flag
    }

    /// Trigger cancellation for a target request ID (non-blocking).
    pub fn abort(&self, target: u64) {
        let mut state = self.inner.lock().expect("abort registry mutex poisoned");
        if let Some(flag) = state.active.get(&target) {
            flag.store(true, Ordering::SeqCst);
        } else {
            if state.pre_aborted.len() >= MAX_PRE_ABORTED_IDS {
                state.pre_aborted.clear();
            }
            state.pre_aborted.insert(target);
        }
    }

    /// Mark every in-flight and future request cancelled (called on stdin EOF / shutdown).
    pub fn abort_all(&self) {
        let mut state = self.inner.lock().expect("abort registry mutex poisoned");
        state.shutdown = true;
        for flag in state.active.values() {
            flag.store(true, Ordering::SeqCst);
        }
    }

    /// Remove a completed request ID from the registry.
    pub fn finish(&self, id: u64) {
        let mut state = self.inner.lock().expect("abort registry mutex poisoned");
        state.active.remove(&id);
    }
}

/// Outcome of reading one length-bounded line from an IPC stream.
#[derive(Debug, PartialEq, Eq)]
pub enum LineRead {
    Eof,
    Line(String),
    TooLong,
}

/// Read one `\n`-delimited line while capping memory usage to `max_bytes`.
/// If a line exceeds `max_bytes`, the remainder up to `\n` (or EOF) is discarded cleanly.
pub fn read_limited_line<R: BufRead>(reader: &mut R, max_bytes: usize) -> io::Result<LineRead> {
    let mut buf = Vec::new();
    let mut too_long = false;

    loop {
        let available = reader.fill_buf()?;
        if available.is_empty() {
            if buf.is_empty() && !too_long {
                return Ok(LineRead::Eof);
            }
            break;
        }

        if let Some(nl_pos) = available.iter().position(|&b| b == b'\n') {
            let chunk = &available[..nl_pos];
            if !too_long {
                if buf.len() + chunk.len() > max_bytes {
                    too_long = true;
                    buf.clear();
                } else {
                    buf.extend_from_slice(chunk);
                }
            }
            reader.consume(nl_pos + 1);
            break;
        } else {
            let chunk_len = available.len();
            if !too_long {
                if buf.len() + chunk_len > max_bytes {
                    too_long = true;
                    buf.clear();
                } else {
                    buf.extend_from_slice(available);
                }
            }
            reader.consume(chunk_len);
        }
    }

    if too_long {
        return Ok(LineRead::TooLong);
    }

    if buf.ends_with(b"\r") {
        buf.pop();
    }

    let line = String::from_utf8(buf)
        .map_err(|err| io::Error::new(io::ErrorKind::InvalidData, err))?;
    Ok(LineRead::Line(line))
}

/// Serialize one message as a compact JSON line terminated with `\n` and flush immediately.
pub fn write_json_line<W: Write, T: Serialize>(writer: &mut W, value: &T) -> io::Result<()> {
    serde_json::to_writer(&mut *writer, value)
        .map_err(|err| io::Error::new(io::ErrorKind::InvalidData, err))?;
    writer.write_all(b"\n")?;
    writer.flush()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    #[test]
    fn hello_message_serializes_exact_handshake_shape() {
        let mut out = Vec::new();
        write_json_line(&mut out, &HelloMessage::new()).unwrap();
        let line = String::from_utf8(out).unwrap();
        assert_eq!(
            line,
            format!(
                "{{\"type\":\"hello\",\"protocol\":1,\"version\":\"{}\"}}\n",
                HELPER_VERSION
            )
        );
    }

    #[test]
    fn inbound_messages_parse_with_extra_legacy_fields_ignored() {
        let load: InboundMessage = serde_json::from_str(
            r#"{"id":1,"type":"load","modelPath":"C:\\models\\k.gguf","entry":"file:///x"}"#,
        )
        .unwrap();
        assert_eq!(
            load,
            InboundMessage::Load {
                id: 1,
                model_path: "C:\\models\\k.gguf".to_string(),
            }
        );

        let tr: InboundMessage = serde_json::from_str(
            r#"{"id":2,"type":"translate","modelPath":"m.gguf","text":"Checking logs.","temperature":0,"maxTokens":24,"seed":7,"includeTokens":true}"#,
        )
        .unwrap();
        assert_eq!(
            tr,
            InboundMessage::Translate {
                id: 2,
                model_path: "m.gguf".to_string(),
                text: "Checking logs.".to_string(),
                temperature: Some(0.0),
                max_tokens: Some(24),
                seed: Some(7),
                include_tokens: Some(true),
            }
        );

        let ab: InboundMessage =
            serde_json::from_str(r#"{"type":"abort","target":2}"#).unwrap();
        assert_eq!(ab, InboundMessage::Abort { target: 2 });
    }

    #[test]
    fn outbound_replies_match_mutter_worker_shapes() {
        let mut buf = Vec::new();
        write_json_line(
            &mut buf,
            &LoadReply {
                id: 1,
                problem: None,
            },
        )
        .unwrap();
        assert_eq!(
            String::from_utf8(buf).unwrap(),
            "{\"id\":1,\"problem\":null}\n"
        );

        let mut buf2 = Vec::new();
        write_json_line(
            &mut buf2,
            &TranslateReply {
                id: 2,
                text: "확인해볼게요".to_string(),
                prompt_tokens: None,
                output_tokens: None,
            },
        )
        .unwrap();
        assert_eq!(
            String::from_utf8(buf2).unwrap(),
            "{\"id\":2,\"text\":\"확인해볼게요\"}\n"
        );

        let mut buf3 = Vec::new();
        write_json_line(
            &mut buf3,
            &ErrorReply {
                id: 3,
                error: "missing".to_string(),
                code: Some("no-model"),
            },
        )
        .unwrap();
        assert_eq!(
            String::from_utf8(buf3).unwrap(),
            "{\"id\":3,\"error\":\"missing\",\"code\":\"no-model\"}\n"
        );
    }

    #[test]
    fn abort_registry_handles_active_pre_abort_and_shutdown() {
        let reg = AbortRegistry::new();

        // Active abort
        let f1 = reg.register(10);
        assert!(!f1.load(Ordering::SeqCst));
        reg.abort(10);
        assert!(f1.load(Ordering::SeqCst));
        reg.finish(10);

        // Pre-abort before register
        reg.abort(11);
        let f2 = reg.register(11);
        assert!(f2.load(Ordering::SeqCst));
        reg.finish(11);

        // Shutdown aborts active and future registrations
        let f3 = reg.register(12);
        reg.abort_all();
        assert!(f3.load(Ordering::SeqCst));
        let f4 = reg.register(13);
        assert!(f4.load(Ordering::SeqCst));
    }

    #[test]
    fn read_limited_line_enforces_cap_and_recovers_for_next_line() {
        let data = b"ok1\r\n12345678901\nok2\n";
        let mut cursor = Cursor::new(&data[..]);
        assert_eq!(
            read_limited_line(&mut cursor, 8).unwrap(),
            LineRead::Line("ok1".to_string())
        );
        assert_eq!(read_limited_line(&mut cursor, 8).unwrap(), LineRead::TooLong);
        assert_eq!(
            read_limited_line(&mut cursor, 8).unwrap(),
            LineRead::Line("ok2".to_string())
        );
        assert_eq!(read_limited_line(&mut cursor, 8).unwrap(), LineRead::Eof);
    }
}
