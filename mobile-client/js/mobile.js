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

async function init() {
    if (redirectIfAlreadyReleased()) return;

    try {
        await signInAnonymously(auth);
    } catch (err) {
        console.warn("Auth notice:", err);
    }

    setupPhotoPicker();
    setupSwipeGesture();
}

function setupPhotoPicker() {
    const photoInput = document.getElementById("dream-photo-input");
    const cloudBtn = document.getElementById("btn-cloud-pick");
    const actionBtn = document.getElementById("btn-file-action");
    const swipeStage = document.getElementById("swipe-stage");
    const swipeOrb = document.getElementById("swipe-orb");
    const swipeOrbImg = document.getElementById("swipe-orb-img");
    const swipeGuideText = document.getElementById("swipe-guide-text");

    if (!photoInput) return;

    photoInput.addEventListener("change", async (e) => {
        if (redirectIfAlreadyReleased()) return;

        const file = e.target.files?.[0];
        if (!file) return;

        const { dataUrl, hexNum, cssHex, paletteHex } =
            await processSelectedPhoto(file);
        preparedImageDataUrl = dataUrl;
        preparedHexColor = hexNum;
        preparedColorCss = cssHex;
        preparedPaletteHex = paletteHex;

        swipeOrbImg.src = dataUrl;
        swipeOrbImg.classList.add("is-ready");
        swipeOrb.classList.add("has-image");
        swipeOrb.style.boxShadow = `0 8px 22px ${cssHex}, inset 0 0 12px #ffffff`;

        cloudBtn.classList.add("is-selected");
        actionBtn.textContent = "写真を変更する";
        actionBtn.classList.add("is-ready");

        swipeStage.classList.remove("is-disabled");
        swipeGuideText.textContent = "上の空へ向かってスワイプして放つ！";
        swipeGuideText.classList.add("is-visible");
    });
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

                    // 幻想的なパステル・モヤ調に少し白を混ぜて柔らかくする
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

function setupSwipeGesture() {
    const stage = document.getElementById("swipe-stage");
    const orb = document.getElementById("swipe-orb");
    let startY = 0;
    let currentY = 0;
    let isDragging = false;
    let hasMoved = false;

    const onDown = (clientY) => {
        if (stage.classList.contains("is-disabled") || isSubmitting) return;
        isDragging = true;
        hasMoved = false;
        startY = clientY;
        currentY = 0;
        orb.style.transition = "none";
    };

    const onMove = (clientY) => {
        if (!isDragging) return;
        const diffY = clientY - startY;
        if (Math.abs(diffY) > 6) {
            hasMoved = true;
        }
        currentY = Math.min(0, diffY);
        const scale = Math.max(0.55, 1 + currentY / 260);
        orb.style.transform = `translateY(${currentY}px) scale(${scale})`;
    };

    const onUp = async () => {
        if (!isDragging) return;
        isDragging = false;

        if (currentY < -75 && preparedImageDataUrl && !isSubmitting) {
            orb.style.transition =
                "transform 0.35s cubic-bezier(0.2, 0.8, 0.2, 1), opacity 0.35s";
            orb.style.transform = "translateY(-220px) scale(0.2)";
            orb.style.opacity = "0";

            await submitDreamToFirebase();
        } else {
            orb.style.transition =
                "transform 0.3s cubic-bezier(0.22, 1, 0.36, 1)";
            orb.style.transform = "translateY(0) scale(1)";
        }
    };

    // スワイプ操作時は label のクリック（ファイル再選択）が誤爆しないよう制御
    orb.addEventListener("click", (e) => {
        if (hasMoved) {
            e.preventDefault();
            hasMoved = false;
        }
    });

    orb.addEventListener("pointerdown", (e) => {
        orb.setPointerCapture(e.pointerId);
        onDown(e.clientY);
    });
    orb.addEventListener("pointermove", (e) => onMove(e.clientY));
    orb.addEventListener("pointerup", onUp);
    orb.addEventListener("pointercancel", onUp);
}

async function submitDreamToFirebase() {
    if (isSubmitting || redirectIfAlreadyReleased()) return;
    isSubmitting = true;

    const sendingOverlay = document.getElementById("sending-overlay");
    const swipeStage = document.getElementById("swipe-stage");

    sendingOverlay.classList.add("is-active");

    try {
        const docRef = await addDoc(collection(db, "dreams"), {
            imageUrl: preparedImageDataUrl,
            colorHex: preparedHexColor,
            colorCss: preparedColorCss,
            paletteHex: preparedPaletteHex,
            createdAt: serverTimestamp(),
        });
        swipeStage.classList.add("is-disabled");

        localStorage.setItem("mirea_has_released", "true");
        localStorage.setItem("mirea_my_dream_id", docRef.id);

        window.location.replace(
            `../exhibition-monitor/dream_map.html?mode=explore&my=${encodeURIComponent(docRef.id)}`,
        );
    } catch (err) {
        console.error("保存エラー:", err);
        isSubmitting = false;
        sendingOverlay.classList.remove("is-active");
        alert("送信に失敗しました。電波状況を確認してもう一度お試しください。");
    }
}

init();
