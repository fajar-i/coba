import * as THREE from 'three';
import { GRID_SIZE, FLUID_COUNT, FLUID_TABLE, MATERIAL_TABLE } from './types';

const N = GRID_SIZE;
const TOTAL = N * N * N;
const DEPRESSION = 0.01;

// Pre-allocated geometry buffers (worst-case: every cell has 6 visible faces)
const MAX_FACES = TOTAL * 3;
const positions = new Float32Array(MAX_FACES * 4 * 3);
const normals   = new Float32Array(MAX_FACES * 4 * 3);
const indices   = new Uint32Array(MAX_FACES * 6);

function idx(x: number, y: number, z: number): number {
  return x + y * N + z * N * N;
}

function inBounds(x: number, y: number, z: number): boolean {
  return x >= 0 && x < N && y >= 0 && y < N && z >= 0 && z < N;
}

function fi(fluidId: number, cellIdx: number): number {
  return fluidId * TOTAL + cellIdx;
}

type FaceDef = {
  dx: number; dy: number; dz: number;
  nx: number; ny: number; nz: number;
  top: boolean;
};

const FACES: FaceDef[] = [
  { dx: 0,  dy: 1,  dz: 0,  nx: 0,  ny: 1,  nz: 0,  top: true  },
  { dx: 0,  dy: -1, dz: 0,  nx: 0,  ny: -1, nz: 0,  top: false },
  { dx: 1,  dy: 0,  dz: 0,  nx: 1,  ny: 0,  nz: 0,  top: false },
  { dx: -1, dy: 0,  dz: 0,  nx: -1, ny: 0,  nz: 0,  top: false },
  { dx: 0,  dy: 0,  dz: 1,  nx: 0,  ny: 0,  nz: 1,  top: false },
  { dx: 0,  dy: 0,  dz: -1, nx: 0,  ny: 0,  nz: -1, top: false },
];

// --- Fluid mesh ----------------------------------------------------------

export function buildFluidMesh(
  fluidId: number,
  fluidAmounts: Float32Array,
  blockSolid: Uint8Array,
  existingMesh: THREE.Mesh | null,
  scene: THREE.Scene,
): THREE.Mesh {
  let vi = 0, ni = 0, ii = 0, vCount = 0;

  for (let z = 0; z < N; z++) {
    for (let y = 0; y < N; y++) {
      for (let x = 0; x < N; x++) {
        const i = idx(x, y, z);
        if (blockSolid[i]) continue;

        const amount = fluidAmounts[fi(fluidId, i)];
        if (amount < DEPRESSION) continue;

        const topH  = Math.min(amount, 1.0);
        const x0 = x, x1 = x + 1;
        const z0 = z, z1 = z + 1;
        const yBase = y;
        const yTop  = y + topH;

        for (const f of FACES) {
          const nx = x + f.dx, ny = y + f.dy, nz = z + f.dz;

          // Face culling
          let hidden = false;
          if (inBounds(nx, ny, nz)) {
            const ni2 = idx(nx, ny, nz);
            if (blockSolid[ni2]) {
              hidden = true;
            } else if (f.top) {
              // Hide top if neighbour above also has this fluid (not the surface)
              if (fluidAmounts[fi(fluidId, ni2)] >= amount) hidden = true;
            } else if (f.dy === -1) {
              if (fluidAmounts[fi(fluidId, ni2)] >= DEPRESSION) hidden = true;
            } else {
              if (fluidAmounts[fi(fluidId, ni2)] >= amount) hidden = true;
            }
          }
          if (hidden) continue;

          // CCW winding verified by cross product (see meshGenerator notes)
          let quad: [number, number, number][];
          if (f.top) {
            quad = [[x0,yTop,z1],[x1,yTop,z1],[x1,yTop,z0],[x0,yTop,z0]];
          } else if (f.dy === -1) {
            quad = [[x0,yBase,z0],[x1,yBase,z0],[x1,yBase,z1],[x0,yBase,z1]];
          } else if (f.dx === 1) {
            quad = [[x1,yBase,z1],[x1,yBase,z0],[x1,yTop,z0],[x1,yTop,z1]];
          } else if (f.dx === -1) {
            quad = [[x0,yBase,z0],[x0,yBase,z1],[x0,yTop,z1],[x0,yTop,z0]];
          } else if (f.dz === 1) {
            quad = [[x1,yBase,z1],[x1,yTop,z1],[x0,yTop,z1],[x0,yBase,z1]];
          } else {
            quad = [[x0,yBase,z0],[x0,yTop,z0],[x1,yTop,z0],[x1,yBase,z0]];
          }

          const base = vCount;
          for (const [px, py, pz] of quad) {
            positions[vi++] = px; positions[vi++] = py; positions[vi++] = pz;
            normals[ni++]   = f.nx; normals[ni++] = f.ny; normals[ni++] = f.nz;
          }
          indices[ii++] = base;   indices[ii++] = base+1; indices[ii++] = base+2;
          indices[ii++] = base;   indices[ii++] = base+2; indices[ii++] = base+3;
          vCount += 4;
        }
      }
    }
  }

  if (existingMesh) existingMesh.geometry.dispose();

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions.slice(0, vi), 3));
  geo.setAttribute('normal',   new THREE.BufferAttribute(normals.slice(0, ni), 3));
  geo.setIndex(new THREE.BufferAttribute(indices.slice(0, ii), 1));
  geo.computeBoundingSphere();

  if (existingMesh) {
    existingMesh.geometry = geo;
    return existingMesh;
  }

  const props = FLUID_TABLE[fluidId];
  const mat   = new THREE.MeshPhongMaterial({
    color:       props.colorHex,
    emissive:    props.emissive,
    transparent: props.opacity < 1,
    opacity:     props.opacity,
    shininess:   props.emissive ? 10 : 90,
    side:        THREE.DoubleSide,
  });

  const mesh = new THREE.Mesh(geo, mat);
  mesh.name          = `fluidMesh_${fluidId}`;
  mesh.frustumCulled = false;
  scene.add(mesh);
  return mesh;
}

// --- Terrain mesh --------------------------------------------------------

export function buildTerrainMesh(
  blockSolid: Uint8Array,
  surfaceMaterial: Uint8Array,
  scene: THREE.Scene,
): THREE.InstancedMesh {
  let count = 0;
  for (let i = 0; i < TOTAL; i++) if (blockSolid[i]) count++;

  const geo  = new THREE.BoxGeometry(1, 1, 1);
  const mat  = new THREE.MeshLambertMaterial();
  const mesh = new THREE.InstancedMesh(geo, mat, count);
  mesh.name  = 'terrainMesh';

  const mat4  = new THREE.Matrix4();
  const color = new THREE.Color();
  let inst    = 0;

  for (let z = 0; z < N; z++) {
    for (let y = 0; y < N; y++) {
      for (let x = 0; x < N; x++) {
        const i = idx(x, y, z);
        if (!blockSolid[i]) continue;
        mat4.setPosition(x + 0.5, y + 0.5, z + 0.5);
        mesh.setMatrixAt(inst, mat4);
        color.setHex(MATERIAL_TABLE[surfaceMaterial[i]].color);
        mesh.setColorAt(inst, color);
        inst++;
      }
    }
  }

  mesh.instanceMatrix.needsUpdate = true;
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  scene.add(mesh);
  return mesh;
}

// --- Lava point light (centroid of lava cells) ---------------------------

export function updateLavaLight(
  fluidAmounts: Float32Array,
  blockSolid: Uint8Array,
  light: THREE.PointLight,
): void {
  const fid = 2; // FluidType.Lava
  let sx = 0, sy = 0, sz = 0, cnt = 0;

  for (let z = 0; z < N; z++) {
    for (let y = 0; y < N; y++) {
      for (let x = 0; x < N; x++) {
        const i = idx(x, y, z);
        if (blockSolid[i]) continue;
        if (fluidAmounts[fi(fid, i)] < DEPRESSION) continue;
        sx += x; sy += y; sz += z; cnt++;
      }
    }
  }

  if (cnt > 0) {
    light.position.set(sx / cnt + 0.5, sy / cnt + 1.5, sz / cnt + 0.5);
    light.intensity = Math.min(3, cnt * 0.05);
    light.visible   = true;
  } else {
    light.visible = false;
  }
}
