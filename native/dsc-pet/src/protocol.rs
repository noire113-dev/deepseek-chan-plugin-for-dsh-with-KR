use http::header::{ACCESS_CONTROL_ALLOW_ORIGIN, CACHE_CONTROL, CONTENT_TYPE, ETAG};
use http::{Response, StatusCode};
use percent_encoding::percent_decode_str;
use std::path::{Path, PathBuf};
use std::time::UNIX_EPOCH;

pub const AVATAR_PREFIX: &str = "/__avatar/";
pub const APP_INDEX_PATH: &str = "/__app/index.html";

pub const EMBEDDED_INDEX_HTML: &str = r#"<!doctype html>
<html lang="ko">
<head>
  <meta charset="utf-8">
  <title>DeepSeekChan</title>
  <link rel="stylesheet" href="../character.css">
  <style>html, body { margin: 0; background: transparent; overflow: hidden; }</style>
</head>
<body>
  <script>window.__dscPetMode = true;</script>
  <script src="../dsc.js"></script>
</body>
</html>"#;

/// Platform-specific start URL for the custom `dscpet` protocol (M7).
/// Windows WebView2 serves custom schemes under `http://<scheme>.localhost/...`,
/// while macOS/Unix WKWebView/WebKit serves `<scheme>://localhost/...`.
pub fn start_url() -> &'static str {
    #[cfg(target_os = "windows")]
    {
        "http://dscpet.localhost/__app/index.html"
    }
    #[cfg(not(target_os = "windows"))]
    {
        "dscpet://localhost/__app/index.html"
    }
}

pub fn is_allowed_navigation_url(url: &str) -> bool {
    url.starts_with("http://dscpet.localhost/")
        || url.starts_with("https://dscpet.localhost/")
        || url.starts_with("dscpet://localhost/")
        || url.starts_with("dscpet://assets/")
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum RouteTarget {
    EmbeddedIndex,
    Avatar(String),
    Asset(String),
    NotFound,
}

/// Routes purely by URL path so Windows (`http://dscpet.localhost/...`) and
/// macOS (`dscpet://localhost/...`) behave identically.
pub fn route_path(raw_path: &str) -> RouteTarget {
    let path_only = raw_path
        .split('?')
        .next()
        .unwrap_or("")
        .split('#')
        .next()
        .unwrap_or("");

    if path_only == APP_INDEX_PATH {
        return RouteTarget::EmbeddedIndex;
    }
    if let Some(rel) = path_only.strip_prefix(AVATAR_PREFIX) {
        return if rel.is_empty() {
            RouteTarget::NotFound
        } else {
            RouteTarget::Avatar(rel.to_string())
        };
    }
    if let Some(rel) = path_only.strip_prefix('/') {
        if rel.is_empty() || rel == "__app" || rel.starts_with("__app/") {
            return RouteTarget::NotFound;
        }
        return RouteTarget::Asset(rel.to_string());
    }
    RouteTarget::NotFound
}

/// Strictly percent-decodes and validates a relative URL path against traversal attacks:
/// rejects NUL bytes, backslashes (`\` or `%5c`), drive prefixes / colons (`C:`, ADS),
/// empty segments, `.`, `..`, and leading slashes.
pub fn decode_and_validate_rel(encoded_rel: &str) -> Option<Vec<String>> {
    if encoded_rel.is_empty() || encoded_rel.contains('\0') || encoded_rel.contains('\\') {
        return None;
    }
    let decoded = percent_decode_str(encoded_rel).decode_utf8().ok()?;
    if decoded.is_empty()
        || decoded.starts_with('/')
        || decoded.contains('\0')
        || decoded.contains('\\')
    {
        return None;
    }

    let mut segments = Vec::new();
    for seg in decoded.split('/') {
        if seg.is_empty() || seg == "." || seg == ".." || seg.contains(':') {
            return None;
        }
        segments.push(seg.to_string());
    }
    if segments.is_empty() {
        return None;
    }
    Some(segments)
}

/// Resolves a percent-encoded relative path strictly inside `root` (excluding `root` itself).
/// Defends against `..`, encoded traversal, backslashes, Windows drive prefixes, and symlink escapes.
pub fn resolve_contained_file(root: &Path, encoded_rel: &str) -> Option<PathBuf> {
    if root.as_os_str().is_empty() {
        return None;
    }
    let segments = decode_and_validate_rel(encoded_rel)?;
    let canonical_root = std::fs::canonicalize(root).ok()?;
    if !canonical_root.is_dir() {
        return None;
    }

    let mut candidate = canonical_root.clone();
    for seg in segments {
        candidate.push(seg);
    }

    let canonical_target = std::fs::canonicalize(&candidate).ok()?;
    if !canonical_target.starts_with(&canonical_root) || canonical_target == canonical_root {
        return None;
    }
    if !canonical_target.is_file() {
        return None;
    }
    Some(canonical_target)
}

/// Explicit MIME type mapping (M7).
/// Worker scripts (`dsc-core-worker.js`, `importScripts`) require strict JS MIME types,
/// and stylesheets require `text/css`.
pub fn mime_for_path(path: &Path) -> &'static str {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase());

    match ext.as_deref() {
        Some("html") | Some("htm") => "text/html; charset=utf-8",
        Some("js") | Some("mjs") | Some("cjs") => "text/javascript; charset=utf-8",
        Some("css") => "text/css; charset=utf-8",
        Some("json") => "application/json; charset=utf-8",
        Some("wasm") => "application/wasm",
        Some("png") => "image/png",
        Some("jpg") | Some("jpeg") => "image/jpeg",
        Some("webp") => "image/webp",
        Some("gif") => "image/gif",
        Some("svg") => "image/svg+xml",
        Some("ico") => "image/x-icon",
        Some("woff2") => "font/woff2",
        Some("woff") => "font/woff",
        Some("ttf") => "font/ttf",
        Some("gltf") => "model/gltf+json",
        Some("glb") | Some("vrm") => "model/gltf-binary",
        Some("txt") => "text/plain; charset=utf-8",
        _ => "application/octet-stream",
    }
}

pub fn compute_etag(meta: &std::fs::Metadata) -> String {
    let len = meta.len();
    let (secs, nanos) = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| (d.as_secs(), d.subsec_nanos()))
        .unwrap_or((0, 0));
    format!("\"{len:x}-{secs:x}-{nanos:x}\"")
}

fn build_response(status: StatusCode, mime: &str, etag: Option<&str>, body: Vec<u8>) -> Response<Vec<u8>> {
    let mut builder = Response::builder()
        .status(status)
        .header(CONTENT_TYPE, mime)
        .header(CACHE_CONTROL, "no-cache")
        .header(ACCESS_CONTROL_ALLOW_ORIGIN, "*");
    if let Some(tag) = etag {
        builder = builder.header(ETAG, tag);
    }
    builder
        .body(body)
        .unwrap_or_else(|_| Response::new(Vec::new()))
}

/// Asynchronous handler for the `dscpet` custom protocol.
/// Runs canonicalization and file reads off the main thread so large assets (e.g. 16 MB `model.moc3`)
/// never block UI/cursor handling.
pub async fn handle_protocol_request(
    raw_path: &str,
    assets_root: PathBuf,
    avatar_dir: String,
) -> Response<Vec<u8>> {
    match route_path(raw_path) {
        RouteTarget::EmbeddedIndex => build_response(
            StatusCode::OK,
            "text/html; charset=utf-8",
            Some("\"dsc-pet-index-v1\""),
            EMBEDDED_INDEX_HTML.as_bytes().to_vec(),
        ),
        RouteTarget::Avatar(rel) => {
            if avatar_dir.is_empty() {
                return build_response(StatusCode::NOT_FOUND, "text/plain; charset=utf-8", None, Vec::new());
            }
            serve_contained_file(PathBuf::from(avatar_dir), rel).await
        }
        RouteTarget::Asset(rel) => serve_contained_file(assets_root, rel).await,
        RouteTarget::NotFound => {
            build_response(StatusCode::NOT_FOUND, "text/plain; charset=utf-8", None, Vec::new())
        }
    }
}

async fn serve_contained_file(root: PathBuf, encoded_rel: String) -> Response<Vec<u8>> {
    let resolved = tokio::task::spawn_blocking(move || resolve_contained_file(&root, &encoded_rel))
        .await
        .ok()
        .flatten();

    let Some(file_path) = resolved else {
        return build_response(StatusCode::NOT_FOUND, "text/plain; charset=utf-8", None, Vec::new());
    };

    let meta = match tokio::fs::metadata(&file_path).await {
        Ok(m) => m,
        Err(_) => {
            return build_response(StatusCode::NOT_FOUND, "text/plain; charset=utf-8", None, Vec::new());
        }
    };
    let bytes = match tokio::fs::read(&file_path).await {
        Ok(b) => b,
        Err(_) => {
            return build_response(StatusCode::NOT_FOUND, "text/plain; charset=utf-8", None, Vec::new());
        }
    };

    let mime = mime_for_path(&file_path);
    let etag = compute_etag(&meta);
    build_response(StatusCode::OK, mime, Some(&etag), bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn route_path_matches_app_avatar_and_assets() {
        assert_eq!(route_path("/__app/index.html"), RouteTarget::EmbeddedIndex);
        assert_eq!(route_path("/__app/index.html?v=1"), RouteTarget::EmbeddedIndex);
        assert_eq!(route_path("/__app/secret.txt"), RouteTarget::NotFound);
        assert_eq!(
            route_path("/__avatar/model/body.vrm"),
            RouteTarget::Avatar("model/body.vrm".to_string())
        );
        assert_eq!(route_path("/__avatar/"), RouteTarget::NotFound);
        assert_eq!(
            route_path("/dsc-core-worker.js"),
            RouteTarget::Asset("dsc-core-worker.js".to_string())
        );
        assert_eq!(
            route_path("/model/char.moc3?t=123"),
            RouteTarget::Asset("model/char.moc3".to_string())
        );
        assert_eq!(route_path("/"), RouteTarget::NotFound);
    }

    #[test]
    fn path_traversal_defense_rejects_malicious_inputs() {
        let dir = tempfile::tempdir().unwrap();
        let nested = dir.path().join("model");
        std::fs::create_dir_all(&nested).unwrap();
        let valid = nested.join("test.moc3");
        std::fs::write(&valid, b"moc3").unwrap();

        // Valid relative path succeeds
        assert!(resolve_contained_file(dir.path(), "model/test.moc3").is_some());
        assert!(resolve_contained_file(dir.path(), "model/test%2Emoc3").is_some());

        // Traversal & injection vectors all rejected
        let attacks = [
            "../Cargo.toml",
            "model/../../secret.txt",
            "%2e%2e/secret.txt",
            "model/%2e%2e/%2e%2e/secret.txt",
            "model\\test.moc3",
            "model%5ctest.moc3",
            "model%5Ctest.moc3",
            "C:/Windows/System32/drivers/etc/hosts",
            "C:\\Windows\\win.ini",
            "C:test.moc3",
            "model/test.moc3:ads",
            "/etc/passwd",
            "%2fetc%2fpasswd",
            "model/test.moc3%00.png",
            "model/test.moc3\0.png",
            ".",
            "..",
            "model/",
            "model//test.moc3",
            "",
        ];
        for attack in attacks {
            assert!(
                resolve_contained_file(dir.path(), attack).is_none(),
                "attack should be rejected: {attack:?}"
            );
        }
    }

    #[test]
    fn mime_mapping_covers_all_required_types() {
        assert_eq!(mime_for_path(Path::new("dsc.js")), "text/javascript; charset=utf-8");
        assert_eq!(mime_for_path(Path::new("dsc-core-worker.js")), "text/javascript; charset=utf-8");
        assert_eq!(mime_for_path(Path::new("mod.mjs")), "text/javascript; charset=utf-8");
        assert_eq!(mime_for_path(Path::new("character.css")), "text/css; charset=utf-8");
        assert_eq!(mime_for_path(Path::new("index.html")), "text/html; charset=utf-8");
        assert_eq!(mime_for_path(Path::new("dsc-lines.json")), "application/json; charset=utf-8");
        assert_eq!(mime_for_path(Path::new("texture.png")), "image/png");
        assert_eq!(mime_for_path(Path::new("photo.JPEG")), "image/jpeg");
        assert_eq!(mime_for_path(Path::new("app-icon.ico")), "image/x-icon");
        assert_eq!(mime_for_path(Path::new("avatar.vrm")), "model/gltf-binary");
        assert_eq!(mime_for_path(Path::new("model.moc3")), "application/octet-stream");
        assert_eq!(mime_for_path(Path::new("unknown.xyz")), "application/octet-stream");
    }

    #[tokio::test]
    async fn async_protocol_serves_embedded_index_and_assets_with_headers() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("dsc.js"), "window.__ok = 1;").unwrap();

        let idx = handle_protocol_request("/__app/index.html", dir.path().to_path_buf(), String::new()).await;
        assert_eq!(idx.status(), StatusCode::OK);
        assert_eq!(idx.headers().get(CONTENT_TYPE).unwrap(), "text/html; charset=utf-8");
        assert_eq!(idx.headers().get(CACHE_CONTROL).unwrap(), "no-cache");
        assert!(idx.headers().get(ETAG).is_some());
        let html = String::from_utf8(idx.into_body()).unwrap();
        assert!(html.contains("window.__dscPetMode = true;"));
        assert!(html.contains("../dsc.js"));
        assert!(html.contains("../character.css"));

        let js = handle_protocol_request("/dsc.js", dir.path().to_path_buf(), String::new()).await;
        assert_eq!(js.status(), StatusCode::OK);
        assert_eq!(js.headers().get(CONTENT_TYPE).unwrap(), "text/javascript; charset=utf-8");
        assert_eq!(js.headers().get(CACHE_CONTROL).unwrap(), "no-cache");
        assert!(js.headers().get(ETAG).is_some());

        let missing = handle_protocol_request("/../escape.js", dir.path().to_path_buf(), String::new()).await;
        assert_eq!(missing.status(), StatusCode::NOT_FOUND);

        // Avatar directory containment & disabled fallback
        let avatar_dir = tempfile::tempdir().unwrap();
        std::fs::write(avatar_dir.path().join("char.vrm"), b"vrm-data").unwrap();

        let no_avatar = handle_protocol_request(
            "/__avatar/char.vrm",
            dir.path().to_path_buf(),
            String::new(),
        )
        .await;
        assert_eq!(no_avatar.status(), StatusCode::NOT_FOUND);

        let ok_avatar = handle_protocol_request(
            "/__avatar/char.vrm",
            dir.path().to_path_buf(),
            avatar_dir.path().to_string_lossy().to_string(),
        )
        .await;
        assert_eq!(ok_avatar.status(), StatusCode::OK);
        assert_eq!(ok_avatar.headers().get(CONTENT_TYPE).unwrap(), "model/gltf-binary");
        assert_eq!(ok_avatar.into_body(), b"vrm-data");

        let escape_avatar = handle_protocol_request(
            "/__avatar/../dsc.js",
            dir.path().to_path_buf(),
            avatar_dir.path().to_string_lossy().to_string(),
        )
        .await;
        assert_eq!(escape_avatar.status(), StatusCode::NOT_FOUND);
    }
}
