import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { HEX_SIZE, axialToWorldXZ, hexKey, isForest } from './hexLogic.js';

// Continuous 3D battlefield dimensions (extends far beyond hex play area so there are NO floating edges!)
const WORLD_W = 46;
const WORLD_D = 32;
const SEG_X = 200;
const SEG_Z = 140;

// Deterministic PRNG for organic foliage & rock placement
function mulberry32(seed) {
  return function () {
    let t = (seed += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function valueNoise2D(x, z) {
  const s = Math.sin(x * 12.9898 + z * 78.233) * 43758.5453;
  return s - Math.floor(s);
}

function smoothNoise(x, z) {
  const ix = Math.floor(x), iz = Math.floor(z);
  const fx = x - ix, fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uz = fz * fz * (3 - 2 * fz);
  const a = valueNoise2D(ix, iz);
  const b = valueNoise2D(ix + 1, iz);
  const c = valueNoise2D(ix, iz + 1);
  const d = valueNoise2D(ix + 1, iz + 1);
  return a + (b - a) * ux + (c - a) * uz + (a - b - c + d) * ux * uz;
}

function fbm(x, z) {
  return (
    smoothNoise(x * 0.14, z * 0.14) * 0.55 +
    smoothNoise(x * 0.32 + 7.1, z * 0.32 - 3.4) * 0.3 +
    smoothNoise(x * 0.78 - 2.3, z * 0.78 + 5.7) * 0.15
  );
}

export class BattlefieldTerrain3D {
  constructor(scene, tilesMap) {
    this.scene = scene;
    this.tilesMap = tilesMap;
    this.highlandCenters = [];
    this.forestCenters = [];
    this.rockCenters = [];
    this.roadCurve = null;
    this.roadSamples = [];
    this.terrainMesh = null;
    this.gridGroup = new THREE.Group();
    this.overlayGroup = new THREE.Group();
    this.propsGroup = new THREE.Group();
    this.fadingTrees = []; // { group, x, z, materials }
    this.dustPoints = null;
    this.dustData = [];
    this._buildFeatureLists();
  }

  _buildFeatureLists() {
    for (const tile of this.tilesMap.values()) {
      const p = axialToWorldXZ(tile.q, tile.r);
      if (tile.terrain === 'highland') this.highlandCenters.push({ ...p, q: tile.q, r: tile.r });
      if (isForest(tile.terrain)) this.forestCenters.push({ ...p, q: tile.q, r: tile.r, dense: tile.terrain === 'forest_dense' });
      if (tile.terrain === 'rock') this.rockCenters.push({ ...p, q: tile.q, r: tile.r });
    }

    // Winding campaign dirt road spline extending smoothly past West & East edges
    const roadHexes = [
      [-1, 3], [0, 3], [1, 3], [2, 2], [3, 2], [4, 2], [5, 2], [6, 3], [7, 3]
    ];
    const pts = roadHexes.map(([q, r]) => {
      const p = axialToWorldXZ(q, r);
      return new THREE.Vector3(p.x, 0, p.z);
    });
    // Extend road naturally into outer landscape
    pts.unshift(new THREE.Vector3(pts[0].x - 9.5, 0, pts[0].z + 1.8));
    pts.push(new THREE.Vector3(pts[pts.length - 1].x + 9.5, 0, pts[pts.length - 1].z - 1.4));
    this.roadCurve = new THREE.CatmullRomCurve3(pts, false, 'catmullrom', 0.45);
    this.roadSamples = this.roadCurve.getPoints(160);
  }

  _distToRoad(x, z) {
    let minD2 = Infinity;
    for (let i = 0; i < this.roadSamples.length; i++) {
      const dx = x - this.roadSamples[i].x;
      const dz = z - this.roadSamples[i].z;
      const d2 = dx * dx + dz * dz;
      if (d2 < minD2) minD2 = d2;
    }
    return Math.sqrt(minD2);
  }

  // Exact analytical heightfield used by BOTH terrain geometry AND unit feet/decals (0.000 drift!)
  getHeight(x, z) {
    // 1. Gentle natural rolling lowland meadow
    let h = (fbm(x + 12, z - 8) - 0.5) * 0.36;

    // 2. Smooth highland plateau with gentle sloped ramps
    let highBlend = 0;
    for (const c of this.highlandCenters) {
      const d = Math.hypot(x - c.x, z - c.z);
      // Smooth plateau kernel: flat top near hex center, smooth ramp outward
      const w = Math.exp(-Math.pow(d / (HEX_SIZE * 1.38), 2.8));
      highBlend = Math.min(1.0, highBlend + w * 0.92);
    }
    // Smoothstep plateau cap so units stand level on the highland top
    const smoothHigh = highBlend * highBlend * (3 - 2 * highBlend);
    h += smoothHigh * 1.18;

    // 3. Scenic gentle outer backdrop hills beyond play perimeter (never alters playable hexes!)
    if (z < -8.2) {
      const t = Math.min(1, (-8.2 - z) / 6.5);
      h += t * t * (1.25 + fbm(x * 0.6, z * 0.6) * 1.1);
    }
    if (x < -14.5) {
      const t = Math.min(1, (-14.5 - x) / 6.0);
      h += t * t * 0.85;
    }

    // 4. Gently worn campaign dirt road bed
    const rd = this._distToRoad(x, z);
    if (rd < 1.35) {
      const rw = Math.cos((rd / 1.35) * (Math.PI / 2));
      h -= rw * rw * 0.06;
    }
    return h;
  }

  _buildBlendedTerrainTextures() {
    const size = 1024;
    const diffCanvas = document.createElement('canvas');
    diffCanvas.width = size;
    diffCanvas.height = size;
    const dCtx = diffCanvas.getContext('2d');
    const diffImg = dCtx.createImageData(size, size);

    const bumpCanvas = document.createElement('canvas');
    bumpCanvas.width = size;
    bumpCanvas.height = size;
    const bCtx = bumpCanvas.getContext('2d');
    const bumpImg = bCtx.createImageData(size, size);

    for (let py = 0; py < size; py++) {
      const z = (py / (size - 1) - 0.5) * WORLD_D;
      for (let px = 0; px < size; px++) {
        const x = (px / (size - 1) - 0.5) * WORLD_W;
        const n1 = fbm(x * 1.35, z * 1.35);
        const n2 = fbm(x * 3.8 + 19, z * 3.8 - 11);
        const grain = valueNoise2D(px * 0.7, py * 0.7);

        // Base rich European War style sunlit meadow grass (warm olive-green variation, never neon)
        let r = 86 + n1 * 38 + (n2 - 0.5) * 18 + (grain - 0.5) * 10;
        let g = 114 + n1 * 42 + (n2 - 0.5) * 16 + (grain - 0.5) * 10;
        let b = 62 + n1 * 18 + (n2 - 0.5) * 12 + (grain - 0.5) * 8;
        let bump = 128 + (n2 - 0.5) * 45 + (grain - 0.5) * 26;

        // Highland slope & sunlit plateau grass/limestone transition
        const h = this.getHeight(x, z);
        const hDx = this.getHeight(x + 0.18, z) - h;
        const hDz = this.getHeight(x, z + 0.18) - h;
        const slope = Math.hypot(hDx, hDz) / 0.18;

        if (h > 0.32) {
          // Warm sunlit golden-olive highland plateau meadow
          const ht = Math.min(1, (h - 0.32) / 0.72);
          r = r * (1 - ht * 0.32) + (136 + n1 * 28 + n2 * 18) * (ht * 0.32);
          g = g * (1 - ht * 0.32) + (146 + n1 * 24 + n2 * 16) * (ht * 0.32);
          b = b * (1 - ht * 0.32) + (78 + n2 * 14) * (ht * 0.32);
        }
        if (slope > 0.34) {
          // Organic warm mossy-slate rock strata on steeper highland ramps (modulated by noise!)
          const st = Math.min(1, (slope - 0.34) / 0.45) * (0.55 + n2 * 0.45);
          r = r * (1 - st) + (112 + n2 * 34 + grain * 14) * st;
          g = g * (1 - st) + (108 + n2 * 28 + grain * 12) * st;
          b = b * (1 - st) + (92 + n2 * 22 + grain * 10) * st;
          bump += st * 55;
        }

        // Forest floor pine-needle humus & moss transitions
        for (const fc of this.forestCenters) {
          const fd = Math.hypot(x - fc.x, z - fc.z);
          const rad = fc.dense ? 2.55 : 2.15;
          if (fd < rad) {
            const ft = Math.pow(1 - fd / rad, 1.45) * (fc.dense ? 0.76 : 0.52);
            r = r * (1 - ft) + (56 + n2 * 18) * ft;
            g = g * (1 - ft) + (74 + n2 * 22) * ft;
            b = b * (1 - ft) + (46 + n2 * 12) * ft;
            bump += ft * 22;
          }
        }

        // Boulder gravel collars
        for (const rc of this.rockCenters) {
          const rDist = Math.hypot(x - rc.x, z - rc.z);
          if (rDist < 1.95) {
            const rt = Math.pow(1 - rDist / 1.95, 1.3) * 0.78;
            r = r * (1 - rt) + (128 + grain * 24) * rt;
            g = g * (1 - rt) + (120 + grain * 22) * rt;
            b = b * (1 - rt) + (106 + grain * 18) * rt;
            bump += rt * 36;
          }
        }

        // Winding campaign dirt road with worn center & wheel-rut shading
        const rd = this._distToRoad(x, z) + (n2 - 0.5) * 0.32;
        if (rd < 1.28) {
          const rt = Math.pow(Math.max(0, 1 - rd / 1.28), 0.75);
          const rutShade = Math.abs(rd - 0.42) < 0.14 ? -14 : 0;
          const dr = 158 + (n2 - 0.5) * 26 + (grain - 0.5) * 18 + rutShade;
          const dg = 132 + (n2 - 0.5) * 22 + (grain - 0.5) * 16 + rutShade;
          const db = 94 + (n2 - 0.5) * 16 + (grain - 0.5) * 12 + rutShade;
          r = r * (1 - rt) + dr * rt;
          g = g * (1 - rt) + dg * rt;
          b = b * (1 - rt) + db * rt;
          bump = bump * (1 - rt) + (116 + grain * 24) * rt;
        }

        const idx = (py * size + px) * 4;
        diffImg.data[idx]     = Math.max(0, Math.min(255, r));
        diffImg.data[idx + 1] = Math.max(0, Math.min(255, g));
        diffImg.data[idx + 2] = Math.max(0, Math.min(255, b));
        diffImg.data[idx + 3] = 255;

        const bv = Math.max(0, Math.min(255, bump));
        bumpImg.data[idx] = bv;
        bumpImg.data[idx + 1] = bv;
        bumpImg.data[idx + 2] = bv;
        bumpImg.data[idx + 3] = 255;
      }
    }

    dCtx.putImageData(diffImg, 0, 0);
    bCtx.putImageData(bumpImg, 0, 0);

    const diffuseMap = new THREE.CanvasTexture(diffCanvas);
    diffuseMap.colorSpace = THREE.SRGBColorSpace;
    diffuseMap.anisotropy = 8;

    const bumpMap = new THREE.CanvasTexture(bumpCanvas);
    bumpMap.anisotropy = 4;

    return { diffuseMap, bumpMap };
  }

  async init() {
    // 1. Build continuous sculpted 3D terrain mesh
    const geo = new THREE.PlaneGeometry(WORLD_W, WORLD_D, SEG_X, SEG_Z);
    geo.rotateX(-Math.PI / 2);
    const pos = geo.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const z = pos.getZ(i);
      pos.setY(i, this.getHeight(x, z));
    }
    geo.computeVertexNormals();

    const { diffuseMap, bumpMap } = this._buildBlendedTerrainTextures();
    const mat = new THREE.MeshStandardMaterial({
      map: diffuseMap,
      bumpMap,
      bumpScale: 0.08,
      roughness: 0.92,
      metalness: 0.02
    });

    this.terrainMesh = new THREE.Mesh(geo, mat);
    this.terrainMesh.receiveShadow = true;
    this.terrainMesh.name = 'ContinuousTerrain';
    this.scene.add(this.terrainMesh);

    // 2. Build subtle conformed hex grid lines (toggleable / weakened by default)
    this._buildConformedGridLines();
    this.scene.add(this.gridGroup);
    this.scene.add(this.overlayGroup);
    this.scene.add(this.propsGroup);

    // 3. Load real CC0 KayKit 3D Trees & Rocks
    await this._populateNatureProps();
    // 4. Subtle sunlit drifting battlefield dust motes for living campaign atmosphere
    this._initAmbientDust();
  }

  _initAmbientDust() {
    const count = 90;
    const positions = new Float32Array(count * 3);
    this.dustData = [];
    const rand = mulberry32(88421);
    for (let i = 0; i < count; i++) {
      const x = (rand() - 0.5) * 30;
      const z = (rand() - 0.5) * 20;
      const y = this.getHeight(x, z) + 0.5 + rand() * 3.8;
      positions[i * 3] = x;
      positions[i * 3 + 1] = y;
      positions[i * 3 + 2] = z;
      this.dustData.push({
        baseY: y,
        vx: 0.16 + rand() * 0.24,
        vz: (rand() - 0.5) * 0.12,
        phase: rand() * Math.PI * 2
      });
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const mat = new THREE.PointsMaterial({
      color: 0xfff3d1,
      size: 0.11,
      transparent: true,
      opacity: 0.42,
      depthWrite: false
    });
    this.dustPoints = new THREE.Points(geo, mat);
    this.dustPoints.renderOrder = 14;
    this.scene.add(this.dustPoints);
  }

  updateAmbientDust(dt, nowSec) {
    if (!this.dustPoints) return;
    const pos = this.dustPoints.geometry.attributes.position;
    for (let i = 0; i < this.dustData.length; i++) {
      const d = this.dustData[i];
      let x = pos.getX(i) + d.vx * dt;
      let z = pos.getZ(i) + d.vz * dt;
      if (x > 16) x = -16;
      if (z > 11) z = -11;
      if (z < -11) z = 11;
      const y = d.baseY + Math.sin(nowSec * 0.8 + d.phase) * 0.18;
      pos.setXYZ(i, x, y, z);
    }
    pos.needsUpdate = true;
  }

  _buildConformedGridLines() {
    const positions = [];
    for (const tile of this.tilesMap.values()) {
      const c = axialToWorldXZ(tile.q, tile.r);
      const corners = [];
      for (let i = 0; i < 6; i++) {
        const ang = (Math.PI / 180) * (60 * i - 30);
        const vx = c.x + HEX_SIZE * 0.985 * Math.cos(ang);
        const vz = c.z + HEX_SIZE * 0.985 * Math.sin(ang);
        corners.push(new THREE.Vector3(vx, this.getHeight(vx, vz) + 0.04, vz));
      }
      for (let i = 0; i < 6; i++) {
        const a = corners[i];
        const b = corners[(i + 1) % 6];
        // Subdivide each hex edge once so it hugs highland slopes tightly
        const mx = (a.x + b.x) * 0.5, mz = (a.z + b.z) * 0.5;
        const m = new THREE.Vector3(mx, this.getHeight(mx, mz) + 0.04, mz);
        positions.push(a.x, a.y, a.z, m.x, m.y, m.z);
        positions.push(m.x, m.y, m.z, b.x, b.y, b.z);
      }
    }
    const lineGeo = new THREE.BufferGeometry();
    lineGeo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    this.gridMat = new THREE.LineBasicMaterial({
      color: 0xe7dcc6,
      transparent: true,
      opacity: 0.06,
      depthWrite: false
    });
    const lines = new THREE.LineSegments(lineGeo, this.gridMat);
    lines.renderOrder = 2;
    this.gridGroup.add(lines);
  }

  setGridVisibility(showFull, isTargeting = false) {
    if (!this.gridMat) return;
    if (showFull) {
      this.gridMat.color.setHex(0xfef3c7);
      this.gridMat.opacity = 0.42;
      this.gridGroup.visible = true;
    } else if (isTargeting) {
      this.gridMat.color.setHex(0xe7dcc6);
      this.gridMat.opacity = 0.14;
      this.gridGroup.visible = true;
    } else {
      this.gridGroup.visible = false;
    }
  }

  async _populateNatureProps() {
    const loader = new GLTFLoader();
    const loadModel = (file) =>
      new Promise((resolve, reject) => {
        loader.load('./assets/models/nature/' + file, (gltf) => resolve(gltf.scene), undefined, reject);
      });

    const [treeA, treeB, treesSmallA, rockA, rockB, rockC, rockD] = await Promise.all([
      loadModel('tree_single_A.gltf'),
      loadModel('tree_single_B.gltf'),
      loadModel('trees_A_small.gltf'),
      loadModel('rock_single_A.gltf'),
      loadModel('rock_single_B.gltf'),
      loadModel('rock_single_C.gltf'),
      loadModel('rock_single_D.gltf')
    ]);

    const rand = mulberry32(20261208);

    const placeTree = (proto, x, z, scale, trackFade = true) => {
      const clone = proto.clone(true);
      const mats = [];
      clone.traverse((child) => {
        if (child.isMesh) {
          child.castShadow = true;
          child.receiveShadow = true;
          // Clone material per tree cluster so we can smoothly fade occlusion individually!
          if (trackFade) {
            child.material = child.material.clone();
            child.material.transparent = true;
            child.material.opacity = 1.0;
            mats.push(child.material);
          }
        }
      });
      const y = this.getHeight(x, z) - 0.08;
      clone.position.set(x, y, z);
      clone.scale.setScalar(scale);
      clone.rotation.y = rand() * Math.PI * 2;
      this.propsGroup.add(clone);
      if (trackFade) this.fadingTrees.push({ group: clone, x, z, materials: mats });
    };

    const placeRock = (proto, x, z, scale) => {
      const clone = proto.clone(true);
      clone.traverse((child) => {
        if (child.isMesh) {
          child.castShadow = true;
          child.receiveShadow = true;
        }
      });
      const y = this.getHeight(x, z) - 0.14;
      clone.position.set(x, y, z);
      clone.scale.setScalar(scale);
      clone.rotation.y = rand() * Math.PI * 2;
      this.propsGroup.add(clone);
    };

    // 1. Two distinct woodlands (dense southern grove vs sparser eastern edge)
    // Individual 3D pines carefully spaced so roadside boulder (2,3) & enemies stay 100% readable!
    for (const fc of this.forestCenters) {
      const count = fc.dense ? 3 : 2;
      for (let i = 0; i < count; i++) {
        const ang = (Math.PI * 2 * i) / count + rand() * 0.55;
        const rad = fc.dense ? (0.85 + rand() * 0.45) : (0.95 + rand() * 0.42);
        const tx = fc.x + Math.cos(ang) * rad;
        const tz = fc.z + Math.sin(ang) * rad;
        // Keep campaign road, boulder outcrops, and northern enemy sightline clear!
        if (this._distToRoad(tx, tz) < 1.7) continue;
        let nearRock = false;
        for (const rc of this.rockCenters) {
          if (Math.hypot(tx - rc.x, tz - rc.z) < 2.2) { nearRock = true; break; }
        }
        if (nearRock) continue;
        // Keep trees in southern grove slightly south of row 3 enemy sightline
        if (fc.dense && tz < 3.45) continue;
        const proto = (i % 2 === 0) ? treeA : treeB;
        const sc = fc.dense ? (1.42 + rand() * 0.52) : (1.35 + rand() * 0.45);
        placeTree(proto, tx, tz, sc, true);
      }
    }

    // Scenic outer-border pine trees framing the campaign valley
    const scenicTrees = [
      [-13.0, -7.8, 2.05], [-10.4, -8.6, 1.85], [-6.8, -8.9, 2.0], [2.4, -8.6, 1.9], [7.8, -8.2, 2.1],
      [11.8, -7.4, 2.0], [14.8, -4.8, 2.1], [15.6, -1.2, 1.85], [15.4, 5.2, 2.1], [12.8, 8.2, 2.0],
      [-14.2, 5.5, 2.0], [-11.5, 8.6, 2.1], [-5.2, 9.2, 2.0], [4.5, 9.4, 2.05]
    ];
    scenicTrees.forEach(([sx, sz, sc], idx) => {
      placeTree(idx % 2 === 0 ? treeA : treeB, sx, sz, sc, false);
    });

    // 2. Real 3D Imposing Boulder Outcrops on impassable 'rock' tiles (true character-scale crags!)
    const rockProtos = [rockA, rockB, rockC, rockD];
    for (let i = 0; i < this.rockCenters.length; i++) {
      const rc = this.rockCenters[i];
      placeRock(rockProtos[i % 4], rc.x, rc.z, 4.4);
      placeRock(rockProtos[(i + 1) % 4], rc.x + 0.72, rc.z + 0.46, 2.75);
      placeRock(rockProtos[(i + 2) % 4], rc.x - 0.65, rc.z - 0.36, 2.35);
    }

    // Scenic highland rim rocks anchoring the slope transition organically
    placeRock(rockC, -11.4, -5.2, 2.8);
    placeRock(rockD, -7.4, -7.2, 2.4);
    placeRock(rockB, 11.4, -5.6, 2.6);
    placeRock(rockA, 3.9, 5.1, 2.1); // Natural rock edge beside the SE highland knoll
    placeRock(rockC, 5.1, 4.4, 1.65);
  }

  // Smoothly fades tree canopies close to the selected hero or hovered target so foliage NEVER hides units!
  updateTreeOcclusion(focusPoints, dt) {
    for (const t of this.fadingTrees) {
      let targetOp = 1.0;
      for (const fp of focusPoints) {
        if (!fp) continue;
        const d = Math.hypot(t.x - fp.x, t.z - fp.z);
        // Especially fade trees slightly south of the unit (between oblique camera & unit!)
        const inFront = t.z >= fp.z - 0.4 && d < 2.9;
        if (d < 1.8 || inFront) {
          targetOp = 0.28;
          break;
        }
      }
      for (const m of t.materials) {
        m.opacity += (targetOp - m.opacity) * Math.min(1, dt * 10);
        m.depthWrite = m.opacity > 0.7;
      }
    }
  }

  // ==================== GROUND-HUGGING TACTICAL DECAL OVERLAYS ====================
  clearOverlays() {
    while (this.overlayGroup.children.length > 0) {
      const child = this.overlayGroup.children.pop();
      if (child.geometry) child.geometry.dispose();
      if (child.material) child.material.dispose();
    }
  }

  _addConformedHexFill(q, r, colorHex, opacity = 0.32, scale = 0.91, yBias = 0.055) {
    const c = axialToWorldXZ(q, r);
    const verts = [];
    const cy = this.getHeight(c.x, c.z) + yBias;
    const ring = [];
    for (let i = 0; i < 6; i++) {
      const ang = (Math.PI / 180) * (60 * i - 30);
      const vx = c.x + HEX_SIZE * scale * Math.cos(ang);
      const vz = c.z + HEX_SIZE * scale * Math.sin(ang);
      ring.push([vx, this.getHeight(vx, vz) + yBias, vz]);
    }
    for (let i = 0; i < 6; i++) {
      const a = ring[i], b = ring[(i + 1) % 6];
      verts.push(c.x, cy, c.z, a[0], a[1], a[2], b[0], b[1], b[2]);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
    const mat = new THREE.MeshBasicMaterial({
      color: colorHex,
      transparent: true,
      opacity,
      side: THREE.DoubleSide,
      depthWrite: false
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.renderOrder = 5;
    this.overlayGroup.add(mesh);

    // Crisp rim outline
    const rimPts = [];
    for (let i = 0; i < 6; i++) {
      const a = ring[i], b = ring[(i + 1) % 6];
      rimPts.push(a[0], a[1] + 0.015, a[2], b[0], b[1] + 0.015, b[2]);
    }
    const rimGeo = new THREE.BufferGeometry();
    rimGeo.setAttribute('position', new THREE.Float32BufferAttribute(rimPts, 3));
    const rimMat = new THREE.LineBasicMaterial({ color: colorHex, transparent: true, opacity: Math.min(1, opacity + 0.45) });
    const rim = new THREE.LineSegments(rimGeo, rimMat);
    rim.renderOrder = 6;
    this.overlayGroup.add(rim);
  }

  _addGroundRibbon(hexList, colorHex, yLift = 0.14) {
    if (!hexList || hexList.length < 2) return;
    const pts = [];
    for (let i = 0; i < hexList.length; i++) {
      const p = axialToWorldXZ(hexList[i].q, hexList[i].r);
      pts.push(new THREE.Vector3(p.x, this.getHeight(p.x, p.z) + yLift, p.z));
    }
    const curve = new THREE.CatmullRomCurve3(pts, false);
    const tubeGeo = new THREE.TubeGeometry(curve, hexList.length * 14, 0.11, 8, false);
    const mat = new THREE.MeshBasicMaterial({ color: colorHex, transparent: true, opacity: 0.88 });
    const mesh = new THREE.Mesh(tubeGeo, mat);
    mesh.renderOrder = 8;
    this.overlayGroup.add(mesh);
  }

  _addArcCurve(fromHex, toHex, colorHex, arcHeight = 2.6) {
    const a = axialToWorldXZ(fromHex.q, fromHex.r);
    const b = axialToWorldXZ(toHex.q, toHex.r);
    const start = new THREE.Vector3(a.x, this.getHeight(a.x, a.z) + 0.45, a.z);
    const end = new THREE.Vector3(b.x, this.getHeight(b.x, b.z) + 0.2, b.z);
    const mid = start.clone().lerp(end, 0.5);
    mid.y = Math.max(start.y, end.y) + arcHeight;
    const curve = new THREE.QuadraticBezierCurve3(start, mid, end);
    const tubeGeo = new THREE.TubeGeometry(curve, 26, 0.08, 8, false);
    const mat = new THREE.MeshBasicMaterial({ color: colorHex, transparent: true, opacity: 0.9 });
    const mesh = new THREE.Mesh(tubeGeo, mat);
    mesh.renderOrder = 9;
    this.overlayGroup.add(mesh);
  }

  // High-contrast 3D hex border tube + glowing inner crosshair reticle (unmistakable even on bright green grass!)
  _addHexBeaconOverlay(q, r, {
    fillHex = 0x0d9488,
    fillOpacity = 0.44,
    rimHex = 0xfef08a,
    reticleHex = 0xfef08a,
    withCrosshair = true,
    yLift = 0.11
  } = {}) {
    this._addConformedHexFill(q, r, fillHex, fillOpacity, 0.92, 0.075);

    const c = axialToWorldXZ(q, r);
    const cy = this.getHeight(c.x, c.z) + yLift;

    // Thick glowing perimeter tube around the hex edge
    const borderPts = [];
    for (let i = 0; i <= 6; i++) {
      const ang = (Math.PI / 180) * (60 * (i % 6) - 30);
      const vx = c.x + HEX_SIZE * 0.90 * Math.cos(ang);
      const vz = c.z + HEX_SIZE * 0.90 * Math.sin(ang);
      borderPts.push(new THREE.Vector3(vx, this.getHeight(vx, vz) + yLift, vz));
    }
    const borderCurve = new THREE.CatmullRomCurve3(borderPts, false, 'centripetal', 0.05);
    const borderTube = new THREE.TubeGeometry(borderCurve, 36, 0.058, 6, false);
    const borderMesh = new THREE.Mesh(borderTube, new THREE.MeshBasicMaterial({ color: rimHex, transparent: true, opacity: 0.95 }));
    borderMesh.renderOrder = 10;
    this.overlayGroup.add(borderMesh);

    if (withCrosshair) {
      // Crisp floating targeting ring + 4 cardinal crosshair ticks inside the hex!
      const ringGeo = new THREE.RingGeometry(0.46, 0.60, 28);
      ringGeo.rotateX(-Math.PI / 2);
      const ringMesh = new THREE.Mesh(
        ringGeo,
        new THREE.MeshBasicMaterial({ color: reticleHex, transparent: true, opacity: 0.92, side: THREE.DoubleSide, depthWrite: false })
      );
      ringMesh.position.set(c.x, cy + 0.04, c.z);
      ringMesh.renderOrder = 11;
      this.overlayGroup.add(ringMesh);

      const ticks = [
        [c.x - 0.86, c.z, c.x - 0.36, c.z],
        [c.x + 0.36, c.z, c.x + 0.86, c.z],
        [c.x, c.z - 0.86, c.x, c.z - 0.36],
        [c.x, c.z + 0.36, c.x, c.z + 0.86]
      ];
      for (const [x1, z1, x2, z2] of ticks) {
        const seg = new THREE.CatmullRomCurve3([
          new THREE.Vector3(x1, cy + 0.05, z1),
          new THREE.Vector3(x2, cy + 0.05, z2)
        ]);
        const tMesh = new THREE.Mesh(
          new THREE.TubeGeometry(seg, 4, 0.042, 6, false),
          new THREE.MeshBasicMaterial({ color: reticleHex, transparent: true, opacity: 0.95 })
        );
        tMesh.renderOrder = 11;
        this.overlayGroup.add(tMesh);
      }
    }
  }

  // Bold 120° Sweeping Cleave Arc + Directional Rays for Achen's [裂阵横扫]
  _addSweepCleaveOverlay(unitHex, fanHexes) {
    if (!fanHexes || fanHexes.length === 0) return;
    const orig = axialToWorldXZ(unitHex.q, unitHex.r);
    const origY = this.getHeight(orig.x, orig.z) + 0.16;

    // 1. Highlight every covered hex in unmistakable crimson + fiery gold thick border!
    const centers = [];
    for (const h of fanHexes) {
      this._addHexBeaconOverlay(h.q, h.r, {
        fillHex: 0xdc2626,
        fillOpacity: 0.46,
        rimHex: 0xfbbf24,
        reticleHex: 0xfef08a,
        withCrosshair: false,
        yLift: 0.11
      });
      const p = axialToWorldXZ(h.q, h.r);
      const ang = Math.atan2(p.z - orig.z, p.x - orig.x);
      centers.push({ p, ang });
      // Outward crimson-gold slash ray from Achen to each covered tile!
      const rayCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(orig.x, origY, orig.z),
        new THREE.Vector3(p.x, this.getHeight(p.x, p.z) + 0.16, p.z)
      ]);
      const rayMesh = new THREE.Mesh(
        new THREE.TubeGeometry(rayCurve, 8, 0.055, 6, false),
        new THREE.MeshBasicMaterial({ color: 0xf97316, transparent: true, opacity: 0.85 })
      );
      rayMesh.renderOrder = 10;
      this.overlayGroup.add(rayMesh);
    }

    // 2. Sweeping 120° golden blade arc spanning across all 3 fan hexes!
    if (centers.length >= 2) {
      // Sort angles continuously around the mean direction
      const mx = centers.reduce((s, c) => s + Math.cos(c.ang), 0);
      const mz = centers.reduce((s, c) => s + Math.sin(c.ang), 0);
      const midAng = Math.atan2(mz, mx);
      const arcPts = [];
      const arcRad = HEX_SIZE * 2.15;
      const steps = 22;
      for (let i = 0; i <= steps; i++) {
        const a = midAng - 1.08 + (2.16 * i) / steps;
        const ax = orig.x + Math.cos(a) * arcRad;
        const az = orig.z + Math.sin(a) * arcRad;
        arcPts.push(new THREE.Vector3(ax, this.getHeight(ax, az) + 0.24, az));
      }
      const arcCurve = new THREE.CatmullRomCurve3(arcPts, false);
      const arcMesh = new THREE.Mesh(
        new THREE.TubeGeometry(arcCurve, 32, 0.095, 8, false),
        new THREE.MeshBasicMaterial({ color: 0xfde047, transparent: true, opacity: 0.94 })
      );
      arcMesh.renderOrder = 12;
      this.overlayGroup.add(arcMesh);
    }
  }

  renderTacticalOverlays({ state, validTargets, preview, activeUnit, flankPairs, threatRange }) {
    this.clearOverlays();

    // 0. Inspected Enemy Threat Range (move + attack danger coverage in unmistakable crimson-amber!)
    if (!state.selectedAction && threatRange && state.inspectedEnemyId) {
      const enemy = state.units.find((u) => u.id === state.inspectedEnemyId && u.hp > 0);
      if (enemy) {
        for (const k of threatRange.attackHexes) {
          const [q, r] = k.split(',').map(Number);
          const isMove = threatRange.moveHexes.has(k);
          this._addConformedHexFill(q, r, isMove ? 0xf97316 : 0xdc2626, isMove ? 0.28 : 0.24, 0.92, 0.052);
        }
        for (const k of threatRange.moveHexes) {
          if (threatRange.attackHexes.has(k)) continue;
          const [q, r] = k.split(',').map(Number);
          this._addConformedHexFill(q, r, 0xf59e0b, 0.24, 0.90, 0.052);
        }
        this._addHexBeaconOverlay(enemy.q, enemy.r, {
          fillHex: 0xb91c1c,
          fillOpacity: 0.44,
          rimHex: 0xfca5a5,
          reticleHex: 0xfef08a,
          withCrosshair: false,
          yLift: 0.10
        });
      }
    }

    // 1. Active Overwatch zone (high-contrast luminous teal + golden-lime crosshair beacons!)
    if (state.overwatchReady && state.overwatchHexes.size > 0) {
      for (const k of state.overwatchHexes) {
        const [q, r] = k.split(',').map(Number);
        this._addHexBeaconOverlay(q, r, {
          fillHex: 0x0d9488,
          fillOpacity: 0.40,
          rimHex: 0xbef264,
          reticleHex: 0xfef08a,
          withCrosshair: true,
          yLift: 0.10
        });
      }
    }

    // 1.5 Optional Terrain Bonus Aid ground color-coding (toggled via [T] / 地形辅助!)
    if (state.showTerrainAid) {
      for (const tile of this.tilesMap.values()) {
        if (tile.terrain === 'highland') this._addConformedHexFill(tile.q, tile.r, 0xd97706, 0.24, 0.92, 0.045);
        else if (isForest(tile.terrain)) this._addConformedHexFill(tile.q, tile.r, 0x15803d, 0.24, 0.92, 0.045);
        else if (tile.terrain === 'rock') this._addConformedHexFill(tile.q, tile.r, 0x991b1b, 0.26, 0.92, 0.045);
        else if (tile.terrain === 'road') this._addConformedHexFill(tile.q, tile.r, 0xfef3c7, 0.14, 0.92, 0.042);
      }
    }

    // 2. Active unit soft gold ring on ground
    if (activeUnit && activeUnit.hp > 0) {
      this._addConformedHexFill(activeUnit.q, activeUnit.r, 0xf5cf7b, 0.26, 0.82, 0.055);
    }

    // 3. Valid range hexes when aiming a skill/move (subtle base tint so the active coverage zone pops dramatically!)
    if (state.selectedAction && validTargets) {
      const isBlue = state.selectedAction === 'move' || state.selectedAction === 'leap' || (state.selectedAction === 'bond_ult' && state.ultTargetHex);
      const isOverwatch = state.selectedAction === 'overwatch';
      const isSweep = state.selectedAction === 'sweep';
      const isGreen = state.selectedAction === 'fortify';
      const isGold = state.selectedAction === 'bond_ult' && !state.ultTargetHex;
      const col = isGold ? 0xf59e0b : (isOverwatch ? 0x0ea5e9 : (isGreen ? 0x22c55e : (isBlue ? 0x38bdf8 : 0xf43f5e)));
      const rangeOp = (isOverwatch || isSweep) ? 0.17 : 0.26;
      for (const entry of validTargets.values()) {
        this._addConformedHexFill(entry.q, entry.r, col, rangeOp, 0.9, 0.058);
      }
    }

    // 4. Existing 180° flanking ground beams
    if (flankPairs) {
      for (const fp of flankPairs) {
        this._addGroundRibbon([fp.a, fp.enemy, fp.b], 0xf59e0b, 0.12);
      }
    }

    // 4.5 Active Slow-Mo Flank Backstab Opportunity highlight (glowing crimson-gold target beacon + backstab strike arrow!)
    if (state.backstabWindow) {
      const bw = state.backstabWindow;
      const backU = state.units.find((u) => u.id === bw.backUnitId);
      const tgtU = state.units.find((u) => u.id === bw.targetId);
      if (backU && tgtU && tgtU.hp > 0) {
        this._addHexBeaconOverlay(tgtU.q, tgtU.r, {
          fillHex: 0xdc2626,
          fillOpacity: 0.44,
          rimHex: 0xfde047,
          reticleHex: 0xfef08a,
          withCrosshair: true,
          yLift: 0.12
        });
        this._addGroundRibbon([backU, tgtU], 0xf43f5e, 0.22);
      }
    }

    // 5. Hovered / Locked Action Preview overlays
    if (preview) {
      if (preview.type === 'move') {
        this._addGroundRibbon(preview.path, 0x38bdf8, 0.16);
        this._addConformedHexFill(preview.targetHex.q, preview.targetHex.r, 0x7dd3fc, 0.45, 0.85, 0.08);
      } else if (preview.type === 'leap') {
        this._addArcCurve(preview.unit, preview.targetHex, 0x38bdf8, 2.8);
        for (const h of preview.aoeHexes) this._addConformedHexFill(h.q, h.r, 0xf97316, 0.28, 0.88, 0.07);
        this._addConformedHexFill(preview.targetHex.q, preview.targetHex.r, 0x38bdf8, 0.46, 0.85, 0.085);
        for (const ff of preview.futureFlanks || []) {
          for (const p of ff.pairs) this._addGroundRibbon([p.a, ff.enemy, p.b], 0xfde047, 0.18);
        }
      } else if (preview.type === 'bash') {
        this._addGroundRibbon([preview.unit, preview.targetHex], 0xf43f5e, 0.18);
        this._addGroundRibbon([preview.targetHex, preview.pushHex], preview.collisionType === 'knockback' ? 0x38bdf8 : 0xf59e0b, 0.18);
        this._addConformedHexFill(preview.targetHex.q, preview.targetHex.r, 0xf43f5e, 0.44, 0.9, 0.08);
      } else if (preview.type === 'sweep') {
        // High-contrast 120° crimson-gold sweeping fan wedge!
        this._addSweepCleaveOverlay(preview.unit, preview.fanHexes);
      } else if (preview.type === 'overwatch') {
        // High-contrast 3-hex luminous teal + golden-lime crosshair beacons + taut aiming line from Aileen!
        this._addArcCurve(preview.unit, preview.targetHex, 0xfef08a, 0.62);
        for (const h of preview.zone) {
          this._addHexBeaconOverlay(h.q, h.r, {
            fillHex: 0x0f766e,
            fillOpacity: 0.48,
            rimHex: 0xfef08a,
            reticleHex: 0xbef264,
            withCrosshair: true,
            yLift: 0.12
          });
        }
      } else if (preview.type === 'attack_bow' || preview.type === 'snipe') {
        this._addArcCurve(preview.unit, preview.targetHex, preview.type === 'snipe' ? 0xfde047 : 0x4ade80, 0.42);
        this._addConformedHexFill(preview.targetHex.q, preview.targetHex.r, 0xf43f5e, 0.42, 0.9, 0.08);
      } else if (preview.type === 'bond_ult') {
        this._addGroundRibbon([preview.achen, preview.targetHex], 0xf43f5e, 0.2);
        this._addGroundRibbon([preview.ryan, preview.targetHex], 0xfde047, 0.2);
        this._addConformedHexFill(preview.targetHex.q, preview.targetHex.r, 0xf59e0b, 0.48, 0.92, 0.085);
        if (preview.reboundHex) {
          this._addArcCurve(preview.targetHex, preview.reboundHex, 0xc084fc, 2.7);
          this._addConformedHexFill(preview.reboundHex.q, preview.reboundHex.r, 0xc084fc, 0.48, 0.88, 0.085);
        }
      } else if (preview.targetHex) {
        this._addConformedHexFill(preview.targetHex.q, preview.targetHex.r, 0xf43f5e, 0.42, 0.9, 0.08);
      }
    } else if (state.hoverHex) {
      this._addConformedHexFill(state.hoverHex.q, state.hoverHex.r, 0xffffff, 0.16, 0.9, 0.06);
    }
  }
}
