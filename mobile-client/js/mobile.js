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
let cloudSceneState = null;

// バックグラウンドで cloud.glb を事前読み込み
function preloadCloudModel() {
    if (typeof THREE === "undefined" || !THREE.GLTFLoader) return;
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

async function init() {
    if (redirectIfAlreadyReleased()) return;

    preloadCloudModel();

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
    const cloudActor = document.getElementById("cloud-swipe-actor");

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

        // 背景のオーロラ光に抽出した色を反映
        updateAmbientGlow(paletteHex);

        // ステップ1（カード画面）を非表示にして、ステップ2（奥から雲が湧き出る画面）へ
        uploadStage.classList.add("is-hidden");
        cloudReleaseStage.classList.remove("is-launched");
        cloudReleaseStage.classList.add("is-active");

        // 雲位置をリセット（もし2回目の選び直しだった場合）
        cloudActor.style.transition = "none";
        cloudActor.style.transform = "translateY(0) scale(1)";
        cloudActor.style.opacity = "1";

        // 奥から手前へ cloud.glb が浮かび上がってくる演出を開始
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

// 写真を極限までぼかして平均化した「モヤ色（3色）」を抽出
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

                // ポケット保存用の元画像データ
                const dataUrl = canvas.toDataURL("image/jpeg", 0.72);

                // 色抽出用：12x12まで極小縮小して写真を完全にモヤ化・平均化する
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

                const pickBlurredZoneColor = (
                    startRow,
                    endRow,
                    fallbackRgb,
                ) => {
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
                            const weight = 0.4 + sat * 1.8;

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

                    const softR = Math.round(avgR * 0.8 + 255 * 0.2);
                    const softG = Math.round(avgG * 0.8 + 255 * 0.2);
                    const softB = Math.round(avgB * 0.8 + 255 * 0.2);
                    return (softR << 16) | (softG << 8) | softB;
                };

                const colTop = pickBlurredZoneColor(0, 4, [201, 166, 255]);
                const colMid = pickBlurredZoneColor(4, 8, [255, 142, 194]);
                const colBot = pickBlurredZoneColor(8, 12, [255, 224, 150]);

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

// 抽出した3色パレットで cloud.glb モデルを着色するシェーダーマテリアルを生成
function createExtractedCloudMaterial(paletteHex) {
    const cMid = new THREE.Color(paletteHex[0] || 0xff8ec2);
    const cTop = new THREE.Color(paletteHex[1] || 0xc9a6ff);
    const cBot = new THREE.Color(paletteHex[2] || 0xffe49e);

    const cDeep = cTop.clone().multiplyScalar(0.32);
    const cCenterGlow = cBot.clone().lerp(new THREE.Color(0xfff59e), 0.5);

    return new THREE.ShaderMaterial({
        transparent: true,
        uniforms: {
            uColorMid: { value: cMid },
            uColorTop: { value: cTop },
            uColorBot: { value: cBot },
            uColorDeep: { value: cDeep },
            uColorCenter: { value: cCenterGlow },
        },
        vertexShader: `
      varying vec3 vNormalView;
      varying vec3 vViewPos;
      varying vec3 vLocalPos;
      void main() {
        vLocalPos = position;
        vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
        vViewPos = -mvPos.xyz;
        vNormalView = normalize(normalMatrix * normal);
        gl_Position = projectionMatrix * mvPos;
      }
    `,
        fragmentShader: `
      uniform vec3 uColorMid;
      uniform vec3 uColorTop;
      uniform vec3 uColorBot;
      uniform vec3 uColorDeep;
      uniform vec3 uColorCenter;
      varying vec3 vNormalView;
      varying vec3 vViewPos;
      varying vec3 vLocalPos;

      void main() {
        vec3 N = normalize(vNormalView);
        vec3 V = normalize(vViewPos);
        float ndotv = clamp(dot(N, V), 0.0, 1.0);

        float radial = length(vLocalPos.xy);
        float heightFactor = clamp(vLocalPos.y * 0.5 + 0.5, 0.0, 1.0);
        float sideFactor = clamp(-vLocalPos.x * 0.45 + 0.5, 0.0, 1.0);

        vec3 gradCol = mix(uColorBot, uColorMid, smoothstep(0.15, 0.65, heightFactor));
        gradCol = mix(gradCol, uColorTop, smoothstep(0.55, 0.95, heightFactor));

        float deepMask = smoothstep(0.35, 0.95, radial) * smoothstep(0.25, 0.85, sideFactor);
        gradCol = mix(gradCol, uColorDeep, deepMask * 0.72);

        float centerHighlight = smoothstep(0.45, 0.96, ndotv) * (1.0 - smoothstep(0.1, 0.85, radial));
        gradCol = mix(gradCol, uColorCenter, centerHighlight * 0.85);

        float rimSoft = 1.0 - smoothstep(0.12, 0.52, ndotv);
        vec3 whiteHalo = vec3(0.97, 0.97, 1.0);
        vec3 finalCol = mix(gradCol, whiteHalo, rimSoft * 0.78);

        float alpha = smoothstep(0.02, 0.28, ndotv);
        gl_FragColor = vec4(finalCol, mix(0.88, 0.98, alpha));
      }
    `,
    });
}

// 【STEP 2】奥から手前へ cloud.glb が浮かび上がってくる演出
function showCloudEmergingFromDepth(paletteHex) {
    const canvas = document.getElementById("cloud-character-canvas");
    const shadowEl = document.getElementById("cloud-floor-shadow");
    if (!canvas || typeof THREE === "undefined") return;

    // 既存のアニメーションループがあれば停止
    if (cloudSceneState?.animFrameId) {
        cancelAnimationFrame(cloudSceneState.animFrameId);
    }

    const width = 310;
    const height = 290;
    const renderer =
        cloudSceneState?.renderer ||
        new THREE.WebGLRenderer({
            canvas,
            alpha: true,
            antialias: true,
        });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(width, height, false);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(36, width / height, 0.1, 100);
    camera.position.set(0, 0, 6.8);

    const ambientLight = new THREE.AmbientLight(0xffffff, 0.9);
    const dirLight = new THREE.DirectionalLight(0xffffff, 0.6);
    dirLight.position.set(2, 4, 5);
    scene.add(ambientLight, dirLight);

    const cloudRoot = new THREE.Group();
    // 最初は「奥（Z = -9.5、小さいスケール）」に配置し、手前（Z = 0, scale = 1）へ出現させる
    cloudRoot.position.set(0, -0.35, -9.5);
    cloudRoot.scale.setScalar(0.08);
    scene.add(cloudRoot);

    const cloudMaterial = createExtractedCloudMaterial(paletteHex);

    const applyModelToScene = (rawScene) => {
        const model = rawScene.clone(true);
        const box = new THREE.Box3().setFromObject(model);
        const center = box.getCenter(new THREE.Vector3());
        const size = box.getSize(new THREE.Vector3());
        const maxDim = Math.max(size.x, size.y, size.z) || 1;
        const targetScale = 2.95 / maxDim;

        model.position.sub(center);
        model.scale.setScalar(targetScale);

        model.traverse((child) => {
            if (child.isMesh) {
                child.material = cloudMaterial;
            }
        });

        cloudRoot.add(model);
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

    // 斜めの白い2つの目
    const eyeGroup = new THREE.Group();
    eyeGroup.position.set(-0.04, 0.22, 1.38);
    cloudRoot.add(eyeGroup);

    const createSlantedEyeMesh = () => {
        const shape = new THREE.Shape();
        shape.absellipse(0, 0, 0.064, 0.29, 0, Math.PI * 2, false, 0);
        const geo = new THREE.ShapeGeometry(shape, 32);
        const mat = new THREE.MeshBasicMaterial({
            color: 0xffffff,
            transparent: true,
            opacity: 0.98,
        });
        const mesh = new THREE.Mesh(geo, mat);
        mesh.rotation.z = -0.42;
        return mesh;
    };

    const leftEye = createSlantedEyeMesh();
    leftEye.position.set(-0.21, 0.04, 0);

    const rightEye = createSlantedEyeMesh();
    rightEye.position.set(0.18, -0.02, 0.02);

    eyeGroup.add(leftEye, rightEye);

    isCloudReady = true;
    const clock = new THREE.Clock();
    const emergeDuration = 0.95; // 奥から手前へ出てくる時間（秒）

    const state = {
        renderer,
        animFrameId: null,
    };
    cloudSceneState = state;

    const animate = () => {
        state.animFrameId = requestAnimationFrame(animate);
        const t = clock.getElapsedTime();

        // 奥から手前へのイージング（easeOutBack 風のぷわっとした登場）
        const rawProgress = Math.min(1, t / emergeDuration);
        const c1 = 1.35;
        const c3 = c1 + 1;
        const easeOut =
            rawProgress >= 1
                ? 1
                : 1 +
                  c3 * Math.pow(rawProgress - 1, 3) +
                  c1 * Math.pow(rawProgress - 1, 2);

        const zPos = -9.5 * (1 - easeOut);
        const baseScale = Math.max(0.05, easeOut);
        const floatY =
            Math.sin(t * 2.4) * 0.14 * Math.min(1, rawProgress * 1.4);
        const emergeOffsetY = -0.35 * (1 - easeOut);

        cloudRoot.position.set(0, emergeOffsetY + floatY, zPos);
        cloudRoot.scale.setScalar(baseScale);
        cloudRoot.rotation.z = Math.sin(t * 1.4) * 0.04;
        cloudRoot.rotation.y = Math.sin(t * 1.1) * 0.1;

        // 瞬きアニメーション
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

        // 足元の丸い影も奥からの登場と浮遊に連動
        if (shadowEl) {
            const shadowScale = easeOut * (1 - floatY * 0.65);
            shadowEl.style.transform = `scale(${Math.max(0.1, shadowScale).toFixed(3)})`;
            shadowEl.style.opacity = (easeOut * (0.85 - floatY * 0.8)).toFixed(
                2,
            );
        }

        renderer.render(scene, camera);
    };

    animate();
}

// 【STEP 2 → 3】生まれた雲を上の空へスワイプする操作
function setupCloudSwipeGesture() {
    const actor = document.getElementById("cloud-swipe-actor");
    const shadowEl = document.getElementById("cloud-floor-shadow");
    let startY = 0;
    let currentY = 0;
    let isDragging = false;

    const onDown = (clientY) => {
        if (!isCloudReady || isSubmitting) return;
        isDragging = true;
        startY = clientY;
        currentY = 0;
        actor.style.transition = "none";
    };

    const onMove = (clientY) => {
        if (!isDragging) return;
        const diffY = clientY - startY;
        // 上方向へのスワイプ（下方向は少しだけ弾力）
        currentY = diffY < 0 ? diffY : diffY * 0.2;
        const progress = Math.min(1, Math.max(0, -currentY / 260));
        const scale = 1 - progress * 0.35;
        actor.style.transform = `translateY(${currentY}px) scale(${scale})`;

        if (shadowEl) {
            shadowEl.style.opacity = `${Math.max(0, 0.85 - progress * 1.2)}`;
        }
    };

    const onUp = async () => {
        if (!isDragging) return;
        isDragging = false;

        if (currentY < -85 && preparedImageDataUrl && !isSubmitting) {
            // 雲が上の空へ吸い込まれるように飛んでいく
            actor.style.transition =
                "transform 0.55s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.5s ease";
            actor.style.transform = "translateY(-420px) scale(0.22)";
            actor.style.opacity = "0";

            await enterMireaWorldWithLoading();
        } else {
            // 引き戻し
            actor.style.transition =
                "transform 0.38s cubic-bezier(0.22, 1, 0.36, 1)";
            actor.style.transform = "translateY(0) scale(1)";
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

    // 雲が空へ飛び上がった直後にローディング画面を表示
    setTimeout(() => {
        cloudReleaseStage.classList.remove("is-active");
        journeyLoading.classList.add("is-active");
    }, 260);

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

        if (cloudSceneState?.animFrameId) {
            cancelAnimationFrame(cloudSceneState.animFrameId);
        }

        window.location.replace(
            `../exhibition-monitor/dream_map.html?mode=explore&my=${encodeURIComponent(docRef.id)}`,
        );
    } catch (err) {
        console.error("保存エラー:", err);
        isSubmitting = false;
        journeyLoading.classList.remove("is-active");
        cloudReleaseStage.classList.remove("is-launched");
        cloudReleaseStage.classList.add("is-active");

        const actor = document.getElementById("cloud-swipe-actor");
        actor.style.transition = "transform 0.35s ease, opacity 0.35s ease";
        actor.style.transform = "translateY(0) scale(1)";
        actor.style.opacity = "1";

        alert("送信に失敗しました。電波状況を確認してもう一度お試しください。");
    }
}

init();
