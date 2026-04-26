Plan: Multi-Fluid Real-World Disaster Simulator
Context
Simulator saat ini hanya mendukung satu fluida (air) dengan properti global (roughness, flowSpeed). Tujuan: extend ke sistem multi-fluida, per-cell surface material, kondisi lingkungan (hujan, angin, suhu), import terrain dunia nyata (DEM), dan skenario bencana. Ini untuk visualisasi bencana nyata (banjir, erupsi, mudslide, tumpahan minyak, tsunami).

Jawaban singkat: Ya, sangat mungkin. Arsitektur CA yang ada sudah benar — tinggal extend data per-cell dan loop physics.

Critical Files
src/types.ts — semua enum/interface baru harus didefinisikan di sini dulu
src/worker.ts — refactor calculatePhysics() → calculatePhysicsForFluid(fid)
src/meshGenerator.ts — buildWaterMesh() → buildFluidMesh(fid, props, ...)
src/main.ts — UI env params, multi-mesh, scenario loader
src/terrainImporter.ts — baru, DEM ASCII + PNG parser
src/scenarios.ts — baru, 5 preset bencana
src/materialTable.ts — baru, MATERIAL_TABLE + FLUID_TABLE constants
Stage 0 — Data Structure Redesign (Prerequisite)
Complexity: Simple | Effort: 2–3 jam

Ganti 2 array → 7 array per-cell di worker:

// Static (set once)
const blockSolid       = new Uint8Array(TOTAL);    // 0=air, 1=solid
const surfaceMaterial  = new Uint8Array(TOTAL);    // SurfaceMaterial enum
const elevation        = new Uint16Array(TOTAL);   // cm (DEM)

// Dynamic double-buffered — layout: [fluidId * TOTAL + cellIdx]
const FLUID_COUNT = 5;
let readFluid  = new Float32Array(FLUID_COUNT * TOTAL);
let writeFluid = new Float32Array(FLUID_COUNT * TOTAL);

// Environmental state
const temperature  = new Int16Array(TOTAL);   // °C × 10, fixed-point
const soilSat      = new Uint8Array(TOTAL);   // 0–255 saturation
FluidType enum:

export const enum FluidType { Water=0, Mud=1, Lava=2, Oil=3, Sewage=4 }
SurfaceMaterial enum:

export const enum SurfaceMaterial {
  Bare=0, Concrete=1, Soil=2, Sand=3, Rock=4,
  Forest=5, Grass=6, Asphalt=7, Clay=8, Gravel=9
}
Lookup tables (constants, bukan per-cell):

// materialTable.ts
interface MaterialProps { roughness: number; absorption: number; heatRetention: number; friction: number }
interface FluidProps    { density: number; viscosity: number; maxStack: number; colorHex: number; opacity: number }

const MATERIAL_TABLE: Record<SurfaceMaterial, MaterialProps>
const FLUID_TABLE:    Record<FluidType, FluidProps>
// e.g. Water: { density:1.0, viscosity:0.05, maxStack:1.0, colorHex:0x1a6bff, opacity:0.80 }
// e.g. Lava:  { density:2.8, viscosity:0.80, maxStack:1.0, colorHex:0xff4500, opacity:1.00 }
Memory budget @ 64³ (262,144 cells):

Array	Bytes
blockSolid + surfaceMaterial	524 KB
readFluid + writeFluid (5 fluids)	10.5 MB
temperature + soilSat + elevation	1.3 MB
Total	~12.5 MB
New EnvParams (replace SimParams):

export interface EnvParams {
  gravity: number;    // 1.0
  rainRate: number;   // m/tick added ke top cells
  windX: number;      // lateral bias −0.3..0.3
  windZ: number;
  ambientTemp: number; // °C, untuk evaporation + lava cooling
}
Stage 1 — Grid Upgrade 32³ → 64³
Complexity: Simple | Effort: 1 jam

Ubah GRID_SIZE = 64 di types.ts
Pre-allocated geometry buffers di meshGenerator.ts perlu diperbesar (positions = 37.7 MB untuk worst case — pre-alloc sekali)
Verifikasi: simulasi air berjalan di 64³ tanpa regresi FPS
Stage 2 — Per-Cell Surface Material
Complexity: Simple | Effort: 3–4 jam

Perubahan di worker.ts — lateral flow pakai per-cell roughness:

// Ganti: const flowBudget = amount * flowSpeed * roughness;
// Dengan:
const matProps = MATERIAL_TABLE[surfaceMaterial[i]];
const flowBudget = amount * flowSpeed * (1.0 - matProps.roughness);
Tambah absorption pass setelah lateral flow:

function applyAbsorption(i: number): void {
  const absRate = MATERIAL_TABLE[surfaceMaterial[i]].absorption;
  const remaining = 1.0 - soilSat[i] / 255;
  const absorbed = readFluid[FluidType.Water * TOTAL + i] * absRate * remaining;
  writeFluid[FluidType.Water * TOTAL + i] -= absorbed;
  soilSat[i] = Math.min(255, soilSat[i] + Math.round(absorbed * 50));
}
Extend buildTerrainMesh() — tambah param surfaceMaterial, gunakan mesh.setColorAt() per instance dari MATERIAL_COLOR_TABLE.

Verifikasi: Air di Concrete mengalir cepat + tidak diserap; Soil memperlambat + mengurangi volume.

Stage 3 — Multi-Fluid Physics
Complexity: Hard | Effort: 8–12 jam

Refactor calculatePhysics() → loop per fluid:

function calculatePhysics(params: EnvParams): void {
  writeFluid.set(readFluid);
  applyRain(params.rainRate);
  for (let fid = 0; fid < FLUID_COUNT; fid++) {
    calculatePhysicsForFluid(fid as FluidType, params);
  }
  applyFluidInteractions();   // cross-fluid reactions
  applyTemperatureStep(params.ambientTemp);
  clampAll();
  swap();
}
calculatePhysicsForFluid: sama dengan loop lama tapi:

Index offset: fluidOffset = fid * TOTAL
Gravity check pakai totalOccupancy(i) = sum semua fluida di cell itu
Oil (density < 1): skip fall jika cell bawah punya heavy fluid
effectiveSpeed = gravity * (1 - props.viscosity) * matFriction
Fluid interactions (pass terpisah):

// Lava + Water → solidify + evaporate
if (lavaAmt > 0.1 && waterAmt > 0.1) {
  const reacted = Math.min(lavaAmt, waterAmt) * 0.3;
  // kurangi keduanya; jika lava habis → blockSolid[i]=1, material=Rock
}
// Water + Soil saturasi penuh → Mud
if (waterAmt > 0.2 && surfaceMaterial[i] === SurfaceMaterial.Soil && soilSat[i] > 200) {
  // convert sebagian water → mud
}
Rendering: Ganti buildWaterMesh() → buildFluidMesh(fid, props, ...). Per fluid punya THREE.Mesh sendiri dengan material dari FLUID_TABLE[fid].colorHex.

Verifikasi:

Oil float di atas water setelah banyak tick
Lava solidify saat kontak water
Mud lebih lambat dari water di terrain sama
Stage 4 — Environmental Parameters
Complexity: Medium | Effort: 4–6 jam

// Rain: tambah water ke topmost non-solid cell tiap kolom XZ
function applyRain(rate: number): void { /* O(N²) column scan */ }

// Wind: bias lateral flow
// windBias[dir] ditambahkan ke diff sebelum dikalikan flowSpeed

// Lava cooling:
// temperature[i] turun per tick berdasarkan (1 - heatRetention) * (temp - ambient)
// Jika temp < 700°C → blockSolid=1, material=Rock

// Evaporation:
// Jika ambientTemp > 30°C → kurangi water per tick
UI: tambah sliders Rain Rate, Wind X/Z, Ambient Temp di index.html.

Stage 5 — Real-World Terrain Import (DEM)
Complexity: Medium | Effort: 5–7 jam

File baru: src/terrainImporter.ts

Support dua format:

ESRI ASCII Grid (.asc) — parse header (ncols, nrows, cellsize, nodata), bilinear resample ke N×N, normalisasi elevasi ke voxel height
Heightmap PNG — createImageBitmap() + OffscreenCanvas, R+G channel = elevation (16-bit)
export function parseDEMAscii(text: string, N: number): DEMResult
export async function parseHeightmapPNG(file: File, N: number): Promise<DEMResult>

interface DEMResult {
  blockSolid: Uint8Array; surfaceMaterial: Uint8Array;
  elevation: Uint16Array; gridSize: number;
}
Surface material di-infer dari elevasi: > 2000m → Rock, > 800m → Grass, < 800m → Soil. Override dengan land cover CSV opsional.

Kirim ke worker via postMessage({ type: 'setTerrain', ... }, [transferables]).

Stage 6 — Disaster Scenario Presets
Complexity: Simple | Effort: 3–4 jam

File baru: src/scenarios.ts

5 preset:

Preset	Fluid	EnvParams Highlight
Urban Flood	Water	rainRate=0.02, windX=0.1
Volcanic Eruption	Lava	ambientTemp=400
Hillside Mudslide	Water (→Mud)	rainRate=0.015, soil terrain
Coastal Oil Spill	Water + Oil	windX=0.15
Tsunami	Water (bulk)	windZ=0.3, coastal terrain
Setiap preset: { envParams, sources[], terrainFn? }. Main thread kirim reset + setTerrain + sequence addFluid messages.

UI: dropdown "Scenario" + tombol "Load".

Stage 7 — Chunk-Based Dynamic World
Complexity: Hard | Effort: 12–16 jam

Chunk 16³ = 4096 cells. Dunia 128³ = 512 chunks.

interface Chunk {
  id: number; worldOffsetX/Y/Z: number;
  active: boolean; dirty: boolean;
  readFluid: Float32Array;   // FLUID_COUNT * CHUNK_TOTAL
  writeFluid: Float32Array;
  blockSolid: Uint8Array; surfaceMaterial: Uint8Array;
}
Ghost cells: setiap chunk punya border 1-voxel dari chunk tetangga, di-copy sebelum tick. Physics jalan di 18³ = 5832 cells per chunk. Boundary changes ditulis balik ke chunk tetangga setelah tick.

postMessage efficiency: hanya kirim dirty chunks, bukan full world:

// Worker → main
dirtyChunks: Array<{ chunkId, fluidAmounts: Float32Array, blockSolid: Uint8Array }>
Di 128³ world dengan ~20 active chunks: transfer 20 × 5 × 4096 × 4 = 1.6 MB vs. 10.5 MB full world.

Stage 8 — Rendering Upgrades (Parallel dengan Stage 7)
Complexity: Medium | Effort: 5–7 jam

Per-fluid mesh: Map<FluidType, THREE.Mesh> — 5 meshes dengan material terpisah
Lava glow: MeshStandardMaterial + emissive: 0xff2200, emissiveIntensity driven by temperature array; tambah PointLight di centroid lava
Water: smooth normals via Sobel gradient dari height values → lebih realistis tanpa shader
Terrain: per-instance color dari MATERIAL_COLOR_TABLE
Dependency Graph
Stage 0 (Data) → Stage 1 (64³) → Stage 2 (Materials) → Stage 3 (Multi-Fluid)
                                                              ├── Stage 4 (Env)
                                                              ├── Stage 5 (DEM)
                                                              ├── Stage 6 (Scenarios) ← needs 3+4+5
                                                              └── Stage 7 (Chunks)
Stage 8 (Rendering) — parallel, needs Stage 3 done
Reuse vs Replace
Existing Code	Keputusan
idx() / inBounds()	Reuse — benar, copy ke shared util
Lateral flow inner loop	Refactor menjadi calculatePhysicsForFluid(fid)
buildWaterMesh() winding logic	Reuse — CCW winding sudah benar
buildTerrainMesh() InstancedMesh	Extend — tambah per-instance color
Double-buffer swap pattern	Reuse persis
postMessage protocol	Extend — tambah variant baru, payload baru
SimParams	Extend → EnvParams
Total Effort
Stage	Jam
0–2 (Foundation)	6–8
3 (Multi-Fluid)	8–12
4–6 (Env + DEM + Scenarios)	12–17
7–8 (Chunks + Rendering)	17–23
Total	43–60 jam
Add Comment