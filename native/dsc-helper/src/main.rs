//! `dsc-helper`: Standalone CPU-only local LLM mutter worker sidecar.
//!
//! Invocations:
//! - `dsc-helper mutter` (primary)
//! - `dsc-helper` (bare invocation -> mutter mode)
//! - `dsc-helper --version` / `-V`
//! - `dsc-helper --help` / `-h`

mod mutter;
mod priority;
mod prompt;
mod protocol;

use std::io::{self, BufReader, BufWriter};
use std::process::ExitCode;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc};
use std::thread;
use std::time::Duration;

use crate::mutter::{configure_llama_logging, MutterEngine, TranslateOptions};
use crate::priority::lower_process_priority;
use crate::protocol::{
    read_limited_line, write_json_line, AbortRegistry, ErrorReply, HelloMessage, InboundMessage,
    LineRead, LoadReply, TranslateReply, HELPER_VERSION, MAX_IPC_LINE_BYTES,
};

/// Grace period after stdin EOF before forcing process exit if C++ `llama_decode` is still blocking.
const EOF_EXIT_WATCHDOG: Duration = Duration::from_millis(300);

enum WorkItem {
    Load {
        id: u64,
        model_path: String,
    },
    Translate {
        id: u64,
        model_path: String,
        text: String,
        options: TranslateOptions,
        cancel: Arc<AtomicBool>,
    },
}

#[derive(Debug, PartialEq, Eq)]
enum CliCommand {
    Mutter,
    Version,
    Help,
}

fn parse_cli<I, S>(args: I) -> Result<CliCommand, String>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let mut iter = args.into_iter().skip(1);
    match iter.next() {
        None => Ok(CliCommand::Mutter),
        Some(arg) => match arg.as_ref() {
            "mutter" => match iter.next() {
                None => Ok(CliCommand::Mutter),
                Some(extra) if matches!(extra.as_ref(), "--help" | "-h") => Ok(CliCommand::Help),
                Some(extra) => Err(format!("unexpected argument for `mutter`: {}", extra.as_ref())),
            },
            "--version" | "-V" => Ok(CliCommand::Version),
            "--help" | "-h" => Ok(CliCommand::Help),
            other => Err(format!("unknown subcommand or flag: {other}")),
        },
    }
}

fn main() -> ExitCode {
    match parse_cli(std::env::args()) {
        Ok(CliCommand::Mutter) => run_mutter_worker(),
        Ok(CliCommand::Version) => {
            println!("dsc-helper {HELPER_VERSION}");
            ExitCode::SUCCESS
        }
        Ok(CliCommand::Help) => {
            eprintln!(
                "Usage: dsc-helper [mutter | --version | --help]\n\
                 Runs the CPU-only local LLM mutter JSON-line IPC worker on stdin/stdout."
            );
            ExitCode::SUCCESS
        }
        Err(msg) => {
            eprintln!("dsc-helper: {msg}");
            ExitCode::from(2)
        }
    }
}

fn run_mutter_worker() -> ExitCode {
    // 1. Silence llama.cpp/ggml logs BEFORE anything can touch llama.cpp so stdout stays pure IPC.
    configure_llama_logging();

    // 2. Lower scheduling priority to BELOW_NORMAL (Windows) / nice +10 (Unix).
    let _ = lower_process_priority();

    // 3. Immediately emit startup hello handshake on stdout and flush.
    let stdout = io::stdout();
    let mut writer = BufWriter::new(stdout.lock());
    if write_json_line(&mut writer, &HelloMessage::new()).is_err() {
        return ExitCode::SUCCESS;
    }

    let shutdown = Arc::new(AtomicBool::new(false));
    let aborts = Arc::new(AbortRegistry::new());
    let (tx, rx) = mpsc::channel::<WorkItem>();

    // 4. Dedicated stdin reader thread: processes `abort` immediately without blocking on decode,
    //    and triggers immediate clean shutdown when stdin reaches EOF (parent died).
    let reader_aborts = Arc::clone(&aborts);
    let reader_shutdown = Arc::clone(&shutdown);
    thread::Builder::new()
        .name("dsc-stdin".to_string())
        .spawn(move || {
            let stdin = io::stdin();
            let mut reader = BufReader::new(stdin.lock());

            loop {
                match read_limited_line(&mut reader, MAX_IPC_LINE_BYTES) {
                    Ok(LineRead::Eof) | Err(_) => {
                        reader_shutdown.store(true, Ordering::SeqCst);
                        reader_aborts.abort_all();
                        drop(tx);
                        // If worker is idle, dropping `tx` exits main in <1ms.
                        // If worker is stuck in a blocking C++ call, exit shortly after EOF.
                        thread::sleep(EOF_EXIT_WATCHDOG);
                        std::process::exit(0);
                    }
                    Ok(LineRead::TooLong) => {
                        eprintln!("dsc-helper: ignored IPC line exceeding {MAX_IPC_LINE_BYTES} bytes");
                        continue;
                    }
                    Ok(LineRead::Line(line)) => {
                        let trimmed = line.trim();
                        if trimmed.is_empty() {
                            continue;
                        }
                        let msg = match serde_json::from_str::<InboundMessage>(trimmed) {
                            Ok(m) => m,
                            Err(_) => continue,
                        };
                        match msg {
                            InboundMessage::Abort { target } => {
                                reader_aborts.abort(target);
                            }
                            InboundMessage::Load { id, model_path } => {
                                if tx.send(WorkItem::Load { id, model_path }).is_err() {
                                    break;
                                }
                            }
                            InboundMessage::Translate {
                                id,
                                model_path,
                                text,
                                temperature,
                                max_tokens,
                                seed,
                                include_tokens,
                            } => {
                                let cancel = reader_aborts.register(id);
                                let mut options = TranslateOptions::default();
                                if let Some(t) = temperature {
                                    options.temperature = t;
                                }
                                if let Some(m) = max_tokens {
                                    options.max_tokens = m;
                                }
                                options.seed = seed;
                                options.include_tokens = include_tokens.unwrap_or(false);
                                if tx
                                    .send(WorkItem::Translate {
                                        id,
                                        model_path,
                                        text,
                                        options,
                                        cancel,
                                    })
                                    .is_err()
                                {
                                    break;
                                }
                            }
                        }
                    }
                }
            }
        })
        .expect("failed to spawn stdin reader thread");

    // 5. Main inference loop (serializes requests just like `mutter-ko.js`'s `queue`).
    let mut engine = MutterEngine::new(Arc::clone(&shutdown));

    while let Ok(item) = rx.recv() {
        if shutdown.load(Ordering::SeqCst) {
            break;
        }

        match item {
            WorkItem::Load { id, model_path } => {
                let problem = match engine.load(&model_path) {
                    Ok(()) => None,
                    Err(err) => Some(err.message),
                };
                if shutdown.load(Ordering::SeqCst) {
                    break;
                }
                if write_json_line(&mut writer, &LoadReply { id, problem }).is_err() {
                    break;
                }
            }
            WorkItem::Translate {
                id,
                model_path,
                text,
                options,
                cancel,
            } => {
                let res = engine.translate(&model_path, &text, options, &cancel);
                aborts.finish(id);
                if shutdown.load(Ordering::SeqCst) {
                    break;
                }
                let write_res = match res {
                    Ok(out) => write_json_line(
                        &mut writer,
                        &TranslateReply {
                            id,
                            text: out.text,
                            prompt_tokens: out.prompt_tokens,
                            output_tokens: out.output_tokens,
                        },
                    ),
                    Err(err) => write_json_line(
                        &mut writer,
                        &ErrorReply {
                            id,
                            error: err.message,
                            code: Some(err.code),
                        },
                    ),
                };
                if write_res.is_err() {
                    break;
                }
            }
        }
    }

    ExitCode::SUCCESS
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cli_accepts_mutter_bare_version_and_help() {
        assert_eq!(parse_cli(["dsc-helper"]).unwrap(), CliCommand::Mutter);
        assert_eq!(
            parse_cli(["dsc-helper", "mutter"]).unwrap(),
            CliCommand::Mutter
        );
        assert_eq!(
            parse_cli(["dsc-helper", "--version"]).unwrap(),
            CliCommand::Version
        );
        assert_eq!(parse_cli(["dsc-helper", "-V"]).unwrap(), CliCommand::Version);
        assert_eq!(parse_cli(["dsc-helper", "--help"]).unwrap(), CliCommand::Help);
        assert_eq!(
            parse_cli(["dsc-helper", "mutter", "--help"]).unwrap(),
            CliCommand::Help
        );
        assert!(parse_cli(["dsc-helper", "app-icon"]).is_err());
        assert!(parse_cli(["dsc-helper", "mutter", "--unknown"]).is_err());
    }
}
