import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import {
  GRID_SIZE, FLUID_COUNT, FluidType,
  CHUNK_SIZE, CHUNKS_PER_AXIS, TOTAL_CHUNKS, CHUNK_TOTAL,
  EnvParams, WorkerInMessage, WorkerOutMessage, ActiveChunkData,
} from './types';
import { buildFluidMesh, buildTerrainMesh, updateLavaLight } from './meshGenerator';
import { parseDEMAscii, parseHeightmapPNG } from './terrainImporter';

const N   = GRID_SIZE;
const CS  = CHUNK_SIZE;
const CPA = CHUNKS_PER_AXIS;
const CT  = CHUNK_TOTAL;

// --- Three.js Setup ------------------------------------------------------

const renderer = new THREE.WebGLRenderer({ antialias: true });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight);
renderer.shadowMap.enabled = true;
document.body.appendChild(renderer.domElement);

const scene  = new THREE.Scene();
scene.background = new THREE.Color(0x0a0a1a);
scene.fog = new THREE.Fog(0x0a0a1a, 80, 180);

const camera = new THREE.PerspectiveCamera(55, innerWidth / innerHeight, 0.1, 500);
camera.position.set(N * 0.9, N * 0.8, N * 1.1);
camera.lookAt(N / 2, 0, N / 2);

const controls = new OrbitControls(camera, renderer.domElement);
controls.target.set(N / 2, N / 4, N / 2);
controls.enableDamping = true;
controls.dampingFactor = 0.08;
controls.update();

scene.add(new THREE.AmbientLight(0xffffff, 0.5));
const sun = new THREE.DirectionalLight(0xfff4e0, 1.2);
sun.position.set(30, 60, 30);
sun.castShadow = true;
scene.add(sun);

const lavaLight = new THREE.PointLight(0xff4400, 0, 40);
lavaLight.visible = false;
scene.add(lavaLight);

const grid = new THREE.GridHelper(N, N, 0x223344, 0x223344);
grid.position.set(N / 2, 0, N / 2);
scene.add(grid);

// --- Worker --------------------------------------------------------------

const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });

const fluidMeshes = new Map<number, THREE.Mesh | null>();
for (let f = 0; f < FLUID_COUNT; f++) fluidMeshes.set(f, null);

let terrainMesh: THREE.InstancedMesh | null = null;
let simRunning  = true;
let simDelay    = 100;
let tickPending = false;
let tickCount   = 0;

// --- Display buffers (main-thread owned, patched from worker chunks) ------

const TOTAL = N * N * N;
const displayFluidAmounts   = new Float32Array(FLUID_COUNT * TOTAL);
let   displayBlockSolid     = new Uint8Array(TOTAL);
let   displaySurfaceMaterial = new Uint8Array(TOTAL);
let   prevChunkActivity      = new Uint8Array(TOTAL_CHUNKS);

function zeroChunk(cid: number): void {
  const cx = cid % CPA;
  const cy = Math.floor(cid / CPA) % CPA;
  const cz = Math.floor(cid / (CPA * CPA));
  for (let f = 0; f < FLUID_COUNT; f++) {
    const dstOff = f * TOTAL;
    for (let lz = 0; lz < CS; lz++) {
      for (let ly = 0; ly < CS; ly++) {
        for (let lx = 0; lx < CS; lx++) {
          const gi = (cx*CS+lx) + (cy*CS+ly)*N + (cz*CS+lz)*N*N;
          displayFluidAmounts[dstOff + gi] = 0;
        }
      }
    }
  }
}

function patchChunk(chunk: ActiveChunkData): void {
  const { cx, cy, cz, fluidAmounts } = chunk;
  for (let f = 0; f < FLUID_COUNT; f++) {
    const srcOff = f * CT;
    const dstOff = f * TOTAL;
    for (let lz = 0; lz < CS; lz++) {
      for (let ly = 0; ly < CS; ly++) {
        for (let lx = 0; lx < CS; lx++) {
          const li = lx + ly * CS + lz * CS * CS;
          const gi = (cx*CS+lx) + (cy*CS+ly)*N + (cz*CS+lz)*N*N;
          displayFluidAmounts[dstOff + gi] = fluidAmounts[srcOff + li];
        }
      }
    }
  }
}

// -------------------------------------------------------------------------

let envParams: EnvParams = {
  gravity:     1.0,
  flowSpeed:   0.70,
  rainRate:    0.0,
  windX:       0.0,
  windZ:       0.0,
  ambientTemp: 20,
};

function sendTick(): void {
  if (!simRunning || tickPending) return;
  tickPending = true;
  const msg: WorkerInMessage = { type: 'tick', params: envParams };
  worker.postMessage(msg);
}

worker.onmessage = (e: MessageEvent<WorkerOutMessage>) => {
  const msg = e.data;
  if (msg.type !== 'tickDone') return;

  tickPending = false;
  tickCount   = msg.tickCount;

  // Zero chunks that had fluid last tick but not this tick
  for (let cid = 0; cid < TOTAL_CHUNKS; cid++) {
    if (prevChunkActivity[cid] && !msg.chunkActivity[cid]) {
      zeroChunk(cid);
    }
  }

  // Patch active chunks into display buffer
  for (const chunk of msg.activeChunks) {
    patchChunk(chunk);
  }
  prevChunkActivity = msg.chunkActivity as Uint8Array<ArrayBuffer>;

  // Terrain update: rebuild when terrain changes (lava solidify, scenario load, etc.)
  if (msg.terrainChanged && msg.blockSolid && msg.surfaceMaterial) {
    displayBlockSolid.set(msg.blockSolid);
    displaySurfaceMaterial.set(msg.surfaceMaterial);
    if (terrainMesh) {
      scene.remove(terrainMesh);
      terrainMesh.geometry.dispose();
      (terrainMesh.material as THREE.Material).dispose();
      terrainMesh = null;
    }
    terrainMesh = buildTerrainMesh(displayBlockSolid, displaySurfaceMaterial, scene);
  }

  // Rebuild fluid meshes
  for (let fid = 0; fid < FLUID_COUNT; fid++) {
    const existing = fluidMeshes.get(fid) ?? null;
    const updated  = buildFluidMesh(fid, displayFluidAmounts, displayBlockSolid, existing, scene);
    updated.frustumCulled = false;
    fluidMeshes.set(fid, updated);
  }

  updateLavaLight(displayFluidAmounts, displayBlockSolid, lavaLight);
  updateStats(msg.fluidCells);

  if (simRunning) setTimeout(sendTick, simDelay);
};

function updateStats(fluidCells: number[]): void {
  const names = ['Water', 'Mud', 'Lava', 'Oil', 'Sewage'];
  const el    = document.getElementById('fluidStats');
  if (!el) return;
  el.innerHTML = names.map((n, i) => `${n}: ${fluidCells[i]}`).join('<br>');
  (document.getElementById('tickCount') as HTMLElement).textContent = String(tickCount);
}

function clearMeshes(): void {
  for (let fid = 0; fid < FLUID_COUNT; fid++) {
    const m = fluidMeshes.get(fid);
    if (m) { scene.remove(m); m.geometry.dispose(); (m.material as THREE.Material).dispose(); }
    fluidMeshes.set(fid, null);
  }
  if (terrainMesh) {
    scene.remove(terrainMesh);
    terrainMesh.geometry.dispose();
    (terrainMesh.material as THREE.Material).dispose();
    terrainMesh = null;
  }
  displayFluidAmounts.fill(0);
  prevChunkActivity.fill(0);
}

// --- Expose addFluid for console -----------------------------------------

function addFluid(x: number, y: number, z: number, fluid: number, amount: number): void {
  const msg: WorkerInMessage = { type: 'addFluid', x, y, z, fluid, amount };
  worker.postMessage(msg);
}
(window as unknown as Record<string, unknown>).addFluid  = addFluid;
(window as unknown as Record<string, unknown>).FluidType = {
  Water: 0, Mud: 1, Lava: 2, Oil: 3, Sewage: 4,
};

// --- UI ------------------------------------------------------------------

function q<T extends HTMLElement>(id: string) { return document.getElementById(id) as T; }
function slider(id: string, cb: (v: number) => void): void {
  q<HTMLInputElement>(id).addEventListener('input', e => cb(Number((e.target as HTMLInputElement).value)));
}

slider('simSpeed',    v => { simDelay = 510 - v; });
slider('flowSpeed',   v => { envParams.flowSpeed = v; });
slider('rainRate',    v => { envParams.rainRate = v; });
slider('windX',       v => { envParams.windX = v; });
slider('windZ',       v => { envParams.windZ = v; });
slider('ambientTemp', v => { envParams.ambientTemp = v; });

q('btnAddWater').addEventListener('click', () => {
  const amt = Number(q<HTMLInputElement>('addAmount').value);
  addFluid(Math.floor(N / 4), Math.floor(N / 2), Math.floor(N / 2), FluidType.Water, amt);
});

q('btnRain').addEventListener('click', () => {
  const amt = Number(q<HTMLInputElement>('addAmount').value);
  for (let i = 0; i < 12; i++) {
    const rx = 2 + Math.floor(Math.random() * (N - 4));
    const rz = 2 + Math.floor(Math.random() * (N - 4));
    addFluid(rx, N - 2, rz, FluidType.Water, amt * 0.25);
  }
});

q('btnAddLava').addEventListener('click', () => {
  const amt = Number(q<HTMLInputElement>('addAmount').value);
  addFluid(Math.floor(N / 2), Math.floor(N * 0.75), Math.floor(N / 2), FluidType.Lava, amt);
});

q('btnAddMud').addEventListener('click', () => {
  const amt = Number(q<HTMLInputElement>('addAmount').value);
  addFluid(Math.floor(N / 4), Math.floor(N / 2), Math.floor(N / 2), FluidType.Mud, amt);
});

q('btnAddOil').addEventListener('click', () => {
  const amt = Number(q<HTMLInputElement>('addAmount').value);
  addFluid(Math.floor(N / 2), Math.floor(N / 2), Math.floor(N / 4), FluidType.Oil, amt);
});

q('btnToggle').addEventListener('click', () => {
  simRunning = !simRunning;
  q('btnToggle').textContent = simRunning ? 'Pause' : 'Resume';
  if (simRunning) sendTick();
});

q('btnReset').addEventListener('click', () => {
  tickPending = false;
  clearMeshes();
  worker.postMessage({ type: 'reset' } satisfies WorkerInMessage);
  setTimeout(sendTick, 150);
});

q('scenarioSelect').addEventListener('change', (e) => {
  const preset = (e.target as HTMLSelectElement).value;
  if (!preset) return;
  tickPending = false;
  clearMeshes();
  worker.postMessage({ type: 'loadScenario', preset } satisfies WorkerInMessage);

  const presetEnv: Record<string, Partial<EnvParams>> = {
    flood:    { rainRate: 0.02, windX: 0.08, windZ: 0.0,  ambientTemp: 18 },
    volcanic: { rainRate: 0.0,  windX: 0.05, windZ: 0.0,  ambientTemp: 400 },
    mudslide: { rainRate: 0.015, windX: 0.0, windZ: 0.0,  ambientTemp: 15 },
    oilspill: { rainRate: 0.002, windX: 0.12, windZ: 0.04, ambientTemp: 22 },
    tsunami:  { rainRate: 0.0,  windX: 0.0,  windZ: 0.25, ambientTemp: 20 },
  };
  if (presetEnv[preset]) Object.assign(envParams, presetEnv[preset]);
  setTimeout(sendTick, 150);
});

q('demInput').addEventListener('change', async (e) => {
  const file = (e.target as HTMLInputElement).files?.[0];
  if (!file) return;
  let result;
  if (file.name.endsWith('.asc') || file.name.endsWith('.txt')) {
    result = parseDEMAscii(await file.text());
  } else {
    result = await parseHeightmapPNG(file);
  }
  clearMeshes();
  worker.postMessage(
    { type: 'setTerrain', blockSolid: result.blockSolid, surfaceMaterial: result.surfaceMaterial },
    [result.blockSolid.buffer, result.surfaceMaterial.buffer],
  );
  setTimeout(sendTick, 150);
});

// --- Init ----------------------------------------------------------------

worker.postMessage({ type: 'reset' } satisfies WorkerInMessage);
requestAnimationFrame(() => sendTick());

// --- Resize --------------------------------------------------------------

window.addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight);
});

// --- Render loop ---------------------------------------------------------

let lastTime = 0, frames = 0, fpsTimer = 0;

function animate(time: number): void {
  requestAnimationFrame(animate);
  const dt = time - lastTime;
  lastTime = time;
  frames++;
  fpsTimer += dt;
  if (fpsTimer >= 500) {
    q('fps').textContent = `FPS: ${Math.round(frames / (fpsTimer / 1000))}`;
    frames = 0; fpsTimer = 0;
  }
  controls.update();
  renderer.render(scene, camera);
}

requestAnimationFrame(animate);
