import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

export type ObservatoryLayoutMode = 'constellation' | 'sphere' | 'timeline';

export type ObservatoryNodeType = 'paper' | 'domain' | 'topic' | 'concept';

export type ObservatoryEdgeRelation =
  | 'belongs_to_domain'
  | 'covers_topic'
  | 'extracts_concept'
  | 'shared_topic'
  | 'shared_concept'
  | 'same_domain';

export interface ObservatoryGraphNode {
  id: string;
  label: string;
  fullLabel: string;
  type: ObservatoryNodeType;
  domain: string;
  domainLabel: string;
  weight: number;
  degree: number;
  color: string;
  documentId?: number;
  publicationYear?: number | null;
  authors?: string[];
  abstract?: string;
  status?: string;
  pageCount?: number;
  indexedChunkCount?: number;
  detail?: string;
}

export interface ObservatoryGraphEdge {
  source: string;
  target: string;
  relation: ObservatoryEdgeRelation;
  label: string;
  strength: number;
}

export interface ObservatoryHoverInfo {
  node: ObservatoryGraphNode;
  x: number;
  y: number;
}

export interface ResearchLabHandle {
  getCameraPosition: () => { x: number; y: number; z: number };
  setCameraTarget: (x: number, y: number, z: number, targetX?: number, targetY?: number, targetZ?: number) => void;
  focusNode: (nodeId: string) => boolean;
  resetCamera: () => void;
}

interface ResearchLabCanvasProps {
  nodes: ObservatoryGraphNode[];
  edges: ObservatoryGraphEdge[];
  layout: ObservatoryLayoutMode;
  selectedNodeId: string | null;
  highlightedNodeIds: Set<string> | null;
  showLabels: boolean;
  accentColor: string;
  onSelectNode: (node: ObservatoryGraphNode | null) => void;
  onHoverNode?: (info: ObservatoryHoverInfo | null) => void;
}

const DEFAULT_CAM_POS = new THREE.Vector3(0, 8.5, 19.5);
const DEFAULT_TARGET = new THREE.Vector3(0, 0.8, 0);

// Scratch math helpers outside render loop
const _dir = new THREE.Vector3();
const _color = new THREE.Color();

function detectSoftwareGl(): boolean {
  try {
    const gl = document.createElement('canvas').getContext('webgl2');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param));
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return true;
  }
}

function hashSeed(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0) / 4294967295;
}

function createDeckTextures(maxAnisotropy: number) {
  const size = 512;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#0c111d';
  ctx.fillRect(0, 0, size, size);

  ctx.strokeStyle = 'rgba(130, 152, 196, 0.13)';
  ctx.lineWidth = 2;
  for (let i = 0; i <= 4; i++) {
    const p = (i * size) / 4;
    ctx.beginPath();
    ctx.moveTo(p, 0);
    ctx.lineTo(p, size);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(0, p);
    ctx.lineTo(size, p);
    ctx.stroke();
  }
  ctx.strokeStyle = 'rgba(160, 180, 220, 0.05)';
  ctx.lineWidth = 1;
  for (let i = 0; i <= 16; i++) {
    const p = (i * size) / 16;
    ctx.beginPath();
    ctx.moveTo(p, 0);
    ctx.lineTo(p, size);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(0, p);
    ctx.lineTo(size, p);
    ctx.stroke();
  }

  const albedoTex = new THREE.CanvasTexture(canvas);
  albedoTex.colorSpace = THREE.SRGBColorSpace;
  albedoTex.wrapS = THREE.RepeatWrapping;
  albedoTex.wrapT = THREE.RepeatWrapping;
  albedoTex.repeat.set(14, 14);
  albedoTex.anisotropy = maxAnisotropy;
  return albedoTex;
}

function createLabelSprite(text: string, colorHex: string, isPrimary: boolean): THREE.Sprite {
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d')!;
  const fontSize = isPrimary ? 26 : 22;
  const font = `${isPrimary ? '600' : '500'} ${fontSize}px Inter, system-ui, -apple-system, sans-serif`;
  ctx.font = font;
  const metrics = ctx.measureText(text);
  const padX = 18;
  const w = Math.min(512, Math.max(96, Math.ceil(metrics.width + padX * 2)));
  const h = isPrimary ? 48 : 42;
  canvas.width = w;
  canvas.height = h;

  ctx.clearRect(0, 0, w, h);
  // Crisp rounded dark pill behind text for high readability
  const r = 10;
  ctx.fillStyle = isPrimary ? 'rgba(11, 15, 26, 0.90)' : 'rgba(15, 21, 36, 0.82)';
  ctx.strokeStyle = isPrimary ? colorHex : 'rgba(255, 255, 255, 0.16)';
  ctx.lineWidth = isPrimary ? 2.5 : 1.5;
  ctx.beginPath();
  ctx.moveTo(r, 2);
  ctx.lineTo(w - r, 2);
  ctx.quadraticCurveTo(w - 2, 2, w - 2, r);
  ctx.lineTo(w - 2, h - r);
  ctx.quadraticCurveTo(w - 2, h - 2, w - r, h - 2);
  ctx.lineTo(r, h - 2);
  ctx.quadraticCurveTo(2, h - 2, 2, h - r);
  ctx.lineTo(2, r);
  ctx.quadraticCurveTo(2, 2, r, 2);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  ctx.font = font;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = isPrimary ? '#ffffff' : '#e2e8f0';
  ctx.fillText(text, w / 2, h / 2 + 1, w - padX);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;

  const mat = new THREE.SpriteMaterial({
    map: tex,
    transparent: true,
    depthTest: false,
    depthWrite: false,
  });
  const sprite = new THREE.Sprite(mat);
  const scaleFactor = isPrimary ? 0.0115 : 0.009;
  sprite.scale.set(w * scaleFactor, h * scaleFactor, 1);
  sprite.renderOrder = 10;
  return sprite;
}

/**
 * Deterministic 3D layout engine using real domains, topics, concepts, and publication years.
 */
function computeNodePositions(
  nodes: ObservatoryGraphNode[],
  edges: ObservatoryGraphEdge[],
  layout: ObservatoryLayoutMode
): Map<string, THREE.Vector3> {
  const posMap = new Map<string, THREE.Vector3>();
  if (nodes.length === 0) return posMap;

  const domainNodes = nodes.filter((n) => n.type === 'domain');
  const paperNodes = nodes.filter((n) => n.type === 'paper');
  const topicNodes = nodes.filter((n) => n.type === 'topic');
  const conceptNodes = nodes.filter((n) => n.type === 'concept');

  const adj = new Map<string, string[]>();
  for (const e of edges) {
    if (!adj.has(e.source)) adj.set(e.source, []);
    if (!adj.has(e.target)) adj.set(e.target, []);
    adj.get(e.source)!.push(e.target);
    adj.get(e.target)!.push(e.source);
  }

  if (layout === 'sphere') {
    const ordered = [...domainNodes, ...paperNodes, ...topicNodes, ...conceptNodes];
    const total = ordered.length;
    ordered.forEach((node, idx) => {
      const phi = Math.acos(1 - (2 * (idx + 0.5)) / Math.max(total, 1));
      const theta = Math.PI * (1 + Math.sqrt(5)) * idx;
      const radius =
        node.type === 'domain'
          ? 2.8 + domainNodes.length * 0.35
          : node.type === 'paper'
            ? 6.2 + Math.min(4, total * 0.04)
            : 8.8 + Math.min(5, total * 0.05);
      posMap.set(
        node.id,
        new THREE.Vector3(
          radius * Math.sin(phi) * Math.cos(theta),
          radius * Math.cos(phi) * 0.72 + 1.2,
          radius * Math.sin(phi) * Math.sin(theta)
        )
      );
    });
    return posMap;
  }

  if (layout === 'timeline') {
    const years = paperNodes
      .map((p) => p.publicationYear)
      .filter((y): y is number => typeof y === 'number' && y >= 1900 && y <= 2100);
    const minYear = years.length > 0 ? Math.min(...years) : 2020;
    const maxYear = years.length > 0 ? Math.max(...years) : 2026;
    const span = Math.max(1, maxYear - minYear);
    const domainIndex = new Map(domainNodes.map((d, i) => [d.domain, i]));

    paperNodes.forEach((p, idx) => {
      const yVal = typeof p.publicationYear === 'number' ? p.publicationYear : maxYear;
      const normX = years.length > 1 ? ((yVal - minYear) / span) * 2 - 1 : (idx - (paperNodes.length - 1) / 2) * 0.45;
      const dIdx = domainIndex.get(p.domain) ?? 0;
      const laneZ = (dIdx - (Math.max(1, domainNodes.length) - 1) / 2) * 3.4;
      const jitter = (hashSeed(p.id) - 0.5) * 1.6;
      const x = years.length > 1 ? normX * 9.5 + jitter * 0.5 : Math.max(-9, Math.min(9, normX * 3.8));
      posMap.set(p.id, new THREE.Vector3(x, 1.8 + (idx % 3) * 1.05, laneZ + jitter));
    });

    domainNodes.forEach((d, i) => {
      const z = (i - (Math.max(1, domainNodes.length) - 1) / 2) * 3.4;
      posMap.set(d.id, new THREE.Vector3(-12.2, 0.9, z));
    });

    const placeAttached = (list: ObservatoryGraphNode[], yBase: number, radiusJitter: number) => {
      list.forEach((n, i) => {
        const neighbors = (adj.get(n.id) ?? []).filter((id) => posMap.has(id));
        if (neighbors.length > 0) {
          const avg = new THREE.Vector3();
          neighbors.forEach((id) => avg.add(posMap.get(id)!));
          avg.divideScalar(neighbors.length);
          const angle = hashSeed(n.id) * Math.PI * 2;
          posMap.set(
            n.id,
            new THREE.Vector3(
              avg.x + Math.cos(angle) * radiusJitter,
              yBase + ((i % 4) - 1.5) * 0.65,
              avg.z + Math.sin(angle) * radiusJitter
            )
          );
        } else {
          posMap.set(n.id, new THREE.Vector3((i % 8) - 3.5, yBase, 5));
        }
      });
    };
    placeAttached(topicNodes, 4.2, 1.9);
    placeAttached(conceptNodes, 0.2, 2.3);
    return posMap;
  }

  // Default: Domain Constellation layout
  const domainCenters = new Map<string, THREE.Vector3>();
  const dCount = domainNodes.length;
  const clusterRadius = dCount <= 1 ? 0 : dCount <= 3 ? 6.5 : 8.5 + dCount * 0.35;

  domainNodes.forEach((d, i) => {
    const angle = (i / Math.max(1, dCount)) * Math.PI * 2 - Math.PI / 2;
    const center = new THREE.Vector3(
      Math.cos(angle) * clusterRadius,
      1.6 + Math.sin(i * 1.9) * 0.7,
      Math.sin(angle) * clusterRadius
    );
    domainCenters.set(d.domain, center);
    posMap.set(d.id, center.clone());
  });

  // Group papers around their real domain anchor
  const papersByDomain = new Map<string, ObservatoryGraphNode[]>();
  for (const p of paperNodes) {
    if (!papersByDomain.has(p.domain)) papersByDomain.set(p.domain, []);
    papersByDomain.get(p.domain)!.push(p);
  }
  for (const [dom, list] of papersByDomain.entries()) {
    const center = domainCenters.get(dom) ?? new THREE.Vector3(0, 1.6, 0);
    const ringR = list.length === 1 ? 2.5 : Math.min(5.2, 2.6 + Math.sqrt(list.length) * 1.15);
    list.forEach((p, idx) => {
      const a = (idx / list.length) * Math.PI * 2 + hashSeed(dom) * 1.2;
      const yOff = ((idx % 3) - 1) * 0.95 + (hashSeed(p.id) - 0.5) * 0.5;
      posMap.set(
        p.id,
        new THREE.Vector3(center.x + Math.cos(a) * ringR, Math.max(0.7, center.y + yOff), center.z + Math.sin(a) * ringR)
      );
    });
  }

  // Place topics & concepts at centroid of their real connected papers (with golden-angle offset)
  const placeByNeighbors = (list: ObservatoryGraphNode[], radialMin: number, radialSpread: number, yShift: number) => {
    list.forEach((n, idx) => {
      const paperNeighbors = (adj.get(n.id) ?? []).filter((id) => id.startsWith('paper:') && posMap.has(id));
      const base = new THREE.Vector3(0, 1.6, 0);
      if (paperNeighbors.length > 0) {
        base.set(0, 0, 0);
        paperNeighbors.forEach((pid) => base.add(posMap.get(pid)!));
        base.divideScalar(paperNeighbors.length);
      } else if (domainCenters.has(n.domain)) {
        base.copy(domainCenters.get(n.domain)!);
      }
      const isShared = paperNeighbors.length >= 2;
      const angle = idx * 2.39996 + hashSeed(n.id) * 0.8;
      const r = isShared ? 0.55 + hashSeed(n.id) * 0.65 : radialMin + hashSeed(n.id) * radialSpread;
      const y = base.y + yShift + Math.sin(angle * 1.5) * 1.15;
      posMap.set(n.id, new THREE.Vector3(base.x + Math.cos(angle) * r, Math.max(0.45, y), base.z + Math.sin(angle) * r));
    });
  };

  placeByNeighbors(topicNodes, 1.6, 1.3, 1.1);
  placeByNeighbors(conceptNodes, 2.0, 1.8, -0.75);

  return posMap;
}

export const ResearchLabCanvas = forwardRef<ResearchLabHandle, ResearchLabCanvasProps>(
  function ResearchLabCanvas(
    { nodes, edges, layout, selectedNodeId, highlightedNodeIds, showLabels, accentColor, onSelectNode, onHoverNode },
    ref
  ) {
    const mountRef = useRef<HTMLDivElement | null>(null);
    const [webglError, setWebglError] = useState<string | null>(null);

    const callbacksRef = useRef({ onSelectNode, onHoverNode });
    callbacksRef.current = { onSelectNode, onHoverNode };

    const apiRef = useRef<ResearchLabHandle>({
      getCameraPosition: () => ({
        x: DEFAULT_CAM_POS.x,
        y: DEFAULT_CAM_POS.y,
        z: DEFAULT_CAM_POS.z,
      }),
      setCameraTarget: () => {},
      focusNode: () => false,
      resetCamera: () => {},
    });

    const sceneStateRef = useRef<{
      scene: THREE.Scene;
      camera: THREE.PerspectiveCamera;
      controls: OrbitControls;
      renderer: THREE.WebGLRenderer;
      graphRoot: THREE.Group;
      isSoftwareGl: boolean;
      pickTargets: THREE.Object3D[];
      nodeGroups: Map<string, { group: THREE.Group; materials: THREE.MeshStandardMaterial[]; sprite?: THREE.Sprite; node: ObservatoryGraphNode }>;
      edgeLines: THREE.LineSegments | null;
      edgePairs: Array<{ source: string; target: string; relation: ObservatoryEdgeRelation }>;
      nodePositions: Map<string, THREE.Vector3>;
      requestRender: () => void;
      startTransition: (camPos: THREE.Vector3, target: THREE.Vector3) => void;
    } | null>(null);

    useImperativeHandle(ref, () => ({
      getCameraPosition: () => apiRef.current.getCameraPosition(),
      setCameraTarget: (x, y, z, tx, ty, tz) => apiRef.current.setCameraTarget(x, y, z, tx, ty, tz),
      focusNode: (nodeId) => apiRef.current.focusNode(nodeId),
      resetCamera: () => apiRef.current.resetCamera(),
    }));

    // Initialize WebGL renderer, scene, lights, deck, OrbitControls once
    useEffect(() => {
      const container = mountRef.current;
      if (!container) return;

      let renderer: THREE.WebGLRenderer;
      const isSoftwareGl = detectSoftwareGl();

      try {
        renderer = new THREE.WebGLRenderer({
          antialias: !isSoftwareGl,
          powerPreference: 'high-performance',
        });
      } catch {
        setWebglError('WebGL rendering is unavailable in this browser or device. Try enabling hardware acceleration.');
        return;
      }

      const width = Math.max(container.clientWidth, 1);
      const height = Math.max(container.clientHeight, 1);
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 1.12;
      renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2));
      renderer.setSize(width, height);
      renderer.shadowMap.enabled = !isSoftwareGl;
      renderer.shadowMap.type = THREE.PCFSoftShadowMap;
      container.replaceChildren();
      container.appendChild(renderer.domElement);

      const handleContextLost = (e: Event) => {
        e.preventDefault();
        setWebglError('3D graphics context was lost. Waiting to restore or click Retry.');
      };
      const handleContextRestored = () => {
        setWebglError(null);
        requestRender();
      };
      renderer.domElement.addEventListener('webglcontextlost', handleContextLost, false);
      renderer.domElement.addEventListener('webglcontextrestored', handleContextRestored, false);

      const scene = new THREE.Scene();
      const skyHex = 0x0b0f1a;
      scene.background = new THREE.Color(skyHex);
      scene.fog = new THREE.FogExp2(skyHex, 0.017);

      const pmrem = new THREE.PMREMGenerator(renderer);
      const envTex = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
      scene.environment = envTex;
      pmrem.dispose();

      const camera = new THREE.PerspectiveCamera(45, width / height, 0.1, 200);
      camera.position.copy(DEFAULT_CAM_POS);

      const controls = new OrbitControls(camera, renderer.domElement);
      controls.target.copy(DEFAULT_TARGET);
      controls.enableDamping = !isSoftwareGl;
      controls.dampingFactor = 0.07;
      controls.enablePan = true;
      controls.screenSpacePanning = true;
      controls.minDistance = 2.6;
      controls.maxDistance = 52;
      controls.update();

      // Balanced 3-point warm/cool studio rig
      const hemi = new THREE.HemisphereLight(0xa5c8ff, 0x1a1f30, 0.8);
      scene.add(hemi);

      const keyLight = new THREE.DirectionalLight(0xfff0d4, 2.0);
      keyLight.position.set(14, 20, 12);
      keyLight.castShadow = !isSoftwareGl;
      keyLight.shadow.mapSize.set(1024, 1024);
      keyLight.shadow.camera.near = 4;
      keyLight.shadow.camera.far = 60;
      keyLight.shadow.camera.left = -22;
      keyLight.shadow.camera.right = 22;
      keyLight.shadow.camera.top = 22;
      keyLight.shadow.camera.bottom = -22;
      keyLight.shadow.bias = -0.0005;
      keyLight.shadow.normalBias = 0.02;
      scene.add(keyLight);

      const rimLight = new THREE.DirectionalLight(0x4ea8ff, 0.85);
      rimLight.position.set(-16, 8, -14);
      scene.add(rimLight);

      // Subtle architectural observatory floor & celestial rings
      const deckTex = createDeckTextures(renderer.capabilities.getMaxAnisotropy());
      const floorGeo = new THREE.CircleGeometry(48, 64);
      const floorMat = new THREE.MeshStandardMaterial({
        map: deckTex,
        roughness: 0.84,
        metalness: 0.16,
      });
      const floorMesh = new THREE.Mesh(floorGeo, floorMat);
      floorMesh.rotation.x = -Math.PI / 2;
      floorMesh.position.y = -1.6;
      floorMesh.receiveShadow = true;
      scene.add(floorMesh);

      const ringGeo1 = new THREE.RingGeometry(8.95, 9.03, 96);
      const ringMat = new THREE.MeshBasicMaterial({
        color: 0xff7518,
        transparent: true,
        opacity: 0.22,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const ring1 = new THREE.Mesh(ringGeo1, ringMat);
      ring1.rotation.x = -Math.PI / 2;
      ring1.position.y = -1.56;
      scene.add(ring1);

      const ringGeo2 = new THREE.RingGeometry(15.95, 16.03, 96);
      const ringMat2 = new THREE.MeshBasicMaterial({
        color: 0x64748b,
        transparent: true,
        opacity: 0.18,
        side: THREE.DoubleSide,
        depthWrite: false,
      });
      const ring2 = new THREE.Mesh(ringGeo2, ringMat2);
      ring2.rotation.x = -Math.PI / 2;
      ring2.position.y = -1.56;
      scene.add(ring2);

      const graphRoot = new THREE.Group();
      scene.add(graphRoot);

      // Coalesced on-demand renderer with smooth camera transition damping
      let frameId = 0;
      let disposed = false;
      let renderBusy = false;
      let renderDirty = false;
      let desiredCamPos: THREE.Vector3 | null = null;
      let desiredTarget: THREE.Vector3 | null = null;
      let lastTime = performance.now();

      const afterDraw = (cb: () => void) => {
        const gl = renderer.getContext() as WebGL2RenderingContext;
        const sync = gl.fenceSync?.(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
        gl.flush();
        const poll = () => {
          if (disposed) {
            if (sync) gl.deleteSync(sync);
            return;
          }
          const status = sync ? gl.getSyncParameter(sync, gl.SYNC_STATUS) : gl.SIGNALED;
          if (status === gl.UNSIGNALED) {
            frameId = window.setTimeout(poll, 5);
          } else {
            if (sync) gl.deleteSync(sync);
            frameId = window.setTimeout(cb, 80);
          }
        };
        frameId = window.setTimeout(poll, 5);
      };

      const requestRender = () => {
        if (disposed) return;
        if (renderBusy) {
          renderDirty = true;
          return;
        }
        renderBusy = true;
        frameId = requestAnimationFrame(() => {
          if (disposed) return;
          renderDirty = false;
          const now = performance.now();
          const dt = Math.min(0.05, Math.max(0.001, (now - lastTime) / 1000));
          lastTime = now;

          let animating = false;
          if (desiredCamPos && desiredTarget) {
            if (isSoftwareGl) {
              camera.position.copy(desiredCamPos);
              controls.target.copy(desiredTarget);
              desiredCamPos = null;
              desiredTarget = null;
            } else {
              camera.position.x = THREE.MathUtils.damp(camera.position.x, desiredCamPos.x, 6.5, dt);
              camera.position.y = THREE.MathUtils.damp(camera.position.y, desiredCamPos.y, 6.5, dt);
              camera.position.z = THREE.MathUtils.damp(camera.position.z, desiredCamPos.z, 6.5, dt);
              controls.target.x = THREE.MathUtils.damp(controls.target.x, desiredTarget.x, 6.5, dt);
              controls.target.y = THREE.MathUtils.damp(controls.target.y, desiredTarget.y, 6.5, dt);
              controls.target.z = THREE.MathUtils.damp(controls.target.z, desiredTarget.z, 6.5, dt);
              if (
                camera.position.distanceTo(desiredCamPos) < 0.08 &&
                controls.target.distanceTo(desiredTarget) < 0.05
              ) {
                desiredCamPos = null;
                desiredTarget = null;
              } else {
                animating = true;
              }
            }
          }

          controls.update();
          renderer.render(scene, camera);

          const done = () => {
            renderBusy = false;
            if (renderDirty || animating) requestRender();
          };
          if (isSoftwareGl) afterDraw(done);
          else done();
        });
      };

      const startTransition = (camPos: THREE.Vector3, target: THREE.Vector3) => {
        desiredCamPos = camPos.clone();
        desiredTarget = target.clone();
        lastTime = performance.now();
        requestRender();
      };

      controls.addEventListener('start', () => {
        desiredCamPos = null;
        desiredTarget = null;
      });
      controls.addEventListener('change', requestRender);

      sceneStateRef.current = {
        scene,
        camera,
        controls,
        renderer,
        graphRoot,
        isSoftwareGl,
        pickTargets: [],
        nodeGroups: new Map(),
        edgeLines: null,
        edgePairs: [],
        nodePositions: new Map(),
        requestRender,
        startTransition,
      };

      apiRef.current = {
        getCameraPosition: () => ({
          x: Number(camera.position.x.toFixed(3)),
          y: Number(camera.position.y.toFixed(3)),
          z: Number(camera.position.z.toFixed(3)),
        }),
        setCameraTarget: (x, y, z, tx = 0, ty = 0.8, tz = 0) => {
          startTransition(new THREE.Vector3(x, y, z), new THREE.Vector3(tx, ty, tz));
        },
        focusNode: (nodeId: string) => {
          const st = sceneStateRef.current;
          const pos = st?.nodePositions.get(nodeId);
          if (!pos || !st) return false;
          _dir.copy(camera.position).sub(controls.target).normalize();
          if (_dir.lengthSq() < 0.01) _dir.set(0.3, 0.35, 1).normalize();
          const dist = nodeId.startsWith('domain:') ? 11 : 6.2;
          const camPos = pos.clone().addScaledVector(_dir, dist);
          camPos.y = Math.max(0.8, camPos.y + 1.1);
          startTransition(camPos, pos);
          return true;
        },
        resetCamera: () => {
          startTransition(DEFAULT_CAM_POS, DEFAULT_TARGET);
        },
      };

      // Raycasting (layer 1) with click-vs-drag guard and throttled hover
      const raycaster = new THREE.Raycaster();
      raycaster.layers.set(1);
      const pointer = new THREE.Vector2();
      let downX = 0;
      let downY = 0;
      let lastHoverTs = 0;

      const updatePointer = (e: PointerEvent) => {
        const rect = renderer.domElement.getBoundingClientRect();
        pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
        pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      };

      const onPointerDown = (e: PointerEvent) => {
        downX = e.clientX;
        downY = e.clientY;
      };

      const onPointerUp = (e: PointerEvent) => {
        const moved = Math.hypot(e.clientX - downX, e.clientY - downY);
        if (moved > 6) return; // Ignore orbit/pan drags
        const st = sceneStateRef.current;
        if (!st || st.pickTargets.length === 0) return;
        updatePointer(e);
        raycaster.setFromCamera(pointer, camera);
        const hits = raycaster.intersectObjects(st.pickTargets, false);
        if (hits.length > 0) {
          const hitNode = hits[0].object.userData.node as ObservatoryGraphNode | undefined;
          if (hitNode) {
            callbacksRef.current.onSelectNode(hitNode);
            apiRef.current.focusNode(hitNode.id);
          }
        }
      };

      const onPointerMove = (e: PointerEvent) => {
        const now = performance.now();
        if (now - lastHoverTs < 45) return;
        lastHoverTs = now;
        const st = sceneStateRef.current;
        if (!st || st.pickTargets.length === 0) return;
        updatePointer(e);
        raycaster.setFromCamera(pointer, camera);
        const hits = raycaster.intersectObjects(st.pickTargets, false);
        if (hits.length > 0) {
          const hitNode = hits[0].object.userData.node as ObservatoryGraphNode | undefined;
          if (hitNode) {
            renderer.domElement.style.cursor = 'pointer';
            const rect = renderer.domElement.getBoundingClientRect();
            callbacksRef.current.onHoverNode?.({
              node: hitNode,
              x: e.clientX - rect.left,
              y: e.clientY - rect.top,
            });
            return;
          }
        }
        renderer.domElement.style.cursor = 'grab';
        callbacksRef.current.onHoverNode?.(null);
      };

      const onPointerLeave = () => {
        renderer.domElement.style.cursor = 'grab';
        callbacksRef.current.onHoverNode?.(null);
      };

      renderer.domElement.style.cursor = 'grab';
      renderer.domElement.addEventListener('pointerdown', onPointerDown);
      renderer.domElement.addEventListener('pointerup', onPointerUp);
      renderer.domElement.addEventListener('pointermove', onPointerMove);
      renderer.domElement.addEventListener('pointerleave', onPointerLeave);

      const resizeObserver = new ResizeObserver(() => {
        if (!container || disposed) return;
        const w = Math.max(container.clientWidth, 1);
        const h = Math.max(container.clientHeight, 1);
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
        renderer.setSize(w, h);
        requestRender();
      });
      resizeObserver.observe(container);

      if (!isSoftwareGl) {
        renderer.compile(scene, camera);
      }
      requestRender();

      return () => {
        disposed = true;
        cancelAnimationFrame(frameId);
        clearTimeout(frameId);
        resizeObserver.disconnect();
        renderer.domElement.removeEventListener('webglcontextlost', handleContextLost);
        renderer.domElement.removeEventListener('webglcontextrestored', handleContextRestored);
        renderer.domElement.removeEventListener('pointerdown', onPointerDown);
        renderer.domElement.removeEventListener('pointerup', onPointerUp);
        renderer.domElement.removeEventListener('pointermove', onPointerMove);
        renderer.domElement.removeEventListener('pointerleave', onPointerLeave);
        controls.dispose();
        envTex.dispose();
        deckTex.dispose();
        scene.traverse((obj) => {
          if (obj instanceof THREE.Mesh || obj instanceof THREE.LineSegments || obj instanceof THREE.Sprite) {
            if (obj instanceof THREE.Sprite) {
              obj.material.map?.dispose();
              obj.material.dispose();
            } else {
              obj.geometry.dispose();
              if (Array.isArray(obj.material)) obj.material.forEach((m) => m.dispose());
              else obj.material.dispose();
            }
          }
        });
        sceneStateRef.current = null;
        renderer.dispose();
      };
    }, []);

    // Rebuild 3D graph geometry cleanly whenever real nodes, edges, or layout change
    useEffect(() => {
      const st = sceneStateRef.current;
      if (!st) return;

      // Dispose previous graph children cleanly to prevent GPU memory leaks
      while (st.graphRoot.children.length > 0) {
        const child = st.graphRoot.children[0];
        child.traverse((obj) => {
          if (obj instanceof THREE.Sprite) {
            obj.material.map?.dispose();
            obj.material.dispose();
          } else if (obj instanceof THREE.Mesh || obj instanceof THREE.LineSegments) {
            obj.geometry.dispose();
            if (Array.isArray(obj.material)) obj.material.forEach((m) => m.dispose());
            else obj.material.dispose();
          }
        });
        st.graphRoot.remove(child);
      }
      st.pickTargets = [];
      st.nodeGroups.clear();
      st.edgeLines = null;
      st.edgePairs = [];

      const positions = computeNodePositions(nodes, edges, layout);
      st.nodePositions = positions;

      // Shared geometries per rebuild (disposed safely on next rebuild/unmount)
      const paperCoreGeo = new THREE.OctahedronGeometry(0.42, 0);
      const paperRingGeo = new THREE.TorusGeometry(0.58, 0.036, 10, 32);
      const paperCapGeo = new THREE.ConeGeometry(0.11, 0.24, 6);
      const domainCoreGeo = new THREE.IcosahedronGeometry(0.66, 1);
      const domainRingOuterGeo = new THREE.TorusGeometry(1.18, 0.048, 12, 48);
      const domainRingInnerGeo = new THREE.TorusGeometry(0.92, 0.025, 8, 36);
      const topicGeo = new THREE.OctahedronGeometry(0.28, 0);
      const topicRingGeo = new THREE.TorusGeometry(0.36, 0.018, 8, 24);
      const conceptGeo = new THREE.DodecahedronGeometry(0.22, 0);

      for (const node of nodes) {
        const pos = positions.get(node.id);
        if (!pos) continue;
        const group = new THREE.Group();
        group.position.copy(pos);

        const nodeColor = new THREE.Color(node.color || accentColor);
        const materials: THREE.MeshStandardMaterial[] = [];

        let pickMesh: THREE.Mesh;

        if (node.type === 'domain') {
          const coreMat = new THREE.MeshStandardMaterial({
            color: nodeColor,
            emissive: nodeColor,
            emissiveIntensity: 0.45,
            metalness: 0.72,
            roughness: 0.26,
            transparent: true,
            opacity: 1,
          });
          const ringMat = new THREE.MeshStandardMaterial({
            color: 0xdbeafe,
            metalness: 0.88,
            roughness: 0.22,
            transparent: true,
            opacity: 0.9,
          });
          materials.push(coreMat, ringMat);

          const core = new THREE.Mesh(domainCoreGeo, coreMat);
          const ringOuter = new THREE.Mesh(domainRingOuterGeo, ringMat);
          ringOuter.rotation.x = Math.PI / 2;
          const ringInner = new THREE.Mesh(domainRingInnerGeo, coreMat);
          ringInner.rotation.x = Math.PI / 3;
          group.add(core, ringOuter, ringInner);
          pickMesh = core;
        } else if (node.type === 'paper') {
          const scale = 0.85 + Math.min(0.85, (node.degree * 0.08) + ((node.pageCount ?? 0) * 0.008));
          const coreMat = new THREE.MeshStandardMaterial({
            color: nodeColor,
            emissive: nodeColor,
            emissiveIntensity: 0.32,
            metalness: 0.45,
            roughness: 0.3,
            transparent: true,
            opacity: 1,
          });
          const ringMat = new THREE.MeshStandardMaterial({
            color: 0xe2e8f0,
            metalness: 0.86,
            roughness: 0.24,
            transparent: true,
            opacity: 0.92,
          });
          const capMat = new THREE.MeshStandardMaterial({
            color: 0xcfa468,
            metalness: 0.9,
            roughness: 0.2,
            transparent: true,
            opacity: 1,
          });
          materials.push(coreMat, ringMat, capMat);

          const core = new THREE.Mesh(paperCoreGeo, coreMat);
          core.castShadow = !st.isSoftwareGl;
          const ring = new THREE.Mesh(paperRingGeo, ringMat);
          ring.rotation.x = Math.PI / 2;
          const cap = new THREE.Mesh(paperCapGeo, capMat);
          cap.position.y = 0.52;
          group.add(core, ring, cap);
          group.scale.setScalar(scale);
          pickMesh = core;
        } else if (node.type === 'topic') {
          const mat = new THREE.MeshStandardMaterial({
            color: 0x38bdf8,
            emissive: 0x0ea5e9,
            emissiveIntensity: 0.28,
            metalness: 0.38,
            roughness: 0.35,
            transparent: true,
            opacity: 0.95,
          });
          const rMat = new THREE.MeshStandardMaterial({
            color: 0x94a3b8,
            metalness: 0.78,
            roughness: 0.28,
            transparent: true,
            opacity: 0.8,
          });
          materials.push(mat, rMat);
          const mesh = new THREE.Mesh(topicGeo, mat);
          const ring = new THREE.Mesh(topicRingGeo, rMat);
          ring.rotation.x = Math.PI / 2;
          group.add(mesh, ring);
          const s = 0.9 + Math.min(0.65, node.weight * 0.16);
          group.scale.setScalar(s);
          pickMesh = mesh;
        } else {
          const mat = new THREE.MeshStandardMaterial({
            color: 0xc084fc,
            emissive: 0x9333ea,
            emissiveIntensity: 0.22,
            metalness: 0.3,
            roughness: 0.42,
            transparent: true,
            opacity: 0.92,
          });
          materials.push(mat);
          const mesh = new THREE.Mesh(conceptGeo, mat);
          group.add(mesh);
          const s = 0.9 + Math.min(0.55, node.weight * 0.14);
          group.scale.setScalar(s);
          pickMesh = mesh;
        }

        // Attach invisible forgiving hit-sphere on layer 1 for effortless picking on laptops
        const hitRadius = node.type === 'domain' ? 1.1 : node.type === 'paper' ? 0.72 : 0.46;
        const hitGeo = new THREE.SphereGeometry(hitRadius, 8, 8);
        const hitMat = new THREE.MeshBasicMaterial({ visible: false });
        const hitMesh = new THREE.Mesh(hitGeo, hitMat);
        hitMesh.layers.set(1);
        hitMesh.userData = { node };
        group.add(hitMesh);
        st.pickTargets.push(hitMesh);
        void pickMesh;

        const isPrimaryLabel = node.type === 'domain' || node.type === 'paper';
        const sprite = createLabelSprite(node.label, node.color || accentColor, isPrimaryLabel);
        sprite.position.y = node.type === 'domain' ? 1.45 : node.type === 'paper' ? 1.05 : 0.66;
        group.add(sprite);

        st.graphRoot.add(group);
        st.nodeGroups.set(node.id, { group, materials, sprite, node });
      }

      // Batched LineSegments for all real relationships (1 draw call!)
      const edgeVerts: number[] = [];
      const edgeCols: number[] = [];
      const edgePairs: Array<{ source: string; target: string; relation: ObservatoryEdgeRelation }> = [];

      for (const e of edges) {
        const a = positions.get(e.source);
        const b = positions.get(e.target);
        if (!a || !b) continue;
        edgeVerts.push(a.x, a.y, a.z, b.x, b.y, b.z);
        if (e.relation === 'shared_topic' || e.relation === 'shared_concept') {
          _color.set(0xff7518);
        } else if (e.relation === 'belongs_to_domain') {
          _color.set(0x64748b);
        } else if (e.relation === 'covers_topic') {
          _color.set(0x38bdf8);
        } else {
          _color.set(0xc084fc);
        }
        edgeCols.push(_color.r, _color.g, _color.b, _color.r, _color.g, _color.b);
        edgePairs.push({ source: e.source, target: e.target, relation: e.relation });
      }

      if (edgeVerts.length > 0) {
        const lineGeo = new THREE.BufferGeometry();
        lineGeo.setAttribute('position', new THREE.Float32BufferAttribute(edgeVerts, 3));
        lineGeo.setAttribute('color', new THREE.Float32BufferAttribute(edgeCols, 3));
        const lineMat = new THREE.LineBasicMaterial({
          vertexColors: true,
          transparent: true,
          opacity: 0.45,
          depthWrite: false,
        });
        const lineSegments = new THREE.LineSegments(lineGeo, lineMat);
        st.graphRoot.add(lineSegments);
        st.edgeLines = lineSegments;
        st.edgePairs = edgePairs;
      }

      st.requestRender();
    }, [nodes, edges, layout, accentColor]);

    // Update highlight, dimming, and label visibility without rebuilding geometry
    useEffect(() => {
      const st = sceneStateRef.current;
      if (!st) return;

      const connectedToSelected = new Set<string>();
      if (selectedNodeId) {
        connectedToSelected.add(selectedNodeId);
        for (const e of st.edgePairs) {
          if (e.source === selectedNodeId) connectedToSelected.add(e.target);
          if (e.target === selectedNodeId) connectedToSelected.add(e.source);
        }
      }

      const activeSet = highlightedNodeIds ?? (selectedNodeId ? connectedToSelected : null);

      st.nodeGroups.forEach(({ materials, sprite, node }, id) => {
        const isActive = !activeSet || activeSet.has(id);
        const isSelected = id === selectedNodeId;
        materials.forEach((m, idx) => {
          m.opacity = isActive ? (idx === 0 ? 1 : 0.9) : 0.16;
          if (idx === 0) {
            m.emissiveIntensity = isSelected ? 0.95 : isActive ? (node.type === 'domain' ? 0.48 : 0.34) : 0.05;
          }
        });
        if (sprite) {
          const defaultShow = showLabels && (node.type === 'domain' || node.type === 'paper' || isSelected);
          const showForFocus = Boolean(activeSet && activeSet.has(id) && (isSelected || node.type !== 'concept' || connectedToSelected.size <= 16));
          sprite.visible = activeSet ? (showForFocus && (showLabels || isSelected)) : defaultShow;
          sprite.material.opacity = isSelected ? 1 : isActive ? 0.92 : 0.15;
        }
      });

      if (st.edgeLines) {
        const attr = st.edgeLines.geometry.getAttribute('color') as THREE.BufferAttribute;
        for (let i = 0; i < st.edgePairs.length; i++) {
          const pair = st.edgePairs[i];
          const isHot =
            selectedNodeId
              ? pair.source === selectedNodeId || pair.target === selectedNodeId
              : highlightedNodeIds
                ? highlightedNodeIds.has(pair.source) && highlightedNodeIds.has(pair.target)
                : true;

          if (pair.relation === 'shared_topic' || pair.relation === 'shared_concept') {
            _color.set(isHot ? 0xff7518 : 0x1e293b);
          } else if (pair.relation === 'belongs_to_domain') {
            _color.set(isHot ? 0x94a3b8 : 0x1e293b);
          } else if (pair.relation === 'covers_topic') {
            _color.set(isHot ? 0x38bdf8 : 0x1e293b);
          } else {
            _color.set(isHot ? 0xc084fc : 0x1e293b);
          }
          if (!isHot) _color.multiplyScalar(0.5);
          attr.setXYZ(i * 2, _color.r, _color.g, _color.b);
          attr.setXYZ(i * 2 + 1, _color.r, _color.g, _color.b);
        }
        attr.needsUpdate = true;
        const mat = st.edgeLines.material as THREE.LineBasicMaterial;
        mat.opacity = activeSet ? 0.85 : 0.45;
      }

      st.requestRender();
    }, [selectedNodeId, highlightedNodeIds, showLabels, nodes, edges, layout]);

    if (webglError) {
      return (
        <div className="absolute inset-0 flex flex-col items-center justify-center bg-[#0b0f1a] px-6 text-center text-slate-200">
          <div className="text-sm font-semibold text-white">3D Renderer Unavailable</div>
          <p className="mt-1.5 max-w-md text-xs text-slate-400">{webglError}</p>
        </div>
      );
    }

    return <div ref={mountRef} className="absolute inset-0 w-full h-full" />;
  }
);
