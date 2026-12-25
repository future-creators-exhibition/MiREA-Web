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
const ISLAND_MODEL_PATH = "assets/models/island.glb";
const ISLAND_TARGET_SIZE = 26.0;
const ISLAND_MODEL_ROTATION_Y = -0.38;

const CLOUD_BASE_SIZE = 4.4;
const WORLD_MAX_RADIUS = 165;
const MAX_COLLECTED_DREAMS = 10;

const INNER_GRID_RADIUS = 215;
const CAMERA_SAFE_MAX_RADIUS = 182;
const TARGET_SAFE_MAX_RADIUS = 115;

const COLLECT_INTERVAL_MS = 3 * 60 * 1000;
const WORLD_RESET_TIMESTAMP = new Date("2026-12-14T12:49:00+09:00").getTime();
const CLOUD_FRONT_YAW = -Math.PI / 2;

const YUMET_CAM_OFFSET_Y = 3.5;
const YUMET_CAM_OFFSET_Z = 15.5;

const STORAGE_COLLECTED_KEY = "mirea_yumet_collected_v2";
const STORAGE_FAVORITES_KEY = "mirea_yumet_favorites_v2";
const STORAGE_RESET_VERSION_KEY = "mirea_world_reset_version";
const CURRENT_RESET_VERSION = "2026-12-14-1249";

let scene, camera, renderer, controls;
let skyUniforms;
let gridDomeGroup, innerGridLines, outerGridLines;

let islandGroup,
    islandOrbitGroup,
    islandAuraSprite,
    islandCastleLight,
    islandModelContainer;
let islandOrbitingPlanets = [];
let islandBubbles = [];
let islandBalloonGroup = null;
let islandMiniCloudIsland = null;
let islandSparklePoints = null;
let islandRisingMotes = null;
let islandRisingMoteData = [];
let islandSpawnRipple = null;
let islandSpawnRippleProgress = 1;
let islandSpawnGlowProgress = 0;
let islandSpawnKeepTimer = 0;

let sharedCloudSeaMat = null;
let sharedCloudPuffTex = null;
let sharedSoapBubbleMat = null;
let mireaClusterCloudsGroup = null;
let mireaDistantSceneryGroup = null;
let mireaDistantSceneryItems = [];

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

let activeTab = "mirea";
let collectedDreams = [];
let favoriteDreamIds = new Set();
let lightboxCurrentDreamId = null;

// ミレア背景用のキラキラ＆流れ星
let mireaAmbientSparkles = null;
let mireaShootingStarGroup = null;
const mireaShootingStarState = {
    active: false,
    progress: 0,
    duration: 2.2,
    cooldown: 2.5,
    startPos: new THREE.Vector3(),
    endPos: new THREE.Vector3(),
};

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
    scene.fog = new THREE.FogExp2(0xfff6f2, 0.0011);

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
    renderer.toneMappingExposure = 1.12;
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
    controls.maxDistance = 155;
    controls.target.set(0, 1.5, 0);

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
        camera.position.set(0, 17, 50);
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
    createMireaAtmosphereEffects();
    createDreamFloatingIsland();
    createMireaDistantScenery();
    createConnectionLinesObject();
    createYumetSparkleSystem();
    createYumetAtmosphereEffects();

    await Promise.all([loadCloudModel(), loadIslandModel()]);

    createYumetDistantClouds();
    initDreamClusters();
    createMireaClusterClouds();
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

function setupLights() {
    const hemiLight = new THREE.HemisphereLight(0xfffaf4, 0xf0dcd0, 1.55);
    hemiLight.position.set(0, 90, 0);
    scene.add(hemiLight);

    const dirLight = new THREE.DirectionalLight(0xfff4e6, 1.35);
    dirLight.position.set(28, 56, 48);
    scene.add(dirLight);

    const rimLight = new THREE.DirectionalLight(0xfde8da, 0.9);
    rimLight.position.set(-42, 22, -30);
    scene.add(rimLight);
}

function createAnimatedDreamSky() {
    skyUniforms = {
        uTime: { value: 0 },
        uBaseWhite: { value: new THREE.Color(0xfffdfe) },
        uMistPink: { value: new THREE.Color(0xffd0d8) },
        uMistPurple: { value: new THREE.Color(0xdccfff) },
        uMistAqua: { value: new THREE.Color(0xcceeff) },
        uMistPeach: { value: new THREE.Color(0xffe4cc) },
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
        float pinkMask = clamp(pink1 + pink2 + pink3 + pink4, 0.0, 1.0) * 0.56;

        float purple1 = mistPocket(p, normalize(vec3(-0.78, 0.42, -0.35)), 0.74);
        float purple2 = mistPocket(p, normalize(vec3(0.58, -0.48, -0.62)), 0.70);
        float purple3 = mistPocket(p, normalize(vec3(-0.12, 0.25, 0.94)), 0.64);
        float purple4 = mistPocket(p, normalize(vec3(0.45, -0.82, 0.28)), 0.66);
        float purpleMask = clamp(purple1 + purple2 + purple3 + purple4, 0.0, 1.0) * 0.50;

        float aqua1 = mistPocket(p, normalize(vec3(0.25, 0.55, -0.78)), 0.62);
        float aqua2 = mistPocket(p, normalize(vec3(-0.85, -0.15, -0.45)), 0.60);
        float aquaMask = clamp(aqua1 + aqua2, 0.0, 1.0) * 0.38;

        float peach1 = mistPocket(p, normalize(vec3(0.88, -0.18, -0.12)), 0.58);
        float peach2 = mistPocket(p, normalize(vec3(-0.35, 0.78, 0.48)), 0.58);
        float peachMask = clamp(peach1 + peach2, 0.0, 1.0) * 0.44;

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

function createStarSparkleTexture() {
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

    return new THREE.CanvasTexture(canvas);
}

// ミレアの背景全体に散らすキラキラ星屑＆流れ星
function createMireaAtmosphereEffects() {
    const sparkleTexture = createStarSparkleTexture();
    const sparkleCount = 110;
    const positions = new Float32Array(sparkleCount * 3);

    for (let i = 0; i < sparkleCount; i++) {
        const theta = Math.random() * Math.PI * 2;
        const phi = Math.acos(2 * Math.random() - 1);
        const radius = 58 + Math.random() * 145;
        positions[i * 3] = radius * Math.sin(phi) * Math.cos(theta);
        positions[i * 3 + 1] = radius * Math.cos(phi);
        positions[i * 3 + 2] = radius * Math.sin(phi) * Math.sin(theta);
    }

    const sparkleGeo = new THREE.BufferGeometry();
    sparkleGeo.setAttribute(
        "position",
        new THREE.BufferAttribute(positions, 3),
    );

    const sparkleMat = new THREE.PointsMaterial({
        map: sparkleTexture,
        color: 0xfff8ff,
        size: 3.4,
        transparent: true,
        opacity: 0.78,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
    });

    mireaAmbientSparkles = new THREE.Points(sparkleGeo, sparkleMat);
    scene.add(mireaAmbientSparkles);

    // ミレア背景用の流れ星
    mireaShootingStarGroup = new THREE.Group();
    const headMesh = new THREE.Mesh(
        new THREE.SphereGeometry(0.42, 12, 12),
        new THREE.MeshBasicMaterial({
            color: 0xffffff,
            transparent: true,
            opacity: 0.92,
        }),
    );
    const tailGeo = new THREE.ConeGeometry(0.32, 11.5, 12);
    tailGeo.rotateZ(Math.PI / 2);
    tailGeo.translate(-5.75, 0, 0);
    const tailMesh = new THREE.Mesh(
        tailGeo,
        new THREE.MeshBasicMaterial({
            color: 0xffd6ec,
            transparent: true,
            opacity: 0.55,
            depthWrite: false,
        }),
    );
    mireaShootingStarGroup.add(headMesh, tailMesh);
    mireaShootingStarGroup.visible = false;
    scene.add(mireaShootingStarGroup);
}

function updateMireaShootingStar(delta) {
    if (!mireaShootingStarGroup) return;

    if (!mireaShootingStarState.active) {
        mireaShootingStarState.cooldown -= delta;
        if (mireaShootingStarState.cooldown <= 0) {
            mireaShootingStarState.active = true;
            mireaShootingStarState.progress = 0;
            mireaShootingStarState.duration = 1.9 + Math.random() * 0.9;

            const dir = Math.random() > 0.5 ? 1 : -1;
            const startY = 18 + Math.random() * 34;
            const endY = startY - (14 + Math.random() * 14);
            const zDepth = -58 - Math.random() * 55;

            mireaShootingStarState.startPos.set(-dir * 78, startY, zDepth);
            mireaShootingStarState.endPos.set(dir * 78, endY, zDepth);

            mireaShootingStarGroup.position.copy(
                mireaShootingStarState.startPos,
            );
            const angle = Math.atan2(
                mireaShootingStarState.endPos.y -
                    mireaShootingStarState.startPos.y,
                mireaShootingStarState.endPos.x -
                    mireaShootingStarState.startPos.x,
            );
            mireaShootingStarGroup.rotation.z = angle;
            mireaShootingStarGroup.visible = true;
        }
    } else {
        mireaShootingStarState.progress +=
            delta / mireaShootingStarState.duration;
        if (mireaShootingStarState.progress >= 1) {
            mireaShootingStarState.active = false;
            mireaShootingStarState.cooldown = 3.2 + Math.random() * 4.5;
            mireaShootingStarGroup.visible = false;
        } else {
            mireaShootingStarGroup.position.lerpVectors(
                mireaShootingStarState.startPos,
                mireaShootingStarState.endPos,
                mireaShootingStarState.progress,
            );
        }
    }
}

function createYumetSparkleSystem() {
    const maxSparkles = 12;
    const texture = createStarSparkleTexture();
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
        vec3 peach = vec3(1.0, 0.84, 0.78);
        vec3 cream = vec3(1.0, 0.96, 0.88);
        vec3 aqua = vec3(0.80, 0.94, 1.0);

        vec3 irid = mix(peach, cream, sin(phase) * 0.5 + 0.5);
        irid = mix(irid, aqua, cos(phase * 1.4) * 0.5 + 0.5);

        vec3 lightDir = normalize(vec3(0.4, 0.85, 0.6));
        vec3 halfVec = normalize(lightDir + v);
        float spec = pow(max(dot(n, halfVec), 0.0), 42.0);

        vec3 col = mix(irid, vec3(1.0), fresnel * 0.72) + vec3(1.0) * spec * 0.9;
        float alpha = mix(0.16, 0.75, fresnel) + spec * 0.4;

        gl_FragColor = vec4(col, clamp(alpha, 0.0, 0.9));
      }
    `,
    });
}

// フロストガラス＋パール風の、わざとらしくない柔らかい艶・透明感を持つ惑星マテリアル
function createGradientPlanetMaterial(topHex, bottomHex) {
    return new THREE.ShaderMaterial({
        uniforms: {
            uTopColor: { value: new THREE.Color(topHex) },
            uBottomColor: { value: new THREE.Color(bottomHex) },
            uLightDir: {
                value: new THREE.Vector3(0.45, 0.78, 0.55).normalize(),
            },
        },
        transparent: true,
        depthWrite: false,
        vertexShader: `
      varying vec3 vNormal;
      varying vec3 vViewDir;
      varying vec3 vLocalPos;
      void main() {
        vLocalPos = normalize(position);
        vec4 worldPos = modelMatrix * vec4(position, 1.0);
        vNormal = normalize(mat3(modelMatrix) * normal);
        vViewDir = normalize(cameraPosition - worldPos.xyz);
        gl_Position = projectionMatrix * viewMatrix * worldPos;
      }
    `,
        fragmentShader: `
      uniform vec3 uTopColor;
      uniform vec3 uBottomColor;
      uniform vec3 uLightDir;
      varying vec3 vNormal;
      varying vec3 vViewDir;
      varying vec3 vLocalPos;

      void main() {
        vec3 n = normalize(vNormal);
        vec3 v = normalize(vViewDir);
        float ndotv = clamp(abs(dot(n, v)), 0.0, 1.0);
        float fresnel = pow(1.0 - ndotv, 1.85);

        float grad = smoothstep(-0.85, 0.85, vLocalPos.y * 0.75 - vLocalPos.x * 0.35);
        vec3 baseCol = mix(uBottomColor, uTopColor, grad);

        // パールのような淡い虹色シフト
        float iridPhase = n.x * 2.2 + n.y * 1.8 - n.z * 1.6;
        vec3 irid = mix(vec3(1.0, 0.86, 0.92), vec3(0.84, 0.94, 1.0), sin(iridPhase) * 0.5 + 0.5);
        vec3 col = mix(baseCol, irid, 0.25 + fresnel * 0.3);

        // 自然に広がる柔らかいハイライト（鋭い点ハイライトは抑える）
        vec3 halfVec = normalize(uLightDir + v);
        float spec = pow(max(dot(n, halfVec), 0.0), 10.0) * 0.20;
        float softSpec = pow(max(dot(n, halfVec), 0.0), 4.0) * 0.12;

        col = mix(col, vec3(1.0, 0.99, 0.98), fresnel * 0.58);
        col += vec3(1.0) * (spec + softSpec);

        float alpha = mix(0.64, 0.92, fresnel) + spec * 0.15;
        gl_FragColor = vec4(col, clamp(alpha, 0.0, 0.94));
      }
    `,
    });
}

// 程よいブラーで立体感と柔らかさを両立した雲パフ用テクスチャ
function createBlurredCloudPuffTexture() {
    const size = 256;
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");

    ctx.clearRect(0, 0, size, size);

    const drawSoftBlob = (cx, cy, r, alpha) => {
        const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
        grad.addColorStop(0.0, `rgba(255, 253, 250, ${alpha})`);
        grad.addColorStop(0.45, `rgba(255, 248, 242, ${alpha * 0.82})`);
        grad.addColorStop(0.76, `rgba(250, 236, 230, ${alpha * 0.35})`);
        grad.addColorStop(1.0, "rgba(255, 248, 244, 0.0)");
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
        ctx.fill();
    };

    drawSoftBlob(size * 0.5, size * 0.52, size * 0.41, 0.72);
    drawSoftBlob(size * 0.36, size * 0.55, size * 0.28, 0.54);
    drawSoftBlob(size * 0.64, size * 0.53, size * 0.3, 0.54);
    drawSoftBlob(size * 0.5, size * 0.4, size * 0.26, 0.48);

    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    return texture;
}

function createFluffyCloudSeaMaterial() {
    return new THREE.ShaderMaterial({
        uniforms: {
            uTopColor: { value: new THREE.Color(0xfffdfa) },
            uMidColor: { value: new THREE.Color(0xf9ede6) },
            uShadowColor: { value: new THREE.Color(0xecd8ce) },
            uLightDir: {
                value: new THREE.Vector3(0.28, 0.92, 0.42).normalize(),
            },
        },
        transparent: true,
        depthWrite: false,
        vertexShader: `
      varying vec3 vWorldNormal;
      varying vec3 vViewDir;

      void main() {
        vec4 worldPos = modelMatrix * vec4(position, 1.0);
        vWorldNormal = normalize(mat3(modelMatrix) * normal);
        vViewDir = normalize(cameraPosition - worldPos.xyz);
        gl_Position = projectionMatrix * viewMatrix * worldPos;
      }
    `,
        fragmentShader: `
      uniform vec3 uTopColor;
      uniform vec3 uMidColor;
      uniform vec3 uShadowColor;
      uniform vec3 uLightDir;

      varying vec3 vWorldNormal;
      varying vec3 vViewDir;

      void main() {
        vec3 n = normalize(vWorldNormal);
        vec3 v = normalize(vViewDir);

        float ndotl = dot(n, uLightDir) * 0.5 + 0.5;
        vec3 col = mix(uShadowColor, uMidColor, smoothstep(0.18, 0.62, ndotl));
        col = mix(col, uTopColor, smoothstep(0.54, 0.96, ndotl));

        float ndotv = clamp(abs(dot(n, v)), 0.0, 1.0);
        // ぼかしすぎず縁だけふんわり溶かす
        float edgeFade = pow(smoothstep(0.0, 0.58, ndotv), 1.15);
        col = mix(vec3(1.0, 0.98, 0.96), col, edgeFade);

        gl_FragColor = vec4(col, edgeFade * 0.82);
      }
    `,
    });
}

function createSoftCastleAuraSprite() {
    const canvas = document.createElement("canvas");
    canvas.width = 128;
    canvas.height = 128;
    const ctx = canvas.getContext("2d");

    const grad = ctx.createRadialGradient(64, 64, 4, 64, 64, 62);
    grad.addColorStop(0, "rgba(255, 250, 244, 0.92)");
    grad.addColorStop(0.32, "rgba(255, 224, 214, 0.55)");
    grad.addColorStop(0.65, "rgba(244, 214, 232, 0.2)");
    grad.addColorStop(1, "rgba(255, 244, 238, 0.0)");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 128, 128);

    const texture = new THREE.CanvasTexture(canvas);
    const sprite = new THREE.Sprite(
        new THREE.SpriteMaterial({
            map: texture,
            transparent: true,
            opacity: 0,
            depthWrite: false,
            blending: THREE.AdditiveBlending,
        }),
    );
    sprite.scale.set(16, 16, 1);
    sprite.position.set(0.4, 7.2, 0.6);
    sprite.renderOrder = 5;
    return sprite;
}

// 浮島のお城まわりから常時ふわっと昇る光の粒
function createIslandRisingMotes() {
    const count = 28;
    const positions = new Float32Array(count * 3);
    islandRisingMoteData = [];

    for (let i = 0; i < count; i++) {
        const angle = Math.random() * Math.PI * 2;
        const radius = 2.0 + Math.random() * 8.5;
        const y = -1.0 + Math.random() * 14.0;

        positions[i * 3] = Math.cos(angle) * radius;
        positions[i * 3 + 1] = y;
        positions[i * 3 + 2] = Math.sin(angle) * radius;

        islandRisingMoteData.push({
            angle,
            radius,
            y,
            speed: 0.7 + Math.random() * 1.1,
            swaySpeed: 0.6 + Math.random() * 0.8,
            phase: Math.random() * Math.PI * 2,
        });
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));

    const mat = new THREE.PointsMaterial({
        map: createStarSparkleTexture(),
        color: 0xfff6e8,
        size: 1.05,
        transparent: true,
        opacity: 0.72,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
    });

    const points = new THREE.Points(geo, mat);
    points.renderOrder = 4;
    return points;
}

// 夢が生まれた瞬間に広がる波紋リング
function createIslandSpawnRipple() {
    const geo = new THREE.RingGeometry(1.6, 2.0, 64);
    const mat = new THREE.MeshBasicMaterial({
        color: 0xfff6ec,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.set(0.4, 7.6, 0.2);
    mesh.visible = false;
    mesh.renderOrder = 5;
    return mesh;
}

// 遠景に淡いミニ気球＆ミニ浮島を散らして世界の広さを演出
function createMireaDistantScenery() {
    mireaDistantSceneryGroup = new THREE.Group();
    mireaDistantSceneryGroup.visible = activeTab === "mirea";
    scene.add(mireaDistantSceneryGroup);

    mireaDistantSceneryItems = [];

    if (!sharedCloudSeaMat) sharedCloudSeaMat = createFluffyCloudSeaMaterial();

    const basketMat = new THREE.MeshStandardMaterial({
        color: 0xcab0a8,
        roughness: 0.75,
        transparent: true,
        opacity: 0.65,
    });

    const balloonColors = [
        [0xffd6e0, 0xf2b5c8],
        [0xd8d0ff, 0xbab0f0],
        [0xffe6cc, 0xf0cbb0],
        [0xcceeff, 0xa8d8f0],
    ];

    // 遠い空に浮かぶミニ気球
    for (let i = 0; i < 6; i++) {
        const angle = (i / 6) * Math.PI * 2 + 0.35;
        const radius = 92 + (i % 3) * 28;
        const baseY = 8 + (i % 2 === 0 ? 12 : -4) + Math.random() * 14;
        const scale = 0.75 + Math.random() * 0.45;
        const [topCol, botCol] = balloonColors[i % balloonColors.length];

        const bGroup = new THREE.Group();
        const env = new THREE.Mesh(
            new THREE.SphereGeometry(2.0, 20, 16),
            createGradientPlanetMaterial(topCol, botCol),
        );
        env.scale.set(1.0, 1.12, 1.0);
        bGroup.add(env);

        const basket = new THREE.Mesh(
            new THREE.CylinderGeometry(0.42, 0.34, 0.55, 10),
            basketMat,
        );
        basket.position.y = -2.85;
        bGroup.add(basket);

        bGroup.position.set(
            Math.cos(angle) * radius,
            baseY,
            Math.sin(angle) * radius,
        );
        bGroup.scale.setScalar(scale);
        mireaDistantSceneryGroup.add(bGroup);

        mireaDistantSceneryItems.push({
            mesh: bGroup,
            orbitAngle: angle,
            orbitRadius: radius,
            orbitSpeed:
                (i % 2 === 0 ? 1 : -1) * (0.012 + Math.random() * 0.008),
            baseY,
            bobSpeed: 0.5 + Math.random() * 0.35,
            phase: Math.random() * Math.PI * 2,
        });
    }

    // 遠い空に浮かぶ小さな雲の島（シルエット的）
    for (let i = 0; i < 5; i++) {
        const angle = (i / 5) * Math.PI * 2 + 0.8;
        const radius = 115 + (i % 2) * 32;
        const baseY = -12 + i * 8 + (Math.random() - 0.5) * 6;
        const island = createMiniPuffCluster(sharedCloudSeaMat);
        const orb = new THREE.Mesh(
            new THREE.SphereGeometry(1.15, 20, 16),
            createGradientPlanetMaterial(0xfce6dc, 0xe8c4bc),
        );
        orb.position.set(0, 1.8, 0);
        island.add(orb);

        const scale = 2.2 + Math.random() * 1.3;
        island.position.set(
            Math.cos(angle) * radius,
            baseY,
            Math.sin(angle) * radius,
        );
        island.scale.setScalar(scale);
        mireaDistantSceneryGroup.add(island);

        mireaDistantSceneryItems.push({
            mesh: island,
            orbitAngle: angle,
            orbitRadius: radius,
            orbitSpeed:
                (i % 2 === 0 ? -1 : 1) * (0.006 + Math.random() * 0.005),
            baseY,
            bobSpeed: 0.38 + Math.random() * 0.25,
            phase: Math.random() * Math.PI * 2,
        });
    }
}

function loadIslandModel() {
    return new Promise((resolve) => {
        const loader = new GLTFLoader();
        loader.load(
            ISLAND_MODEL_PATH,
            (gltf) => {
                const model = gltf.scene;

                const box = new THREE.Box3().setFromObject(model);
                const size = box.getSize(new THREE.Vector3());
                const center = box.getCenter(new THREE.Vector3());
                const maxDim = Math.max(size.x, size.y, size.z) || 1;
                const scale = ISLAND_TARGET_SIZE / maxDim;

                model.scale.setScalar(scale);
                model.position.set(
                    -center.x * scale,
                    -center.y * scale + 2.0,
                    -center.z * scale,
                );

                model.traverse((child) => {
                    if (child.isMesh) {
                        const mat = child.material;
                        if (mat) {
                            if ("metalness" in mat) mat.metalness = 0.0;
                            if ("roughness" in mat) mat.roughness = 0.85;
                            if ("emissive" in mat) {
                                mat.emissive.setHex(0xfff0e6);
                                if (mat.map) {
                                    mat.emissiveMap = mat.map;
                                }
                                mat.emissiveIntensity = 0.34;
                            }
                            if ("envMapIntensity" in mat) {
                                mat.envMapIntensity = 0.6;
                            }
                            mat.needsUpdate = true;
                        }
                        child.castShadow = false;
                        child.receiveShadow = false;
                    }
                });

                if (islandModelContainer) {
                    islandModelContainer.add(model);
                }
                resolve();
            },
            undefined,
            (err) => {
                console.warn(
                    `浮島モデルが見つかりません (${ISLAND_MODEL_PATH})。`,
                    err,
                );
                resolve();
            },
        );
    });
}

function createDreamFloatingIsland() {
    islandGroup = new THREE.Group();
    scene.add(islandGroup);

    islandModelContainer = new THREE.Group();
    islandModelContainer.rotation.y = ISLAND_MODEL_ROTATION_Y;
    islandGroup.add(islandModelContainer);

    islandOrbitGroup = new THREE.Group();
    islandGroup.add(islandOrbitGroup);

    islandOrbitingPlanets = [];
    islandBubbles = [];

    const milkyWallMat = new THREE.MeshStandardMaterial({
        color: 0xfff7ee,
        roughness: 0.62,
        metalness: 0.02,
    });
    const glossyBalloonMat = new THREE.MeshPhysicalMaterial({
        color: 0xf7d8ce,
        roughness: 0.16,
        metalness: 0.04,
        clearcoat: 1.0,
        clearcoatRoughness: 0.12,
    });
    const glossyRoseStripeMat = new THREE.MeshPhysicalMaterial({
        color: 0xe6b6ad,
        roughness: 0.2,
        metalness: 0.05,
        clearcoat: 0.9,
        clearcoatRoughness: 0.15,
    });
    const glossyMilkyStripeMat = new THREE.MeshPhysicalMaterial({
        color: 0xfff8f1,
        roughness: 0.2,
        metalness: 0.04,
        clearcoat: 0.9,
        clearcoatRoughness: 0.15,
    });
    const trunkTaupeMat = new THREE.MeshStandardMaterial({
        color: 0xbca098,
        roughness: 0.68,
        metalness: 0.02,
    });

    sharedCloudSeaMat = createFluffyCloudSeaMaterial();
    sharedCloudPuffTex = createBlurredCloudPuffTexture();
    sharedSoapBubbleMat = createSoapBubbleMaterial();

    const ringConfigs = [
        { r: 14.5, y: -1.8, tiltX: 0.14, tiltZ: -0.08, opacity: 0.68 },
        { r: 15.8, y: -2.9, tiltX: -0.12, tiltZ: 0.1, opacity: 0.48 },
        { r: 8.2, y: -5.4, tiltX: 0.05, tiltZ: 0.04, opacity: 0.52 },
    ];
    for (const rc of ringConfigs) {
        const ringMesh = new THREE.Mesh(
            new THREE.TorusGeometry(rc.r, 0.09, 10, 96),
            new THREE.MeshBasicMaterial({
                color: 0xfff6ed,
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
            color: 0xfffaf0,
            size: 0.52,
            transparent: true,
            opacity: 0.85,
            depthWrite: false,
            blending: THREE.AdditiveBlending,
        }),
    );
    islandGroup.add(islandSparklePoints);

    // 常時ふわっと昇る光の粒
    islandRisingMotes = createIslandRisingMotes();
    islandGroup.add(islandRisingMotes);

    // 夢生成時の波紋リング
    islandSpawnRipple = createIslandSpawnRipple();
    islandGroup.add(islandSpawnRipple);

    const planetSpecs = [
        {
            r: 4.1,
            dist: 24.5,
            y: 12.2,
            ang: -0.58,
            topCol: 0xf7dcd0,
            botCol: 0xe0b2a8,
            hasMoonlet: true,
            speed: 0.06,
        },
        {
            r: 3.1,
            dist: 22.0,
            y: 3.2,
            ang: 3.45,
            topCol: 0xf5d4c8,
            botCol: 0xdcaaa0,
            hasMoonlet: true,
            speed: -0.07,
        },
        {
            r: 1.85,
            dist: 19.5,
            y: 13.0,
            ang: 2.35,
            topCol: 0xf9e4d8,
            botCol: 0xe6bab0,
            hasMoonlet: false,
            speed: 0.09,
        },
        {
            r: 0.85,
            dist: 17.5,
            y: -4.2,
            ang: 0.65,
            topCol: 0xf6d8cc,
            botCol: 0xe0b0a6,
            hasMoonlet: false,
            speed: -0.12,
        },
        {
            r: 0.72,
            dist: 18.2,
            y: -1.5,
            ang: 3.75,
            topCol: 0xf9e6da,
            botCol: 0xe8bdb4,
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
        planetMesh.renderOrder = 3;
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

    // 気球をツヤ感のあるバルーン質感に調整
    islandBalloonGroup = new THREE.Group();
    islandBalloonGroup.position.set(10.2, 9.2, 3.0);
    islandGroup.add(islandBalloonGroup);

    const balloonEnvelope = new THREE.Mesh(
        new THREE.SphereGeometry(1.75, 28, 24),
        glossyBalloonMat,
    );
    balloonEnvelope.scale.set(1.02, 1.05, 1.02);
    islandBalloonGroup.add(balloonEnvelope);

    for (let b = 0; b < 4; b++) {
        const stripe = new THREE.Mesh(
            new THREE.TorusGeometry(1.68, 0.11, 10, 32),
            b % 2 === 0 ? glossyRoseStripeMat : glossyMilkyStripeMat,
        );
        stripe.scale.set(1.02, 1.05, 1.02);
        stripe.rotation.y = (b / 4) * Math.PI;
        islandBalloonGroup.add(stripe);
    }

    const basket = new THREE.Mesh(
        new THREE.CylinderGeometry(0.45, 0.36, 0.55, 16),
        trunkTaupeMat,
    );
    basket.position.y = -2.35;
    islandBalloonGroup.add(basket);

    for (const rx of [-0.28, 0.28]) {
        for (const rz of [-0.28, 0.28]) {
            const rope = new THREE.Mesh(
                new THREE.CylinderGeometry(0.025, 0.025, 0.78, 6),
                trunkTaupeMat,
            );
            rope.position.set(rx, -1.9, rz);
            islandBalloonGroup.add(rope);
        }
    }

    // ミニ雲の島：幹をなくして、丸い球体だけふんわり浮かせた
    islandMiniCloudIsland = new THREE.Group();
    islandMiniCloudIsland.position.set(14.8, 1.8, 2.2);
    islandGroup.add(islandMiniCloudIsland);

    const miniBaseCloud = createMiniPuffCluster(sharedCloudSeaMat);
    islandMiniCloudIsland.add(miniBaseCloud);

    const miniOrb = new THREE.Mesh(
        new THREE.SphereGeometry(0.95, 28, 24),
        createGradientPlanetMaterial(0xf7d8ce, 0xe3b3aa),
    );
    miniOrb.position.set(0.15, 1.65, 0);
    miniOrb.renderOrder = 3;
    islandMiniCloudIsland.add(miniOrb);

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
            sharedSoapBubbleMat,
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

    islandGroup.add(createSmoothCloudSea(sharedCloudSeaMat));

    islandAuraSprite = createSoftCastleAuraSprite();
    islandGroup.add(islandAuraSprite);

    islandCastleLight = new THREE.PointLight(0xffead8, 0, 26);
    islandCastleLight.position.set(0.4, 7.5, 2.5);
    islandGroup.add(islandCastleLight);
}

function createMiniPuffCluster(material) {
    const group = new THREE.Group();
    const geo = new THREE.SphereGeometry(1, 24, 18);
    const puffs = [
        { x: 0, y: 0.2, z: 0, r: 1.05 },
        { x: -0.9, y: -0.05, z: 0.1, r: 0.78 },
        { x: 0.9, y: -0.05, z: -0.1, r: 0.8 },
    ];
    for (const p of puffs) {
        const m = new THREE.Mesh(geo, material);
        m.position.set(p.x, p.y, p.z);
        m.scale.set(p.r * 1.1, p.r * 0.85, p.r);
        m.renderOrder = 1;
        group.add(m);
    }
    return group;
}

function createSmoothCloudSea(material) {
    const seaGroup = new THREE.Group();
    const sphereGeo = new THREE.SphereGeometry(1, 24, 18);

    const core = new THREE.Mesh(sphereGeo, material);
    core.position.set(0, -7.2, 0);
    core.scale.set(12.8, 3.8, 12.8);
    seaGroup.add(core);

    let seed = 42;
    const pseudoRandom = () => {
        seed = (seed * 16807) % 2147483647;
        return (seed - 1) / 2147483646;
    };

    const layers = [
        {
            count: 20,
            minRad: 5.0,
            maxRad: 11.2,
            minR: 3.4,
            maxR: 5.4,
            baseY: -6.4,
            yVar: 1.1,
            squashY: 0.68,
        },
        {
            count: 24,
            minRad: 10.2,
            maxRad: 16.0,
            minR: 3.2,
            maxR: 5.5,
            baseY: -7.2,
            yVar: 1.5,
            squashY: 0.65,
        },
    ];

    for (const layer of layers) {
        for (let i = 0; i < layer.count; i++) {
            const ang =
                (i / layer.count) * Math.PI * 2 + (pseudoRandom() - 0.5) * 0.5;
            const rad =
                layer.minRad + pseudoRandom() * (layer.maxRad - layer.minRad);
            const r = layer.minR + pseudoRandom() * (layer.maxR - layer.minR);
            const y = layer.baseY + (pseudoRandom() - 0.5) * layer.yVar * 2;

            const m = new THREE.Mesh(sphereGeo, material);
            m.position.set(Math.cos(ang) * rad, y, Math.sin(ang) * rad);
            const scaleX = r * (0.95 + pseudoRandom() * 0.3);
            const scaleZ = r * (0.95 + pseudoRandom() * 0.3);
            m.scale.set(scaleX, r * layer.squashY, scaleZ);
            m.renderOrder = 1;
            seaGroup.add(m);
        }
    }

    // 控えめな枚数・透明度で輪郭だけふんわり馴染ませる
    const puffSpriteCount = 34;
    for (let i = 0; i < puffSpriteCount; i++) {
        const ang = pseudoRandom() * Math.PI * 2;
        const rad = Math.pow(pseudoRandom(), 0.72) * 18.0;
        const y = -6.2 + (pseudoRandom() - 0.5) * 4.2;
        const spriteSize = 8.5 + pseudoRandom() * 8.5;

        const mat = new THREE.SpriteMaterial({
            map: sharedCloudPuffTex,
            color: i % 3 === 0 ? 0xfff8f5 : 0xfffdfa,
            transparent: true,
            opacity: 0.28 + pseudoRandom() * 0.2,
            depthWrite: false,
        });
        const sprite = new THREE.Sprite(mat);
        sprite.position.set(Math.cos(ang) * rad, y, Math.sin(ang) * rad);
        sprite.scale.set(spriteSize * 1.25, spriteSize * 0.85, 1);
        sprite.renderOrder = 2;
        seaGroup.add(sprite);
    }

    return seaGroup;
}

// ミレアの世界に点在する「yumetが交流する雲の足場」を作成
function createFloatingCloudPlatform(scaleMult = 1.0, seedOffset = 1) {
    const group = new THREE.Group();
    const sphereGeo = new THREE.SphereGeometry(1, 20, 16);

    let seed = 100 + seedOffset * 73;
    const rand = () => {
        seed = (seed * 16807) % 2147483647;
        return (seed - 1) / 2147483646;
    };

    const puffs = [
        { x: 0, y: 0, z: 0, sx: 6.2, sy: 2.3, sz: 5.8 },
        { x: -4.2, y: -0.4, z: 1.4, sx: 4.5, sy: 1.9, sz: 4.2 },
        { x: 4.4, y: -0.3, z: -1.0, sx: 4.8, sy: 2.0, sz: 4.4 },
        { x: -1.8, y: -0.5, z: -3.5, sx: 4.0, sy: 1.8, sz: 3.8 },
        { x: 2.2, y: -0.5, z: 3.2, sx: 4.2, sy: 1.8, sz: 4.0 },
    ];

    for (const p of puffs) {
        const m = new THREE.Mesh(sphereGeo, sharedCloudSeaMat);
        m.position.set(p.x * scaleMult, p.y * scaleMult, p.z * scaleMult);
        m.scale.set(
            p.sx * scaleMult * (0.9 + rand() * 0.25),
            p.sy * scaleMult * (0.9 + rand() * 0.2),
            p.sz * scaleMult * (0.9 + rand() * 0.25),
        );
        m.renderOrder = 1;
        group.add(m);
    }

    // 輪郭を柔らかく馴染ませるスプライトを数枚だけ添える
    for (let i = 0; i < 6; i++) {
        const ang = (i / 6) * Math.PI * 2 + rand() * 0.5;
        const rad = (2.8 + rand() * 3.8) * scaleMult;
        const mat = new THREE.SpriteMaterial({
            map: sharedCloudPuffTex,
            color: i % 2 === 0 ? 0xfffdfa : 0xfff7f4,
            transparent: true,
            opacity: 0.26 + rand() * 0.16,
            depthWrite: false,
        });
        const sp = new THREE.Sprite(mat);
        sp.position.set(
            Math.cos(ang) * rad,
            (rand() - 0.5) * 1.4 * scaleMult,
            Math.sin(ang) * rad,
        );
        const sSize = (8.0 + rand() * 4.5) * scaleMult;
        sp.scale.set(sSize * 1.25, sSize * 0.78, 1);
        sp.renderOrder = 2;
        group.add(sp);
    }

    // 浮島との統一感を出すための小さなシャボン玉
    if (sharedSoapBubbleMat) {
        for (let b = 0; b < 2; b++) {
            const ang = rand() * Math.PI * 2;
            const rad = (4.5 + rand() * 2.5) * scaleMult;
            const bubble = new THREE.Mesh(
                new THREE.SphereGeometry(
                    (0.45 + rand() * 0.35) * scaleMult,
                    16,
                    12,
                ),
                sharedSoapBubbleMat,
            );
            bubble.position.set(
                Math.cos(ang) * rad,
                (1.8 + rand() * 2.8) * scaleMult,
                Math.sin(ang) * rad,
            );
            bubble.renderOrder = 3;
            group.add(bubble);
        }
    }

    return group;
}

function createMireaClusterClouds() {
    if (!sharedCloudSeaMat) sharedCloudSeaMat = createFluffyCloudSeaMaterial();
    if (!sharedCloudPuffTex)
        sharedCloudPuffTex = createBlurredCloudPuffTexture();

    mireaClusterCloudsGroup = new THREE.Group();
    mireaClusterCloudsGroup.visible = activeTab === "mirea";
    scene.add(mireaClusterCloudsGroup);

    for (let i = 0; i < dreamClusters.length; i++) {
        const c = dreamClusters[i];
        // 全体的に大きめにしつつ、サイズにしっかりバラつきを持たせる
        const scaleMult = 1.15 + Math.random() * 1.2;
        const yOffset = 3.2 + scaleMult * 0.9;
        const cloudMesh = createFloatingCloudPlatform(scaleMult, i + 1);
        cloudMesh.position.set(c.x, c.y - yOffset, c.z);
        cloudMesh.rotation.y = Math.random() * Math.PI * 2;
        mireaClusterCloudsGroup.add(cloudMesh);
        c.cloudMesh = cloudMesh;
        c.cloudYOffset = yOffset;
        c.cloudBobOffset = Math.random() * Math.PI * 2;
    }
}

function createConnectionLinesObject() {
    const maxPairs = 240;
    const positions = new Float32Array(maxPairs * 2 * 3);
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    geometry.setDrawRange(0, 0);

    const material = new THREE.LineBasicMaterial({
        color: 0xe6a8a2,
        transparent: true,
        opacity: 0.42,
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
        const angle = i * 2.39996 + (Math.random() - 0.5) * 0.25;
        let dist;
        let elevation;
        // 最初の4つはモニターの画面内に映りやすい中距離に配置して賑やかさを出す
        if (i < 4) {
            dist = 42 + i * 7.5;
            elevation = (i % 2 === 0 ? 1 : -1) * (4.0 + Math.random() * 8.0);
        } else {
            const t = (i - 4 + 0.5) / (clusterCount - 4);
            dist = 52 + Math.sqrt(t) * (WORLD_MAX_RADIUS - 58);
            elevation = (Math.random() - 0.45) * 54.0;
        }
        dreamClusters.push({
            x: Math.cos(angle) * dist,
            z: Math.sin(angle) * dist,
            y: elevation,
            orbitAngle: angle,
            orbitRadius: dist,
            orbitSpeed:
                (Math.random() > 0.5 ? 1 : -1) * (0.6 / Math.max(dist, 20)),
            cloudMesh: null,
            cloudYOffset: 3.6,
            cloudBobOffset: 0,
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
    // 1つの雲の上に最低3体ずつ常駐させる（14雲 × 3 = 42体）
    const perCluster = 3;
    const totalCount = dreamClusters.length * perCluster;

    for (let i = 0; i < totalCount; i++) {
        const pal = samplePalettes[i % samplePalettes.length];
        const clusterIdx = Math.floor(i / perCluster);
        const cluster = dreamClusters[clusterIdx];

        const localAngle = Math.random() * Math.PI * 2;
        const localDist = 1.6 + Math.random() * 4.5;
        const posX = cluster.x + Math.cos(localAngle) * localDist;
        const posZ = cluster.z + Math.sin(localAngle) * localDist;
        const posY = cluster.y + (Math.random() - 0.25) * 1.6;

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
            isDummy: true,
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
    const localDist = 2.0 + Math.random() * 5.5;
    const posX = cluster.x + Math.cos(localAngle) * localDist;
    const posZ = cluster.z + Math.sin(localAngle) * localDist;
    const posY = cluster.y + (Math.random() - 0.25) * 2.0;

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
        isDummy: false,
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

function spawnCloudFromIslandCastle(
    tintHexColor = 0xff8ec2,
    dreamMeta = null,
    isMine = false,
) {
    // 発光＆波紋リングをトリガー
    islandSpawnKeepTimer = 1.1;
    islandSpawnRippleProgress = 0;

    const palette = dreamMeta
        ? dreamMeta.paletteHex
        : buildFallbackPalette(tintHexColor);
    const { wrapper, bubbleSprite, myRing, youBadge, eyePivots } =
        createColoredCloudInstance(tintHexColor, isMine, palette);

    const islandBaseY = islandGroup ? islandGroup.position.y : 0;
    wrapper.position.set(0.4, islandBaseY + 7.2, 0.2);
    wrapper.scale.setScalar(0.24);
    wrapper.visible = isMine || activeTab === "mirea";
    scene.add(wrapper);

    const targetClusterIdx = isMine
        ? 0
        : Math.floor(Math.random() * dreamClusters.length);
    const targetCluster = dreamClusters[targetClusterIdx];
    const targetPos = new THREE.Vector3(
        targetCluster.x + (Math.random() - 0.5) * 6.0,
        targetCluster.y,
        targetCluster.z + (Math.random() - 0.5) * 6.0,
    );

    const avatarObj = {
        mesh: wrapper,
        bubbleSprite,
        myRing,
        youBadge,
        eyePivots,
        dreamMeta,
        isMine,
        isDummy: false,
        state: "ISLAND_ASCEND",
        emergeProgress: 0,
        startScale: 0.24,
        targetScale: 1.0,
        targetPos,
        clusterIndex: targetClusterIdx,
        vx: 0,
        vy: 0,
        vz: 0,
        wanderAngle: Math.random() * Math.PI * 2,
        bobOffset: Math.random() * Math.PI * 2,
        blinkOffset: Math.random() * 4.0,
        baseY: targetCluster.y,
        chatTimer: 0,
        chatPartner: null,
    };

    cloudAvatars.push(avatarObj);
    if (isMine) {
        myCloudAvatar = avatarObj;
    }
}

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
    if (mireaClusterCloudsGroup) {
        mireaClusterCloudsGroup.visible = !isYumetTab;
    }
    if (mireaDistantSceneryGroup) {
        mireaDistantSceneryGroup.visible = !isYumetTab;
    }
    if (connectionLinesMesh) {
        connectionLinesMesh.visible = !isYumetTab;
    }
    if (mireaAmbientSparkles) {
        mireaAmbientSparkles.visible = !isYumetTab;
    }
    if (isYumetTab && mireaShootingStarGroup) {
        mireaShootingStarGroup.visible = false;
        mireaShootingStarState.active = false;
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
        controls.maxDistance = 155;
        controls.target.set(0, 1.5, 0);
        camera.position.set(0, 17, 50);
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

    for (let i = 0; i < sharedMistUniforms.length; i++) {
        sharedMistUniforms[i].uTime.value += delta;
    }

    if (innerGridLines) {
        innerGridLines.rotation.y = elapsed * 0.015;
    }
    if (outerGridLines) {
        outerGridLines.rotation.y = -elapsed * 0.01;
    }

    if (activeTab === "mirea" || !isExploreMode) {
        if (mireaAmbientSparkles) {
            mireaAmbientSparkles.rotation.y = elapsed * 0.012;
            mireaAmbientSparkles.material.opacity =
                0.55 + Math.sin(elapsed * 1.4) * 0.25;
        }
        updateMireaShootingStar(delta);

        // 遠景のミニ気球＆ミニ浮島をゆっくり公転・浮遊
        for (let i = 0; i < mireaDistantSceneryItems.length; i++) {
            const item = mireaDistantSceneryItems[i];
            item.orbitAngle += item.orbitSpeed * delta;
            item.mesh.position.x = Math.cos(item.orbitAngle) * item.orbitRadius;
            item.mesh.position.z = Math.sin(item.orbitAngle) * item.orbitRadius;
            item.mesh.position.y =
                item.baseY +
                Math.sin(elapsed * item.bobSpeed + item.phase) * 1.4;
        }
    }

    if (islandGroup) {
        islandGroup.position.y = -1.5 + Math.sin(elapsed * 0.65) * 0.65;
        islandGroup.rotation.y = Math.sin(elapsed * 0.18) * 0.14;
    }

    if (islandSparklePoints) {
        islandSparklePoints.rotation.y = elapsed * 0.25;
        islandSparklePoints.material.size =
            0.52 + islandSpawnGlowProgress * 0.24;
    }

    // 常時ふわっと昇る光の粒を更新
    if (islandRisingMotes && islandRisingMoteData.length > 0) {
        const posArr = islandRisingMotes.geometry.attributes.position.array;
        for (let i = 0; i < islandRisingMoteData.length; i++) {
            const m = islandRisingMoteData[i];
            m.y += m.speed * delta;
            if (m.y > 16.5) {
                m.y = -1.5;
                m.angle = Math.random() * Math.PI * 2;
                m.radius = 2.0 + Math.random() * 8.5;
            }
            const swayAngle =
                m.angle + Math.sin(elapsed * m.swaySpeed + m.phase) * 0.12;
            posArr[i * 3] = Math.cos(swayAngle) * m.radius;
            posArr[i * 3 + 1] = m.y;
            posArr[i * 3 + 2] = Math.sin(swayAngle) * m.radius;
        }
        islandRisingMotes.geometry.attributes.position.needsUpdate = true;
    }

    // 夢生成時の波紋リングを更新
    if (islandSpawnRipple && islandSpawnRippleProgress < 1) {
        islandSpawnRippleProgress += delta * 0.72;
        const p = Math.min(islandSpawnRippleProgress, 1);
        const easeOut = 1 - Math.pow(1 - p, 3);
        islandSpawnRipple.visible = true;
        islandSpawnRipple.scale.setScalar(1.0 + easeOut * 11.5);
        islandSpawnRipple.material.opacity = (1 - p) * 0.78;
        if (p >= 1) {
            islandSpawnRipple.visible = false;
        }
    }

    if (islandBalloonGroup) {
        islandBalloonGroup.position.y = 9.2 + Math.sin(elapsed * 1.1) * 0.9;
        islandBalloonGroup.rotation.z = Math.sin(elapsed * 0.8) * 0.06;
    }

    if (islandMiniCloudIsland) {
        islandMiniCloudIsland.position.y = 1.8 + Math.cos(elapsed * 0.9) * 0.65;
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
            0.06,
        );
    }

    if (islandAuraSprite && islandCastleLight) {
        islandAuraSprite.material.opacity = islandSpawnGlowProgress * 0.65;
        const auraScale =
            14 +
            islandSpawnGlowProgress * 7 +
            Math.sin(elapsed * 2.4) * 1.2 * islandSpawnGlowProgress;
        islandAuraSprite.scale.set(auraScale, auraScale, 1);
        islandCastleLight.intensity = islandSpawnGlowProgress * 1.6;
    }

    // クラスターとその下にある雲の足場を一緒にゆっくり公転させる
    for (const c of dreamClusters) {
        c.orbitAngle += c.orbitSpeed * delta;
        c.x = Math.cos(c.orbitAngle) * c.orbitRadius;
        c.z = Math.sin(c.orbitAngle) * c.orbitRadius;
        if (c.cloudMesh) {
            c.cloudMesh.position.set(
                c.x,
                c.y -
                    (c.cloudYOffset || 3.6) +
                    Math.sin(elapsed * 0.7 + c.cloudBobOffset) * 0.45,
                c.z,
            );
        }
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
        // 展示モニター用：少し引き＋ローアングルから正面±約26°でゆっくり回り込む
        const orbitYaw = Math.sin(elapsed * 0.14) * 0.45;
        const camRadius = 56.0 + Math.sin(elapsed * 0.09) * 3.0;
        const camX = Math.sin(orbitYaw) * camRadius;
        const camZ = Math.cos(orbitYaw) * camRadius;
        const camY = 10.5 + Math.cos(elapsed * 0.18) * 1.8;
        camera.position.set(camX, camY, camZ);
        camera.lookAt(0, 3.2, 0);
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

        if (a.state === "ISLAND_ASCEND") {
            // 全体スピードを少し落として、横移動にたっぷり時間を使う
            a.emergeProgress += delta * 0.15;
            const t = Math.min(a.emergeProgress, 1);

            const islandY = islandGroup ? islandGroup.position.y : -1.5;
            const startPos = new THREE.Vector3(0.4, islandY + 7.2, 0.2);
            const apexPos = new THREE.Vector3(0.4, islandY + 17.0, 0.2);

            if (t < 0.3) {
                // 0.0 〜 0.3：ふんわり上昇して頂点で一度ゆっくり減速
                const subT = t / 0.3;
                const easeSub = subT * subT * (3 - 2 * subT);
                a.mesh.position.lerpVectors(startPos, apexPos, easeSub);
                const s = THREE.MathUtils.lerp(a.startScale, 0.85, easeSub);
                a.mesh.scale.setScalar(s);
                a.mesh.rotation.y += delta * 1.4;
            } else {
                // 0.3 〜 1.0：ゆっくり出発して、ゆっくり目標の雲へ着地
                const subT = (t - 0.3) / 0.7;
                const easeSub = subT * subT * (3 - 2 * subT);
                a.mesh.position.lerpVectors(apexPos, a.targetPos, easeSub);
                a.mesh.position.y += Math.sin(subT * Math.PI) * 3.0;
                const s = THREE.MathUtils.lerp(0.85, a.targetScale, easeSub);
                a.mesh.scale.setScalar(s);
            }

            if (t >= 1) {
                a.state = "FLOATING";
                a.baseY = a.mesh.position.y;
            }
            continue;
        }

        // ダミーは自分の雲から移動しないように固定して、常に各雲の上にユメットが残るようにする
        if (!a.isDummy && Math.random() < 0.001) {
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

        // ダミーは自分の雲から離れすぎないよう引き戻しを強める
        const dxCluster = myCluster.x - a.mesh.position.x;
        const dzCluster = myCluster.z - a.mesh.position.z;
        const distClusterSq = dxCluster * dxCluster + dzCluster * dzCluster;
        const maxDistSq = a.isDummy ? 20.0 : 36.0;
        if (distClusterSq > maxDistSq) {
            const invDist = 1 / Math.sqrt(distClusterSq);
            const pullStrength = a.isDummy ? 0.0075 : 0.0046;
            a.vx += dxCluster * invDist * pullStrength;
            a.vz += dzCluster * invDist * pullStrength;
        }

        a.baseY = THREE.MathUtils.lerp(a.baseY, myCluster.y, 0.015);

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
                    const chatChance = involvesMine ? 0.045 : 0.01;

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
