import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
    getAuth,
    signInAnonymously,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
    getFirestore,
    collection,
    addDoc,
    serverTimestamp,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

const firebaseConfig = {
    apiKey: "AIzaSyAlzKMyCT32E_5_JZZI4kHnCut1Qj4I26k",
    authDomain: "mirea-a9dff.firebaseapp.com",
    projectId: "mirea-a9dff",
    storageBucket: "mirea-a9dff.firebasestorage.app",
    messagingSenderId: "387641490559",
    appId: "1:387641490559:web:ab02928bc9afcb958b134a",
    measurementId: "G-WBB27P30W8",
};

function redirectIfAlreadyReleased() {
    const hasReleased = localStorage.getItem("mirea_has_released") === "true";
    const savedId = localStorage.getItem("mirea_my_dream_id");
    if (hasReleased && savedId) {
        window.location.replace(
            `../exhibition-monitor/dream_map.html?mode=explore&my=${encodeURIComponent(savedId)}`,
        );
        return true;
    }
    return false;
}

redirectIfAlreadyReleased();

window.addEventListener("pageshow", () => {
    redirectIfAlreadyReleased();
});

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);

let preparedImageDataUrl = "";
let preparedHexColor = 0xff8ec2;
let preparedColorCss = "#ff8ec2";
let preparedPaletteHex = [0xff8ec2, 0xc9a6ff, 0xffe49e];
let isSubmitting = false;
let isCloudReady = false;

let cachedCloudTemplate = null;
let cloudLoadPromise = null;
let sharedWebGL = null;
let metaballEngine = null;
let metaballAnimFrameId = null;

// スワイプ追従を3D空間内で60fps補間するための状態値
const swipePhysics = {
    targetY: 0,
    currentY: 0,
    targetScale: 1,
    currentScale: 1,
    targetOpacity: 1,
    currentOpacity: 1,
    isLaunched: false,
};

function ensureCloudModelLoaded() {
    if (cachedCloudTemplate) {
        return Promise.resolve(cachedCloudTemplate);
    }
    if (cloudLoadPromise) {
        return cloudLoadPromise;
    }
    if (typeof THREE === "undefined" || !THREE.GLTFLoader) {
        return Promise.resolve(null);
    }

    cloudLoadPromise = new Promise((resolve) => {
        const loader = new THREE.GLTFLoader();
        loader.load(
            "../exhibition-monitor/assets/models/cloud.glb",
            (gltf) => {
                cachedCloudTemplate = gltf.scene;
                resolve(gltf.scene);
            },
            undefined,
            (err) => {
                console.error("cloud.glb load error:", err);
                resolve(null);
            },
        );
    });

    return cloudLoadPromise;
}

function initThreeEngine() {
    const canvas = document.getElementById("cloud-character-canvas");
    if (!canvas || typeof THREE === "undefined") return;

    const width = 310;
    const height = 290;

    const renderer = new THREE.WebGLRenderer({
        canvas,
        alpha: true,
        antialias: true,
        powerPreference: "high-performance",
    });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
    renderer.setSize(width, height, false);
    renderer.setClearColor(0x000000, 0);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(36, width / height, 0.1, 50);
    camera.position.set(0, 0, 6.8);

    const cloudRoot = new THREE.Group();
    scene.add(cloudRoot);

    sharedWebGL = {
        renderer,
        scene,
        camera,
        cloudRoot,
        animFrameId: null,
    };

    ensureCloudModelLoaded();
}

// ローディング用メタボールWebGLを事前初期化（初回表示時のシェーダーコンパイルラグを防止）
function initMetaballEngine() {
    const canvas = document.getElementById("metaball-loader-canvas");
    if (!canvas) return;

    const width = 240;
    const height = 88;
    const dpr = Math.min(window.devicePixelRatio || 1, 1.35);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);

    const gl = canvas.getContext("webgl", {
        alpha: true,
        antialias: false,
        depth: false,
        stencil: false,
        powerPreference: "high-performance",
    });
    if (!gl) return;

    const vsSource = `
    attribute vec2 aPosition;
    varying vec2 vUv;
    void main() {
      vUv = aPosition * 0.5 + 0.5;
      gl_Position = vec4(aPosition, 0.0, 1.0);
    }
  `;

    // 動画（5.0秒完結）のコマ送り動作とカラーを忠実に再現したメタボールシェーダー
    const fsSource = `
    precision mediump float;
    varying vec2 vUv;
    uniform float uTime;
    uniform vec2 uResolution;

    float easeOutCubic(float x) {
      return 1.0 - pow(1.0 - clamp(x, 0.0, 1.0), 3.0);
    }

    float easeInOutSine(float x) {
      return -(cos(3.14159265 * clamp(x, 0.0, 1.0)) - 1.0) * 0.5;
    }

    void main() {
      vec2 p = (vUv - 0.5) * vec2(uResolution.x / uResolution.y, 1.0);
      float t = clamp(uTime, 0.0, 5.0);

      // 1) 0.0s〜1.15s: 中央に1つの丸が大きく膨らんで出現
      float introGrow = easeOutCubic(t / 0.85);

      // 2) 1.15s〜1.75s: 中央から左右へ3つの独立した丸へ分裂
      float splitPhase = easeInOutSine((t - 1.15) / 0.60);

      // 3) 4.65s〜5.0s: 最後に3つの丸がその場で小さく縮んで消える
      float outroShrink = 1.0 - easeInOutSine((t - 4.65) / 0.35);

      // 基本の位置と半径（分裂後は3つが均等に並ぶ）
      float baseSpacing = 0.78 * splitPhase;
      float xL = -baseSpacing;
      float xC = 0.0;
      float xR = baseSpacing;

      // 出現時は大きく(0.32)、分裂後は3つがややコンパクト(0.245)になる
      float rBase = mix(0.32, 0.245, splitPhase) * introGrow * outroShrink;
      float rL = rBase;
      float rC = rBase;
      float rR = rBase;

      // 4) 1.85s〜4.65s: 動画と同じ「左膨張→ウェーブ通過→右膨張→3つ分離→再融合」の有機的ダンス
      if (t > 1.85 && t < 4.65) {
        float w = (t - 1.85) / 2.80; // 0.0 -> 1.0

        // 第1波（w: 0.0〜0.38）: 左が大きく膨らみ中央と融合、右が小さく離れる → 波が右へ抜ける
        float waveA = sin(clamp(w / 0.38, 0.0, 1.0) * 3.14159265);
        float shiftA = sin(clamp(w / 0.38, 0.0, 1.0) * 6.2831853);

        // 第2波（w: 0.36〜0.72）: 右が大きく膨らみ中央と融合、左が小さく離れる → 3つに戻る
        float waveB = sin(clamp((w - 0.36) / 0.36, 0.0, 1.0) * 3.14159265);
        float shiftB = sin(clamp((w - 0.36) / 0.36, 0.0, 1.0) * 6.2831853);

        // 第3波（w: 0.70〜1.00）: 左から右へ再び太く波打ちながら繋がり、最後は3つの独立した丸へ戻る
        float waveC = sin(clamp((w - 0.70) / 0.30, 0.0, 1.0) * 3.14159265);

        // 半径のダイナミックな膨張・収縮（動画の左大・右小／右大・左小を再現）
        rL += (0.075 * waveA - 0.045 * waveB + 0.055 * waveC) * outroShrink;
        rC += (0.032 * waveA + 0.032 * waveB + 0.052 * waveC) * outroShrink;
        rR += (-0.045 * waveA + 0.075 * waveB + 0.048 * waveC) * outroShrink;

        // 中心座標の引き寄せ＆反発（くっつく時は近づき、離れる時は少し外へ逃げる）
        xL += (0.08 * shiftA + 0.06 * waveB + 0.11 * waveC);
        xC += (-0.05 * shiftA + 0.05 * shiftB);
        xR += (-0.06 * waveA - 0.08 * shiftB - 0.11 * waveC);
      }

      // 3つのメタボールのポテンシャル場
      vec2 dL = p - vec2(xL, 0.0);
      vec2 dC = p - vec2(xC, 0.0);
      vec2 dR = p - vec2(xR, 0.0);

      float field =
        (rL * rL) / (dot(dL, dL) + 0.0001) +
        (rC * rC) / (dot(dC, dC) + 0.0001) +
        (rR * rR) / (dot(dR, dR) + 0.0001);

      // 動画と同じく「出現時と3つ整列時は独立した真円、近づいた時だけ水滴のように繋がる」しきい値
      float alpha = smoothstep(0.97, 1.05, field);
      if (alpha <= 0.001) {
        discard;
      }

      // 動画と一致する左の青紫(#8b6ce8)〜中央のライラック(#b570dc)〜右のピンク(#de76c4)グラデーション
      float gx = clamp((p.x + 1.05) / 2.10, 0.0, 1.0);
      vec3 colLeft  = vec3(0.545, 0.424, 0.910);
      vec3 colMid   = vec3(0.710, 0.439, 0.863);
      vec3 colRight = vec3(0.871, 0.463, 0.769);

      vec3 col = mix(colLeft, colMid, smoothstep(0.0, 0.52, gx));
      col = mix(col, colRight, smoothstep(0.48, 1.0, gx));

      gl_FragColor = vec4(col, alpha);
    }
  `;

    const compileShader = (type, src) => {
        const shader = gl.createShader(type);
        gl.shaderSource(shader, src);
        gl.compileShader(shader);
        return shader;
    };

    const prog = gl.createProgram();
    gl.attachShader(prog, compileShader(gl.VERTEX_SHADER, vsSource));
    gl.attachShader(prog, compileShader(gl.FRAGMENT_SHADER, fsSource));
    gl.linkProgram(prog);
    gl.useProgram(prog);

    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(
        gl.ARRAY_BUFFER,
        new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
        gl.STATIC_DRAW,
    );

    const posLoc = gl.getAttribLocation(prog, "aPosition");
    gl.enableVertexAttribArray(posLoc);
    gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);

    const uTimeLoc = gl.getUniformLocation(prog, "uTime");
    const uResLoc = gl.getUniformLocation(prog, "uResolution");

    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);

    // ダミー1フレーム描画でGPUパイプラインを事前ウォームアップ（開始直後のラグをゼロ化）
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.uniform1f(uTimeLoc, 0.0);
    gl.uniform2f(uResLoc, canvas.width, canvas.height);
    gl.drawArrays(gl.TRIANGLES, 0, 6);

    metaballEngine = { gl, canvas, uTimeLoc, uResLoc };
}

async function init() {
    if (redirectIfAlreadyReleased()) return;

    initThreeEngine();
    initMetaballEngine();

    try {
        await signInAnonymously(auth);
    } catch (err) {
        console.warn("Auth notice:", err);
    }

    setupPhotoPicker();
    setupCloudSwipeGesture();
}

function setupPhotoPicker() {
    const photoInput = document.getElementById("dream-photo-input");
    const uploadStage = document.getElementById("upload-stage");
    const cloudReleaseStage = document.getElementById("cloud-release-stage");

    if (!photoInput) return;

    photoInput.addEventListener("change", async (e) => {
        if (redirectIfAlreadyReleased() || isSubmitting) return;

        const file = e.target.files?.[0];
        if (!file) return;

        const { dataUrl, hexNum, cssHex, paletteHex } =
            await processSelectedPhoto(file);
        preparedImageDataUrl = dataUrl;
        preparedHexColor = hexNum;
        preparedColorCss = cssHex;
        preparedPaletteHex = paletteHex;

        updateAmbientGlow(paletteHex);

        uploadStage.classList.add("is-hidden");
        cloudReleaseStage.classList.remove("is-launched");
        cloudReleaseStage.classList.add("is-active");

        swipePhysics.targetY = 0;
        swipePhysics.currentY = 0;
        swipePhysics.targetScale = 1;
        swipePhysics.currentScale = 1;
        swipePhysics.targetOpacity = 1;
        swipePhysics.currentOpacity = 1;
        swipePhysics.isLaunched = false;

        await showCloudEmergingFromDepth(paletteHex);
    });
}

function updateAmbientGlow(paletteHex) {
    const glowTop = document.getElementById("ambient-glow-top");
    const glowBottom = document.getElementById("ambient-glow-bottom");
    const toHexCss = (num) => `#${(num >>> 0).toString(16).padStart(6, "0")}`;

    if (glowTop) {
        glowTop.style.background = `radial-gradient(circle, ${toHexCss(paletteHex[1])}cc 0%, ${toHexCss(paletteHex[0])}55 55%, transparent 80%)`;
        glowTop.classList.add("is-visible");
    }
    if (glowBottom) {
        glowBottom.style.background = `radial-gradient(circle, ${toHexCss(paletteHex[0])}cc 0%, ${toHexCss(paletteHex[2])}55 55%, transparent 80%)`;
        glowBottom.classList.add("is-visible");
    }
}

// RGB ↔ HSL 変換ユーティリティ
function rgbToHsl(r, g, b) {
    r /= 255;
    g /= 255;
    b /= 255;
    const max = Math.max(r, g, b);
    const min = Math.min(r, g, b);
    let h = 0;
    let s = 0;
    const l = (max + min) / 2;

    if (max !== min) {
        const d = max - min;
        s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
        switch (max) {
            case r:
                h = (g - b) / d + (g < b ? 6 : 0);
                break;
            case g:
                h = (b - r) / d + 2;
                break;
            case b:
                h = (r - g) / d + 4;
                break;
        }
        h /= 6;
    }
    return { h: h * 360, s, l };
}

function hslToHexNum(h, s, l) {
    h = ((h % 360) + 360) % 360;
    const c = (1 - Math.abs(2 * l - 1)) * s;
    const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
    const m = l - c / 2;
    let r1 = 0,
        g1 = 0,
        b1 = 0;

    if (h < 60) {
        r1 = c;
        g1 = x;
    } else if (h < 120) {
        r1 = x;
        g1 = c;
    } else if (h < 180) {
        g1 = c;
        b1 = x;
    } else if (h < 240) {
        g1 = x;
        b1 = c;
    } else if (h < 300) {
        r1 = x;
        b1 = c;
    } else {
        r1 = c;
        b1 = x;
    }

    const r = Math.round((r1 + m) * 255);
    const g = Math.round((g1 + m) * 255);
    const b = Math.round((b1 + m) * 255);
    return (r << 16) | (g << 8) | b;
}

// 色相ヒストグラムで主要な3色を独立抽出し、濁りのない綺麗な発色へ整える
function processSelectedPhoto(file) {
    return new Promise((resolve) => {
        const reader = new FileReader();
        reader.onload = (e) => {
            const img = new Image();
            img.onload = () => {
                const size = 220;
                const canvas = document.createElement("canvas");
                canvas.width = size;
                canvas.height = size;
                const ctx = canvas.getContext("2d");

                const minSide = Math.min(img.width, img.height);
                const sx = (img.width - minSide) / 2;
                const sy = (img.height - minSide) / 2;
                ctx.drawImage(img, sx, sy, minSide, minSide, 0, 0, size, size);

                const dataUrl = canvas.toDataURL("image/jpeg", 0.72);

                const sampleSize = 32;
                const sampleCanvas = document.createElement("canvas");
                sampleCanvas.width = sampleSize;
                sampleCanvas.height = sampleSize;
                const sampleCtx = sampleCanvas.getContext("2d");
                sampleCtx.drawImage(canvas, 0, 0, sampleSize, sampleSize);
                const pixels = sampleCtx.getImageData(
                    0,
                    0,
                    sampleSize,
                    sampleSize,
                ).data;

                const binCount = 24;
                const bins = Array.from({ length: binCount }, (_, idx) => ({
                    idx,
                    score: 0,
                    sumH_sin: 0,
                    sumH_cos: 0,
                    sumS: 0,
                    sumL: 0,
                    weightSum: 0,
                }));

                for (let i = 0; i < pixels.length; i += 4) {
                    const r = pixels[i];
                    const g = pixels[i + 1];
                    const b = pixels[i + 2];
                    const { h, s, l } = rgbToHsl(r, g, b);

                    if (l < 0.08 || l > 0.94 || s < 0.08) continue;

                    const clarityWeight =
                        Math.pow(s, 1.8) * (1 - Math.abs(l - 0.55) * 0.7) +
                        0.05;
                    const binIdx = Math.floor(h / (360 / binCount)) % binCount;
                    const rad = (h * Math.PI) / 180;

                    const bin = bins[binIdx];
                    bin.score += clarityWeight;
                    bin.sumH_sin += Math.sin(rad) * clarityWeight;
                    bin.sumH_cos += Math.cos(rad) * clarityWeight;
                    bin.sumS += s * clarityWeight;
                    bin.sumL += l * clarityWeight;
                    bin.weightSum += clarityWeight;
                }

                const sortedBins = bins
                    .filter((b) => b.weightSum > 0)
                    .sort((a, b) => b.score - a.score);

                const cleanColorFromBin = (bin) => {
                    const avgH =
                        ((Math.atan2(bin.sumH_sin, bin.sumH_cos) * 180) /
                            Math.PI +
                            360) %
                        360;
                    const avgS = bin.sumS / bin.weightSum;
                    const avgL = bin.sumL / bin.weightSum;

                    const cleanS = Math.min(0.92, Math.max(0.7, avgS * 1.35));
                    const cleanL = Math.min(
                        0.78,
                        Math.max(0.62, avgL * 0.7 + 0.28),
                    );
                    return { h: avgH, s: cleanS, l: cleanL };
                };

                const pickedHslList = [];

                for (const bin of sortedBins) {
                    const candidate = cleanColorFromBin(bin);
                    const isDistinct = pickedHslList.every((existing) => {
                        const diff = Math.abs(existing.h - candidate.h);
                        const angularDiff = Math.min(diff, 360 - diff);
                        return angularDiff >= 38;
                    });

                    if (isDistinct) {
                        pickedHslList.push(candidate);
                    }
                    if (pickedHslList.length >= 3) break;
                }

                if (pickedHslList.length === 0) {
                    pickedHslList.push(
                        { h: 332, s: 0.85, l: 0.72 },
                        { h: 272, s: 0.78, l: 0.74 },
                        { h: 42, s: 0.88, l: 0.78 },
                    );
                } else {
                    const base = pickedHslList[0];
                    if (pickedHslList.length === 1) {
                        pickedHslList.push({
                            h: (base.h + 34) % 360,
                            s: Math.min(0.9, base.s * 0.95),
                            l: Math.min(0.82, base.l + 0.06),
                        });
                    }
                    if (pickedHslList.length === 2) {
                        pickedHslList.push({
                            h: (base.h - 32 + 360) % 360,
                            s: Math.min(0.92, base.s),
                            l: Math.min(0.84, base.l + 0.08),
                        });
                    }
                }

                const paletteHex = pickedHslList.map((c) =>
                    hslToHexNum(c.h, c.s, c.l),
                );
                const hexNum = paletteHex[0];
                const cssHex = `#${hexNum.toString(16).padStart(6, "0")}`;

                resolve({
                    dataUrl,
                    hexNum,
                    cssHex,
                    paletteHex,
                });
            };
            img.src = e.target.result;
        };
        reader.readAsDataURL(file);
    });
}

// 【内側の本体用マテリアル】不透明で透明感のある美しいグラデーション
function createInnerSolidCloudMaterial(paletteHex) {
    const cMain = new THREE.Color(paletteHex[0] || 0xff8ec2);
    const cSub1 = new THREE.Color(paletteHex[1] || 0xc9a6ff);
    const cSub2 = new THREE.Color(paletteHex[2] || 0xffe49e);

    return new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: true,
        uniforms: {
            uColorMain: { value: cMain },
            uColorSub1: { value: cSub1 },
            uColorSub2: { value: cSub2 },
            uOpacity: { value: 1.0 },
        },
        vertexShader: `
      precision mediump float;
      varying vec3 vNormalView;
      varying vec3 vLocalPos;
      void main() {
        vLocalPos = position;
        vNormalView = normalize(normalMatrix * normal);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
        fragmentShader: `
      precision mediump float;
      uniform vec3 uColorMain;
      uniform vec3 uColorSub1;
      uniform vec3 uColorSub2;
      uniform float uOpacity;
      varying vec3 vNormalView;
      varying vec3 vLocalPos;

      void main() {
        float ndotv = clamp(vNormalView.z, 0.0, 1.0);

        float mix1 = smoothstep(-0.6, 0.6, vLocalPos.x * 0.7 + vLocalPos.y * 0.4);
        float mix2 = smoothstep(-0.5, 0.7, -vLocalPos.x * 0.4 + vLocalPos.y * 0.8);

        vec3 bodyCol = mix(uColorMain, uColorSub1, mix1 * 0.78);
        bodyCol = mix(bodyCol, uColorSub2, mix2 * 0.68);

        float centerGlow = smoothstep(0.55, 0.98, ndotv) * (1.0 - smoothstep(0.0, 0.75, length(vLocalPos.xy)));
        bodyCol = mix(bodyCol, min(bodyCol * 1.15 + vec3(0.08), vec3(1.0)), centerGlow * 0.6);

        float rimSoft = 1.0 - smoothstep(0.25, 0.85, ndotv);
        vec3 finalCol = mix(bodyCol, vec3(0.99, 0.99, 1.0), rimSoft * 0.25);

        gl_FragColor = vec4(finalCol, uOpacity);
      }
    `,
    });
}

// 【外側のベール用マテリアル】周りだけを包む半透明のふわふわオーラ層
function createOuterHaloVeilMaterial(paletteHex) {
    const cMain = new THREE.Color(paletteHex[0] || 0xff8ec2);
    const cSub1 = new THREE.Color(paletteHex[1] || 0xc9a6ff);

    return new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        uniforms: {
            uColorMain: { value: cMain },
            uColorSub1: { value: cSub1 },
            uOpacity: { value: 1.0 },
        },
        vertexShader: `
      precision mediump float;
      varying vec3 vNormalView;
      varying vec3 vLocalPos;
      void main() {
        vLocalPos = position;
        vNormalView = normalize(normalMatrix * normal);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
        fragmentShader: `
      precision mediump float;
      uniform vec3 uColorMain;
      uniform vec3 uColorSub1;
      uniform float uOpacity;
      varying vec3 vNormalView;
      varying vec3 vLocalPos;

      void main() {
        float ndotv = clamp(vNormalView.z, 0.0, 1.0);
        float mixFactor = clamp(vLocalPos.y * 0.5 + 0.5, 0.0, 1.0);

        vec3 tint = mix(uColorMain, uColorSub1, mixFactor);
        vec3 veilCol = mix(tint, vec3(0.99, 0.99, 1.0), 0.58);

        float alpha = smoothstep(0.06, 0.68, ndotv) * 0.34 * uOpacity;
        gl_FragColor = vec4(veilCol, alpha);
      }
    `,
    });
}

function isEyeMesh(mesh, cloudBox) {
    const nameLower = (mesh.name || "").toLowerCase();
    if (
        nameLower.includes("eye") ||
        nameLower.includes("face") ||
        nameLower.includes("hitomi")
    ) {
        return true;
    }
    const meshBox = new THREE.Box3().setFromObject(mesh);
    const meshSize = meshBox.getSize(new THREE.Vector3());
    const cloudSize = cloudBox.getSize(new THREE.Vector3());
    return meshSize.x < cloudSize.x * 0.25 && meshSize.y < cloudSize.y * 0.35;
}

// 【STEP 2】内側不透明＋外側半透明ベールの二層構造で cloud.glb を表示
async function showCloudEmergingFromDepth(paletteHex) {
    const shadowEl = document.getElementById("cloud-floor-shadow");
    if (!sharedWebGL) initThreeEngine();
    if (!sharedWebGL) return;

    const { renderer, scene, camera, cloudRoot } = sharedWebGL;

    if (sharedWebGL.animFrameId) {
        cancelAnimationFrame(sharedWebGL.animFrameId);
        sharedWebGL.animFrameId = null;
    }

    while (cloudRoot.children.length > 0) {
        cloudRoot.remove(cloudRoot.children[0]);
    }

    const rawScene = await ensureCloudModelLoaded();
    if (!rawScene) return;

    const innerMaterial = createInnerSolidCloudMaterial(paletteHex);
    const outerVeilMaterial = createOuterHaloVeilMaterial(paletteHex);
    const pureWhiteEyeMat = new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.96,
    });

    let leftEye = null;
    let rightEye = null;

    const buildFallbackEyes = () => {
        const eyeGroup = new THREE.Group();
        eyeGroup.position.set(-0.04, 0.22, 1.38);

        const shape = new THREE.Shape();
        shape.absellipse(0, 0, 0.064, 0.29, 0, Math.PI * 2, false, 0);
        const geo = new THREE.ShapeGeometry(shape, 16);

        leftEye = new THREE.Mesh(geo, pureWhiteEyeMat);
        leftEye.rotation.z = -0.42;
        leftEye.position.set(-0.21, 0.04, 0);
        leftEye.renderOrder = 4;

        rightEye = new THREE.Mesh(geo, pureWhiteEyeMat);
        rightEye.rotation.z = -0.42;
        rightEye.position.set(0.18, -0.02, 0.02);
        rightEye.renderOrder = 4;

        eyeGroup.add(leftEye, rightEye);
        cloudRoot.add(eyeGroup);
    };

    const innerModel = rawScene.clone(true);
    innerModel.rotation.y = -Math.PI / 2;
    innerModel.updateMatrixWorld(true);

    const box = new THREE.Box3().setFromObject(innerModel);
    const center = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3());
    const maxDim = Math.max(size.x, size.y, size.z) || 1;
    const targetScale = 2.65 / maxDim;

    innerModel.position.sub(center.clone().multiplyScalar(targetScale));
    innerModel.scale.setScalar(targetScale);

    let hasEyeInModel = false;
    innerModel.traverse((child) => {
        if (child.isMesh) {
            if (isEyeMesh(child, box)) {
                hasEyeInModel = true;
                child.material = pureWhiteEyeMat;
                child.renderOrder = 4;
            } else {
                child.material = innerMaterial;
                child.renderOrder = 1;
            }
        }
    });

    const outerVeilModel = rawScene.clone(true);
    outerVeilModel.rotation.y = -Math.PI / 2;
    const veilScale = targetScale * 1.18;
    outerVeilModel.position.sub(center.clone().multiplyScalar(veilScale));
    outerVeilModel.scale.setScalar(veilScale);

    outerVeilModel.traverse((child) => {
        if (child.isMesh) {
            if (isEyeMesh(child, box)) {
                child.visible = false;
            } else {
                child.material = outerVeilMaterial;
                child.renderOrder = 2;
            }
        }
    });

    cloudRoot.add(innerModel, outerVeilModel);

    if (!hasEyeInModel) {
        buildFallbackEyes();
    }

    cloudRoot.position.set(0, -0.2, -2.4);
    cloudRoot.scale.setScalar(0.22);

    isCloudReady = true;
    const startTime = performance.now();
    const emergeDuration = 800;

    const animate = (now) => {
        sharedWebGL.animFrameId = requestAnimationFrame(animate);
        const t = (now - startTime) * 0.001;

        const rawProgress = Math.min(1, (now - startTime) / emergeDuration);
        const easeOut = 1 - Math.pow(1 - rawProgress, 3);

        const lerpSpeed = swipePhysics.isLaunched ? 0.14 : 0.25;
        swipePhysics.currentY +=
            (swipePhysics.targetY - swipePhysics.currentY) * lerpSpeed;
        swipePhysics.currentScale +=
            (swipePhysics.targetScale - swipePhysics.currentScale) * lerpSpeed;
        swipePhysics.currentOpacity +=
            (swipePhysics.targetOpacity - swipePhysics.currentOpacity) *
            lerpSpeed;

        const zPos = -2.4 * (1 - easeOut);
        const baseScale = (0.22 + 0.78 * easeOut) * swipePhysics.currentScale;
        const floatY = Math.sin(t * 2.4) * 0.12 * easeOut;
        const emergeOffsetY = -0.2 * (1 - easeOut);

        cloudRoot.position.set(
            0,
            emergeOffsetY + floatY + swipePhysics.currentY,
            zPos,
        );
        cloudRoot.scale.setScalar(baseScale);
        cloudRoot.rotation.z = Math.sin(t * 1.4) * 0.035;
        cloudRoot.rotation.y = Math.sin(t * 1.1) * 0.08;

        const currentAlpha = easeOut * swipePhysics.currentOpacity;
        innerMaterial.uniforms.uOpacity.value = currentAlpha;
        outerVeilMaterial.uniforms.uOpacity.value = currentAlpha;
        pureWhiteEyeMat.opacity = 0.96 * currentAlpha;

        if (leftEye && rightEye) {
            const blinkCycle = t % 3.2;
            const blinkScaleY =
                blinkCycle > 2.95 && blinkCycle < 3.12
                    ? Math.max(
                          0.12,
                          Math.abs(
                              Math.cos(((blinkCycle - 2.95) / 0.17) * Math.PI),
                          ),
                      )
                    : 1;
            leftEye.scale.y = blinkScaleY;
            rightEye.scale.y = blinkScaleY;
        }

        if (shadowEl) {
            const swipeProgress = Math.min(
                1,
                Math.max(0, swipePhysics.currentY / 3.2),
            );
            const shadowScale =
                easeOut * (1 - floatY * 0.65) * (1 - swipeProgress * 0.5);
            shadowEl.style.transform = `scale3d(${Math.max(0.1, shadowScale).toFixed(3)}, 1, 1)`;
            shadowEl.style.opacity = (
                easeOut *
                (0.85 - floatY * 0.8) *
                (1 - swipeProgress * 1.3)
            ).toFixed(2);
        }

        renderer.render(scene, camera);
    };

    sharedWebGL.animFrameId = requestAnimationFrame(animate);
}

// 【STEP 2 → 3】3D座標を直接操作して60fpsで滑らかにスワイプ
function setupCloudSwipeGesture() {
    const actor = document.getElementById("cloud-swipe-actor");
    let startY = 0;
    let lastDiffY = 0;
    let isDragging = false;

    const onDown = (clientY) => {
        if (!isCloudReady || isSubmitting || swipePhysics.isLaunched) return;
        isDragging = true;
        startY = clientY;
        lastDiffY = 0;
    };

    const onMove = (clientY) => {
        if (!isDragging) return;
        lastDiffY = clientY - startY;
        const clampedPx = lastDiffY < 0 ? lastDiffY : lastDiffY * 0.22;
        const worldY = -clampedPx * 0.013;
        const progress = Math.min(1, Math.max(0, -clampedPx / 260));

        swipePhysics.targetY = worldY;
        swipePhysics.targetScale = 1 - progress * 0.35;
    };

    const onUp = async () => {
        if (!isDragging) return;
        isDragging = false;

        if (lastDiffY < -85 && preparedImageDataUrl && !isSubmitting) {
            swipePhysics.isLaunched = true;
            swipePhysics.targetY = 6.2;
            swipePhysics.targetScale = 0.18;
            swipePhysics.targetOpacity = 0;

            await enterMireaWorldWithLoading();
        } else {
            swipePhysics.targetY = 0;
            swipePhysics.targetScale = 1;
            swipePhysics.targetOpacity = 1;
        }
    };

    actor.addEventListener("pointerdown", (e) => {
        actor.setPointerCapture(e.pointerId);
        onDown(e.clientY);
    });
    actor.addEventListener("pointermove", (e) => onMove(e.clientY));
    actor.addEventListener("pointerup", onUp);
    actor.addEventListener("pointercancel", onUp);
}

// 事前コンパイル済みのメタボールWebGLを60fpsで軽量再生
function startMetaballLoaderAnimation() {
    if (!metaballEngine) initMetaballEngine();
    if (!metaballEngine) return;

    if (metaballAnimFrameId) {
        cancelAnimationFrame(metaballAnimFrameId);
        metaballAnimFrameId = null;
    }

    const { gl, canvas, uTimeLoc, uResLoc } = metaballEngine;
    const startTime = performance.now();

    const renderLoop = (now) => {
        metaballAnimFrameId = requestAnimationFrame(renderLoop);
        const elapsed = (now - startTime) * 0.001;
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
        gl.uniform1f(uTimeLoc, elapsed);
        gl.uniform2f(uResLoc, canvas.width, canvas.height);
        gl.drawArrays(gl.TRIANGLES, 0, 6);
    };

    metaballAnimFrameId = requestAnimationFrame(renderLoop);
}

// 【STEP 3】5秒のローディングを挟んでミレアの世界へ遷移
async function enterMireaWorldWithLoading() {
    if (isSubmitting || redirectIfAlreadyReleased()) return;
    isSubmitting = true;

    const cloudReleaseStage = document.getElementById("cloud-release-stage");
    const journeyLoading = document.getElementById("journey-loading");

    cloudReleaseStage.classList.add("is-launched");

    setTimeout(() => {
        // 裏側で動いていた3D雲の描画ループを停止し、GPUをローディング描画に集中させてラグを完全解消
        if (sharedWebGL?.animFrameId) {
            cancelAnimationFrame(sharedWebGL.animFrameId);
            sharedWebGL.animFrameId = null;
        }

        cloudReleaseStage.classList.remove("is-active");
        journeyLoading.classList.add("is-active");
        startMetaballLoaderAnimation();
    }, 300);

    const minLoadingDuration = new Promise((resolve) =>
        setTimeout(resolve, 5000),
    );

    try {
        const [docRef] = await Promise.all([
            addDoc(collection(db, "dreams"), {
                imageUrl: preparedImageDataUrl,
                colorHex: preparedHexColor,
                colorCss: preparedColorCss,
                paletteHex: preparedPaletteHex,
                createdAt: serverTimestamp(),
            }),
            minLoadingDuration,
        ]);

        localStorage.setItem("mirea_has_released", "true");
        localStorage.setItem("mirea_my_dream_id", docRef.id);

        if (metaballAnimFrameId) {
            cancelAnimationFrame(metaballAnimFrameId);
            metaballAnimFrameId = null;
        }

        window.location.replace(
            `../exhibition-monitor/dream_map.html?mode=explore&my=${encodeURIComponent(docRef.id)}`,
        );
    } catch (err) {
        console.error("保存エラー:", err);
        isSubmitting = false;
        swipePhysics.isLaunched = false;
        swipePhysics.targetY = 0;
        swipePhysics.targetScale = 1;
        swipePhysics.targetOpacity = 1;

        if (metaballAnimFrameId) {
            cancelAnimationFrame(metaballAnimFrameId);
            metaballAnimFrameId = null;
        }

        journeyLoading.classList.remove("is-active");
        cloudReleaseStage.classList.remove("is-launched");
        cloudReleaseStage.classList.add("is-active");
        await showCloudEmergingFromDepth(preparedPaletteHex);

        alert("送信に失敗しました。電波状況を確認してもう一度お試しください。");
    }
}

init();
