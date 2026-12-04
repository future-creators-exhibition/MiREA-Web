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
const GRASS_BASE_Y = -12.0;

let scene, camera, renderer, controls;
let skyUniforms;
let gridDomeGroup, innerGridLines, outerGridLines;
let giantCloudGroup, giantCloudDropLight;
let giantCloudPuffs = [];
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
    controls.maxPolarAngle = Math.PI * 0.48; // 芝生の地面の下に潜らないよう制限
    controls.minPolarAngle = Math.PI * 0.12;
    controls.minDistance = 22;
    controls.maxDistance = 185;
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
    createCelestialGridDome();
    createPastelGrasslandFloor();
    createCenterGiantCloud();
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
    const hemiLight = new THREE.HemisphereLight(0xffffff, 0xd9ecc8, 1.55);
    hemiLight.position.set(0, 90, 0);
    scene.add(hemiLight);

    const dirLight = new THREE.DirectionalLight(0xfffaf2, 1.25);
    dirLight.position.set(35, 70, 42);
    scene.add(dirLight);

    const rimLight = new THREE.DirectionalLight(0xf3e8ff, 0.75);
    rimLight.position.set(-40, 25, -35);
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

      // 滑らかな3D空間の斑点もや用ハッシュ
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

        // 純白〜ほんのりアイボリーホワイトをベースに
        vec3 baseWhite = vec3(0.992, 0.988, 0.998);
        vec3 pastelPink = vec3(1.0, 0.80, 0.91);
        vec3 pastelPurple = vec3(0.86, 0.78, 1.0);

        // 点々と浮かぶピンクのもや
        float drift1 = uTime * 0.04;
        float pinkSpots = noise3D(dir * 5.2 + vec3(drift1, -drift1 * 0.5, drift1 * 0.7));
        float pinkMask = smoothstep(0.60, 0.86, pinkSpots);

        // 点々と浮かぶ紫のもや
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
//  2. 天球の極細黒グリッド ＋ ランダム交点黒ドット（維持）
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
//  3. フェルト調の柔らかい芝生（床）＋ 草原に転がるパステル玉
// ==========================================
function getGrassHillHeight(x, z) {
    // 中央の巨大雲の真下付近はなだらかに、周辺へ優しい丘の起伏を作る
    const wave1 = Math.sin(x * 0.028) * Math.cos(z * 0.026) * 2.6;
    const wave2 = Math.sin((x + z) * 0.018) * 1.8;
    const radialDip = -Math.exp(-(x * x + z * z) / 1600) * 1.2;
    return GRASS_BASE_Y + wave1 + wave2 + radialDip;
}

function createGrassFurTexture() {
    const size = 256;
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");

    // ベースはリファレンス画像の淡いパステルミントグリーン
    ctx.fillStyle = "#cce3ba";
    ctx.fillRect(0, 0, size, size);

    // 細かな芝の毛羽立ちストロークを無数に描く
    for (let i = 0; i < 4200; i++) {
        const x = Math.random() * size;
        const y = Math.random() * size;
        const len = 3 + Math.random() * 5;
        const tilt = (Math.random() - 0.5) * 2.4;

        const pick = Math.random();
        if (pick < 0.45) {
            ctx.strokeStyle = "rgba(236, 248, 222, 0.55)"; // 明るい毛先のハイライト
        } else if (pick < 0.8) {
            ctx.strokeStyle = "rgba(182, 212, 162, 0.52)"; // 柔らかな芝の影
        } else {
            ctx.strokeStyle = "rgba(246, 252, 236, 0.65)"; // ふわふわの白っぽい産毛
        }
        ctx.lineWidth = 1.1;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x + tilt, y - len);
        ctx.stroke();
    }

    const tex = new THREE.CanvasTexture(canvas);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(34, 34);
    return tex;
}

function createPastelGrasslandFloor() {
    const grassGroup = new THREE.Group();
    scene.add(grassGroup);

    const grassTex = createGrassFurTexture();

    // なだらかな円形の草原ヒル（端に向かって自然にフェードアウトする大きさ）
    const radius = 210;
    const geo = new THREE.PlaneGeometry(radius * 2, radius * 2, 96, 96);
    geo.rotateX(-Math.PI / 2);

    const pos = geo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
        const vx = pos.getX(i);
        const vz = pos.getZ(i);
        const dist = Math.hypot(vx, vz);
        // 外周ほど少し下がって天球に馴染む
        const edgeDrop = Math.max(0, (dist - 140) * 0.14);
        pos.setY(i, getGrassHillHeight(vx, vz) - edgeDrop);
    }
    geo.computeVertexNormals();

    // フェルト・ベルベット風の柔らかいシェーディング（縁がふわっと白く光る）
    const grassMat = new THREE.MeshStandardMaterial({
        map: grassTex,
        bumpMap: grassTex,
        bumpScale: 0.25,
        color: 0xdcf0cc,
        roughness: 0.92,
        metalness: 0.0,
    });

    grassMat.onBeforeCompile = (shader) => {
        shader.fragmentShader = shader.fragmentShader.replace(
            "#include <dithering_fragment>",
            `
      // 芝生の輪郭・斜め視線にふわふわの産毛リム光を足す
      float velvetRim = pow(1.0 - clamp(abs(dot(normalize(vNormal), normalize(vViewPosition))), 0.0, 1.0), 2.2);
      gl_FragColor.rgb = mix(gl_FragColor.rgb, vec3(0.95, 0.99, 0.91), velvetRim * 0.42);
      #include <dithering_fragment>
      `,
        );
    };

    const grassMesh = new THREE.Mesh(geo, grassMat);
    grassGroup.add(grassMesh);

    // 草原の斜面に点々と転がるパステルカラーの丸い玉（InstancedMeshで超軽量描画）
    const ballCount = 190;
    const ballGeo = new THREE.SphereGeometry(0.68, 16, 14);
    const ballMat = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        roughness: 0.55,
        metalness: 0.02,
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

    const dummy = new THREE.Object3D();
    for (let i = 0; i < ballCount; i++) {
        const ang = Math.random() * Math.PI * 2;
        const dist = 6 + Math.sqrt(Math.random()) * 145;
        const bx = Math.cos(ang) * dist;
        const bz = Math.sin(ang) * dist;
        const by = getGrassHillHeight(bx, bz) + 0.35;

        const scale = 0.72 + Math.random() * 0.72;
        dummy.position.set(bx, by, bz);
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
//  4. 中央上空に浮かぶ「でっかいふわふわの白い雲」（リファレンス画像準拠）
// ==========================================
function createFluffyWhiteCloudMaterial() {
    return new THREE.ShaderMaterial({
        uniforms: {
            uTopColor: { value: new THREE.Color(0xffffff) },
            uMidColor: { value: new THREE.Color(0xf7f5fb) },
            uShadowColor: { value: new THREE.Color(0xe3dfee) },
            uRimColor: { value: new THREE.Color(0xffffff) },
            uLightDir: {
                value: new THREE.Vector3(0.35, 0.85, 0.45).normalize(),
            },
        },
        vertexShader: `
      varying vec3 vNormal;
      varying vec3 vViewDir;
      varying vec3 vWorldPos;

      void main() {
        vec4 worldPos = modelMatrix * vec4(position, 1.0);
        vWorldPos = worldPos.xyz;
        vNormal = normalize(mat3(modelMatrix) * normal);
        vViewDir = normalize(cameraPosition - worldPos.xyz);
        gl_Position = projectionMatrix * viewMatrix * worldPos;
      }
    `,
        fragmentShader: `
      uniform vec3 uTopColor;
      uniform vec3 uMidColor;
      uniform vec3 uShadowColor;
      uniform vec3 uRimColor;
      uniform vec3 uLightDir;

      varying vec3 vNormal;
      varying vec3 vViewDir;
      varying vec3 vWorldPos;

      float hash(vec3 p) {
        p = fract(p * 0.3183099 + 0.1);
        p *= 17.0;
        return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
      }

      float noise(vec3 x) {
        vec3 i = floor(x);
        vec3 f = fract(x);
        f = f * f * (3.0 - 2.0 * f);
        return mix(
          mix(mix(hash(i + vec3(0,0,0)), hash(i + vec3(1,0,0)), f.x),
              mix(hash(i + vec3(0,1,0)), hash(i + vec3(1,1,0)), f.x), f.y),
          mix(mix(hash(i + vec3(0,0,1)), hash(i + vec3(1,0,1)), f.x),
              mix(hash(i + vec3(0,1,1)), hash(i + vec3(1,1,1)), f.x), f.y),
          f.z
        );
      }

      void main() {
        vec3 n = normalize(vNormal);
        vec3 v = normalize(vViewDir);

        // フェルト・綿毛のような微細な表面繊維ノイズ
        float fuzz = noise(vWorldPos * 3.8) * 0.6 + noise(vWorldPos * 9.5) * 0.4;

        float ndotl = dot(n, uLightDir) * 0.5 + 0.5;
        vec3 col = mix(uShadowColor, uMidColor, smoothstep(0.15, 0.58, ndotl));
        col = mix(col, uTopColor, smoothstep(0.52, 0.92, ndotl));

        // 輪郭に向かってふわっと白く輝くフェルトリム光
        float ndotv = clamp(abs(dot(n, v)), 0.0, 1.0);
        float rim = pow(1.0 - ndotv, 1.65);
        col = mix(col, uRimColor, rim * 0.78);

        // 微細な綿毛の明るさゆらぎ
        col += (fuzz - 0.5) * 0.045;

        gl_FragColor = vec4(col, 1.0);
      }
    `,
    });
}

function createCenterGiantCloud() {
    giantCloudGroup = new THREE.Group();
    giantCloudGroup.position.set(0, 6.5, 0);
    scene.add(giantCloudGroup);

    giantCloudPuffs = [];
    const cloudMat = createFluffyWhiteCloudMaterial();

    // リファレンス画像のように、大小のモコモコした白い雲球体がギュッと集まったフォルム
    const puffSpecs = [
        // 頂上の大きな丸み
        { x: 0.0, y: 4.8, z: 0.0, r: 5.4 },
        { x: -3.2, y: 3.6, z: 1.4, r: 4.3 },
        { x: 3.4, y: 3.4, z: 1.0, r: 4.4 },
        { x: 0.4, y: 3.8, z: -3.0, r: 4.5 },
        // 中段の左右に広がるボリューム
        { x: -6.4, y: 1.2, z: 0.6, r: 4.6 },
        { x: 6.6, y: 1.0, z: 0.4, r: 4.7 },
        { x: -3.6, y: 1.4, z: 3.6, r: 4.4 },
        { x: 3.6, y: 1.3, z: 3.5, r: 4.5 },
        { x: -4.0, y: 1.2, z: -3.4, r: 4.3 },
        { x: 4.2, y: 1.1, z: -3.2, r: 4.4 },
        // 下部のふっくらした雲底
        { x: -5.2, y: -1.4, z: 1.8, r: 3.8 },
        { x: 5.0, y: -1.5, z: 1.6, r: 3.9 },
        { x: -2.0, y: -1.8, z: 2.8, r: 4.0 },
        { x: 2.2, y: -1.7, z: 2.6, r: 4.0 },
        { x: 0.0, y: -2.0, z: -1.5, r: 4.2 },
        { x: -4.6, y: -1.4, z: -2.2, r: 3.7 },
        { x: 4.6, y: -1.4, z: -2.0, r: 3.7 },
    ];

    for (let i = 0; i < puffSpecs.length; i++) {
        const p = puffSpecs[i];
        const mesh = new THREE.Mesh(
            new THREE.SphereGeometry(p.r, 32, 24),
            cloudMat,
        );
        mesh.position.set(p.x, p.y, p.z);
        giantCloudGroup.add(mesh);

        giantCloudPuffs.push({
            mesh,
            baseScale: 1.0,
            phase: i * 0.7,
            speed: 0.9 + (i % 4) * 0.15,
        });
    }

    // 巨大雲の真下（アバター誕生ポイント）を優しく照らすライト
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
        // 芝生の丘より上の空間を漂う高さに設定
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
    for (let i = 0; i < giantCloudPuffs.length; i++) {
        const p = giantCloudPuffs[i];
        const s = 1.0 + Math.sin(elapsed * p.speed + p.phase) * 0.025;
        p.mesh.scale.setScalar(s);
    }

    // 新しい雲が生まれる瞬間の柔らかな発光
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

        // 中央の巨大雲からぽとりと降りて、草原上空へふわりと漂い出す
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

        // 芝生の地面にめり込まないよう最低高度を保ちつつ目標高度へ補間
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
