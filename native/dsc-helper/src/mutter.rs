//! Local CPU-only LLM inference engine backed by `llama-cpp-2` with fixed-prefix KV cache
//! reuse, prompt-injection-safe tokenization, and per-token cooperative abort.

use std::num::NonZeroU32;
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use llama_cpp_2::context::params::LlamaContextParams;
use llama_cpp_2::context::LlamaContext;
use llama_cpp_2::llama_backend::LlamaBackend;
use llama_cpp_2::llama_batch::LlamaBatch;
use llama_cpp_2::model::params::LlamaModelParams;
use llama_cpp_2::model::LlamaModel;
use llama_cpp_2::sampling::LlamaSampler;
use llama_cpp_2::token::LlamaToken;
use llama_cpp_2::vocab::LlamaVocab;
use llama_cpp_2::LogOptions;

use crate::prompt::{
    build_prefix_segments, build_turn_segments, decode_utf8_accumulated, recommended_threads,
    strip_text_stop_trigger, PromptSegment, CONTEXT_SIZE, DEFAULT_TEMPERATURE, DEFAULT_TOP_K,
    DEFAULT_TOP_P, EOT_ASSISTANT_HEADER, MAX_ALLOWED_OUTPUT_TOKENS, MAX_OUTPUT_TOKENS,
};

/// Single sequence ID used in the context KV cache.
const SEQ_ID: i32 = 0;

/// Batch size matching `CONTEXT_SIZE` so prefix and turn decodes fit cleanly.
const BATCH_SIZE: u32 = 512;

/// Structured inference error carrying the IPC `code` expected by `mutter-ko.js` / `mutter-worker.js`.
#[derive(Debug)]
pub struct MutterError {
    pub code: &'static str,
    pub message: String,
}

impl MutterError {
    pub fn no_model(message: impl Into<String>) -> Self {
        Self {
            code: "no-model",
            message: message.into(),
        }
    }

    pub fn failed(message: impl Into<String>) -> Self {
        Self {
            code: "failed",
            message: message.into(),
        }
    }
}

/// Optional per-request overrides for `translate`.
#[derive(Debug, Clone, Copy)]
pub struct TranslateOptions {
    pub temperature: f32,
    pub max_tokens: usize,
    pub seed: Option<u32>,
    pub include_tokens: bool,
}

impl Default for TranslateOptions {
    fn default() -> Self {
        Self {
            temperature: DEFAULT_TEMPERATURE,
            max_tokens: MAX_OUTPUT_TOKENS,
            seed: None,
            include_tokens: false,
        }
    }
}

/// Result of a `translate` call (raw model text; JS host owns `cleanMutter`).
#[derive(Debug)]
pub struct TranslateResult {
    pub text: String,
    pub prompt_tokens: Option<Vec<i32>>,
    pub output_tokens: Option<Vec<i32>>,
}

/// Silence all llama.cpp and ggml C logs so stdout stays strictly reserved for JSON-line IPC.
/// Must be called once before initializing `LlamaBackend`.
pub fn configure_llama_logging() {
    llama_cpp_2::send_logs_to_tracing(LogOptions::default().with_logs_enabled(false));
}

/// Loaded model + context with prefilled system/example prefix KV cache.
///
/// Ownership invariant: `ctx` borrows the heap-allocated `LlamaModel` at `model_ptr`.
/// `Drop` always drops `ctx` before freeing `model_ptr`, and `&mut LlamaModel` is never
/// constructed while `ctx` is alive.
struct LoadedSession {
    path: String,
    ctx: Option<LlamaContext<'static>>,
    model_ptr: *mut LlamaModel,
    prefix_tokens: Vec<LlamaToken>,
    assistant_header_tokens: Vec<LlamaToken>,
    stop_tokens: Vec<LlamaToken>,
    n_ctx: u32,
    n_batch: u32,
}

impl LoadedSession {
    fn load(
        backend: &LlamaBackend,
        model_path: &str,
        threads: i32,
        shutdown: &Arc<AtomicBool>,
    ) -> Result<Self, MutterError> {
        let path = Path::new(model_path);
        if model_path.trim().is_empty() || !path.is_file() {
            return Err(MutterError::no_model(format!(
                "모델 파일을 불러오지 못했습니다: 파일이 없습니다 ({model_path})"
            )));
        }

        // Strict CPU-only parity (`gpu: false`) plus shutdown-aware load cancellation.
        let shutdown_cb = Arc::clone(shutdown);
        let model_params = LlamaModelParams::default()
            .with_n_gpu_layers(0)
            .with_progress_callback(move |_progress| !shutdown_cb.load(Ordering::Relaxed));

        let model = LlamaModel::load_from_file(backend, path, &model_params).map_err(|err| {
            MutterError::no_model(format!("모델 파일을 불러오지 못했습니다: {err}"))
        })?;

        let ctx_params = LlamaContextParams::default()
            .with_n_ctx(NonZeroU32::new(CONTEXT_SIZE))
            .with_n_batch(BATCH_SIZE)
            .with_n_ubatch(BATCH_SIZE)
            .with_n_threads(threads)
            .with_n_threads_batch(threads)
            .with_offload_kqv(false)
            .with_op_offload(false)
            .with_no_perf(true);

        // Pin `LlamaModel` on the heap at a stable address before creating `LlamaContext`.
        let model_ptr = Box::into_raw(Box::new(model));
        let model_ref: &'static LlamaModel = unsafe { &*model_ptr };

        let ctx = match model_ref.new_context(backend, ctx_params) {
            Ok(ctx) => ctx,
            Err(err) => {
                // SAFETY: `ctx` was not created; free the heap-allocated model immediately.
                unsafe { drop(Box::from_raw(model_ptr)) };
                return Err(MutterError::failed(format!(
                    "추론 컨텍스트를 만들지 못했습니다: {err}"
                )));
            }
        };

        let n_ctx = ctx.n_ctx();
        let n_batch = ctx.n_batch().max(1);
        let vocab = model_ref.vocab();

        let prefix_tokens = tokenize_segments(&vocab, &build_prefix_segments());
        let assistant_header_tokens =
            tokenize_segments(&vocab, &[PromptSegment::Special(EOT_ASSISTANT_HEADER)]);
        let stop_tokens = collect_stop_tokens(&vocab);

        let mut session = Self {
            path: model_path.to_string(),
            ctx: Some(ctx),
            model_ptr,
            prefix_tokens,
            assistant_header_tokens,
            stop_tokens,
            n_ctx,
            n_batch,
        };

        if session.prefix_tokens.len() + session.assistant_header_tokens.len() + 8
            >= session.n_ctx as usize
        {
            return Err(MutterError::failed(format!(
                "컨텍스트 크기({})가 고정 프롬프트({})보다 작습니다",
                session.n_ctx,
                session.prefix_tokens.len()
            )));
        }

        // Prefill the static system + 3-example + user-header prefix once into KV cache [0..prefix_len).
        session.prefill_prefix(shutdown)?;
        Ok(session)
    }

    fn model(&self) -> &LlamaModel {
        // SAFETY: `model_ptr` remains valid for the entire lifetime of `&self`.
        unsafe { &*self.model_ptr }
    }

    fn ctx_mut(&mut self) -> &mut LlamaContext<'static> {
        self.ctx
            .as_mut()
            .expect("LoadedSession context must exist while session is alive")
    }

    fn prefill_prefix(&mut self, cancel: &AtomicBool) -> Result<(), MutterError> {
        let prefix = self.prefix_tokens.clone();
        let n_batch = self.n_batch as usize;
        let ctx = self.ctx_mut();
        ctx.clear_kv_cache();
        let completed = decode_tokens_chunked(ctx, &prefix, 0, n_batch, false, cancel)?;
        if !completed {
            return Err(MutterError::failed("프리픽스 프리필이 중단되었습니다"));
        }
        Ok(())
    }

    fn reset_kv_to_prefix(&mut self, cancel: &AtomicBool) -> Result<(), MutterError> {
        let prefix_len = self.prefix_tokens.len() as u32;
        let cleared = self
            .ctx_mut()
            .clear_kv_cache_seq(Some(SEQ_ID as u32), Some(prefix_len), None)
            .unwrap_or(false);
        if !cleared {
            // Defensive fallback if partial KV removal is unsupported by a model's memory layout.
            self.prefill_prefix(cancel)?;
        }
        Ok(())
    }
}

impl Drop for LoadedSession {
    fn drop(&mut self) {
        // Drop `LlamaContext` strictly BEFORE dropping `LlamaModel`.
        self.ctx.take();
        if !self.model_ptr.is_null() {
            // SAFETY: `ctx` has been dropped; no remaining references to `*self.model_ptr`.
            unsafe { drop(Box::from_raw(self.model_ptr)) };
            self.model_ptr = std::ptr::null_mut();
        }
    }
}

/// Stateful single-threaded mutter inference engine.
/// Never loads two models simultaneously (M12: drops old session before loading a new path).
pub struct MutterEngine {
    backend: Option<LlamaBackend>,
    session: Option<LoadedSession>,
    threads: i32,
    shutdown: Arc<AtomicBool>,
    seed_counter: AtomicU64,
}

impl MutterEngine {
    pub fn new(shutdown: Arc<AtomicBool>) -> Self {
        let parallelism = std::thread::available_parallelism()
            .map(usize::from)
            .unwrap_or(4);
        Self {
            backend: None,
            session: None,
            threads: recommended_threads(parallelism),
            shutdown,
            seed_counter: AtomicU64::new(1),
        }
    }

    fn ensure_backend(&mut self) -> Result<(), MutterError> {
        if self.backend.is_none() {
            let backend = LlamaBackend::init().map_err(|err| {
                MutterError::failed(format!("llama 백엔드 초기화에 실패했습니다: {err}"))
            })?;
            self.backend = Some(backend);
        }
        Ok(())
    }

    /// Ensure the model at `model_path` is loaded and its prefix KV cache is warmed.
    /// Reuses the existing session when `model_path` matches; otherwise unloads first.
    pub fn load(&mut self, model_path: &str) -> Result<(), MutterError> {
        if self
            .session
            .as_ref()
            .is_some_and(|session| session.path == model_path)
        {
            return Ok(());
        }

        // Unload existing model BEFORE loading a new one so two 1.5GB models never coexist.
        self.session = None;
        self.ensure_backend()?;
        let backend = self.backend.as_ref().expect("backend initialized");
        let loaded = LoadedSession::load(backend, model_path, self.threads, &self.shutdown)?;
        self.session = Some(loaded);
        Ok(())
    }

    /// Translate one English thought line into raw Korean mutter text.
    /// Does NOT run `cleanMutter` or strip "주인님" (owned by the JS host).
    pub fn translate(
        &mut self,
        model_path: &str,
        text: &str,
        options: TranslateOptions,
        cancel: &AtomicBool,
    ) -> Result<TranslateResult, MutterError> {
        if cancel.load(Ordering::SeqCst) || self.shutdown.load(Ordering::SeqCst) {
            return Ok(TranslateResult {
                text: String::new(),
                prompt_tokens: None,
                output_tokens: None,
            });
        }

        self.load(model_path)?;

        if cancel.load(Ordering::SeqCst) || self.shutdown.load(Ordering::SeqCst) {
            return Ok(TranslateResult {
                text: String::new(),
                prompt_tokens: None,
                output_tokens: None,
            });
        }

        let seed = options.seed.unwrap_or_else(|| self.next_seed());
        let max_tokens = options.max_tokens.clamp(1, MAX_ALLOWED_OUTPUT_TOKENS);
        let session = self.session.as_mut().expect("session loaded");

        // Clear KV cache strictly after the cached prefix [prefix_len, -1).
        session.reset_kv_to_prefix(cancel)?;
        if cancel.load(Ordering::SeqCst) {
            return Ok(TranslateResult {
                text: String::new(),
                prompt_tokens: None,
                output_tokens: None,
            });
        }

        // Tokenize untrusted user text with `parse_special = false` (M12 prompt injection guard).
        let turn_segments = build_turn_segments(text);
        let user_text = match turn_segments[0] {
            PromptSegment::Text(s) => s,
            _ => unreachable!("first turn segment is always PromptSegment::Text"),
        };

        let vocab = session.model().vocab();
        let mut user_tokens = vocab.tokenize(user_text.as_bytes(), false, false);

        // Guard against context overflow even on adversarial inputs.
        let prefix_len = session.prefix_tokens.len();
        let header_len = session.assistant_header_tokens.len();
        let max_user_tokens = (session.n_ctx as usize)
            .saturating_sub(prefix_len + header_len + max_tokens + 1);
        if user_tokens.len() > max_user_tokens {
            user_tokens.truncate(max_user_tokens);
        }

        let mut turn_tokens = Vec::with_capacity(user_tokens.len() + header_len);
        turn_tokens.extend_from_slice(&user_tokens);
        turn_tokens.extend_from_slice(&session.assistant_header_tokens);

        let prompt_tokens = if options.include_tokens {
            let mut full = Vec::with_capacity(prefix_len + turn_tokens.len());
            full.extend(session.prefix_tokens.iter().map(|t| t.0));
            full.extend(turn_tokens.iter().map(|t| t.0));
            Some(full)
        } else {
            None
        };

        let n_vocab = session.model().n_vocab();
        let n_batch = session.n_batch as usize;

        // Decode only the new user turn + assistant header after the cached prefix.
        let decoded_all = decode_tokens_chunked(
            session.ctx_mut(),
            &turn_tokens,
            prefix_len as i32,
            n_batch,
            true,
            cancel,
        )?;
        if !decoded_all || cancel.load(Ordering::SeqCst) {
            return Ok(TranslateResult {
                text: String::new(),
                prompt_tokens,
                output_tokens: if options.include_tokens {
                    Some(Vec::new())
                } else {
                    None
                },
            });
        }

        let mut sampler = build_sampler(options.temperature, n_vocab, seed);
        let mut pos = (prefix_len + turn_tokens.len()) as i32;
        let mut step_batch = LlamaBatch::new(1, 1);
        let mut raw_bytes = Vec::with_capacity(128);
        let mut generated_ids = if options.include_tokens {
            Some(Vec::with_capacity(max_tokens))
        } else {
            None
        };

        for step in 0..max_tokens {
            if cancel.load(Ordering::SeqCst) {
                return Ok(TranslateResult {
                    text: String::new(),
                    prompt_tokens,
                    output_tokens: generated_ids,
                });
            }

            let token = {
                let ctx = session.ctx.as_ref().expect("context exists");
                sampler.sample(ctx, -1)
            };

            let vocab = session.model().vocab();
            if vocab.is_eog(token) || session.stop_tokens.contains(&token) {
                break;
            }

            if let Some(ref mut ids) = generated_ids {
                ids.push(token.0);
            }

            // Accumulate raw bytes; decode UTF-8 once at the end (no mid-Hangul errors).
            vocab.token_to_piece_into(token, &mut raw_bytes, false, None);

            if strip_text_stop_trigger(&mut raw_bytes) {
                break;
            }

            if step + 1 < max_tokens {
                if cancel.load(Ordering::SeqCst) {
                    return Ok(TranslateResult {
                        text: String::new(),
                        prompt_tokens,
                        output_tokens: generated_ids,
                    });
                }

                step_batch.clear();
                step_batch
                    .add(token, pos, &[SEQ_ID], true)
                    .map_err(|err| MutterError::failed(format!("배치 구성 실패: {err}")))?;
                session
                    .ctx_mut()
                    .decode(&mut step_batch)
                    .map_err(|err| MutterError::failed(format!("토큰 디코딩 실패: {err}")))?;
                pos += 1;
            }
        }

        let raw_text = decode_utf8_accumulated(&raw_bytes);
        Ok(TranslateResult {
            text: raw_text,
            prompt_tokens,
            output_tokens: generated_ids,
        })
    }

    fn next_seed(&self) -> u32 {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos() as u64)
            .unwrap_or(0);
        let count = self.seed_counter.fetch_add(1, Ordering::Relaxed);
        let mixed = nanos ^ count.wrapping_mul(0x9E37_79B9_7F4A_7C15);
        ((mixed >> 32) ^ mixed) as u32
    }
}

/// Tokenize typed prompt segments into token IDs, matching `LlamaText.tokenize`:
/// - `Bos` emits `[vocab.bos()]` if valid (`>= 0`).
/// - `Special` tokenizes with `add_special = false, parse_special = true`.
/// - `Text` tokenizes with `add_special = false, parse_special = false`.
fn tokenize_segments(vocab: &LlamaVocab<'_>, segments: &[PromptSegment<'_>]) -> Vec<LlamaToken> {
    let mut tokens = Vec::new();
    for segment in segments {
        match *segment {
            PromptSegment::Bos => {
                let bos = vocab.bos();
                if bos.0 >= 0 {
                    tokens.push(bos);
                }
            }
            PromptSegment::Special(s) => {
                if !s.is_empty() {
                    vocab.tokenize_into(s.as_bytes(), &mut tokens, false, true);
                }
            }
            PromptSegment::Text(s) => {
                if !s.is_empty() {
                    vocab.tokenize_into(s.as_bytes(), &mut tokens, false, false);
                }
            }
        }
    }
    tokens
}

/// Resolve Llama-3 end-of-turn / end-of-text special token IDs in addition to `vocab.is_eog`.
fn collect_stop_tokens(vocab: &LlamaVocab<'_>) -> Vec<LlamaToken> {
    let mut stops = Vec::new();
    for tok in [vocab.eos(), vocab.eot()] {
        if tok.0 >= 0 && !stops.contains(&tok) {
            stops.push(tok);
        }
    }
    for tag in ["<|eot_id|>", "<|end_of_text|>"] {
        let parsed = vocab.tokenize(tag.as_bytes(), false, true);
        if parsed.len() == 1 && !stops.contains(&parsed[0]) {
            stops.push(parsed[0]);
        }
    }
    stops
}

/// Build the sampler chain matching `node-llama-cpp`'s `AddonSampler.cpp`:
/// - `temperature <= 0.0` -> `[greedy]` (deterministic parity verification)
/// - `temperature > 0.0` -> `[top_k(40), top_p(0.95, 1), temp(t), dist(seed)]`
fn build_sampler(temperature: f32, n_vocab: i32, seed: u32) -> LlamaSampler {
    if !temperature.is_finite() || temperature <= 0.0 {
        LlamaSampler::chain([LlamaSampler::greedy()], true)
    } else {
        let top_k = DEFAULT_TOP_K.min(n_vocab.max(1));
        LlamaSampler::chain(
            [
                LlamaSampler::top_k(top_k),
                LlamaSampler::top_p(DEFAULT_TOP_P, 1),
                LlamaSampler::temp(temperature),
                LlamaSampler::dist(seed),
            ],
            true,
        )
    }
}

/// Decode `tokens` into `ctx` starting at `start_pos` in chunks of at most `n_batch`.
/// Returns `Ok(false)` if `cancel` became true before finishing all chunks.
fn decode_tokens_chunked(
    ctx: &mut LlamaContext<'_>,
    tokens: &[LlamaToken],
    start_pos: i32,
    n_batch: usize,
    need_final_logits: bool,
    cancel: &AtomicBool,
) -> Result<bool, MutterError> {
    if tokens.is_empty() {
        return Ok(true);
    }

    let chunk_cap = n_batch.max(1).min(tokens.len());
    let mut batch = LlamaBatch::new(chunk_cap, 1);
    let mut offset = 0usize;

    while offset < tokens.len() {
        if cancel.load(Ordering::SeqCst) {
            return Ok(false);
        }

        let end = (offset + chunk_cap).min(tokens.len());
        let is_last_chunk = end == tokens.len();
        batch.clear();

        for (i, &tok) in tokens[offset..end].iter().enumerate() {
            let pos = start_pos + (offset + i) as i32;
            let logits = need_final_logits && is_last_chunk && (offset + i + 1 == tokens.len());
            batch
                .add(tok, pos, &[SEQ_ID], logits)
                .map_err(|err| MutterError::failed(format!("프롬프트 배치 추가 실패: {err}")))?;
        }

        ctx.decode(&mut batch)
            .map_err(|err| MutterError::failed(format!("프롬프트 디코딩 실패: {err}")))?;
        offset = end;
    }

    Ok(true)
}
