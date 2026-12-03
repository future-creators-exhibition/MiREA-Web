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

// 1. ページ読み込み直後にチェック
redirectIfAlreadyReleased();

// 2. スマホの「戻る」ボタン（キャッシュ復元）で戻ってきた瞬間にも即ブロックして飛ばす
window.addEventListener("pageshow", () => {
    redirectIfAlreadyReleased();
});

const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);

let preparedImageDataUrl = "";
let preparedHexColor = 0xff8ec2;
let preparedColorCss = "#ff8ec2";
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
    const photoInput = document.getElementById("photo-input");
    const photoPreview = document.getElementById("photo-preview");
    const photoPlaceholder = document.getElementById("photo-placeholder");
    const swipeStage = document.getElementById("swipe-stage");
    const swipeOrb = document.getElementById("swipe-orb");
    const swipeOrbImg = document.getElementById("swipe-orb-img");
    const swipeGuideText = document.getElementById("swipe-guide-text");

    photoInput.addEventListener("change", async (e) => {
        if (redirectIfAlreadyReleased()) return;

        const file = e.target.files?.[0];
        if (!file) return;

        const { dataUrl, hexNum, cssHex } = await processSelectedPhoto(file);
        preparedImageDataUrl = dataUrl;
        preparedHexColor = hexNum;
        preparedColorCss = cssHex;

        photoPreview.src = dataUrl;
        photoPreview.classList.add("is-ready");
        photoPlaceholder.style.display = "none";

        swipeOrbImg.src = dataUrl;
        swipeOrbImg.classList.add("is-ready");
        swipeOrb.style.boxShadow = `0 8px 22px ${cssHex}, inset 0 0 12px #ffffff`;
        swipeStage.classList.remove("is-disabled");
        swipeGuideText.textContent = "上の空へ向かってスワイプして放つ！";
    });
}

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

                const imgData = ctx.getImageData(0, 0, size, size).data;
                let bestR = 255,
                    bestG = 142,
                    bestB = 194;
                let maxScore = -1;

                for (let i = 0; i < imgData.length; i += 16) {
                    const r = imgData[i];
                    const g = imgData[i + 1];
                    const b = imgData[i + 2];
                    const max = Math.max(r, g, b);
                    const min = Math.min(r, g, b);
                    const sat = max === 0 ? 0 : (max - min) / max;
                    const bright = max / 255;
                    if (bright > 0.22 && bright < 0.96) {
                        const score = sat * 1.5 + bright * 0.4;
                        if (score > maxScore) {
                            maxScore = score;
                            bestR = r;
                            bestG = g;
                            bestB = b;
                        }
                    }
                }

                const finalR = Math.round(bestR * 0.8 + 255 * 0.2);
                const finalG = Math.round(bestG * 0.8 + 255 * 0.2);
                const finalB = Math.round(bestB * 0.8 + 255 * 0.2);

                const hexNum = (finalR << 16) | (finalG << 8) | finalB;
                const cssHex = `#${hexNum.toString(16).padStart(6, "0")}`;

                resolve({ dataUrl, hexNum, cssHex });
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

    const onDown = (clientY) => {
        if (stage.classList.contains("is-disabled") || isSubmitting) return;
        isDragging = true;
        startY = clientY;
        currentY = 0;
        orb.style.transition = "none";
    };

    const onMove = (clientY) => {
        if (!isDragging) return;
        currentY = Math.min(0, clientY - startY);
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
            createdAt: serverTimestamp(),
        });
        swipeStage.classList.add("is-disabled");

        // 1人1回制限の記録を保存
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
s;
