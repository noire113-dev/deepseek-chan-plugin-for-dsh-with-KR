// 빌드 산출물입니다. 직접 고치지 말고 소스(character/, plugin/client.ts, shared/)를 고친 뒤 npm run build 하세요.
"use strict";
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

// shared/settings.js
var settings_exports = {};
__export(settings_exports, {
  BODY_TYPES: () => BODY_TYPES,
  FPS_MODES: () => FPS_MODES,
  NATIVE_DEFAULTS: () => NATIVE_DEFAULTS,
  NATIVE_MODES: () => NATIVE_MODES,
  OUTFIT_ITEMS: () => OUTFIT_ITEMS,
  PERF_DEFAULTS: () => PERF_DEFAULTS,
  PERF_ECO_PRESET: () => PERF_ECO_PRESET,
  RENDER_SCALES: () => RENDER_SCALES,
  TEXTURE_QUALITIES: () => TEXTURE_QUALITIES
});
module.exports = __toCommonJS(settings_exports);
var OUTFIT_ITEMS = [
  { key: "glasses", ko: "뿔테 안경", en: "Glasses", param: "key11", on: 1, line: "outfit_glasses" },
  { key: "monocle", ko: "외눈 안경", en: "Monocle", param: "key12", on: 1, line: "outfit_glasses" },
  { key: "skirt", ko: "치마 길이 바꾸기", en: "Change skirt length", param: "Clothes1", on: -1, line: "outfit_skirt_long" },
  { key: "chestClothes", ko: "상의 바꾸기", en: "Change top", param: "Clothes3", on: 1, line: "outfit_chest_cover" },
  { key: "shoesOff", ko: "신발 벗기", en: "Take off shoes", param: "Clothes4", on: 1, line: "outfit_shoes" },
  { key: "tailHide", ko: "꼬리 숨기기", en: "Hide tail", param: "Clothes5", on: -1, line: "outfit_tail" },
  // 동물귀는 파라미터가 아니라 모델 파트(Part159)의 불투명도로 부드럽게 감춘다 (character/index.js의 earHide)
  { key: "earHide", ko: "동물귀 숨기기", en: "Hide animal ears" }
];
var BODY_TYPES = [
  { key: "default", ko: "기본 체형", en: "Default", value: 0 },
  { key: "type1", ko: "체형 1", en: "Body type 1", value: 0.4 },
  { key: "type2", ko: "체형 2 (꼬마)", en: "Body type 2 (chibi)", value: 1 }
];
var TEXTURE_QUALITIES = [
  { key: "original", ko: "원본 (4K · 기본)", en: "Original (4K · default)", maxSize: 0, scale: 1 },
  { key: "balanced", ko: "균형 (최대 2K · VRAM 약 60% 절약)", en: "Balanced (max 2K · ~60% less VRAM)", maxSize: 2048, scale: 1 },
  { key: "eco", ko: "절약 (절반 크기 · VRAM 약 75% 절약)", en: "Eco (half size · ~75% less VRAM)", maxSize: 2048, scale: 0.5 }
];
var RENDER_SCALES = [
  { key: "sharp", ko: "선명 (기본 · 1.5×)", en: "Sharp (default · 1.5x)", mult: 1.5, maxPixels: 0 },
  { key: "balanced", ko: "균형 (최대 1024px)", en: "Balanced (max 1024px)", mult: 1.15, maxPixels: 1024 },
  { key: "eco", ko: "절약 (최대 720px)", en: "Eco (max 720px)", mult: 1, maxPixels: 720 }
];
var FPS_MODES = [
  { key: "unlimited", ko: "제한 없음 (기본 · 모니터 주사율)", en: "Unlimited (default · monitor refresh)", idleFps: 0, activeFps: 0 },
  { key: "adaptive", ko: "적응형 (대기 30fps · 동작 60fps)", en: "Adaptive (30 fps idle · 60 fps active)", idleFps: 30, activeFps: 60 },
  { key: "eco30", ko: "절약 (30fps 고정)", en: "Eco (30 fps cap)", idleFps: 30, activeFps: 30 }
];
var PERF_DEFAULTS = {
  perfPetPrewarm: true,
  perfPetIdleExitMinutes: 0,
  perfTextureQuality: "original",
  perfRenderScale: "sharp",
  perfFpsMode: "unlimited",
  perfMutterIdleMinutes: 0
};
var PERF_ECO_PRESET = {
  perfPetPrewarm: false,
  perfPetIdleExitMinutes: 3,
  perfTextureQuality: "balanced",
  perfRenderScale: "balanced",
  perfFpsMode: "adaptive",
  perfMutterIdleMinutes: 5
};
var NATIVE_MODES = [
  { key: "auto", ko: "자동 (기본 · Windows Rust 네이티브, macOS 기존 엔진)", en: "Auto (default · Rust native on Windows, legacy on macOS)" },
  { key: "on", ko: "켜기 (Rust 네이티브 · 실패 시 자동 폴백)", en: "On (Rust native · auto-fallback on failure)" },
  { key: "off", ko: "끄기 (기존 엔진 고정)", en: "Off (legacy engine only)" }
];
var NATIVE_DEFAULTS = {
  nativeMutter: "auto",
  nativePet: "auto",
  nativeMacosTest: false
};
// Annotate the CommonJS export names for ESM import in node:
0 && (module.exports = {
  BODY_TYPES,
  FPS_MODES,
  NATIVE_DEFAULTS,
  NATIVE_MODES,
  OUTFIT_ITEMS,
  PERF_DEFAULTS,
  PERF_ECO_PRESET,
  RENDER_SCALES,
  TEXTURE_QUALITIES
});
