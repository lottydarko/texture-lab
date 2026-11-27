import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import {
  createTextureLibrary,
  DistrictId,
  KALUGA_DISTRICTS,
  TextureLibrary,
  TextureLibraryStats,
  WearLayerKind,
} from '../sim/textures';

export type CameraPresetId = 'street' | 'signage' | DistrictId;
export type TimeOfDay = 'day' | 'night';
export type WindowMode = 'auto' | 'lit' | 'unlit';

export interface WearControlsState {
  useDistrictDefaults: boolean;
  grime: boolean;
  streaks: boolean;
  patching: boolean;
  peeling: boolean;
}

export interface LabSceneCallbacks {
  onReady: (library: TextureLibrary, stats: TextureLibraryStats) => void;
  onDistrictSelect?: (preset: CameraPresetId) => void;
}

interface BuildingHandle {
  districtId: DistrictId;
  centerX: number;
  windowMeshes: THREE.Mesh[];
  wearOverlays: Record<WearLayerKind, THREE.MeshStandardMaterial>;
  phaseOffset: number;
  baseLitIntensity: number;
}

interface CameraGoal {
  pos: THREE.Vector3;
  target: THREE.Vector3;
}

// Reusable scratch vectors (zero per-frame GC allocations)
const _skyDay = new THREE.Color('#8ea5bc');
const _skyNight = new THREE.Color('#070d18');
const _fogDay = new THREE.Color('#899fb5');
const _fogNight = new THREE.Color('#09101d');
const _sunDay = new THREE.Color('#fff1da');
const _sunNight = new THREE.Color('#6a8bb8');
const _hemiSkyDay = new THREE.Color('#c8dcf0');
const _hemiSkyNight = new THREE.Color('#1a2a44');
const _hemiGndDay = new THREE.Color('#3b4046');
const _hemiGndNight = new THREE.Color('#0c1018');
const _curSky = new THREE.Color();
const _curFog = new THREE.Color();
const _curSun = new THREE.Color();
const _curHemiSky = new THREE.Color();
const _curHemiGnd = new THREE.Color();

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

function scaleBoxUVs(geo: THREE.BoxGeometry, repeatX: number, repeatY: number): void {
  const uv = geo.attributes.uv;
  for (let i = 0; i < uv.count; i++) {
    uv.setXY(i, uv.getX(i) * repeatX, uv.getY(i) * repeatY);
  }
  uv.needsUpdate = true;
}

export class TextureLabController {
  private container: HTMLElement;
  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private controls: OrbitControls;
  private library: TextureLibrary;
  private isSoftwareGl: boolean;

  private sunLight: THREE.DirectionalLight;
  private rimLight: THREE.DirectionalLight;
  private hemiLight: THREE.HemisphereLight;
  private lampLights: THREE.PointLight[] = [];
  private lampBulbMat: THREE.MeshStandardMaterial;

  private buildings: BuildingHandle[] = [];
  private presets: Record<CameraPresetId, CameraGoal>;
  private activeCameraTransition: CameraGoal | null = null;

  private timeOfDay: TimeOfDay = 'day';
  private nightMix = 0; // 0 = day, 1 = night
  private windowMode: WindowMode = 'auto';
  private wearState: WearControlsState = {
    useDistrictDefaults: true,
    grime: true,
    streaks: true,
    patching: false,
    peeling: false,
  };

  private disposed = false;
  private frameId = 0;
  private lastTs = performance.now();
  private elapsed = 0;
  private disposables: Array<{ dispose: () => void }> = [];

  private handleResizeBound: () => void;
  private handleContextLostBound: (e: Event) => void;
  private handleContextRestoredBound: () => void;

  constructor(container: HTMLElement, callbacks: LabSceneCallbacks) {
    this.container = container;
    this.isSoftwareGl = detectSoftwareWebGL();

    const width = Math.max(1, container.clientWidth);
    const height = Math.max(1, container.clientHeight);

    this.renderer = new THREE.WebGLRenderer({
      antialias: !this.isSoftwareGl,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: false,
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;
    this.renderer.setPixelRatio(
      this.isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2)
    );
    this.renderer.setSize(width, height);
    this.renderer.shadowMap.enabled = !this.isSoftwareGl;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    container.appendChild(this.renderer.domElement);

    this.scene = new THREE.Scene();
    this.scene.background = _skyDay.clone();
    this.scene.fog = new THREE.FogExp2(_fogDay.getHex(), 0.0042);

    // Mandatory studio/urban IBL environment reflection on every device
    const pmremGenerator = new THREE.PMREMGenerator(this.renderer);
    const envTarget = pmremGenerator.fromScene(new RoomEnvironment(), 0.04);
    this.scene.environment = envTarget.texture;
    this.scene.environmentIntensity = 0.72;
    this.disposables.push(envTarget);
    pmremGenerator.dispose();

    this.camera = new THREE.PerspectiveCamera(42, width / height, 0.4, 520);
    this.camera.position.set(-96, 17, 54);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = !this.isSoftwareGl;
    this.controls.dampingFactor = 0.06;
    this.controls.maxPolarAngle = Math.PI * 0.492;
    this.controls.minDistance = 6;
    this.controls.maxDistance = 170;
    this.controls.target.set(-14, 9.5, -10);
    this.controls.addEventListener('start', () => {
      // Cancel scripted camera glides when user grabs the orbit controls
      this.activeCameraTransition = null;
    });

    // Build texture engine library (additive legacy + Kaluga 2059 skin engine)
    this.library = createTextureLibrary(this.renderer);

    // 3-point outdoor/architectural lighting rig (1 shadow caster for 60 fps)
    this.hemiLight = new THREE.HemisphereLight(_hemiSkyDay, _hemiGndDay, 0.85);
    this.hemiLight.position.set(0, 60, 0);
    this.scene.add(this.hemiLight);

    this.sunLight = new THREE.DirectionalLight(_sunDay, 2.35);
    this.sunLight.position.set(58, 72, 66);
    if (!this.isSoftwareGl) {
      this.sunLight.castShadow = true;
      this.sunLight.shadow.mapSize.set(2048, 2048);
      this.sunLight.shadow.camera.near = 10;
      this.sunLight.shadow.camera.far = 260;
      this.sunLight.shadow.camera.left = -125;
      this.sunLight.shadow.camera.right = 125;
      this.sunLight.shadow.camera.top = 55;
      this.sunLight.shadow.camera.bottom = -45;
      this.sunLight.shadow.bias = -0.0005;
      this.sunLight.shadow.normalBias = 0.025;
    }
    this.scene.add(this.sunLight);

    this.rimLight = new THREE.DirectionalLight('#8eb4dc', 0.55);
    this.rimLight.position.set(-70, 38, -50);
    this.scene.add(this.rimLight);

    this.lampBulbMat = new THREE.MeshStandardMaterial({
      color: '#ffe6bd',
      emissive: new THREE.Color('#ffbd68'),
      emissiveIntensity: 0.0,
      roughness: 0.25,
    });
    this.disposables.push(this.lampBulbMat);

    // Build street, 8 district buildings, and reserved ad signage
    this.presets = this.buildLabStreet();

    // Apply initial wear and window states
    this.applyWearState();
    this.applyWindowMode();

    // Pre-warm shaders on GPU
    if (!this.isSoftwareGl) {
      this.renderer.compile(this.scene, this.camera);
    }

    this.handleResizeBound = this.handleResize.bind(this);
    this.handleContextLostBound = (e: Event) => {
      e.preventDefault();
    };
    this.handleContextRestoredBound = () => {
      this.renderer.render(this.scene, this.camera);
    };

    window.addEventListener('resize', this.handleResizeBound);
    this.renderer.domElement.addEventListener('webglcontextlost', this.handleContextLostBound);
    this.renderer.domElement.addEventListener(
      'webglcontextrestored',
      this.handleContextRestoredBound
    );

    callbacks.onReady(this.library, this.library.textureStats);
    this.startLoop();
  }

  private trackGeo<T extends THREE.BufferGeometry>(g: T): T {
    this.disposables.push(g);
    return g;
  }

  private trackMat<T extends THREE.Material>(m: T): T {
    this.disposables.push(m);
    return m;
  }

  private buildLabStreet(): Record<CameraPresetId, CameraGoal> {
    const root = new THREE.Group();
    this.scene.add(root);

    // 1. Extended rain-dampened terrain plane (fades cleanly into horizon fog, no floating void box)
    const groundGeo = this.trackGeo(new THREE.PlaneGeometry(760, 760));
    const groundMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        map: this.library.grassGroundMap,
        bumpMap: this.library.grassGroundBump,
        bumpScale: 0.25,
        roughness: 0.84,
        metalness: 0.06,
      })
    );
    const ground = new THREE.Mesh(groundGeo, groundMat);
    ground.rotation.x = -Math.PI * 0.5;
    ground.position.y = -0.08;
    ground.receiveShadow = true;
    root.add(ground);

    // 2. Main Boulevard Wet Asphalt Road (280m long x 18m wide, centered at z = +9)
    const roadLen = 280;
    const roadW = 18;
    const roadGeo = this.trackGeo(new THREE.PlaneGeometry(roadW, roadLen));
    const uvR = roadGeo.attributes.uv;
    for (let i = 0; i < uvR.count; i++) {
      uvR.setXY(i, uvR.getX(i), uvR.getY(i) * 16);
    }
    const roadMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        map: this.library.asphaltMap,
        roughnessMap: this.library.asphaltRoughness,
        bumpMap: this.library.asphaltBump,
        bumpScale: 0.16,
        roughness: 0.92,
        metalness: 0.12,
      })
    );
    const road = new THREE.Mesh(roadGeo, roadMat);
    road.rotation.x = -Math.PI * 0.5;
    road.rotation.z = Math.PI * 0.5;
    road.position.set(0, 0.0, 9);
    road.receiveShadow = true;
    root.add(road);

    // 3. Raised Granite-Curbed Sidewalks on North (building side) and South sides
    const walkMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        map: this.library.sidewalkMap,
        bumpMap: this.library.concreteBump,
        bumpScale: 0.14,
        roughness: 0.78,
        metalness: 0.06,
      })
    );
    const curbMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#5a636c',
        roughness: 0.72,
        metalness: 0.1,
      })
    );

    // North promenade apron (z from 0 down to -24, top at y = 0.14 so buildings sit grounded cleanly)
    const northWalkGeo = this.trackGeo(new THREE.BoxGeometry(roadLen, 0.22, 24));
    scaleBoxUVs(northWalkGeo, 24, 3);
    const northWalk = new THREE.Mesh(northWalkGeo, walkMat);
    northWalk.position.set(0, 0.03, -12);
    northWalk.receiveShadow = true;
    root.add(northWalk);

    const northCurb = new THREE.Mesh(
      this.trackGeo(new THREE.BoxGeometry(roadLen, 0.24, 0.34)),
      curbMat
    );
    northCurb.position.set(0, 0.04, 0.05);
    northCurb.receiveShadow = true;
    root.add(northCurb);

    // South sidewalk strip (z from 18 to 26)
    const southWalkGeo = this.trackGeo(new THREE.BoxGeometry(roadLen, 0.22, 8));
    scaleBoxUVs(southWalkGeo, 24, 1);
    const southWalk = new THREE.Mesh(southWalkGeo, walkMat);
    southWalk.position.set(0, 0.03, 22);
    southWalk.receiveShadow = true;
    root.add(southWalk);

    // 4. Boulevard Streetlamps & Night Point Lights (4 pooled lights across the 8 buildings)
    const poleMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#252c35',
        roughness: 0.42,
        metalness: 0.78,
      })
    );
    const poleGeo = this.trackGeo(new THREE.CylinderGeometry(0.11, 0.16, 7.6, 8));
    const armGeo = this.trackGeo(new THREE.BoxGeometry(0.12, 0.12, 2.2));
    const headGeo = this.trackGeo(new THREE.BoxGeometry(0.42, 0.14, 0.95));

    const lampXs = [-84, -60, -36, -12, 12, 36, 60, 84];
    lampXs.forEach((lx, idx) => {
      const lg = new THREE.Group();
      lg.position.set(lx, 0.14, -0.65);

      const pole = new THREE.Mesh(poleGeo, poleMat);
      pole.position.y = 3.8;
      lg.add(pole);

      const arm = new THREE.Mesh(armGeo, poleMat);
      arm.position.set(0, 7.55, 1.0);
      lg.add(arm);

      const head = new THREE.Mesh(headGeo, poleMat);
      head.position.set(0, 7.52, 1.95);
      lg.add(head);

      const bulb = new THREE.Mesh(
        this.trackGeo(new THREE.BoxGeometry(0.32, 0.08, 0.72)),
        this.lampBulbMat
      );
      bulb.position.set(0, 7.42, 1.95);
      lg.add(bulb);

      root.add(lg);

      // Attach a warm/cool boulevard light on alternating poles (4 total -> smooth 60fps)
      if (idx % 2 === 0) {
        const pt = new THREE.PointLight(idx === 0 || idx === 6 ? '#7ad8ff' : '#ffb868', 0, 52, 1.6);
        pt.position.set(lx, 7.1, 2.4);
        this.scene.add(pt);
        this.lampLights.push(pt);
      }
    });

    // 5. Eight Architectural Buildings — One Per District (D1, D2, D3, D4, D7, D8, D9, D10)
    const spacing = 24;
    const startX = -((KALUGA_DISTRICTS.length - 1) * spacing) * 0.5; // -84 .. +84
    const presets = {} as Record<CameraPresetId, CameraGoal>;

    const steelMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#252b32',
        roughness: 0.45,
        metalness: 0.76,
      })
    );
    const goldAccentMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#e6c15c',
        roughness: 0.24,
        metalness: 0.88,
      })
    );

    KALUGA_DISTRICTS.forEach((dId, i) => {
      const cx = startX + i * spacing;
      const fam = this.library.districtFamilies[dId];
      const bg = new THREE.Group();
      bg.position.set(cx, 0.14, -11.5); // Seated flush on north sidewalk slab (y = 0.14)
      root.add(bg);

      const mainW = 15.6;
      const mainD = 12.0;
      const gfH = 4.2;
      const towerH = dId === 'D10' || dId === 'D2' ? 16.2 : dId === 'D3' ? 13.4 : 14.8;
      const parapetH = 1.65;

      // Subtle dark grounding shadow skirt under building base
      const contactShadow = new THREE.Mesh(
        this.trackGeo(new THREE.PlaneGeometry(mainW + 5.2, mainD + 2.8)),
        this.trackMat(
          new THREE.MeshBasicMaterial({
            map: this.library.contactShadowMap,
            transparent: true,
            opacity: 0.42,
            depthWrite: false,
          })
        )
      );
      contactShadow.rotation.x = -Math.PI * 0.5;
      contactShadow.position.set(-1.1, 0.015, 0);
      bg.add(contactShadow);

      // (A) GROUND-FLOOR TIER (y = 0 .. gfH)
      const gfGeo = this.trackGeo(new THREE.BoxGeometry(mainW + 0.36, gfH, mainD + 0.36));
      scaleBoxUVs(gfGeo, 2, 1);
      const gfMesh = new THREE.Mesh(gfGeo, [
        fam.groundFloor.material,
        fam.groundFloor.material,
        fam.roofline.roofCapMaterial,
        fam.roofline.roofCapMaterial,
        fam.groundFloor.material,
        fam.groundFloor.material,
      ]);
      gfMesh.position.y = gfH * 0.5;
      gfMesh.castShadow = true;
      gfMesh.receiveShadow = true;
      bg.add(gfMesh);

      // Lintel cornice belt separating ground floor & upper stories
      const beltMesh = new THREE.Mesh(
        this.trackGeo(new THREE.BoxGeometry(mainW + 0.85, 0.38, mainD + 0.85)),
        fam.roofline.material
      );
      beltMesh.position.y = gfH + 0.14;
      bg.add(beltMesh);

      // (B) MAIN FACADE WINDOW-GRID TOWER (y = gfH .. gfH + towerH)
      const towerGeo = this.trackGeo(new THREE.BoxGeometry(mainW, towerH, mainD));
      scaleBoxUVs(towerGeo, 2, 2);
      const towerMesh = new THREE.Mesh(towerGeo, [
        fam.baseWall.material,
        fam.baseWall.material,
        fam.roofline.roofCapMaterial,
        fam.roofline.roofCapMaterial,
        fam.windowGrid.litMaterial,
        fam.windowGrid.litMaterial,
      ]);
      towerMesh.position.y = gfH + towerH * 0.5;
      towerMesh.castShadow = true;
      towerMesh.receiveShadow = true;
      bg.add(towerMesh);

      // (C) DEDICATED SEAMLESS BASE-WALL MATERIAL PIER (left wing, clean 2x3 tiling showcase)
      const wingW = 3.8;
      const wingH = towerH + gfH - 0.6;
      const wingD = mainD - 1.4;
      const wingGeo = this.trackGeo(new THREE.BoxGeometry(wingW, wingH, wingD));
      scaleBoxUVs(wingGeo, 1.5, 3);
      const wingMesh = new THREE.Mesh(wingGeo, fam.baseWall.material);
      wingMesh.position.set(-(mainW * 0.5 + wingW * 0.5 - 0.12), wingH * 0.5, -0.3);
      wingMesh.castShadow = true;
      wingMesh.receiveShadow = true;
      bg.add(wingMesh);

      // Corner architectural stone/steel pilasters framing main facade
      const pilGeo = this.trackGeo(new THREE.BoxGeometry(0.62, towerH, 0.52));
      scaleBoxUVs(pilGeo, 0.25, 2.5);
      for (const sx of [-1, 1]) {
        const pil = new THREE.Mesh(pilGeo, fam.baseWall.material);
        pil.position.set(sx * (mainW * 0.5 - 0.22), gfH + towerH * 0.5, mainD * 0.5 + 0.14);
        bg.add(pil);
      }

      // (D) ROOFLINE / PARAPET CROWN + ROOF CAP + DISTRICT SILHOUETTE
      const topY = gfH + towerH;
      const parGeo = this.trackGeo(new THREE.BoxGeometry(mainW + 0.72, parapetH, mainD + 0.72));
      scaleBoxUVs(parGeo, 2, 1);
      const parMesh = new THREE.Mesh(parGeo, [
        fam.roofline.material,
        fam.roofline.material,
        fam.roofline.roofCapMaterial,
        fam.roofline.roofCapMaterial,
        fam.roofline.material,
        fam.roofline.material,
      ]);
      parMesh.position.y = topY + parapetH * 0.5;
      parMesh.castShadow = true;
      parMesh.receiveShadow = true;
      bg.add(parMesh);

      // Wing parapet cap
      const wingPar = new THREE.Mesh(
        this.trackGeo(new THREE.BoxGeometry(wingW + 0.35, 0.65, wingD + 0.35)),
        fam.roofline.material
      );
      wingPar.position.set(-(mainW * 0.5 + wingW * 0.5 - 0.12), wingH + 0.32, -0.3);
      bg.add(wingPar);

      // District-distinctive rooftop architectural silhouette accents
      const crownY = topY + parapetH;
      if (dId === 'D1') {
        // Slim wet neon perimeter trim bar
        const neonBarMat = this.trackMat(
          new THREE.MeshStandardMaterial({
            color: '#e8fbff',
            emissive: new THREE.Color('#38e8ff'),
            emissiveIntensity: 1.9,
            roughness: 0.2,
          })
        );
        this.library.emissiveMaterials.push(neonBarMat);
        const rail = new THREE.Mesh(
          this.trackGeo(new THREE.BoxGeometry(mainW + 0.82, 0.18, 0.18)),
          neonBarMat
        );
        rail.position.set(0, topY + 0.28, mainD * 0.5 + 0.42);
        bg.add(rail);
      } else if (dId === 'D2') {
        // Reliquary gilded orthodox-modern drum cupola & gold spire finial
        const drum = new THREE.Mesh(
          this.trackGeo(new THREE.CylinderGeometry(2.6, 2.8, 2.4, 12)),
          fam.baseWall.material
        );
        drum.position.set(0, crownY + 1.2, 0);
        bg.add(drum);
        const dome = new THREE.Mesh(
          this.trackGeo(new THREE.SphereGeometry(2.55, 16, 12, 0, Math.PI * 2, 0, Math.PI * 0.6)),
          goldAccentMat
        );
        dome.position.set(0, crownY + 2.1, 0);
        bg.add(dome);
        const spire = new THREE.Mesh(
          this.trackGeo(new THREE.CylinderGeometry(0.06, 0.14, 2.6, 8)),
          goldAccentMat
        );
        spire.position.set(0, crownY + 5.2, 0);
        bg.add(spire);
      } else if (dId === 'D3') {
        // Armored concrete pillbox penthouse & comms mast
        const hood = new THREE.Mesh(
          this.trackGeo(new THREE.BoxGeometry(6.8, 2.2, 5.4)),
          fam.baseWall.material
        );
        hood.position.set(1.2, crownY + 1.1, -0.8);
        bg.add(hood);
        const mast = new THREE.Mesh(
          this.trackGeo(new THREE.CylinderGeometry(0.1, 0.18, 5.5, 8)),
          steelMat
        );
        mast.position.set(3.2, crownY + 4.4, -1.2);
        bg.add(mast);
      } else if (dId === 'D4') {
        // Industrial smokestack & steel monitor truss
        const stack = new THREE.Mesh(
          this.trackGeo(new THREE.CylinderGeometry(0.75, 1.05, 5.6, 10)),
          fam.baseWall.material
        );
        stack.position.set(4.4, crownY + 2.8, -2.5);
        bg.add(stack);
        const stackRing = new THREE.Mesh(
          this.trackGeo(new THREE.CylinderGeometry(0.9, 0.9, 0.45, 10)),
          steelMat
        );
        stackRing.position.set(4.4, crownY + 5.3, -2.5);
        bg.add(stackRing);
      } else if (dId === 'D7') {
        // Soviet concrete elevator machine room & rooftop TV aerial
        const mech = new THREE.Mesh(
          this.trackGeo(new THREE.BoxGeometry(4.4, 2.4, 3.8)),
          fam.baseWall.material
        );
        mech.position.set(-1.5, crownY + 1.2, -1.0);
        bg.add(mech);
        const aerial = new THREE.Mesh(
          this.trackGeo(new THREE.CylinderGeometry(0.04, 0.06, 4.2, 6)),
          steelMat
        );
        aerial.position.set(2.8, crownY + 2.1, -0.5);
        bg.add(aerial);
      } else if (dId === 'D8') {
        // Quay dockside steel crane davit & corrugated vent housing
        const shed = new THREE.Mesh(
          this.trackGeo(new THREE.BoxGeometry(5.6, 1.8, 4.4)),
          steelMat
        );
        shed.position.set(-1.0, crownY + 0.9, -1.4);
        bg.add(shed);
      } else if (dId === 'D9') {
        // Sleek aerodynamic white composite antenna blade
        const fin = new THREE.Mesh(
          this.trackGeo(new THREE.BoxGeometry(11.4, 1.25, 0.7)),
          fam.baseWall.material
        );
        fin.position.set(0, crownY + 0.62, 1.8);
        bg.add(fin);
      } else if (dId === 'D10') {
        // Elysia 2049 stepped marble & champagne-gold luxury penthouse crown
        const step1 = new THREE.Mesh(
          this.trackGeo(new THREE.BoxGeometry(mainW * 0.72, 2.1, mainD * 0.72)),
          fam.baseWall.material
        );
        step1.position.set(0, crownY + 1.05, 0);
        bg.add(step1);
        const goldBand = new THREE.Mesh(
          this.trackGeo(new THREE.BoxGeometry(mainW * 0.74, 0.34, mainD * 0.74)),
          goldAccentMat
        );
        goldBand.position.set(0, crownY + 2.1, 0);
        bg.add(goldBand);
      }

      // (E) SHARED WEAR OVERLAY LAYERS (cloned per building so each district has authentic defaults OR lab overrides; shares same 4 GPU textures!)
      const wearKinds: WearLayerKind[] = ['grime', 'streaks', 'patching', 'peeling'];
      const wearOverlays = {} as Record<WearLayerKind, THREE.MeshStandardMaterial>;
      wearKinds.forEach((kind, kIdx) => {
        const clonedMat = this.trackMat(this.library.wearLayers[kind].material.clone());
        wearOverlays[kind] = clonedMat;

        // Front tower overlay plane
        const zOff = mainD * 0.5 + 0.03 + kIdx * 0.015;
        const frontOverlayGeo = this.trackGeo(new THREE.PlaneGeometry(mainW, towerH));
        const fuv = frontOverlayGeo.attributes.uv;
        for (let u = 0; u < fuv.count; u++) {
          fuv.setXY(u, fuv.getX(u) * 2, fuv.getY(u) * 2);
        }
        const frontOverlay = new THREE.Mesh(frontOverlayGeo, clonedMat);
        frontOverlay.position.set(0, gfH + towerH * 0.5, zOff);
        frontOverlay.renderOrder = 2 + kIdx;
        bg.add(frontOverlay);

        // Wing base-wall overlay plane (so wear overlays both window grid AND pure base wall!)
        const wingOverlayGeo = this.trackGeo(new THREE.PlaneGeometry(wingW, wingH));
        const wuv = wingOverlayGeo.attributes.uv;
        for (let u = 0; u < wuv.count; u++) {
          wuv.setXY(u, wuv.getX(u) * 1.2, wuv.getY(u) * 2.5);
        }
        const wingOverlay = new THREE.Mesh(wingOverlayGeo, clonedMat);
        wingOverlay.position.set(
          -(mainW * 0.5 + wingW * 0.5 - 0.12),
          wingH * 0.5,
          -0.3 + wingD * 0.5 + 0.03 + kIdx * 0.015
        );
        wingOverlay.renderOrder = 2 + kIdx;
        bg.add(wingOverlay);
      });

      // (F) RESERVED BLANK SIGNAGE PANELS MOUNTED ON APPROPRIATE DISTRICTS
      const sig = this.library.reservedSignage;
      if (dId === 'D1' || dId === 'D2' || dId === 'D7') {
        // Horizontal marquee strip (11.5 x 2.6m scaled to fit facade cleanly)
        const mW = sig.marqueeStrip.worldWidth;
        const mH = sig.marqueeStrip.worldHeight;
        const marqueeFrame = new THREE.Mesh(
          this.trackGeo(new THREE.BoxGeometry(mW + 0.25, mH + 0.22, 0.3)),
          steelMat
        );
        marqueeFrame.position.set(0, gfH + 0.15, mainD * 0.5 + 0.36);
        bg.add(marqueeFrame);
        const marqueeFace = new THREE.Mesh(
          this.trackGeo(new THREE.PlaneGeometry(mW, mH)),
          sig.marqueeStrip.material
        );
        marqueeFace.position.set(0, gfH + 0.15, mainD * 0.5 + 0.53);
        bg.add(marqueeFace);
      }

      if (dId === 'D1' || dId === 'D10') {
        // Vertical projecting corner blade sign (1.6 x 8.0m)
        const bW = sig.bladeVertical.worldWidth;
        const bH = sig.bladeVertical.worldHeight;
        const bladeHousing = new THREE.Mesh(
          this.trackGeo(new THREE.BoxGeometry(bW + 0.16, bH + 0.18, 0.28)),
          steelMat
        );
        bladeHousing.position.set(mainW * 0.5 + bW * 0.5 + 0.25, gfH + 6.8, mainD * 0.5 - 0.4);
        bg.add(bladeHousing);
        const bladeFront = new THREE.Mesh(
          this.trackGeo(new THREE.PlaneGeometry(bW, bH)),
          sig.bladeVertical.material
        );
        bladeFront.position.set(mainW * 0.5 + bW * 0.5 + 0.25, gfH + 6.8, mainD * 0.5 - 0.24);
        bg.add(bladeFront);
      }

      if (dId === 'D4' || dId === 'D8') {
        // Rooftop standard billboard (12.0 x 5.0m) on steel legs
        const bbW = sig.billboardStandard.worldWidth;
        const bbH = sig.billboardStandard.worldHeight;
        const bbY = crownY + bbH * 0.5 + 1.2;
        for (const sx of [-4.2, 4.2]) {
          const strut = new THREE.Mesh(
            this.trackGeo(new THREE.BoxGeometry(0.28, bbH + 1.4, 0.28)),
            steelMat
          );
          strut.position.set(sx, crownY + (bbH + 1.4) * 0.5, mainD * 0.5 - 1.2);
          bg.add(strut);
        }
        const bbFrame = new THREE.Mesh(
          this.trackGeo(new THREE.BoxGeometry(bbW + 0.36, bbH + 0.36, 0.34)),
          steelMat
        );
        bbFrame.position.set(0, bbY, mainD * 0.5 - 0.95);
        bg.add(bbFrame);
        const bbFace = new THREE.Mesh(
          this.trackGeo(new THREE.PlaneGeometry(bbW, bbH)),
          sig.billboardStandard.material
        );
        bbFace.position.set(0, bbY, mainD * 0.5 - 0.76);
        bg.add(bbFace);
      }

      // Street-level reserved portrait poster vitrine on D1, D7, D9
      if (dId === 'D1' || dId === 'D7' || dId === 'D9') {
        const pW = sig.posterPortrait.worldWidth;
        const pH = sig.posterPortrait.worldHeight;
        const kiosk = new THREE.Group();
        kiosk.position.set(mainW * 0.5 + 1.9, 0, mainD * 0.5 + 3.8);
        const base = new THREE.Mesh(
          this.trackGeo(new THREE.BoxGeometry(pW + 0.35, 0.45, 0.45)),
          steelMat
        );
        base.position.y = 0.225;
        kiosk.add(base);
        const box = new THREE.Mesh(
          this.trackGeo(new THREE.BoxGeometry(pW + 0.2, pH + 0.2, 0.26)),
          steelMat
        );
        box.position.y = 0.45 + (pH + 0.2) * 0.5;
        kiosk.add(box);
        const face = new THREE.Mesh(
          this.trackGeo(new THREE.PlaneGeometry(pW, pH)),
          sig.posterPortrait.material
        );
        face.position.set(0, 0.45 + (pH + 0.2) * 0.5, 0.145);
        kiosk.add(face);
        bg.add(kiosk);
      }

      this.buildings.push({
        districtId: dId,
        centerX: cx,
        windowMeshes: [towerMesh],
        wearOverlays,
        phaseOffset: i * 0.85,
        baseLitIntensity: dId === 'D1' || dId === 'D10' ? 1.5 : 1.28,
      });

      // Close architectural facade camera preset for each district
      presets[dId] = {
        pos: new THREE.Vector3(cx - 3.2, 10.6, 17.5),
        target: new THREE.Vector3(cx - 1.1, 10.2, -5.5),
      };
    });

    // 6. Dedicated Boulevard Wide Reserved Signage Gantry (14m x 4m) on the South Side
    const sigWide = this.library.reservedSignage.billboardWide;
    const gantry = new THREE.Group();
    gantry.position.set(-12, 0.14, 21.5);
    gantry.rotation.y = Math.PI; // Faces back across the street toward the camera
    for (const sx of [-5.4, 5.4]) {
      const leg = new THREE.Mesh(
        this.trackGeo(new THREE.CylinderGeometry(0.24, 0.32, 7.6, 8)),
        steelMat
      );
      leg.position.set(sx, 3.8, 0);
      gantry.add(leg);
    }
    const wideFrame = new THREE.Mesh(
      this.trackGeo(
        new THREE.BoxGeometry(sigWide.worldWidth + 0.45, sigWide.worldHeight + 0.45, 0.42)
      ),
      steelMat
    );
    wideFrame.position.set(0, 9.2, 0);
    gantry.add(wideFrame);
    const wideFace = new THREE.Mesh(
      this.trackGeo(new THREE.PlaneGeometry(sigWide.worldWidth, sigWide.worldHeight)),
      sigWide.material
    );
    wideFace.position.set(0, 9.2, 0.23);
    gantry.add(wideFace);
    const wideBack = new THREE.Mesh(
      this.trackGeo(new THREE.PlaneGeometry(sigWide.worldWidth, sigWide.worldHeight)),
      sigWide.material
    );
    wideBack.rotation.y = Math.PI;
    wideBack.position.set(0, 9.2, -0.23);
    gantry.add(wideBack);
    root.add(gantry);

    // Wide establishing street preset (all 8 districts side by side down the boulevard)
    presets.street = {
      pos: new THREE.Vector3(-96, 17.5, 56),
      target: new THREE.Vector3(-8, 9.2, -10),
    };

    // Reserved Signage Showcase preset
    presets.signage = {
      pos: new THREE.Vector3(-34, 9.5, 2.5),
      target: new THREE.Vector3(-12, 8.8, 21.5),
    };

    return presets;
  }

  public setTimeOfDay(mode: TimeOfDay): void {
    this.timeOfDay = mode;
    this.applyWindowMode();
  }

  public setWindowMode(mode: WindowMode): void {
    this.windowMode = mode;
    this.applyWindowMode();
  }

  public setWearState(next: WearControlsState): void {
    this.wearState = { ...next };
    this.applyWearState();
  }

  public focusPreset(presetId: CameraPresetId, instant = false): void {
    const goal = this.presets[presetId];
    if (!goal) return;
    if (instant) {
      this.camera.position.copy(goal.pos);
      this.controls.target.copy(goal.target);
      this.controls.update();
      this.activeCameraTransition = null;
      return;
    }
    this.activeCameraTransition = {
      pos: goal.pos.clone(),
      target: goal.target.clone(),
    };
  }

  public captureStill(): string {
    // Synchronously render latest frame right before extracting PNG data URL
    this.renderer.render(this.scene, this.camera);
    return this.renderer.domElement.toDataURL('image/png');
  }

  private applyWindowMode(): void {
    const useLit =
      this.windowMode === 'lit' ||
      (this.windowMode === 'auto' && this.timeOfDay === 'night');
    for (const b of this.buildings) {
      const fam = this.library.districtFamilies[b.districtId];
      const mat = useLit ? fam.windowGrid.litMaterial : fam.windowGrid.unlitMaterial;
      for (const mesh of b.windowMeshes) {
        if (Array.isArray(mesh.material)) {
          mesh.material[4] = mat;
          mesh.material[5] = mat;
        }
      }
    }
  }

  private applyWearState(): void {
    const kinds: WearLayerKind[] = ['grime', 'streaks', 'patching', 'peeling'];
    for (const b of this.buildings) {
      const fam = this.library.districtFamilies[b.districtId];
      for (const k of kinds) {
        const mat = b.wearOverlays[k];
        if (this.wearState.useDistrictDefaults) {
          const val = fam.defaultWear[k];
          mat.visible = val > 0.01;
          mat.opacity = val;
        } else {
          const enabled = this.wearState[k];
          mat.visible = enabled;
          mat.opacity = enabled ? 0.86 : 0;
        }
      }
    }
  }

  private updateAtmosphere(dt: number): void {
    const targetNight = this.timeOfDay === 'night' ? 1 : 0;
    this.nightMix = THREE.MathUtils.damp(this.nightMix, targetNight, 4.2, dt);

    _curSky.copy(_skyDay).lerp(_skyNight, this.nightMix);
    _curFog.copy(_fogDay).lerp(_fogNight, this.nightMix);
    _curSun.copy(_sunDay).lerp(_sunNight, this.nightMix);
    _curHemiSky.copy(_hemiSkyDay).lerp(_hemiSkyNight, this.nightMix);
    _curHemiGnd.copy(_hemiGndDay).lerp(_hemiGndNight, this.nightMix);

    (this.scene.background as THREE.Color).copy(_curSky);
    const fog = this.scene.fog as THREE.FogExp2;
    fog.color.copy(_curFog);
    fog.density = THREE.MathUtils.lerp(0.0038, 0.0064, this.nightMix);

    this.scene.environmentIntensity = THREE.MathUtils.lerp(0.76, 0.24, this.nightMix);
    this.renderer.toneMappingExposure = THREE.MathUtils.lerp(1.06, 1.18, this.nightMix);

    this.sunLight.color.copy(_curSun);
    this.sunLight.intensity = THREE.MathUtils.lerp(2.45, 0.62, this.nightMix);
    this.sunLight.position.set(
      THREE.MathUtils.lerp(58, -42, this.nightMix),
      THREE.MathUtils.lerp(72, 48, this.nightMix),
      THREE.MathUtils.lerp(66, 38, this.nightMix)
    );

    this.hemiLight.color.copy(_curHemiSky);
    this.hemiLight.groundColor.copy(_curHemiGnd);
    this.hemiLight.intensity = THREE.MathUtils.lerp(0.88, 0.36, this.nightMix);

    this.rimLight.intensity = THREE.MathUtils.lerp(0.55, 0.42, this.nightMix);

    // Streetlamps illuminate at night
    this.lampBulbMat.emissiveIntensity = THREE.MathUtils.lerp(0.0, 2.8, this.nightMix);
    const lampIntensity = THREE.MathUtils.lerp(0.0, 44.0, this.nightMix);
    for (let i = 0; i < this.lampLights.length; i++) {
      this.lampLights[i].intensity = lampIntensity;
    }

    // Living facades: at night windows gently breathe with subtle slow organic modulation
    const forceLit = this.windowMode === 'lit';
    const litGain = forceLit ? Math.max(0.82, this.nightMix) : this.nightMix;

    for (let i = 0; i < this.buildings.length; i++) {
      const b = this.buildings[i];
      const fam = this.library.districtFamilies[b.districtId];
      const breathe = 1.0 + Math.sin(this.elapsed * 0.72 + b.phaseOffset) * 0.11;
      fam.windowGrid.litMaterial.emissiveIntensity =
        THREE.MathUtils.lerp(0.22, b.baseLitIntensity, litGain) * breathe;
      fam.groundFloor.material.emissiveIntensity =
        THREE.MathUtils.lerp(0.14, 1.18, litGain) * (0.96 + 0.04 * breathe);
    }

    // Reserved blank signage panels glow softly at night, subtle matte backlight by day
    const sig = this.library.reservedSignage;
    const sigEmissive = THREE.MathUtils.lerp(0.18, 0.96, this.nightMix);
    sig.billboardStandard.material.emissiveIntensity = sigEmissive;
    sig.billboardWide.material.emissiveIntensity = sigEmissive;
    sig.marqueeStrip.material.emissiveIntensity = sigEmissive * 1.08;
    sig.bladeVertical.material.emissiveIntensity = sigEmissive * 1.15;
    sig.posterPortrait.material.emissiveIntensity = sigEmissive * 0.95;
  }

  private afterDraw(cb: () => void): void {
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    const poll = () => {
      if (this.disposed) {
        if (sync) gl.deleteSync(sync);
        return;
      }
      const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
      if (state === gl.UNSIGNALED) {
        this.frameId = window.setTimeout(poll, 5);
      } else {
        if (sync) gl.deleteSync(sync);
        this.frameId = window.setTimeout(cb, 80);
      }
    };
    this.frameId = window.setTimeout(poll, 5);
  }

  private startLoop(): void {
    const tick = () => {
      if (this.disposed) return;
      const now = performance.now();
      const dt = Math.min(0.05, Math.max(0.001, (now - this.lastTs) / 1000));
      this.lastTs = now;
      this.elapsed += dt;

      // Smooth damped camera preset transitions
      if (this.activeCameraTransition) {
        const lambda = 5.4;
        this.camera.position.x = THREE.MathUtils.damp(
          this.camera.position.x,
          this.activeCameraTransition.pos.x,
          lambda,
          dt
        );
        this.camera.position.y = THREE.MathUtils.damp(
          this.camera.position.y,
          this.activeCameraTransition.pos.y,
          lambda,
          dt
        );
        this.camera.position.z = THREE.MathUtils.damp(
          this.camera.position.z,
          this.activeCameraTransition.pos.z,
          lambda,
          dt
        );
        this.controls.target.x = THREE.MathUtils.damp(
          this.controls.target.x,
          this.activeCameraTransition.target.x,
          lambda,
          dt
        );
        this.controls.target.y = THREE.MathUtils.damp(
          this.controls.target.y,
          this.activeCameraTransition.target.y,
          lambda,
          dt
        );
        this.controls.target.z = THREE.MathUtils.damp(
          this.controls.target.z,
          this.activeCameraTransition.target.z,
          lambda,
          dt
        );

        if (
          this.camera.position.distanceToSquared(this.activeCameraTransition.pos) < 0.015 &&
          this.controls.target.distanceToSquared(this.activeCameraTransition.target) < 0.015
        ) {
          this.activeCameraTransition = null;
        }
      }

      this.controls.update();
      this.updateAtmosphere(dt);
      this.renderer.render(this.scene, this.camera);

      if (this.isSoftwareGl) {
        this.afterDraw(tick);
      } else {
        this.frameId = requestAnimationFrame(tick);
      }
    };

    tick();
  }

  private handleResize(): void {
    if (this.disposed) return;
    const width = Math.max(1, this.container.clientWidth);
    const height = Math.max(1, this.container.clientHeight);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height);
  }

  public dispose(): void {
    this.disposed = true;
    cancelAnimationFrame(this.frameId);
    window.clearTimeout(this.frameId);
    window.removeEventListener('resize', this.handleResizeBound);
    this.renderer.domElement.removeEventListener('webglcontextlost', this.handleContextLostBound);
    this.renderer.domElement.removeEventListener(
      'webglcontextrestored',
      this.handleContextRestoredBound
    );
    this.controls.dispose();
    this.library.dispose();
    this.disposables.forEach((d) => d.dispose());
    this.renderer.dispose();
    if (this.renderer.domElement.parentNode === this.container) {
      this.container.removeChild(this.renderer.domElement);
    }
  }
}
