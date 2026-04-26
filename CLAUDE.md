# Disaster Simulator 3D — Project Context

## What this is

3D real-world disaster visualization simulator berbasis web. Pakai Three.js + TypeScript + Web Worker. Inti: algoritma **Cellular Automata (CA)** multi-fluida yang dijalankan di Web Worker terpisah dari render thread.

**Dev server:** `npm run dev` → `http://localhost:5173`
**Stack:** Vite + TypeScript + Three.js 0.165

---

## File Structure

```
src/
  types.ts           — enums, interfaces, postMessage protocol
  materialTable.ts   — MATERIAL_TABLE, FLUID_TABLE constants (shared worker+main)
  worker.ts          — CA physics engine (Web Worker, NO Three.js)
  meshGenerator.ts   — buildFluidMesh(), buildTerrainMesh(), updateLavaLight()
  terrainImporter.ts — parseDEMAscii(), parseHeightmapPNG() (main thread only)
  main.ts            — Three.js scene, OrbitControls, UI, postMessage bridge
index.html           — UI panels, sliders, scenario dropdown, DEM file input
```

---

## Core Architecture

### Thread separation (CRITICAL)
- **Worker thread** (`worker.ts`): semua physics. Zero Three.js. Pure typed arrays.
- **Main thread** (`main.ts`): render, UI, mesh rebuild dari data worker.
- Komunikasi via `postMessage` dengan **Transferable buffers** (zero-copy).

### Grid
- `GRID_SIZE = 64` → 64³ = 262,144 voxels
- Index formula: `x + y*N + z*N*N`
- Double-buffering: `readFluid` (physics source) ↔ `writeFluid` (output), swap tiap tick

### Data arrays (worker-side)
```typescript
blockSolid:      Uint8Array[TOTAL]              // 0=air, 1=solid
surfaceMaterial: Uint8Array[TOTAL]              // SurfaceMaterial enum 0–9
readFluid:       Float32Array[FLUID_COUNT*TOTAL] // layout: [fluidId*TOTAL + cellIdx]
writeFluid:      Float32Array[FLUID_COUNT*TOTAL] // double-buffer pair
temperature:     Int16Array[TOTAL]              // °C × 10 fixed-point
soilSat:         Uint8Array[TOTAL]              // 0–255 soil saturation
```

### postMessage protocol
**Main → Worker:**
- `{ type: 'tick', params: EnvParams }` — advance one physics step
- `{ type: 'addFluid', x, y, z, fluid, amount }` — place fluid
- `{ type: 'setTerrain', blockSolid, surfaceMaterial }` — load DEM
- `{ type: 'loadScenario', preset }` — load preset bencana
- `{ type: 'reset' }` — clear all fluids, rebuild default terrain

**Worker → Main:**
- `{ type: 'tickDone', fluidAmounts, blockSolid, surfaceMaterial, temperature, tickCount, fluidCells }`
- Semua array adalah **transferable** (zero-copy, worker loses ownership)

---

## Fluid Types (FluidType enum, materialTable.ts)

| ID | Name   | Density | Viscosity | Behavior |
|----|--------|---------|-----------|----------|
| 0  | Water  | 1.00    | 0.05      | Reference fluid |
| 1  | Mud    | 1.80    | 0.55      | Heavy, slow, turns from water+saturated soil |
| 2  | Lava   | 2.80    | 0.80      | Very slow, emissive, solidifies on water contact |
| 3  | Oil    | 0.85    | 0.30      | Floats on water (density < 1) |
| 4  | Sewage | 1.05    | 0.12      | Slightly denser than water |

---

## Surface Materials (SurfaceMaterial enum, materialTable.ts)

| ID | Name     | Roughness | Absorption | Color    |
|----|----------|-----------|------------|----------|
| 0  | Bare     | 0.20      | 0.02       | #9e9e7e  |
| 1  | Concrete | 0.05      | 0.00       | #a0a0a0  |
| 2  | Soil     | 0.35      | 0.08       | #7a5c3a  |
| 3  | Sand     | 0.20      | 0.15       | #d4b483  |
| 4  | Rock     | 0.55      | 0.01       | #6b6b6b  |
| 5  | Forest   | 0.75      | 0.12       | #2d5a1b  |
| 6  | Grass    | 0.40      | 0.06       | #4a8c2a  |
| 7  | Asphalt  | 0.08      | 0.00       | #333333  |
| 8  | Clay     | 0.50      | 0.03       | #8c5a3a  |
| 9  | Gravel   | 0.45      | 0.10       | #808060  |

---

## Physics Logic (worker.ts)

### calculatePhysics(params: EnvParams)
Per tick:
1. `writeFluid.set(readFluid)` — copy baseline
2. `applyRain()` — tambah water ke top cell tiap kolom (O(N²))
3. `calculatePhysicsForFluid(fid)` × 5 — loop per fluid type
4. `applyAbsorption()` — soil/sand menyerap water + sewage
5. `applyFluidInteractions()` — lava+water→obsidian, water+soil→mud
6. `applyTemperature()` — lava cooling, solidify < 700°C
7. `applyEvaporation()` — water menguap jika ambientTemp > 30°C
8. Clamp all ≥ 0, swap buffers, `postResult()`

### calculatePhysicsForFluid(fid)
- Gravity: cek cell bawah, fill space jika ada
- Oil exception: skip fall jika heavy fluid (mud/lava) ada di bawah
- Lateral: 4-neighbor, diff-based flow dengan wind bias
- Per-cell roughness dari `MATERIAL_TABLE[surfaceMaterial[i]]`

### Key constants
```typescript
DEPRESSION = 0.01  // min amount untuk flow/render
MAX_CELL   = 1.0   // max total occupancy per cell
```

---

## Rendering (meshGenerator.ts)

### buildFluidMesh(fluidId, fluidAmounts, blockSolid, existingMesh, scene)
- Rebuild setiap tick (dispose old, create new BufferGeometry)
- Face culling: 6 arah, hide jika tetangga solid atau fluid ≥ current
- CCW winding verified via cross product per face direction
- Top face height = `amount` value (0–1 dalam voxel)
- `frustumCulled = false` (dynamic geometry, bounding sphere tidak reliable)
- `DoubleSide` material

### buildTerrainMesh(blockSolid, surfaceMaterial, scene)
- `InstancedMesh` — dibangun sekali (terrain static)
- Per-instance color dari `MATERIAL_TABLE[mat].color`

### updateLavaLight(fluidAmounts, blockSolid, light)
- Hitung centroid semua lava cells
- `PointLight` intensity ∝ jumlah lava cells

---

## Terrain Import (terrainImporter.ts)

### parseDEMAscii(text: string): DEMResult
- Format: ESRI ASCII Grid (.asc)
- Auto-parse header (ncols, nrows, nodata_value)
- Bilinear resample ke 64×64
- Normalisasi elevasi → voxel height (max 65% dari N)
- Surface material di-infer dari elevasi: >2000m→Rock, >800m→Grass, >200m→Soil, else→Sand

### parseHeightmapPNG(file: File): Promise<DEMResult>
- Grayscale PNG → brightness 0–255 → normalized height
- `createImageBitmap` + `OffscreenCanvas` (no external deps)

**Cara dapat DEM Indonesia:**
1. Download GeoTIFF dari indonesia-geospasial.com (SRTM 30m per provinsi)
2. Konversi via GDAL: `gdal_translate -of AAIGrid -outsize 64 64 input.tif output.asc`
3. Atau Python rasterio → normalize → save PNG 64×64

---

## Scenario Presets (loadScenario di worker.ts)

| Preset     | Terrain         | Fluids         | EnvParams |
|------------|-----------------|----------------|-----------|
| flood      | urban (grid bangunan) | Water      | rain=0.02, windX=0.08 |
| volcanic   | cone mountain   | Lava           | temp=400 |
| mudslide   | steep hill      | Water→Mud      | rain=0.015 |
| oilspill   | coastal         | Water + Oil    | windX=0.12 |
| tsunami    | coastal         | Water (bulk)   | windZ=0.25 |

---

## Current State

### Selesai (implemented)
- [x] Stage 0: Data structures (7 arrays, enums, lookup tables)
- [x] Stage 1: Grid 32³ → 64³
- [x] Stage 2: Per-cell surface material + terrain color
- [x] Stage 3: Multi-fluid physics (5 fluids, density, viscosity, float/sink, interactions)
- [x] Stage 4: Environmental params (rain, wind, temperature, evaporation)
- [x] Stage 5: DEM import (.asc + PNG heightmap)
- [x] Stage 6: 5 disaster scenario presets
- [x] Stage 8 (partial): Per-fluid mesh, lava glow point light, terrain vertex color

### Selesai (lanjutan)
- [x] Stage 7: Chunk-based optimization (16³ chunks, active-chunk transfer, physics skip)
  - 64³ world dibagi 4³=64 chunks × 16³=4096 cells
  - postResult: kirim hanya active chunks (~1.6 MB) vs full buffer (10.5 MB)
  - `markShouldProcess()`: skip physics di empty chunks + face-neighbor marking
  - `terrainChangedThisTick` flag: terrain dikirim hanya jika berubah (termasuk lava solidify)
  - Main thread: `displayFluidAmounts` di-patch per chunk; terrain rebuild otomatis

### Belum diimplementasi
- [ ] Viscosity sebagai parameter UI terpisah (saat ini embedded di FLUID_TABLE)
- [ ] Water surface smooth normals (Sobel gradient dari height field)
- [ ] Land cover CSV overlay untuk DEM import
- [ ] Sediment/erosion system (sedimentLoad array sudah direncanakan)
- [ ] WebGL shader untuk lava glow (saat ini pakai emissive material)

---

## Known Issues / Decisions

- `const enum` tidak bisa dipakai sebagai runtime value → expose ke `window` sebagai plain object
- Worker `postMessage` perlu cast `(self as any).postMessage()` karena TypeScript lib mismatch
- Terrain mesh dibangun SEKALI saat tick pertama — jika terrain berubah (setTerrain/loadScenario), `terrainMesh` harus di-clear manual di main.ts sebelum rebuild
- `frustumCulled = false` pada semua fluid meshes — bounding sphere tidak reliable untuk dynamic geometry

---

## Dev Commands

```bash
npm run dev    # start Vite dev server → localhost:5173
npm run build  # production build
npx tsc --noEmit  # type check only
```

## Console Debug API

```javascript
// Available in browser console:
addFluid(x, y, z, fluidType, amount)
FluidType  // { Water:0, Mud:1, Lava:2, Oil:3, Sewage:4 }

// Examples:
addFluid(32, 40, 32, FluidType.Lava, 2.0)
addFluid(10, 35, 10, FluidType.Water, 3.0)
```
