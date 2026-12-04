import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";

import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
    getAuth,
    signInAnonymously,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
    getFirestore,
    collection,
    onSnapshot,
    query,
    orderBy,
    limit,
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

const urlParams = new URLSearchParams(window.location.search);
const isExploreMode = urlParams.get("mode") === "explore";
const myDreamId =
    urlParams.get("my") || localStorage.getItem("mirea_my_dream_id") || "";

if (isExploreMode && localStorage.getItem("mirea_has_released") !== "true") {
    window.location.replace("../mobile-client/index.html");
}

const firebaseApp = initializeApp(firebaseConfig);
const auth = getAuth(firebaseApp);
const db = getFirestore(firebaseApp);

const CLOUD_MODEL_PATH = "assets/models/cloud.glb";
const CLOUD_BASE_SIZE = 5.0;
const WORLD_MAX_RADIUS = 165;

let scene, camera, renderer, controls;
let skyUniforms;
let gridDomeGroup, innerGridLines, outerGridLines;
let towerGroup, leftDoor, rightDoor, doorLight;
let towerPuffSprites = [];
let towerHangingStrands = [];
let towerSparklePoints = null;
let towerSparkleBaseSizes = null;
let towerOrbitalRings = [];
let doorOpenProgress = 0;
let doorKeepOpenTimer = 0;

let baseCloudTemplate = null;
let cloudAvatars = [];
let dreamClusters = [];
let connectionLinesMesh = null;
const clock = new THREE.Clock();

const knownDocIds = new Set();
const savedPocketIds = new Set();
const otherDreamsPool = [];
const sharedMistUniforms = [];
let isInitialSnapshotLoaded = false;
let toastTimeoutId = null;

const CHAT_SYMBOLS = ["♡", "♪", "✦", "✧", "☁"];

async function init() {
    const appEl = document.getElementById("world-app");
    const container = document.getElementById("canvas-container");

    scene = new THREE.Scene();
    scene.fog = new THREE.FogExp2(0xfff4fa, 0.0018);

    camera = new THREE.PerspectiveCamera(
        50,
        window.innerWidth / window.innerHeight,
        0.1,
        750,
    );

    renderer = new THREE.WebGLRenderer({
        antialias: true,
        alpha: false,
        powerPreference: "high-performance",
    });
    renderer.setSize(window.innerWidth, window.innerHeight);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.05;
    renderer.domElement.style.touchAction = "none";
    container.appendChild(renderer.domElement);

    controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.07;
    controls.screenSpacePanning = true;
    controls.panSpeed = 1.5;
    controls.zoomSpeed = 1.25;
    controls.rotateSpeed = 0.75;
    controls.maxPolarAngle = Math.PI * 0.85;
    controls.minPolarAngle = Math.PI * 0.15;
    controls.minDistance = 20;
    controls.maxDistance = 195;
    controls.target.set(0, 2.0, 0);

    controls.touches = {
        ONE: THREE.TOUCH.PAN,
        TWO: THREE.TOUCH.DOLLY_ROTATE,
    };
    controls.mouseButtons = {
        LEFT: THREE.MOUSE.PAN,
        MIDDLE: THREE.MOUSE.DOLLY,
        RIGHT: THREE.MOUSE.ROTATE,
    };

    if (isExploreMode) {
        appEl.classList.remove("is-monitor-mode");
        controls.enabled = true;
        camera.position.set(28, 12, 56);
        setupExploreUI();
        startAutoCollectWander();
    } else {
        appEl.classList.add("is-monitor-mode");
        controls.enabled = false;
    }

    setupLights();
    createAnimatedDreamSky();
    createCelestialGridDome();
    createCottonCandyCumulonimbusTower();
    createConnectionLinesObject();

    await loadCloudModel();

    initDreamClusters();
    spawnInitialClouds();

    await initFirebaseSync();

    window.addEventListener("resize", onWindowResize);
    renderer.setAnimationLoop(animate);
}

async function initFirebaseSync() {
    try {
        await signInAnonymously(auth);
    } catch (err) {
        console.warn("Firebase Auth notice:", err);
    }

    const dreamsQuery = query(
        collection(db, "dreams"),
        orderBy("createdAt", "desc"),
        limit(60),
    );

    onSnapshot(dreamsQuery, (snapshot) => {
        snapshot.docChanges().forEach((change) => {
            if (change.type === "added") {
                const docId = change.doc.id;
                if (knownDocIds.has(docId)) return;
                knownDocIds.add(docId);

                const data = change.doc.data();
                const hexColor =
                    typeof data.colorHex === "number"
                        ? data.colorHex
                        : 0xff8ec2;
                const paletteHex =
                    Array.isArray(data.paletteHex) &&
                    data.paletteHex.length >= 3
                        ? data.paletteHex
                        : buildFallbackPalette(hexColor);

                const dreamMeta = {
                    id: docId,
                    colorHex: hexColor,
                    colorCss: data.colorCss || "#ff8ec2",
                    paletteHex,
                    imageUrl: data.imageUrl || "",
                };

                const isMine = Boolean(myDreamId && docId === myDreamId);

                if (isMine && isExploreMode && dreamMeta.imageUrl) {
                    addToPocket(dreamMeta, true, false);
                } else if (!isMine && dreamMeta.imageUrl) {
                    otherDreamsPool.push(dreamMeta);
                }

                if (!isInitialSnapshotLoaded) {
                    spawnExistingUserCloud(dreamMeta, isMine);
                } else {
                    spawnCloudFromTowerDoor(hexColor, dreamMeta, isMine);
                }
            }
        });
        isInitialSnapshotLoaded = true;
    });
}

function buildFallbackPalette(baseHex) {
    const c1 = new THREE.Color(baseHex);
    const c2 = c1.clone().offsetHSL(0.08, 0.05, 0.04);
    const c3 = c1.clone().offsetHSL(-0.08, -0.05, 0.12);
    return [c1.getHex(), c2.getHex(), c3.getHex()];
}

function setupLights() {
    const hemiLight = new THREE.HemisphereLight(0xffffff, 0xd8c4f5, 1.55);
    hemiLight.position.set(0, 90, 0);
    scene.add(hemiLight);

    const dirLight = new THREE.DirectionalLight(0xfff5fa, 1.25);
    dirLight.position.set(35, 65, 40);
    scene.add(dirLight);

    const subLight = new THREE.DirectionalLight(0xd2c0ff, 0.85);
    subLight.position.set(-40, -35, -35);
    scene.add(subLight);
}

// ==========================================
//  背景のパステル天球グラデーション（淡い空色×パステルピンク×ラベンダー）
// ==========================================
function createAnimatedDreamSky() {
    skyUniforms = {
        uTime: { value: 0 },
        uColorTop: { value: new THREE.Color(0xcce6ff) },
        uColorMid: { value: new THREE.Color(0xffd8ea) },
        uColorBottom: { value: new THREE.Color(0xf6f0ff) },
    };

    const skyGeo = new THREE.SphereGeometry(380, 28, 28);
    const skyMat = new THREE.ShaderMaterial({
        uniforms: skyUniforms,
        side: THREE.BackSide,
        depthWrite: false,
        vertexShader: `
      varying vec3 vWorldPosition;
      void main() {
        vec4 worldPosition = modelMatrix * vec4(position, 1.0);
        vWorldPosition = worldPosition.xyz;
        gl_Position = projectionMatrix * viewMatrix * worldPosition;
      }
    `,
        fragmentShader: `
      uniform float uTime;
      uniform vec3 uColorTop;
      uniform vec3 uColorMid;
      uniform vec3 uColorBottom;
      varying vec3 vWorldPosition;

      void main() {
        vec3 dir = normalize(vWorldPosition);
        float h = clamp(dir.y * 0.5 + 0.5, 0.0, 1.0);
        float wave1 = sin(dir.x * 3.0 + uTime * 0.25) * cos(dir.z * 3.0 - uTime * 0.2);
        float wave2 = sin((dir.x + dir.z) * 4.2 - uTime * 0.3) * 0.5;
        float swirl = (wave1 + wave2) * 0.1;
        float mixFactor = clamp(h + swirl, 0.0, 1.0);
        vec3 col = mix(uColorBottom, uColorMid, smoothstep(0.0, 0.52, mixFactor));
        col = mix(col, uColorTop, smoothstep(0.48, 1.0, mixFactor));
        gl_FragColor = vec4(col, 1.0);
      }
    `,
    });

    scene.add(new THREE.Mesh(skyGeo, skyMat));
}

// ==========================================
//  天球の極細黒グリッド ＋ ランダム交点黒ドット
// ==========================================
function createLatitudeLongitudeGrid(radius, latSegments, lonSegments) {
    const linePositions = [];
    const intersections = [];

    for (let lat = 1; lat < latSegments; lat++) {
        const phi = (lat / latSegments) * Math.PI;
        const y = radius * Math.cos(phi);
        const r = radius * Math.sin(phi);

        for (let lon = 0; lon < lonSegments; lon++) {
            const theta1 = (lon / lonSegments) * Math.PI * 2;
            const theta2 = ((lon + 1) / lonSegments) * Math.PI * 2;

            const x1 = r * Math.cos(theta1);
            const z1 = r * Math.sin(theta1);
            const x2 = r * Math.cos(theta2);
            const z2 = r * Math.sin(theta2);

            linePositions.push(x1, y, z1, x2, y, z2);
            intersections.push(x1, y, z1);
        }
    }

    for (let lon = 0; lon < lonSegments; lon++) {
        const theta = (lon / lonSegments) * Math.PI * 2;
        const cosT = Math.cos(theta);
        const sinT = Math.sin(theta);

        for (let lat = 0; lat < latSegments; lat++) {
            const phi1 = (lat / latSegments) * Math.PI;
            const phi2 = ((lat + 1) / latSegments) * Math.PI;

            const r1 = radius * Math.sin(phi1);
            const y1 = radius * Math.cos(phi1);
            const r2 = radius * Math.sin(phi2);
            const y2 = radius * Math.cos(phi2);

            linePositions.push(
                r1 * cosT,
                y1,
                r1 * sinT,
                r2 * cosT,
                y2,
                r2 * sinT,
            );
        }
    }

    const lineGeo = new THREE.BufferGeometry();
    lineGeo.setAttribute(
        "position",
        new THREE.Float32BufferAttribute(linePositions, 3),
    );

    return { lineGeo, intersections };
}

function createCircleDotTexture() {
    const canvas = document.createElement("canvas");
    canvas.width = 32;
    canvas.height = 32;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#18141e";
    ctx.beginPath();
    ctx.arc(16, 16, 12, 0, Math.PI * 2);
    ctx.fill();
    return new THREE.CanvasTexture(canvas);
}

function createCelestialGridDome() {
    gridDomeGroup = new THREE.Group();
    scene.add(gridDomeGroup);

    const blackLineColor = 0x1a1523;
    const dotTexture = createCircleDotTexture();

    const innerGrid = createLatitudeLongitudeGrid(215, 22, 44);
    const innerMat = new THREE.LineBasicMaterial({
        color: blackLineColor,
        transparent: true,
        opacity: 0.16,
    });
    innerGridLines = new THREE.LineSegments(innerGrid.lineGeo, innerMat);
    gridDomeGroup.add(innerGridLines);

    const randomDotPositions = [];
    const totalIntersections = innerGrid.intersections.length / 3;
    for (let i = 0; i < totalIntersections; i++) {
        if (Math.random() < 0.28) {
            randomDotPositions.push(
                innerGrid.intersections[i * 3],
                innerGrid.intersections[i * 3 + 1],
                innerGrid.intersections[i * 3 + 2],
            );
        }
    }

    const dotGeo = new THREE.BufferGeometry();
    dotGeo.setAttribute(
        "position",
        new THREE.Float32BufferAttribute(randomDotPositions, 3),
    );
    const dotMat = new THREE.PointsMaterial({
        map: dotTexture,
        size: 2.3,
        transparent: true,
        opacity: 0.42,
        depthWrite: false,
    });
    innerGridLines.add(new THREE.Points(dotGeo, dotMat));

    const outerGrid = createLatitudeLongitudeGrid(275, 14, 28);
    const outerMat = new THREE.LineBasicMaterial({
        color: blackLineColor,
        transparent: true,
        opacity: 0.1,
    });
    outerGridLines = new THREE.LineSegments(outerGrid.lineGeo, outerMat);
    outerGridLines.rotation.z = 0.24;
    gridDomeGroup.add(outerGridLines);

    const bandConfigs = [
        { radius: 205, rx: Math.PI / 2, rz: 0, opacity: 0.22 },
        { radius: 205, rx: Math.PI / 2.35, rz: 0.32, opacity: 0.14 },
        { radius: 205, rx: Math.PI / 1.75, rz: -0.32, opacity: 0.14 },
    ];
    for (const b of bandConfigs) {
        const ringGeo = new THREE.RingGeometry(
            b.radius - 0.18,
            b.radius + 0.18,
            128,
        );
        const ringMat = new THREE.MeshBasicMaterial({
            color: blackLineColor,
            side: THREE.DoubleSide,
            transparent: true,
            opacity: b.opacity,
        });
        const ring = new THREE.Mesh(ringGeo, ringMat);
        ring.rotation.x = b.rx;
        ring.rotation.z = b.rz;
        gridDomeGroup.add(ring);
    }
}

// ==========================================
//  綿あめのようなフワフワ繊維質「ボリューム雲パフ」テクスチャ生成
// ==========================================
function createFluffyCottonPuffTexture() {
    const size = 256;
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    const imgData = ctx.createImageData(size, size);
    const data = imgData.data;

    // 簡易2Dバリューノイズで綿毛のモコモコと繊維状のエッジを描く
    const hash2 = (x, y) => {
        const h = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123;
        return h - Math.floor(h);
    };
    const noise2 = (x, y) => {
        const ix = Math.floor(x);
        const iy = Math.floor(y);
        const fx = x - ix;
        const fy = y - iy;
        const ux = fx * fx * (3 - 2 * fx);
        const uy = fy * fy * (3 - 2 * fy);
        const a = hash2(ix, iy);
        const b = hash2(ix + 1, iy);
        const c = hash2(ix, iy + 1);
        const d = hash2(ix + 1, iy + 1);
        return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
    };
    const fbm2 = (x, y) => {
        let v = 0;
        let amp = 0.52;
        let freq = 1.0;
        for (let i = 0; i < 4; i++) {
            v += noise2(x * freq, y * freq) * amp;
            freq *= 2.15;
            amp *= 0.48;
        }
        return v;
    };

    const half = size * 0.5;
    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
            const nx = (x - half) / half;
            const ny = (y - half) / half;
            const dist = Math.hypot(nx, ny);

            // 綿毛のフワフワした外周ノイズ
            const n = fbm2(nx * 3.4 + 4.2, ny * 3.4 + 1.9);
            const fine = fbm2(nx * 9.5 + 8.1, ny * 9.5 + 3.4);

            // 中心は密度が高く、外周はノイズで不規則に毛羽立って消える
            const edgeThreshold = 0.72 + (n - 0.5) * 0.36 + (fine - 0.5) * 0.14;
            let alpha =
                1.0 - Math.max(0, (dist - (edgeThreshold - 0.34)) / 0.34);
            alpha = Math.max(0, Math.min(1, alpha));
            alpha = alpha * alpha * (3 - 2 * alpha);

            // 雲のふっくら感（上側が明るく、下側と奥まった谷間に陰影）
            const topLight = Math.max(
                0,
                Math.min(1, 0.72 - ny * 0.35 + (n - 0.45) * 0.45),
            );
            const shade = Math.round(212 + topLight * 43); // 212〜255の柔らかな明暗

            const idx = (y * size + x) * 4;
            data[idx] = shade;
            data[idx + 1] = Math.round(shade * 0.985);
            data[idx + 2] = 255;
            data[idx + 3] = Math.round(alpha * 242);
        }
    }

    ctx.putImageData(imgData, 0, 0);
    return new THREE.CanvasTexture(canvas);
}

// ==========================================
//  シャンデリア装飾用テクスチャ（星・蝶・オーロラビーズ・十字キラめき）
// ==========================================
function createCharmTexture(type) {
    const size = 96;
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    const cx = size / 2;
    const cy = size / 2;

    if (type === "star") {
        // パステルピンク〜ゴールドに輝く星チャーム
        const grad = ctx.createRadialGradient(cx, cy, 4, cx, cy, 36);
        grad.addColorStop(0, "rgba(255, 255, 255, 0.98)");
        grad.addColorStop(0.55, "rgba(255, 198, 226, 0.92)");
        grad.addColorStop(1, "rgba(255, 224, 178, 0.0)");
        ctx.fillStyle = grad;

        ctx.beginPath();
        const spikes = 5;
        const outerR = 30;
        const innerR = 13;
        for (let i = 0; i < spikes * 2; i++) {
            const r = i % 2 === 0 ? outerR : innerR;
            const angle = (i * Math.PI) / spikes - Math.PI / 2;
            const px = cx + Math.cos(angle) * r;
            const py = cy + Math.sin(angle) * r;
            if (i === 0) ctx.moveTo(px, py);
            else ctx.lineTo(px, py);
        }
        ctx.closePath();
        ctx.fill();
        ctx.strokeStyle = "rgba(255, 255, 255, 0.95)";
        ctx.lineWidth = 2;
        ctx.stroke();
    } else if (type === "butterfly") {
        // 透け感のあるオーロラ蝶チャーム
        ctx.save();
        ctx.translate(cx, cy);
        const wingGrad = ctx.createRadialGradient(0, 0, 2, 0, 0, 34);
        wingGrad.addColorStop(0, "rgba(255, 255, 255, 0.95)");
        wingGrad.addColorStop(0.5, "rgba(255, 188, 224, 0.85)");
        wingGrad.addColorStop(1, "rgba(182, 224, 255, 0.72)");
        ctx.fillStyle = wingGrad;
        ctx.strokeStyle = "rgba(255, 255, 255, 0.92)";
        ctx.lineWidth = 1.8;

        // 上翅（左右）
        for (const dir of [-1, 1]) {
            ctx.beginPath();
            ctx.moveTo(0, -2);
            ctx.bezierCurveTo(dir * 26, -28, dir * 36, -4, dir * 10, 4);
            ctx.closePath();
            ctx.fill();
            ctx.stroke();

            // 下翅（左右）
            ctx.beginPath();
            ctx.moveTo(0, 3);
            ctx.bezierCurveTo(dir * 24, 6, dir * 20, 28, dir * 4, 16);
            ctx.closePath();
            ctx.fill();
            ctx.stroke();
        }
        ctx.restore();
    } else if (type === "glare") {
        // 十字のシャープなキラめき（✦）
        const glow = ctx.createRadialGradient(cx, cy, 1, cx, cy, 42);
        glow.addColorStop(0, "rgba(255, 255, 255, 1.0)");
        glow.addColorStop(0.25, "rgba(255, 232, 246, 0.75)");
        glow.addColorStop(1, "rgba(255, 255, 255, 0.0)");
        ctx.fillStyle = glow;
        ctx.fillRect(0, 0, size, size);

        ctx.fillStyle = "#ffffff";
        ctx.beginPath();
        ctx.moveTo(cx, cy - 42);
        ctx.quadraticCurveTo(cx, cy, cx + 42, cy);
        ctx.quadraticCurveTo(cx, cy, cx, cy + 42);
        ctx.quadraticCurveTo(cx, cy, cx - 42, cy);
        ctx.quadraticCurveTo(cx, cy, cx, cy - 42);
        ctx.fill();
    } else {
        // 虹色ビーズ
        const beadGrad = ctx.createRadialGradient(
            cx - 6,
            cy - 6,
            2,
            cx,
            cy,
            20,
        );
        beadGrad.addColorStop(0, "#ffffff");
        beadGrad.addColorStop(0.45, "rgba(255, 212, 236, 0.92)");
        beadGrad.addColorStop(0.85, "rgba(196, 228, 255, 0.85)");
        beadGrad.addColorStop(1, "rgba(255, 255, 255, 0)");
        ctx.fillStyle = beadGrad;
        ctx.beginPath();
        ctx.arc(cx, cy, 18, 0, Math.PI * 2);
        ctx.fill();
    }

    return new THREE.CanvasTexture(canvas);
}

// ==========================================
//  綿あめ積乱雲タワー ＋ 星と蝶のシャンデリア装飾（軽量・高密度表現）
// ==========================================
function createCottonCandyCumulonimbusTower() {
    towerGroup = new THREE.Group();
    scene.add(towerGroup);

    towerPuffSprites = [];
    towerHangingStrands = [];
    towerOrbitalRings = [];

    const cottonTexture = createFluffyCottonPuffTexture();
    const starTex = createCharmTexture("star");
    const butterflyTex = createCharmTexture("butterfly");
    const beadTex = createCharmTexture("bead");
    const glareTex = createCharmTexture("glare");

    // パステルカラーパレット（リファレンス画像のピンク・スカイブルー・クリームイエロー・純白）
    const colorPink = new THREE.Color(0xffb8d9);
    const colorBlue = new THREE.Color(0xb8e0ff);
    const colorYellow = new THREE.Color(0xfff0b8);
    const colorWhite = new THREE.Color(0xffffff);
    const colorShadow = new THREE.Color(0xd6c4f2);

    // 1. 中心の柔らかい発光コア（雲の隙間から光が漏れるように）
    const coreMat = new THREE.MeshBasicMaterial({
        color: 0xfff5fa,
        transparent: true,
        opacity: 0.72,
    });
    const coreMesh = new THREE.Mesh(
        new THREE.SphereGeometry(6.8, 20, 20),
        coreMat,
    );
    coreMesh.scale.set(1.15, 1.45, 1.15);
    coreMesh.position.set(0, 6.5, 0);
    towerGroup.add(coreMesh);

    // 2. 積乱雲シルエットを形成する「綿あめ雲パフ」の3Dボリューム配置
    // 層ごとの高さ(y)・広がり半径(r)・パフ数・サイズ
    const cloudLayers = [
        // 雲底（平らに広がるベース）
        { y: -1.5, r: 8.5, count: 14, size: 9.2 },
        { y: 0.2, r: 11.2, count: 18, size: 10.4 },
        { y: 2.2, r: 12.6, count: 20, size: 11.0 },
        // 中腹のモクモクした塊（ピンク・ブルー・イエローが混ざるエリア）
        { y: 5.0, r: 11.0, count: 18, size: 10.6 },
        { y: 7.8, r: 9.2, count: 16, size: 9.8 },
        { y: 10.5, r: 7.8, count: 14, size: 9.2 },
        // 頂上の大きく盛り上がる入道雲ドーム
        { y: 13.0, r: 6.2, count: 12, size: 8.6 },
        { y: 15.2, r: 3.6, count: 8, size: 7.8 },
        { y: 16.8, r: 1.2, count: 4, size: 6.8 },
    ];

    let seed = 77;
    const rand = () => {
        seed = (seed * 1664525 + 1013904223) % 4294967296;
        return seed / 4294967296;
    };

    for (let lIdx = 0; lIdx < cloudLayers.length; lIdx++) {
        const layer = cloudLayers[lIdx];
        for (let i = 0; i < layer.count; i++) {
            const angle =
                (i / layer.count) * Math.PI * 2 +
                lIdx * 0.55 +
                (rand() - 0.5) * 0.35;
            const dist = layer.r * (0.45 + rand() * 0.65);
            const px = Math.cos(angle) * dist;
            const pz = Math.sin(angle) * dist;
            const py = layer.y + (rand() - 0.5) * 1.8;

            // 空間座標に応じたパステル3色マーブル配色
            // 左〜中央はスカイブルー、右〜上はパステルピンク、右下寄りにクリームイエロー、頂上は純白
            const zoneVal =
                Math.sin(px * 0.16 + py * 0.12) + Math.cos(pz * 0.15) * 0.5;
            const tint = new THREE.Color();

            if (py > 13.5) {
                tint.copy(colorWhite).lerp(colorPink, 0.35);
            } else if (py < 0.0) {
                // 雲底は淡いラベンダーとピンクの柔らかな影
                tint.copy(colorShadow).lerp(colorPink, 0.55);
            } else if (zoneVal < -0.35) {
                tint.copy(colorBlue).lerp(colorWhite, 0.3);
            } else if (zoneVal > 0.45 && px > 0) {
                tint.copy(colorYellow).lerp(colorPink, 0.42);
            } else {
                tint.copy(colorPink).lerp(colorWhite, 0.28);
            }

            const mat = new THREE.SpriteMaterial({
                map: cottonTexture,
                color: tint,
                transparent: true,
                opacity: 0.94,
                depthWrite: false,
            });

            const puff = new THREE.Sprite(mat);
            puff.position.set(px, py, pz);
            const pScale = layer.size * (0.82 + rand() * 0.38);
            puff.scale.set(pScale * 1.12, pScale * 0.96, 1);
            // 綿毛テクスチャの向きをランダムに回転させて反復感を消す
            puff.material.rotation = rand() * Math.PI * 2;
            towerGroup.add(puff);

            towerPuffSprites.push({
                sprite: puff,
                basePos: new THREE.Vector3(px, py, pz),
                baseScaleX: pScale * 1.12,
                baseScaleY: pScale * 0.96,
                phase: rand() * Math.PI * 2,
                speed: 0.6 + rand() * 0.5,
            });
        }
    }

    // 3. 雲の下から垂れ下がる「星・蝶・オーロラビーズのシャンデリア装飾」
    const strandCount = 16;
    for (let s = 0; s < strandCount; s++) {
        const sAngle = (s / strandCount) * Math.PI * 2 + rand() * 0.4;
        const sRadius = 1.5 + rand() * 8.5;
        const sx = Math.cos(sAngle) * sRadius;
        const sz = Math.sin(sAngle) * sRadius;
        const startY = -1.2 + rand() * 1.4;
        const strandLength = 10.0 + rand() * 11.0;

        const strandGroup = new THREE.Group();
        strandGroup.position.set(sx, startY, sz);

        // 極細の光の糸
        const lineGeo = new THREE.BufferGeometry().setFromPoints([
            new THREE.Vector3(0, 0, 0),
            new THREE.Vector3(0, -strandLength, 0),
        ]);
        const lineMat = new THREE.LineBasicMaterial({
            color: 0xffffff,
            transparent: true,
            opacity: 0.55,
        });
        strandGroup.add(new THREE.Line(lineGeo, lineMat));

        // 糸に沿って星・蝶・ビーズを等間隔に配置
        const itemCount = 5 + Math.floor(rand() * 4);
        for (let k = 1; k <= itemCount; k++) {
            const ratio = k / (itemCount + 0.5);
            const iy = -strandLength * ratio;
            const pick = rand();

            let tex = beadTex;
            let charmScale = 0.85;
            if (pick < 0.34) {
                tex = starTex;
                charmScale = 1.35 + rand() * 0.55;
            } else if (pick < 0.62) {
                tex = butterflyTex;
                charmScale = 1.65 + rand() * 0.65;
            }

            const charmMat = new THREE.SpriteMaterial({
                map: tex,
                transparent: true,
                opacity: 0.92,
                depthWrite: false,
            });
            const charm = new THREE.Sprite(charmMat);
            charm.position.set(
                (rand() - 0.5) * 0.25,
                iy,
                (rand() - 0.5) * 0.25,
            );
            charm.scale.set(charmScale, charmScale, 1);
            strandGroup.add(charm);
        }

        towerGroup.add(strandGroup);
        towerHangingStrands.push({
            group: strandGroup,
            phase: rand() * Math.PI * 2,
            swaySpeed: 0.9 + rand() * 0.6,
        });
    }

    // 4. 雲の周囲とシャンデリアに舞う「十字のキラめき（✦）＆スターダスト」
    const sparkleCount = 95;
    const sparklePositions = new Float32Array(sparkleCount * 3);
    towerSparkleBaseSizes = new Float32Array(sparkleCount);

    for (let i = 0; i < sparkleCount; i++) {
        const ang = rand() * Math.PI * 2;
        const rad = 2.5 + rand() * 14.5;
        const sy = -15.0 + rand() * 34.0;
        sparklePositions[i * 3] = Math.cos(ang) * rad;
        sparklePositions[i * 3 + 1] = sy;
        sparklePositions[i * 3 + 2] = Math.sin(ang) * rad;
        towerSparkleBaseSizes[i] = 1.4 + rand() * 2.4;
    }

    const sparkleGeo = new THREE.BufferGeometry();
    sparkleGeo.setAttribute(
        "position",
        new THREE.BufferAttribute(sparklePositions, 3),
    );
    const sparkleMat = new THREE.PointsMaterial({
        map: glareTex,
        size: 2.6,
        transparent: true,
        opacity: 0.95,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
    });
    towerSparklePoints = new THREE.Points(sparkleGeo, sparkleMat);
    towerGroup.add(towerSparklePoints);

    // 5. 極細の観測リング（控えめに1〜2本添えてMiREAの世界観と繋ぐ）
    const ringSpecs = [
        {
            radius: 16.5,
            tube: 0.045,
            color: 0xffffff,
            rx: Math.PI / 2.15,
            ry: 0.18,
            speedY: 0.15,
            speedZ: 0.04,
            yOffset: 5.5,
        },
        {
            radius: 14.5,
            tube: 0.04,
            color: 0xffb8d9,
            rx: -Math.PI / 2.25,
            ry: -0.22,
            speedY: -0.12,
            speedZ: -0.04,
            yOffset: 2.5,
        },
    ];
    for (const spec of ringSpecs) {
        const ringMat = new THREE.MeshBasicMaterial({
            color: spec.color,
            transparent: true,
            opacity: 0.65,
        });
        const ringMesh = new THREE.Mesh(
            new THREE.TorusGeometry(spec.radius, spec.tube, 8, 96),
            ringMat,
        );
        ringMesh.rotation.x = spec.rx;
        ringMesh.rotation.y = spec.ry;
        ringMesh.position.y = spec.yOffset;
        towerGroup.add(ringMesh);
        towerOrbitalRings.push({
            mesh: ringMesh,
            speedY: spec.speedY,
            speedZ: spec.speedZ,
        });
    }

    // 6. 雲の正面に溶け込む「夢の出発ポータル扉」
    const roseGoldMat = new THREE.MeshStandardMaterial({
        color: 0xf4a4c6,
        emissive: 0xffb8d9,
        emissiveIntensity: 0.55,
        roughness: 0.2,
        metalness: 0.4,
    });

    const gateZ = 10.5;
    const gateY = 2.0;

    const gateFrame = new THREE.Mesh(
        new THREE.BoxGeometry(3.6, 4.6, 0.75),
        roseGoldMat,
    );
    gateFrame.position.set(0, gateY, gateZ);
    towerGroup.add(gateFrame);

    const portalInner = new THREE.Mesh(
        new THREE.PlaneGeometry(2.7, 3.9),
        new THREE.MeshBasicMaterial({ color: 0xffffff }),
    );
    portalInner.position.set(0, gateY, gateZ + 0.4);
    towerGroup.add(portalInner);

    doorLight = new THREE.PointLight(0xffb6d9, 0, 22);
    doorLight.position.set(0, gateY, gateZ + 1.6);
    towerGroup.add(doorLight);

    const doorGeo = new THREE.BoxGeometry(1.36, 3.9, 0.2);
    const doorMat = new THREE.MeshStandardMaterial({
        color: 0xfff5fa,
        emissive: 0xffd2e6,
        emissiveIntensity: 0.35,
        roughness: 0.18,
    });

    leftDoor = new THREE.Mesh(doorGeo, doorMat);
    leftDoor.position.set(-0.68, gateY, gateZ + 0.5);
    towerGroup.add(leftDoor);

    rightDoor = new THREE.Mesh(doorGeo, doorMat);
    rightDoor.position.set(0.68, gateY, gateZ + 0.5);
    towerGroup.add(rightDoor);
}

function createConnectionLinesObject() {
    const maxPairs = 240;
    const positions = new Float32Array(maxPairs * 2 * 3);
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    geometry.setDrawRange(0, 0);

    const material = new THREE.LineBasicMaterial({
        color: 0xf08cb6,
        transparent: true,
        opacity: 0.45,
    });

    connectionLinesMesh = new THREE.LineSegments(geometry, material);
    scene.add(connectionLinesMesh);
}

function loadCloudModel() {
    return new Promise((resolve) => {
        const loader = new GLTFLoader();
        loader.load(
            CLOUD_MODEL_PATH,
            (gltf) => {
                baseCloudTemplate = gltf.scene;
                const box = new THREE.Box3().setFromObject(baseCloudTemplate);
                const size = box.getSize(new THREE.Vector3());
                const maxDim = Math.max(size.x, size.y, size.z) || 1;
                const scale = CLOUD_BASE_SIZE / maxDim;
                baseCloudTemplate.scale.setScalar(scale);
                resolve();
            },
            undefined,
            () => {
                baseCloudTemplate = createFallbackCloudMesh();
                resolve();
            },
        );
    });
}

function createFallbackCloudMesh() {
    const group = new THREE.Group();
    const mat = new THREE.MeshStandardMaterial({ color: 0xffffff });
    const puffs = [
        { x: 0, y: 0.42, z: 0, r: 1.85 },
        { x: -1.5, y: -0.1, z: 0.2, r: 1.35 },
        { x: 1.5, y: -0.1, z: -0.1, r: 1.35 },
        { x: -0.65, y: -0.2, z: 1.2, r: 1.2 },
        { x: 0.75, y: -0.15, z: -1.1, r: 1.2 },
    ];
    for (const p of puffs) {
        const mesh = new THREE.Mesh(
            new THREE.SphereGeometry(p.r, 18, 18),
            mat.clone(),
        );
        mesh.position.set(p.x, p.y, p.z);
        group.add(mesh);
    }
    return group;
}

// ==========================================
//  体験者アバター用の「モヤ（霧）グラデーション」内部シェーダー
// ==========================================
function createInnerMistBlobMaterial(paletteHex) {
    const col1 = new THREE.Color(paletteHex[0] || 0xff8ec2);
    const col2 = new THREE.Color(paletteHex[1] || 0xc9a6ff);
    const col3 = new THREE.Color(paletteHex[2] || 0xffe49e);

    const uniforms = {
        uTime: { value: Math.random() * 20 },
        uColor1: { value: col1 },
        uColor2: { value: col2 },
        uColor3: { value: col3 },
    };
    sharedMistUniforms.push(uniforms);

    return new THREE.ShaderMaterial({
        uniforms,
        transparent: true,
        depthWrite: false,
        vertexShader: `
      varying vec3 vLocalPos;
      varying vec3 vNormal;
      varying vec3 vViewDir;

      void main() {
        vLocalPos = position;
        vec4 worldPos = modelMatrix * vec4(position, 1.0);
        vNormal = normalize(mat3(modelMatrix) * normal);
        vViewDir = normalize(cameraPosition - worldPos.xyz);
        gl_Position = projectionMatrix * viewMatrix * worldPos;
      }
    `,
        fragmentShader: `
      uniform float uTime;
      uniform vec3 uColor1;
      uniform vec3 uColor2;
      uniform vec3 uColor3;

      varying vec3 vLocalPos;
      varying vec3 vNormal;
      varying vec3 vViewDir;

      void main() {
        float mistWave1 = sin(vLocalPos.x * 1.1 + uTime * 0.65) * 0.35
                        + cos(vLocalPos.y * 0.95 - uTime * 0.5) * 0.35;
        float mistWave2 = sin(vLocalPos.z * 1.0 + uTime * 0.55) * 0.35
                        + cos(vLocalPos.x * 0.85 + uTime * 0.45) * 0.3;

        float mixA = smoothstep(-1.1, 1.1, vLocalPos.x * 0.45 + vLocalPos.y * 0.3 + mistWave1);
        float mixB = smoothstep(-1.0, 1.0, vLocalPos.y * 0.5 - vLocalPos.z * 0.4 + mistWave2);

        vec3 blended = mix(uColor1, uColor2, mixA);
        blended = mix(blended, uColor3, mixB * 0.75);

        float ndotv = clamp(abs(dot(normalize(vNormal), normalize(vViewDir))), 0.0, 1.0);
        blended = mix(blended, vec3(1.0, 0.98, 0.96), pow(ndotv, 2.2) * 0.42);

        float mistFade = smoothstep(0.12, 0.78, ndotv);
        gl_FragColor = vec4(blended, mistFade * 0.72);
      }
    `,
    });
}

// ==========================================
//  体験者アバター用の「すりガラスの膜」シェーダー
// ==========================================
function createOuterFrostedMembraneMaterial(tintColor, isMine) {
    return new THREE.ShaderMaterial({
        uniforms: {
            uTintColor: { value: tintColor },
            uMembraneColor: { value: new THREE.Color(0xffffff) },
            uInnerAlpha: { value: isMine ? 0.44 : 0.48 },
            uRimAlpha: { value: isMine ? 0.96 : 0.92 },
        },
        transparent: true,
        depthWrite: false,
        vertexShader: `
      varying vec3 vNormal;
      varying vec3 vViewDir;

      void main() {
        vec4 worldPos = modelMatrix * vec4(position, 1.0);
        vNormal = normalize(mat3(modelMatrix) * normal);
        vViewDir = normalize(cameraPosition - worldPos.xyz);
        gl_Position = projectionMatrix * viewMatrix * worldPos;
      }
    `,
        fragmentShader: `
      uniform vec3 uTintColor;
      uniform vec3 uMembraneColor;
      uniform float uInnerAlpha;
      uniform float uRimAlpha;

      varying vec3 vNormal;
      varying vec3 vViewDir;

      void main() {
        float ndotv = clamp(abs(dot(normalize(vNormal), normalize(vViewDir))), 0.0, 1.0);
        float rim = pow(1.0 - ndotv, 1.35);

        vec3 glassTint = mix(uTintColor, vec3(1.0), 0.72);
        vec3 col = mix(glassTint, uMembraneColor, rim * 0.92);
        float alpha = mix(uInnerAlpha, uRimAlpha, rim);

        gl_FragColor = vec4(col, alpha);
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
    if (meshSize.x < cloudSize.x * 0.25 && meshSize.y < cloudSize.y * 0.35) {
        return true;
    }
    return false;
}

function createColoredCloudInstance(
    tintHexColor,
    isMine = false,
    paletteHex = null,
) {
    const wrapper = new THREE.Group();
    const tintColor = new THREE.Color(tintHexColor);
    const colors3 =
        paletteHex && paletteHex.length >= 3
            ? paletteHex
            : buildFallbackPalette(tintHexColor);

    const cloudBox = new THREE.Box3().setFromObject(baseCloudTemplate);

    const innerCloudModel = baseCloudTemplate.clone();
    innerCloudModel.scale.multiplyScalar(0.76);
    const innerMistMat = createInnerMistBlobMaterial(colors3);

    innerCloudModel.traverse((child) => {
        if (child.isMesh) {
            if (isEyeMesh(child, cloudBox)) {
                child.visible = false;
            } else {
                child.material = innerMistMat;
                child.renderOrder = 1;
            }
        }
    });
    wrapper.add(innerCloudModel);

    const outerCloudModel = baseCloudTemplate.clone();
    const outerMembraneMat = createOuterFrostedMembraneMaterial(
        tintColor,
        isMine,
    );
    const pureWhiteEyeMat = new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: false,
    });

    let hasEyeInModel = false;
    outerCloudModel.traverse((child) => {
        if (child.isMesh) {
            if (isEyeMesh(child, cloudBox)) {
                hasEyeInModel = true;
                child.material = pureWhiteEyeMat;
                child.renderOrder = 4;
            } else {
                child.material = outerMembraneMat;
                child.renderOrder = 2;
            }
        }
    });
    wrapper.add(outerCloudModel);

    if (!hasEyeInModel) {
        const eyeGroup = new THREE.Group();
        const eyeGeo = new THREE.CapsuleGeometry(0.12, 0.46, 6, 12);
        const leftEye = new THREE.Mesh(eyeGeo, pureWhiteEyeMat);
        const rightEye = new THREE.Mesh(eyeGeo, pureWhiteEyeMat);

        leftEye.position.set(-0.42, 0.22, 1.88);
        rightEye.position.set(0.42, 0.22, 1.88);
        leftEye.rotation.z = -0.08;
        rightEye.rotation.z = -0.08;
        leftEye.renderOrder = 4;
        rightEye.renderOrder = 4;

        eyeGroup.add(leftEye, rightEye);
        wrapper.add(eyeGroup);
    }

    if (isMine) {
        const ringGeo = new THREE.RingGeometry(2.35, 2.8, 36);
        const ringMat = new THREE.MeshBasicMaterial({
            color: 0xffffff,
            side: THREE.DoubleSide,
            transparent: true,
            opacity: 0.88,
        });
        const myRing = new THREE.Mesh(ringGeo, ringMat);
        myRing.rotation.x = -Math.PI / 2;
        myRing.position.y = -1.85;
        wrapper.add(myRing);
    }

    const glowSprite = createSoftGlowSprite(tintColor);
    glowSprite.scale.set(isMine ? 10.5 : 7.8, isMine ? 10.5 : 7.8, 1);
    wrapper.add(glowSprite);

    const symbol =
        CHAT_SYMBOLS[Math.floor(Math.random() * CHAT_SYMBOLS.length)];
    const bubbleSprite = createChatBubbleSprite(symbol);
    bubbleSprite.position.set(0, 3.9, 0);
    bubbleSprite.scale.set(0.01, 0.01, 1);
    bubbleSprite.visible = false;
    wrapper.add(bubbleSprite);

    return { wrapper, bubbleSprite };
}

function createSoftGlowSprite(threeColor) {
    const canvas = document.createElement("canvas");
    canvas.width = 48;
    canvas.height = 48;
    const ctx = canvas.getContext("2d");
    const r = Math.round(threeColor.r * 255);
    const g = Math.round(threeColor.g * 255);
    const b = Math.round(threeColor.b * 255);
    const grad = ctx.createRadialGradient(24, 24, 2, 24, 24, 22);
    grad.addColorStop(0, `rgba(${r}, ${g}, ${b}, 0.4)`);
    grad.addColorStop(0.5, `rgba(${r}, ${g}, ${b}, 0.14)`);
    grad.addColorStop(1, `rgba(${r}, ${g}, ${b}, 0)`);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 48, 48);

    const texture = new THREE.CanvasTexture(canvas);
    return new THREE.Sprite(
        new THREE.SpriteMaterial({
            map: texture,
            transparent: true,
            depthWrite: false,
        }),
    );
}

function createChatBubbleSprite(symbol) {
    const canvas = document.createElement("canvas");
    canvas.width = 80;
    canvas.height = 80;
    const ctx = canvas.getContext("2d");

    ctx.fillStyle = "rgba(255, 255, 255, 0.94)";
    ctx.beginPath();
    ctx.arc(40, 36, 25, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = "rgba(235, 130, 175, 0.85)";
    ctx.lineWidth = 3.5;
    ctx.stroke();

    ctx.fillStyle = "rgba(255, 255, 255, 0.94)";
    ctx.beginPath();
    ctx.moveTo(35, 60);
    ctx.lineTo(40, 68);
    ctx.lineTo(45, 60);
    ctx.fill();

    ctx.fillStyle = "#d96b98";
    ctx.font = "bold 28px sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(symbol, 40, 37);

    const texture = new THREE.CanvasTexture(canvas);
    return new THREE.Sprite(
        new THREE.SpriteMaterial({
            map: texture,
            transparent: true,
            depthWrite: false,
        }),
    );
}

function initDreamClusters() {
    dreamClusters = [];
    const clusterCount = 14;
    for (let i = 0; i < clusterCount; i++) {
        const angle = i * 2.39996 + (Math.random() - 0.5) * 0.3;
        const t = (i + 0.5) / clusterCount;
        const dist = 30 + Math.sqrt(t) * (WORLD_MAX_RADIUS - 36);
        const elevation = (Math.random() - 0.42) * 26.0;
        dreamClusters.push({
            x: Math.cos(angle) * dist,
            z: Math.sin(angle) * dist,
            y: elevation,
            orbitAngle: angle,
            orbitRadius: dist,
            orbitSpeed:
                (Math.random() > 0.5 ? 1 : -1) * (0.6 / Math.max(dist, 20)),
        });
    }
}

function spawnInitialClouds() {
    const samplePalettes = [
        [0xff8ec2, 0xc9a6ff, 0xffe49e],
        [0x8cc8ff, 0xb8f2e6, 0xe6d6ff],
        [0xc9a6ff, 0xff9ebb, 0xfff0b3],
        [0xffbe94, 0xff8ec2, 0xfff2cc],
        [0x94e5c4, 0x8cc8ff, 0xf3e8ff],
        [0xffa6d6, 0xb5b8ff, 0xffe8c2],
    ];
    const initialCount = 34;

    for (let i = 0; i < initialCount; i++) {
        const pal = samplePalettes[i % samplePalettes.length];
        const clusterIdx = i % dreamClusters.length;
        const cluster = dreamClusters[clusterIdx];

        const localAngle = Math.random() * Math.PI * 2;
        const localDist = 4.0 + Math.random() * 12.0;
        const posX = cluster.x + Math.cos(localAngle) * localDist;
        const posZ = cluster.z + Math.sin(localAngle) * localDist;
        const posY = cluster.y + (Math.random() - 0.5) * 4.5;

        const { wrapper, bubbleSprite } = createColoredCloudInstance(
            pal[0],
            false,
            pal,
        );
        wrapper.position.set(posX, posY, posZ);
        scene.add(wrapper);

        cloudAvatars.push({
            mesh: wrapper,
            bubbleSprite,
            dreamMeta: null,
            isMine: false,
            state: "FLOATING",
            emergeProgress: 1,
            clusterIndex: clusterIdx,
            vx: (Math.random() - 0.5) * 0.03,
            vy: 0,
            vz: (Math.random() - 0.5) * 0.03,
            wanderAngle: Math.random() * Math.PI * 2,
            bobOffset: Math.random() * Math.PI * 2,
            baseY: posY,
            chatTimer: 0,
            chatPartner: null,
        });
    }
}

function spawnExistingUserCloud(dreamMeta, isMine = false) {
    const clusterIdx = isMine
        ? 0
        : Math.floor(Math.random() * dreamClusters.length);
    const cluster = dreamClusters[clusterIdx];
    const localAngle = Math.random() * Math.PI * 2;
    const localDist = 4.0 + Math.random() * 8.0;
    const posX = cluster.x + Math.cos(localAngle) * localDist;
    const posZ = cluster.z + Math.sin(localAngle) * localDist;
    const posY = cluster.y + (Math.random() - 0.5) * 3.0;

    const { wrapper, bubbleSprite } = createColoredCloudInstance(
        dreamMeta.colorHex,
        isMine,
        dreamMeta.paletteHex,
    );
    wrapper.position.set(posX, posY, posZ);
    scene.add(wrapper);

    cloudAvatars.push({
        mesh: wrapper,
        bubbleSprite,
        dreamMeta,
        isMine,
        state: "FLOATING",
        emergeProgress: 1,
        clusterIndex: clusterIdx,
        vx: 0,
        vy: 0,
        vz: 0,
        wanderAngle: Math.random() * Math.PI * 2,
        bobOffset: Math.random() * Math.PI * 2,
        baseY: posY,
        chatTimer: 0,
        chatPartner: null,
    });
}

function spawnCloudFromTowerDoor(
    tintHexColor = 0xff8ec2,
    dreamMeta = null,
    isMine = false,
) {
    doorKeepOpenTimer = 3.2;

    const palette = dreamMeta
        ? dreamMeta.paletteHex
        : buildFallbackPalette(tintHexColor);
    const { wrapper, bubbleSprite } = createColoredCloudInstance(
        tintHexColor,
        isMine,
        palette,
    );
    wrapper.position.set(0, 2.0, 10.5);
    wrapper.scale.setScalar(0.18);
    scene.add(wrapper);

    const targetClusterIdx = isMine
        ? 0
        : Math.floor(Math.random() * dreamClusters.length);
    const spreadAngle = (Math.random() - 0.5) * Math.PI * 0.85;
    const targetDist = 25 + Math.random() * 18;
    const targetHeight = 2.0 + (Math.random() - 0.35) * 10.0;

    const targetPos = new THREE.Vector3(
        Math.sin(spreadAngle) * targetDist,
        targetHeight,
        Math.cos(spreadAngle) * targetDist,
    );

    cloudAvatars.push({
        mesh: wrapper,
        bubbleSprite,
        dreamMeta,
        isMine,
        state: "EMERGING",
        emergeProgress: 0,
        startScale: 0.18,
        targetScale: 1.0,
        targetPos,
        clusterIndex: targetClusterIdx,
        vx: 0,
        vy: 0,
        vz: 0,
        wanderAngle: spreadAngle,
        bobOffset: Math.random() * Math.PI * 2,
        baseY: targetHeight,
        chatTimer: 0,
        chatPartner: null,
    });
}

function setupExploreUI() {
    const drawer = document.getElementById("pocket-drawer");
    document.getElementById("btn-pocket")?.addEventListener("click", () => {
        drawer.classList.add("is-open");
    });
    document
        .getElementById("btn-close-drawer")
        ?.addEventListener("click", () => {
            drawer.classList.remove("is-open");
        });
}

function startAutoCollectWander() {
    setInterval(() => {
        const uncollected = otherDreamsPool.filter(
            (m) => !savedPocketIds.has(m.id),
        );
        if (uncollected.length === 0) return;

        const picked =
            uncollected[Math.floor(Math.random() * uncollected.length)];
        addToPocket(picked, false, true);
    }, 8500);
}

function showCollectToast(colorCss) {
    const toast = document.getElementById("collect-toast");
    const dot = document.getElementById("collect-toast-dot");
    if (!toast || !dot) return;

    dot.style.backgroundColor = colorCss || "#ff8ec2";
    toast.classList.add("is-visible");

    if (toastTimeoutId) clearTimeout(toastTimeoutId);
    toastTimeoutId = setTimeout(() => {
        toast.classList.remove("is-visible");
    }, 3000);
}

function addToPocket(meta, isSelf = false, notify = true) {
    if (!meta || !meta.id || !meta.imageUrl || savedPocketIds.has(meta.id))
        return;
    savedPocketIds.add(meta.id);

    const countEl = document.getElementById("pocket-count");
    if (countEl) countEl.textContent = String(savedPocketIds.size);

    const grid = document.getElementById("pocket-grid");
    if (!grid) return;

    const item = document.createElement("div");
    item.className = "pocket-item";
    item.innerHTML = `
    <img src="${meta.imageUrl}" alt="" />
    <span class="pocket-item__tag">
      <span class="pocket-item__dot" style="background:${meta.colorCss}"></span>
      ${isSelf ? "あなたの夢" : "出会った記憶"}
    </span>
  `;
    grid.prepend(item);

    if (notify && !isSelf) {
        showCollectToast(meta.colorCss);
    }
}

function animate() {
    const delta = clock.getDelta();
    const elapsed = clock.getElapsedTime();

    if (skyUniforms) skyUniforms.uTime.value = elapsed;

    for (let i = 0; i < sharedMistUniforms.length; i++) {
        sharedMistUniforms[i].uTime.value += delta;
    }

    if (innerGridLines) {
        innerGridLines.rotation.y = elapsed * 0.015;
    }
    if (outerGridLines) {
        outerGridLines.rotation.y = -elapsed * 0.01;
    }

    // 綿あめ積乱雲全体のふわふわ浮遊
    if (towerGroup) {
        towerGroup.position.y = Math.sin(elapsed * 0.7) * 0.75;
    }

    // 雲パフ1つ1つの呼吸するような微細なふくらみ
    for (let i = 0; i < towerPuffSprites.length; i++) {
        const p = towerPuffSprites[i];
        const pulse = 1.0 + Math.sin(elapsed * p.speed + p.phase) * 0.035;
        p.sprite.scale.set(p.baseScaleX * pulse, p.baseScaleY * pulse, 1);
    }

    // シャンデリア（星と蝶の飾り）のゆらゆら揺れ
    for (let i = 0; i < towerHangingStrands.length; i++) {
        const s = towerHangingStrands[i];
        s.group.rotation.z = Math.sin(elapsed * s.swaySpeed + s.phase) * 0.055;
        s.group.rotation.x =
            Math.cos(elapsed * s.swaySpeed * 0.8 + s.phase) * 0.04;
    }

    // 十字キラめきの明滅
    if (towerSparklePoints) {
        towerSparklePoints.material.opacity =
            0.65 + Math.sin(elapsed * 2.6) * 0.3;
    }

    for (let i = 0; i < towerOrbitalRings.length; i++) {
        const r = towerOrbitalRings[i];
        r.mesh.rotation.y += r.speedY * delta;
        r.mesh.rotation.z += r.speedZ * delta;
    }

    if (doorKeepOpenTimer > 0) {
        doorKeepOpenTimer -= delta;
        doorOpenProgress = THREE.MathUtils.lerp(doorOpenProgress, 1, 0.08);
    } else {
        doorOpenProgress = THREE.MathUtils.lerp(doorOpenProgress, 0, 0.05);
    }

    if (leftDoor && rightDoor) {
        leftDoor.position.x = -0.68 - doorOpenProgress * 1.15;
        rightDoor.position.x = 0.68 + doorOpenProgress * 1.15;
        doorLight.intensity = doorOpenProgress * 4.5;
    }

    for (const c of dreamClusters) {
        c.orbitAngle += c.orbitSpeed * delta;
        c.x = Math.cos(c.orbitAngle) * c.orbitRadius;
        c.z = Math.sin(c.orbitAngle) * c.orbitRadius;
    }

    updateCloudAvatars(delta, elapsed);

    if (isExploreMode) {
        controls.update();
    } else {
        camera.position.set(
            Math.sin(elapsed * 0.18) * 5.0,
            4.5 + Math.cos(elapsed * 0.24) * 1.4,
            52.0,
        );
        camera.lookAt(0, 1.5, 0);
    }

    renderer.render(scene, camera);
}

function updateCloudAvatars(delta, elapsed) {
    const linePositions =
        connectionLinesMesh.geometry.attributes.position.array;
    let lineVertexCount = 0;
    const len = cloudAvatars.length;

    for (let i = 0; i < len; i++) {
        const a = cloudAvatars[i];

        if (a.state === "EMERGING") {
            a.emergeProgress += delta * 0.55;
            const t = Math.min(a.emergeProgress, 1);
            const ease = 1 - Math.pow(1 - t, 3);

            const startPos = new THREE.Vector3(0, 2.0, 10.5);
            a.mesh.position.lerpVectors(startPos, a.targetPos, ease);
            a.mesh.position.y += Math.sin(t * Math.PI) * 2.2;

            const s = THREE.MathUtils.lerp(a.startScale, a.targetScale, ease);
            a.mesh.scale.setScalar(s);

            if (t >= 1) {
                a.state = "FLOATING";
                a.baseY = a.mesh.position.y;
            }
            continue;
        }

        if (Math.random() < 0.001) {
            a.clusterIndex = Math.floor(Math.random() * dreamClusters.length);
        }

        const myCluster = dreamClusters[a.clusterIndex];

        if (a.chatTimer > 0 && a.chatPartner) {
            a.chatTimer -= delta;
            const dx = a.chatPartner.mesh.position.x - a.mesh.position.x;
            const dz = a.chatPartner.mesh.position.z - a.mesh.position.z;
            const targetAngle = Math.atan2(dx, dz);
            a.mesh.rotation.y = THREE.MathUtils.lerp(
                a.mesh.rotation.y,
                targetAngle,
                0.1,
            );

            const nodBounce =
                Math.abs(Math.sin(elapsed * 7 + a.bobOffset)) * 0.45;
            a.mesh.position.y = a.baseY + nodBounce;

            a.bubbleSprite.visible = true;
            const bScale = THREE.MathUtils.lerp(
                a.bubbleSprite.scale.x,
                2.2,
                0.15,
            );
            a.bubbleSprite.scale.set(bScale, bScale, 1);

            if (lineVertexCount < 460) {
                linePositions[lineVertexCount * 3] = a.mesh.position.x;
                linePositions[lineVertexCount * 3 + 1] = a.mesh.position.y;
                linePositions[lineVertexCount * 3 + 2] = a.mesh.position.z;
                lineVertexCount++;

                linePositions[lineVertexCount * 3] =
                    a.chatPartner.mesh.position.x;
                linePositions[lineVertexCount * 3 + 1] =
                    a.chatPartner.mesh.position.y;
                linePositions[lineVertexCount * 3 + 2] =
                    a.chatPartner.mesh.position.z;
                lineVertexCount++;
            }

            if (a.chatTimer <= 0) {
                a.chatPartner = null;
                a.bubbleSprite.visible = false;
                a.bubbleSprite.scale.set(0.01, 0.01, 1);
            }
            continue;
        }

        a.wanderAngle += (Math.random() - 0.5) * 0.09;
        a.vx += Math.cos(a.wanderAngle) * 0.0022;
        a.vz += Math.sin(a.wanderAngle) * 0.0022;

        const dxCluster = myCluster.x - a.mesh.position.x;
        const dzCluster = myCluster.z - a.mesh.position.z;
        const distClusterSq = dxCluster * dxCluster + dzCluster * dzCluster;
        if (distClusterSq > 56.25) {
            const invDist = 1 / Math.sqrt(distClusterSq);
            a.vx += dxCluster * invDist * 0.0042;
            a.vz += dzCluster * invDist * 0.0042;
        }

        a.baseY = THREE.MathUtils.lerp(a.baseY, myCluster.y, 0.01);

        const distTowerSq =
            a.mesh.position.x * a.mesh.position.x +
            a.mesh.position.z * a.mesh.position.z;
        if (distTowerSq < 484) {
            const invT = 1 / (Math.sqrt(distTowerSq) || 1);
            a.vx += a.mesh.position.x * invT * 0.009;
            a.vz += a.mesh.position.z * invT * 0.009;
        } else if (distTowerSq > WORLD_MAX_RADIUS * WORLD_MAX_RADIUS) {
            const invT = 1 / Math.sqrt(distTowerSq);
            a.vx -= a.mesh.position.x * invT * 0.012;
            a.vz -= a.mesh.position.z * invT * 0.012;
        }

        for (let j = i + 1; j < len; j++) {
            const b = cloudAvatars[j];
            if (b.state !== "FLOATING") continue;

            const dx = b.mesh.position.x - a.mesh.position.x;
            const dy = b.mesh.position.y - a.mesh.position.y;
            const dz = b.mesh.position.z - a.mesh.position.z;
            const dSq = dx * dx + dy * dy + dz * dz;

            if (dSq < 90.25 && dSq > 0.0001) {
                const d = Math.sqrt(dSq);
                if (d < 6.5) {
                    const push = ((6.5 - d) * 0.0028) / d;
                    a.vx -= dx * push;
                    a.vz -= dz * push;
                    b.vx += dx * push;
                    b.vz += dz * push;
                }

                const involvesMine = a.isMine || b.isMine;
                const chatChance = involvesMine ? 0.045 : 0.008;

                if (
                    a.chatTimer <= 0 &&
                    b.chatTimer <= 0 &&
                    Math.random() < chatChance
                ) {
                    const chatDuration = 3.0 + Math.random() * 2.5;
                    a.chatTimer = chatDuration;
                    b.chatTimer = chatDuration;
                    a.chatPartner = b;
                    b.chatPartner = a;

                    if (isExploreMode) {
                        if (a.isMine && b.dreamMeta) {
                            addToPocket(b.dreamMeta, false, true);
                        } else if (b.isMine && a.dreamMeta) {
                            addToPocket(a.dreamMeta, false, true);
                        }
                    }
                }
            }
        }

        a.vx *= 0.94;
        a.vz *= 0.94;
        a.mesh.position.x += a.vx;
        a.mesh.position.z += a.vz;
        a.mesh.position.y =
            a.baseY + Math.sin(elapsed * 1.8 + a.bobOffset) * 0.35;

        if (a.vx * a.vx + a.vz * a.vz > 0.000004) {
            const targetRotY = Math.atan2(a.vx, a.vz);
            a.mesh.rotation.y = THREE.MathUtils.lerp(
                a.mesh.rotation.y,
                targetRotY,
                0.04,
            );
        }
    }

    connectionLinesMesh.geometry.setDrawRange(0, lineVertexCount);
    connectionLinesMesh.geometry.attributes.position.needsUpdate = true;
}

function onWindowResize() {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
}

init();
