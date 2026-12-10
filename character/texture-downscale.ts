// Live2D 텍스처 런타임 다운스케일 및 캔버스 렌더 해상도 픽셀 예산 계산.
// - 원본 4K 파일(assets/model/tex_00~04.png)을 그대로 두고, 설정이 balanced/eco일 때만
//   1장씩 순차 디코드 → 2D canvas로 축소 → 풀해상도 원본만 즉시 해제한다.
// - 축소 결과는 HTMLCanvasElement로 유지해 PIXI TextureGC 재업로드, WebGL 컨텍스트 복구,
//   buildAlpha(투명 영역 터치 판정), WebGL UNPACK_PREMULTIPLY_ALPHA(헤일로 방지)를 모두 지킨다.
//   (대신 2K 축소 canvas가 CPU RAM을 약 85MB 쓰고 GPU VRAM을 약 128MB 줄이는 맞교환이 생긴다.)
import { RENDER_SCALES, TEXTURE_QUALITIES } from "../shared/settings.js";

export type TextureQuality = "original" | "balanced" | "eco";
export type RenderScale = "sharp" | "balanced" | "eco";

const TEXTURE_MAP = new Map<string, { maxSize: number; scale: number }>(
  TEXTURE_QUALITIES.map((item) => [item.key, { maxSize: item.maxSize, scale: item.scale }]),
);
const SCALE_MAP = new Map<string, { mult: number; maxPixels: number }>(
  RENDER_SCALES.map((item) => [item.key, { mult: item.mult, maxPixels: item.maxPixels }]),
);

/** 알 수 없는 텍스처 품질 값은 기본값('original')으로 정리 */
export function normalizeTextureQuality(value: unknown): TextureQuality {
  return value === "balanced" || value === "eco" ? value : "original";
}

/** 알 수 없는 렌더 해상도 값은 기본값('sharp')으로 정리 */
export function normalizeRenderScale(value: unknown): RenderScale {
  return value === "balanced" || value === "eco" ? value : "sharp";
}

/**
 * 텍스처 원본 크기(w×h)와 품질 설정에 따른 축소 목표 크기 계산.
 * 축소가 필요 없으면 null 반환(원본 그대로 사용).
 */
export function computeDownscaleSize(
  width: number,
  height: number,
  quality: unknown,
): { width: number; height: number } | null {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return null;
  const spec = TEXTURE_MAP.get(normalizeTextureQuality(quality));
  if (!spec) return null;
  let targetW = Math.max(1, Math.round(width * spec.scale));
  let targetH = Math.max(1, Math.round(height * spec.scale));
  if (spec.maxSize > 0 && Math.max(targetW, targetH) > spec.maxSize) {
    const ratio = spec.maxSize / Math.max(targetW, targetH);
    targetW = Math.max(1, Math.round(targetW * ratio));
    targetH = Math.max(1, Math.round(targetH * ratio));
  }
  if (targetW >= width && targetH >= height) return null;
  return { width: targetW, height: targetH };
}

/**
 * 캔버스 논리 크기(W×H), 배율 k, 현재 DPR, 렌더 해상도 정책으로 PIXI/Three 렌더 배율 계산.
 * sharp(기본)은 0.10.2와 완전히 같은 dpr * 1.5 * max(1, k)를 반환하고,
 * balanced/eco는 한 변 픽셀 예산(maxPixels)으로 절대 상한을 건다.
 */
export function computeRenderResolution(
  dpr: number,
  k: number,
  W: number,
  H: number,
  scaleKey: unknown,
  baseFactor?: number,
): number {
  const safeDpr = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
  const safeK = Math.max(1, Number.isFinite(k) ? k : 1);
  const spec = SCALE_MAP.get(normalizeRenderScale(scaleKey)) ?? { mult: 1.5, maxPixels: 0 };
  const mult = baseFactor !== undefined ? Math.min(baseFactor, spec.mult) : spec.mult;
  const desired = safeDpr * mult * safeK;
  if (spec.maxPixels <= 0) return desired;
  const side = Math.max(1, W, H);
  return Math.min(desired, spec.maxPixels / side);
}

/** HTMLImageElement로 이미지 URL 불러오기 (Safari/WKWebView 등 createImageBitmap 대체 경로 겸용) */
function loadImageElement(url: string, crossOrigin?: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    if (crossOrigin) img.crossOrigin = crossOrigin;
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Failed to load texture: ${url}`));
    img.src = url;
  });
}

/**
 * 텍스처 URL 한 장을 받아 quality 정책에 따라 축소된 HTMLCanvasElement로 반환.
 * - 원본이 이미 목표 크기 이하면 Image를 그대로 canvas에 복사하지 않고 Image를 돌려주어 불필요한 복사를 피한다.
 * - 풀해상도 ImageBitmap 원본은 canvas에 그린 직후 즉시 close()해 순간 RAM 피크를 억제한다.
 */
export async function loadDownscaledTextureSource(
  url: string,
  quality: TextureQuality,
  options: { crossOrigin?: string } = {},
): Promise<{ source: HTMLCanvasElement | HTMLImageElement; canvas: HTMLCanvasElement | null }> {
  let decoded: ImageBitmap | null = null;
  let fallbackImg: HTMLImageElement | null = null;
  let srcW = 0;
  let srcH = 0;

  if (typeof fetch === "function" && typeof createImageBitmap === "function") {
    try {
      const response = await fetch(url);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const blob = await response.blob();
      decoded = await createImageBitmap(blob);
      srcW = decoded.width;
      srcH = decoded.height;
    } catch {
      decoded?.close?.();
      decoded = null;
    }
  }

  if (!decoded) {
    fallbackImg = await loadImageElement(url, options.crossOrigin);
    srcW = fallbackImg.naturalWidth || fallbackImg.width;
    srcH = fallbackImg.naturalHeight || fallbackImg.height;
  }

  const target = computeDownscaleSize(srcW, srcH, quality);
  if (!target) {
    // 축소 불필요: ImageBitmap은 WebGL UNPACK_PREMULTIPLY_ALPHA 무시 이슈가 있으므로 canvas 1회 복사 후 원본 close,
    // HTMLImageElement는 그대로 반환
    if (fallbackImg) return { source: fallbackImg, canvas: null };
    const canvas = document.createElement("canvas");
    canvas.width = srcW;
    canvas.height = srcH;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      decoded!.close();
      return { source: await loadImageElement(url, options.crossOrigin), canvas: null };
    }
    ctx.drawImage(decoded!, 0, 0);
    decoded!.close();
    return { source: canvas, canvas };
  }

  const canvas = document.createElement("canvas");
  canvas.width = target.width;
  canvas.height = target.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    decoded?.close?.();
    if (fallbackImg) return { source: fallbackImg, canvas: null };
    return { source: await loadImageElement(url, options.crossOrigin), canvas: null };
  }
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(decoded || fallbackImg!, 0, 0, target.width, target.height);
  decoded?.close?.();
  if (fallbackImg) fallbackImg.src = "";
  return { source: canvas, canvas };
}

/**
 * Live2DFactory.live2DModelMiddlewares의 setupEssentials를 대체하는 순차 텍스처 로더 미들웨어 생성.
 * - 텍스처 5장을 병렬 map 대신 1장씩 순차 디코드·축소해 4K 동시 디코드 RAM 스파이크를 억제한다.
 * - 생성한 PIXI.Texture와 canvas를 created 목록에 기록해 rig 정리 시 완전히 파괴할 수 있게 한다.
 */
export function createSequentialSetupEssentials(
  quality: TextureQuality,
  created: { textures: any[]; canvases: HTMLCanvasElement[] },
) {
  return async function setupEssentialsDownscaled(context: any, next: () => Promise<void>) {
    if (!context.settings) throw new TypeError("Missing settings.");
    const live2DModel = context.live2dModel;
    const texturePaths: string[] = context.settings.textures || [];
    const crossOrigin = context.options?.crossOrigin;
    const textures: any[] = [];
    for (const tex of texturePaths) {
      const url = context.settings.resolveURL(tex);
      const { source, canvas } = await loadDownscaledTextureSource(url, quality, { crossOrigin });
      if (canvas) created.canvases.push(canvas);
      const baseTexture = new window.PIXI.BaseTexture(source, {
        alphaMode: window.PIXI.ALPHA_MODES?.UNPACK ?? 1,
      });
      const texture = new window.PIXI.Texture(baseTexture);
      created.textures.push(texture);
      textures.push(texture);
    }
    await next();
    if (context.internalModel) {
      live2DModel.internalModel = context.internalModel;
      live2DModel.emit("modelLoaded", context.internalModel);
    } else {
      throw new TypeError("Missing internal model.");
    }
    live2DModel.textures = textures;
    live2DModel.emit("textureLoaded", live2DModel.textures);
  };
}

/** 다운스케일 로더가 만든 PIXI 텍스처·BaseTexture·축소 canvas를 정리해 CPU·GPU 메모리를 모두 회수한다 */
export function destroyDownscaledTextures(created: { textures: any[]; canvases: HTMLCanvasElement[] }) {
  for (const texture of created.textures.splice(0)) {
    try { texture.destroy?.(true); } catch {}
  }
  for (const canvas of created.canvases.splice(0)) {
    try { canvas.width = 0; canvas.height = 0; } catch {}
  }
}
