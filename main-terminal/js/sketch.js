// ==========================================
//  MiREA - Dream World Visual & Serial Controller
// ==========================================

const TOTAL_IMAGES = 45;
const IMAGE_DIR = "assets/collage/";
const IMAGE_PREFIX = "collage";
const IMAGE_EXT = ".jpg";
const BASE_SHARE_URL =
    "https://future-creators-exhibition.github.io/MiREA-Web/mobile-client/dream_map_view.html?id=";
let collageImages = [];
let unusedIndices = [];
let currentImage = null;
let currentImageIndex = 1;

// ステート管理: 'STANDBY' | 'SCANNING' | 'REVEAL' | 'ICON_READY'
let systemState = "STANDBY";
let stateStartTime = 0;
const SCAN_DURATION = 7500; // スキャン演出（7.5秒）
const REVEAL_DURATION = 2500; // 画像全体を見せる時間（2.5秒）

// アニメーション補間用変数
let currentW = 0;
let currentH = 0;
let targetW = 0;
let targetH = 0;
let currentRadius = 12;
let targetRadius = 12;
let currentPosY = 0;
let targetPosY = 0;
let imageAlpha = 0;

// QRコード描画用変数
let currentQrImage = null;
let qrAlpha = 0;
let qrSlideY = 20;

// 背景の淡い雲＆光の粒子
let dreamClouds = [];
let particles = [];

// スキャン演出用：有機的な霧オーブ＆光の粒子
let scanOrbs = [];
let scanDust = [];

// Web Serial API 関連
let port = null;
let writer = null;
let reader = null;
let serialBuffer = "";

function preload() {
    for (let i = 1; i <= TOTAL_IMAGES; i++) {
        let path = `${IMAGE_DIR}${IMAGE_PREFIX}${i}${IMAGE_EXT}`;
        collageImages[i] = loadImage(
            path,
            () => {},
            () => {
                console.warn(`画像が見つかりません: ${path}`);
            },
        );
    }
}

function setup() {
    let canvas = createCanvas(windowWidth, windowHeight);
    canvas.parent("canvas-container");
    imageMode(CENTER);
    rectMode(CENTER);
    angleMode(DEGREES);

    resetUnusedPool();
    initDreamAtmosphere();
    initScanOrganicElements();
    resetToStandby(false);
}

function windowResized() {
    resizeCanvas(windowWidth, windowHeight);
}

function resetUnusedPool() {
    unusedIndices = [];
    for (let i = 1; i <= TOTAL_IMAGES; i++) {
        unusedIndices.push(i);
    }
    for (let i = unusedIndices.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [unusedIndices[i], unusedIndices[j]] = [
            unusedIndices[j],
            unusedIndices[i],
        ];
    }
}

function pickNextImage() {
    if (unusedIndices.length === 0) {
        resetUnusedPool();
    }
    currentImageIndex = unusedIndices.pop();
    currentImage = collageImages[currentImageIndex];

    const targetUrl = `${BASE_SHARE_URL}${currentImageIndex}`;
    const qrApiUrl = `https://api.qrserver.com/v1/create-qr-code/?size=200x200&margin=10&color=5c4d66&bgcolor=ffffff&data=${encodeURIComponent(targetUrl)}`;
    currentQrImage = loadImage(
        qrApiUrl,
        () => {},
        (err) => {
            console.error("QR画像ロードエラー:", err);
        },
    );
}

// 淡いピンク・ラベンダーの雲と光の粒子の初期化
function initDreamAtmosphere() {
    dreamClouds = [];
    const cloudColors = [
        [255, 198, 222], // 淡いベビーピンク
        [255, 218, 235], // ミルキーピンク
        [232, 214, 255], // 淡いラベンダー
        [214, 238, 255], // 淡いベビーブルー
        [255, 232, 218], // 淡いピーチクリーム
    ];

    for (let i = 0; i < 14; i++) {
        let col = random(cloudColors);
        dreamClouds.push({
            x: random(-100, width + 100),
            y: random(-100, height + 100),
            size: random(380, 760),
            vx: random(-0.25, 0.25),
            vy: random(-0.15, 0.15),
            r: col[0],
            g: col[1],
            b: col[2],
            alpha: random(55, 95),
        });
    }

    particles = [];
    for (let i = 0; i < 55; i++) {
        particles.push({
            x: random(width),
            y: random(height),
            r: random(3, 8),
            vx: random(-0.25, 0.25),
            vy: random(-0.45, -0.1),
            alpha: random(90, 180),
            isPink: random() > 0.4,
        });
    }
}

// スキャン演出用の有機的なオーブ＆集まる光の粒子
function initScanOrganicElements() {
    scanOrbs = [];
    const orbPalette = [
        [255, 182, 214], // ローズピンク
        [216, 192, 255], // ラベンダー
        [194, 230, 255], // ベビーブルー
        [255, 220, 198], // ピーチクリーム
        [255, 240, 248], // ミルキーホワイト
    ];
    for (let i = 0; i < 5; i++) {
        scanOrbs.push({
            angleOffset: i * (360 / 5),
            noiseSeed: random(1000),
            baseSize: random(240, 380),
            col: orbPalette[i % orbPalette.length],
        });
    }

    resetScanDust();
}

function resetScanDust() {
    scanDust = [];
    const maxR = Math.max(width, height) * 0.58;
    const minR = Math.min(width, height) * 0.16;
    const dustPalette = [
        [244, 158, 196],
        [204, 178, 245],
        [182, 222, 252],
        [255, 255, 255],
    ];
    for (let i = 0; i < 85; i++) {
        const baseDist = random(minR, maxR);
        scanDust.push({
            angle: random(360),
            baseDist: baseDist,
            dist: baseDist,
            angularSpeed: random(0.12, 0.38) * (random() > 0.5 ? 1 : -1),
            size: random(3, 10),
            noiseOffset: random(1000),
            alpha: random(100, 210),
            col: random(dustPalette),
        });
    }
}

function draw() {
    // 白ベースの柔らかい背景
    background(255, 250, 253);

    // 淡いピンク・パステルの雲レイヤー
    drawDreamClouds();

    // 浮かぶ光の玉（ボケ感）
    drawAmbientParticles();

    if (systemState === "STANDBY") {
        drawStandbyVisual();
    } else if (systemState === "SCANNING") {
        drawScanningVisual();
    } else if (systemState === "REVEAL" || systemState === "ICON_READY") {
        drawDreamRevealAndClip();
    }

    if (systemState === "ICON_READY") {
        drawQrCardOnCanvas();
    }
}

// ふわふわと漂う淡いピンクの雲（放射グラデーション）
function drawDreamClouds() {
    push();
    for (let c of dreamClouds) {
        c.x += c.vx;
        c.y += c.vy;

        if (c.x < -c.size / 2) c.x = width + c.size / 2;
        if (c.x > width + c.size / 2) c.x = -c.size / 2;
        if (c.y < -c.size / 2) c.y = height + c.size / 2;
        if (c.y > height + c.size / 2) c.y = -c.size / 2;

        let ctx = drawingContext;
        let grad = ctx.createRadialGradient(c.x, c.y, 0, c.x, c.y, c.size / 2);
        grad.addColorStop(0, `rgba(${c.r}, ${c.g}, ${c.b}, ${c.alpha / 255})`);
        grad.addColorStop(
            0.55,
            `rgba(${c.r}, ${c.g}, ${c.b}, ${(c.alpha * 0.45) / 255})`,
        );
        grad.addColorStop(1, `rgba(${c.r}, ${c.g}, ${c.b}, 0)`);

        ctx.fillStyle = grad;
        noStroke();
        circle(c.x, c.y, c.size);
    }
    pop();
}

// 白と淡いピンクの光の粒子
function drawAmbientParticles() {
    noStroke();
    for (let p of particles) {
        p.x += p.vx;
        p.y += p.vy;
        if (p.y < -10) p.y = height + 10;
        if (p.x < -10) p.x = width + 10;
        if (p.x > width + 10) p.x = -10;

        if (p.isPink) {
            fill(244, 158, 196, p.alpha);
        } else {
            fill(255, 255, 255, p.alpha + 40);
        }
        circle(p.x, p.y, p.r);
    }
}

// 待機画面の淡いピンクの波紋アニメーション
function drawStandbyVisual() {
    push();
    translate(width / 2, height / 2 - 30);
    noFill();

    let pulse = sin(frameCount * 2) * 16;

    // 内側の白い光の輪
    stroke(255, 255, 255, 210);
    strokeWeight(3);
    circle(0, 0, 210 + pulse);

    // 外側の淡いローズピンクの輪
    stroke(235, 130, 175, 115);
    strokeWeight(1.5);
    circle(0, 0, 240 + pulse);

    stroke(200, 175, 235, 80);
    strokeWeight(1);
    circle(0, 0, 310 - pulse * 0.7);
    pop();
}

// ==========================================
//  夢のスキャン演出（有機的な霧オーブ・波紋・光の収束）
// ==========================================
function drawScanningVisual() {
    let elapsed = millis() - stateStartTime;
    let progress = constrain(elapsed / SCAN_DURATION, 0, 1);

    // 終盤（82%以降）で中央へふっと収束して余韻を作る係数
    let converge = constrain(map(progress, 0.82, 1.0, 0, 1), 0, 1);
    let convergeEase = converge * converge * (3 - 2 * converge);

    const cx = width / 2;
    const cy = height / 2 - 20;
    const breath = sin(frameCount * 2.1);

    // 1. 中央で混ざり合う淡い霧のオーブ
    drawOrganicScanOrbs(cx, cy, progress, convergeEase, breath);

    // 2. ノイズで揺らぐ柔らかい波紋
    drawOrganicScanRipples(cx, cy, progress, convergeEase, breath);

    // 3. 外側から中央へすくい上げられる光の粒子
    drawConvergingScanDust(cx, cy, progress, convergeEase);

    // 4. 中央の核となるミルキーな光の呼吸
    drawScanCoreGlow(cx, cy, progress, convergeEase, breath);

    if (elapsed >= SCAN_DURATION) {
        transitionToReveal();
    }
}

function drawOrganicScanOrbs(cx, cy, progress, convergeEase, breath) {
    push();
    const ctx = drawingContext;
    const spread = lerp(140, 24, progress) * (1 - convergeEase * 0.75);
    const scaleBoost = 1 + breath * 0.08 + progress * 0.18;

    for (let orb of scanOrbs) {
        const nX = (noise(orb.noiseSeed + frameCount * 0.008) - 0.5) * 90;
        const nY = (noise(orb.noiseSeed + 50 + frameCount * 0.008) - 0.5) * 90;
        const ang = orb.angleOffset + frameCount * (0.28 + progress * 0.35);

        const ox = cx + cos(ang) * spread + nX * (1 - convergeEase);
        const oy = cy + sin(ang) * spread + nY * (1 - convergeEase);
        const size = orb.baseSize * scaleBoost * (1 - convergeEase * 0.35);

        const alphaNorm = (0.36 + progress * 0.18) * (1 - convergeEase * 0.25);
        const grad = ctx.createRadialGradient(ox, oy, 0, ox, oy, size / 2);
        grad.addColorStop(
            0,
            `rgba(${orb.col[0]}, ${orb.col[1]}, ${orb.col[2]}, ${alphaNorm})`,
        );
        grad.addColorStop(
            0.55,
            `rgba(${orb.col[0]}, ${orb.col[1]}, ${orb.col[2]}, ${alphaNorm * 0.42})`,
        );
        grad.addColorStop(
            1,
            `rgba(${orb.col[0]}, ${orb.col[1]}, ${orb.col[2]}, 0)`,
        );

        ctx.fillStyle = grad;
        noStroke();
        circle(ox, oy, size);
    }
    pop();
}

function drawOrganicScanRipples(cx, cy, progress, convergeEase, breath) {
    push();
    translate(cx, cy);
    noFill();

    const ringCount = 3;
    const minDim = Math.min(width, height);

    for (let rIdx = 0; rIdx < ringCount; rIdx++) {
        const phase =
            (frameCount * (0.0038 + progress * 0.0022) + rIdx / ringCount) % 1;
        const baseRadius =
            lerp(minDim * 0.08, minDim * 0.34, phase) *
            (1 - convergeEase * 0.45);
        const fade = sin(phase * 180);
        const alpha = fade * (120 + progress * 60) * (1 - convergeEase * 0.7);

        if (rIdx % 2 === 0) {
            stroke(236, 148, 190, alpha);
            strokeWeight(2.2);
        } else {
            stroke(196, 174, 240, alpha * 0.9);
            strokeWeight(1.6);
        }

        beginShape();
        const steps = 64;
        for (let i = 0; i <= steps; i++) {
            const a = (360 / steps) * i;
            const nx = cos(a) * 1.15 + frameCount * 0.012;
            const ny = sin(a) * 1.15 + rIdx * 8;
            const wobble = (noise(nx, ny) - 0.5) * (34 + progress * 16);
            const r = baseRadius + wobble + breath * 8;
            curveVertex(cos(a) * r, sin(a) * r);
        }
        endShape(CLOSE);
    }

    pop();
}

function drawConvergingScanDust(cx, cy, progress, convergeEase) {
    push();
    noStroke();
    const gatherEase = pow(progress, 1.35);

    for (let p of scanDust) {
        p.angle += p.angularSpeed * (1 + progress * 2.2);

        const targetDist = lerp(p.baseDist, 18, gatherEase);
        p.dist = lerp(p.dist, targetDist, 0.05) * (1 - convergeEase * 0.14);

        const wobble =
            (noise(p.noiseOffset + frameCount * 0.012) - 0.5) *
            36 *
            (1 - convergeEase);
        const x = cx + cos(p.angle) * (p.dist + wobble);
        const y = cy + sin(p.angle) * (p.dist + wobble);

        const alpha =
            p.alpha * (0.65 + progress * 0.4) * (1 - convergeEase * 0.4);

        // 外側の柔らかい滲み
        fill(p.col[0], p.col[1], p.col[2], alpha * 0.32);
        circle(x, y, p.size * 2.8);

        // 芯の粒
        fill(255, 255, 255, alpha * 0.9);
        circle(x, y, p.size);
    }
    pop();
}

function drawScanCoreGlow(cx, cy, progress, convergeEase, breath) {
    push();
    const ctx = drawingContext;
    const baseSize =
        lerp(130, 260, progress) + breath * 18 + sin(convergeEase * 180) * 140;

    // 淡いホワイト＆ピンクの光輪
    const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, baseSize / 2);
    const coreAlpha = 0.68 + progress * 0.22 + sin(convergeEase * 180) * 0.12;
    grad.addColorStop(0, `rgba(255, 255, 255, ${min(coreAlpha, 0.98)})`);
    grad.addColorStop(0.45, `rgba(255, 224, 240, ${0.42 + progress * 0.18})`);
    grad.addColorStop(0.8, `rgba(224, 206, 255, ${0.18 + progress * 0.12})`);
    grad.addColorStop(1, "rgba(255, 255, 255, 0)");

    ctx.fillStyle = grad;
    noStroke();
    circle(cx, cy, baseSize);

    // 終盤の余韻の白いヴェール
    if (convergeEase > 0) {
        const flashAlpha = sin(convergeEase * 180) * 115;
        fill(255, 250, 253, flashAlpha);
        circle(cx, cy, lerp(180, Math.max(width, height) * 0.85, convergeEase));
    }
    pop();
}

// ==========================================
//  画像全体表示 ➔ 角丸クリップ＆アイコンサイズへ収束
// ==========================================
function drawDreamRevealAndClip() {
    let elapsed = millis() - stateStartTime;

    if (systemState === "REVEAL" && elapsed >= REVEAL_DURATION) {
        transitionToIconReady();
    }

    imageAlpha = lerp(imageAlpha, 255, 0.08);
    currentW = lerp(currentW, targetW, 0.07);
    currentH = lerp(currentH, targetH, 0.07);
    currentRadius = lerp(currentRadius, targetRadius, 0.07);
    currentPosY = lerp(currentPosY, targetPosY, 0.07);

    if (currentImage && currentImage.width > 0) {
        push();
        translate(width / 2, currentPosY);

        // アイコン背後の柔らかい光のハロー（後光）
        if (systemState === "ICON_READY") {
            noStroke();
            fill(255, 255, 255, 210);
            circle(0, 0, currentW + 46);
            fill(255, 205, 228, 95);
            circle(0, 0, currentW + 76);
        }

        drawingContext.save();
        drawingContext.beginPath();
        drawingContext.roundRect(
            -currentW / 2,
            -currentH / 2,
            currentW,
            currentH,
            currentRadius,
        );
        drawingContext.clip();

        let imgAspect = currentImage.width / currentImage.height;
        let boxAspect = currentW / currentH;
        let drawW, drawH;

        if (imgAspect > boxAspect) {
            drawH = currentH;
            drawW = currentH * imgAspect;
        } else {
            drawW = currentW;
            drawH = currentW / imgAspect;
        }

        tint(255, imageAlpha);
        image(currentImage, 0, 0, drawW, drawH);
        drawingContext.restore();

        // クリップ枠に沿った上品なホワイト＆ピンクゴールド枠線
        noFill();
        stroke(255, 255, 255, imageAlpha * 0.9);
        strokeWeight(4);
        rect(0, 0, currentW, currentH, currentRadius);

        stroke(235, 145, 185, imageAlpha * 0.65);
        strokeWeight(1.5);
        rect(0, 0, currentW + 4, currentH + 4, currentRadius + 2);

        if (systemState === "ICON_READY") {
            let glowPulse = sin(frameCount * 3) * 6;
            stroke(235, 145, 185, 120);
            strokeWeight(1.5);
            circle(0, 0, currentW + 24 + glowPulse);

            stroke(195, 175, 235, 95);
            strokeWeight(1);
            circle(0, 0, currentW + 42 - glowPulse);

            noTint();
            fill(217, 107, 152, imageAlpha);
            noStroke();
            textAlign(CENTER, CENTER);
            textSize(14);
            text(
                `DREAM ICON #${nf(currentImageIndex, 2)}`,
                0,
                currentH / 2 + 38,
            );
        }

        pop();
    }
}

// 右下にQRコードカードをキャンバス直接描画（白＆パステルデザイン）
function drawQrCardOnCanvas() {
    let elapsedAfterClip = millis() - stateStartTime;
    if (elapsedAfterClip < 500) return;

    qrAlpha = lerp(qrAlpha, 255, 0.08);
    qrSlideY = lerp(qrSlideY, 0, 0.08);

    const cardW = 340;
    const cardH = 144;
    const marginRight = 48;
    const marginBottom = 48;

    const cardCenterX = width - marginRight - cardW / 2;
    const cardCenterY = height - marginBottom - cardH / 2 + qrSlideY;

    push();
    rectMode(CENTER);

    // カードの柔らかい影
    fill(215, 165, 190, qrAlpha * 0.22);
    noStroke();
    rect(cardCenterX, cardCenterY + 6, cardW, cardH, 16);

    // カード本体（ホワイトベース）
    fill(255, 255, 255, qrAlpha * 0.94);
    stroke(238, 165, 198, qrAlpha * 0.65);
    strokeWeight(1.5);
    rect(cardCenterX, cardCenterY, cardW, cardH, 16);

    // QRコード背景枠（ごく淡いピンク枠）
    const qrSize = 112;
    const qrCenterX = cardCenterX - cardW / 2 + 16 + qrSize / 2;
    const qrCenterY = cardCenterY;

    fill(255, 248, 252, qrAlpha);
    stroke(240, 195, 215, qrAlpha * 0.8);
    strokeWeight(1);
    rect(qrCenterX, qrCenterY, qrSize, qrSize, 8);

    if (currentQrImage && currentQrImage.width > 0) {
        tint(255, qrAlpha);
        image(currentQrImage, qrCenterX, qrCenterY, qrSize - 10, qrSize - 10);
        noTint();
    } else {
        fill(235, 145, 185, qrAlpha);
        noStroke();
        rect(qrCenterX, qrCenterY, qrSize - 24, qrSize - 24, 4);
        fill(255, qrAlpha);
        textAlign(CENTER, CENTER);
        textSize(10);
        text(`ID: #${nf(currentImageIndex, 2)}`, qrCenterX, qrCenterY);
    }

    // テキスト説明部分
    const textStartX = qrCenterX + qrSize / 2 + 18;
    textAlign(LEFT, CENTER);
    noStroke();

    fill(217, 107, 152, qrAlpha);
    textSize(15);
    text("DREAM ARCHIVE", textStartX, cardCenterY - 26);

    fill(110, 92, 120, qrAlpha * 0.9);
    textSize(12);
    text(
        "スマートフォンで読み取り、\nドリームマップへ持ち帰る",
        textStartX,
        cardCenterY + 12,
    );

    pop();
}

// スキャン開始
function startScan() {
    if (systemState !== "STANDBY") return;

    systemState = "SCANNING";
    stateStartTime = millis();
    resetScanDust();
    pickNextImage();

    const standbyEl = document.getElementById("standby-guide");
    const scanningEl = document.getElementById("scanning-guide");
    if (standbyEl) standbyEl.classList.remove("is-active");
    if (scanningEl) scanningEl.classList.add("is-active");
}

// フェーズ1：画像全体表示
function transitionToReveal() {
    systemState = "REVEAL";
    stateStartTime = millis();
    imageAlpha = 0;

    let maxW = width * 0.68;
    let maxH = height * 0.72;
    let ratio = 1;
    if (currentImage && currentImage.width > 0) {
        ratio = min(maxW / currentImage.width, maxH / currentImage.height);
        targetW = currentImage.width * ratio;
        targetH = currentImage.height * ratio;
    } else {
        targetW = 400;
        targetH = 400;
    }

    currentW = targetW * 0.92;
    currentH = targetH * 0.92;
    currentRadius = 12;
    targetRadius = 12;
    currentPosY = height / 2 - 15;
    targetPosY = height / 2 - 15;

    const scanningEl = document.getElementById("scanning-guide");
    if (scanningEl) scanningEl.classList.remove("is-active");
}

// フェーズ2：正円アイコンへクリップ収束 ➔ 右下にQRコード生成
function transitionToIconReady() {
    systemState = "ICON_READY";
    stateStartTime = millis();
    const iconSize = 220;

    targetW = iconSize;
    targetH = iconSize;
    targetRadius = iconSize / 2;
    targetPosY = height / 2 - 15;

    qrAlpha = 0;
    qrSlideY = 20;
}

// リセット処理
async function resetToStandby(sendSerial = true) {
    systemState = "STANDBY";
    currentImage = null;
    currentQrImage = null;
    qrAlpha = 0;

    const standbyEl = document.getElementById("standby-guide");
    const scanningEl = document.getElementById("scanning-guide");
    if (standbyEl) standbyEl.classList.add("is-active");
    if (scanningEl) scanningEl.classList.remove("is-active");

    if (sendSerial && writer) {
        try {
            const encoder = new TextEncoder();
            await writer.write(encoder.encode("RESET\n"));
        } catch (err) {
            console.error("RESET送信エラー:", err);
        }
    }
}

function keyPressed() {
    if (key === "c" || key === "C") {
        connectSerial();
    } else if (key === "r" || key === "R") {
        resetToStandby(true);
    } else if (key === "s" || key === "S") {
        startScan();
    }
}

// ==========================================
//  Web Serial API 通信処理
// ==========================================
async function connectSerial() {
    if (!("serial" in navigator)) {
        alert("Google Chromeを使用してください。");
        return;
    }

    try {
        port = await navigator.serial.requestPort();
        await port.open({ baudRate: 115200 });

        writer = port.writable.getWriter();
        const indicator = document.getElementById("serial-indicator");
        if (indicator) {
            indicator.textContent = "Serial: Connected";
            indicator.style.color = "#d96b98";
        }

        console.log("M5Stackとシリアル接続しました");
        readSerialLoop();
    } catch (err) {
        console.error("シリアル接続エラー:", err);
    }
}

async function readSerialLoop() {
    const decoder = new TextDecoder();
    while (port && port.readable) {
        reader = port.readable.getReader();
        try {
            while (true) {
                const { value, done } = await reader.read();
                if (done) break;
                if (value) {
                    serialBuffer += decoder.decode(value, { stream: true });
                    let lines = serialBuffer.split(/\r?\n/);
                    serialBuffer = lines.pop();

                    for (let line of lines) {
                        let msg = line.trim();
                        if (msg.length > 0) {
                            console.log("M5Stackから受信:", msg);
                        }
                        if (msg.includes("SCAN_START")) {
                            startScan();
                        }
                    }
                }
            }
        } catch (err) {
            console.error("シリアル読み取りエラー:", err);
        } finally {
            reader.releaseLock();
        }
    }
}
