// Deterministic offline promo renderer (zero screen capture) for DeepSeek쟝 Plugin v1.0.0
// Usage:
//   node render.mjs --keyframes-only   (fast ~10s inspection of all 5 acts + poster.jpg)
//   node render.mjs --poster           (renders poster.jpg 1920x1080 q92)
//   node render.mjs --video            (renders 46s 1920x1080 30fps DeepSeekHarness_인포그래픽.mp4 + act keyframes)
//   node render.mjs --gif              (renders 16s 800x450 15fps preview.gif <= 6 MB)
//   node render.mjs --all              (renders poster + video + gif)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR = path.resolve(__dirname, '..');
const KF_DIR = path.join(OUT_DIR, 'keyframes');
fs.mkdirSync(KF_DIR, { recursive: true });

const CHROME_CANDIDATES = [
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
];
const CHROME_PATH = CHROME_CANDIDATES.find((p) => fs.existsSync(p));
if (!CHROME_PATH) throw new Error('No headless Chromium (Chrome/Edge) found');

const GIFSICLE_CANDIDATES = [
  path.join(__dirname, 'node_modules', 'gifsicle', 'vendor', 'gifsicle.exe'),
  path.resolve(OUT_DIR, '..', 'promo-v1-sample', 'work', 'gifsicle-bin', 'node_modules', 'gifsicle', 'vendor', 'gifsicle.exe'),
];
const GIFSICLE_PATH = GIFSICLE_CANDIDATES.find((p) => fs.existsSync(p)) || null;

// Serve local assets/ first, falling back to ../assets/ if dropped into repo infographic/
const ASSET_FALLBACK = path.resolve(__dirname, '..', 'assets');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.css': 'text/css; charset=utf-8',
  '.moc3': 'application/octet-stream',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

const args = new Set(process.argv.slice(2));
const modeAll = args.has('--all') || args.size === 0;
const modeKfOnly = args.has('--keyframes-only');
const doPoster = modeAll || modeKfOnly || args.has('--poster');
const doVideo = modeAll || modeKfOnly || args.has('--video');
const doGif = modeAll || args.has('--gif');

// Keyframes covering EVERY act & key sub-beat of the 46s production video
const VIDEO_FPS = 30;
const VIDEO_SECS = 46.0;
const VIDEO_FRAMES = Math.round(VIDEO_SECS * VIDEO_FPS); // 1380 frames
const VIDEO_KEYFRAMES = new Map([
  [105, 'act1_hero.png'],          // 3.50s
  [306, 'act2a_mutter.png'],       // 10.20s
  [378, 'act2b_approval.png'],     // 12.60s
  [444, 'act2c_done_heart.png'],   // 14.80s
  [588, 'act3a_pet_glasses.png'],  // 19.60s
  [684, 'act3b_pet_chibi.png'],    // 22.80s
  [954, 'act4_settings_eco.png'],  // 31.80s
  [1275, 'act5_dark_finale.png'],  // 42.50s
]);

function getFreePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
    s.on('error', reject);
  });
}

function startStaticServer() {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
      const safePath = path.normalize(urlPath).replace(/^(\.\.[/\\])+/, '');
      let fullPath = path.join(__dirname, safePath);
      if (!fs.existsSync(fullPath) && safePath.replace(/\\/g, '/').startsWith('/assets/')) {
        const alt = path.join(ASSET_FALLBACK, safePath.replace(/^[/\\]assets[/\\]/, ''));
        if (alt.startsWith(ASSET_FALLBACK) && fs.existsSync(alt)) fullPath = alt;
      }
      if (!fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
        res.writeHead(404);
        return res.end('Not found');
      }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(fullPath)] || 'application/octet-stream' });
      fs.createReadStream(fullPath).pipe(res);
    });
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
    server.on('error', reject);
  });
}

class CDPClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.id = 0;
    this.pending = new Map();
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve);
      this.ws.addEventListener('error', reject);
    });
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(ev.data.toString());
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(`${msg.error.message} (${msg.error.code})`));
        else resolve(msg.result);
      } else if (msg.method === 'Runtime.exceptionThrown') {
        console.error('[browser:exception]', JSON.stringify(msg.params.exceptionDetails));
      }
    });
  }
  send(method, params = {}) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  close() { try { this.ws.close(); } catch {} }
}

async function waitForCDP(port, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`);
      if (res.ok) {
        const list = await res.json();
        const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
        if (page) return page.webSocketDebuggerUrl;
      }
    } catch {}
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error('Timed out waiting for headless Chrome CDP');
}

async function navigateAndReady(cdp, url) {
  const loadDone = new Promise((resolve) => {
    const onMsg = (ev) => {
      const m = JSON.parse(ev.data.toString());
      if (m.method === 'Page.loadEventFired') {
        cdp.ws.removeEventListener('message', onMsg);
        resolve();
      }
    };
    cdp.ws.addEventListener('message', onMsg);
  });
  await cdp.send('Page.navigate', { url });
  await loadDone;
  const readyRes = await cdp.send('Runtime.evaluate', {
    expression: 'window.__ready',
    awaitPromise: true,
    returnByValue: true,
  });
  if (readyRes.exceptionDetails) {
    throw new Error('window.__ready failed: ' + JSON.stringify(readyRes.exceptionDetails));
  }
  return readyRes.result.value;
}

async function renderPoster(cdp, httpPort) {
  console.log('\n=== Rendering poster.jpg (1920x1080 q92) ===');
  await navigateAndReady(cdp, `http://127.0.0.1:${httpPort}/poster.html`);
  await cdp.send('Runtime.evaluate', { expression: 'window.__frame(0)', awaitPromise: true });
  const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
  const pngTmp = path.join(KF_DIR, 'poster_raw.png');
  const posterPath = path.join(OUT_DIR, 'poster.jpg');
  fs.writeFileSync(pngTmp, Buffer.from(shot.data, 'base64'));
  // Encode crisp high-quality JPEG q92 (ffmpeg -q:v 2 ~ q92-94, or PIL quality=92 subsampling=0)
  execFileSync('python', [
    '-c',
    `from PIL import Image; Image.open(r'${pngTmp}').convert('RGB').save(r'${posterPath}', 'JPEG', quality=92, optimize=True, progressive=True)`,
  ]);
  const bytes = fs.statSync(posterPath).size;
  console.log(`Saved poster.jpg (${(bytes / 1024).toFixed(0)} KB)`);
}

async function renderVideo(cdp, httpPort, kfOnly) {
  console.log(`\n=== Rendering ${kfOnly ? 'Act Keyframes (46s sim)' : '46s 1080p30 Production Video'} ===`);
  const info = await navigateAndReady(cdp, `http://127.0.0.1:${httpPort}/index.html`);
  console.log('Stage metrics:', JSON.stringify(info.metrics));

  const mp4Path = path.join(OUT_DIR, 'DeepSeekHarness_인포그래픽.mp4');
  let ffProc = null;
  if (!kfOnly) {
    ffProc = spawn('ffmpeg', [
      '-y',
      '-f', 'image2pipe',
      '-vcodec', 'png',
      '-framerate', String(VIDEO_FPS),
      '-i', '-',
      '-c:v', 'libx264',
      '-crf', '17',
      '-preset', 'medium',
      '-pix_fmt', 'yuv420p',
      '-movflags', '+faststart',
      mp4Path,
    ], { stdio: ['pipe', 'ignore', 'pipe'] });
    ffProc.stderr.on('data', () => {});
  }

  const t0 = Date.now();
  for (let i = 0; i < VIDEO_FRAMES; i++) {
    const t = i / VIDEO_FPS;
    const ev = await cdp.send('Runtime.evaluate', {
      expression: `window.__frame(${t.toFixed(5)})`,
      awaitPromise: true,
    });
    if (ev.exceptionDetails) throw new Error(`Video frame ${i} failed: ${JSON.stringify(ev.exceptionDetails)}`);

    const kfName = VIDEO_KEYFRAMES.get(i);
    if (!kfOnly || kfName) {
      const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
      const buf = Buffer.from(shot.data, 'base64');
      if (kfName) {
        fs.writeFileSync(path.join(KF_DIR, kfName), buf);
        console.log(`Saved keyframe [${i}/${VIDEO_FRAMES} t=${t.toFixed(2)}s] -> ${kfName} (${(buf.length / 1024).toFixed(0)} KB)`);
      }
      if (ffProc) {
        if (!ffProc.stdin.write(buf)) await new Promise((r) => ffProc.stdin.once('drain', r));
      }
    }
    if (!kfOnly && (i + 1) % 150 === 0) {
      console.log(`Rendered ${i + 1}/${VIDEO_FRAMES} frames (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
    }
  }

  if (ffProc) {
    ffProc.stdin.end();
    await new Promise((resolve, reject) => {
      ffProc.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg mp4 exit ${code}`))));
    });
    const mb = (fs.statSync(mp4Path).size / 1024 / 1024).toFixed(2);
    console.log(`Encoded MP4: ${mp4Path} (${mb} MB, elapsed ${((Date.now() - t0) / 1000).toFixed(1)}s)`);
  }
}

async function renderGif(cdp, httpPort) {
  console.log('\n=== Rendering 16s 800x450 15fps README preview.gif (<= 6.0 MB) ===');
  const t0 = Date.now();
  await navigateAndReady(cdp, `http://127.0.0.1:${httpPort}/preview-gif.html`);

  const FPS = 15, SECS = 16.0, N = Math.round(SECS * FPS); // 240 frames
  const W = 800, H = 450, FRAME_BYTES = W * H * 3;
  const tmpMp4 = path.join(__dirname, '.gif_src.mp4');

  // Render exact 240 frames cleanly into lossless-ish intermediate crf 14 MP4 (or direct scaled rgb24!)
  // Piping directly into ffmpeg scale=800:450 raw rgb24 avoids ANY H.264 chroma/ringing noise!
  const rawTmp = path.join(__dirname, '.gif_raw.rgb');
  const ffScale = spawn('ffmpeg', [
    '-y', '-v', 'error',
    '-f', 'image2pipe', '-vcodec', 'png', '-framerate', String(FPS),
    '-i', '-',
    '-vf', `scale=${W}:${H}:flags=lanczos`,
    '-f', 'rawvideo', '-pix_fmt', 'rgb24',
    rawTmp,
  ], { stdio: ['pipe', 'ignore', 'pipe'] });
  ffScale.stderr.on('data', () => {});

  // Step Live2D at 30fps (480 physics steps) and capture every 2nd frame (240 frames @ 15fps)
  for (let s = 0; s < N * 2; s++) {
    const t = s / (FPS * 2);
    const ev = await cdp.send('Runtime.evaluate', {
      expression: `window.__frame(${t.toFixed(5)})`,
      awaitPromise: true,
    });
    if (ev.exceptionDetails) throw new Error(`GIF step ${s} failed`);
    if (s % 2 === 0) {
      const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
      const buf = Buffer.from(shot.data, 'base64');
      if (!ffScale.stdin.write(buf)) await new Promise((r) => ffScale.stdin.once('drain', r));
      if (((s / 2) + 1) % 60 === 0) {
        console.log(`Captured GIF frame ${(s / 2) + 1}/${N} (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
      }
    }
  }
  ffScale.stdin.end();
  await new Promise((resolve, reject) => {
    ffScale.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg scale exit ${code}`))));
  });

  const raw = fs.readFileSync(rawTmp);
  const nFrames = Math.floor(raw.length / FRAME_BYTES);
  const SPLIT_FRAME = 178; // 11.87s exact Light -> Dark palette boundary

  // Zero-ghost hold stabilization (settled holds only; every transition frame 100% verbatim!)
  const HOLD_WINDOWS = [[1.55, 3.35], [6.15, 7.38], [9.85, 11.40], [13.70, 16.05]];
  const inHold = (t) => HOLD_WINDOWS.some(([a, b]) => t >= a && t <= b);
  const out = Buffer.allocUnsafe(nFrames * FRAME_BYTES);
  const acc = new Uint8Array(FRAME_BYTES);
  let wasHold = false;
  for (let f = 0; f < nFrames; f++) {
    const t = f / FPS;
    const base = f * FRAME_BYTES;
    const src = raw.subarray(base, base + FRAME_BYTES);
    const dst = out.subarray(base, base + FRAME_BYTES);
    const hold = inHold(t);
    if (!hold || !wasHold) {
      src.copy(dst);
      acc.set(src);
    } else {
      for (let i = 0; i < FRAME_BYTES; i += 3) {
        const d = Math.abs(src[i] - acc[i]) + Math.abs(src[i + 1] - acc[i + 1]) + Math.abs(src[i + 2] - acc[i + 2]);
        if (d <= 14) {
          dst[i] = acc[i]; dst[i + 1] = acc[i + 1]; dst[i + 2] = acc[i + 2];
        } else {
          dst[i] = acc[i] = src[i]; dst[i + 1] = acc[i + 1] = src[i + 1]; dst[i + 2] = acc[i + 2] = src[i + 2];
        }
      }
    }
    wasHold = hold;
  }

  const lightRaw = path.join(__dirname, '.gif_light.rgb');
  const darkRaw = path.join(__dirname, '.gif_dark.rgb');
  fs.writeFileSync(lightRaw, out.subarray(0, SPLIT_FRAME * FRAME_BYTES));
  fs.writeFileSync(darkRaw, out.subarray(SPLIT_FRAME * FRAME_BYTES, nFrames * FRAME_BYTES));

  const lightPal = path.join(__dirname, '.pal_light.png');
  const darkPal = path.join(__dirname, '.pal_dark.png');
  const lightGif = path.join(__dirname, '.part_light.gif');
  const darkGif = path.join(__dirname, '.part_dark.gif');
  const gifPath = path.join(OUT_DIR, 'preview.gif');

  const encPart = (rFile, pFile, gOut, colors, bScale) => {
    execFileSync('ffmpeg', [
      '-y', '-v', 'error', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${W}x${H}`, '-r', String(FPS),
      '-i', rFile, '-vf', `palettegen=max_colors=${colors}:stats_mode=diff`, pFile,
    ]);
    execFileSync('ffmpeg', [
      '-y', '-v', 'error', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${W}x${H}`, '-r', String(FPS),
      '-i', rFile, '-i', pFile,
      '-lavfi', `[0:v][1:v] paletteuse=dither=bayer:bayer_scale=${bScale}:diff_mode=rectangle`,
      '-gifflags', '+transdiff+offsetting', gOut,
    ]);
  };

  encPart(lightRaw, lightPal, lightGif, 192, 4);
  encPart(darkRaw, darkPal, darkGif, 192, 4);

  if (GIFSICLE_PATH) {
    let ok = false;
    for (const lossy of [45, 65, 85, 100]) {
      execFileSync(GIFSICLE_PATH, ['-O3', `--lossy=${lossy}`, '--loopcount=0', lightGif, darkGif, '-o', gifPath], { stdio: 'ignore' });
      const bytes = fs.statSync(gifPath).size;
      console.log(`GIF Dual-192c + gifsicle -O3 --lossy=${lossy} => ${(bytes / 1024 / 1024).toFixed(2)} MB`);
      if (bytes <= 6 * 1024 * 1024) { ok = true; break; }
    }
    if (!ok) {
      encPart(lightRaw, lightPal, lightGif, 160, 4);
      encPart(darkRaw, darkPal, darkGif, 160, 4);
      for (const lossy of [75, 95, 115]) {
        execFileSync(GIFSICLE_PATH, ['-O3', `--lossy=${lossy}`, '--loopcount=0', lightGif, darkGif, '-o', gifPath], { stdio: 'ignore' });
        const bytes = fs.statSync(gifPath).size;
        console.log(`GIF Dual-160c + gifsicle -O3 --lossy=${lossy} => ${(bytes / 1024 / 1024).toFixed(2)} MB`);
        if (bytes <= 6 * 1024 * 1024) break;
      }
    }
  } else {
    execFileSync('ffmpeg', ['-y', '-v', 'error', '-i', lightGif, '-i', darkGif, '-filter_complex', '[0:v][1:v]concat=n=2:v=1:a=0', '-loop', '0', gifPath]);
  }

  // Extract 4 verification PNGs from final preview.gif
  for (const [idx, ts] of [[1, '2.40'], [2, '6.50'], [3, '10.50'], [4, '14.60']]) {
    execFileSync('ffmpeg', ['-y', '-v', 'error', '-ss', ts, '-i', gifPath, '-frames:v', '1', path.join(KF_DIR, `gif_preview_${idx}.png`)]);
  }

  for (const p of [rawTmp, lightRaw, darkRaw, lightPal, darkPal, lightGif, darkGif, tmpMp4]) {
    try { fs.unlinkSync(p); } catch {}
  }
  console.log(`Saved preview.gif (${(fs.statSync(gifPath).size / 1024 / 1024).toFixed(2)} MB, elapsed ${((Date.now() - t0) / 1000).toFixed(1)}s)`);
}

async function main() {
  const tAll = Date.now();
  const { server, port: httpPort } = await startStaticServer();
  const cdpPort = await getFreePort();
  const profileDir = path.join(__dirname, '.chrome-profile');
  fs.mkdirSync(profileDir, { recursive: true });

  console.log(`Renderer: ${path.basename(CHROME_PATH)} (--headless=new, ANGLE D3D11 WebGL)`);
  const chrome = spawn(CHROME_PATH, [
    '--headless=new', '--no-first-run', '--no-default-browser-check',
    '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows',
    '--use-gl=angle', '--use-angle=d3d11', '--enable-webgl', '--ignore-gpu-blocklist',
    '--force-device-scale-factor=1', '--window-size=1920,1080', '--hide-scrollbars',
    `--remote-debugging-port=${cdpPort}`, `--user-data-dir=${profileDir}`, 'about:blank',
  ], { stdio: ['ignore', 'ignore', 'ignore'] });

  let cdp = null;
  try {
    const wsUrl = await waitForCDP(cdpPort);
    cdp = new CDPClient(wsUrl);
    await cdp.ready;
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false });

    if (doPoster) await renderPoster(cdp, httpPort);
    if (doVideo) await renderVideo(cdp, httpPort, modeKfOnly);
    if (doGif) await renderGif(cdp, httpPort);
    console.log(`\nALL DONE in ${((Date.now() - tAll) / 1000).toFixed(1)}s`);
  } finally {
    if (cdp) cdp.close();
    try { chrome.kill(); } catch {}
    server.close();
    try { fs.rmSync(profileDir, { recursive: true, force: true }); } catch {}
  }
}

main().catch((err) => { console.error(err); process.exit(1); });
