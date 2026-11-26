import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";

// Firebase SDK (CDN)
import { initializeApp } from "https://www.gstatic.com/firebasejs/10.12.2/firebase-app.js";
import {
    getAuth,
    signInAnonymously,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js";
import {
    getFirestore,
    collection,
    addDoc,
    onSnapshot,
    query,
    orderBy,
    limit,
    serverTimestamp,
} from "https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js";

// ==========================================
//  Firebase 初期化（MiREA プロジェクト設定）
// ==========================================
const firebaseConfig = {
    apiKey: "AIzaSyAlzKMyCT32E_5_JZZI4kHnCut1Qj4I26k",
    authDomain: "mirea-a9dff.firebaseapp.com",
    projectId: "mirea-a9dff",
    storageBucket: "mirea-a9dff.firebasestorage.app",
    messagingSenderId: "387641490559",
    appId: "1:387641490559:web:ab02928bc9afcb958b134a",
    measurementId: "G-WBB27P30W8",
};

const firebaseApp = initializeApp(firebaseConfig);
const auth = getAuth(firebaseApp);
const db = getFirestore(firebaseApp);

// ==========================================
//  設定定数
// ==========================================
const CLOUD_MODEL_PATH = "assets/models/cloud.glb";
const CLOUD_BASE_SIZE = 0.75;
const WORLD_MAX_RADIUS = 135;

const urlParams = new URLSearchParams(window.location.search);
let isMonitorMode = urlParams.get("mode") === "monitor";

// Three.js 基本オブジェクト
let scene, camera, renderer, controls;
let skyUniforms;
let towerGroup, leftDoor, rightDoor, doorLight;
let doorOpenProgress = 0;
let doorKeepOpenTimer = 0;

// 雲アバター＆グループ管理
let baseCloudTemplate = null;
let cloudAvatars = [];
let dreamClusters = [];
let connectionLinesMesh = null;
const clock = new THREE.Clock();

// レイキャスター（雲タップ判定用）
const raycaster = new THREE.Raycaster();
const pointer = new THREE.Vector2();

// ユーザー作成データ保持用
let preparedImageDataUrl = "";
let preparedHexColor = 0xff8ec2;
let preparedColorCss = "#ff8ec2";
const knownDocIds = new Set();
let isInitialSnapshotLoaded = false;

const CHAT_SYMBOLS = ["♡", "♪", "✦", "✧", "☁"];

// ==========================================
//  初期化
// ==========================================
async function init() {
    const container = document.getElementById("canvas-container");

    scene = new THREE.Scene();
    scene.fog = new THREE.FogExp2(0xfff0f7, 0.0052);

    camera = new THREE.PerspectiveCamera(
        55,
        window.innerWidth / window.innerHeight,
        0.1,
        500,
    );

    renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
    renderer.setSize(window.innerWidth, window.innerHeight);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.08;
    container.appendChild(renderer.domElement);

    controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.06;
    controls.maxPolarAngle = Math.PI * 0.48;
    controls.minDistance = 6;
    controls.maxDistance = 155;
    controls.target.set(0, 5, 0);

    setupLights();
    createAnimatedDreamSky();
    createOzGridGround();
    createDreamTower();
    createConnectionLinesObject();

    await loadCloudModel();

    initDreamClusters();
    spawnInitialClouds();

    applyCameraMode(isMonitorMode);
    setupUIEvents();
    setupSwipeGesture();
    setupCanvasTapDetection();

    // Firebase匿名認証 ➔ Firestoreリアルタイム同期開始
    await initFirebaseSync();

    window.addEventListener("resize", onWindowResize);
    renderer.setAnimationLoop(animate);
}

// ==========================================
//  Firebase 認証＆リアルタイム同期
// ==========================================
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

                if (!isInitialSnapshotLoaded) {
                    // 初回ロード時はすでに漂っている雲として配置
                    spawnExistingUserCloud({
                        id: docId,
                        colorHex: hexColor,
                        colorCss: data.colorCss || "#ff8ec2",
                        imageUrl: data.imageUrl || "",
                        note: data.note || "誰かの視えない夢の断片",
                    });
                } else {
                    // リアルタイムに新規投稿された場合は、塔の扉を開いて出現させる！
                    spawnCloudFromTowerDoor(hexColor, {
                        id: docId,
                        colorHex: hexColor,
                        colorCss: data.colorCss || "#ff8ec2",
                        imageUrl: data.imageUrl || "",
                        note: data.note || "生まれたばかりの夢の断片",
                    });
                }
            }
        });
        isInitialSnapshotLoaded = true;
    });
}

// ==========================================
//  ライティング・空・地面・塔
// ==========================================
function setupLights() {
    const hemiLight = new THREE.HemisphereLight(0xffffff, 0xffd6e8, 1.35);
    hemiLight.position.set(0, 50, 0);
    scene.add(hemiLight);

    const dirLight = new THREE.DirectionalLight(0xfff5fa, 1.05);
    dirLight.position.set(25, 45, 30);
    scene.add(dirLight);

    const subLight = new THREE.DirectionalLight(0xe2d4ff, 0.65);
    subLight.position.set(-30, 20, -25);
    scene.add(subLight);
}

function createAnimatedDreamSky() {
    skyUniforms = {
        uTime: { value: 0 },
        uColorTop: { value: new THREE.Color(0xe6d6ff) },
        uColorMid: { value: new THREE.Color(0xffd2e6) },
        uColorBottom: { value: new THREE.Color(0xfff7fb) },
    };

    const skyGeo = new THREE.SphereGeometry(280, 32, 32);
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
        float h = clamp(dir.y * 0.85 + 0.15, 0.0, 1.0);
        float wave1 = sin(dir.x * 3.5 + uTime * 0.35) * cos(dir.z * 3.5 - uTime * 0.25);
        float wave2 = sin((dir.x + dir.z) * 5.0 - uTime * 0.4) * 0.5;
        float swirl = (wave1 + wave2) * 0.14;
        float mixFactor = clamp(h + swirl, 0.0, 1.0);
        vec3 col = mix(uColorBottom, uColorMid, smoothstep(0.0, 0.52, mixFactor));
        col = mix(col, uColorTop, smoothstep(0.45, 1.0, mixFactor));
        gl_FragColor = vec4(col, 1.0);
      }
    `,
    });

    scene.add(new THREE.Mesh(skyGeo, skyMat));
}

function createOzGridGround() {
    const planeGeo = new THREE.CircleGeometry(280, 64);
    const planeMat = new THREE.MeshStandardMaterial({
        color: 0xfff8fc,
        roughness: 0.4,
        metalness: 0.05,
    });
    const plane = new THREE.Mesh(planeGeo, planeMat);
    plane.rotation.x = -Math.PI / 2;
    plane.position.y = -0.02;
    scene.add(plane);

    const gridMain = new THREE.GridHelper(320, 80, 0xe89ec0, 0xf2c8dc);
    gridMain.material.transparent = true;
    gridMain.material.opacity = 0.55;
    scene.add(gridMain);

    const ringRadii = [12, 28, 50, 78, 110, 140];
    ringRadii.forEach((radius, idx) => {
        const ringGeo = new THREE.RingGeometry(
            radius - 0.14,
            radius + 0.14,
            112,
        );
        const ringMat = new THREE.MeshBasicMaterial({
            color: idx % 2 === 0 ? 0xe58eb5 : 0xc6aef0,
            side: THREE.DoubleSide,
            transparent: true,
            opacity: 0.42,
        });
        const ring = new THREE.Mesh(ringGeo, ringMat);
        ring.rotation.x = -Math.PI / 2;
        ring.position.y = 0.01;
        scene.add(ring);
    });
}

function createDreamTower() {
    towerGroup = new THREE.Group();
    scene.add(towerGroup);

    const whiteMarbleMat = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        roughness: 0.25,
        metalness: 0.1,
    });

    const roseGoldMat = new THREE.MeshStandardMaterial({
        color: 0xf4a4c6,
        emissive: 0xf4a4c6,
        emissiveIntensity: 0.25,
        roughness: 0.2,
        metalness: 0.5,
    });

    const base1 = new THREE.Mesh(
        new THREE.CylinderGeometry(7.2, 8.2, 0.6, 32),
        whiteMarbleMat,
    );
    base1.position.y = 0.3;
    towerGroup.add(base1);

    const base2 = new THREE.Mesh(
        new THREE.CylinderGeometry(5.6, 6.2, 0.6, 32),
        roseGoldMat,
    );
    base2.position.y = 0.9;
    towerGroup.add(base2);

    const pillar = new THREE.Mesh(
        new THREE.CylinderGeometry(3.2, 4.6, 18, 24),
        whiteMarbleMat,
    );
    pillar.position.y = 10.2;
    towerGroup.add(pillar);

    for (let i = 0; i < 3; i++) {
        const torus = new THREE.Mesh(
            new THREE.TorusGeometry(4.2 - i * 0.5, 0.12, 16, 64),
            roseGoldMat,
        );
        torus.rotation.x = Math.PI / 2;
        torus.position.y = 15 + i * 2.2;
        towerGroup.add(torus);
    }

    const spire = new THREE.Mesh(
        new THREE.OctahedronGeometry(2.2, 0),
        new THREE.MeshStandardMaterial({
            color: 0xffffff,
            emissive: 0xffb8d9,
            emissiveIntensity: 0.7,
            roughness: 0.1,
        }),
    );
    spire.position.y = 22.5;
    spire.name = "towerSpire";
    towerGroup.add(spire);

    const gateZ = 4.3;
    const gateFrame = new THREE.Mesh(
        new THREE.BoxGeometry(4.2, 5.4, 1.2),
        roseGoldMat,
    );
    gateFrame.position.set(0, 3.8, gateZ);
    towerGroup.add(gateFrame);

    const portalInner = new THREE.Mesh(
        new THREE.PlaneGeometry(3.2, 4.6),
        new THREE.MeshBasicMaterial({ color: 0xffffff }),
    );
    portalInner.position.set(0, 3.6, gateZ + 0.55);
    towerGroup.add(portalInner);

    doorLight = new THREE.PointLight(0xffb6d9, 0, 18);
    doorLight.position.set(0, 3.6, gateZ + 1.5);
    towerGroup.add(doorLight);

    const doorGeo = new THREE.BoxGeometry(1.62, 4.6, 0.25);
    const doorMat = new THREE.MeshStandardMaterial({
        color: 0xfff5fa,
        emissive: 0xffd2e6,
        emissiveIntensity: 0.2,
        roughness: 0.2,
    });

    leftDoor = new THREE.Mesh(doorGeo, doorMat);
    leftDoor.position.set(-0.81, 3.6, gateZ + 0.68);
    towerGroup.add(leftDoor);

    rightDoor = new THREE.Mesh(doorGeo, doorMat);
    rightDoor.position.set(0.81, 3.6, gateZ + 0.68);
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

// ==========================================
//  雲のGLBモデル読み込み＆生成
// ==========================================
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
    const mat = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        roughness: 0.85,
    });
    const puffs = [
        { x: 0, y: 0.08, z: 0, r: 0.32 },
        { x: -0.28, y: -0.02, z: 0.04, r: 0.24 },
        { x: 0.28, y: -0.02, z: -0.02, r: 0.24 },
        { x: -0.12, y: -0.04, z: 0.2, r: 0.2 },
        { x: 0.14, y: -0.03, z: -0.18, r: 0.2 },
    ];
    for (const p of puffs) {
        const mesh = new THREE.Mesh(
            new THREE.SphereGeometry(p.r, 16, 16),
            mat.clone(),
        );
        mesh.position.set(p.x, p.y, p.z);
        group.add(mesh);
    }
    return group;
}

function createColoredCloudInstance(tintHexColor, dreamMeta = null) {
    const wrapper = new THREE.Group();
    const cloudModel = baseCloudTemplate.clone();
    const tintColor = new THREE.Color(tintHexColor);

    cloudModel.traverse((child) => {
        if (child.isMesh && child.material) {
            const mat = child.material.clone();
            mat.color = new THREE.Color(0xffffff).lerp(tintColor, 0.45);
            if (mat.emissive) {
                mat.emissive = tintColor;
                mat.emissiveIntensity = 0.38;
            }
            child.material = mat;
        }
        // タップ判定用にユーザーデータを紐付け
        child.userData.dreamMeta = dreamMeta;
    });
    wrapper.add(cloudModel);

    const glowSprite = createSoftGlowSprite(tintColor);
    glowSprite.scale.set(1.6, 1.6, 1);
    wrapper.add(glowSprite);

    const symbol =
        CHAT_SYMBOLS[Math.floor(Math.random() * CHAT_SYMBOLS.length)];
    const bubbleSprite = createChatBubbleSprite(symbol);
    bubbleSprite.position.set(0, 0.78, 0);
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
    grad.addColorStop(0, `rgba(${r}, ${g}, ${b}, 0.55)`);
    grad.addColorStop(0.5, `rgba(${r}, ${g}, ${b}, 0.2)`);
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
//  グループ拠点＆雲配置
// ==========================================
function initDreamClusters() {
    dreamClusters = [];
    const clusterCount = 18;
    for (let i = 0; i < clusterCount; i++) {
        const angle = i * 2.39996 + (Math.random() - 0.5) * 0.3;
        const t = (i + 0.5) / clusterCount;
        const dist = 16 + Math.sqrt(t) * (WORLD_MAX_RADIUS - 22);
        dreamClusters.push({
            x: Math.cos(angle) * dist,
            z: Math.sin(angle) * dist,
            y: 2.8 + Math.random() * 8.5,
            orbitAngle: angle,
            orbitRadius: dist,
            orbitSpeed:
                (Math.random() > 0.5 ? 1 : -1) * (0.6 / Math.max(dist, 15)),
        });
    }
}

function spawnInitialClouds() {
    const sampleColors = [
        0xff8ec2, 0x8cc8ff, 0xc9a6ff, 0xffbe94, 0x94e5c4, 0xffa6d6,
    ];
    const initialCount = 72;

    for (let i = 0; i < initialCount; i++) {
        const col = sampleColors[i % sampleColors.length];
        const clusterIdx = i % dreamClusters.length;
        const cluster = dreamClusters[clusterIdx];

        const localAngle = Math.random() * Math.PI * 2;
        const localDist = 1.5 + Math.random() * 6.0;
        const posX = cluster.x + Math.cos(localAngle) * localDist;
        const posZ = cluster.z + Math.sin(localAngle) * localDist;
        const posY = cluster.y + (Math.random() - 0.5) * 2.8;

        const { wrapper, bubbleSprite } = createColoredCloudInstance(col, null);
        wrapper.position.set(posX, posY, posZ);
        scene.add(wrapper);

        cloudAvatars.push({
            mesh: wrapper,
            bubbleSprite,
            state: "FLOATING",
            emergeProgress: 1,
            clusterIndex: clusterIdx,
            vx: (Math.random() - 0.5) * 0.02,
            vy: 0,
            vz: (Math.random() - 0.5) * 0.02,
            wanderAngle: Math.random() * Math.PI * 2,
            bobOffset: Math.random() * Math.PI * 2,
            baseY: posY,
            chatTimer: 0,
            chatPartner: null,
        });
    }
}

function spawnExistingUserCloud(dreamMeta) {
    const clusterIdx = Math.floor(Math.random() * dreamClusters.length);
    const cluster = dreamClusters[clusterIdx];
    const localAngle = Math.random() * Math.PI * 2;
    const localDist = 1.5 + Math.random() * 5.0;
    const posX = cluster.x + Math.cos(localAngle) * localDist;
    const posZ = cluster.z + Math.sin(localAngle) * localDist;
    const posY = cluster.y + (Math.random() - 0.5) * 2.4;

    const { wrapper, bubbleSprite } = createColoredCloudInstance(
        dreamMeta.colorHex,
        dreamMeta,
    );
    wrapper.position.set(posX, posY, posZ);
    scene.add(wrapper);

    cloudAvatars.push({
        mesh: wrapper,
        bubbleSprite,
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

export function spawnCloudFromTowerDoor(
    tintHexColor = 0xff8ec2,
    dreamMeta = null,
) {
    doorKeepOpenTimer = 3.0;

    const { wrapper, bubbleSprite } = createColoredCloudInstance(
        tintHexColor,
        dreamMeta,
    );
    wrapper.position.set(0, 3.0, 3.4);
    wrapper.scale.setScalar(0.25);
    scene.add(wrapper);

    const targetClusterIdx = Math.floor(Math.random() * dreamClusters.length);
    const spreadAngle = (Math.random() - 0.5) * Math.PI * 0.85;
    const targetDist = 12 + Math.random() * 14;
    const targetHeight = 3.2 + Math.random() * 5.0;

    const targetPos = new THREE.Vector3(
        Math.sin(spreadAngle) * targetDist,
        targetHeight,
        Math.cos(spreadAngle) * targetDist,
    );

    cloudAvatars.push({
        mesh: wrapper,
        bubbleSprite,
        state: "EMERGING",
        emergeProgress: 0,
        startScale: 0.25,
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

// ==========================================
//  画像リサイズ＆メインカラー自動抽出
// ==========================================
function processSelectedPhoto(file) {
    return new Promise((resolve) => {
        const reader = new FileReader();
        reader.onload = (e) => {
            const img = new Image();
            img.onload = () => {
                // 220x220pxの正方形アイコンにリサイズ（Firestore保存用に超軽量化）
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

                // ピクセルから鮮やかな代表色を抽出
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
                    // 暗すぎず白飛びしていない彩度の高い色を優先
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

                // パステル調に少し明るく補正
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

// ==========================================
//  ポケモンGO風スワイプ放流ジェスチャー
// ==========================================
function setupSwipeGesture() {
    const stage = document.getElementById("swipe-stage");
    const orb = document.getElementById("swipe-orb");
    let startY = 0;
    let currentY = 0;
    let isDragging = false;

    const onDown = (clientY) => {
        if (stage.classList.contains("is-disabled")) return;
        isDragging = true;
        startY = clientY;
        currentY = 0;
        orb.style.transition = "none";
    };

    const onMove = (clientY) => {
        if (!isDragging) return;
        currentY = Math.min(0, clientY - startY); // 上方向（マイナス）のみ移動
        const scale = Math.max(0.55, 1 + currentY / 260);
        orb.style.transform = `translateY(${currentY}px) scale(${scale})`;
    };

    const onUp = async () => {
        if (!isDragging) return;
        isDragging = false;

        // 75px以上上にスワイプされたら「放流成功」
        if (currentY < -75 && preparedImageDataUrl) {
            orb.style.transition =
                "transform 0.35s cubic-bezier(0.2, 0.8, 0.2, 1), opacity 0.35s";
            orb.style.transform = "translateY(-220px) scale(0.2)";
            orb.style.opacity = "0";

            await submitDreamToFirebase();

            // 次回開いたとき用にリセット
            setTimeout(() => {
                orb.style.transition = "none";
                orb.style.transform = "translateY(0) scale(1)";
                orb.style.opacity = "1";
            }, 500);
        } else {
            // 距離が足りなければ元の位置へバウンドして戻る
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
    const sendingOverlay = document.getElementById("sending-overlay");
    const createModal = document.getElementById("create-modal");
    const noteInput = document.getElementById("dream-note-input");

    sendingOverlay.classList.add("is-active");

    try {
        await addDoc(collection(db, "dreams"), {
            imageUrl: preparedImageDataUrl,
            colorHex: preparedHexColor,
            colorCss: preparedColorCss,
            note: noteInput.value.trim() || "視えない夢の断片",
            createdAt: serverTimestamp(),
        });
    } catch (err) {
        console.error("Firestore保存エラー:", err);
        // 万が一通信エラーでもローカル演出は動かす
        spawnCloudFromTowerDoor(preparedHexColor, {
            colorHex: preparedHexColor,
            colorCss: preparedColorCss,
            imageUrl: preparedImageDataUrl,
            note: noteInput.value.trim() || "あなたの夢の断片",
        });
    } finally {
        sendingOverlay.classList.remove("is-active");
        createModal.classList.remove("is-open");
        noteInput.value = "";
    }
}

// ==========================================
//  3D空間の雲タップ判定＆ポケット保存
// ==========================================
function setupCanvasTapDetection() {
    const canvas = renderer.domElement;
    let downX = 0,
        downY = 0;

    canvas.addEventListener("pointerdown", (e) => {
        downX = e.clientX;
        downY = e.clientY;
    });

    canvas.addEventListener("pointerup", (e) => {
        // ドラッグ操作（カメラ回転）と区別するため移動量が少ないときだけタップ判定
        if (Math.hypot(e.clientX - downX, e.clientY - downY) > 8) return;

        pointer.x = (e.clientX / window.innerWidth) * 2 - 1;
        pointer.y = -(e.clientY / window.innerHeight) * 2 + 1;

        raycaster.setFromCamera(pointer, camera);
        const intersects = raycaster.intersectObjects(scene.children, true);

        for (const hit of intersects) {
            if (hit.object.userData && hit.object.userData.dreamMeta) {
                showMemoryCard(hit.object.userData.dreamMeta);
                break;
            }
        }
    });
}

function showMemoryCard(meta) {
    const card = document.getElementById("memory-card");
    const img = document.getElementById("memory-card-img");
    const text = document.getElementById("memory-card-text");
    const badge = document.getElementById("memory-card-color");

    img.src = meta.imageUrl;
    text.textContent = meta.note;
    badge.style.backgroundColor = meta.colorCss;
    card.classList.add("is-visible");

    // ポケット一覧にも追加
    const grid = document.getElementById("pocket-grid");
    if (!grid.querySelector(`[data-id="${meta.id}"]`)) {
        const item = document.createElement("div");
        item.className = "pocket-item";
        item.dataset.id = meta.id || String(Date.now());
        item.innerHTML = `<img src="${meta.imageUrl}" alt="" /><p>${meta.note}</p>`;
        grid.prepend(item);
    }
}

// ==========================================
//  毎フレーム更新
// ==========================================
function animate() {
    const delta = clock.getDelta();
    const elapsed = clock.getElapsedTime();

    if (skyUniforms) skyUniforms.uTime.value = elapsed;

    const spire = towerGroup.getObjectByName("towerSpire");
    if (spire) {
        spire.rotation.y = elapsed * 0.8;
        spire.position.y = 22.5 + Math.sin(elapsed * 2) * 0.25;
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

    if (isMonitorMode) {
        camera.position.set(
            Math.sin(elapsed * 0.22) * 1.6,
            8.2 + Math.cos(elapsed * 0.28) * 0.35,
            23.5,
        );
        camera.lookAt(0, 5.0, 2);
    } else {
        controls.update();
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
            a.emergeProgress += delta * 0.6;
            const t = Math.min(a.emergeProgress, 1);
            const ease = 1 - Math.pow(1 - t, 3);

            const startPos = new THREE.Vector3(0, 3.0, 3.6);
            a.mesh.position.lerpVectors(startPos, a.targetPos, ease);
            a.mesh.position.y += Math.sin(t * Math.PI) * 1.4;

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
                Math.abs(Math.sin(elapsed * 7 + a.bobOffset)) * 0.22;
            a.mesh.position.y = a.baseY + nodBounce;

            a.bubbleSprite.visible = true;
            const bScale = THREE.MathUtils.lerp(
                a.bubbleSprite.scale.x,
                0.65,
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
        a.vx += Math.cos(a.wanderAngle) * 0.0014;
        a.vz += Math.sin(a.wanderAngle) * 0.0014;

        const dxCluster = myCluster.x - a.mesh.position.x;
        const dzCluster = myCluster.z - a.mesh.position.z;
        const distCluster = Math.hypot(dxCluster, dzCluster) || 1;
        if (distCluster > 3.2) {
            a.vx += (dxCluster / distCluster) * 0.0028;
            a.vz += (dzCluster / distCluster) * 0.0028;
        }

        a.baseY = THREE.MathUtils.lerp(a.baseY, myCluster.y, 0.01);

        const distTower = Math.hypot(a.mesh.position.x, a.mesh.position.z) || 1;
        if (distTower < 9.0) {
            a.vx += (a.mesh.position.x / distTower) * 0.006;
            a.vz += (a.mesh.position.z / distTower) * 0.006;
        } else if (distTower > WORLD_MAX_RADIUS) {
            a.vx -= (a.mesh.position.x / distTower) * 0.008;
            a.vz -= (a.mesh.position.z / distTower) * 0.008;
        }

        for (let j = i + 1; j < cloudAvatars.length; j++) {
            const b = cloudAvatars[j];
            if (b.state !== "FLOATING") continue;

            const dx = b.mesh.position.x - a.mesh.position.x;
            const dy = b.mesh.position.y - a.mesh.position.y;
            const dz = b.mesh.position.z - a.mesh.position.z;
            const d = Math.hypot(dx, dy, dz) || 1;

            if (d < 1.8) {
                const push = (1.8 - d) * 0.0018;
                a.vx -= (dx / d) * push;
                a.vz -= (dz / d) * push;
                b.vx += (dx / d) * push;
                b.vz += (dz / d) * push;
            }

            if (
                d < 2.8 &&
                a.chatTimer <= 0 &&
                b.chatTimer <= 0 &&
                Math.random() < 0.008
            ) {
                const chatDuration = 3.0 + Math.random() * 2.5;
                a.chatTimer = chatDuration;
                b.chatTimer = chatDuration;
                a.chatPartner = b;
                b.chatPartner = a;
            }
        }

        a.vx *= 0.94;
        a.vz *= 0.94;
        a.mesh.position.x += a.vx;
        a.mesh.position.z += a.vz;
        a.mesh.position.y =
            a.baseY + Math.sin(elapsed * 1.8 + a.bobOffset) * 0.18;

        if (Math.hypot(a.vx, a.vz) > 0.0015) {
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

// ==========================================
//  UIイベント＆カメラモード
// ==========================================
function applyCameraMode(monitor) {
    isMonitorMode = monitor;
    const appEl = document.getElementById("world-app");
    const labelEl = document.getElementById("camera-mode-label");

    if (isMonitorMode) {
        appEl.classList.add("is-monitor-mode");
        controls.enabled = false;
        labelEl.textContent = "MONITOR MODE（塔の定点カメラ）";
    } else {
        appEl.classList.remove("is-monitor-mode");
        controls.enabled = true;
        camera.position.set(18, 16, 38);
        controls.target.set(0, 5, 0);
        labelEl.textContent = "EXPLORE MODE（指でドラッグ・雲をタップ）";
    }
}

function setupUIEvents() {
    const photoInput = document.getElementById("photo-input");
    const photoPreview = document.getElementById("photo-preview");
    const photoPlaceholder = document.getElementById("photo-placeholder");
    const swipeStage = document.getElementById("swipe-stage");
    const swipeOrb = document.getElementById("swipe-orb");
    const swipeOrbImg = document.getElementById("swipe-orb-img");
    const swipeGuideText = document.getElementById("swipe-guide-text");

    photoInput.addEventListener("change", async (e) => {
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
        swipeOrb.style.boxShadow = `0 8px 22px ${cssHex}, inset 0 0 12px #ffffff`;
        swipeStage.classList.remove("is-disabled");
        swipeGuideText.textContent = "上の空へ向かってスワイプして放つ！";
    });

    const createModal = document.getElementById("create-modal");
    document.getElementById("btn-open-create").addEventListener("click", () => {
        createModal.classList.add("is-open");
    });
    document
        .getElementById("btn-close-create")
        .addEventListener("click", () => {
            createModal.classList.remove("is-open");
        });

    document
        .getElementById("btn-toggle-camera")
        .addEventListener("click", () => {
            applyCameraMode(!isMonitorMode);
        });

    const drawer = document.getElementById("pocket-drawer");
    document.getElementById("btn-menu").addEventListener("click", () => {
        drawer.classList.add("is-open");
    });
    document
        .getElementById("btn-close-drawer")
        .addEventListener("click", () => {
            drawer.classList.remove("is-open");
        });

    document
        .getElementById("btn-close-memory")
        .addEventListener("click", () => {
            document
                .getElementById("memory-card")
                .classList.remove("is-visible");
        });
}

function onWindowResize() {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
}

init();
