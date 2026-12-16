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
const MAX_COLLECTED_DREAMS = 10;

// グリッドドームの半径と、カメラが絶対に出られない安全半径（めり込み防止）
const INNER_GRID_RADIUS = 215;
const CAMERA_SAFE_MAX_RADIUS = 182;
const TARGET_SAFE_MAX_RADIUS = 115;

// 収集スピード設定：3分に1枚（180,000ミリ秒）
const COLLECT_INTERVAL_MS = 3 * 60 * 1000;

// リセット基準日時：この時刻より前にアップされた古い低画質テストデータをすべて無視する
const WORLD_RESET_TIMESTAMP = new Date("2026-12-14T12:49:00+09:00").getTime();

// cloud.glb の正面（目がある方向）をZ+側（カメラ正面）に向けるための90度補正角
const CLOUD_FRONT_YAW = -Math.PI / 2;

// yumetタブ時のカメラオフセット（少し離してわずかに俯瞰で見下ろす角度）
const YUMET_CAM_OFFSET_Y = 3.8;
const YUMET_CAM_OFFSET_Z = 16.8;

const STORAGE_COLLECTED_KEY = "mirea_yumet_collected_v2";
const STORAGE_FAVORITES_KEY = "mirea_yumet_favorites_v2";
const STORAGE_RESET_VERSION_KEY = "mirea_world_reset_version";
const CURRENT_RESET_VERSION = "2026-12-14-1249";

let scene, camera, renderer, controls;
let skyUniforms;
let gridDomeGroup, innerGridLines, outerGridLines;

// 夢の浮島（Dream Floating Island）関連
let islandGroup,
    islandOrbitGroup,
    islandBeamMesh,
    islandCastleLight,
    waterfallUniforms;
let islandOrbitingPlanets = [];
let islandBubbles = [];
let islandBalloonGroup = null;
let islandMiniCloudIsland = null;
let islandSparklePoints = null;
let islandSpawnGlowProgress = 0;
let islandSpawnKeepTimer = 0;

let baseCloudTemplate = null;
let cloudAvatars = [];
let myCloudAvatar = null;
let dreamClusters = [];
let connectionLinesMesh = null;
const clock = new THREE.Clock();

const knownDocIds = new Set();
const otherDreamsPool = [];
const sharedMistUniforms = [];
let isInitialSnapshotLoaded = false;
let bannerTimeoutId = null;
let lastCollectedTime = 0;

// スマホUI・カメラモード状態
let activeTab = "mirea"; // "mirea" | "yumet"
let collectedDreams = []; // 最大10件 [{ id, imageUrl, colorCss }]
let favoriteDreamIds = new Set();
let lightboxCurrentDreamId = null;

// yumetタブ専用インタラクション＆空間演出状態
let yumetSparkles = null;
let yumetDistantCloudsGroup = null;
let yumetDistantCloudItems = [];
let yumetHaloRing = null;
let shootingStarGroup = null;
const shootingStarState = {
    active: false,
    progress: 0,
    duration: 1.6,
    cooldown: 3.0,
    startPos: new THREE.Vector3(),
    endPos: new THREE.Vector3(),
};
const yumetSparkleData = [];
const yumetInteraction = {
    isPointerDown: false,
    downTime: 0,
    downX: 0,
    downY: 0,
    targetLookX: 0,
    targetLookY: 0,
    currentLookX: 0,
    currentLookY: 0,
    bounceVelocity: 0,
    bounceOffset: 0,
    squashTime: 0,
    reactionBubbleTimer: 0,
};

const CHAT_SYMBOLS = ["♡", "♪", "✦", "✧", "☁"];

function ensureCleanStorageAfterReset() {
    try {
        const savedVersion = localStorage.getItem(STORAGE_RESET_VERSION_KEY);
        if (savedVersion !== CURRENT_RESET_VERSION) {
            localStorage.removeItem("mirea_yumet_collected_v1");
            localStorage.removeItem("mirea_yumet_favorites_v1");
            localStorage.removeItem(STORAGE_COLLECTED_KEY);
            localStorage.removeItem(STORAGE_FAVORITES_KEY);
            localStorage.setItem(
                STORAGE_RESET_VERSION_KEY,
                CURRENT_RESET_VERSION,
            );
        }
    } catch (e) {
        console.warn("Storage reset notice:", e);
    }
}

function loadSavedBoxState() {
    ensureCleanStorageAfterReset();
    try {
        const rawList = JSON.parse(
            localStorage.getItem(STORAGE_COLLECTED_KEY) || "[]",
        );
        if (Array.isArray(rawList)) {
            const seen = new Set();
            collectedDreams = rawList
                .filter((item) => {
                    if (!item || !item.id || !item.imageUrl) return false;
                    if (myDreamId && item.id === myDreamId) return false;
                    if (seen.has(item.id)) return false;
                    seen.add(item.id);
                    return true;
                })
                .slice(0, MAX_COLLECTED_DREAMS);
        }
        const rawFavs = JSON.parse(
            localStorage.getItem(STORAGE_FAVORITES_KEY) || "[]",
        );
        if (Array.isArray(rawFavs)) {
            favoriteDreamIds = new Set(rawFavs);
        }
    } catch (e) {
        collectedDreams = [];
        favoriteDreamIds = new Set();
    }
}

function saveBoxState() {
    try {
        localStorage.setItem(
            STORAGE_COLLECTED_KEY,
            JSON.stringify(collectedDreams),
        );
        localStorage.setItem(
            STORAGE_FAVORITES_KEY,
            JSON.stringify([...favoriteDreamIds]),
        );
    } catch (e) {
        console.warn("Storage save notice:", e);
    }
}

function getDocTimestampMs(createdAt) {
    if (!createdAt) return Date.now();
    if (typeof createdAt.toMillis === "function") {
        return createdAt.toMillis();
    }
    if (typeof createdAt.seconds === "number") {
        return createdAt.seconds * 1000;
    }
    if (typeof createdAt === "number") {
        return createdAt;
    }
    return Date.now();
}

// カメラと注視点が絶対にグリッドドームの外側へ出ないように制限する
function clampCameraInsideDome() {
    if (!camera || !controls) return;
    if (activeTab === "yumet") return;

    const targetDist = controls.target.length();
    if (targetDist > TARGET_SAFE_MAX_RADIUS) {
        controls.target.multiplyScalar(TARGET_SAFE_MAX_RADIUS / targetDist);
    }

    const camDist = camera.position.length();
    if (camDist > CAMERA_SAFE_MAX_RADIUS) {
        camera.position.multiplyScalar(CAMERA_SAFE_MAX_RADIUS / camDist);
    }
}

async function init() {
    const appEl = document.getElementById("world-app");
    const container = document.getElementById("canvas-container");

    scene = new THREE.Scene();
    scene.fog = new THREE.FogExp2(0xfff6fa, 0.0012);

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
    renderer.toneMappingExposure = 1.04;
    renderer.domElement.style.touchAction = "none";
    container.appendChild(renderer.domElement);

    controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.07;
    controls.screenSpacePanning = true;
    controls.panSpeed = 1.35;
    controls.zoomSpeed = 1.15;
    controls.rotateSpeed = 0.72;
    controls.maxPolarAngle = Math.PI * 0.85;
    controls.minPolarAngle = Math.PI * 0.15;
    controls.minDistance = 24;
    controls.maxDistance = 135;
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

    controls.addEventListener("change", clampCameraInsideDome);

    if (isExploreMode) {
        loadSavedBoxState();
        appEl.classList.remove("is-monitor-mode");
        controls.enabled = true;
        camera.position.set(18, 12, 58);
        setupExploreUI();
        setupBoxSheetSwipeToClose();
        setupYumetTouchInteraction(renderer.domElement);
        renderBoxContents();
        startAutoCollectWander();
    } else {
        appEl.classList.add("is-monitor-mode");
        controls.enabled = false;
    }

    setupLights();
    createAnimatedDreamSky();
    createCelestialGridDome();
    createDreamFloatingIsland();
    createConnectionLinesObject();
    createYumetSparkleSystem();
    createYumetAtmosphereEffects();

    await loadCloudModel();

    createYumetDistantClouds();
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
                const isMine = Boolean(myDreamId && docId === myDreamId);

                const docTimeMs = getDocTimestampMs(data.createdAt);
                if (!isMine && docTimeMs < WORLD_RESET_TIMESTAMP) {
                    return;
                }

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

                if (!isMine && dreamMeta.imageUrl) {
                    otherDreamsPool.push(dreamMeta);
                }

                if (!isInitialSnapshotLoaded) {
                    spawnExistingUserCloud(dreamMeta, isMine);
                } else {
                    spawnCloudFromIslandCastle(hexColor, dreamMeta, isMine);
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

// ==========================================
//  クレイ（粘土・陶器）風の立体陰影を出す3点ライティング
// ==========================================
function setupLights() {
    // 影側を少しローズラベンダーにして立体感と丸みを強調
    const hemiLight = new THREE.HemisphereLight(0xfff9f3, 0xd8a8c2, 1.35);
    hemiLight.position.set(0, 90, 0);
    scene.add(hemiLight);

    // メインの暖色キーライト（斜め上から陰影を作る）
    const dirLight = new THREE.DirectionalLight(0xfff2e3, 1.55);
    dirLight.position.set(32, 58, 42);
    scene.add(dirLight);

    // 輪郭を柔らかく浮かび上がらせるリムライト
    const rimLight = new THREE.DirectionalLight(0xffbfd8, 0.95);
    rimLight.position.set(-42, 18, -32);
    scene.add(rimLight);
}

// ==========================================
//  背景の白ベース天球 ＋ 点在するピンク・紫などの夢色モヤ
// ==========================================
function createAnimatedDreamSky() {
    skyUniforms = {
        uTime: { value: 0 },
        uBaseWhite: { value: new THREE.Color(0xfffdfe) },
        uMistPink: { value: new THREE.Color(0xffb5d8) },
        uMistPurple: { value: new THREE.Color(0xcab8ff) },
        uMistAqua: { value: new THREE.Color(0xbce8ff) },
        uMistPeach: { value: new THREE.Color(0xffe0c2) },
    };

    const skyGeo = new THREE.SphereGeometry(380, 36, 36);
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
      uniform vec3 uBaseWhite;
      uniform vec3 uMistPink;
      uniform vec3 uMistPurple;
      uniform vec3 uMistAqua;
      uniform vec3 uMistPeach;
      varying vec3 vWorldPosition;

      float mistPocket(vec3 p, vec3 center, float radius) {
        float d = length(p - center);
        return smoothstep(radius, radius * 0.12, d);
      }

      void main() {
        vec3 dir = normalize(vWorldPosition);

        vec3 flow = vec3(
          sin(dir.y * 2.6 + uTime * 0.18) * 0.16,
          cos(dir.z * 2.4 - uTime * 0.15) * 0.16,
          sin(dir.x * 2.5 + uTime * 0.16) * 0.16
        );
        vec3 p = dir + flow;

        float pink1 = mistPocket(p, normalize(vec3(0.75, 0.35, 0.45)), 0.72);
        float pink2 = mistPocket(p, normalize(vec3(-0.65, -0.25, 0.68)), 0.68);
        float pink3 = mistPocket(p, normalize(vec3(0.15, 0.85, -0.45)), 0.65);
        float pink4 = mistPocket(p, normalize(vec3(-0.35, -0.78, -0.52)), 0.70);
        float pinkMask = clamp(pink1 + pink2 + pink3 + pink4, 0.0, 1.0) * 0.62;

        float purple1 = mistPocket(p, normalize(vec3(-0.78, 0.42, -0.35)), 0.74);
        float purple2 = mistPocket(p, normalize(vec3(0.58, -0.48, -0.62)), 0.70);
        float purple3 = mistPocket(p, normalize(vec3(-0.12, 0.25, 0.94)), 0.64);
        float purple4 = mistPocket(p, normalize(vec3(0.45, -0.82, 0.28)), 0.66);
        float purpleMask = clamp(purple1 + purple2 + purple3 + purple4, 0.0, 1.0) * 0.58;

        float aqua1 = mistPocket(p, normalize(vec3(0.25, 0.55, -0.78)), 0.62);
        float aqua2 = mistPocket(p, normalize(vec3(-0.85, -0.15, -0.45)), 0.60);
        float aquaMask = clamp(aqua1 + aqua2, 0.0, 1.0) * 0.42;

        float peach1 = mistPocket(p, normalize(vec3(0.88, -0.18, -0.12)), 0.58);
        float peach2 = mistPocket(p, normalize(vec3(-0.35, 0.78, 0.48)), 0.58);
        float peachMask = clamp(peach1 + peach2, 0.0, 1.0) * 0.40;

        vec3 col = uBaseWhite;
        col = mix(col, uMistPink, pinkMask);
        col = mix(col, uMistPurple, purpleMask);
        col = mix(col, uMistAqua, aquaMask);
        col = mix(col, uMistPeach, peachMask);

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

    const innerGrid = createLatitudeLongitudeGrid(INNER_GRID_RADIUS, 22, 44);
    const innerMat = new THREE.LineBasicMaterial({
        color: blackLineColor,
        transparent: true,
        opacity: 0.14,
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
        opacity: 0.38,
        depthWrite: false,
    });
    innerGridLines.add(new THREE.Points(dotGeo, dotMat));

    const outerGrid = createLatitudeLongitudeGrid(275, 14, 28);
    const outerMat = new THREE.LineBasicMaterial({
        color: blackLineColor,
        transparent: true,
        opacity: 0.09,
    });
    outerGridLines = new THREE.LineSegments(outerGrid.lineGeo, outerMat);
    outerGridLines.rotation.z = 0.24;
    gridDomeGroup.add(outerGridLines);

    const bandConfigs = [
        { radius: 205, rx: Math.PI / 2, rz: 0, opacity: 0.2 },
        { radius: 205, rx: Math.PI / 2.35, rz: 0.32, opacity: 0.13 },
        { radius: 205, rx: Math.PI / 1.75, rz: -0.32, opacity: 0.13 },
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
//  yumetタブ専用：集めた夢に応じて増える控えめなキラキラ星（最大12個）
// ==========================================
function createYumetSparkleSystem() {
    const maxSparkles = 12;
    const canvas = document.createElement("canvas");
    canvas.width = 64;
    canvas.height = 64;
    const ctx = canvas.getContext("2d");

    ctx.fillStyle = "#ffffff";
    ctx.beginPath();
    ctx.moveTo(32, 4);
    ctx.quadraticCurveTo(32, 32, 60, 32);
    ctx.quadraticCurveTo(32, 32, 32, 60);
    ctx.quadraticCurveTo(32, 32, 4, 32);
    ctx.quadraticCurveTo(32, 32, 32, 4);
    ctx.fill();

    const texture = new THREE.CanvasTexture(canvas);
    const positions = new Float32Array(maxSparkles * 3);

    for (let i = 0; i < maxSparkles; i++) {
        const angle = (i / maxSparkles) * Math.PI * 2 + Math.random() * 0.4;
        const radius = 3.6 + Math.random() * 3.8;
        const yOffset = (Math.random() - 0.45) * 4.4;

        yumetSparkleData.push({
            angle,
            radius,
            yOffset,
            speed:
                (Math.random() > 0.5 ? 1 : -1) * (0.2 + Math.random() * 0.25),
            bobSpeed: 1.0 + Math.random() * 1.1,
            phase: Math.random() * Math.PI * 2,
        });

        positions[i * 3] = Math.cos(angle) * radius;
        positions[i * 3 + 1] = yOffset;
        positions[i * 3 + 2] = Math.sin(angle) * radius;
    }

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    geometry.setDrawRange(0, 0);

    const material = new THREE.PointsMaterial({
        map: texture,
        color: 0xfff8ff,
        size: 0.72,
        transparent: true,
        opacity: 0.8,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
    });

    yumetSparkles = new THREE.Points(geometry, material);
    yumetSparkles.visible = false;
    scene.add(yumetSparkles);
}

// ==========================================
//  yumetタブ専用：オーラリング＆ときどき横切る流れ星
// ==========================================
function createYumetAtmosphereEffects() {
    const haloGeo = new THREE.RingGeometry(3.8, 3.92, 64);
    const haloMat = new THREE.MeshBasicMaterial({
        color: 0xffffff,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.42,
        depthWrite: false,
    });
    yumetHaloRing = new THREE.Mesh(haloGeo, haloMat);
    yumetHaloRing.visible = false;
    scene.add(yumetHaloRing);

    shootingStarGroup = new THREE.Group();
    const headMesh = new THREE.Mesh(
        new THREE.SphereGeometry(0.16, 12, 12),
        new THREE.MeshBasicMaterial({
            color: 0xffffff,
            transparent: true,
            opacity: 0.9,
        }),
    );
    const tailGeo = new THREE.ConeGeometry(0.12, 3.8, 12);
    tailGeo.rotateZ(Math.PI / 2);
    tailGeo.translate(-1.9, 0, 0);
    const tailMesh = new THREE.Mesh(
        tailGeo,
        new THREE.MeshBasicMaterial({
            color: 0xffd6ec,
            transparent: true,
            opacity: 0.5,
            depthWrite: false,
        }),
    );
    shootingStarGroup.add(headMesh, tailMesh);
    shootingStarGroup.visible = false;
    scene.add(shootingStarGroup);
}

// ==========================================
//  yumetタブ専用：遠くの背景に浮かぶ他のミレアの雲たち
// ==========================================
function createYumetDistantClouds() {
    yumetDistantCloudsGroup = new THREE.Group();
    yumetDistantCloudsGroup.visible = false;
    scene.add(yumetDistantCloudsGroup);

    yumetDistantCloudItems = [];

    const distantPalettes = [
        [0xff9ec7, 0xc9a6ff, 0xffe49e],
        [0x8cc8ff, 0xb8f2e6, 0xe6d6ff],
        [0xc9a6ff, 0xff9ebb, 0xfff0b3],
        [0xffbe94, 0xff8ec2, 0xfff2cc],
        [0x94e5c4, 0x8cc8ff, 0xf3e8ff],
        [0xffa6d6, 0xb5b8ff, 0xffe8c2],
        [0x9ce5ff, 0xffb8e2, 0xfff8d6],
        [0xd8b4ff, 0xffa8c8, 0xc4f0ff],
    ];

    const placements = [
        { x: -11.5, y: 7.2, z: -18.0, scale: 0.34, yaw: 0.35 },
        { x: 12.2, y: 6.0, z: -20.0, scale: 0.31, yaw: -0.45 },
        { x: -8.8, y: -5.8, z: -15.5, scale: 0.38, yaw: 0.25 },
        { x: 9.8, y: -5.2, z: -16.5, scale: 0.36, yaw: -0.3 },
        { x: -15.0, y: 0.8, z: -24.0, scale: 0.27, yaw: 0.5 },
        { x: 15.5, y: 1.4, z: -25.0, scale: 0.26, yaw: -0.5 },
        { x: -4.2, y: 9.8, z: -22.0, scale: 0.28, yaw: 0.15 },
        { x: 5.0, y: -8.5, z: -21.0, scale: 0.29, yaw: -0.2 },
    ];

    for (let i = 0; i < placements.length; i++) {
        const spec = placements[i];
        const pal = distantPalettes[i % distantPalettes.length];
        const { wrapper, bubbleSprite, eyePivots } = createColoredCloudInstance(
            pal[0],
            false,
            pal,
        );
        bubbleSprite.visible = false;

        wrapper.position.set(spec.x, spec.y, spec.z);
        wrapper.scale.setScalar(spec.scale);
        wrapper.rotation.y = CLOUD_FRONT_YAW + spec.yaw;

        yumetDistantCloudsGroup.add(wrapper);

        yumetDistantCloudItems.push({
            mesh: wrapper,
            eyePivots,
            baseX: spec.x,
            baseY: spec.y,
            baseZ: spec.z,
            baseYaw: CLOUD_FRONT_YAW + spec.yaw,
            phase: Math.random() * Math.PI * 2,
            bobSpeed: 0.9 + Math.random() * 0.7,
            driftSpeed: 0.35 + Math.random() * 0.3,
            blinkOffset: Math.random() * 4.0,
        });
    }
}

// ==========================================
//  頭上「YOU」バッジ生成スプライト（mireaタブで自分の位置がわかる用）
// ==========================================
function createYouBadgeSprite() {
    const canvas = document.createElement("canvas");
    canvas.width = 256;
    canvas.height = 128;
    const ctx = canvas.getContext("2d");

    ctx.save();
    ctx.shadowColor = "rgba(217, 107, 152, 0.38)";
    ctx.shadowBlur = 14;
    ctx.shadowOffsetY = 4;
    ctx.fillStyle = "rgba(255, 255, 255, 0.96)";
    ctx.beginPath();
    ctx.roundRect(44, 24, 168, 66, 33);
    ctx.fill();
    ctx.restore();

    ctx.strokeStyle = "#f279ab";
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.roundRect(44, 24, 168, 66, 33);
    ctx.stroke();

    ctx.fillStyle = "rgba(255, 255, 255, 0.96)";
    ctx.beginPath();
    ctx.moveTo(116, 89);
    ctx.lineTo(128, 106);
    ctx.lineTo(140, 89);
    ctx.closePath();
    ctx.fill();

    ctx.strokeStyle = "#f279ab";
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(116, 90);
    ctx.lineTo(128, 106);
    ctx.lineTo(140, 90);
    ctx.stroke();

    ctx.fillStyle = "#e05591";
    ctx.font = "900 36px 'Quicksand', 'Nunito', sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("YOU", 128, 58);

    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    const sprite = new THREE.Sprite(
        new THREE.SpriteMaterial({
            map: texture,
            transparent: true,
            depthWrite: false,
        }),
    );
    sprite.scale.set(4.8, 2.4, 1);
    return sprite;
}

// ==========================================
//  シャボン玉用虹色フレネルシェーダー（浮島の周りのバブル用）
// ==========================================
function createSoapBubbleMaterial() {
    return new THREE.ShaderMaterial({
        transparent: true,
        depthWrite: false,
        side: THREE.FrontSide,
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
      varying vec3 vNormal;
      varying vec3 vViewDir;

      void main() {
        vec3 n = normalize(vNormal);
        vec3 v = normalize(vViewDir);
        float ndotv = clamp(abs(dot(n, v)), 0.0, 1.0);
        float fresnel = pow(1.0 - ndotv, 1.7);

        float phase = n.x * 2.5 + n.y * 2.2 - n.z * 1.9;
        vec3 pink = vec3(1.0, 0.72, 0.87);
        vec3 aqua = vec3(0.68, 0.93, 1.0);
        vec3 gold = vec3(1.0, 0.92, 0.70);

        vec3 irid = mix(pink, aqua, sin(phase) * 0.5 + 0.5);
        irid = mix(irid, gold, cos(phase * 1.4) * 0.5 + 0.5);

        vec3 lightDir = normalize(vec3(0.4, 0.85, 0.6));
        vec3 halfVec = normalize(lightDir + v);
        float spec = pow(max(dot(n, halfVec), 0.0), 42.0);

        vec3 col = mix(irid, vec3(1.0), fresnel * 0.68) + vec3(1.0) * spec * 0.95;
        float alpha = mix(0.18, 0.82, fresnel) + spec * 0.45;

        gl_FragColor = vec4(col, clamp(alpha, 0.0, 0.94));
      }
    `,
    });
}

// ==========================================
//  パステルピンク惑星用の柔らかいグラデーション陰影シェーダー
// ==========================================
function createGradientPlanetMaterial(topHex, bottomHex) {
    return new THREE.ShaderMaterial({
        uniforms: {
            uTopColor: { value: new THREE.Color(topHex) },
            uBottomColor: { value: new THREE.Color(bottomHex) },
            uLightDir: {
                value: new THREE.Vector3(0.45, 0.75, 0.55).normalize(),
            },
        },
        vertexShader: `
      varying vec3 vNormal;
      varying vec3 vLocalPos;
      void main() {
        vLocalPos = normalize(position);
        vNormal = normalize(normalMatrix * normal);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
        fragmentShader: `
      uniform vec3 uTopColor;
      uniform vec3 uBottomColor;
      uniform vec3 uLightDir;
      varying vec3 vNormal;
      varying vec3 vLocalPos;

      void main() {
        float grad = smoothstep(-0.85, 0.85, vLocalPos.y * 0.75 - vLocalPos.x * 0.35);
        vec3 baseCol = mix(uBottomColor, uTopColor, grad);

        float diff = dot(normalize(vNormal), uLightDir) * 0.5 + 0.5;
        float shade = mix(0.76, 1.12, pow(diff, 1.2));

        vec3 rim = vec3(1.0, 0.92, 0.96) * pow(1.0 - clamp(abs(vNormal.z), 0.0, 1.0), 2.4) * 0.22;
        gl_FragColor = vec4(baseCol * shade + rim, 1.0);
      }
    `,
    });
}

// ==========================================
//  左側に大きくカーブする正しい三日月ジオメトリ（クレーター位置情報も返す）
// ==========================================
function buildCrescentMoonGeometry() {
    const outerR = 6.9;
    const innerR = 5.45;
    const offsetX = 2.45;
    const offsetY = 0.45;

    // 左半分をぐるっと描く角度（上から左を通って下へ：反時計回り）
    const startAngle = Math.PI * 0.36; // 右上先端
    const endAngle = Math.PI * 1.64; // 右下先端

    const topTipX = Math.cos(startAngle) * outerR;
    const topTipY = Math.sin(startAngle) * outerR;
    const botTipX = Math.cos(endAngle) * outerR;
    const botTipY = Math.sin(endAngle) * outerR;

    const innerStartA = Math.atan2(botTipY - offsetY, botTipX - offsetX);
    const innerEndA = Math.atan2(topTipY - offsetY, topTipX - offsetX);

    const moonShape = new THREE.Shape();
    moonShape.moveTo(topTipX, topTipY);
    moonShape.absarc(0, 0, outerR, startAngle, endAngle, false);
    moonShape.absarc(offsetX, offsetY, innerR, innerStartA, innerEndA, true);
    moonShape.closePath();

    const extrudeGeo = new THREE.ExtrudeGeometry(moonShape, {
        depth: 2.1,
        bevelEnabled: true,
        bevelSegments: 8,
        steps: 2,
        bevelSize: 0.42,
        bevelThickness: 0.42,
        curveSegments: 48,
    });

    // Z方向だけ中央揃えにする（XY座標はそのまま維持してクレーターと一致させる）
    extrudeGeo.translate(0, 0, -1.05);
    extrudeGeo.computeVertexNormals();
    return extrudeGeo;
}

// ==========================================
//  パステルピンク×クリーム色の夢の浮島（Dream Floating Island）
// ==========================================
function createDreamFloatingIsland() {
    islandGroup = new THREE.Group();
    scene.add(islandGroup);

    islandOrbitGroup = new THREE.Group();
    islandGroup.add(islandOrbitGroup);

    islandOrbitingPlanets = [];
    islandBubbles = [];

    // 2枚目画像のような温かみのあるクレイ／陶器風マテリアル群
    const milkyWallMat = new THREE.MeshStandardMaterial({
        color: 0xfff6f7,
        roughness: 0.56,
        metalness: 0.03,
    });
    const palePinkBaseMat = new THREE.MeshStandardMaterial({
        color: 0xf8c8d8,
        roughness: 0.58,
        metalness: 0.03,
    });
    const deepRoseMat = new THREE.MeshStandardMaterial({
        color: 0xeb92b2,
        roughness: 0.48,
        metalness: 0.05,
    });
    const peachSakuraMat = new THREE.MeshStandardMaterial({
        color: 0xf5adc6,
        roughness: 0.54,
        metalness: 0.04,
    });
    const warmCreamMoonMat = new THREE.MeshStandardMaterial({
        color: 0xfff0c8,
        emissive: 0xffdf9e,
        emissiveIntensity: 0.18,
        roughness: 0.54,
        metalness: 0.02,
    });
    const trunkTaupeMat = new THREE.MeshStandardMaterial({
        color: 0xc2929f,
        roughness: 0.65,
        metalness: 0.03,
    });
    const fluffyWhiteCloudMat = new THREE.MeshStandardMaterial({
        color: 0xfffafc,
        roughness: 0.64,
        metalness: 0.01,
    });
    const goldAccentMat = new THREE.MeshStandardMaterial({
        color: 0xffe0a3,
        emissive: 0xffd178,
        emissiveIntensity: 0.28,
        roughness: 0.34,
        metalness: 0.32,
    });

    // ------------------------------------------
    // 1. 多段円盤の浮島ベース（3段リム構造）
    // ------------------------------------------
    const baseGroup = new THREE.Group();
    islandGroup.add(baseGroup);

    const topDeck = new THREE.Mesh(
        new THREE.CylinderGeometry(12.8, 12.4, 1.35, 64),
        palePinkBaseMat,
    );
    topDeck.position.y = -0.65;
    baseGroup.add(topDeck);

    const topDeckRim = new THREE.Mesh(
        new THREE.TorusGeometry(12.6, 0.68, 18, 64),
        palePinkBaseMat,
    );
    topDeckRim.rotation.x = Math.PI / 2;
    topDeckRim.position.y = -0.65;
    baseGroup.add(topDeckRim);

    const groundPlate = new THREE.Mesh(
        new THREE.CylinderGeometry(11.9, 11.9, 0.16, 64),
        milkyWallMat,
    );
    groundPlate.position.y = 0.04;
    baseGroup.add(groundPlate);

    const midDeck = new THREE.Mesh(
        new THREE.CylinderGeometry(10.2, 9.5, 1.15, 56),
        deepRoseMat,
    );
    midDeck.position.y = -2.25;
    baseGroup.add(midDeck);

    const midDeckRim = new THREE.Mesh(
        new THREE.TorusGeometry(9.85, 0.56, 16, 56),
        palePinkBaseMat,
    );
    midDeckRim.rotation.x = Math.PI / 2;
    midDeckRim.position.y = -2.25;
    baseGroup.add(midDeckRim);

    const lowDeck = new THREE.Mesh(
        new THREE.CylinderGeometry(7.6, 6.2, 1.1, 48),
        palePinkBaseMat,
    );
    lowDeck.position.y = -3.7;
    baseGroup.add(lowDeck);

    const bottomBowl = new THREE.Mesh(
        new THREE.SphereGeometry(
            6.2,
            40,
            20,
            0,
            Math.PI * 2,
            Math.PI / 2,
            Math.PI / 2,
        ),
        deepRoseMat,
    );
    bottomBowl.scale.set(1.0, 0.45, 1.0);
    bottomBowl.position.y = -4.25;
    baseGroup.add(bottomBowl);

    // ------------------------------------------
    // 2. 左側に大きくカーブする三日月モニュメント（修正版）
    // ------------------------------------------
    const moonGroup = new THREE.Group();
    moonGroup.position.set(-0.6, 6.5, -0.35);
    moonGroup.rotation.z = 0.14;
    islandGroup.add(moonGroup);

    const moonGeo = buildCrescentMoonGeometry();
    const moonMesh = new THREE.Mesh(moonGeo, warmCreamMoonMat);
    moonGroup.add(moonMesh);

    // 三日月ボディの肉厚部分（半径4.5〜6.2の左側帯）にぴったり密着するクレーター
    const craterSpecs = [
        { x: -4.6, y: 2.3, z: 1.44, r: 0.48 },
        { x: -5.3, y: -0.2, z: 1.44, r: 0.64 },
        { x: -4.3, y: -3.1, z: 1.44, r: 0.44 },
        { x: -3.1, y: 4.5, z: 1.42, r: 0.34 },
        { x: -5.0, y: 1.0, z: -1.44, r: 0.52 },
        { x: -4.5, y: -2.4, z: -1.44, r: 0.46 },
    ];
    for (const cr of craterSpecs) {
        const ring = new THREE.Mesh(
            new THREE.TorusGeometry(cr.r, cr.r * 0.24, 10, 24),
            palePinkBaseMat,
        );
        ring.position.set(cr.x, cr.y, cr.z);
        moonGroup.add(ring);

        const innerPit = new THREE.Mesh(
            new THREE.CircleGeometry(cr.r * 0.85, 20),
            peachSakuraMat,
        );
        innerPit.position.set(cr.x, cr.y, cr.z > 0 ? cr.z - 0.02 : cr.z + 0.02);
        if (cr.z < 0) innerPit.rotation.y = Math.PI;
        moonGroup.add(innerPit);
    }

    // ------------------------------------------
    // 3. 中央の丘＆お城（メイン塔・サブ塔・ドーム屋根・アーチ橋・螺旋階段）
    // ------------------------------------------
    const castleGroup = new THREE.Group();
    islandGroup.add(castleGroup);

    const hillLower = new THREE.Mesh(
        new THREE.CylinderGeometry(5.6, 6.4, 1.8, 40),
        palePinkBaseMat,
    );
    hillLower.position.set(1.1, 0.9, -0.3);
    castleGroup.add(hillLower);

    const hillUpper = new THREE.Mesh(
        new THREE.CylinderGeometry(3.7, 4.3, 1.5, 36),
        milkyWallMat,
    );
    hillUpper.position.set(0.7, 2.4, -0.4);
    castleGroup.add(hillUpper);

    const mainTowerBody = new THREE.Mesh(
        new THREE.CylinderGeometry(2.15, 2.35, 5.2, 36),
        milkyWallMat,
    );
    mainTowerBody.position.set(0.6, 5.6, -0.4);
    castleGroup.add(mainTowerBody);

    for (const ry of [4.2, 6.4, 8.15]) {
        const band = new THREE.Mesh(
            new THREE.TorusGeometry(2.26, 0.16, 12, 40),
            palePinkBaseMat,
        );
        band.rotation.x = Math.PI / 2;
        band.position.set(0.6, ry, -0.4);
        castleGroup.add(band);
    }

    const mainDome = new THREE.Mesh(
        new THREE.SphereGeometry(2.35, 32, 20, 0, Math.PI * 2, 0, Math.PI / 2),
        deepRoseMat,
    );
    mainDome.scale.set(1.0, 1.15, 1.0);
    mainDome.position.set(0.6, 8.2, -0.4);
    castleGroup.add(mainDome);

    for (let r = 0; r < 6; r++) {
        const rib = new THREE.Mesh(
            new THREE.TorusGeometry(2.36, 0.07, 8, 24, Math.PI * 0.5),
            milkyWallMat,
        );
        rib.position.set(0.6, 8.2, -0.4);
        rib.rotation.y = (r / 6) * Math.PI * 2;
        rib.scale.set(1.0, 1.15, 1.0);
        castleGroup.add(rib);
    }

    const spireBase = new THREE.Mesh(
        new THREE.SphereGeometry(0.32, 16, 12),
        goldAccentMat,
    );
    spireBase.position.set(0.6, 10.95, -0.4);
    castleGroup.add(spireBase);

    const spireCone = new THREE.Mesh(
        new THREE.ConeGeometry(0.22, 1.65, 16),
        milkyWallMat,
    );
    spireCone.position.set(0.6, 11.85, -0.4);
    castleGroup.add(spireCone);

    // メイン塔の入り口アーチ扉＆上部の小窓3つ
    const doorFrame = new THREE.Mesh(
        new THREE.CylinderGeometry(0.68, 0.68, 0.35, 20),
        deepRoseMat,
    );
    doorFrame.rotation.x = Math.PI / 2;
    doorFrame.position.set(0.6, 3.85, 1.85);
    castleGroup.add(doorFrame);

    const doorLower = new THREE.Mesh(
        new THREE.BoxGeometry(1.36, 0.9, 0.35),
        deepRoseMat,
    );
    doorLower.position.set(0.6, 3.45, 1.85);
    castleGroup.add(doorLower);

    for (const wx of [-0.95, 0, 0.95]) {
        const winFrame = new THREE.Mesh(
            new THREE.BoxGeometry(0.46, 0.78, 0.25),
            palePinkBaseMat,
        );
        winFrame.position.set(0.6 + wx, 7.25, 1.82);
        winFrame.rotation.y = wx * 0.42;
        castleGroup.add(winFrame);

        const winCore = new THREE.Mesh(
            new THREE.BoxGeometry(0.28, 0.56, 0.28),
            trunkTaupeMat,
        );
        winCore.position.set(0.6 + wx, 7.25, 1.85);
        winCore.rotation.y = wx * 0.42;
        castleGroup.add(winCore);
    }

    // 右側のサブ塔（小塔）
    const subTowerBody = new THREE.Mesh(
        new THREE.CylinderGeometry(1.15, 1.25, 3.2, 28),
        milkyWallMat,
    );
    subTowerBody.position.set(3.35, 3.5, -0.7);
    castleGroup.add(subTowerBody);

    const subTowerRim = new THREE.Mesh(
        new THREE.TorusGeometry(1.22, 0.11, 10, 28),
        palePinkBaseMat,
    );
    subTowerRim.rotation.x = Math.PI / 2;
    subTowerRim.position.set(3.35, 5.05, -0.7);
    castleGroup.add(subTowerRim);

    const subDome = new THREE.Mesh(
        new THREE.SphereGeometry(1.22, 24, 16, 0, Math.PI * 2, 0, Math.PI / 2),
        deepRoseMat,
    );
    subDome.position.set(3.35, 5.1, -0.7);
    castleGroup.add(subDome);

    const subSpire = new THREE.Mesh(
        new THREE.ConeGeometry(0.14, 0.95, 12),
        milkyWallMat,
    );
    subSpire.position.set(3.35, 6.7, -0.7);
    castleGroup.add(subSpire);

    // 三日月の内側カーブとメイン塔をしっかり繋ぐアーチ橋
    const bridgeDeck = new THREE.Mesh(
        new THREE.BoxGeometry(3.8, 0.42, 1.25),
        milkyWallMat,
    );
    bridgeDeck.position.set(-2.35, 5.9, -0.35);
    castleGroup.add(bridgeDeck);

    const bridgeRail = new THREE.Mesh(
        new THREE.BoxGeometry(3.8, 0.22, 1.36),
        palePinkBaseMat,
    );
    bridgeRail.position.set(-2.35, 6.18, -0.35);
    castleGroup.add(bridgeRail);

    const bridgeArch = new THREE.Mesh(
        new THREE.TorusGeometry(1.25, 0.28, 12, 24, Math.PI),
        palePinkBaseMat,
    );
    bridgeArch.position.set(-2.25, 4.55, -0.35);
    castleGroup.add(bridgeArch);

    // ------------------------------------------
    // 4. お城の入り口から下へ降りるカーブ螺旋階段
    // ------------------------------------------
    const stepCount = 16;
    for (let s = 0; s < stepCount; s++) {
        const t = s / (stepCount - 1);
        const angle = t * Math.PI * 0.72;
        const radius = 2.6 + t * 2.5;
        const sx = 0.6 + Math.sin(angle) * radius;
        const sz = 1.6 + Math.cos(angle) * radius * 0.78;
        const sy = 3.05 - t * 2.85;

        const stepMesh = new THREE.Mesh(
            new THREE.BoxGeometry(1.55, 0.26, 0.62),
            s % 2 === 0 ? milkyWallMat : palePinkBaseMat,
        );
        stepMesh.position.set(sx, sy, sz);
        stepMesh.rotation.y = angle;
        castleGroup.add(stepMesh);
    }

    // ------------------------------------------
    // 5. 右側のモコモコ桜色の木＆小さな三角屋根のおうち
    // ------------------------------------------
    const treeGroup = new THREE.Group();
    treeGroup.position.set(5.4, 1.6, 0.6);
    islandGroup.add(treeGroup);

    const trunk = new THREE.Mesh(
        new THREE.CylinderGeometry(0.28, 0.56, 3.1, 16),
        trunkTaupeMat,
    );
    trunk.position.set(0, 1.4, 0);
    trunk.rotation.z = -0.18;
    treeGroup.add(trunk);

    const foliagePuffs = [
        { x: 0.3, y: 3.6, z: 0, r: 1.45, mat: peachSakuraMat },
        { x: -0.95, y: 3.2, z: 0.35, r: 1.05, mat: deepRoseMat },
        { x: 1.45, y: 3.15, z: -0.25, r: 1.05, mat: peachSakuraMat },
        { x: 0.2, y: 3.2, z: 1.15, r: 0.98, mat: milkyWallMat },
        { x: 0.35, y: 3.3, z: -1.05, r: 1.02, mat: deepRoseMat },
        { x: 0.25, y: 4.45, z: 0.1, r: 1.05, mat: milkyWallMat },
    ];
    for (const puff of foliagePuffs) {
        const sphere = new THREE.Mesh(
            new THREE.SphereGeometry(puff.r, 18, 16),
            puff.mat,
        );
        sphere.position.set(puff.x, puff.y, puff.z);
        treeGroup.add(sphere);
    }

    const cottageGroup = new THREE.Group();
    cottageGroup.position.set(6.4, 0.12, 4.1);
    cottageGroup.rotation.y = -0.45;
    islandGroup.add(cottageGroup);

    const cottageBody = new THREE.Mesh(
        new THREE.BoxGeometry(1.65, 1.35, 1.45),
        milkyWallMat,
    );
    cottageBody.position.y = 0.68;
    cottageGroup.add(cottageBody);

    const cottageRoof = new THREE.Mesh(
        new THREE.ConeGeometry(1.42, 1.15, 4),
        deepRoseMat,
    );
    cottageRoof.position.y = 1.9;
    cottageRoof.rotation.y = Math.PI / 4;
    cottageGroup.add(cottageRoof);

    const cottageDoor = new THREE.Mesh(
        new THREE.BoxGeometry(0.45, 0.72, 0.15),
        peachSakuraMat,
    );
    cottageDoor.position.set(0, 0.36, 0.73);
    cottageGroup.add(cottageDoor);

    // ------------------------------------------
    // 6. 土台の上の円錐山々＆ふわふわミニ雲
    // ------------------------------------------
    const mountainSpecs = [
        { x: -7.8, z: 3.2, r: 1.45, h: 2.3, mat: peachSakuraMat },
        { x: -6.1, z: 5.1, r: 1.05, h: 1.65, mat: palePinkBaseMat },
        { x: 7.7, z: -2.2, r: 1.35, h: 2.15, mat: peachSakuraMat },
        { x: 8.6, z: 1.8, r: 0.95, h: 1.45, mat: palePinkBaseMat },
    ];
    for (const m of mountainSpecs) {
        const cone = new THREE.Mesh(
            new THREE.ConeGeometry(m.r, m.h, 24),
            m.mat,
        );
        cone.position.set(m.x, 0.12 + m.h * 0.5, m.z);
        islandGroup.add(cone);
    }

    const miniCloudClusters = [
        { x: -5.4, y: 5.1, z: 2.1, s: 0.95 },
        { x: -3.2, y: 0.45, z: 6.4, s: 0.68 },
        { x: 2.3, y: 10.6, z: 0.4, s: 0.78 },
        { x: 7.2, y: -1.8, z: 5.2, s: 0.85 },
        { x: -8.6, y: -2.1, z: 4.5, s: 0.82 },
    ];
    for (const mc of miniCloudClusters) {
        const cGroup = createSimplePuffyCloudMesh(fluffyWhiteCloudMat);
        cGroup.position.set(mc.x, mc.y, mc.z);
        cGroup.scale.setScalar(mc.s);
        islandGroup.add(cGroup);
    }

    // ------------------------------------------
    // 7. 三日月のふもとから土台の縁へ流れ落ちる淡い光の滝（視認性強化版）
    // ------------------------------------------
    waterfallUniforms = {
        uTime: { value: 0 },
    };
    const waterfallMat = new THREE.ShaderMaterial({
        uniforms: waterfallUniforms,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
        fragmentShader: `
      uniform float uTime;
      varying vec2 vUv;
      void main() {
        float streak1 = sin(vUv.x * 24.0) * 0.18;
        float streak2 = sin(vUv.y * 16.0 - uTime * 3.8) * 0.22;
        vec3 topCol = vec3(0.96, 0.68, 0.83);
        vec3 midCol = vec3(1.0, 0.86, 0.94);
        vec3 botCol = vec3(1.0, 0.99, 1.0);

        vec3 col = mix(topCol, midCol, smoothstep(0.0, 0.55, vUv.y));
        col = mix(col, botCol, smoothstep(0.55, 1.0, vUv.y));
        col += (streak1 + streak2) * 0.14;

        float edgeFade = smoothstep(0.0, 0.14, vUv.x) * smoothstep(1.0, 0.86, vUv.x);
        float bottomFade = smoothstep(1.0, 0.72, vUv.y);
        gl_FragColor = vec4(col, edgeFade * bottomFade * 0.88);
      }
    `,
    });

    const waterfallCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(-3.9, 2.2, 2.6),
        new THREE.Vector3(-4.6, 0.25, 6.2),
        new THREE.Vector3(-5.0, -0.35, 12.1),
        new THREE.Vector3(-5.2, -5.2, 12.9),
        new THREE.Vector3(-5.2, -11.2, 12.9),
    ]);
    const waterfallGeo = new THREE.TubeGeometry(
        waterfallCurve,
        40,
        1.1,
        14,
        false,
    );
    waterfallGeo.scale(1.4, 1.0, 0.35);
    const waterfallMesh = new THREE.Mesh(waterfallGeo, waterfallMat);
    islandGroup.add(waterfallMesh);

    // ------------------------------------------
    // 8. 浮島の周りを螺旋状に巡る光のリング＆キラキラ粒子
    // ------------------------------------------
    const ringConfigs = [
        { r: 14.5, y: -1.8, tiltX: 0.14, tiltZ: -0.08, opacity: 0.72 },
        { r: 15.8, y: -2.9, tiltX: -0.12, tiltZ: 0.1, opacity: 0.52 },
        { r: 8.2, y: -5.4, tiltX: 0.05, tiltZ: 0.04, opacity: 0.58 },
    ];
    for (const rc of ringConfigs) {
        const ringMesh = new THREE.Mesh(
            new THREE.TorusGeometry(rc.r, 0.09, 10, 96),
            new THREE.MeshBasicMaterial({
                color: 0xfff5fa,
                transparent: true,
                opacity: rc.opacity,
            }),
        );
        ringMesh.rotation.x = Math.PI / 2 + rc.tiltX;
        ringMesh.rotation.z = rc.tiltZ;
        ringMesh.position.y = rc.y;
        islandGroup.add(ringMesh);
    }

    const starCount = 64;
    const starPositions = new Float32Array(starCount * 3);
    for (let i = 0; i < starCount; i++) {
        const a = (i / starCount) * Math.PI * 4;
        const rad = 13.4 + (i % 5) * 0.65;
        starPositions[i * 3] = Math.cos(a) * rad;
        starPositions[i * 3 + 1] = -3.6 + (i / starCount) * 3.8;
        starPositions[i * 3 + 2] = Math.sin(a) * rad;
    }
    const starGeo = new THREE.BufferGeometry();
    starGeo.setAttribute(
        "position",
        new THREE.BufferAttribute(starPositions, 3),
    );
    islandSparklePoints = new THREE.Points(
        starGeo,
        new THREE.PointsMaterial({
            color: 0xffffff,
            size: 0.58,
            transparent: true,
            opacity: 0.9,
            depthWrite: false,
            blending: THREE.AdditiveBlending,
        }),
    );
    islandGroup.add(islandSparklePoints);

    // ------------------------------------------
    // 9. 浮島の周りを浮遊するグラデーションピンク惑星（配置＆陰影改善版）
    // ------------------------------------------
    const planetSpecs = [
        {
            r: 4.1,
            dist: 24.5,
            y: 12.2,
            ang: -0.58,
            topCol: 0xfad2e0,
            botCol: 0xe388aa,
            hasMoonlet: true,
            speed: 0.06,
        },
        {
            r: 3.1,
            dist: 22.0,
            y: 3.2,
            ang: 3.45,
            topCol: 0xf7bfd4,
            botCol: 0xde7ea2,
            hasMoonlet: true,
            speed: -0.07,
        },
        {
            r: 1.85,
            dist: 19.5,
            y: 13.0,
            ang: 2.35,
            topCol: 0xfce0ea,
            botCol: 0xeb9ab8,
            hasMoonlet: false,
            speed: 0.09,
        },
        {
            r: 0.85,
            dist: 17.5,
            y: -4.2,
            ang: 0.65,
            topCol: 0xf9cbd9,
            botCol: 0xe688aa,
            hasMoonlet: false,
            speed: -0.12,
        },
        {
            r: 0.72,
            dist: 18.2,
            y: -1.5,
            ang: 3.75,
            topCol: 0xfce2ec,
            botCol: 0xee9db9,
            hasMoonlet: false,
            speed: 0.1,
        },
    ];

    for (const ps of planetSpecs) {
        const pGroup = new THREE.Group();
        const planetMesh = new THREE.Mesh(
            new THREE.SphereGeometry(ps.r, 32, 24),
            createGradientPlanetMaterial(ps.topCol, ps.botCol),
        );
        pGroup.add(planetMesh);

        if (ps.hasMoonlet) {
            const moonlet = new THREE.Mesh(
                new THREE.SphereGeometry(ps.r * 0.14, 16, 12),
                milkyWallMat,
            );
            moonlet.position.set(0, 0, ps.r * 1.04);
            pGroup.add(moonlet);
        }

        pGroup.position.set(
            Math.cos(ps.ang) * ps.dist,
            ps.y,
            Math.sin(ps.ang) * ps.dist,
        );
        islandOrbitGroup.add(pGroup);

        islandOrbitingPlanets.push({
            mesh: pGroup,
            dist: ps.dist,
            baseY: ps.y,
            angle: ps.ang,
            speed: ps.speed,
        });
    }

    // ------------------------------------------
    // 10. パステルストライプの気球＆木が乗った小さな浮き雲
    // ------------------------------------------
    islandBalloonGroup = new THREE.Group();
    islandBalloonGroup.position.set(10.2, 9.2, 3.0);
    islandGroup.add(islandBalloonGroup);

    const balloonEnvelope = new THREE.Mesh(
        new THREE.SphereGeometry(1.75, 24, 20),
        palePinkBaseMat,
    );
    balloonEnvelope.scale.set(0.95, 1.25, 0.95);
    islandBalloonGroup.add(balloonEnvelope);

    for (let b = 0; b < 4; b++) {
        const stripe = new THREE.Mesh(
            new THREE.TorusGeometry(1.68, 0.12, 8, 28),
            b % 2 === 0 ? deepRoseMat : milkyWallMat,
        );
        stripe.scale.set(0.95, 1.25, 0.95);
        stripe.rotation.y = (b / 4) * Math.PI;
        islandBalloonGroup.add(stripe);
    }

    const basket = new THREE.Mesh(
        new THREE.CylinderGeometry(0.45, 0.36, 0.55, 16),
        trunkTaupeMat,
    );
    basket.position.y = -2.65;
    islandBalloonGroup.add(basket);

    for (const rx of [-0.28, 0.28]) {
        for (const rz of [-0.28, 0.28]) {
            const rope = new THREE.Mesh(
                new THREE.CylinderGeometry(0.025, 0.025, 0.9, 6),
                trunkTaupeMat,
            );
            rope.position.set(rx, -2.15, rz);
            islandBalloonGroup.add(rope);
        }
    }

    islandMiniCloudIsland = new THREE.Group();
    islandMiniCloudIsland.position.set(14.8, 1.8, 2.2);
    islandGroup.add(islandMiniCloudIsland);

    const miniBaseCloud = createSimplePuffyCloudMesh(fluffyWhiteCloudMat);
    miniBaseCloud.scale.setScalar(1.4);
    islandMiniCloudIsland.add(miniBaseCloud);

    const miniTrunk = new THREE.Mesh(
        new THREE.CylinderGeometry(0.14, 0.24, 1.3, 12),
        trunkTaupeMat,
    );
    miniTrunk.position.set(0.25, 1.1, 0);
    islandMiniCloudIsland.add(miniTrunk);

    const miniCanopy = new THREE.Mesh(
        new THREE.SphereGeometry(0.85, 16, 14),
        peachSakuraMat,
    );
    miniCanopy.position.set(0.25, 2.05, 0);
    islandMiniCloudIsland.add(miniCanopy);

    // ------------------------------------------
    // 11. 虹色に反射するシャボン玉（浮島の周囲に点在）
    // ------------------------------------------
    const bubbleMat = createSoapBubbleMaterial();
    const bubbleSpecs = [
        { x: -12.5, y: 8.2, z: 4.5, r: 1.05 },
        { x: -9.8, y: 6.5, z: 6.8, r: 0.65 },
        { x: 13.8, y: 5.5, z: 4.8, r: 0.78 },
        { x: 9.8, y: -5.4, z: 7.2, r: 0.72 },
        { x: -11.5, y: -3.8, z: 8.2, r: 0.6 },
        { x: 4.2, y: 11.8, z: -5.5, r: 0.88 },
    ];
    for (const bs of bubbleSpecs) {
        const bMesh = new THREE.Mesh(
            new THREE.SphereGeometry(bs.r, 24, 18),
            bubbleMat,
        );
        bMesh.position.set(bs.x, bs.y, bs.z);
        bMesh.renderOrder = 3;
        islandGroup.add(bMesh);

        islandBubbles.push({
            mesh: bMesh,
            baseY: bs.y,
            phase: Math.random() * Math.PI * 2,
            speed: 0.9 + Math.random() * 0.7,
        });
    }

    // ------------------------------------------
    // 12. 浮島のすぐ下に厚くもくもくと連なる2層の雲海（ボリューム強化版）
    // ------------------------------------------
    const innerSeaCount = 16;
    for (let i = 0; i < innerSeaCount; i++) {
        const ang = (i / innerSeaCount) * Math.PI * 2;
        const rad = 8.2 + (i % 2) * 2.4;
        const seaCloud = createSimplePuffyCloudMesh(fluffyWhiteCloudMat);
        seaCloud.position.set(
            Math.cos(ang) * rad,
            -7.2 - (i % 2) * 0.8,
            Math.sin(ang) * rad,
        );
        seaCloud.scale.setScalar(2.6 + (i % 3) * 0.45);
        islandGroup.add(seaCloud);
    }

    const outerSeaCount = 22;
    for (let i = 0; i < outerSeaCount; i++) {
        const ang = (i / outerSeaCount) * Math.PI * 2 + 0.14;
        const rad = 14.5 + (i % 3) * 3.8;
        const seaCloud = createSimplePuffyCloudMesh(fluffyWhiteCloudMat);
        seaCloud.position.set(
            Math.cos(ang) * rad,
            -8.8 - (i % 2) * 1.2,
            Math.sin(ang) * rad,
        );
        seaCloud.scale.setScalar(3.1 + (i % 3) * 0.55);
        islandGroup.add(seaCloud);
    }

    // ------------------------------------------
    // 13. 新しい夢が生まれたときの光の柱＆ライト（お城の中心から空へ）
    // ------------------------------------------
    const beamGeo = new THREE.CylinderGeometry(3.8, 1.8, 18, 32, 1, true);
    const beamMat = new THREE.MeshBasicMaterial({
        color: 0xfff2fa,
        transparent: true,
        opacity: 0.0,
        side: THREE.DoubleSide,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
    });
    islandBeamMesh = new THREE.Mesh(beamGeo, beamMat);
    islandBeamMesh.position.set(0.6, 12.5, -0.4);
    islandGroup.add(islandBeamMesh);

    islandCastleLight = new THREE.PointLight(0xffb8dc, 0, 32);
    islandCastleLight.position.set(0.6, 9.5, 2.0);
    islandGroup.add(islandCastleLight);
}

function createSimplePuffyCloudMesh(material) {
    const group = new THREE.Group();
    const puffs = [
        { x: 0, y: 0.25, z: 0, r: 1.05 },
        { x: -0.82, y: -0.05, z: 0.1, r: 0.78 },
        { x: 0.85, y: -0.05, z: -0.08, r: 0.78 },
        { x: -0.35, y: -0.1, z: 0.62, r: 0.7 },
        { x: 0.4, y: -0.08, z: -0.58, r: 0.7 },
    ];
    for (const p of puffs) {
        const mesh = new THREE.Mesh(
            new THREE.SphereGeometry(p.r, 16, 14),
            material,
        );
        mesh.position.set(p.x, p.y, p.z);
        group.add(mesh);
    }
    return group;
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

    const rawEyeMeshes = [];
    outerCloudModel.traverse((child) => {
        if (child.isMesh) {
            if (isEyeMesh(child, cloudBox)) {
                rawEyeMeshes.push(child);
                child.material = pureWhiteEyeMat;
                child.renderOrder = 4;
            } else {
                child.material = outerMembraneMat;
                child.renderOrder = 2;
            }
        }
    });
    wrapper.add(outerCloudModel);

    wrapper.updateMatrixWorld(true);
    const eyePivots = [];

    if (rawEyeMeshes.length > 0) {
        const eyesBox = new THREE.Box3();
        for (const m of rawEyeMeshes) {
            eyesBox.expandByObject(m);
        }
        const eyeCenterWorld = eyesBox.getCenter(new THREE.Vector3());
        const eyeCenterLocal = wrapper.worldToLocal(eyeCenterWorld.clone());

        const eyePivot = new THREE.Group();
        eyePivot.position.copy(eyeCenterLocal);
        wrapper.add(eyePivot);

        for (const m of rawEyeMeshes) {
            eyePivot.attach(m);
        }
        eyePivots.push(eyePivot);
    } else {
        const eyePivot = new THREE.Group();
        eyePivot.position.set(0, 0.22, 1.88);

        const eyeGeo = new THREE.CapsuleGeometry(0.12, 0.46, 6, 12);
        const leftEye = new THREE.Mesh(eyeGeo, pureWhiteEyeMat);
        const rightEye = new THREE.Mesh(eyeGeo, pureWhiteEyeMat);

        leftEye.position.set(-0.42, 0, 0);
        rightEye.position.set(0.42, 0, 0);
        leftEye.rotation.z = -0.08;
        rightEye.rotation.z = -0.08;
        leftEye.renderOrder = 4;
        rightEye.renderOrder = 4;

        eyePivot.add(leftEye, rightEye);
        wrapper.add(eyePivot);
        eyePivots.push(eyePivot);
    }

    let myRing = null;
    let youBadge = null;
    if (isMine) {
        const ringGeo = new THREE.RingGeometry(2.35, 2.8, 36);
        const ringMat = new THREE.MeshBasicMaterial({
            color: 0xffffff,
            side: THREE.DoubleSide,
            transparent: true,
            opacity: 0.88,
        });
        myRing = new THREE.Mesh(ringGeo, ringMat);
        myRing.rotation.x = -Math.PI / 2;
        myRing.position.y = -1.85;
        wrapper.add(myRing);

        youBadge = createYouBadgeSprite();
        youBadge.position.set(0, 3.65, 0);
        youBadge.visible = activeTab === "mirea";
        wrapper.add(youBadge);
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

    return { wrapper, bubbleSprite, myRing, youBadge, eyePivots };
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

function updateChatBubbleSymbol(bubbleSprite, symbol) {
    if (!bubbleSprite || !bubbleSprite.material || !bubbleSprite.material.map)
        return;
    const canvas = bubbleSprite.material.map.image;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    ctx.clearRect(0, 0, 80, 80);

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

    bubbleSprite.material.map.needsUpdate = true;
}

function initDreamClusters() {
    dreamClusters = [];
    const clusterCount = 14;
    for (let i = 0; i < clusterCount; i++) {
        const angle = i * 2.39996 + (Math.random() - 0.5) * 0.3;
        const t = (i + 0.5) / clusterCount;
        const dist = 34 + Math.sqrt(t) * (WORLD_MAX_RADIUS - 40);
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

        const { wrapper, bubbleSprite, myRing, youBadge, eyePivots } =
            createColoredCloudInstance(pal[0], false, pal);
        wrapper.position.set(posX, posY, posZ);
        wrapper.visible = activeTab === "mirea";
        scene.add(wrapper);

        cloudAvatars.push({
            mesh: wrapper,
            bubbleSprite,
            myRing,
            youBadge,
            eyePivots,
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
            blinkOffset: Math.random() * 4.0,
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

    const { wrapper, bubbleSprite, myRing, youBadge, eyePivots } =
        createColoredCloudInstance(
            dreamMeta.colorHex,
            isMine,
            dreamMeta.paletteHex,
        );
    wrapper.position.set(posX, posY, posZ);
    wrapper.visible = isMine || activeTab === "mirea";
    scene.add(wrapper);

    const avatarObj = {
        mesh: wrapper,
        bubbleSprite,
        myRing,
        youBadge,
        eyePivots,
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
        blinkOffset: Math.random() * 4.0,
        baseY: posY,
        chatTimer: 0,
        chatPartner: null,
    };

    cloudAvatars.push(avatarObj);
    if (isMine) {
        myCloudAvatar = avatarObj;
    }
}

// ==========================================
//  新しい夢が投稿されたとき、浮島のお城から空へ飛び出すアニメーション
// ==========================================
function spawnCloudFromIslandCastle(
    tintHexColor = 0xff8ec2,
    dreamMeta = null,
    isMine = false,
) {
    islandSpawnKeepTimer = 3.4;

    const palette = dreamMeta
        ? dreamMeta.paletteHex
        : buildFallbackPalette(tintHexColor);
    const { wrapper, bubbleSprite, myRing, youBadge, eyePivots } =
        createColoredCloudInstance(tintHexColor, isMine, palette);

    const islandBaseY = islandGroup ? islandGroup.position.y : 0;
    wrapper.position.set(0.6, islandBaseY + 7.5, -0.4);
    wrapper.scale.setScalar(0.24);
    wrapper.visible = isMine || activeTab === "mirea";
    scene.add(wrapper);

    const targetClusterIdx = isMine
        ? 0
        : Math.floor(Math.random() * dreamClusters.length);
    const spreadAngle = (Math.random() - 0.5) * Math.PI * 1.4;
    const targetDist = 28 + Math.random() * 18;
    const targetHeight = -2.0 + (Math.random() - 0.35) * 10.0;

    const targetPos = new THREE.Vector3(
        Math.sin(spreadAngle) * targetDist,
        targetHeight,
        Math.cos(spreadAngle) * targetDist,
    );

    const avatarObj = {
        mesh: wrapper,
        bubbleSprite,
        myRing,
        youBadge,
        eyePivots,
        dreamMeta,
        isMine,
        state: "ISLAND_ASCEND",
        emergeProgress: 0,
        startScale: 0.24,
        targetScale: 1.0,
        targetPos,
        clusterIndex: targetClusterIdx,
        vx: 0,
        vy: 0,
        vz: 0,
        wanderAngle: spreadAngle,
        bobOffset: Math.random() * Math.PI * 2,
        blinkOffset: Math.random() * 4.0,
        baseY: targetHeight,
        chatTimer: 0,
        chatPartner: null,
    };

    cloudAvatars.push(avatarObj);
    if (isMine) {
        myCloudAvatar = avatarObj;
    }
}

// ==========================================
//  持ち物シートを指で引き下げて閉じるスワイプジェスチャー
// ==========================================
function setupBoxSheetSwipeToClose() {
    const sheet = document.getElementById("box-sheet");
    if (!sheet) return;

    const pocketGrid = document.getElementById("pocket-grid");
    let startY = 0;
    let currentDeltaY = 0;
    let isDraggingSheet = false;

    sheet.addEventListener(
        "touchstart",
        (e) => {
            if (!sheet.classList.contains("is-open")) return;
            if (
                pocketGrid &&
                pocketGrid.contains(e.target) &&
                pocketGrid.scrollTop > 0
            ) {
                isDraggingSheet = false;
                return;
            }
            startY = e.touches[0].clientY;
            currentDeltaY = 0;
            isDraggingSheet = true;
            sheet.style.transition = "none";
        },
        { passive: true },
    );

    sheet.addEventListener(
        "touchmove",
        (e) => {
            if (!isDraggingSheet) return;
            const dy = e.touches[0].clientY - startY;

            if (dy < 0) {
                isDraggingSheet = false;
                sheet.style.transition = "";
                sheet.style.transform = "";
                return;
            }

            currentDeltaY = dy;
            sheet.style.transform = `translate3d(0, ${dy}px, 0)`;
        },
        { passive: true },
    );

    const endSheetDrag = () => {
        if (!isDraggingSheet) return;
        isDraggingSheet = false;
        sheet.style.transition = "";
        sheet.style.transform = "";

        if (currentDeltaY > 80) {
            closeBoxSheet();
        }
        currentDeltaY = 0;
    };

    sheet.addEventListener("touchend", endSheetDrag);
    sheet.addEventListener("touchcancel", endSheetDrag);
}

// ==========================================
//  yumetタブ専用タッチ操作（タップで弾む＆吹き出し / なでると視線追従）
// ==========================================
function setupYumetTouchInteraction(domElement) {
    if (!domElement) return;

    domElement.addEventListener("pointerdown", (e) => {
        if (!isExploreMode || activeTab !== "yumet") return;
        yumetInteraction.isPointerDown = true;
        yumetInteraction.downTime = performance.now();
        yumetInteraction.downX = e.clientX;
        yumetInteraction.downY = e.clientY;

        const nx = (e.clientX / window.innerWidth) * 2 - 1;
        const ny = -((e.clientY / window.innerHeight) * 2 - 1);
        yumetInteraction.targetLookX = nx;
        yumetInteraction.targetLookY = ny;
    });

    domElement.addEventListener("pointermove", (e) => {
        if (!isExploreMode || activeTab !== "yumet") return;
        if (!yumetInteraction.isPointerDown) return;

        const nx = (e.clientX / window.innerWidth) * 2 - 1;
        const ny = -((e.clientY / window.innerHeight) * 2 - 1);
        yumetInteraction.targetLookX = nx;
        yumetInteraction.targetLookY = ny;
    });

    const handlePointerRelease = (e) => {
        if (!yumetInteraction.isPointerDown) return;
        yumetInteraction.isPointerDown = false;

        if (isExploreMode && activeTab === "yumet" && myCloudAvatar) {
            const elapsedTap = performance.now() - yumetInteraction.downTime;
            const moveDist = Math.hypot(
                e.clientX - yumetInteraction.downX,
                e.clientY - yumetInteraction.downY,
            );

            if (elapsedTap < 320 && moveDist < 24) {
                yumetInteraction.bounceVelocity = 0.24;
                yumetInteraction.squashTime = 0.48;
                yumetInteraction.reactionBubbleTimer = 2.0;

                const happySymbols = ["♡", "♪", "✦", "✧"];
                const pickedSymbol =
                    happySymbols[
                        Math.floor(Math.random() * happySymbols.length)
                    ];
                updateChatBubbleSymbol(
                    myCloudAvatar.bubbleSprite,
                    pickedSymbol,
                );
                myCloudAvatar.bubbleSprite.visible = true;
            }
        }

        yumetInteraction.targetLookX = 0;
        yumetInteraction.targetLookY = 0;
    };

    domElement.addEventListener("pointerup", handlePointerRelease);
    domElement.addEventListener("pointercancel", handlePointerRelease);
}

// ==========================================
//  体験者スマホUI（mirea / yumet 切り替え・ボックス開閉・画像拡大モーダル）
// ==========================================
function setupExploreUI() {
    const tabMireaBtn = document.getElementById("tab-mirea");
    const tabYumetBtn = document.getElementById("tab-yumet");
    const openBoxBtn = document.getElementById("btn-open-box");
    const closeBoxBtn = document.getElementById("btn-close-box");
    const boxBackdrop = document.getElementById("box-backdrop");

    tabMireaBtn?.addEventListener("click", () => switchExploreTab("mirea"));
    tabYumetBtn?.addEventListener("click", () => switchExploreTab("yumet"));

    openBoxBtn?.addEventListener("click", () => openBoxSheet());
    closeBoxBtn?.addEventListener("click", () => closeBoxSheet());
    boxBackdrop?.addEventListener("click", () => closeBoxSheet());

    const lightboxBackdrop = document.getElementById("dream-lightbox-backdrop");
    const lightboxCloseBtn = document.getElementById("dream-lightbox-close");
    const lightboxFavBtn = document.getElementById("dream-lightbox-fav");

    lightboxBackdrop?.addEventListener("click", () => closeDreamLightbox());
    lightboxCloseBtn?.addEventListener("click", () => closeDreamLightbox());
    lightboxFavBtn?.addEventListener("click", (e) => {
        e.stopPropagation();
        if (!lightboxCurrentDreamId) return;
        toggleFavoriteDream(lightboxCurrentDreamId);
        const isFav = favoriteDreamIds.has(lightboxCurrentDreamId);
        lightboxFavBtn.classList.toggle("is-favorited", isFav);
        renderBoxContents();
    });
}

function applyYumetFocusVisibility(isYumetTab) {
    if (islandGroup) {
        islandGroup.visible = !isYumetTab;
    }
    if (connectionLinesMesh) {
        connectionLinesMesh.visible = !isYumetTab;
    }
    if (yumetSparkles) {
        yumetSparkles.visible = isYumetTab;
    }
    if (yumetDistantCloudsGroup) {
        yumetDistantCloudsGroup.visible = isYumetTab;
    }
    if (yumetHaloRing) {
        yumetHaloRing.visible = isYumetTab;
    }
    if (!isYumetTab && shootingStarGroup) {
        shootingStarGroup.visible = false;
        shootingStarState.active = false;
    }

    for (let i = 0; i < cloudAvatars.length; i++) {
        const a = cloudAvatars[i];
        if (a.isMine) {
            a.mesh.visible = true;
            a.chatTimer = 0;
            a.chatPartner = null;
            a.bubbleSprite.visible = false;
            a.bubbleSprite.scale.set(0.01, 0.01, 1);
            if (a.myRing) {
                a.myRing.visible = !isYumetTab;
            }
            if (a.youBadge) {
                a.youBadge.visible = !isYumetTab;
            }
        } else {
            a.mesh.visible = !isYumetTab;
            if (isYumetTab) {
                a.chatTimer = 0;
                a.chatPartner = null;
                a.bubbleSprite.visible = false;
                a.bubbleSprite.scale.set(0.01, 0.01, 1);
            }
        }
    }
}

function switchExploreTab(tabName) {
    if (activeTab === tabName) return;
    activeTab = tabName;

    const appEl = document.getElementById("world-app");
    const tabMireaBtn = document.getElementById("tab-mirea");
    const tabYumetBtn = document.getElementById("tab-yumet");

    if (tabName === "mirea") {
        appEl.classList.remove("is-tab-yumet");
        appEl.classList.add("is-tab-mirea");
        tabMireaBtn?.classList.add("is-active");
        tabYumetBtn?.classList.remove("is-active");
        closeBoxSheet();
        closeDreamLightbox();

        yumetInteraction.reactionBubbleTimer = 0;
        yumetInteraction.bounceOffset = 0;
        yumetInteraction.bounceVelocity = 0;
        yumetInteraction.squashTime = 0;

        applyYumetFocusVisibility(false);

        if (myCloudAvatar) {
            myCloudAvatar.mesh.scale.setScalar(1.0);
        }

        controls.enabled = true;
        controls.touches = {
            ONE: THREE.TOUCH.PAN,
            TWO: THREE.TOUCH.DOLLY_ROTATE,
        };
        controls.mouseButtons = {
            LEFT: THREE.MOUSE.PAN,
            MIDDLE: THREE.MOUSE.DOLLY,
            RIGHT: THREE.MOUSE.ROTATE,
        };
        controls.minDistance = 24;
        controls.maxDistance = 135;
        controls.target.set(0, 2.0, 0);
        camera.position.set(18, 12, 58);
        clampCameraInsideDome();
    } else {
        appEl.classList.remove("is-tab-mirea");
        appEl.classList.add("is-tab-yumet");
        tabMireaBtn?.classList.remove("is-active");
        tabYumetBtn?.classList.add("is-active");

        applyYumetFocusVisibility(true);

        controls.enabled = false;

        if (myCloudAvatar) {
            myCloudAvatar.state = "FLOATING";
            myCloudAvatar.mesh.scale.setScalar(1.0);
            myCloudAvatar.mesh.rotation.set(0, CLOUD_FRONT_YAW, 0);

            const p = myCloudAvatar.mesh.position;
            const anchorY = myCloudAvatar.baseY;
            camera.position.set(
                p.x,
                anchorY + YUMET_CAM_OFFSET_Y,
                p.z + YUMET_CAM_OFFSET_Z,
            );
            camera.lookAt(p.x, anchorY, p.z);
        }
    }
}

function openBoxSheet() {
    const sheet = document.getElementById("box-sheet");
    const backdrop = document.getElementById("box-backdrop");
    const openBoxBtn = document.getElementById("btn-open-box");

    if (sheet) {
        sheet.style.transition = "";
        sheet.style.transform = "";
        sheet.classList.add("is-open");
    }
    backdrop?.classList.add("is-open");
    openBoxBtn?.classList.remove("has-new");
    renderBoxContents();
}

function closeBoxSheet() {
    const sheet = document.getElementById("box-sheet");
    const backdrop = document.getElementById("box-backdrop");

    if (sheet) {
        sheet.style.transition = "";
        sheet.style.transform = "";
        sheet.classList.remove("is-open");
    }
    backdrop?.classList.remove("is-open");
}

function openDreamLightbox(itemData) {
    const lightbox = document.getElementById("dream-lightbox");
    const imgEl = document.getElementById("dream-lightbox-img");
    const favBtn = document.getElementById("dream-lightbox-fav");
    if (!lightbox || !imgEl || !itemData) return;

    lightboxCurrentDreamId = itemData.id;
    imgEl.src = itemData.imageUrl;
    if (favBtn) {
        favBtn.classList.toggle(
            "is-favorited",
            favoriteDreamIds.has(itemData.id),
        );
    }
    lightbox.classList.add("is-open");
}

function closeDreamLightbox() {
    const lightbox = document.getElementById("dream-lightbox");
    lightbox?.classList.remove("is-open");
    lightboxCurrentDreamId = null;
}

function showCollectBanner() {
    const banner = document.getElementById("collect-banner");
    const openBoxBtn = document.getElementById("btn-open-box");
    if (!banner) return;

    banner.classList.add("is-visible");
    openBoxBtn?.classList.add("has-new");

    if (bannerTimeoutId) clearTimeout(bannerTimeoutId);
    bannerTimeoutId = setTimeout(() => {
        banner.classList.remove("is-visible");
    }, 3600);
}

// ユメットが他の夢を持ち帰る処理（3分に1枚ペース・最大10個まで）
function startAutoCollectWander() {
    setInterval(() => {
        if (activeTab === "yumet") return;
        if (collectedDreams.length >= MAX_COLLECTED_DREAMS) return;
        if (Date.now() - lastCollectedTime < COLLECT_INTERVAL_MS) return;

        const existingIds = new Set(collectedDreams.map((d) => d.id));
        const uncollected = otherDreamsPool.filter(
            (m) =>
                m.imageUrl &&
                (!myDreamId || m.id !== myDreamId) &&
                !existingIds.has(m.id),
        );
        if (uncollected.length === 0) return;

        const picked =
            uncollected[Math.floor(Math.random() * uncollected.length)];
        addCollectedDream(picked, true);
    }, 15000);
}

function addCollectedDream(meta, notify = true) {
    if (!meta || !meta.id || !meta.imageUrl) return;
    if (myDreamId && meta.id === myDreamId) return;
    if (collectedDreams.length >= MAX_COLLECTED_DREAMS) return;
    if (collectedDreams.some((d) => d.id === meta.id)) return;

    const now = Date.now();
    if (now - lastCollectedTime < COLLECT_INTERVAL_MS) return;
    lastCollectedTime = now;

    collectedDreams.unshift({
        id: meta.id,
        imageUrl: meta.imageUrl,
        colorCss: meta.colorCss || "#ff8ec2",
    });

    if (collectedDreams.length > MAX_COLLECTED_DREAMS) {
        collectedDreams = collectedDreams.slice(0, MAX_COLLECTED_DREAMS);
    }

    saveBoxState();
    renderBoxContents();

    if (notify) {
        showCollectBanner();
    }
}

function toggleFavoriteDream(dreamId) {
    if (favoriteDreamIds.has(dreamId)) {
        favoriteDreamIds.delete(dreamId);
    } else {
        favoriteDreamIds.add(dreamId);
    }
    saveBoxState();
}

function renderBoxContents() {
    const count = Math.min(collectedDreams.length, MAX_COLLECTED_DREAMS);
    const percent = Math.round((count / MAX_COLLECTED_DREAMS) * 100);

    const percentEl = document.getElementById("cloud-meter-percent");
    if (percentEl) {
        percentEl.textContent = `${percent}%`;
    }

    const fillRect = document.getElementById("cloud-meter-fill-rect");
    if (fillRect) {
        fillRect.style.height = `${percent}%`;
    }

    const grid = document.getElementById("pocket-grid");
    if (!grid) return;

    grid.innerHTML = "";

    if (collectedDreams.length === 0) {
        const emptyMsg = document.createElement("p");
        emptyMsg.className = "pocket-grid__empty";
        emptyMsg.textContent =
            "ユメットがミレアの空を旅しています。新しい夢を持ち帰るまで少し待ってみましょう。";
        grid.appendChild(emptyMsg);
        return;
    }

    for (const itemData of collectedDreams) {
        const isFav = favoriteDreamIds.has(itemData.id);
        const card = document.createElement("div");
        card.className = "pocket-item";

        const img = document.createElement("img");
        img.src = itemData.imageUrl;
        img.alt = "出会った夢";
        img.loading = "lazy";

        const favBtn = document.createElement("button");
        favBtn.type = "button";
        favBtn.className = `pocket-item__fav-btn${isFav ? " is-favorited" : ""}`;
        favBtn.setAttribute("aria-label", "お気に入り登録");
        favBtn.innerHTML = `
            <svg viewBox="0 0 24 24" fill="currentColor" xmlns="http://www.w3.org/2000/svg">
                <path d="M12 2.4L14.92 8.32L21.45 9.27L16.72 13.88L17.84 20.38L12 17.31L6.16 20.38L7.28 13.88L2.55 9.27L9.08 8.32L12 2.4Z" />
            </svg>
        `;

        favBtn.addEventListener("click", (e) => {
            e.stopPropagation();
            toggleFavoriteDream(itemData.id);
            favBtn.classList.toggle(
                "is-favorited",
                favoriteDreamIds.has(itemData.id),
            );
        });

        card.addEventListener("click", () => {
            openDreamLightbox(itemData);
        });

        card.appendChild(img);
        card.appendChild(favBtn);
        grid.appendChild(card);
    }
}

function updateEyeBlink(avatar, elapsed) {
    if (!avatar || !avatar.eyePivots || avatar.eyePivots.length === 0) return;
    const blinkCycle = (elapsed + (avatar.blinkOffset || 0)) % 3.6;
    const scaleY =
        blinkCycle > 3.38 && blinkCycle < 3.55
            ? Math.max(
                  0.1,
                  Math.abs(Math.cos(((blinkCycle - 3.38) / 0.17) * Math.PI)),
              )
            : 1.0;

    for (let i = 0; i < avatar.eyePivots.length; i++) {
        avatar.eyePivots[i].scale.y = scaleY;
    }
}

function updateYumetSoloView(delta, elapsed) {
    if (!myCloudAvatar) return;

    const p = myCloudAvatar.mesh.position;
    const anchorY = myCloudAvatar.baseY;

    if (
        yumetInteraction.bounceOffset > 0 ||
        yumetInteraction.bounceVelocity !== 0
    ) {
        yumetInteraction.bounceOffset += yumetInteraction.bounceVelocity;
        yumetInteraction.bounceVelocity -= 0.015;
        if (yumetInteraction.bounceOffset <= 0) {
            yumetInteraction.bounceOffset = 0;
            yumetInteraction.bounceVelocity = 0;
        }
    }

    if (yumetInteraction.squashTime > 0) {
        yumetInteraction.squashTime = Math.max(
            0,
            yumetInteraction.squashTime - delta,
        );
        const phase = (0.48 - yumetInteraction.squashTime) * 18;
        const decay = yumetInteraction.squashTime / 0.48;
        const stretchY = 1 + Math.sin(phase) * 0.16 * decay;
        const stretchXZ = 1 - Math.sin(phase) * 0.09 * decay;
        myCloudAvatar.mesh.scale.set(stretchXZ, stretchY, stretchXZ);
    } else {
        myCloudAvatar.mesh.scale.setScalar(1.0);
    }

    yumetInteraction.currentLookX = THREE.MathUtils.lerp(
        yumetInteraction.currentLookX,
        yumetInteraction.targetLookX,
        0.1,
    );
    yumetInteraction.currentLookY = THREE.MathUtils.lerp(
        yumetInteraction.currentLookY,
        yumetInteraction.targetLookY,
        0.1,
    );

    const idleBob = Math.sin(elapsed * 2.0) * 0.28;
    p.y = anchorY + idleBob + yumetInteraction.bounceOffset;

    myCloudAvatar.mesh.rotation.y =
        CLOUD_FRONT_YAW +
        Math.sin(elapsed * 1.1) * 0.06 +
        yumetInteraction.currentLookX * 0.48;
    myCloudAvatar.mesh.rotation.z =
        Math.sin(elapsed * 1.4) * 0.03 -
        yumetInteraction.currentLookX * 0.12 -
        yumetInteraction.currentLookY * 0.22;

    updateEyeBlink(myCloudAvatar, elapsed);

    if (yumetInteraction.reactionBubbleTimer > 0) {
        yumetInteraction.reactionBubbleTimer -= delta;
        myCloudAvatar.bubbleSprite.visible = true;
        const bScale = THREE.MathUtils.lerp(
            myCloudAvatar.bubbleSprite.scale.x,
            2.1,
            0.18,
        );
        myCloudAvatar.bubbleSprite.scale.set(bScale, bScale, 1);
    } else if (myCloudAvatar.bubbleSprite.visible) {
        const bScale = THREE.MathUtils.lerp(
            myCloudAvatar.bubbleSprite.scale.x,
            0.01,
            0.2,
        );
        myCloudAvatar.bubbleSprite.scale.set(bScale, bScale, 1);
        if (bScale < 0.05) {
            myCloudAvatar.bubbleSprite.visible = false;
        }
    }

    if (yumetSparkles) {
        const activeCount = Math.min(
            yumetSparkleData.length,
            2 + collectedDreams.length,
        );
        yumetSparkles.geometry.setDrawRange(0, activeCount);
        yumetSparkles.position.set(p.x, anchorY, p.z);

        const posArr = yumetSparkles.geometry.attributes.position.array;
        for (let i = 0; i < activeCount; i++) {
            const s = yumetSparkleData[i];
            s.angle += s.speed * delta;
            posArr[i * 3] = Math.cos(s.angle) * s.radius;
            posArr[i * 3 + 1] =
                s.yOffset + Math.sin(elapsed * s.bobSpeed + s.phase) * 0.45;
            posArr[i * 3 + 2] = Math.sin(s.angle) * s.radius;
        }
        yumetSparkles.geometry.attributes.position.needsUpdate = true;
    }

    if (yumetDistantCloudsGroup) {
        yumetDistantCloudsGroup.position.set(p.x, anchorY, p.z);
        for (let i = 0; i < yumetDistantCloudItems.length; i++) {
            const d = yumetDistantCloudItems[i];
            d.mesh.position.x =
                d.baseX + Math.sin(elapsed * d.driftSpeed + d.phase) * 0.85;
            d.mesh.position.y =
                d.baseY + Math.cos(elapsed * d.bobSpeed + d.phase) * 0.45;
            d.mesh.rotation.y =
                d.baseYaw + Math.sin(elapsed * 0.5 + d.phase) * 0.14;
            updateEyeBlink(d, elapsed);
        }
    }

    if (yumetHaloRing) {
        yumetHaloRing.position.set(p.x, anchorY, p.z - 0.5);
        yumetHaloRing.lookAt(camera.position);
        const pulse = 1 + Math.sin(elapsed * 1.6) * 0.04;
        yumetHaloRing.scale.setScalar(pulse);
    }

    if (shootingStarGroup) {
        if (!shootingStarState.active) {
            shootingStarState.cooldown -= delta;
            if (shootingStarState.cooldown <= 0) {
                shootingStarState.active = true;
                shootingStarState.progress = 0;
                shootingStarState.duration = 1.4 + Math.random() * 0.7;

                const dir = Math.random() > 0.5 ? 1 : -1;
                const startY = anchorY + 4 + Math.random() * 6;
                const endY = startY - (4 + Math.random() * 4);
                const zDepth = p.z - 14 - Math.random() * 8;

                shootingStarState.startPos.set(p.x - dir * 18, startY, zDepth);
                shootingStarState.endPos.set(p.x + dir * 18, endY, zDepth);

                shootingStarGroup.position.copy(shootingStarState.startPos);
                const angle = Math.atan2(
                    shootingStarState.endPos.y - shootingStarState.startPos.y,
                    shootingStarState.endPos.x - shootingStarState.startPos.x,
                );
                shootingStarGroup.rotation.z = angle;
                shootingStarGroup.visible = true;
            }
        } else {
            shootingStarState.progress += delta / shootingStarState.duration;
            if (shootingStarState.progress >= 1) {
                shootingStarState.active = false;
                shootingStarState.cooldown = 4.0 + Math.random() * 4.5;
                shootingStarGroup.visible = false;
            } else {
                shootingStarGroup.position.lerpVectors(
                    shootingStarState.startPos,
                    shootingStarState.endPos,
                    shootingStarState.progress,
                );
            }
        }
    }

    camera.position.set(
        p.x,
        anchorY + YUMET_CAM_OFFSET_Y,
        p.z + YUMET_CAM_OFFSET_Z,
    );
    camera.lookAt(p.x, anchorY, p.z);
}

function animate() {
    const delta = clock.getDelta();
    const elapsed = clock.getElapsedTime();

    if (skyUniforms) skyUniforms.uTime.value = elapsed;
    if (waterfallUniforms) waterfallUniforms.uTime.value = elapsed;

    for (let i = 0; i < sharedMistUniforms.length; i++) {
        sharedMistUniforms[i].uTime.value += delta;
    }

    if (innerGridLines) {
        innerGridLines.rotation.y = elapsed * 0.015;
    }
    if (outerGridLines) {
        outerGridLines.rotation.y = -elapsed * 0.01;
    }

    // 夢の浮島のゆったりした浮遊＆回転アニメーション
    if (islandGroup) {
        islandGroup.position.y = -1.5 + Math.sin(elapsed * 0.65) * 0.65;
        islandGroup.rotation.y = Math.sin(elapsed * 0.18) * 0.14;
    }

    if (islandSparklePoints) {
        islandSparklePoints.rotation.y = elapsed * 0.25;
    }

    if (islandBalloonGroup) {
        islandBalloonGroup.position.y = 9.2 + Math.sin(elapsed * 1.1) * 0.65;
        islandBalloonGroup.rotation.z = Math.sin(elapsed * 0.8) * 0.05;
    }

    if (islandMiniCloudIsland) {
        islandMiniCloudIsland.position.y = 1.8 + Math.cos(elapsed * 0.9) * 0.45;
    }

    for (let i = 0; i < islandOrbitingPlanets.length; i++) {
        const p = islandOrbitingPlanets[i];
        p.angle += p.speed * delta;
        p.mesh.position.x = Math.cos(p.angle) * p.dist;
        p.mesh.position.z = Math.sin(p.angle) * p.dist;
        p.mesh.position.y = p.baseY + Math.sin(elapsed * 1.1 + i) * 0.4;
    }

    for (let i = 0; i < islandBubbles.length; i++) {
        const b = islandBubbles[i];
        b.mesh.position.y =
            b.baseY + Math.sin(elapsed * b.speed + b.phase) * 0.55;
    }

    // 新しい夢が生まれたときのお城の光柱演出
    if (islandSpawnKeepTimer > 0) {
        islandSpawnKeepTimer -= delta;
        islandSpawnGlowProgress = THREE.MathUtils.lerp(
            islandSpawnGlowProgress,
            1,
            0.09,
        );
    } else {
        islandSpawnGlowProgress = THREE.MathUtils.lerp(
            islandSpawnGlowProgress,
            0,
            0.05,
        );
    }

    if (islandBeamMesh && islandCastleLight) {
        islandBeamMesh.material.opacity = islandSpawnGlowProgress * 0.52;
        islandBeamMesh.scale.set(
            0.7 + islandSpawnGlowProgress * 0.3,
            1,
            0.7 + islandSpawnGlowProgress * 0.3,
        );
        islandCastleLight.intensity = islandSpawnGlowProgress * 5.5;
    }

    for (const c of dreamClusters) {
        c.orbitAngle += c.orbitSpeed * delta;
        c.x = Math.cos(c.orbitAngle) * c.orbitRadius;
        c.z = Math.sin(c.orbitAngle) * c.orbitRadius;
    }

    updateCloudAvatars(delta, elapsed);

    if (isExploreMode) {
        if (activeTab === "yumet" && myCloudAvatar) {
            updateYumetSoloView(delta, elapsed);
        } else {
            controls.update();
            clampCameraInsideDome();
        }
    } else {
        camera.position.set(
            Math.sin(elapsed * 0.16) * 6.0,
            8.0 + Math.cos(elapsed * 0.22) * 1.4,
            52.0,
        );
        camera.lookAt(0, 2.5, 0);
    }

    renderer.render(scene, camera);
}

function updateCloudAvatars(delta, elapsed) {
    const linePositions =
        connectionLinesMesh.geometry.attributes.position.array;
    let lineVertexCount = 0;
    const len = cloudAvatars.length;
    const isYumetFocus = isExploreMode && activeTab === "yumet";

    for (let i = 0; i < len; i++) {
        const a = cloudAvatars[i];

        if (isYumetFocus && a.isMine) {
            continue;
        }

        if (a.youBadge && a.youBadge.visible) {
            a.youBadge.position.y = 3.65 + Math.sin(elapsed * 2.8) * 0.22;
        }

        updateEyeBlink(a, elapsed);

        // 新しい夢がお城から空へ昇って広がるアニメーション
        if (a.state === "ISLAND_ASCEND") {
            a.emergeProgress += delta * 0.42;
            const t = Math.min(a.emergeProgress, 1);

            const islandY = islandGroup ? islandGroup.position.y : -1.5;
            const startPos = new THREE.Vector3(0.6, islandY + 7.5, -0.4);
            const apexPos = new THREE.Vector3(0.6, islandY + 17.5, -0.4);

            if (t < 0.45) {
                const subT = t / 0.45;
                const easeSub = 1 - Math.pow(1 - subT, 2);
                a.mesh.position.lerpVectors(startPos, apexPos, easeSub);
                const s = THREE.MathUtils.lerp(a.startScale, 0.85, easeSub);
                a.mesh.scale.setScalar(s);
                a.mesh.rotation.y += delta * 2.2;
            } else {
                const subT = (t - 0.45) / 0.55;
                const easeSub = 1 - Math.pow(1 - subT, 3);
                a.mesh.position.lerpVectors(apexPos, a.targetPos, easeSub);
                a.mesh.position.y += Math.sin(subT * Math.PI) * 2.2;
                const s = THREE.MathUtils.lerp(0.85, a.targetScale, easeSub);
                a.mesh.scale.setScalar(s);
            }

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

        if (!isYumetFocus && a.chatTimer > 0 && a.chatPartner) {
            a.chatTimer -= delta;
            const dx = a.chatPartner.mesh.position.x - a.mesh.position.x;
            const dz = a.chatPartner.mesh.position.z - a.mesh.position.z;
            const targetAngle = Math.atan2(dx, dz) + CLOUD_FRONT_YAW;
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

        // 浮島の周辺（半径24以内）に入らないよう外へ押し出す
        const distIslandSq =
            a.mesh.position.x * a.mesh.position.x +
            a.mesh.position.z * a.mesh.position.z;
        if (distIslandSq < 576) {
            const invT = 1 / (Math.sqrt(distIslandSq) || 1);
            a.vx += a.mesh.position.x * invT * 0.01;
            a.vz += a.mesh.position.z * invT * 0.01;
        } else if (distIslandSq > WORLD_MAX_RADIUS * WORLD_MAX_RADIUS) {
            const invT = 1 / Math.sqrt(distIslandSq);
            a.vx -= a.mesh.position.x * invT * 0.012;
            a.vz -= a.mesh.position.z * invT * 0.012;
        }

        if (!isYumetFocus) {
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
                                addCollectedDream(b.dreamMeta, true);
                            } else if (b.isMine && a.dreamMeta) {
                                addCollectedDream(a.dreamMeta, true);
                            }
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
            const targetRotY = Math.atan2(a.vx, a.vz) + CLOUD_FRONT_YAW;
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
