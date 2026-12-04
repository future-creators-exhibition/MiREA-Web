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
let gridDomeGroup, innerGridSphere, outerGridSphere;
let towerGroup, leftDoor, rightDoor, doorLight;
let towerCloudClusters = [];
let towerOrbitalRings = [];
let towerPileusVeils = [];
let towerLightningLights = [];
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
    scene.fog = new THREE.FogExp2(0xfff2f8, 0.0028);

    camera = new THREE.PerspectiveCamera(
        55,
        window.innerWidth / window.innerHeight,
        0.1,
        800,
    );

    renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
    renderer.setSize(window.innerWidth, window.innerHeight);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.08;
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
    controls.minDistance = 18;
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
        camera.position.set(26, 14, 52);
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
        limit(80),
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
        uColorMid: { value: new THREE.Color(0xffd4e7) },
        uColorBottom: { value: new THREE.Color(0xf6f0ff) },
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
//  地面なし・360度グリッドドーム（天球座標空間）
// ==========================================
function createCelestialGridDome() {
    gridDomeGroup = new THREE.Group();
    scene.add(gridDomeGroup);

    const innerGeo = new THREE.SphereGeometry(240, 48, 32);
    const innerWire = new THREE.WireframeGeometry(innerGeo);
    const innerMat = new THREE.LineBasicMaterial({
        color: 0xe89ec0,
        transparent: true,
        opacity: 0.25,
    });
    innerGridSphere = new THREE.LineSegments(innerWire, innerMat);
    gridDomeGroup.add(innerGridSphere);

    const outerGeo = new THREE.SphereGeometry(295, 24, 16);
    const outerWire = new THREE.WireframeGeometry(outerGeo);
    const outerMat = new THREE.LineBasicMaterial({
        color: 0xc2a8f0,
        transparent: true,
        opacity: 0.2,
    });
    outerGridSphere = new THREE.LineSegments(outerWire, outerMat);
    outerGridSphere.rotation.z = 0.28;
    gridDomeGroup.add(outerGridSphere);

    const bandConfigs = [
        { radius: 225, color: 0xe58eb5, opacity: 0.36, rx: Math.PI / 2, rz: 0 },
        {
            radius: 225,
            color: 0xb99ef0,
            opacity: 0.26,
            rx: Math.PI / 2.4,
            rz: 0.35,
        },
        {
            radius: 225,
            color: 0xf4a4c6,
            opacity: 0.22,
            rx: Math.PI / 1.7,
            rz: -0.35,
        },
    ];
    for (const b of bandConfigs) {
        const ringGeo = new THREE.RingGeometry(
            b.radius - 0.35,
            b.radius + 0.35,
            144,
        );
        const ringMat = new THREE.MeshBasicMaterial({
            color: b.color,
            side: THREE.DoubleSide,
            transparent: true,
            opacity: b.opacity,
        });
        const ring = new THREE.Mesh(ringGeo, ringMat);
        ring.rotation.x = b.rx;
        ring.rotation.z = b.rz;
        gridDomeGroup.add(ring);
    }

    const polarYPositions = [215, -215];
    for (const py of polarYPositions) {
        [18, 36, 58].forEach((r, idx) => {
            const pGeo = new THREE.RingGeometry(r - 0.25, r + 0.25, 96);
            const pMat = new THREE.MeshBasicMaterial({
                color: idx === 0 ? 0xffffff : 0xe58eb5,
                side: THREE.DoubleSide,
                transparent: true,
                opacity: 0.42 - idx * 0.1,
            });
            const pRing = new THREE.Mesh(pGeo, pMat);
            pRing.rotation.x = Math.PI / 2;
            pRing.position.y = py;
            gridDomeGroup.add(pRing);
        });
    }

    const nodeCount = 260;
    const nodePositions = new Float32Array(nodeCount * 3);
    for (let i = 0; i < nodeCount; i++) {
        const u = Math.random();
        const v = Math.random();
        const theta = u * 2.0 * Math.PI;
        const phi = Math.acos(2.0 * v - 1.0);
        const r = 238;
        nodePositions[i * 3] = r * Math.sin(phi) * Math.cos(theta);
        nodePositions[i * 3 + 1] = r * Math.cos(phi);
        nodePositions[i * 3 + 2] = r * Math.sin(phi) * Math.sin(theta);
    }
    const nodeGeo = new THREE.BufferGeometry();
    nodeGeo.setAttribute(
        "position",
        new THREE.BufferAttribute(nodePositions, 3),
    );
    const nodeMat = new THREE.PointsMaterial({
        color: 0xffffff,
        size: 1.8,
        transparent: true,
        opacity: 0.75,
    });
    gridDomeGroup.add(new THREE.Points(nodeGeo, nodeMat));
}

// ==========================================
//  積乱雲専用シェーダー（陰影コントラスト ＋ 遠雷インナーグロー）
// ==========================================
function createCumulonimbusShaderMaterial() {
    cumulonimbusUniforms = {
        uTime: { value: 0 },
        uSunDir: { value: new THREE.Vector3(0.45, 0.82, 0.35).normalize() },
        uTopColor: { value: new THREE.Color(0xffffff) }, // 頂上・光が当たる面（純白）
        uMidColor: { value: new THREE.Color(0xffe6f2) }, // 中間面（淡いミルキーピンク）
        uShadowColor: { value: new THREE.Color(0xcab8eb) }, // 谷間・雲底の影（ペールラベンダー）
        uGlowColor: { value: new THREE.Color(0xff94c6) }, // 内部で光る遠雷パルス（ローズピンク）
        uFlashIntensity: { value: 0.0 },
        uFlashCenter: { value: new THREE.Vector3(0, 6, 0) },
    };

    return new THREE.ShaderMaterial({
        uniforms: cumulonimbusUniforms,
        transparent: true,
        depthWrite: true,
        vertexShader: `
      uniform float uTime;
      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;
      varying vec3 vLocalPos;
      varying vec3 vViewDir;

      void main() {
        vLocalPos = position;
        // 雲の表面がわずかにうねるプロシージャル変位
        float boil = sin(position.x * 2.8 + uTime * 0.9) * 0.045
                   + cos(position.y * 3.1 - uTime * 0.7) * 0.045
                   + sin(position.z * 2.6 + uTime * 0.8) * 0.045;
        vec3 displaced = position + normal * boil;

        vec4 worldPos = modelMatrix * vec4(displaced, 1.0);
        vWorldPos = worldPos.xyz;
        vWorldNormal = normalize(mat3(modelMatrix) * normal);
        vViewDir = normalize(cameraPosition - worldPos.xyz);
        gl_Position = projectionMatrix * viewMatrix * worldPos;
      }
    `,
        fragmentShader: `
      uniform float uTime;
      uniform vec3 uSunDir;
      uniform vec3 uTopColor;
      uniform vec3 uMidColor;
      uniform vec3 uShadowColor;
      uniform vec3 uGlowColor;
      uniform float uFlashIntensity;
      uniform vec3 uFlashCenter;

      varying vec3 vWorldNormal;
      varying vec3 vWorldPos;
      varying vec3 vLocalPos;
      varying vec3 vViewDir;

      void main() {
        vec3 n = normalize(vWorldNormal);
        vec3 v = normalize(vViewDir);

        // 1. 太陽光と高さによる積乱雲特有の立体陰影
        float sunDot = dot(n, uSunDir) * 0.5 + 0.5;
        float heightFactor = clamp((vWorldPos.y + 12.0) / 34.0, 0.0, 1.0);
        float lightMix = clamp(sunDot * 0.68 + heightFactor * 0.32, 0.0, 1.0);

        vec3 baseCol = mix(uShadowColor, uMidColor, smoothstep(0.15, 0.62, lightMix));
        baseCol = mix(baseCol, uTopColor, smoothstep(0.55, 0.95, lightMix));

        // 2. 雲の輪郭の柔らかいエッジ透過（ポリゴン感を消す）
        float ndotv = clamp(abs(dot(n, v)), 0.0, 1.0);
        float rimSoft = pow(1.0 - ndotv, 1.8);
        baseCol = mix(baseCol, vec3(1.0, 0.96, 0.99), rimSoft * 0.55);

        // 3. 雲の奥から透ける夢の雷光（遠雷インナーグロー）
        float distToFlash = distance(vWorldPos, uFlashCenter);
        float flashFalloff = exp(-distToFlash * 0.14) * uFlashIntensity;
        // 雲の厚みが薄い縁や谷間ほど内部の光が透けやすい表現
        float scatter = (0.35 + 0.65 * (1.0 - ndotv));
        baseCol += uGlowColor * flashFalloff * scatter * 1.35;

        // 縁のアルファを少しだけ落として空気と馴染ませる
        float alpha = smoothstep(0.05, 0.42, ndotv) * 0.96;
        gl_FragColor = vec4(baseCol, alpha);
      }
    `,
    });
}

// ==========================================
//  中心に浮かぶ「積乱雲の観測塔（Cumulonimbus Sanctuary）」
// ==========================================
function createCumulonimbusTower() {
    towerGroup = new THREE.Group();
    scene.add(towerGroup);

    towerCloudClusters = [];
    towerOrbitalRings = [];
    towerPileusVeils = [];
    towerLightningLights = [];

    const cumuloMat = createCumulonimbusShaderMaterial();
    const sphereGeo = new THREE.SphereGeometry(1, 28, 24);

    // --------------------------------------------------
    // 1. 積乱雲の階層別クラスター生成（かなとこ雲シルエット）
    // --------------------------------------------------
    // 各層（Y座標・広がり半径・親クラスター数・球の基本サイズ・縦扁平率）
    const cloudTiers = [
        // 雲底（平らで重厚なベース層）
        { y: -11.5, ringR: 6.2, count: 9, puffR: 3.1, scaleY: 0.62 },
        { y: -9.8, ringR: 8.4, count: 12, puffR: 3.4, scaleY: 0.68 },
        { y: -7.5, ringR: 7.2, count: 10, puffR: 3.2, scaleY: 0.78 },
        // 下部〜中腹の上昇気流カリフラワー塊
        { y: -4.2, ringR: 5.8, count: 9, puffR: 3.0, scaleY: 0.88 },
        { y: -0.5, ringR: 5.0, count: 8, puffR: 2.8, scaleY: 0.92 },
        { y: 3.5, ringR: 4.4, count: 8, puffR: 2.6, scaleY: 0.95 },
        // 中腹のくびれ（上昇気流のネック）
        { y: 7.5, ringR: 3.6, count: 7, puffR: 2.4, scaleY: 0.95 },
        { y: 11.2, ringR: 4.5, count: 8, puffR: 2.6, scaleY: 0.88 },
        // 頂上「かなとこ雲（Anvil Cloud）」の劇的な水平拡大
        { y: 14.8, ringR: 7.5, count: 11, puffR: 3.0, scaleY: 0.65 },
        { y: 17.5, ringR: 11.2, count: 14, puffR: 3.3, scaleY: 0.52 },
        { y: 19.4, ringR: 13.8, count: 16, puffR: 2.8, scaleY: 0.45 },
        // 頂上中央のオーバーシューティング・トップ（突き抜ける白い雲頂）
        { y: 21.2, ringR: 3.2, count: 6, puffR: 2.5, scaleY: 0.82 },
        { y: 23.2, ringR: 1.2, count: 3, puffR: 2.1, scaleY: 0.88 },
    ];

    // 決定論的擬似乱数（毎回美しいシルエットを保つ）
    let seed = 42;
    const nextRand = () => {
        seed = (seed * 1664525 + 1013904223) % 4294967296;
        return seed / 4294967296;
    };

    for (let tIdx = 0; tIdx < cloudTiers.length; tIdx++) {
        const tier = cloudTiers[tIdx];
        for (let c = 0; c < tier.count; c++) {
            const baseAngle =
                (c / tier.count) * Math.PI * 2 +
                tIdx * 0.47 +
                (nextRand() - 0.5) * 0.35;
            const rOffset = tier.ringR * (0.72 + nextRand() * 0.48);
            const cx = Math.cos(baseAngle) * rOffset;
            const cz = Math.sin(baseAngle) * rOffset;
            const cy = tier.y + (nextRand() - 0.5) * 1.4;

            // 親クラスターグループ（1つのモクモク塊）
            const clusterGroup = new THREE.Group();
            clusterGroup.position.set(cx, cy, cz);

            // 親球（メインの塊）
            const mainR = tier.puffR * (0.85 + nextRand() * 0.35);
            const mainMesh = new THREE.Mesh(sphereGeo, cumuloMat);
            mainMesh.scale.set(mainR, mainR * tier.scaleY, mainR);
            clusterGroup.add(mainMesh);

            // 子球・孫球を3〜4個くっつけて「カリフラワー状の凹凸」を作る
            const subCount = 3 + Math.floor(nextRand() * 2);
            for (let s = 0; s < subCount; s++) {
                const subAngle =
                    (s / subCount) * Math.PI * 2 + nextRand() * 1.2;
                const subElev = (nextRand() - 0.3) * 0.8;
                const subDist = mainR * (0.52 + nextRand() * 0.25);
                const subR = mainR * (0.52 + nextRand() * 0.28);

                const subMesh = new THREE.Mesh(sphereGeo, cumuloMat);
                subMesh.position.set(
                    Math.cos(subAngle) * subDist,
                    subElev * mainR * tier.scaleY,
                    Math.sin(subAngle) * subDist,
                );
                subMesh.scale.set(subR, subR * tier.scaleY, subR);
                clusterGroup.add(subMesh);
            }

            towerGroup.add(clusterGroup);
            towerCloudClusters.push({
                mesh: clusterGroup,
                basePos: new THREE.Vector3(cx, cy, cz),
                phase: nextRand() * Math.PI * 2,
                speed: 0.45 + nextRand() * 0.45,
            });
        }
    }

    // --------------------------------------------------
    // 2. 頂上を覆う薄いベール「頭巾雲（パイルス雲 / Pileus）」
    // --------------------------------------------------
    const pileusMat = new THREE.ShaderMaterial({
        uniforms: {
            uTime: { value: 0 },
            uColor: { value: new THREE.Color(0xffffff) },
            uTint: { value: new THREE.Color(0xffd6eb) },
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
        float alpha = edgeFade * (0.28 + 0.35 * (1.0 - ndotv));
        gl_FragColor = vec4(col, alpha);
      }
    `,
    });
    sharedMistUniforms.push(pileusMat.uniforms);

    const pileusConfigs = [
        { topR: 6.5, botR: 15.5, h: 3.4, y: 21.8, speed: 0.12 },
        { topR: 4.2, botR: 11.5, h: 2.6, y: 24.0, speed: -0.16 },
    ];
    for (const p of pileusConfigs) {
        const capGeo = new THREE.CylinderGeometry(
            p.topR,
            p.botR,
            p.h,
            64,
            1,
            true,
        );
        const capMesh = new THREE.Mesh(capGeo, pileusMat);
        capMesh.position.y = p.y;
        towerGroup.add(capMesh);
        towerPileusVeils.push({ mesh: capMesh, speed: p.speed, baseY: p.y });
    }

    // --------------------------------------------------
    // 3. 積乱雲を貫く「垂直観測レーザー軸」＆「観測リング」
    //    （自然の雲 × デジタル情報空間の対比ディテール）
    // --------------------------------------------------
    const axisMat = new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.72,
    });
    const centralAxis = new THREE.Mesh(
        new THREE.CylinderGeometry(0.11, 0.11, 56, 16),
        axisMat,
    );
    centralAxis.position.y = 5.0;
    towerGroup.add(centralAxis);

    // 上下の先端マーカー（光のダイヤ）
    const markerMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    const topDiamond = new THREE.Mesh(
        new THREE.OctahedronGeometry(0.95, 0),
        markerMat,
    );
    topDiamond.position.y = 33.5;
    const botDiamond = new THREE.Mesh(
        new THREE.OctahedronGeometry(0.95, 0),
        markerMat,
    );
    botDiamond.position.y = -23.5;
    towerGroup.add(topDiamond, botDiamond);

    // かなとこ雲の周囲と中腹を取り巻く極細の観測軌道リング
    const ringSpecs = [
        {
            radius: 17.5,
            tube: 0.07,
            color: 0xffffff,
            rx: Math.PI / 2,
            ry: 0,
            speedY: 0.18,
            speedZ: 0,
            yOffset: 18.2,
        },
        {
            radius: 14.5,
            tube: 0.05,
            color: 0xf4a4c6,
            rx: Math.PI / 2.25,
            ry: 0.25,
            speedY: -0.14,
            speedZ: 0.08,
            yOffset: 6.0,
        },
        {
            radius: 13.0,
            tube: 0.05,
            color: 0xc9a6ff,
            rx: -Math.PI / 2.35,
            ry: -0.3,
            speedY: 0.12,
            speedZ: -0.07,
            yOffset: 2.0,
        },
        {
            radius: 10.5,
            tube: 0.06,
            color: 0xffffff,
            rx: Math.PI / 2,
            ry: 0,
            speedY: -0.22,
            speedZ: 0,
            yOffset: -11.8,
        },
    ];
    for (const spec of ringSpecs) {
        const ringMat = new THREE.MeshStandardMaterial({
            color: spec.color,
            emissive: spec.color,
            emissiveIntensity: 0.5,
            roughness: 0.2,
            metalness: 0.3,
            transparent: true,
            opacity: 0.85,
        });
        const ringMesh = new THREE.Mesh(
            new THREE.TorusGeometry(spec.radius, spec.tube, 16, 144),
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

    // --------------------------------------------------
    // 4. 雲のアーチに包まれた「夢の出発ポータル扉」
    // --------------------------------------------------
    const roseGoldMat = new THREE.MeshStandardMaterial({
        color: 0xf4a4c6,
        emissive: 0xffb8d9,
        emissiveIntensity: 0.5,
        roughness: 0.2,
        metalness: 0.4,
    });

    const gateZ = 7.6;
    const gateY = -1.5;

    // 扉の周囲を縁取る濃密な小雲アーチ（扉が雲の中から現れたように見せる）
    const archPuffs = [
        { x: -2.4, y: gateY - 1.5, z: gateZ - 0.3, r: 1.5 },
        { x: 2.4, y: gateY - 1.5, z: gateZ - 0.3, r: 1.5 },
        { x: -2.5, y: gateY + 0.8, z: gateZ - 0.4, r: 1.4 },
        { x: 2.5, y: gateY + 0.8, z: gateZ - 0.4, r: 1.4 },
        { x: -1.6, y: gateY + 2.8, z: gateZ - 0.3, r: 1.45 },
        { x: 1.6, y: gateY + 2.8, z: gateZ - 0.3, r: 1.45 },
        { x: 0.0, y: gateY + 3.2, z: gateZ - 0.4, r: 1.6 },
        { x: 0.0, y: gateY - 2.9, z: gateZ - 0.2, r: 1.8 },
    ];
    for (const ap of archPuffs) {
        const m = new THREE.Mesh(sphereGeo, cumuloMat);
        m.position.set(ap.x, ap.y, ap.z);
        m.scale.setScalar(ap.r);
        towerGroup.add(m);
    }

    const gateFrame = new THREE.Mesh(
        new THREE.BoxGeometry(4.0, 5.2, 0.85),
        roseGoldMat,
    );
    gateFrame.position.set(0, gateY, gateZ);
    towerGroup.add(gateFrame);

    const portalInner = new THREE.Mesh(
        new THREE.PlaneGeometry(3.0, 4.4),
        new THREE.MeshBasicMaterial({ color: 0xffffff }),
    );
    portalInner.position.set(0, gateY, gateZ + 0.45);
    towerGroup.add(portalInner);

    doorLight = new THREE.PointLight(0xffb6d9, 0, 24);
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
    leftDoor.position.set(-0.76, gateY, gateZ + 0.56);
    towerGroup.add(leftDoor);

    rightDoor = new THREE.Mesh(doorGeo, doorMat);
    rightDoor.position.set(0.76, gateY, gateZ + 0.56);
    towerGroup.add(rightDoor);
}

function createConnectionLinesObject() {
    const maxPairs = 300;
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
            new THREE.SphereGeometry(p.r, 24, 24),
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
        const eyeGeo = new THREE.CapsuleGeometry(0.12, 0.46, 8, 16);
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
        const ringGeo = new THREE.RingGeometry(2.35, 2.8, 48);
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
    canvas.width = 64;
    canvas.height = 64;
    const ctx = canvas.getContext("2d");
    const r = Math.round(threeColor.r * 255);
    const g = Math.round(threeColor.g * 255);
    const b = Math.round(threeColor.b * 255);
    const grad = ctx.createRadialGradient(32, 32, 2, 32, 32, 30);
    grad.addColorStop(0, `rgba(${r}, ${g}, ${b}, 0.4)`);
    grad.addColorStop(0.5, `rgba(${r}, ${g}, ${b}, 0.14)`);
    grad.addColorStop(1, `rgba(${r}, ${g}, ${b}, 0)`);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 64, 64);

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
    canvas.width = 96;
    canvas.height = 96;
    const ctx = canvas.getContext("2d");

    ctx.fillStyle = "rgba(255, 255, 255, 0.94)";
    ctx.beginPath();
    ctx.arc(48, 44, 30, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = "rgba(235, 130, 175, 0.85)";
    ctx.lineWidth = 4;
    ctx.stroke();

    ctx.fillStyle = "rgba(255, 255, 255, 0.94)";
    ctx.beginPath();
    ctx.moveTo(42, 72);
    ctx.lineTo(48, 82);
    ctx.lineTo(54, 72);
    ctx.fill();

    ctx.fillStyle = "#d96b98";
    ctx.font = "bold 34px sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(symbol, 48, 45);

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
    const clusterCount = 18;
    for (let i = 0; i < clusterCount; i++) {
        const angle = i * 2.39996 + (Math.random() - 0.5) * 0.3;
        const t = (i + 0.5) / clusterCount;
        const dist = 28 + Math.sqrt(t) * (WORLD_MAX_RADIUS - 34);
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
    const initialCount = 48;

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
    wrapper.position.set(0, -1.5, 7.6);
    wrapper.scale.setScalar(0.18);
    scene.add(wrapper);

    const targetClusterIdx = isMine
        ? 0
        : Math.floor(Math.random() * dreamClusters.length);
    const spreadAngle = (Math.random() - 0.5) * Math.PI * 0.85;
    const targetDist = 24 + Math.random() * 18;
    const targetHeight = -1.5 + (Math.random() - 0.35) * 10.0;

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

    // 積乱雲シェーダーのうねり＆内部からの遠雷インナーグロー更新
    if (cumulonimbusUniforms) {
        cumulonimbusUniforms.uTime.value = elapsed;

        // 約5.5秒周期で雲の深部がふわっと内側から発光する遠雷パルス
        const cycle = (elapsed * 0.55) % 3.2;
        let flash = 0.0;
        if (cycle < 0.45) {
            flash = Math.sin((cycle / 0.45) * Math.PI) * 0.95;
        } else if (cycle > 0.65 && cycle < 0.95) {
            flash = Math.sin(((cycle - 0.65) / 0.3) * Math.PI) * 0.55;
        }
        cumulonimbusUniforms.uFlashIntensity.value = flash;

        // 発光中心が雲の内部をゆっくり移動
        cumulonimbusUniforms.uFlashCenter.value.set(
            Math.sin(elapsed * 0.7) * 3.5,
            4.0 + Math.cos(elapsed * 0.5) * 9.0,
            Math.cos(elapsed * 0.6) * 3.5,
        );
    }

    // 天球グリッドドームのゆるやかな自転
    if (innerGridSphere) {
        innerGridSphere.rotation.y = elapsed * 0.018;
    }
    if (outerGridSphere) {
        outerGridSphere.rotation.y = -elapsed * 0.012;
    }

    // 積乱雲タワー全体の無重力浮遊＆クラスターのゆっくりした対流モクモク運動
    if (towerGroup) {
        towerGroup.position.y = Math.sin(elapsed * 0.75) * 0.8;
    }

    for (let i = 0; i < towerCloudClusters.length; i++) {
        const c = towerCloudClusters[i];
        const breath = 1.0 + Math.sin(elapsed * c.speed + c.phase) * 0.04;
        c.mesh.scale.setScalar(breath);
        c.mesh.position.y =
            c.basePos.y + Math.sin(elapsed * 0.85 + c.phase) * 0.16;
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
            Math.sin(elapsed * 0.18) * 4.8,
            7.5 + Math.cos(elapsed * 0.24) * 1.5,
            46.0,
        );
        camera.lookAt(0, 4.5, 0);
    }

    renderer.render(scene, camera);
}

function updateCloudAvatars(delta, elapsed) {
    const linePositions =
        connectionLinesMesh.geometry.attributes.position.array;
    let lineVertexCount = 0;

    for (let i = 0; i < cloudAvatars.length; i++) {
        const a = cloudAvatars[i];

        if (a.state === "EMERGING") {
            a.emergeProgress += delta * 0.55;
            const t = Math.min(a.emergeProgress, 1);
            const ease = 1 - Math.pow(1 - t, 3);

            const startPos = new THREE.Vector3(0, -1.5, 7.6);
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

            if (lineVertexCount < 580) {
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
        const distCluster = Math.hypot(dxCluster, dzCluster) || 1;
        if (distCluster > 7.5) {
            a.vx += (dxCluster / distCluster) * 0.0042;
            a.vz += (dzCluster / distCluster) * 0.0042;
        }

        a.baseY = THREE.MathUtils.lerp(a.baseY, myCluster.y, 0.01);

        const distTower = Math.hypot(a.mesh.position.x, a.mesh.position.z) || 1;
        if (distTower < 20.0) {
            a.vx += (a.mesh.position.x / distTower) * 0.009;
            a.vz += (a.mesh.position.z / distTower) * 0.009;
        } else if (distTower > WORLD_MAX_RADIUS) {
            a.vx -= (a.mesh.position.x / distTower) * 0.012;
            a.vz -= (a.mesh.position.z / distTower) * 0.012;
        }

        for (let j = i + 1; j < cloudAvatars.length; j++) {
            const b = cloudAvatars[j];
            if (b.state !== "FLOATING") continue;

            const dx = b.mesh.position.x - a.mesh.position.x;
            const dy = b.mesh.position.y - a.mesh.position.y;
            const dz = b.mesh.position.z - a.mesh.position.z;
            const d = Math.hypot(dx, dy, dz) || 1;

            if (d < 6.5) {
                const push = (6.5 - d) * 0.0028;
                a.vx -= (dx / d) * push;
                a.vz -= (dz / d) * push;
                b.vx += (dx / d) * push;
                b.vz += (dz / d) * push;
            }

            const involvesMine = a.isMine || b.isMine;
            const chatChance = involvesMine ? 0.045 : 0.008;

            if (
                d < 9.5 &&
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

        a.vx *= 0.94;
        a.vz *= 0.94;
        a.mesh.position.x += a.vx;
        a.mesh.position.z += a.vz;
        a.mesh.position.y =
            a.baseY + Math.sin(elapsed * 1.8 + a.bobOffset) * 0.35;

        if (Math.hypot(a.vx, a.vz) > 0.002) {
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
