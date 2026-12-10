use crate::state::{APP_VERSION, PROTOCOL_VERSION};
use serde_json::{json, Value};
#[cfg(target_os = "windows")]
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::mpsc;

pub const MAX_LINE_BYTES: usize = 1024 * 1024; // 1 MiB strict limit

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct LineOverflowError;

/// Bounded UTF-8 newline-delimited JSON line buffer enforcing `MAX_LINE_BYTES`.
#[derive(Debug, Default)]
pub struct LineBuffer {
    buf: Vec<u8>,
    max_bytes: usize,
}

impl LineBuffer {
    pub fn new(max_bytes: usize) -> Self {
        Self {
            buf: Vec::with_capacity(4096),
            max_bytes,
        }
    }

    pub fn push_bytes(&mut self, chunk: &[u8]) -> Result<Vec<String>, LineOverflowError> {
        let mut lines = Vec::new();
        for &b in chunk {
            if b == b'\n' {
                if self.buf.last() == Some(&b'\r') {
                    self.buf.pop();
                }
                let raw = std::mem::take(&mut self.buf);
                if let Ok(text) = String::from_utf8(raw) {
                    lines.push(text);
                }
            } else {
                if self.buf.len() >= self.max_bytes {
                    self.buf.clear();
                    return Err(LineOverflowError);
                }
                self.buf.push(b);
            }
        }
        Ok(lines)
    }
}

pub fn format_auth_line(secret: &str) -> String {
    let mut s = json!({ "type": "auth", "secret": secret }).to_string();
    s.push('\n');
    s
}

pub fn format_hello_line() -> String {
    let mut s = json!({
        "type": "hello",
        "protocol": PROTOCOL_VERSION,
        "version": APP_VERSION,
    })
    .to_string();
    s.push('\n');
    s
}

/// Attaches current `seq` to outgoing pet->host messages when present, matching `pet/main.cjs:66`.
pub fn attach_seq(mut message: Value, seq: Option<i64>) -> Value {
    if let (Some(s), Some(obj)) = (seq, message.as_object_mut()) {
        obj.insert("seq".to_string(), json!(s));
    }
    message
}

#[cfg(target_os = "windows")]
async fn connect_pipe(
    pipe_path: &str,
) -> std::io::Result<tokio::net::windows::named_pipe::NamedPipeClient> {
    use tokio::net::windows::named_pipe::ClientOptions;

    const ERROR_PIPE_BUSY: i32 = 231;
    let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
    loop {
        match ClientOptions::new().open(pipe_path) {
            Ok(client) => return Ok(client),
            Err(err) if err.raw_os_error() == Some(ERROR_PIPE_BUSY) => {
                if tokio::time::Instant::now() >= deadline {
                    return Err(err);
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
            Err(err) => return Err(err),
        }
    }
}

#[cfg(unix)]
async fn connect_pipe(pipe_path: &str) -> std::io::Result<tokio::net::UnixStream> {
    tokio::net::UnixStream::connect(pipe_path).await
}

/// Runs the full-duplex asynchronous IPC client (overlapped Named Pipe on Windows, UnixStream on POSIX).
/// Immediately sends `auth` then `hello`, drains outgoing lines, dispatches incoming host messages,
/// and invokes `on_disconnect` immediately on EOF, pipe error, or line > 1 MiB.
pub async fn run_ipc_client<F, D>(
    pipe_path: String,
    secret: String,
    mut rx_out: mpsc::UnboundedReceiver<String>,
    on_host_message: F,
    on_disconnect: D,
) where
    F: Fn(Value) + Send + Sync + 'static,
    D: Fn(String) + Send + Sync + 'static,
{
    let stream = match connect_pipe(&pipe_path).await {
        Ok(s) => s,
        Err(err) => {
            on_disconnect(format!("ipc connect failed: {err}"));
            return;
        }
    };

    let (mut reader, mut writer) = tokio::io::split(stream);

    // Send auth first, then immediately drop secret bytes from memory, then send hello (M3/M8).
    let auth_line = format_auth_line(&secret);
    drop(secret);
    let hello_line = format_hello_line();

    if let Err(err) = writer.write_all(auth_line.as_bytes()).await {
        on_disconnect(format!("ipc auth write failed: {err}"));
        return;
    }
    if let Err(err) = writer.write_all(hello_line.as_bytes()).await {
        on_disconnect(format!("ipc hello write failed: {err}"));
        return;
    }
    if let Err(err) = writer.flush().await {
        on_disconnect(format!("ipc handshake flush failed: {err}"));
        return;
    }

    let (close_tx, mut close_rx) = tokio::sync::oneshot::channel::<String>();

    // Writer task (concurrent with reader via overlapped I/O on Windows Named Pipe).
    let writer_handle = tokio::spawn(async move {
        while let Some(line) = rx_out.recv().await {
            if let Err(err) = writer.write_all(line.as_bytes()).await {
                let _ = close_tx.send(format!("ipc write failed: {err}"));
                return;
            }
            if let Err(err) = writer.flush().await {
                let _ = close_tx.send(format!("ipc flush failed: {err}"));
                return;
            }
        }
    });

    // Reader loop enforcing 1 MiB line limit.
    let mut line_buf = LineBuffer::new(MAX_LINE_BYTES);
    let mut chunk = vec![0u8; 8192];
    let disconnect_reason = loop {
        tokio::select! {
            res = reader.read(&mut chunk) => {
                match res {
                    Ok(0) => break "ipc peer closed".to_string(),
                    Ok(n) => match line_buf.push_bytes(&chunk[..n]) {
                        Ok(lines) => {
                            for line in lines {
                                if line.is_empty() {
                                    continue;
                                }
                                if let Ok(msg) = serde_json::from_str::<Value>(&line) {
                                    if msg.get("type").and_then(|t| t.as_str()).is_some() {
                                        on_host_message(msg);
                                    }
                                }
                            }
                        }
                        Err(_) => break "ipc line exceeded 1 MiB limit".to_string(),
                    },
                    Err(err) => break format!("ipc read error: {err}"),
                }
            }
            reason = &mut close_rx => {
                break reason.unwrap_or_else(|_| "ipc writer closed".to_string());
            }
        }
    };

    writer_handle.abort();
    on_disconnect(disconnect_reason);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn line_buffer_splits_partial_and_crlf_frames() {
        let mut lb = LineBuffer::new(1024);
        assert!(lb.push_bytes(b"{\"type\":\"open\"").unwrap().is_empty());
        let lines = lb.push_bytes(b",\"seq\":1}\r\n{\"type\":\"hide\"}\n").unwrap();
        assert_eq!(lines, vec!["{\"type\":\"open\",\"seq\":1}", "{\"type\":\"hide\"}"]);
    }

    #[test]
    fn line_buffer_enforces_max_line_bytes() {
        let mut lb = LineBuffer::new(16);
        assert!(lb.push_bytes(b"1234567890123456\n").is_ok());
        assert_eq!(lb.push_bytes(b"12345678901234567"), Err(LineOverflowError));
    }

    #[test]
    fn handshake_lines_and_seq_attachment() {
        let auth = format_auth_line("deadbeef");
        assert!(auth.ends_with('\n'));
        let parsed_auth: Value = serde_json::from_str(auth.trim_end()).unwrap();
        assert_eq!(parsed_auth, json!({ "type": "auth", "secret": "deadbeef" }));

        let hello = format_hello_line();
        assert!(hello.ends_with('\n'));
        let parsed_hello: Value = serde_json::from_str(hello.trim_end()).unwrap();
        assert_eq!(
            parsed_hello,
            json!({ "type": "hello", "protocol": 1, "version": "0.11.2" })
        );

        assert_eq!(attach_seq(json!({ "type": "ready" }), None), json!({ "type": "ready" }));
        assert_eq!(
            attach_seq(json!({ "type": "shown" }), Some(7)),
            json!({ "type": "shown", "seq": 7 })
        );
    }
}
