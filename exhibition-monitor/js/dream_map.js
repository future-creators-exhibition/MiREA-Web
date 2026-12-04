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
const WORLD_MAX_RADIUS = 160;
const GRASS_BASE_Y = -12.0;

let scene, camera, renderer, controls;
let skyUniforms;
let gridDomeGroup, innerGridLines, outerGridLines;
let giantCloudGroup, giantCloudDropLight;
let giantCloudPuffSprites = [];
let spawnGlowTimer = 0;
let spawnGlowProgress = 0;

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
    scene.fog = new THREE.FogExp2(0xfdfaff, 0.0022);

    camera = new THREE.PerspectiveCamera(
        48,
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
    controls.panSpeed = 1.5;
    controls.zoomSpeed = 1.25;
    controls.rotateSpeed = 0.75;
    controls.maxPolarAngle = Math.PI * 0.49;
    controls.minPolarAngle = Math.PI * 0.12;
    controls.minDistance = 22;
    controls.maxDistance = 175;
    controls.target.set(0, 1.0, 0);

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
        camera.position.set(26, 8, 54);
        setupExploreUI();
        startAutoCollectWander();
    } else {
        appEl.classList.add("is-monitor-mode");
        controls.enabled = false;
    }

    setupLights();
    createWhitePastelMistSky();
    createUpperHemisphereGridDome();
    createHighQualityFeltGrassland();
    createHighQualityGiantCloud();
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
                    spawnCloudFromGiantCloud(hexColor, dreamMeta, isMine);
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
    const hemiLight = new THREE.HemisphereLight(0xffffff, 0xd8ecc4, 1.6);
    hemiLight.position.set(0, 95, 0);
    scene.add(hemiLight);

    const dirLight = new THREE.DirectionalLight(0xfffaf2, 1.3);
    dirLight.position.set(35, 72, 42);
    scene.add(dirLight);

    const rimLight = new THREE.DirectionalLight(0xf3e8ff, 0.8);
    rimLight.position.set(-40, 28, -35);
    scene.add(rimLight);
}

// ==========================================
//  1. 白ベースにピンクや紫のもやが点々とする空
// ==========================================
function createWhitePastelMistSky() {
    skyUniforms = {
        uTime: { value: 0 },
    };

    const skyGeo = new THREE.SphereGeometry(380, 32, 32);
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
      varying vec3 vWorldPosition;

      float hash(vec3 p) {
        p = fract(p * vec3(443.897, 441.423, 437.195));
        p += dot(p, p.yzx + 19.19);
        return fract((p.x + p.y) * p.z);
      }

      float noise3D(vec3 p) {
        vec3 i = floor(p);
        vec3 f = fract(p);
        f = f * f * (3.0 - 2.0 * f);

        float n000 = hash(i + vec3(0.0, 0.0, 0.0));
        float n100 = hash(i + vec3(1.0, 0.0, 0.0));
        float n010 = hash(i + vec3(0.0, 1.0, 0.0));
        float n110 = hash(i + vec3(1.0, 1.0, 0.0));
        float n001 = hash(i + vec3(0.0, 0.0, 1.0));
        float n101 = hash(i + vec3(1.0, 0.0, 1.0));
        float n011 = hash(i + vec3(0.0, 1.0, 1.0));
        float n111 = hash(i + vec3(1.0, 1.0, 1.0));

        float nx00 = mix(n000, n100, f.x);
        float nx10 = mix(n010, n110, f.x);
        float nx01 = mix(n001, n101, f.x);
        float nx11 = mix(n011, n111, f.x);

        float nxy0 = mix(nx00, nx10, f.y);
        float nxy1 = mix(nx01, nx11, f.y);

        return mix(nxy0, nxy1, f.z);
      }

      void main() {
        vec3 dir = normalize(vWorldPosition);

        vec3 baseWhite = vec3(0.992, 0.988, 0.998);
        vec3 pastelPink = vec3(1.0, 0.80, 0.91);
        vec3 pastelPurple = vec3(0.86, 0.78, 1.0);

        float drift1 = uTime * 0.04;
        float pinkSpots = noise3D(dir * 5.2 + vec3(drift1, -drift1 * 0.5, drift1 * 0.7));
        float pinkMask = smoothstep(0.60, 0.86, pinkSpots);

        float purpleSpots = noise3D(dir * 5.8 + vec3(-drift1 * 0.6 + 11.3, drift1 * 0.4 + 4.7, -drift1 * 0.5));
        float purpleMask = smoothstep(0.61, 0.87, purpleSpots);

        vec3 col = mix(baseWhite, pastelPink, pinkMask * 0.68);
        col = mix(col, pastelPurple, purpleMask * 0.65);

        gl_FragColor = vec4(col, 1.0);
      }
    `,
    });

    scene.add(new THREE.Mesh(skyGeo, skyMat));
}

// ==========================================
//  2. 上半球のみの極細黒グリッド ＋ ランダム交点黒ドット
// ==========================================
function createUpperHemisphereGrid(radius, latSegments, lonSegments) {
    const linePositions = [];
    const intersections = [];

    // 芝生より上の半球（phi: 0 〜 PI * 0.56）のみ生成して地下の線を出さない
    const maxPhi = Math.PI * 0.56;

    for (let lat = 1; lat <= latSegments; lat++) {
        const phi = (lat / latSegments) * maxPhi;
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
            const phi1 = (lat / latSegments) * maxPhi;
            const phi2 = ((lat + 1) / latSegments) * maxPhi;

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

function createUpperHemisphereGridDome() {
    gridDomeGroup = new THREE.Group();
    gridDomeGroup.position.y = GRASS_BASE_Y;
    scene.add(gridDomeGroup);

    const blackLineColor = 0x1a1523;
    const dotTexture = createCircleDotTexture();

    const innerGrid = createUpperHemisphereGrid(210, 14, 44);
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

    const outerGrid = createUpperHemisphereGrid(265, 9, 28);
    const outerMat = new THREE.LineBasicMaterial({
        color: blackLineColor,
        transparent: true,
        opacity: 0.1,
    });
    outerGridLines = new THREE.LineSegments(outerGrid.lineGeo, outerMat);
    gridDomeGroup.add(outerGridLines);

    // 地平線（芝生の外周）に沿う極細観測リング
    const horizonRingGeo = new THREE.RingGeometry(202.0, 202.4, 128);
    const horizonRingMat = new THREE.MeshBasicMaterial({
        color: blackLineColor,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.2,
    });
    const horizonRing = new THREE.Mesh(horizonRingGeo, horizonRingMat);
    horizonRing.rotation.x = -Math.PI / 2;
    horizonRing.position.y = 1.0;
    gridDomeGroup.add(horizonRing);
}

// ==========================================
//  3. 高精細フェルト＆立体毛足芝生（床）＋ パステル玉
// ==========================================
function getGrassHillHeight(x, z) {
    const wave1 = Math.sin(x * 0.032) * Math.cos(z * 0.03) * 2.8;
    const wave2 = Math.sin((x + z) * 0.02) * 1.9;
    const wave3 = Math.cos(x * 0.065 - z * 0.055) * 0.65;
    const radialDip = -Math.exp(-(x * x + z * z) / 1800) * 1.1;
    return GRASS_BASE_Y + wave1 + wave2 + wave3 + radialDip;
}

function createHighResGrassTextures() {
    const size = 512;
    const colorCanvas = document.createElement("canvas");
    colorCanvas.width = size;
    colorCanvas.height = size;
    const cCtx = colorCanvas.getContext("2d");

    const bumpCanvas = document.createElement("canvas");
    bumpCanvas.width = size;
    bumpCanvas.height = size;
    const bCtx = bumpCanvas.getContext("2d");

    // ベース地肌（柔らかなフェルトグリーン）
    cCtx.fillStyle = "#c4deae";
    cCtx.fillRect(0, 0, size, size);

    bCtx.fillStyle = "#404040";
    bCtx.fillRect(0, 0, size, size);

    // 18,000本の繊細な芝の毛足を重ね描き（カラーマップ＆凹凸バンプマップ同時生成）
    for (let i = 0; i < 18000; i++) {
        const x = Math.random() * size;
        const y = Math.random() * size;
        const len = 5 + Math.random() * 9;
        const tilt = (Math.random() - 0.5) * 4.5;

        const r = Math.random();
        if (r < 0.28) {
            // 根元の深いミント影
            cCtx.strokeStyle = "rgba(164, 198, 144, 0.55)";
            bCtx.strokeStyle = "rgba(110, 110, 110, 0.5)";
        } else if (r < 0.68) {
            // 中間のパステル若草色
            cCtx.strokeStyle = "rgba(214, 236, 194, 0.65)";
            bCtx.strokeStyle = "rgba(195, 195, 195, 0.6)";
        } else {
            // 毛先のふわふわした産毛ハイライト
            cCtx.strokeStyle = "rgba(246, 253, 238, 0.78)";
            bCtx.strokeStyle = "rgba(255, 255, 255, 0.75)";
        }

        cCtx.lineWidth = 1.25;
        cCtx.beginPath();
        cCtx.moveTo(x, y);
        cCtx.quadraticCurveTo(x + tilt * 0.4, y - len * 0.5, x + tilt, y - len);
        cCtx.stroke();

        bCtx.lineWidth = 1.25;
        bCtx.beginPath();
        bCtx.moveTo(x, y);
        bCtx.lineTo(x + tilt, y - len);
        bCtx.stroke();
    }

    const colorTex = new THREE.CanvasTexture(colorCanvas);
    colorTex.wrapS = THREE.RepeatWrapping;
    colorTex.wrapT = THREE.RepeatWrapping;
    colorTex.repeat.set(42, 42);

    const bumpTex = new THREE.CanvasTexture(bumpCanvas);
    bumpTex.wrapS = THREE.RepeatWrapping;
    bumpTex.wrapT = THREE.RepeatWrapping;
    bumpTex.repeat.set(42, 42);

    return { colorTex, bumpTex };
}

function createHighQualityFeltGrassland() {
    const grassGroup = new THREE.Group();
    scene.add(grassGroup);

    const { colorTex, bumpTex } = createHighResGrassTextures();

    // 高分割の丘メッシュ（滑らかな起伏＋地下へ完全に蓋をするスカート形状）
    const radius = 215;
    const geo = new THREE.PlaneGeometry(radius * 2, radius * 2, 128, 128);
    geo.rotateX(-Math.PI / 2);

    const pos = geo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
        const vx = pos.getX(i);
        const vz = pos.getZ(i);
        const dist = Math.hypot(vx, vz);
        const edgeLift = Math.max(0, (dist - 155) * 0.08);
        pos.setY(i, getGrassHillHeight(vx, vz) + edgeLift);
    }
    geo.computeVertexNormals();

    const grassMat = new THREE.MeshStandardMaterial({
        map: colorTex,
        bumpMap: bumpTex,
        bumpScale: 0.65,
        color: 0xe4f5d6,
        roughness: 0.94,
        metalness: 0.0,
    });

    // ベルベット・産毛リムライトシェーダー拡張（丘の稜線がふわっと白く毛羽立つ表現）
    grassMat.onBeforeCompile = (shader) => {
        shader.fragmentShader = shader.fragmentShader.replace(
            "#include <dithering_fragment>",
            `
      vec3 n = normalize(vNormal);
      vec3 v = normalize(vViewPosition);
      float ndotv = clamp(abs(dot(n, v)), 0.0, 1.0);
      float furRim = pow(1.0 - ndotv, 1.85);
      // 丘の稜線に向かって柔らかいクリームホワイトの産毛の輝きを加算
      gl_FragColor.rgb = mix(gl_FragColor.rgb, vec3(0.96, 1.0, 0.92), furRim * 0.56);
      #include <dithering_fragment>
      `,
        );
    };

    const grassMesh = new THREE.Mesh(geo, grassMat);
    grassGroup.add(grassMesh);

    // 実際に草原の斜面に生えている「立体グラスブレード（細い芝の葉）」を4,500本配置
    const bladeCount = 4500;
    const bladeGeo = new THREE.ConeGeometry(0.11, 0.95, 4);
    bladeGeo.translate(0, 0.45, 0);
    const bladeMat = new THREE.MeshLambertMaterial({
        color: 0xdff2ce,
    });
    const instancedBlades = new THREE.InstancedMesh(
        bladeGeo,
        bladeMat,
        bladeCount,
    );

    const dummy = new THREE.Object3D();
    const bladeColor = new THREE.Color();

    for (let i = 0; i < bladeCount; i++) {
        // カメラに近い中央〜中景エリア（半径95以内）に高密度で生やす
        const ang = Math.random() * Math.PI * 2;
        const dist = Math.pow(Math.random(), 0.72) * 95;
        const bx = Math.cos(ang) * dist;
        const bz = Math.sin(ang) * dist;
        const by = getGrassHillHeight(bx, bz) - 0.05;

        dummy.position.set(bx, by, bz);
        dummy.rotation.set(
            (Math.random() - 0.5) * 0.55,
            Math.random() * Math.PI * 2,
            (Math.random() - 0.5) * 0.55,
        );
        const hScale = 0.65 + Math.random() * 0.85;
        dummy.scale.set(0.85, hScale, 0.85);
        dummy.updateMatrix();
        instancedBlades.setMatrixAt(i, dummy.matrix);

        // 1本ごとに微細な明度差をつけて毛足の立体感を強調
        const shade = 0.92 + Math.random() * 0.14;
        bladeColor.setRGB(0.86 * shade, 0.95 * shade, 0.8 * shade);
        instancedBlades.setColorAt(i, bladeColor);
    }
    instancedBlades.instanceMatrix.needsUpdate = true;
    if (instancedBlades.instanceColor) {
        instancedBlades.instanceColor.needsUpdate = true;
    }
    grassGroup.add(instancedBlades);

    // 草原の斜面に点々と転がるパステルカラーの丸い玉（芝に少し埋もれて接地）
    const ballCount = 210;
    const ballGeo = new THREE.SphereGeometry(0.66, 18, 16);
    const ballMat = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        roughness: 0.62,
        metalness: 0.0,
    });
    const instancedBalls = new THREE.InstancedMesh(ballGeo, ballMat, ballCount);

    const pastelPalette = [
        new THREE.Color(0xffb5d8), // パステルピンク
        new THREE.Color(0xb8e2ff), // パステルブルー
        new THREE.Color(0xfff0b3), // クリームイエロー
        new THREE.Color(0xc5f0c8), // ミントグリーン
        new THREE.Color(0xdec7ff), // ラベンダー
        new THREE.Color(0xffffff), // ミルキーホワイト
    ];

    for (let i = 0; i < ballCount; i++) {
        const ang = Math.random() * Math.PI * 2;
        const dist = 5 + Math.sqrt(Math.random()) * 135;
        const bx = Math.cos(ang) * dist;
        const bz = Math.sin(ang) * dist;
        const scale = 0.72 + Math.random() * 0.75;
        // 芝生の毛足に少し埋もれる高さに配置して自然な接地感を出す
        const by = getGrassHillHeight(bx, bz) + 0.34 * scale;

        dummy.position.set(bx, by, bz);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.setScalar(scale);
        dummy.updateMatrix();

        instancedBalls.setMatrixAt(i, dummy.matrix);
        instancedBalls.setColorAt(i, pastelPalette[i % pastelPalette.length]);
    }
    instancedBalls.instanceMatrix.needsUpdate = true;
    if (instancedBalls.instanceColor) {
        instancedBalls.instanceColor.needsUpdate = true;
    }
    grassGroup.add(instancedBalls);
}

// ==========================================
//  4. 高精細「ふわふわ綿毛の巨大白雲」（フェルトコア＋綿毛パフのハイブリッド）
// ==========================================
function createWhiteCottonPuffTexture() {
    const size = 256;
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    const imgData = ctx.createImageData(size, size);
    const data = imgData.data;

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

            // 輪郭のフワフワしたフェルト綿毛ノイズ
            const n = fbm2(nx * 3.6 + 2.1, ny * 3.6 + 5.7);
            const fine = fbm2(nx * 10.5 + 7.3, ny * 10.5 + 1.4);

            const edgeThreshold = 0.74 + (n - 0.5) * 0.34 + (fine - 0.5) * 0.14;
            let alpha =
                1.0 - Math.max(0, (dist - (edgeThreshold - 0.32)) / 0.32);
            alpha = Math.max(0, Math.min(1, alpha));
            alpha = alpha * alpha * (3 - 2 * alpha);

            // 上部・縁は純白、下側と奥まった陰影は淡いパールラベンダーグレー
            const lightFactor = Math.max(
                0,
                Math.min(1, 0.72 - ny * 0.38 + (n - 0.45) * 0.42),
            );
            const r = Math.round(234 + lightFactor * 21);
            const g = Math.round(232 + lightFactor * 23);
            const b = Math.round(244 + lightFactor * 11);

            const idx = (y * size + x) * 4;
            data[idx] = r;
            data[idx + 1] = g;
            data[idx + 2] = b;
            data[idx + 3] = Math.round(alpha * 245);
        }
    }

    ctx.putImageData(imgData, 0, 0);
    return new THREE.CanvasTexture(canvas);
}

function createHighQualityGiantCloud() {
    giantCloudGroup = new THREE.Group();
    giantCloudGroup.position.set(0, 6.5, 0);
    scene.add(giantCloudGroup);

    giantCloudPuffSprites = [];

    // 1. 内側の立体陰影を支える「フェルト調ボリュームコア」
    const coreMat = new THREE.ShaderMaterial({
        uniforms: {
            uTopColor: { value: new THREE.Color(0xffffff) },
            uShadowColor: { value: new THREE.Color(0xdfdbe9) },
            uLightDir: { value: new THREE.Vector3(0.3, 0.9, 0.4).normalize() },
        },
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
      uniform vec3 uTopColor;
      uniform vec3 uShadowColor;
      uniform vec3 uLightDir;
      varying vec3 vNormal;
      varying vec3 vViewDir;
      void main() {
        vec3 n = normalize(vNormal);
        vec3 v = normalize(vViewDir);
        float ndotl = dot(n, uLightDir) * 0.5 + 0.5;
        float rim = pow(1.0 - clamp(abs(dot(n, v)), 0.0, 1.0), 1.5);
        vec3 col = mix(uShadowColor, uTopColor, smoothstep(0.18, 0.82, ndotl));
        col = mix(col, vec3(1.0), rim * 0.85);
        gl_FragColor = vec4(col, 1.0);
      }
    `,
    });

    const corePuffs = [
        { x: 0.0, y: 4.2, z: 0.0, r: 4.8 },
        { x: -3.2, y: 3.1, z: 1.2, r: 3.8 },
        { x: 3.3, y: 3.0, z: 0.9, r: 3.9 },
        { x: -5.8, y: 0.9, z: 0.4, r: 4.1 },
        { x: 6.0, y: 0.8, z: 0.3, r: 4.2 },
        { x: -3.0, y: 1.0, z: 3.1, r: 3.9 },
        { x: 3.1, y: 0.9, z: 3.0, r: 4.0 },
        { x: -3.2, y: 0.9, z: -2.9, r: 3.8 },
        { x: 3.3, y: 0.8, z: -2.8, r: 3.9 },
        { x: -4.4, y: -1.4, z: 1.2, r: 3.4 },
        { x: 4.4, y: -1.4, z: 1.1, r: 3.5 },
        { x: 0.0, y: -1.7, z: 0.2, r: 3.8 },
    ];

    for (const p of corePuffs) {
        const mesh = new THREE.Mesh(
            new THREE.SphereGeometry(p.r, 24, 20),
            coreMat,
        );
        mesh.position.set(p.x, p.y, p.z);
        giantCloudGroup.add(mesh);
    }

    // 2. 外周を覆う高精細「綿毛ボリュームパフ群」（輪郭のフワフワ毛羽立ちと繊細な陰影）
    const cottonTex = createWhiteCottonPuffTexture();
    const outerClusters = [
        // 頂上ドーム
        { x: 0.0, y: 5.4, z: 0.2, scale: 11.2, tint: 0xffffff },
        { x: -2.8, y: 4.5, z: 2.2, scale: 9.6, tint: 0xfdfcff },
        { x: 3.0, y: 4.4, z: 2.0, scale: 9.8, tint: 0xfdfcff },
        { x: 0.2, y: 4.6, z: -3.2, scale: 9.8, tint: 0xfaf8ff },
        // 中段モコモコ
        { x: -6.8, y: 1.5, z: 1.2, scale: 10.2, tint: 0xfcfbff },
        { x: 7.0, y: 1.4, z: 1.0, scale: 10.4, tint: 0xfcfbff },
        { x: -3.8, y: 1.8, z: 4.4, scale: 10.0, tint: 0xffffff },
        { x: 3.8, y: 1.7, z: 4.3, scale: 10.2, tint: 0xffffff },
        { x: -4.2, y: 1.6, z: -4.1, scale: 9.8, tint: 0xf6f4fc },
        { x: 4.3, y: 1.5, z: -4.0, scale: 9.8, tint: 0xf6f4fc },
        { x: -7.2, y: 0.8, z: -2.2, scale: 9.4, tint: 0xf5f3fb },
        { x: 7.3, y: 0.7, z: -2.0, scale: 9.4, tint: 0xf5f3fb },
        // 雲底の柔らかな影を含むふくらみ
        { x: -5.4, y: -1.6, z: 2.4, scale: 8.8, tint: 0xeeebf7 },
        { x: 5.4, y: -1.6, z: 2.2, scale: 8.8, tint: 0xeeebf7 },
        { x: -1.8, y: -2.0, z: 3.4, scale: 9.0, tint: 0xf0edf9 },
        { x: 2.0, y: -1.9, z: 3.2, scale: 9.0, tint: 0xf0edf9 },
        { x: 0.0, y: -2.2, z: -2.4, scale: 9.2, tint: 0xebe8f5 },
        { x: -5.2, y: -1.5, z: -2.8, scale: 8.6, tint: 0xebe8f5 },
        { x: 5.2, y: -1.5, z: -2.6, scale: 8.6, tint: 0xebe8f5 },
    ];

    for (let i = 0; i < outerClusters.length; i++) {
        const c = outerClusters[i];
        const mat = new THREE.SpriteMaterial({
            map: cottonTex,
            color: c.tint,
            transparent: true,
            opacity: 0.96,
            depthWrite: false,
        });
        mat.rotation = (i * 1.17) % (Math.PI * 2);

        const sprite = new THREE.Sprite(mat);
        sprite.position.set(c.x, c.y, c.z);
        sprite.scale.set(c.scale * 1.08, c.scale * 0.96, 1);
        giantCloudGroup.add(sprite);

        giantCloudPuffSprites.push({
            sprite,
            baseScaleX: c.scale * 1.08,
            baseScaleY: c.scale * 0.96,
            phase: i * 0.65,
            speed: 0.75 + (i % 5) * 0.12,
        });
    }

    // 3. 新しい夢が生まれる瞬間の柔らかな光
    giantCloudDropLight = new THREE.PointLight(0xffd6ec, 0, 26);
    giantCloudDropLight.position.set(0, -4.5, 0);
    giantCloudGroup.add(giantCloudDropLight);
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
        const dist = 28 + Math.sqrt(t) * (WORLD_MAX_RADIUS - 34);
        const cx = Math.cos(angle) * dist;
        const cz = Math.sin(angle) * dist;
        const groundY = getGrassHillHeight(cx, cz);
        const elevation = groundY + 6.5 + Math.random() * 14.0;
        dreamClusters.push({
            x: cx,
            z: cz,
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
        const minHeight = getGrassHillHeight(posX, posZ) + 4.5;
        const posY = Math.max(
            minHeight,
            cluster.y + (Math.random() - 0.5) * 4.5,
        );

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
    const minHeight = getGrassHillHeight(posX, posZ) + 4.5;
    const posY = Math.max(minHeight, cluster.y + (Math.random() - 0.5) * 3.0);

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

// ==========================================
//  アップロード時：中央のでっかい雲の底からぽとりと生まれて草原へ広がる
// ==========================================
function spawnCloudFromGiantCloud(
    tintHexColor = 0xff8ec2,
    dreamMeta = null,
    isMine = false,
) {
    spawnGlowTimer = 3.0;

    const palette = dreamMeta
        ? dreamMeta.paletteHex
        : buildFallbackPalette(tintHexColor);
    const { wrapper, bubbleSprite } = createColoredCloudInstance(
        tintHexColor,
        isMine,
        palette,
    );

    const cloudCenterY = giantCloudGroup ? giantCloudGroup.position.y : 6.5;
    wrapper.position.set(0, cloudCenterY - 2.2, 0);
    wrapper.scale.setScalar(0.22);
    scene.add(wrapper);

    const targetClusterIdx = isMine
        ? 0
        : Math.floor(Math.random() * dreamClusters.length);
    const spreadAngle = (Math.random() - 0.5) * Math.PI * 1.5;
    const targetDist = 24 + Math.random() * 18;
    const tx = Math.sin(spreadAngle) * targetDist;
    const tz = Math.cos(spreadAngle) * targetDist;
    const ty = getGrassHillHeight(tx, tz) + 6.0 + Math.random() * 7.0;

    const targetPos = new THREE.Vector3(tx, ty, tz);

    cloudAvatars.push({
        mesh: wrapper,
        bubbleSprite,
        dreamMeta,
        isMine,
        state: "GIANT_CLOUD_DROP",
        emergeProgress: 0,
        startScale: 0.22,
        targetScale: 1.0,
        targetPos,
        clusterIndex: targetClusterIdx,
        vx: 0,
        vy: 0,
        vz: 0,
        wanderAngle: spreadAngle,
        bobOffset: Math.random() * Math.PI * 2,
        baseY: ty,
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

// ==========================================
//  カメラ・注視点が芝生より下の半球へ潜らないよう厳密に制限
// ==========================================
function clampCameraAboveGrassland() {
    // 1. 注視点（OrbitControls.target）を芝生の上空＋水平範囲内に制限
    const maxTargetR = 135;
    const tDist = Math.hypot(controls.target.x, controls.target.z);
    if (tDist > maxTargetR) {
        const ratio = maxTargetR / tDist;
        controls.target.x *= ratio;
        controls.target.z *= ratio;
    }
    const minTargetY =
        getGrassHillHeight(controls.target.x, controls.target.z) + 2.5;
    if (controls.target.y < minTargetY) {
        controls.target.y = minTargetY;
    }
    if (controls.target.y > 42.0) {
        controls.target.y = 42.0;
    }

    // 2. カメラ自身の座標も、その真下の芝生の高さ＋2.5mより下に絶対に行かせない
    const minCamY =
        getGrassHillHeight(camera.position.x, camera.position.z) + 2.5;
    if (camera.position.y < minCamY) {
        camera.position.y = minCamY;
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

    // 中央のでっかい雲のふわふわ浮遊＆呼吸アニメーション
    if (giantCloudGroup) {
        giantCloudGroup.position.y = 6.5 + Math.sin(elapsed * 0.8) * 0.7;
        giantCloudGroup.rotation.y = Math.sin(elapsed * 0.25) * 0.08;
    }
    for (let i = 0; i < giantCloudPuffSprites.length; i++) {
        const p = giantCloudPuffSprites[i];
        const pulse = 1.0 + Math.sin(elapsed * p.speed + p.phase) * 0.03;
        p.sprite.scale.set(p.baseScaleX * pulse, p.baseScaleY * pulse, 1);
    }

    if (spawnGlowTimer > 0) {
        spawnGlowTimer -= delta;
        spawnGlowProgress = THREE.MathUtils.lerp(spawnGlowProgress, 1, 0.08);
    } else {
        spawnGlowProgress = THREE.MathUtils.lerp(spawnGlowProgress, 0, 0.05);
    }
    if (giantCloudDropLight) {
        giantCloudDropLight.intensity = spawnGlowProgress * 4.5;
    }

    for (const c of dreamClusters) {
        c.orbitAngle += c.orbitSpeed * delta;
        c.x = Math.cos(c.orbitAngle) * c.orbitRadius;
        c.z = Math.sin(c.orbitAngle) * c.orbitRadius;
    }

    updateCloudAvatars(delta, elapsed);

    if (isExploreMode) {
        controls.update();
        clampCameraAboveGrassland();
    } else {
        camera.position.set(
            Math.sin(elapsed * 0.18) * 5.5,
            5.0 + Math.cos(elapsed * 0.24) * 1.4,
            50.0,
        );
        camera.lookAt(0, 0.5, 0);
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

        if (a.state === "GIANT_CLOUD_DROP") {
            a.emergeProgress += delta * 0.48;
            const t = Math.min(a.emergeProgress, 1);

            const cloudY = giantCloudGroup ? giantCloudGroup.position.y : 6.5;
            const startPos = new THREE.Vector3(0, cloudY - 2.2, 0);
            const dropPos = new THREE.Vector3(0, cloudY - 8.5, 0);

            if (t < 0.4) {
                const subT = t / 0.4;
                const ease = 1 - Math.pow(1 - subT, 2);
                a.mesh.position.lerpVectors(startPos, dropPos, ease);
                const s = THREE.MathUtils.lerp(a.startScale, 0.88, ease);
                a.mesh.scale.setScalar(s);
            } else {
                const subT = (t - 0.4) / 0.6;
                const ease = 1 - Math.pow(1 - subT, 3);
                a.mesh.position.lerpVectors(dropPos, a.targetPos, ease);
                a.mesh.position.y += Math.sin(subT * Math.PI) * 1.6;
                const s = THREE.MathUtils.lerp(0.88, a.targetScale, ease);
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

        const minSafeY =
            getGrassHillHeight(a.mesh.position.x, a.mesh.position.z) + 4.2;
        const desiredY = Math.max(minSafeY, myCluster.y);
        a.baseY = THREE.MathUtils.lerp(a.baseY, desiredY, 0.015);

        const distCenterSq =
            a.mesh.position.x * a.mesh.position.x +
            a.mesh.position.z * a.mesh.position.z;
        if (distCenterSq < 400) {
            const invT = 1 / (Math.sqrt(distCenterSq) || 1);
            a.vx += a.mesh.position.x * invT * 0.009;
            a.vz += a.mesh.position.z * invT * 0.009;
        } else if (distCenterSq > WORLD_MAX_RADIUS * WORLD_MAX_RADIUS) {
            const invT = 1 / Math.sqrt(distCenterSq);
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
