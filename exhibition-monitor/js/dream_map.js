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
const CLOUD_BASE_SIZE = 1.38; // 雲のサイズを約1.55倍に拡大
const WORLD_MAX_RADIUS = 135;

let scene, camera, renderer, controls;
let skyUniforms;
let towerGroup, leftDoor, rightDoor, doorLight;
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
    renderer.domElement.style.touchAction = "none"; // スマホのブラウザ標準スクロールやピンチ誤動作を防止
    container.appendChild(renderer.domElement);

    controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.07;
    controls.screenSpacePanning = false; // 地面（XZ平面）に沿った直感的な平面移動にする
    controls.panSpeed = 1.35;
    controls.zoomSpeed = 1.2;
    controls.rotateSpeed = 0.75;
    controls.maxPolarAngle = Math.PI * 0.46;
    controls.minPolarAngle = 0.25;
    controls.minDistance = 7;
    controls.maxDistance = 155;
    controls.target.set(0, 4.5, 0);

    // スマホ操作：1本指＝平面移動（PAN）、2本指＝ピンチズーム＆視点回転
    controls.touches = {
        ONE: THREE.TOUCH.PAN,
        TWO: THREE.TOUCH.DOLLY_ROTATE,
    };
    // PC確認時も左ドラッグで平面移動・右ドラッグで回転
    controls.mouseButtons = {
        LEFT: THREE.MOUSE.PAN,
        MIDDLE: THREE.MOUSE.DOLLY,
        RIGHT: THREE.MOUSE.ROTATE,
    };

    if (isExploreMode) {
        appEl.classList.remove("is-monitor-mode");
        controls.enabled = true;
        camera.position.set(16, 15, 30);
        setupExploreUI();
        startAutoCollectWander();
    } else {
        appEl.classList.add("is-monitor-mode");
        controls.enabled = false;
    }

    setupLights();
    createAnimatedDreamSky();
    createOzGridGround();
    createDreamTower();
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
    const hemiLight = new THREE.HemisphereLight(0xffffff, 0xffd6e8, 1.45);
    hemiLight.position.set(0, 50, 0);
    scene.add(hemiLight);

    const dirLight = new THREE.DirectionalLight(0xfff5fa, 1.15);
    dirLight.position.set(25, 45, 30);
    scene.add(dirLight);

    const subLight = new THREE.DirectionalLight(0xe2d4ff, 0.75);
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
        { x: 0, y: 0.12, z: 0, r: 0.52 },
        { x: -0.42, y: -0.03, z: 0.06, r: 0.38 },
        { x: 0.42, y: -0.03, z: -0.03, r: 0.38 },
        { x: -0.18, y: -0.06, z: 0.34, r: 0.34 },
        { x: 0.22, y: -0.04, z: -0.3, r: 0.34 },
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
        float mistWave1 = sin(vLocalPos.x * 3.2 + uTime * 0.65) * 0.14
                        + cos(vLocalPos.y * 2.8 - uTime * 0.5) * 0.14;
        float mistWave2 = sin(vLocalPos.z * 3.0 + uTime * 0.55) * 0.14
                        + cos(vLocalPos.x * 2.4 + uTime * 0.45) * 0.12;

        float mixA = smoothstep(-0.35, 0.35, vLocalPos.x * 1.1 + vLocalPos.y * 0.7 + mistWave1);
        float mixB = smoothstep(-0.32, 0.32, vLocalPos.y * 1.2 - vLocalPos.z * 0.9 + mistWave2);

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

    // 1. 内側の「モヤ（霧）状の3色ぼかしコア」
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

    // 2. 外側の「すりガラスの膜」＋「真っ白な目」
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
        const eyeGeo = new THREE.CapsuleGeometry(0.034, 0.13, 6, 12);
        const leftEye = new THREE.Mesh(eyeGeo, pureWhiteEyeMat);
        const rightEye = new THREE.Mesh(eyeGeo, pureWhiteEyeMat);

        leftEye.position.set(-0.115, 0.06, 0.52);
        rightEye.position.set(0.115, 0.06, 0.52);
        leftEye.rotation.z = -0.08;
        rightEye.rotation.z = -0.08;
        leftEye.renderOrder = 4;
        rightEye.renderOrder = 4;

        eyeGroup.add(leftEye, rightEye);
        wrapper.add(eyeGroup);
    }

    // 3. 自分の雲には足元に淡い光のリングを追加（拡大サイズに合わせて調整）
    if (isMine) {
        const ringGeo = new THREE.RingGeometry(0.68, 0.82, 32);
        const ringMat = new THREE.MeshBasicMaterial({
            color: 0xffffff,
            side: THREE.DoubleSide,
            transparent: true,
            opacity: 0.88,
        });
        const myRing = new THREE.Mesh(ringGeo, ringMat);
        myRing.rotation.x = -Math.PI / 2;
        myRing.position.y = -0.52;
        wrapper.add(myRing);
    }

    // 4. 外周のやわらかいオーラ光
    const glowSprite = createSoftGlowSprite(tintColor);
    glowSprite.scale.set(isMine ? 3.1 : 2.2, isMine ? 3.1 : 2.2, 1);
    wrapper.add(glowSprite);

    // 5. 会話時の吹き出しアイコン
    const symbol =
        CHAT_SYMBOLS[Math.floor(Math.random() * CHAT_SYMBOLS.length)];
    const bubbleSprite = createChatBubbleSprite(symbol);
    bubbleSprite.position.set(0, 1.22, 0);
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
        const dist = 18 + Math.sqrt(t) * (WORLD_MAX_RADIUS - 24);
        dreamClusters.push({
            x: Math.cos(angle) * dist,
            z: Math.sin(angle) * dist,
            y: 3.0 + Math.random() * 8.5,
            orbitAngle: angle,
            orbitRadius: dist,
            orbitSpeed:
                (Math.random() > 0.5 ? 1 : -1) * (0.6 / Math.max(dist, 15)),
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
    const initialCount = 60;

    for (let i = 0; i < initialCount; i++) {
        const pal = samplePalettes[i % samplePalettes.length];
        const clusterIdx = i % dreamClusters.length;
        const cluster = dreamClusters[clusterIdx];

        const localAngle = Math.random() * Math.PI * 2;
        const localDist = 2.0 + Math.random() * 7.0;
        const posX = cluster.x + Math.cos(localAngle) * localDist;
        const posZ = cluster.z + Math.sin(localAngle) * localDist;
        const posY = cluster.y + (Math.random() - 0.5) * 2.8;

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

function spawnExistingUserCloud(dreamMeta, isMine = false) {
    const clusterIdx = isMine
        ? 0
        : Math.floor(Math.random() * dreamClusters.length);
    const cluster = dreamClusters[clusterIdx];
    const localAngle = Math.random() * Math.PI * 2;
    const localDist = 2.0 + Math.random() * 4.5;
    const posX = cluster.x + Math.cos(localAngle) * localDist;
    const posZ = cluster.z + Math.sin(localAngle) * localDist;
    const posY = cluster.y + (Math.random() - 0.5) * 2.0;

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
    wrapper.position.set(0, 3.0, 3.4);
    wrapper.scale.setScalar(0.25);
    scene.add(wrapper);

    const targetClusterIdx = isMine
        ? 0
        : Math.floor(Math.random() * dreamClusters.length);
    const spreadAngle = (Math.random() - 0.5) * Math.PI * 0.85;
    const targetDist = 13 + Math.random() * 14;
    const targetHeight = 3.4 + Math.random() * 5.0;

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

    if (isExploreMode) {
        controls.update();
    } else {
        camera.position.set(
            Math.sin(elapsed * 0.22) * 1.6,
            8.2 + Math.cos(elapsed * 0.28) * 0.35,
            23.5,
        );
        camera.lookAt(0, 5.0, 2);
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
                Math.abs(Math.sin(elapsed * 7 + a.bobOffset)) * 0.26;
            a.mesh.position.y = a.baseY + nodBounce;

            a.bubbleSprite.visible = true;
            const bScale = THREE.MathUtils.lerp(
                a.bubbleSprite.scale.x,
                0.88,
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
        if (distCluster > 4.0) {
            a.vx += (dxCluster / distCluster) * 0.0028;
            a.vz += (dzCluster / distCluster) * 0.0028;
        }

        a.baseY = THREE.MathUtils.lerp(a.baseY, myCluster.y, 0.01);

        const distTower = Math.hypot(a.mesh.position.x, a.mesh.position.z) || 1;
        if (distTower < 9.5) {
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

            if (d < 2.4) {
                const push = (2.4 - d) * 0.002;
                a.vx -= (dx / d) * push;
                a.vz -= (dz / d) * push;
                b.vx += (dx / d) * push;
                b.vz += (dz / d) * push;
            }

            const involvesMine = a.isMine || b.isMine;
            const chatChance = involvesMine ? 0.04 : 0.008;

            if (
                d < 3.8 &&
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
            a.baseY + Math.sin(elapsed * 1.8 + a.bobOffset) * 0.2;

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

function onWindowResize() {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
}

init();
