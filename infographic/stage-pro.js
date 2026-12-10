// Deterministic high-resolution Full-Body + Bust + Chibi-grounded Live2D Stage for v1.0.0 Production Promo
// Based on infographic/stage.js & character/rig-live2d.ts
window.StagePro = {
  async create(W, H, opts = {}) {
    const BASE = opts.assetBase || "assets/";
    const blinkTimes = opts.blinkTimes || [
      1.35, 4.95, 8.20, 11.15, 13.70, 17.10, 20.65, 24.45,
      27.80, 30.25, 34.10, 37.85, 40.60, 44.30,
    ];

    // Deterministic PRNG (mulberry32)
    let seed = 0x20261001;
    const rand = () => {
      seed |= 0;
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };

    const canvas = document.createElement("canvas");
    canvas.id = "stage-canvas";
    canvas.width = W;
    canvas.height = H;

    const app = new PIXI.Application({
      view: canvas,
      width: W,
      height: H,
      sharedTicker: false,
      autoStart: false,
      backgroundAlpha: 0,
      antialias: true,
      preserveDrawingBuffer: true,
      resolution: 1,
    });

    const model = await PIXI.live2d.Live2DModel.from(BASE + "model/model.model3.json", {
      autoUpdate: false,
      autoInteract: false,
      idleMotionGroup: "Idle",
    });
    app.stage.addChild(model);

    const im = model.internalModel;
    const core = im.coreModel;
    im.eyeBlink = undefined;
    im.breath = undefined;
    core.update();

    const cm = core.getModel();
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    const each = (fn) => {
      for (let i = 0; i < cm.drawables.count; i++) {
        if (cm.drawables.opacities[i] < 0.01) continue;
        const v = im.getDrawableVertices(i);
        for (let k = 0; k < v.length; k += 2) fn(v[k], v[k + 1]);
      }
    };
    each((x, y) => {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    });

    const fullW = maxX - minX;
    const fullH = maxY - minY;
    const cutY = minY + fullH * 0.47;
    let bustMinX = Infinity, bustMaxX = -Infinity;
    each((x, y) => {
      if (y < cutY) {
        if (x < bustMinX) bustMinX = x;
        if (x > bustMaxX) bustMaxX = x;
      }
    });

    const fullScale = Math.min((W * 0.92) / fullW, (H * 0.94) / fullH);
    model.scale.set(fullScale);
    model.x = W / 2 - (minX + fullW / 2) * fullScale;
    model.y = H * 0.03 - minY * fullScale;
    const baseY = model.y;

    // Measure chibi (Clothes2 = 1) bottom so chibi shoes stay planted on the floor shadow (character/rig-live2d.ts:181-189)
    core.setParameterValueById("Clothes2", 1);
    core.update();
    let chibiMaxY = -Infinity;
    each((_x, y) => { if (y > chibiMaxY) chibiMaxY = y; });
    core.setParameterValueById("Clothes2", 0);
    core.update();
    const shoesCanvasY = baseY + maxY * fullScale;
    const chibiDrop = Math.max(0, shoesCanvasY - (baseY + chibiMaxY * fullScale));

    const toCanvas = (x, y) => ({ x: model.x + x * model.scale.x, y: model.y + y * model.scale.y });
    const topPt = toCanvas((minX + maxX) / 2, minY);
    const waistPt = toCanvas((bustMinX + bustMaxX) / 2, cutY);
    const shoesPt = toCanvas((minX + maxX) / 2, maxY);

    const metrics = {
      W, H,
      topY: topPt.y,
      waistY: waistPt.y,
      shoesY: shoesPt.y,
      chibiDrop,
      bodyH: shoesPt.y - topPt.y,
    };

    // Load expressions
    const exp = {};
    await Promise.all(
      ["loading", "heart", "blush", "sweat", "dizzy", "tears", "squint", "smug", "dark"].map(async (f) => {
        try {
          exp[f] = (await (await fetch(`${BASE}model/exp/${f}.exp3.json`)).json()).Parameters || [];
        } catch {
          exp[f] = [];
        }
      })
    );

    const weight = {}, hold = {}, until = {};
    const setExp = (name, on) => { hold[name] = on; };
    const flashExp = (name, ms) => { until[name] = performance.now() + ms; };

    // Smooth outfit / bodyType parameters (key11 glasses, Clothes2 bodyType, etc.)
    const outfitTarget = {};
    const outfitCurrent = {};
    const setOutfit = (paramId, value, instant = false) => {
      outfitTarget[paramId] = value;
      if (instant || !(paramId in outfitCurrent)) outfitCurrent[paramId] = value;
    };

    const gest = { name: null, start: 0, dur: 0, dir: 1 };
    const play = (name, dur, dir) => {
      gest.name = name;
      gest.start = performance.now();
      gest.dur = dur;
      gest.dir = dir || 1;
    };

    let mood = "idle", moodUntil = 0;
    const setMood = (m, ms = 0) => {
      mood = m;
      moodUntil = ms ? performance.now() + ms : 0;
    };

    const pose = { lean: 0, headZ: 0, headY: 0, bodyY: 0 };
    const pose1 = { lean: 0, headZ: 0, headY: 0, bodyY: 0 };
    let lookTarget = null;

    // Korean vowel lip-sync
    const JUNG = "AEAEOEOEOAEEOUOEIUUII";
    let talk = null;
    const startTalk = (text, ms, quiet) => {
      const syl = [];
      const words = String(text).split(/(\s+)/);
      for (const w of words) {
        if (/^\s+$/.test(w)) { syl.push({ v: null, d: 0.065 }); continue; }
        let first = true, prevVowel = false;
        for (const ch of w) {
          const c = ch.charCodeAt(0);
          if (c >= 0xac00 && c <= 0xd7a3) {
            syl.push({ v: JUNG[Math.floor(((c - 0xac00) % 588) / 28)], d: 0.115 + rand() * 0.03, amp: 0.68 + rand() * 0.28, stress: first });
            first = false;
          } else if (/[aeiouy]/i.test(ch)) {
            if (!prevVowel) {
              const l = ch.toLowerCase();
              syl.push({ v: l === "a" ? "A" : l === "e" ? "E" : l === "o" ? "O" : l === "u" ? "U" : "I", d: 0.10 + rand() * 0.03, amp: 0.55 + rand() * 0.3, stress: first });
              first = false;
            }
            prevVowel = true;
            continue;
          } else if (/[.,!?…~。，！？]/.test(ch)) {
            syl.push({ v: null, d: ch === "," ? 0.11 : 0.2 });
          } else if (/[0-9]/.test(ch)) {
            syl.push({ v: "A", d: 0.11, amp: 0.7, stress: first });
            first = false;
          }
          prevVowel = false;
        }
      }
      let total = syl.reduce((s, x) => s + x.d, 0);
      const limit = ((ms || 2500) / 1000) * 0.92;
      if (total > limit && total > 0) {
        const k = limit / total;
        for (const x of syl) x.d *= k;
        total = limit;
      }
      talk = { syl, t0: performance.now(), total, quiet };
    };

    const say = (text, ms = 2400, mutter = false) => { startTalk(text, ms || 2400, mutter); };
    const hush = () => { talk = null; };

    const hash = (n) => { const s = Math.sin(n * 127.1 + 311.7) * 43758.5453; return s - Math.floor(s); };
    const vnoise = (t) => { const i = Math.floor(t), f = t - i, u = f * f * (3 - 2 * f); return (hash(i) * (1 - u) + hash(i + 1) * u) * 2 - 1; };
    const noise = (t, sd) => vnoise(t + sd * 17.31) * 0.72 + vnoise(t * 2.3 + sd * 5.17) * 0.28;
    const S = () => ({ x: 0, v: 0 });
    const spring = (s, target, dt, k, d) => {
      const n = Math.max(1, Math.ceil(dt / 0.008)), h = dt / n;
      for (let i = 0; i < n; i++) {
        s.v += ((target - s.x) * k - s.v * d) * h;
        s.x += s.v * h;
      }
      return s.x;
    };
    const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
    const sstep = (x) => { x = clamp(x, 0, 1); return x * x * x * (x * (x * 6 - 15) + 10); };
    const holdCurve = (p, a = 0.35, b = 0.7) => (p < a ? sstep(p / a) : p > b ? sstep((1 - p) / (1 - b)) : 1);

    const hx = S(), hy = S(), ex = S(), ey = S();
    let energy = 0.65;
    const VOW = ["A", "I", "U", "E", "O"];
    const vowel = { A: 0, I: 0, U: 0, E: 0, O: 0 };
    const VOWEL_EYE_SAFE = { I: 0.45, E: 0.45 };
    let mouthOpen = 0, browKick = 0, nodKick = 0, lastStressIdx = -1;
    let lastT = performance.now();

    im.motionManager.expressionManager = {
      destroy() {},
      update() {
        const now = performance.now();
        const dt = Math.max(0.001, Math.min(0.05, (now - lastT) / 1000));
        lastT = now;
        const T = now / 1000;
        const talking = !!talk;
        const muttering = talking && talk.quiet;
        if (moodUntil && now > moodUntil) { mood = "idle"; moodUntil = 0; }

        const laughing = gest.name === "laugh";
        const eTarget = (mood === "work" ? 0.75 : mood === "wait" ? 0.58 : 0.65) + (talking && !muttering ? 0.28 : 0) + (laughing ? 0.42 : 0);
        energy += (eTarget - energy) * Math.min(1, dt * 1.8);

        let tx = 0, ty = 0.05;
        if (lookTarget) { tx = lookTarget.x; ty = lookTarget.y; }
        else if (muttering) { tx = 0.36; ty = 0.32; }

        spring(ex, tx, dt, 900, 55);
        spring(ey, ty, dt, 900, 55);
        spring(hx, tx * 0.85, dt, 38, 9.5);
        spring(hy, ty * 0.8, dt, 38, 9.5);

        let open = 0;
        for (const k of VOW) vowel[k] *= Math.max(0, 1 - dt * 14);
        if (talk) {
          let tt = (now - talk.t0) / 1000;
          if (tt >= talk.total) talk = null;
          else {
            let i = 0;
            while (i < talk.syl.length && tt > talk.syl[i].d) { tt -= talk.syl[i].d; i++; }
            const s = talk.syl[i];
            if (s && s.v) {
              const p = tt / s.d;
              const env = Math.pow(Math.sin(Math.PI * Math.min(1, p)), 0.7);
              open = env * s.amp * (talk.quiet ? 0.34 : 0.90);
              vowel[s.v] = Math.max(vowel[s.v], open * (VOWEL_EYE_SAFE[s.v] || 1));
              if (s.stress && i !== lastStressIdx) {
                lastStressIdx = i;
                if (!talk.quiet) {
                  browKick = Math.max(browKick, 0.32);
                  if (i % 2 === 0) nodKick = Math.max(nodKick, 0.55);
                }
              }
            }
          }
        }
        mouthOpen += (open - mouthOpen) * Math.min(1, dt * 22);
        browKick *= Math.max(0, 1 - dt * 3.5);
        nodKick *= Math.max(0, 1 - dt * 5);

        const goal = { lean: 0, headZ: 0, headY: 0, bodyY: 0 };
        if (mood === "work") { goal.lean = -7; goal.headY = -4; }
        if (mood === "wait") { goal.lean = -9; goal.headZ = 7.5; goal.headY = 2.5; }
        const pk = Math.min(1, dt * 2.4);
        for (const key in goal) {
          pose1[key] += (goal[key] - pose1[key]) * pk;
          pose[key] += (pose1[key] - pose[key]) * pk;
        }

        let yaw = hx.x * 20 + noise(T * 0.28, 1) * 4.4 * energy;
        let pitch = hy.x * 12 + noise(T * 0.32, 2) * 3.2 * energy + pose.headY - nodKick * 3.5 - mouthOpen * 1.2;
        let roll = noise(T * 0.22, 3) * 5.2 * energy - hx.x * hy.x * 5 + pose.headZ;
        let bodyX = hx.x * 6 + noise(T * 0.16, 4) * 3.4 * energy;
        let bodyZ = roll * 0.42 + noise(T * 0.18, 5) * 2.2 * energy;
        let bodyY = pose.bodyY + Math.sin((T * 2 * Math.PI) / 4.2) * 1.3;
        let lean = pose.lean, smile = 0, eyeSmileAdd = 0, eyeClose = 0, mouthAdd = 0;

        if (gest.name) {
          const p = (now - gest.start) / gest.dur;
          if (p >= 1) gest.name = null;
          else {
            const env = Math.sin(Math.PI * p), d = gest.dir;
            switch (gest.name) {
              case "nod": pitch -= Math.abs(Math.sin(p * Math.PI * 3)) * 9 * env; break;
              case "tilt": roll += 12 * env * d; bodyZ += 4.5 * env * d; smile += 0.85 * env; break;
              case "lean": {
                const h = holdCurve(p, 0.3, 0.72);
                lean -= 10 * h; pitch += 3 * h; roll += 6 * h * d; bodyX += 3 * h * d; smile += 0.6 * h;
                break;
              }
              case "sway": bodyZ += Math.sin(p * Math.PI * 4) * 6.5 * env; roll += Math.sin(p * Math.PI * 4) * 4.5 * env; smile += 0.8 * env; break;
              case "bounce": bodyY += Math.abs(Math.sin(p * Math.PI * 3)) * 6 * env; bodyZ += Math.sin(p * Math.PI * 3) * 4.5 * env; smile += 0.85 * env; break;
              case "laugh":
                eyeSmileAdd += 0.85 * env; eyeClose += env * 0.42; smile += env;
                bodyY += Math.abs(Math.sin(p * Math.PI * 4)) * 4 * env;
                mouthAdd += 0.36 * env;
                break;
            }
          }
        }

        yaw = clamp(yaw, -30, 30); pitch = clamp(pitch, -30, 30); roll = clamp(roll, -30, 30);
        for (const [id, v] of [
          ["AngleX", yaw], ["AngleY", pitch], ["AngleZ", roll],
          ["ParamAngleX", yaw], ["ParamAngleY", pitch], ["ParamAngleZ", roll],
          ["PositionX", clamp(bodyX, -30, 30)], ["PositionY", clamp(bodyY, -30, 30)],
          ["PositionZ", clamp(bodyZ, -30, 30)], ["LeanInput", clamp(lean, -30, 30)],
        ]) core.addParameterValueById(id, v);

        core.addParameterValueById("ParamEyeBallX", clamp(((ex.x - hx.x) * 0.9 + hx.x * 0.2) * 0.58, -0.42, 0.42));
        core.addParameterValueById("ParamEyeBallY", clamp(((ey.x - hy.x) * 0.9 + hy.x * 0.2) * 0.58, -0.28, 0.28));
        core.setParameterValueById("ParamBreath", 0.5 + 0.5 * Math.sin((T * 2 * Math.PI) / 4.2));

        const brow = browKick + noise(T * 0.45, 7) * 0.09 + (mood === "wait" ? 0.22 : 0);
        core.addParameterValueById("ParamBrowLY", clamp(brow, -1, 1));
        core.addParameterValueById("ParamBrowRY", clamp(brow + noise(T * 0.55, 8) * 0.04, -1, 1));
        if (browKick > 0.2) core.addParameterValueById("BrowInnerUp", Math.min(1, browKick * 0.5));

        const openNow = clamp(mouthOpen + mouthAdd, 0, 1);
        if (openNow > 0.01) {
          core.setParameterValueById("ParamMouthOpenY", openNow * 0.88);
          core.addParameterValueById("JawOpen", openNow * 0.42);
          core.setParameterValueById("ParamSilence", 1 - openNow);
          for (const k of VOW) if (vowel[k] > 0.01) core.addParameterValueById("Param" + k, Math.min(1, vowel[k]));
          if (mouthAdd > 0.01) core.addParameterValueById("ParamA", mouthAdd * 0.7);
        }
        const baseSmile = mood === "wait" ? 0.16 : mood === "work" ? 0.24 : 0.44;
        core.addParameterValueById("ParamMouthForm", clamp(baseSmile + smile * 0.36, -1, 1));
        core.addParameterValueById("MouthSmile_L", clamp(baseSmile + smile * 0.45, 0, 1));
        core.addParameterValueById("MouthSmile_R", clamp(baseSmile + smile * 0.45 + noise(T * 0.28, 9) * 0.04, 0, 1));
        const eSmile = clamp((mood === "wait" ? 0.05 : 0.16) + smile * 0.32 + eyeSmileAdd, 0, 1);
        if (eSmile > 0.01) core.addParameterValueById("EyeSmile", eSmile);

        let blinkClose = 0;
        if (!laughing) {
          for (const bt0 of blinkTimes) {
            const bt = T - bt0;
            if (bt >= 0 && bt < 0.22) {
              blinkClose = bt < 0.065 ? bt / 0.065 : bt < 0.095 ? 1 : 1 - (bt - 0.095) / 0.125;
              break;
            }
          }
        }
        const eyeOpen = clamp((mood === "work" ? 0.94 : 0.98) * (1 - blinkClose) * (1 - eyeClose), 0, 1.15);
        core.setParameterValueById("ParamEyeLOpen", eyeOpen);
        core.setParameterValueById("ParamEyeROpen", eyeOpen);

        for (const [name, params] of Object.entries(exp)) {
          const target = hold[name] || (until[name] || 0) > now ? 1 : 0;
          const EYE_SWAP = name === "heart" || name === "squint" || name === "smug" || name === "dizzy";
          const w = (weight[name] = EYE_SWAP ? target : (weight[name] || 0) + (target - (weight[name] || 0)) * Math.min(1, dt * 6.5));
          if (w < 0.01) continue;
          for (const p of params) {
            if (p.Blend === "Multiply") core.multiplyParameterValueById(p.Id, p.Value, w);
            else if (p.Blend === "Add") core.addParameterValueById(p.Id, p.Value, w);
            else core.setParameterValueById(p.Id, p.Value, w);
          }
        }

        // Smooth outfit/bodyType parameters + automatic chibi ground alignment
        for (const [paramId, targetVal] of Object.entries(outfitTarget)) {
          const cur = outfitCurrent[paramId] ?? 0;
          const next = cur + (targetVal - cur) * Math.min(1, dt * 5.2);
          outfitCurrent[paramId] = Math.abs(targetVal - next) < 0.002 ? targetVal : next;
          core.setParameterValueById(paramId, outfitCurrent[paramId]);
        }
        const chibiW = clamp(outfitCurrent.Clothes2 ?? 0, 0, 1);
        model.y = baseY + chibiDrop * chibiW;
      },
    };

    let prevMs = performance.now();
    const step = (nowMs) => {
      const dtMs = Math.max(1, Math.min(50, nowMs - prevMs));
      prevMs = nowMs;
      model.update(dtMs);
      app.renderer.render(app.stage);
    };

    // Warmup 18 frames so physics/hair settle before t=0
    for (let i = 1; i <= 18; i++) {
      window.__setT(-600 + i * (600 / 18));
      step(-600 + i * (600 / 18));
    }
    window.__setT(0);
    prevMs = 0;

    return {
      canvas, model, metrics, step, say, hush, play, setMood, setExp, flashExp, setOutfit,
      look(x, y) { lookTarget = x === null ? null : { x, y }; },
    };
  },
};
