import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { ChevronDown, ChevronUp, Eye, MapPin, RotateCcw } from 'lucide-react';
import type {
  DepartmentId,
  DepartmentStatus,
  LiveExecutionState,
  NavPageId,
  ProductionProjectItem,
} from '../types/nexus';

interface Nexus3DCommandCenterProps {
  departments: DepartmentStatus[];
  projects: ProductionProjectItem[];
  liveExecution?: LiveExecutionState;
  onNavigate: (page: NavPageId) => void;
}

type CameraPreset = 'overview' | 'core' | 'ring' | 'follow';

const PRESET_VIEWS: Record<Exclude<CameraPreset, 'follow'>, { pos: [number, number, number]; target: [number, number, number] }> = {
  overview: { pos: [0, 7.6, 12.6], target: [0, 0.7, 0] },
  core: { pos: [0, 3.4, 5.8], target: [0, 1.3, 0] },
  ring: { pos: [8.8, 6.2, 8.8], target: [0, 0.5, 0] },
};

const PIPELINE_ORDER: DepartmentId[] = [
  'research',
  'compliance',
  'editorial',
  'translation_voice',
  'production',
  'qa',
  'publishing',
  'analytics',
];

// Module-scope reusable math helpers (zero GC inside animation loop)
const _tmpVec = new THREE.Vector3();
const _projVec = new THREE.Vector3();
const _beamStart = new THREE.Vector3(0, 1.65, 0);
const _beamEnd = new THREE.Vector3();
const _beamDir = new THREE.Vector3();
const _upVec = new THREE.Vector3(0, 1, 0);
const _tmpMat = new THREE.Matrix4();
const _tmpQuat = new THREE.Quaternion();
const _tmpScale = new THREE.Vector3(1, 1, 1);

function detectSoftwareWebGL(): boolean {
  const probeCanvas = document.createElement('canvas');
  const gl = probeCanvas.getContext('webgl2');
  if (!gl) return true;
  const ext = gl.getExtension('WEBGL_debug_renderer_info');
  const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
  const gpu = String(gl.getParameter(param));
  gl.getExtension('WEBGL_lose_context')?.loseContext();
  return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
}

function createProceduralGridTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#050811';
  ctx.fillRect(0, 0, 512, 512);

  ctx.strokeStyle = 'rgba(6, 182, 212, 0.16)';
  ctx.lineWidth = 1;
  const step = 32;
  for (let i = 0; i <= 512; i += step) {
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i, 512);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(0, i);
    ctx.lineTo(512, i);
    ctx.stroke();
  }

  ctx.strokeStyle = 'rgba(59, 130, 246, 0.28)';
  ctx.lineWidth = 2;
  ctx.strokeRect(0, 0, 512, 512);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(8, 8);
  return tex;
}

function createContactShadowTexture(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 256;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createRadialGradient(128, 128, 10, 128, 128, 120);
  grad.addColorStop(0, 'rgba(0, 0, 0, 0.72)');
  grad.addColorStop(0.6, 'rgba(6, 182, 212, 0.18)');
  grad.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 256, 256);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export function Nexus3DCommandCenter({
  departments,
  projects,
  liveExecution,
  onNavigate,
}: Nexus3DCommandCenterProps) {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const calloutRef = useRef<HTMLDivElement | null>(null);
  const departmentsRef = useRef(departments);
  const projectsRef = useRef(projects);
  const liveExecutionRef = useRef(liveExecution);
  const onNavigateRef = useRef(onNavigate);

  departmentsRef.current = departments;
  projectsRef.current = projects;
  liveExecutionRef.current = liveExecution;
  onNavigateRef.current = onNavigate;

  const [selectedDeptId, setSelectedDeptId] = useState<string>('executive');
  const [hoveredDeptName, setHoveredDeptName] = useState<string | null>(null);
  const [dockCollapsed, setDockCollapsed] = useState(false);
  const [autoRotate, setAutoRotate] = useState(true);
  const [webglLost, setWebglLost] = useState(false);
  const [cameraPreset, setCameraPreset] = useState<CameraPreset>('overview');

  const cameraPresetRef = useRef<CameraPreset>('overview');
  cameraPresetRef.current = cameraPreset;

  const presetTriggerRef = useRef<{
    active: boolean;
    pos: THREE.Vector3;
    target: THREE.Vector3;
  }>({
    active: false,
    pos: new THREE.Vector3(...PRESET_VIEWS.overview.pos),
    target: new THREE.Vector3(...PRESET_VIEWS.overview.target),
  });

  const autoRotateRef = useRef(autoRotate);
  autoRotateRef.current = autoRotate;

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const isSoftwareGl = detectSoftwareWebGL();
    const width = container.clientWidth || 960;
    const height = container.clientHeight || 520;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x050811);
    scene.fog = new THREE.FogExp2(0x050811, 0.022);

    const camera = new THREE.PerspectiveCamera(45, width / height, 0.1, 120);
    camera.position.set(...PRESET_VIEWS.overview.pos);

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: !isSoftwareGl,
        powerPreference: 'high-performance',
      });
    } catch {
      setWebglLost(true);
      return;
    }
    renderer.setSize(width, height);
    renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.15;
    renderer.shadowMap.enabled = !isSoftwareGl;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    container.innerHTML = '';
    container.appendChild(renderer.domElement);

    const handleContextLost = (e: Event) => {
      e.preventDefault();
      setWebglLost(true);
    };
    const handleContextRestored = () => setWebglLost(false);
    renderer.domElement.addEventListener('webglcontextlost', handleContextLost);
    renderer.domElement.addEventListener('webglcontextrestored', handleContextRestored);

    const pmrem = new THREE.PMREMGenerator(renderer);
    const envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environment = envTex;
    pmrem.dispose();

    const hemi = new THREE.HemisphereLight(0x38bdf8, 0x090d16, 0.65);
    scene.add(hemi);

    const keyLight = new THREE.DirectionalLight(0xe0f2fe, 1.5);
    keyLight.position.set(8, 12, 9);
    keyLight.castShadow = !isSoftwareGl;
    keyLight.shadow.mapSize.set(1024, 1024);
    keyLight.shadow.camera.near = 1;
    keyLight.shadow.camera.far = 36;
    const d = 12;
    keyLight.shadow.camera.left = -d;
    keyLight.shadow.camera.right = d;
    keyLight.shadow.camera.top = d;
    keyLight.shadow.camera.bottom = -d;
    keyLight.shadow.bias = -0.0005;
    keyLight.shadow.normalBias = 0.02;
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0x8b5cf6, 1.1);
    rimLight.position.set(-9, 6, -8);
    scene.add(rimLight);

    const gridTex = createProceduralGridTexture();
    gridTex.anisotropy = renderer.capabilities.getMaxAnisotropy();
    const floorMat = new THREE.MeshStandardMaterial({
      map: gridTex,
      roughness: 0.72,
      metalness: 0.25,
    });
    const floor = new THREE.Mesh(new THREE.CircleGeometry(22, 64), floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.receiveShadow = true;
    scene.add(floor);

    const shadowTex = createContactShadowTexture();
    const contactPlaneMat = new THREE.MeshBasicMaterial({
      map: shadowTex,
      transparent: true,
      depthWrite: false,
      opacity: 0.65,
    });

    // --- 1. EXECUTIVE CEO HOLOGRAM CORE ---
    const coreGroup = new THREE.Group();
    scene.add(coreGroup);

    const titaniumMat = new THREE.MeshStandardMaterial({
      color: 0x1e293b,
      metalness: 0.88,
      roughness: 0.22,
    });
    const cyanAccentMat = new THREE.MeshStandardMaterial({
      color: 0x06b6d4,
      emissive: 0x0891b2,
      emissiveIntensity: 0.85,
      metalness: 0.6,
      roughness: 0.25,
    });
    const violetAccentMat = new THREE.MeshStandardMaterial({
      color: 0x8b5cf6,
      emissive: 0x7c3aed,
      emissiveIntensity: 0.75,
      metalness: 0.65,
      roughness: 0.2,
    });
    const crystalDomeMat = new THREE.MeshPhysicalMaterial({
      color: 0xe0f2fe,
      metalness: 0.05,
      roughness: 0.08,
      transmission: isSoftwareGl ? 0 : 0.82,
      transparent: true,
      opacity: isSoftwareGl ? 0.24 : 0.9,
      ior: 1.5,
      thickness: 0.6,
      clearcoat: 1.0,
      depthWrite: false,
    });

    const coreContact = new THREE.Mesh(new THREE.PlaneGeometry(5.4, 5.4), contactPlaneMat);
    coreContact.rotation.x = -Math.PI / 2;
    coreContact.position.y = 0.02;
    coreGroup.add(coreContact);

    const baseLower = new THREE.Mesh(new THREE.CylinderGeometry(1.75, 2.05, 0.26, 8), titaniumMat);
    baseLower.position.y = 0.13;
    baseLower.castShadow = true;
    baseLower.receiveShadow = true;
    coreGroup.add(baseLower);

    const baseRing = new THREE.Mesh(new THREE.TorusGeometry(1.58, 0.045, 12, 48), cyanAccentMat);
    baseRing.rotation.x = Math.PI / 2;
    baseRing.position.y = 0.28;
    coreGroup.add(baseRing);

    const coreCrystal = new THREE.Mesh(new THREE.OctahedronGeometry(0.76, 1), cyanAccentMat);
    coreCrystal.position.y = 1.65;
    coreCrystal.castShadow = true;
    coreGroup.add(coreCrystal);

    const gimbal1 = new THREE.Mesh(new THREE.TorusGeometry(1.18, 0.035, 12, 64), titaniumMat);
    gimbal1.position.y = 1.65;
    coreGroup.add(gimbal1);

    const gimbal2 = new THREE.Mesh(new THREE.TorusGeometry(1.42, 0.028, 12, 64), violetAccentMat);
    gimbal2.position.y = 1.65;
    coreGroup.add(gimbal2);

    const dome = new THREE.Mesh(new THREE.SphereGeometry(1.02, 32, 24), crystalDomeMat);
    dome.position.y = 1.65;
    dome.renderOrder = 2;
    coreGroup.add(dome);

    const crownSpire = new THREE.Mesh(new THREE.ConeGeometry(0.24, 0.65, 6), titaniumMat);
    crownSpire.position.y = 3.05;
    coreGroup.add(crownSpire);

    // --- 2. 8 SPATIAL PIPELINE STATIONS + ASSEMBLY RAIL + SCANNER HALO ---
    const orbitalDepts = [...departmentsRef.current.filter((d) => d.id !== 'executive')].sort((a, b) => {
      const ia = PIPELINE_ORDER.indexOf(a.id);
      const ib = PIPELINE_ORDER.indexOf(b.id);
      return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
    });
    const orbitRadius = 5.6;

    // Circular Pipeline Assembly Rail connecting all 8 stations
    const assemblyRailMat = new THREE.MeshStandardMaterial({
      color: 0x0ea5e9,
      emissive: 0x0284c7,
      emissiveIntensity: 0.45,
      metalness: 0.7,
      roughness: 0.28,
    });
    const assemblyRail = new THREE.Mesh(new THREE.TorusGeometry(orbitRadius, 0.032, 10, 96), assemblyRailMat);
    assemblyRail.rotation.x = Math.PI / 2;
    assemblyRail.position.y = 0.16;
    scene.add(assemblyRail);

    const deptObjects: Array<{
      id: string;
      name: string;
      x: number;
      z: number;
      group: THREE.Group;
      prism: THREE.Mesh;
      ringMat: THREE.MeshStandardMaterial;
      haloMesh: THREE.Mesh;
      haloMat: THREE.MeshStandardMaterial;
      curve: THREE.CatmullRomCurve3;
    }> = [];
    const raycastTargets: THREE.Mesh[] = [];

    const hitBoxGeo = new THREE.CylinderGeometry(0.95, 0.95, 2.0, 8);
    const hitBoxMat = new THREE.MeshBasicMaterial({ visible: false });

    orbitalDepts.forEach((dept, idx) => {
      const angle = (idx / Math.max(1, orbitalDepts.length)) * Math.PI * 2 - Math.PI / 2;
      const x = Math.cos(angle) * orbitRadius;
      const z = Math.sin(angle) * orbitRadius;

      const dGroup = new THREE.Group();
      dGroup.position.set(x, 0, z);
      scene.add(dGroup);

      const dContact = new THREE.Mesh(new THREE.PlaneGeometry(2.3, 2.3), contactPlaneMat);
      dContact.rotation.x = -Math.PI / 2;
      dContact.position.y = 0.02;
      dGroup.add(dContact);

      const plinth = new THREE.Mesh(new THREE.CylinderGeometry(0.68, 0.8, 0.24, 6), titaniumMat);
      plinth.position.y = 0.12;
      plinth.castShadow = true;
      plinth.receiveShadow = true;
      dGroup.add(plinth);

      const ringMat = new THREE.MeshStandardMaterial({
        color: 0x06b6d4,
        emissive: 0x06b6d4,
        emissiveIntensity: 0.75,
        roughness: 0.3,
        metalness: 0.5,
      });
      const statusRing = new THREE.Mesh(new THREE.TorusGeometry(0.58, 0.032, 10, 32), ringMat);
      statusRing.rotation.x = Math.PI / 2;
      statusRing.position.y = 0.25;
      dGroup.add(statusRing);

      const haloMat = new THREE.MeshStandardMaterial({
        color: 0x22d3ee,
        emissive: 0x06b6d4,
        emissiveIntensity: 0.2,
        transparent: true,
        opacity: 0.22,
        roughness: 0.2,
        metalness: 0.4,
      });
      const haloMesh = new THREE.Mesh(new THREE.TorusGeometry(0.86, 0.042, 12, 36), haloMat);
      haloMesh.rotation.x = Math.PI / 2;
      haloMesh.position.y = 0.09;
      dGroup.add(haloMesh);

      const prism = new THREE.Mesh(new THREE.IcosahedronGeometry(0.36, 0), ringMat);
      prism.position.y = 0.98;
      prism.castShadow = true;
      dGroup.add(prism);

      const capRing = new THREE.Mesh(new THREE.TorusGeometry(0.46, 0.02, 8, 24), titaniumMat);
      capRing.rotation.x = Math.PI / 2;
      capRing.position.y = 1.48;
      dGroup.add(capRing);

      const hitMesh = new THREE.Mesh(hitBoxGeo, hitBoxMat);
      hitMesh.position.y = 0.98;
      hitMesh.layers.set(1);
      hitMesh.userData = { deptId: dept.id, deptName: dept.name, targetPage: dept.targetPage };
      dGroup.add(hitMesh);
      raycastTargets.push(hitMesh);

      const curve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(x * 0.85, 0.18, z * 0.85),
        new THREE.Vector3(x * 0.52, 0.85, z * 0.52),
        new THREE.Vector3(x * 0.24, 1.45, z * 0.24),
      ]);
      const tubeGeo = new THREE.TubeGeometry(curve, 24, 0.025, 8, false);
      const tubeMat = new THREE.MeshStandardMaterial({
        color: 0x1e3a5f,
        emissive: 0x0e7490,
        emissiveIntensity: 0.4,
        roughness: 0.4,
        metalness: 0.6,
      });
      const tube = new THREE.Mesh(tubeGeo, tubeMat);
      scene.add(tube);

      deptObjects.push({
        id: dept.id,
        name: dept.name,
        x,
        z,
        group: dGroup,
        prism,
        ringMat,
        haloMesh,
        haloMat,
        curve,
      });
    });

    // --- 2b. TRAVELING 3D PRODUCTION POD & CORE-TO-STATION ENERGY BEAM ---
    const podGroup = new THREE.Group();
    podGroup.position.set(0, 2.35, 2.1);
    scene.add(podGroup);

    const podChassisMat = new THREE.MeshStandardMaterial({
      color: 0x0f172a,
      metalness: 0.88,
      roughness: 0.18,
    });
    const podCoreMat = new THREE.MeshStandardMaterial({
      color: 0x34d399,
      emissive: 0x10b981,
      emissiveIntensity: 1.45,
      metalness: 0.3,
      roughness: 0.2,
    });
    const podRing = new THREE.Mesh(new THREE.TorusGeometry(0.32, 0.055, 12, 28), podChassisMat);
    podRing.rotation.x = Math.PI / 2;
    podGroup.add(podRing);

    const podCore = new THREE.Mesh(new THREE.OctahedronGeometry(0.21, 1), podCoreMat);
    podGroup.add(podCore);

    const podHalo = new THREE.Mesh(new THREE.TorusGeometry(0.45, 0.02, 8, 24), cyanAccentMat);
    podGroup.add(podHalo);

    const beamMat = new THREE.MeshBasicMaterial({
      color: 0x22d3ee,
      transparent: true,
      opacity: 0.72,
    });
    const energyBeam = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.032, 1, 12), beamMat);
    energyBeam.visible = false;
    scene.add(energyBeam);

    // --- 3. INSTANCED DATA PACKETS ALONG CONDUITS ---
    const packetsPerConduit = 3;
    const totalPackets = Math.max(1, deptObjects.length * packetsPerConduit);
    const packetGeo = new THREE.SphereGeometry(0.065, 10, 10);
    const packetMat = new THREE.MeshBasicMaterial({ color: 0x38bdf8 });
    const packetMesh = new THREE.InstancedMesh(packetGeo, packetMat, totalPackets);
    packetMesh.frustumCulled = false;
    scene.add(packetMesh);

    // --- 4. 3D PRODUCTION STATUS PILLARS (Outer Telemetry Arc) ---
    const statusPillarSpecs = [
      { key: 'queued', color: 0x38bdf8, x: -3.2, z: -7.6 },
      { key: 'rendering', color: 0x8b5cf6, x: -1.1, z: -8.1 },
      { key: 'qa', color: 0x10b981, x: 1.1, z: -8.1 },
      { key: 'published', color: 0x06b6d4, x: 3.2, z: -7.6 },
    ];
    const pillarMeshes: Array<{ key: string; mesh: THREE.Mesh; currentH: number }> = [];

    statusPillarSpecs.forEach((spec) => {
      const pBase = new THREE.Mesh(new THREE.CylinderGeometry(0.36, 0.42, 0.14, 16), titaniumMat);
      pBase.position.set(spec.x, 0.07, spec.z);
      scene.add(pBase);

      const pGeo = new THREE.CylinderGeometry(0.24, 0.24, 1, 16);
      pGeo.translate(0, 0.5, 0);
      const pMat = new THREE.MeshStandardMaterial({
        color: spec.color,
        emissive: spec.color,
        emissiveIntensity: 0.55,
        roughness: 0.25,
        metalness: 0.5,
      });
      const pMesh = new THREE.Mesh(pGeo, pMat);
      pMesh.position.set(spec.x, 0.14, spec.z);
      pMesh.scale.y = 0.6;
      scene.add(pMesh);
      pillarMeshes.push({ key: spec.key, mesh: pMesh, currentH: 0.6 });
    });

    // --- 5. CONTROLS & RAYCASTING ---
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = !isSoftwareGl;
    controls.dampingFactor = 0.06;
    controls.minDistance = 4;
    controls.maxDistance = 24;
    controls.maxPolarAngle = Math.PI / 2 - 0.05;
    controls.target.set(...PRESET_VIEWS.overview.target);

    controls.addEventListener('start', () => {
      presetTriggerRef.current.active = false;
    });

    const raycaster = new THREE.Raycaster();
    raycaster.layers.set(1);
    const pointer = new THREE.Vector2();
    let lastMoveCheck = 0;

    const updatePointer = (e: PointerEvent) => {
      const rect = renderer.domElement.getBoundingClientRect();
      pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
    };

    const handlePointerMove = (e: PointerEvent) => {
      const now = performance.now();
      if (now - lastMoveCheck < 50) return;
      lastMoveCheck = now;
      updatePointer(e);
      raycaster.setFromCamera(pointer, camera);
      const hits = raycaster.intersectObjects(raycastTargets, false);
      if (hits.length > 0) {
        const deptName = hits[0].object.userData.deptName as string;
        setHoveredDeptName(deptName);
        renderer.domElement.style.cursor = 'pointer';
      } else {
        setHoveredDeptName(null);
        renderer.domElement.style.cursor = 'grab';
      }
    };

    const handleClick = (e: MouseEvent) => {
      const rect = renderer.domElement.getBoundingClientRect();
      pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointer, camera);
      const hits = raycaster.intersectObjects(raycastTargets, false);
      if (hits.length > 0) {
        const { deptId, targetPage } = hits[0].object.userData as {
          deptId: string;
          targetPage: NavPageId;
        };
        setSelectedDeptId(deptId);
        if (targetPage) onNavigateRef.current(targetPage);
      }
    };

    renderer.domElement.addEventListener('pointermove', handlePointerMove);
    renderer.domElement.addEventListener('click', handleClick);

    const handleResize = () => {
      if (!container) return;
      const w = container.clientWidth || 960;
      const h = container.clientHeight || 520;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    };
    window.addEventListener('resize', handleResize);

    if (!isSoftwareGl) {
      renderer.compile(scene, camera);
    }

    const clock = new THREE.Clock();
    let frameId = 0;
    let disposed = false;

    function afterDraw(cb: () => void) {
      const gl = renderer.getContext() as WebGL2RenderingContext;
      const sync = gl.fenceSync ? gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0) : null;
      gl.flush();
      const poll = () => {
        if (disposed) {
          if (sync) gl.deleteSync(sync);
          return;
        }
        const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
        if (sync && state === gl.UNSIGNALED) {
          frameId = window.setTimeout(poll, 5);
        } else {
          if (sync) gl.deleteSync(sync);
          frameId = window.setTimeout(cb, 80);
        }
      };
      frameId = window.setTimeout(poll, 5);
    }

    function tick() {
      if (disposed) return;
      const delta = Math.min(0.05, clock.getDelta());
      const elapsed = clock.getElapsedTime();

      const liveExec = liveExecutionRef.current;
      const isRunning = liveExec?.status === 'running';
      const activeDeptId = isRunning ? liveExec.currentDepartment : null;

      // Core hologram kinematics
      coreCrystal.rotation.y += delta * (isRunning ? 1.25 : 0.55);
      coreCrystal.position.y = 1.65 + Math.sin(elapsed * 1.6) * 0.08;
      gimbal1.rotation.x += delta * (isRunning ? 0.85 : 0.4);
      gimbal1.rotation.y += delta * (isRunning ? 0.75 : 0.35);
      gimbal2.rotation.y -= delta * (isRunning ? 0.9 : 0.45);
      gimbal2.rotation.z += delta * 0.25;

      const activeStationObj = activeDeptId
        ? deptObjects.find((obj) => obj.id === activeDeptId) || null
        : null;

      // Department modules & scanner halos sync with live status + liveExecution
      const currentDepts = departmentsRef.current;
      deptObjects.forEach((obj, idx) => {
        const live = currentDepts.find((d) => d.id === obj.id);
        const stepRec = liveExec?.steps.find((s) => s.department === obj.id);
        const isCurrentStation = activeDeptId === obj.id;

        const st = live?.status || 'idle';
        if (isCurrentStation) {
          obj.ringMat.color.setHex(0x34d399);
          obj.ringMat.emissive.setHex(0x10b981);
          obj.ringMat.emissiveIntensity = 1.4;
          obj.haloMat.color.setHex(0x34d399);
          obj.haloMat.emissive.setHex(0x10b981);
          obj.haloMat.emissiveIntensity = 1.4;
          obj.haloMat.opacity = 0.92;
          obj.haloMesh.position.y = THREE.MathUtils.damp(obj.haloMesh.position.y, 0.72 + Math.sin(elapsed * 4) * 0.14, 8, delta);
        } else if (stepRec?.status === 'completed') {
          obj.ringMat.color.setHex(0x10b981);
          obj.ringMat.emissive.setHex(0x059669);
          obj.ringMat.emissiveIntensity = 0.85;
          obj.haloMat.color.setHex(0x10b981);
          obj.haloMat.emissive.setHex(0x059669);
          obj.haloMat.emissiveIntensity = 0.45;
          obj.haloMat.opacity = 0.45;
          obj.haloMesh.position.y = THREE.MathUtils.damp(obj.haloMesh.position.y, 0.1, 8, delta);
        } else if (st === 'error' || stepRec?.status === 'failed') {
          obj.ringMat.color.setHex(0xf43f5e);
          obj.ringMat.emissive.setHex(0xe11d48);
          obj.ringMat.emissiveIntensity = 1.0;
          obj.haloMat.color.setHex(0xf43f5e);
          obj.haloMat.opacity = 0.6;
          obj.haloMesh.position.y = THREE.MathUtils.damp(obj.haloMesh.position.y, 0.16, 8, delta);
        } else if (st === 'warning') {
          obj.ringMat.color.setHex(0xf59e0b);
          obj.ringMat.emissive.setHex(0xd97706);
          obj.ringMat.emissiveIntensity = 0.8;
          obj.haloMat.opacity = 0.2;
          obj.haloMesh.position.y = THREE.MathUtils.damp(obj.haloMesh.position.y, 0.09, 8, delta);
        } else {
          obj.ringMat.color.setHex(st === 'active' ? 0x06b6d4 : 0x38bdf8);
          obj.ringMat.emissive.setHex(st === 'active' ? 0x06b6d4 : 0x0369a1);
          obj.ringMat.emissiveIntensity = st === 'active' ? 1.0 : 0.65;
          obj.haloMat.color.setHex(0x22d3ee);
          obj.haloMat.opacity = 0.18;
          obj.haloMesh.position.y = THREE.MathUtils.damp(obj.haloMesh.position.y, 0.09, 8, delta);
        }
        obj.prism.rotation.y += delta * (isCurrentStation ? 2.8 : st === 'active' ? 1.5 : 0.45);
        obj.prism.position.y = 0.98 + Math.sin(elapsed * 2 + idx * 0.7) * (isCurrentStation ? 0.12 : 0.06);
      });

      // Traveling 3D Production Pod kinematics
      const targetPodX = activeStationObj
        ? activeStationObj.x
        : Math.cos(elapsed * 0.55) * 2.25;
      const targetPodY = activeStationObj
        ? 1.98 + Math.sin(elapsed * 3.5) * 0.08
        : 2.38 + Math.sin(elapsed * 1.4) * 0.12;
      const targetPodZ = activeStationObj
        ? activeStationObj.z
        : Math.sin(elapsed * 0.55) * 2.25;

      podGroup.position.x = THREE.MathUtils.damp(podGroup.position.x, targetPodX, 5.5, delta);
      podGroup.position.y = THREE.MathUtils.damp(podGroup.position.y, targetPodY, 5.5, delta);
      podGroup.position.z = THREE.MathUtils.damp(podGroup.position.z, targetPodZ, 5.5, delta);
      podCore.rotation.y += delta * (isRunning ? 3.2 : 1.0);
      podHalo.rotation.x += delta * 1.6;
      podHalo.rotation.y += delta * 1.2;

      if (isRunning && activeStationObj) {
        podCoreMat.color.setHex(0x34d399);
        podCoreMat.emissive.setHex(0x10b981);
        _beamEnd.set(activeStationObj.x, 1.15, activeStationObj.z);
        _beamDir.subVectors(_beamEnd, _beamStart);
        const len = _beamDir.length();
        energyBeam.visible = true;
        energyBeam.position.copy(_beamStart).addScaledVector(_beamDir, 0.5);
        energyBeam.scale.set(1, len, 1);
        energyBeam.quaternion.setFromUnitVectors(_upVec, _beamDir.normalize());
      } else {
        podCoreMat.color.setHex(0x38bdf8);
        podCoreMat.emissive.setHex(0x0284c7);
        energyBeam.visible = false;
      }

      // Project floating 3D callout position right above pod / active station (zero React re-renders)
      if (calloutRef.current) {
        if (isRunning && activeStationObj) {
          _projVec.set(podGroup.position.x, podGroup.position.y + 0.58, podGroup.position.z);
          _projVec.project(camera);
          const cw = mountRef.current?.clientWidth || 960;
          const ch = mountRef.current?.clientHeight || 520;
          const px = Math.max(120, Math.min(cw - 120, (_projVec.x * 0.5 + 0.5) * cw));
          const py = Math.max(70, Math.min(ch - 95, (-_projVec.y * 0.5 + 0.5) * ch));
          calloutRef.current.style.opacity = _projVec.z < 1 ? '1' : '0';
          calloutRef.current.style.transform = `translate3d(${px}px, ${py}px, 0) translate(-50%, -100%)`;
        } else {
          calloutRef.current.style.opacity = '0';
        }
      }

      // Data packet traversal along curved conduits
      let instIdx = 0;
      const packetSpeed = isRunning ? 0.56 : 0.28;
      deptObjects.forEach((obj, dIdx) => {
        for (let p = 0; p < packetsPerConduit; p++) {
          const t = (elapsed * packetSpeed + dIdx * 0.13 + p / packetsPerConduit) % 1;
          obj.curve.getPointAt(t, _tmpVec);
          _tmpMat.compose(_tmpVec, _tmpQuat, _tmpScale);
          packetMesh.setMatrixAt(instIdx++, _tmpMat);
        }
      });
      packetMesh.instanceMatrix.needsUpdate = true;

      // 3D Production Status Pillars driven by live project counts
      const projs = projectsRef.current;
      const counts: Record<string, number> = {
        queued: projs.filter((p) => p.status === 'queued' || p.status === 'analyzing').length,
        rendering: projs.filter((p) => ['scripting', 'voicing', 'rendering'].includes(p.status)).length,
        qa: projs.filter((p) => p.qaResult?.passed || p.status === 'ready_to_publish').length,
        published: projs.filter((p) => p.status === 'scheduled' || p.status === 'published').length,
      };
      pillarMeshes.forEach((pm) => {
        const targetH = Math.min(3.4, 0.55 + (counts[pm.key] || 0) * 0.45);
        pm.currentH = THREE.MathUtils.damp(pm.currentH, targetH, 6, delta);
        pm.mesh.scale.y = pm.currentH;
      });

      // Follow active station camera preset OR static camera preset transitions
      if (cameraPresetRef.current === 'follow' && activeStationObj) {
        const followTargetX = activeStationObj.x * 0.72;
        const followTargetZ = activeStationObj.z * 0.72;
        const followCamX = activeStationObj.x * 1.72 + 2.1;
        const followCamZ = activeStationObj.z * 1.72 + 2.1;
        camera.position.x = THREE.MathUtils.damp(camera.position.x, followCamX, 3.8, delta);
        camera.position.y = THREE.MathUtils.damp(camera.position.y, 4.6, 3.8, delta);
        camera.position.z = THREE.MathUtils.damp(camera.position.z, followCamZ, 3.8, delta);
        controls.target.x = THREE.MathUtils.damp(controls.target.x, followTargetX, 4.5, delta);
        controls.target.y = THREE.MathUtils.damp(controls.target.y, 1.0, 4.5, delta);
        controls.target.z = THREE.MathUtils.damp(controls.target.z, followTargetZ, 4.5, delta);
      } else if (presetTriggerRef.current.active) {
        camera.position.x = THREE.MathUtils.damp(camera.position.x, presetTriggerRef.current.pos.x, 5, delta);
        camera.position.y = THREE.MathUtils.damp(camera.position.y, presetTriggerRef.current.pos.y, 5, delta);
        camera.position.z = THREE.MathUtils.damp(camera.position.z, presetTriggerRef.current.pos.z, 5, delta);
        controls.target.x = THREE.MathUtils.damp(controls.target.x, presetTriggerRef.current.target.x, 5, delta);
        controls.target.y = THREE.MathUtils.damp(controls.target.y, presetTriggerRef.current.target.y, 5, delta);
        controls.target.z = THREE.MathUtils.damp(controls.target.z, presetTriggerRef.current.target.z, 5, delta);
        if (camera.position.distanceTo(presetTriggerRef.current.pos) < 0.05) {
          presetTriggerRef.current.active = false;
        }
      }

      controls.autoRotate =
        !isSoftwareGl &&
        autoRotateRef.current &&
        cameraPresetRef.current !== 'follow' &&
        !presetTriggerRef.current.active;
      controls.autoRotateSpeed = isRunning ? 0.95 : 0.65;
      controls.update();

      renderer.render(scene, camera);

      if (isSoftwareGl) {
        afterDraw(tick);
      } else {
        frameId = requestAnimationFrame(tick);
      }
    }

    if (isSoftwareGl) {
      tick();
    } else {
      frameId = requestAnimationFrame(tick);
    }

    return () => {
      disposed = true;
      cancelAnimationFrame(frameId);
      clearTimeout(frameId);
      window.removeEventListener('resize', handleResize);
      renderer.domElement.removeEventListener('pointermove', handlePointerMove);
      renderer.domElement.removeEventListener('click', handleClick);
      renderer.domElement.removeEventListener('webglcontextlost', handleContextLost);
      renderer.domElement.removeEventListener('webglcontextrestored', handleContextRestored);
      controls.dispose();
      scene.traverse((obj) => {
        if (obj instanceof THREE.Mesh || obj instanceof THREE.Line || obj instanceof THREE.Points) {
          obj.geometry?.dispose();
          const mat = obj.material;
          if (Array.isArray(mat)) {
            mat.forEach((m) => m.dispose());
          } else if (mat) {
            mat.dispose();
          }
        }
      });
      envTex.dispose();
      gridTex.dispose();
      shadowTex.dispose();
      renderer.dispose();
    };
  }, []);

  const applyPreset = (preset: CameraPreset) => {
    setCameraPreset(preset);
    if (preset === 'follow') {
      presetTriggerRef.current.active = false;
      return;
    }
    const view = PRESET_VIEWS[preset];
    presetTriggerRef.current.pos.set(...view.pos);
    presetTriggerRef.current.target.set(...view.target);
    presetTriggerRef.current.active = true;
  };

  const selectedDept = departments.find((d) => d.id === selectedDeptId) || departments[0];
  const isRunning = liveExecution?.status === 'running';

  return (
    <div className="relative w-full h-[500px] md:h-[560px] rounded-2xl overflow-hidden border border-white/10 bg-[#050811]">
      {/* Isolated WebGL Container */}
      <div ref={mountRef} className="w-full h-full" />

      {/* Dynamic 3D Projected Station Callout during active execution */}
      <div
        ref={calloutRef}
        className="pointer-events-none absolute top-0 left-0 z-10 w-64 rounded-xl border border-emerald-400/50 bg-[#061224]/95 px-3 py-2 text-xs shadow-2xl transition-opacity duration-200"
        style={{ opacity: 0 }}
      >
        <div className="flex items-center justify-between gap-2 text-[11px] font-mono text-emerald-300">
          <span className="inline-flex items-center gap-1 truncate">
            <MapPin className="h-3 w-3 shrink-0" />
            {liveExecution?.currentLocation}
          </span>
          <span className="tabular-nums shrink-0">{liveExecution?.progressPct ?? 0}%</span>
        </div>
        <p className="mt-1 line-clamp-2 text-[11px] text-white">{liveExecution?.currentAction}</p>
      </div>

      {webglLost && (
        <div className="absolute inset-0 flex flex-col items-center justify-center bg-[#050811]/95 text-slate-300 gap-3">
          <p className="text-sm font-medium">WebGL 3D Viewport tạm ngưng để phục hồi ngữ cảnh đồ họa.</p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="px-4 py-2 text-xs font-medium bg-cyan-500 text-slate-950 rounded-lg"
          >
            Tải lại Viewport 3D
          </button>
        </div>
      )}

      {/* Top-Left HUD: Live Location & Activity */}
      <div className="pointer-events-none absolute top-4 left-4 z-10 flex flex-col gap-2 max-w-md">
        <div className="px-3.5 py-2.5 rounded-xl bg-[#070c1a]/90 border border-white/10">
          <p className="text-[11px] font-medium text-cyan-400">
            {isRunning ? 'Dây chuyền 3D Đang Vận Hành Trực Tiếp' : 'Lõi Điều Hành Không Gian 3D'}
          </p>
          <p className="text-sm font-display font-semibold text-white">
            {hoveredDeptName ||
              (isRunning ? liveExecution?.currentLocation : selectedDept?.name) ||
              'Ban Giám Đốc Điều Hành'}
          </p>
          {liveExecution && liveExecution.status !== 'idle' && (
            <p className="mt-1 text-[11px] text-slate-300 line-clamp-2">
              {liveExecution.currentAction} ({liveExecution.progressPct}%)
            </p>
          )}
        </div>
      </div>

      {/* Collapsible Bottom Control Dock (Zero backdrop-blur over WebGL) */}
      <div className="absolute bottom-3 left-1/2 -translate-x-1/2 z-10 flex flex-col items-center max-w-[95vw]">
        <button
          type="button"
          onClick={() => setDockCollapsed((v) => !v)}
          className="mb-1.5 px-3 py-1 rounded-t-lg bg-[#090f20]/95 border border-white/15 text-[11px] font-medium text-slate-300 hover:text-white flex items-center gap-1.5 whitespace-nowrap"
        >
          {dockCollapsed ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
          <span>{dockCollapsed ? 'Hiện điều khiển & Trạm 3D' : 'Thu gọn điều khiển'}</span>
        </button>

        {!dockCollapsed && (
          <div className="px-3 py-2.5 rounded-xl bg-[#080d1c]/95 border border-white/15 flex flex-col items-center gap-2 max-w-[94vw]">
            {/* 8-Station Live Pipeline Rail */}
            {liveExecution?.steps && liveExecution.steps.length > 0 && (
              <div className="flex flex-wrap items-center justify-center gap-1.5">
                {liveExecution.steps.map((step) => (
                  <button
                    key={step.department}
                    type="button"
                    onClick={() => setSelectedDeptId(step.department)}
                    title={`${step.locationName}: ${step.detail}`}
                    className={`px-2 py-1 rounded-md font-mono text-[10px] border transition-colors whitespace-nowrap ${
                      step.status === 'running'
                        ? 'border-emerald-400 bg-emerald-500/25 text-emerald-200 font-semibold'
                        : step.status === 'completed'
                          ? 'border-cyan-500/40 bg-cyan-500/15 text-cyan-200'
                          : step.status === 'failed'
                            ? 'border-rose-500/50 bg-rose-500/20 text-rose-200'
                            : 'border-white/10 bg-black/40 text-slate-400 hover:text-white'
                    }`}
                  >
                    {step.index + 1}. {step.locationName.split(' (')[0]}
                  </button>
                ))}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-center gap-2">
              <div className="flex items-center gap-1 p-0.5 bg-black/40 rounded-lg border border-white/10">
                {(['overview', 'core', 'ring', 'follow'] as CameraPreset[]).map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => applyPreset(preset)}
                    className={`px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                      cameraPreset === preset
                        ? 'bg-cyan-500 text-slate-950'
                        : 'text-slate-300 hover:text-white'
                    }`}
                  >
                    {preset === 'overview'
                      ? 'Toàn cảnh'
                      : preset === 'core'
                        ? 'Lõi CEO'
                        : preset === 'ring'
                          ? 'Vành đai'
                          : 'Theo dõi xử lý'}
                  </button>
                ))}
              </div>

              <button
                type="button"
                onClick={() => setAutoRotate((r) => !r)}
                className={`px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors whitespace-nowrap shrink-0 flex items-center gap-1.5 ${
                  autoRotate
                    ? 'border-cyan-500/40 bg-cyan-500/15 text-cyan-300'
                    : 'border-white/10 bg-white/5 text-slate-300 hover:text-white'
                }`}
              >
                <Eye className="w-3.5 h-3.5" />
                <span>{autoRotate ? 'Tự xoay: Bật' : 'Tự xoay: Tắt'}</span>
              </button>

              <button
                type="button"
                onClick={() => applyPreset('overview')}
                className="px-2.5 py-1.5 text-xs font-medium rounded-lg border border-white/10 bg-white/5 text-slate-300 hover:text-white whitespace-nowrap shrink-0 flex items-center gap-1"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Đặt lại góc nhìn</span>
              </button>

              {selectedDept && (
                <button
                  type="button"
                  onClick={() => onNavigate(selectedDept.targetPage)}
                  className="px-3 py-1.5 text-xs font-medium rounded-lg bg-violet-600 hover:bg-violet-500 text-white whitespace-nowrap shrink-0 transition-colors"
                >
                  Mở {selectedDept.name}
                </button>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
