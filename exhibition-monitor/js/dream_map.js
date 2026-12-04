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
let towerOrbitalRings = [];
let towerPileusVeils = [];
let cumulonimbusUniforms = null;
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
    scene.fog = new THREE.FogExp2(0xfff2f8, 0.002);

    camera = new THREE.PerspectiveCamera(
        52,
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
    controls.target.set(0, 4.0, 0);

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
        camera.position.set(28, 14, 56);
        setupExploreUI();
        startAutoCollectWander();
    } else {
        appEl.classList.add("is-monitor-mode");
        controls.enabled = false;
    }

    setupLights();
    createAnimatedDreamSky();
    createCelestialGridDome();
    createCumulonimbusTower();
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
//  背景のパステル天球グラデーション
// ==========================================
function createAnimatedDreamSky() {
    skyUniforms = {
        uTime: { value: 0 },
        uColorTop: { value: new THREE.Color(0xe4d4ff) },
        uColorMid: { value: new THREE.Color(0xffd6e8) },
        uColorBottom: { value: new THREE.Color(0xf7f2ff) },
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
        float wave1 = sin(dir.x * 3.2 + uTime * 0.3) * cos(dir.z * 3.2 - uTime * 0.22);
        float wave2 = sin((dir.x + dir.z) * 4.5 - uTime * 0.35) * 0.5;
        float swirl = (wave1 + wave2) * 0.12;
        float mixFactor = clamp(h + swirl, 0.0, 1.0);
        vec3 col = mix(uColorBottom, uColorMid, smoothstep(0.0, 0.5, mixFactor));
        col = mix(col, uColorTop, smoothstep(0.48, 1.0, mixFactor));
        gl_FragColor = vec4(col, 1.0);
      }
    `,
    });

    scene.add(new THREE.Mesh(skyGeo, skyMat));
}

// ==========================================
//  クリーンな緯度・経度のみの「極細黒グリッド天球」＋「交点ランダム黒ドット」
// ==========================================
function createLatitudeLongitudeGrid(radius, latSegments, lonSegments) {
    const linePositions = [];
    const intersections = [];

    // 緯線（横のリング）と交点座標の収集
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

    // 経線（縦のアーチ）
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

    // 1. 内側メイン天球グリッド（斜め線なしの純粋な四角格子・極細黒線）
    const innerGrid = createLatitudeLongitudeGrid(215, 22, 44);
    const innerMat = new THREE.LineBasicMaterial({
        color: blackLineColor,
        transparent: true,
        opacity: 0.16,
    });
    innerGridLines = new THREE.LineSegments(innerGrid.lineGeo, innerMat);
    gridDomeGroup.add(innerGridLines);

    // 内側グリッドの交点からランダムに選んだ位置に小さな黒い丸ドットを配置
    const randomDotPositions = [];
    const totalIntersections = innerGrid.intersections.length / 3;
    for (let i = 0; i < totalIntersections; i++) {
        // 約28%の交点にランダムで小さな黒丸を配置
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
    const intersectionDots = new THREE.Points(dotGeo, dotMat);
    innerGridLines.add(intersectionDots);

    // 2. 外側サブ天球グリッド（少し傾いた極細の黒線ドーム）
    const outerGrid = createLatitudeLongitudeGrid(275, 14, 28);
    const outerMat = new THREE.LineBasicMaterial({
        color: blackLineColor,
        transparent: true,
        opacity: 0.1,
    });
    outerGridLines = new THREE.LineSegments(outerGrid.lineGeo, outerMat);
    outerGridLines.rotation.z = 0.24;
    gridDomeGroup.add(outerGridLines);

    // 3. 赤道＆軌道ライン（細い黒線）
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
//  滑らかな有機的ノイズ（パーツ感のない自然な雲のうねり用）
// ==========================================
function hash3(x, y, z) {
    const h = Math.sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453123;
    return h - Math.floor(h);
}

function noise3D(x, y, z) {
    const ix = Math.floor(x);
    const iy = Math.floor(y);
    const iz = Math.floor(z);
    const fx = x - ix;
    const fy = y - iy;
    const fz = z - iz;

    // 5次エルミート補間で法線のカクつき・パーツ感を完全に消す
    const ux = fx * fx * fx * (fx * (fx * 6.0 - 15.0) + 10.0);
    const uy = fy * fy * fy * (fy * (fy * 6.0 - 15.0) + 10.0);
    const uz = fz * fz * fz * (fz * (fz * 6.0 - 15.0) + 10.0);

    const n000 = hash3(ix, iy, iz);
    const n100 = hash3(ix + 1, iy, iz);
    const n010 = hash3(ix, iy + 1, iz);
    const n110 = hash3(ix + 1, iy + 1, iz);
    const n001 = hash3(ix, iy, iz + 1);
    const n101 = hash3(ix + 1, iy, iz + 1);
    const n011 = hash3(ix, iy + 1, iz + 1);
    const n111 = hash3(ix + 1, iy + 1, iz + 1);

    const nx00 = n000 + (n100 - n000) * ux;
    const nx10 = n010 + (n110 - n010) * ux;
    const nx01 = n001 + (n101 - n001) * ux;
    const nx11 = n011 + (n111 - n011) * ux;

    const nxy0 = nx00 + (nx10 - nx00) * uy;
    const nxy1 = nx01 + (nx11 - nx01) * uy;

    return nxy0 + (nxy1 - nxy0) * uz;
}

// 大きなうねり中心の自然な雲FBM（細かいブツブツを抑えて雄大に）
function smoothCloudFbm(x, y, z) {
    let value = 0.0;
    let amp = 0.62;
    let freq = 1.0;
    for (let i = 0; i < 3; i++) {
        const n = noise3D(x * freq, y * freq, z * freq);
        // 尖った谷間を作らず滑らかに膨らませる
        const puff = Math.sin(n * Math.PI * 0.85);
        value += puff * amp;
        freq *= 1.85;
        amp *= 0.42;
    }
    return value;
}

// ==========================================
//  自然な大気散乱を持つ「積乱雲シェーダー」
// ==========================================
function createSolidCumulonimbusMaterial() {
    cumulonimbusUniforms = {
        uSunDir: { value: new THREE.Vector3(0.55, 0.78, 0.42).normalize() },
        uHighlightColor: { value: new THREE.Color(0xffffff) },
        uMidColor: { value: new THREE.Color(0xfff0f7) },
        uShadowColor: { value: new THREE.Color(0xd8c8f0) },
        uDeepCrevice: { value: new THREE.Color(0xc2b0e3) },
        uGlowColor: { value: new THREE.Color(0xff96ca) },
        uFlashIntensity: { value: 0.0 },
        uFlashCenter: { value: new THREE.Vector3(0, 6, 0) },
    };

    return new THREE.ShaderMaterial({
        uniforms: cumulonimbusUniforms,
        transparent: false,
        depthWrite: true,
        vertexShader: `
      attribute float aCrevice;
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;
      varying vec3 vViewDir;
      varying float vCrevice;

      void main() {
        vCrevice = aCrevice;
        vec4 worldPos = modelMatrix * vec4(position, 1.0);
        vWorldPos = worldPos.xyz;
        vWorldNormal = normalize(mat3(modelMatrix) * normal);
        vViewDir = normalize(cameraPosition - worldPos.xyz);
        gl_Position = projectionMatrix * viewMatrix * worldPos;
      }
    `,
        fragmentShader: `
      uniform vec3 uSunDir;
      uniform vec3 uHighlightColor;
      uniform vec3 uMidColor;
      uniform vec3 uShadowColor;
      uniform vec3 uDeepCrevice;
      uniform vec3 uGlowColor;
      uniform float uFlashIntensity;
      uniform vec3 uFlashCenter;

      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;
      varying vec3 vViewDir;
      varying float vCrevice;

      void main() {
        vec3 n = normalize(vWorldNormal);
        vec3 v = normalize(vViewDir);

        // 柔らかいハーフランバート陰影（パーツの境目を強調しすぎない）
        float ndotl = dot(n, uSunDir) * 0.5 + 0.5;
        float heightShade = clamp((vWorldPos.y + 13.0) / 34.0, 0.0, 1.0);
        float shade = clamp(ndotl * 0.58 + heightShade * 0.27 + vCrevice * 0.18, 0.0, 1.0);

        vec3 col = mix(uDeepCrevice, uShadowColor, smoothstep(0.05, 0.38, shade));
        col = mix(col, uMidColor, smoothstep(0.32, 0.68, shade));
        col = mix(col, uHighlightColor, smoothstep(0.60, 0.90, shade));

        // 輪郭の大気散乱（エッジがふんわり白く溶け込むことで自然な雲の質感に）
        float ndotv = clamp(abs(dot(n, v)), 0.0, 1.0);
        float airScatter = pow(1.0 - ndotv, 2.2);
        col = mix(col, vec3(1.0, 0.98, 0.99), airScatter * 0.52);

        // 遠雷インナーグロー
        float distToFlash = distance(vWorldPos, uFlashCenter);
        float flashFalloff = exp(-distToFlash * 0.13) * uFlashIntensity;
        col += uGlowColor * flashFalloff * 0.85;

        gl_FragColor = vec4(col, 1.0);
      }
    `,
    });
}

// ==========================================
//  軽量かつ自然な「積乱雲の観測塔」ジオメトリ
// ==========================================
function buildSculptedCumulonimbusGeometry() {
    // 72x64分割（見た目の滑らかさを保ちつつ頂点数を約1/3に軽量化）
    const geo = new THREE.SphereGeometry(1, 72, 64);
    const posAttr = geo.attributes.position;
    const count = posAttr.count;
    const creviceArray = new Float32Array(count);

    const v = new THREE.Vector3();

    for (let i = 0; i < count; i++) {
        v.fromBufferAttribute(posAttr, i);
        const ny = v.y;
        const t = (ny + 1.0) * 0.5;

        // かなとこ雲（Anvil Cloud）の王道シルエット
        let radiusProfile = 1.0;
        if (t < 0.14) {
            radiusProfile = 4.8 + (t / 0.14) * 5.0;
        } else if (t < 0.36) {
            const localT = (t - 0.14) / 0.22;
            radiusProfile = 9.8 - Math.sin(localT * Math.PI * 0.5) * 3.5;
        } else if (t < 0.66) {
            const localT = (t - 0.36) / 0.3;
            radiusProfile = 6.3 - Math.sin(localT * Math.PI) * 1.1;
        } else if (t < 0.88) {
            const localT = (t - 0.66) / 0.22;
            radiusProfile = 6.3 + Math.pow(localT, 0.78) * 9.5;
        } else {
            const localT = (t - 0.88) / 0.12;
            radiusProfile = 15.8 * Math.cos(localT * Math.PI * 0.48);
        }

        let yPos = -12.0 + Math.pow(t, 0.92) * 33.5;
        if (t < 0.08) {
            yPos = -12.0 + (t / 0.08) * 0.7;
        }

        const horizLen = Math.hypot(v.x, v.z) || 1e-5;
        const dirX = v.x / horizLen;
        const dirZ = v.z / horizLen;

        // 低周波の大きなうねり（お団子パーツ感をなくし、雄大な入道雲の塊に）
        const macroScale = 0.15;
        const macroCloud = smoothCloudFbm(
            dirX * radiusProfile * macroScale + 2.4,
            yPos * macroScale * 1.1 + 5.7,
            dirZ * radiusProfile * macroScale + 1.3,
        );

        // ごく控えめな中周波の柔らかさ
        const softDetail = smoothCloudFbm(
            dirX * radiusProfile * 0.34 + 9.1,
            yPos * 0.36 + 3.2,
            dirZ * radiusProfile * 0.34 + 6.8,
        );

        const combined = macroCloud * 0.82 + softDetail * 0.18;
        creviceArray[i] = combined;

        const displacement = (combined - 0.48) * 3.4;
        const finalR = Math.max(0.2, radiusProfile + displacement);

        posAttr.setXYZ(
            i,
            dirX * finalR,
            yPos + (combined - 0.5) * 1.2,
            dirZ * finalR,
        );
    }

    geo.setAttribute("aCrevice", new THREE.BufferAttribute(creviceArray, 1));
    geo.computeVertexNormals();
    return geo;
}

function createCumulonimbusTower() {
    towerGroup = new THREE.Group();
    scene.add(towerGroup);

    towerOrbitalRings = [];
    towerPileusVeils = [];

    const cumuloGeo = buildSculptedCumulonimbusGeometry();
    const cumuloMat = createSolidCumulonimbusMaterial();
    const cumuloMesh = new THREE.Mesh(cumuloGeo, cumuloMat);
    towerGroup.add(cumuloMesh);

    // 頂上を覆う薄いベール「頭巾雲（パイルス雲）」
    const pileusMat = new THREE.ShaderMaterial({
        uniforms: {
            uTime: { value: 0 },
            uColor: { value: new THREE.Color(0xffffff) },
            uTint: { value: new THREE.Color(0xffd8ec) },
        },
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        vertexShader: `
      varying vec2 vUv;
      varying vec3 vNormal;
      varying vec3 vViewDir;
      void main() {
        vUv = uv;
        vec4 worldPos = modelMatrix * vec4(position, 1.0);
        vNormal = normalize(mat3(modelMatrix) * normal);
        vViewDir = normalize(cameraPosition - worldPos.xyz);
        gl_Position = projectionMatrix * viewMatrix * worldPos;
      }
    `,
        fragmentShader: `
      uniform float uTime;
      uniform vec3 uColor;
      uniform vec3 uTint;
      varying vec2 vUv;
      varying vec3 vNormal;
      varying vec3 vViewDir;

      void main() {
        float edgeFade = smoothstep(0.0, 0.35, vUv.y) * smoothstep(1.0, 0.55, vUv.y);
        float wave = sin(vUv.x * 18.84 + uTime * 1.2) * 0.5 + 0.5;
        vec3 col = mix(uTint, uColor, wave * 0.65 + 0.35);
        float ndotv = clamp(abs(dot(normalize(vNormal), normalize(vViewDir))), 0.0, 1.0);
        float alpha = edgeFade * (0.24 + 0.3 * (1.0 - ndotv));
        gl_FragColor = vec4(col, alpha);
      }
    `,
    });
    sharedMistUniforms.push(pileusMat.uniforms);

    const pileusConfigs = [
        { topR: 7.5, botR: 18.2, h: 3.2, y: 21.8, speed: 0.12 },
        { topR: 4.5, botR: 13.2, h: 2.5, y: 24.2, speed: -0.16 },
    ];
    for (const p of pileusConfigs) {
        const capGeo = new THREE.CylinderGeometry(
            p.topR,
            p.botR,
            p.h,
            48,
            1,
            true,
        );
        const capMesh = new THREE.Mesh(capGeo, pileusMat);
        capMesh.position.y = p.y;
        towerGroup.add(capMesh);
        towerPileusVeils.push({ mesh: capMesh, speed: p.speed, baseY: p.y });
    }

    // 垂直観測レーザー軸
    const axisMat = new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.85,
    });
    const centralAxis = new THREE.Mesh(
        new THREE.CylinderGeometry(0.11, 0.11, 60, 12),
        axisMat,
    );
    centralAxis.position.y = 5.0;
    towerGroup.add(centralAxis);

    const markerMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    const topDiamond = new THREE.Mesh(
        new THREE.OctahedronGeometry(1.05, 0),
        markerMat,
    );
    topDiamond.position.y = 35.5;
    const botDiamond = new THREE.Mesh(
        new THREE.OctahedronGeometry(1.05, 0),
        markerMat,
    );
    botDiamond.position.y = -25.5;
    towerGroup.add(topDiamond, botDiamond);

    // 観測軌道リング
    const ringSpecs = [
        {
            radius: 20.2,
            tube: 0.07,
            color: 0xffffff,
            rx: Math.PI / 2,
            ry: 0,
            speedY: 0.18,
            speedZ: 0,
            yOffset: 17.5,
        },
        {
            radius: 15.2,
            tube: 0.055,
            color: 0xf4a4c6,
            rx: Math.PI / 2.25,
            ry: 0.25,
            speedY: -0.14,
            speedZ: 0.08,
            yOffset: 5.5,
        },
        {
            radius: 13.8,
            tube: 0.055,
            color: 0xc9a6ff,
            rx: -Math.PI / 2.35,
            ry: -0.3,
            speedY: 0.12,
            speedZ: -0.07,
            yOffset: 1.5,
        },
        {
            radius: 11.8,
            tube: 0.065,
            color: 0xffffff,
            rx: Math.PI / 2,
            ry: 0,
            speedY: -0.22,
            speedZ: 0,
            yOffset: -12.2,
        },
    ];
    for (const spec of ringSpecs) {
        const ringMat = new THREE.MeshStandardMaterial({
            color: spec.color,
            emissive: spec.color,
            emissiveIntensity: 0.55,
            roughness: 0.2,
            metalness: 0.3,
            transparent: true,
            opacity: 0.88,
        });
        const ringMesh = new THREE.Mesh(
            new THREE.TorusGeometry(spec.radius, spec.tube, 12, 96),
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

    // 夢の出発ポータル扉
    const roseGoldMat = new THREE.MeshStandardMaterial({
        color: 0xf4a4c6,
        emissive: 0xffb8d9,
        emissiveIntensity: 0.55,
        roughness: 0.2,
        metalness: 0.4,
    });

    const gateZ = 7.2;
    const gateY = -2.0;

    const gateFrame = new THREE.Mesh(
        new THREE.BoxGeometry(4.0, 5.2, 0.9),
        roseGoldMat,
    );
    gateFrame.position.set(0, gateY, gateZ);
    towerGroup.add(gateFrame);

    const portalInner = new THREE.Mesh(
        new THREE.PlaneGeometry(3.0, 4.4),
        new THREE.MeshBasicMaterial({ color: 0xffffff }),
    );
    portalInner.position.set(0, gateY, gateZ + 0.48);
    towerGroup.add(portalInner);

    doorLight = new THREE.PointLight(0xffb6d9, 0, 22);
    doorLight.position.set(0, gateY, gateZ + 1.8);
    towerGroup.add(doorLight);

    const doorGeo = new THREE.BoxGeometry(1.52, 4.4, 0.22);
    const doorMat = new THREE.MeshStandardMaterial({
        color: 0xfff5fa,
        emissive: 0xffd2e6,
        emissiveIntensity: 0.35,
        roughness: 0.18,
    });

    leftDoor = new THREE.Mesh(doorGeo, doorMat);
    leftDoor.position.set(-0.76, gateY, gateZ + 0.58);
    towerGroup.add(leftDoor);

    rightDoor = new THREE.Mesh(doorGeo, doorMat);
    rightDoor.position.set(0.76, gateY, gateZ + 0.58);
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
    // 軽快に動く34体に最適化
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
    wrapper.position.set(0, -2.0, 7.2);
    wrapper.scale.setScalar(0.18);
    scene.add(wrapper);

    const targetClusterIdx = isMine
        ? 0
        : Math.floor(Math.random() * dreamClusters.length);
    const spreadAngle = (Math.random() - 0.5) * Math.PI * 0.85;
    const targetDist = 25 + Math.random() * 18;
    const targetHeight = -2.0 + (Math.random() - 0.35) * 10.0;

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

    if (cumulonimbusUniforms) {
        const cycle = (elapsed * 0.55) % 3.2;
        let flash = 0.0;
        if (cycle < 0.45) {
            flash = Math.sin((cycle / 0.45) * Math.PI) * 0.9;
        } else if (cycle > 0.65 && cycle < 0.95) {
            flash = Math.sin(((cycle - 0.65) / 0.3) * Math.PI) * 0.5;
        }
        cumulonimbusUniforms.uFlashIntensity.value = flash;

        cumulonimbusUniforms.uFlashCenter.value.set(
            Math.sin(elapsed * 0.7) * 4.5,
            4.5 + Math.cos(elapsed * 0.5) * 9.5,
            Math.cos(elapsed * 0.6) * 4.5,
        );
    }

    if (innerGridLines) {
        innerGridLines.rotation.y = elapsed * 0.015;
    }
    if (outerGridLines) {
        outerGridLines.rotation.y = -elapsed * 0.01;
    }

    if (towerGroup) {
        towerGroup.position.y = Math.sin(elapsed * 0.75) * 0.85;
    }

    for (let i = 0; i < towerPileusVeils.length; i++) {
        const v = towerPileusVeils[i];
        v.mesh.rotation.y += v.speed * delta;
        v.mesh.position.y = v.baseY + Math.sin(elapsed * 1.1 + i) * 0.22;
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
        leftDoor.position.x = -0.76 - doorOpenProgress * 1.3;
        rightDoor.position.x = 0.76 + doorOpenProgress * 1.3;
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
            Math.sin(elapsed * 0.18) * 5.2,
            7.5 + Math.cos(elapsed * 0.24) * 1.6,
            52.0,
        );
        camera.lookAt(0, 4.5, 0);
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

            const startPos = new THREE.Vector3(0, -2.0, 7.2);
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
