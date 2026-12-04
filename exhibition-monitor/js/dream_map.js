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
let towerCloudPuffs = [];
let towerOrbitalRings = [];
let towerCoreSpindle = null;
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
    // 地面がない無重力空間なので上下も広く見渡せるように設定
    controls.maxPolarAngle = Math.PI * 0.85;
    controls.minPolarAngle = Math.PI * 0.15;
    controls.minDistance = 16;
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
        camera.position.set(24, 14, 46);
        setupExploreUI();
        startAutoCollectWander();
    } else {
        appEl.classList.add("is-monitor-mode");
        controls.enabled = false;
    }

    setupLights();
    createAnimatedDreamSky();
    createCelestialGridDome();
    createFloatingCloudTower();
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
    const hemiLight = new THREE.HemisphereLight(0xffffff, 0xe8d6ff, 1.5);
    hemiLight.position.set(0, 80, 0);
    scene.add(hemiLight);

    const dirLight = new THREE.DirectionalLight(0xfff5fa, 1.2);
    dirLight.position.set(35, 60, 40);
    scene.add(dirLight);

    const subLight = new THREE.DirectionalLight(0xd8c8ff, 0.85);
    subLight.position.set(-40, -30, -35);
    scene.add(subLight);
}

// ==========================================
//  背景のパステル天球グラデーション
// ==========================================
function createAnimatedDreamSky() {
    skyUniforms = {
        uTime: { value: 0 },
        uColorTop: { value: new THREE.Color(0xe6d6ff) },
        uColorMid: { value: new THREE.Color(0xffd6e8) },
        uColorBottom: { value: new THREE.Color(0xf7f2ff) },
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

    // 1. 内側メイン天球グリッド（淡いローズピンクの経線・緯線）
    const innerGeo = new THREE.SphereGeometry(240, 48, 32);
    const innerWire = new THREE.WireframeGeometry(innerGeo);
    const innerMat = new THREE.LineBasicMaterial({
        color: 0xe89ec0,
        transparent: true,
        opacity: 0.26,
    });
    innerGridSphere = new THREE.LineSegments(innerWire, innerMat);
    gridDomeGroup.add(innerGridSphere);

    // 2. 外側サブ天球グリッド（淡いラベンダーの大きな座標網）
    const outerGeo = new THREE.SphereGeometry(295, 24, 16);
    const outerWire = new THREE.WireframeGeometry(outerGeo);
    const outerMat = new THREE.LineBasicMaterial({
        color: 0xc2a8f0,
        transparent: true,
        opacity: 0.22,
    });
    outerGridSphere = new THREE.LineSegments(outerWire, outerMat);
    outerGridSphere.rotation.z = 0.28;
    gridDomeGroup.add(outerGridSphere);

    // 3. 赤道＆斜め観測軌道バンド（空間の水平感覚と奥行きを強調）
    const bandConfigs = [
        { radius: 225, color: 0xe58eb5, opacity: 0.38, rx: Math.PI / 2, rz: 0 },
        {
            radius: 225,
            color: 0xb99ef0,
            opacity: 0.28,
            rx: Math.PI / 2.4,
            rz: 0.35,
        },
        {
            radius: 225,
            color: 0xf4a4c6,
            opacity: 0.24,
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

    // 4. 天頂（真上）と天底（真下）の極座標リング（無重力浮遊感の基準点）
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

    // 5. ドーム内壁に浮かぶ極小の座標光点（星屑のようなデータノード）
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
//  中心に浮かぶ「雲の観測塔（Floating Cloud Sanctuary）」
// ==========================================
function createFloatingCloudTower() {
    towerGroup = new THREE.Group();
    scene.add(towerGroup);

    towerCloudPuffs = [];
    towerOrbitalRings = [];

    // 1. 塔の芯：上下対称に尖る光の紡錘コア（無重力シンボルの核）
    const coreMat = new THREE.ShaderMaterial({
        uniforms: {
            uTime: { value: 0 },
            uColorTop: { value: new THREE.Color(0xffffff) },
            uColorMid: { value: new THREE.Color(0xff9ec8) },
            uColorBottom: { value: new THREE.Color(0xc9a6ff) },
        },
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
      uniform vec3 uColorTop;
      uniform vec3 uColorMid;
      uniform vec3 uColorBottom;
      varying vec3 vLocalPos;
      varying vec3 vNormal;
      varying vec3 vViewDir;

      void main() {
        float h = clamp((vLocalPos.y + 18.0) / 38.0, 0.0, 1.0);
        float pulse = sin(vLocalPos.y * 0.45 - uTime * 2.2) * 0.12;
        vec3 col = mix(uColorBottom, uColorMid, smoothstep(0.0, 0.5, h + pulse));
        col = mix(col, uColorTop, smoothstep(0.45, 1.0, h + pulse));

        float ndotv = clamp(abs(dot(normalize(vNormal), normalize(vViewDir))), 0.0, 1.0);
        float glow = pow(ndotv, 1.4);
        gl_FragColor = vec4(col, glow * 0.88);
      }
    `,
    });
    sharedMistUniforms.push(coreMat.uniforms);

    // 上部と下部の紡錘クリスタルコア
    const upperSpindle = new THREE.Mesh(
        new THREE.ConeGeometry(3.4, 24, 32, 1, true),
        coreMat,
    );
    upperSpindle.position.y = 10.5;

    const lowerSpindle = new THREE.Mesh(
        new THREE.ConeGeometry(3.4, 15, 32, 1, true),
        coreMat,
    );
    lowerSpindle.rotation.x = Math.PI;
    lowerSpindle.position.y = -9.0;

    towerCoreSpindle = new THREE.Group();
    towerCoreSpindle.add(upperSpindle, lowerSpindle);
    towerGroup.add(towerCoreSpindle);

    // 2. 雲の積層ボディ（すりガラス膜＋内部3色モヤ発光で構築された螺旋雲タワー）
    const cloudMatOuter = createOuterFrostedMembraneMaterial(
        new THREE.Color(0xffb6d9),
        true,
    );
    const cloudMatInner = createInnerMistBlobMaterial([
        0xff96c5, 0xc9a6ff, 0xfff0c2,
    ]);

    const puffGeo = new THREE.SphereGeometry(1, 24, 24);
    const totalPuffs = 88;

    for (let i = 0; i < totalPuffs; i++) {
        const t = i / (totalPuffs - 1); // 0(下端) -> 1(頂上)
        // 上下両端が細くすぼみ、中腹〜下部にボリュームがある優雅な雲のシルエット
        const y = -13.5 + t * 33.5;
        const envelope = Math.sin(Math.pow(t, 0.82) * Math.PI);
        const spiralAngle = t * Math.PI * 7.5 + (i % 3) * ((Math.PI * 2) / 3);
        const radialDist = 1.2 + envelope * 4.6 + (Math.random() - 0.5) * 0.9;
        const puffRadius = 1.25 + envelope * 2.35 + Math.random() * 0.65;

        const px = Math.cos(spiralAngle) * radialDist;
        const pz = Math.sin(spiralAngle) * radialDist;

        const puffWrapper = new THREE.Group();
        puffWrapper.position.set(px, y, pz);

        // 内側の発光モヤ球
        const innerSphere = new THREE.Mesh(puffGeo, cloudMatInner);
        innerSphere.scale.setScalar(puffRadius * 0.78);
        innerSphere.renderOrder = 1;

        // 外側のすりガラス雲膜
        const outerSphere = new THREE.Mesh(puffGeo, cloudMatOuter);
        outerSphere.scale.setScalar(puffRadius);
        outerSphere.renderOrder = 2;

        puffWrapper.add(innerSphere, outerSphere);
        towerGroup.add(puffWrapper);

        towerCloudPuffs.push({
            mesh: puffWrapper,
            basePos: new THREE.Vector3(px, y, pz),
            baseScale: 1.0,
            phase: Math.random() * Math.PI * 2,
            speed: 0.8 + Math.random() * 0.7,
        });
    }

    // 頂上の王冠となる純白の親雲クラスター（マザークラウド）
    const crownOffsets = [
        { x: 0, y: 21.2, z: 0, r: 2.3 },
        { x: -1.4, y: 20.5, z: 0.6, r: 1.65 },
        { x: 1.4, y: 20.5, z: -0.5, r: 1.65 },
        { x: 0.3, y: 20.4, z: -1.3, r: 1.55 },
        { x: -0.4, y: 20.4, z: 1.3, r: 1.55 },
    ];
    for (const c of crownOffsets) {
        const crownGroup = new THREE.Group();
        crownGroup.position.set(c.x, c.y, c.z);
        const inner = new THREE.Mesh(puffGeo, cloudMatInner);
        inner.scale.setScalar(c.r * 0.82);
        const outer = new THREE.Mesh(puffGeo, cloudMatOuter);
        outer.scale.setScalar(c.r);
        crownGroup.add(inner, outer);
        towerGroup.add(crownGroup);
    }

    // 3. 雲の塔を取り巻く多軸の観測リング（天球儀フレーム＆浮遊オービット）
    const ringSpecs = [
        {
            radius: 8.8,
            tube: 0.08,
            color: 0xffffff,
            rx: Math.PI / 2.2,
            ry: 0.2,
            speedY: 0.25,
            speedZ: 0.1,
        },
        {
            radius: 10.6,
            tube: 0.06,
            color: 0xf4a4c6,
            rx: Math.PI / 3.1,
            ry: -0.4,
            speedY: -0.18,
            speedZ: 0.14,
        },
        {
            radius: 12.4,
            tube: 0.05,
            color: 0xc9a6ff,
            rx: -Math.PI / 2.7,
            ry: 0.5,
            speedY: 0.15,
            speedZ: -0.12,
        },
        {
            radius: 6.2,
            tube: 0.07,
            color: 0xffffff,
            rx: Math.PI / 2,
            ry: 0,
            speedY: 0.35,
            speedZ: 0,
            yOffset: 17.5,
        },
        {
            radius: 5.4,
            tube: 0.06,
            color: 0xf4a4c6,
            rx: Math.PI / 2,
            ry: 0,
            speedY: -0.3,
            speedZ: 0,
            yOffset: -11.5,
        },
    ];

    for (const spec of ringSpecs) {
        const ringMat = new THREE.MeshStandardMaterial({
            color: spec.color,
            emissive: spec.color,
            emissiveIntensity: 0.45,
            roughness: 0.2,
            metalness: 0.3,
            transparent: true,
            opacity: 0.85,
        });
        const ringMesh = new THREE.Mesh(
            new THREE.TorusGeometry(spec.radius, spec.tube, 16, 120),
            ringMat,
        );
        ringMesh.rotation.x = spec.rx;
        ringMesh.rotation.y = spec.ry;
        ringMesh.position.y = spec.yOffset || 2.0;
        towerGroup.add(ringMesh);

        towerOrbitalRings.push({
            mesh: ringMesh,
            speedY: spec.speedY,
            speedZ: spec.speedZ,
        });
    }

    // 4. 雲の中から開く「夢の出発ポータル扉」（新規スキャン時に雲アバターが飛び出す）
    const roseGoldMat = new THREE.MeshStandardMaterial({
        color: 0xf4a4c6,
        emissive: 0xffb8d9,
        emissiveIntensity: 0.45,
        roughness: 0.2,
        metalness: 0.4,
    });

    const gateZ = 5.4;
    const gateY = 2.0;

    const gateFrame = new THREE.Mesh(
        new THREE.BoxGeometry(4.2, 5.4, 0.9),
        roseGoldMat,
    );
    gateFrame.position.set(0, gateY, gateZ);
    towerGroup.add(gateFrame);

    const portalInner = new THREE.Mesh(
        new THREE.PlaneGeometry(3.2, 4.6),
        new THREE.MeshBasicMaterial({ color: 0xffffff }),
    );
    portalInner.position.set(0, gateY, gateZ + 0.48);
    towerGroup.add(portalInner);

    doorLight = new THREE.PointLight(0xffb6d9, 0, 22);
    doorLight.position.set(0, gateY, gateZ + 1.6);
    towerGroup.add(doorLight);

    const doorGeo = new THREE.BoxGeometry(1.62, 4.6, 0.22);
    const doorMat = new THREE.MeshStandardMaterial({
        color: 0xfff5fa,
        emissive: 0xffd2e6,
        emissiveIntensity: 0.3,
        roughness: 0.18,
    });

    leftDoor = new THREE.Mesh(doorGeo, doorMat);
    leftDoor.position.set(-0.81, gateY, gateZ + 0.6);
    towerGroup.add(leftDoor);

    rightDoor = new THREE.Mesh(doorGeo, doorMat);
    rightDoor.position.set(0.81, gateY, gateZ + 0.6);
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
//  強くぼかした「モヤ（霧）グラデーション」内部シェーダー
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
//  外側の「やや不透明なすりガラスの膜」シェーダー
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

// ==========================================
//  無重力空間の3D立体軌道クラスター（上下の高度幅も拡張）
// ==========================================
function initDreamClusters() {
    dreamClusters = [];
    const clusterCount = 18;
    for (let i = 0; i < clusterCount; i++) {
        const angle = i * 2.39996 + (Math.random() - 0.5) * 0.3;
        const t = (i + 0.5) / clusterCount;
        const dist = 24 + Math.sqrt(t) * (WORLD_MAX_RADIUS - 32);
        // 地面がないため、塔の上下にも立体的に雲群が漂うように高さを分散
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
    wrapper.position.set(0, 2.0, 5.2);
    wrapper.scale.setScalar(0.18);
    scene.add(wrapper);

    const targetClusterIdx = isMine
        ? 0
        : Math.floor(Math.random() * dreamClusters.length);
    const spreadAngle = (Math.random() - 0.5) * Math.PI * 0.85;
    const targetDist = 20 + Math.random() * 18;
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

    // 天球グリッドドームのゆるやかな自転
    if (innerGridSphere) {
        innerGridSphere.rotation.y = elapsed * 0.018;
    }
    if (outerGridSphere) {
        outerGridSphere.rotation.y = -elapsed * 0.012;
    }

    // 雲の塔全体の無重力浮遊＆雲パーツの呼吸アニメーション
    if (towerGroup) {
        towerGroup.position.y = Math.sin(elapsed * 0.85) * 0.75;
    }

    if (towerCoreSpindle) {
        towerCoreSpindle.rotation.y = elapsed * 0.35;
    }

    for (let i = 0; i < towerCloudPuffs.length; i++) {
        const p = towerCloudPuffs[i];
        const breath = 1.0 + Math.sin(elapsed * p.speed + p.phase) * 0.06;
        p.mesh.scale.setScalar(p.baseScale * breath);
        p.mesh.position.y =
            p.basePos.y + Math.sin(elapsed * 1.1 + p.phase) * 0.18;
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
        leftDoor.position.x = -0.81 - doorOpenProgress * 1.35;
        rightDoor.position.x = 0.81 + doorOpenProgress * 1.35;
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
            Math.sin(elapsed * 0.2) * 3.8,
            6.5 + Math.cos(elapsed * 0.26) * 1.2,
            38.0,
        );
        camera.lookAt(0, 3.0, 0);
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

            const startPos = new THREE.Vector3(0, 2.0, 5.2);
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
        if (distTower < 15.5) {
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
