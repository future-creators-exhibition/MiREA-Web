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

// 彩度をしっかり保ったまま、写真の3ゾーンから鮮やかな色を抽出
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

// 【内側の本体用マテリアル】不透明（透けない）でカラフルな3色グラデーション
function createInnerSolidCloudMaterial(paletteHex) {
    const cMid = new THREE.Color(paletteHex[0] || 0xff8ec2);
    const cTop = new THREE.Color(paletteHex[1] || 0xc9a6ff);
    const cBot = new THREE.Color(paletteHex[2] || 0xffe49e);

    return new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: true,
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
        float ndotv = clamp(vNormalView.z, 0.0, 1.0);

        float gradMix1 = clamp(vLocalPos.x * 0.48 + vLocalPos.y * 0.35 + 0.5, 0.0, 1.0);
        float gradMix2 = clamp(-vLocalPos.x * 0.35 + vLocalPos.y * 0.58 + 0.5, 0.0, 1.0);

        vec3 bodyCol = mix(uColorBot, uColorMid, gradMix1);
        bodyCol = mix(bodyCol, uColorTop, gradMix2 * 0.82);

        // 本体のフチだけ少し柔らかく明るさを足して、外側の半透明ベールと自然に馴染ませる
        float rimSoft = 1.0 - smoothstep(0.25, 0.85, ndotv);
        vec3 finalCol = mix(bodyCol, vec3(0.98, 0.98, 1.0), rimSoft * 0.28);

        // 本体は不透明（uOpacity = 1.0 のとき完全に後ろを遮蔽）
        gl_FragColor = vec4(finalCol, uOpacity);
      }
    `,
    });
}

// 【外側のベール用マテリアル】周りだけを包む半透明のふわふわオーラ層
function createOuterHaloVeilMaterial(paletteHex) {
    const cMid = new THREE.Color(paletteHex[0] || 0xff8ec2);
    const cTop = new THREE.Color(paletteHex[1] || 0xc9a6ff);

    return new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        uniforms: {
            uColorMid: { value: cMid },
            uColorTop: { value: cTop },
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
      uniform float uOpacity;
      varying vec3 vNormalView;
      varying vec3 vLocalPos;

      void main() {
        float ndotv = clamp(vNormalView.z, 0.0, 1.0);
        float mixFactor = clamp(vLocalPos.y * 0.5 + 0.5, 0.0, 1.0);

        // 抽出カラーの淡いパステル＋白を混ぜたシアーなベール色
        vec3 tint = mix(uColorMid, uColorTop, mixFactor);
        vec3 veilCol = mix(tint, vec3(0.99, 0.99, 1.0), 0.62);

        // 外側の輪郭に向かってふんわり消える半透明（グリッドが透ける）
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

    // 1) 内側のくっきり不透明な雲本体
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

    // 2) 外周だけを包む一回り大きな半透明のふわふわベール（1.18倍）
    const outerVeilModel = rawScene.clone(true);
    outerVeilModel.rotation.y = -Math.PI / 2;
    const veilScale = targetScale * 1.18;
    outerVeilModel.position.sub(center.clone().multiplyScalar(veilScale));
    outerVeilModel.scale.setScalar(veilScale);

    outerVeilModel.traverse((child) => {
        if (child.isMesh) {
            if (isEyeMesh(child, box)) {
                // ベール側の目メッシュは非表示にする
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

    // 奥（z = -2.4, scale = 0.22）から手前（z = 0, scale = 1.0）へ浮かび上がる初期値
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
