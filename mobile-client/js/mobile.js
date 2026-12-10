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
let sharedWebGL = null;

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
        cloudMaterial: null,
    };

    if (THREE.GLTFLoader) {
        const loader = new THREE.GLTFLoader();
        loader.load(
            "../exhibition-monitor/assets/models/cloud.glb",
            (gltf) => {
                cachedCloudTemplate = gltf.scene;
            },
            undefined,
            (err) => {
                console.warn("cloud.glb preload warning:", err);
            },
        );
    }
}

async function init() {
    if (redirectIfAlreadyReleased()) return;

    initThreeEngine();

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

        // スワイプ物理状態をリセット
        swipePhysics.targetY = 0;
        swipePhysics.currentY = 0;
        swipePhysics.targetScale = 1;
        swipePhysics.currentScale = 1;
        swipePhysics.targetOpacity = 1;
        swipePhysics.currentOpacity = 1;
        swipePhysics.isLaunched = false;

        showCloudEmergingFromDepth(paletteHex);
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

// 彩度をしっかり保ったまま、写真の3ゾーンから鮮やかで透明感のある色を抽出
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

                const blurSize = 12;
                const blurCanvas = document.createElement("canvas");
                blurCanvas.width = blurSize;
                blurCanvas.height = blurSize;
                const blurCtx = blurCanvas.getContext("2d");
                blurCtx.drawImage(canvas, 0, 0, blurSize, blurSize);
                const blurData = blurCtx.getImageData(
                    0,
                    0,
                    blurSize,
                    blurSize,
                ).data;

                // 彩度が低いピクセルの重みを下げ、鮮やかな色の彩度をブーストして抽出
                const pickVividZoneColor = (startRow, endRow, fallbackRgb) => {
                    let sumR = 0,
                        sumG = 0,
                        sumB = 0,
                        weightTotal = 0;

                    for (let y = startRow; y < endRow; y++) {
                        for (let x = 0; x < blurSize; x++) {
                            const idx = (y * blurSize + x) * 4;
                            const r = blurData[idx];
                            const g = blurData[idx + 1];
                            const b = blurData[idx + 2];
                            const max = Math.max(r, g, b);
                            const min = Math.min(r, g, b);
                            const sat = max === 0 ? 0 : (max - min) / max;
                            // 彩度の高い色を優先的に拾う
                            const weight = 0.15 + Math.pow(sat, 1.5) * 4.0;

                            sumR += r * weight;
                            sumG += g * weight;
                            sumB += b * weight;
                            weightTotal += weight;
                        }
                    }

                    if (weightTotal === 0) {
                        return (
                            (fallbackRgb[0] << 16) |
                            (fallbackRgb[1] << 8) |
                            fallbackRgb[2]
                        );
                    }

                    const avgR = sumR / weightTotal;
                    const avgG = sumG / weightTotal;
                    const avgB = sumB / weightTotal;

                    // 平均化による彩度低下を防ぐため、平均輝度からの差分を1.35倍にブースト
                    const lum = (avgR + avgG + avgB) / 3;
                    const boost = 1.35;
                    const vividR = Math.min(
                        255,
                        Math.max(0, Math.round(lum + (avgR - lum) * boost)),
                    );
                    const vividG = Math.min(
                        255,
                        Math.max(0, Math.round(lum + (avgG - lum) * boost)),
                    );
                    const vividB = Math.min(
                        255,
                        Math.max(0, Math.round(lum + (avgB - lum) * boost)),
                    );

                    return (vividR << 16) | (vividG << 8) | vividB;
                };

                const colTop = pickVividZoneColor(0, 4, [201, 166, 255]);
                const colMid = pickVividZoneColor(4, 8, [255, 142, 194]);
                const colBot = pickVividZoneColor(8, 12, [255, 224, 150]);

                const hexNum = colMid;
                const cssHex = `#${hexNum.toString(16).padStart(6, "0")}`;

                resolve({
                    dataUrl,
                    hexNum,
                    cssHex,
                    paletteHex: [colMid, colTop, colBot],
                });
            };
            img.src = e.target.result;
        };
        reader.readAsDataURL(file);
    });
}

// ミレアの世界と同じ「中心がふんわり色づき、外周に向かって半透明の白オーラに溶ける」シェーダー
function createMireaTranslucentCloudMaterial(paletteHex) {
    const cMid = new THREE.Color(paletteHex[0] || 0xff8ec2);
    const cTop = new THREE.Color(paletteHex[1] || 0xc9a6ff);
    const cBot = new THREE.Color(paletteHex[2] || 0xffe49e);

    return new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        uniforms: {
            uColorMid: { value: cMid },
            uColorTop: { value: cTop },
            uColorBot: { value: cBot },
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
      uniform vec3 uColorMid;
      uniform vec3 uColorTop;
      uniform vec3 uColorBot;
      uniform float uOpacity;
      varying vec3 vNormalView;
      varying vec3 vLocalPos;

      void main() {
        // 正面ほど1.0、輪郭（エッジ）ほど0.0になるフレネル係数
        float ndotv = clamp(vNormalView.z, 0.0, 1.0);

        // 3色がモデルの丸みに沿って柔らかく溶け合うグラデーション
        float gradMix1 = clamp(vLocalPos.x * 0.45 + vLocalPos.y * 0.35 + 0.5, 0.0, 1.0);
        float gradMix2 = clamp(-vLocalPos.x * 0.35 + vLocalPos.y * 0.55 + 0.5, 0.0, 1.0);

        vec3 bodyCol = mix(uColorBot, uColorMid, gradMix1);
        bodyCol = mix(bodyCol, uColorTop, gradMix2 * 0.75);

        // 内側のコア部分は彩度をしっかり保ち、外周に向かって半透明の乳白オーラへ変化
        float innerCore = smoothstep(0.32, 0.88, ndotv);
        vec3 outerAura = mix(bodyCol, vec3(0.98, 0.98, 1.0), 0.68);
        vec3 finalCol = mix(outerAura, bodyCol, innerCore);

        // 輪郭のアルファ値を滑らかに0へ落とし、背景グリッドが透ける半透明感を作る
        float edgeAlpha = smoothstep(0.04, 0.48, ndotv);
        float finalAlpha = mix(0.0, 0.88, edgeAlpha) * uOpacity;

        gl_FragColor = vec4(finalCol, finalAlpha);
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

// 【STEP 2】奥から手前へ cloud.glb が浮かび上がってくる演出
function showCloudEmergingFromDepth(paletteHex) {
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

    cloudRoot.position.set(0, -0.25, -8.5);
    cloudRoot.scale.setScalar(0.08);

    const cloudMaterial = createMireaTranslucentCloudMaterial(paletteHex);
    sharedWebGL.cloudMaterial = cloudMaterial;
    const pureWhiteEyeMat = new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.95,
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

        rightEye = new THREE.Mesh(geo, pureWhiteEyeMat);
        rightEye.rotation.z = -0.42;
        rightEye.position.set(0.18, -0.02, 0.02);

        eyeGroup.add(leftEye, rightEye);
        cloudRoot.add(eyeGroup);
    };

    const applyModelToScene = (rawScene) => {
        const model = rawScene.clone(true);

        model.rotation.y = -Math.PI / 2;
        model.updateMatrixWorld(true);

        const box = new THREE.Box3().setFromObject(model);
        const center = box.getCenter(new THREE.Vector3());
        const size = box.getSize(new THREE.Vector3());
        const maxDim = Math.max(size.x, size.y, size.z) || 1;
        const targetScale = 2.95 / maxDim;

        model.position.sub(center.multiplyScalar(targetScale));
        model.scale.setScalar(targetScale);

        let hasEyeInModel = false;
        model.traverse((child) => {
            if (child.isMesh) {
                if (isEyeMesh(child, box)) {
                    hasEyeInModel = true;
                    child.material = pureWhiteEyeMat;
                    child.renderOrder = 2;
                } else {
                    child.material = cloudMaterial;
                    child.renderOrder = 1;
                }
            }
        });

        cloudRoot.add(model);

        if (!hasEyeInModel) {
            buildFallbackEyes();
        }
    };

    if (cachedCloudTemplate) {
        applyModelToScene(cachedCloudTemplate);
    } else if (THREE.GLTFLoader) {
        const loader = new THREE.GLTFLoader();
        loader.load(
            "../exhibition-monitor/assets/models/cloud.glb",
            (gltf) => {
                cachedCloudTemplate = gltf.scene;
                applyModelToScene(gltf.scene);
            },
            undefined,
            (err) => {
                console.error("cloud.glb load error:", err);
            },
        );
    }

    isCloudReady = true;
    const startTime = performance.now();
    const emergeDuration = 750;

    const animate = (now) => {
        sharedWebGL.animFrameId = requestAnimationFrame(animate);
        const t = (now - startTime) * 0.001;

        // 奥から手前への出現イージング
        const rawProgress = Math.min(1, (now - startTime) / emergeDuration);
        const easeOut = 1 - Math.pow(1 - rawProgress, 3);

        // スワイプ物理値の毎フレーム滑らか補間（Lerp）
        const lerpSpeed = swipePhysics.isLaunched ? 0.14 : 0.24;
        swipePhysics.currentY +=
            (swipePhysics.targetY - swipePhysics.currentY) * lerpSpeed;
        swipePhysics.currentScale +=
            (swipePhysics.targetScale - swipePhysics.currentScale) * lerpSpeed;
        swipePhysics.currentOpacity +=
            (swipePhysics.targetOpacity - swipePhysics.currentOpacity) *
            lerpSpeed;

        const zPos = -8.5 * (1 - easeOut);
        const baseScale = Math.max(0.05, easeOut) * swipePhysics.currentScale;
        const floatY = Math.sin(t * 2.4) * 0.12 * easeOut;
        const emergeOffsetY = -0.25 * (1 - easeOut);

        cloudRoot.position.set(
            0,
            emergeOffsetY + floatY + swipePhysics.currentY,
            zPos,
        );
        cloudRoot.scale.setScalar(baseScale);
        cloudRoot.rotation.z = Math.sin(t * 1.4) * 0.035;
        cloudRoot.rotation.y = Math.sin(t * 1.1) * 0.08;

        cloudMaterial.uniforms.uOpacity.value = swipePhysics.currentOpacity;
        pureWhiteEyeMat.opacity = 0.95 * swipePhysics.currentOpacity;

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

// 【STEP 2 → 3】CSSではなく3D座標を直接操作して60fpsで滑らかにスワイプする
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
        // 画面ピクセルの上スワイプを3D空間のY座標（上方向がプラス）へ滑らかに変換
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
            // 上空へ滑らかに飛び立つ目標値をセット
            swipePhysics.isLaunched = true;
            swipePhysics.targetY = 6.2;
            swipePhysics.targetScale = 0.18;
            swipePhysics.targetOpacity = 0;

            await enterMireaWorldWithLoading();
        } else {
            // 元の浮遊位置へ滑らかに戻る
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

// 【STEP 3】ローディングを挟んでミレアの世界へ遷移
async function enterMireaWorldWithLoading() {
    if (isSubmitting || redirectIfAlreadyReleased()) return;
    isSubmitting = true;

    const cloudReleaseStage = document.getElementById("cloud-release-stage");
    const journeyLoading = document.getElementById("journey-loading");

    cloudReleaseStage.classList.add("is-launched");

    setTimeout(() => {
        cloudReleaseStage.classList.remove("is-active");
        journeyLoading.classList.add("is-active");
    }, 320);

    const minLoadingDuration = new Promise((resolve) =>
        setTimeout(resolve, 2100),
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

        if (sharedWebGL?.animFrameId) {
            cancelAnimationFrame(sharedWebGL.animFrameId);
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

        journeyLoading.classList.remove("is-active");
        cloudReleaseStage.classList.remove("is-launched");
        cloudReleaseStage.classList.add("is-active");

        alert("送信に失敗しました。電波状況を確認してもう一度お試しください。");
    }
}

init();
