import {
  GRID_SIZE, FLUID_COUNT, FluidType, SurfaceMaterial,
  MATERIAL_TABLE, FLUID_TABLE,
  CHUNK_SIZE, CHUNKS_PER_AXIS, TOTAL_CHUNKS, CHUNK_TOTAL,
  EnvParams, WorkerInMessage, WorkerOutMessage, ActiveChunkData,
} from './types';

// --- Grid constants ------------------------------------------------------

const N     = GRID_SIZE;
const TOTAL = N * N * N;

// Chunk constants
const CS  = CHUNK_SIZE;        // 16
const CPA = CHUNKS_PER_AXIS;   // 4
const CT  = CHUNK_TOTAL;       // 4096

const DEPRESSION = 0.01;
const MAX_CELL   = 1.0;

// --- Grid state ----------------------------------------------------------

let blockSolid      = new Uint8Array(TOTAL);
let surfaceMaterial = new Uint8Array(TOTAL);
let readFluid       = new Float32Array(FLUID_COUNT * TOTAL);
let writeFluid      = new Float32Array(FLUID_COUNT * TOTAL);
const temperature   = new Int16Array(TOTAL);   // °C × 10
const soilSat       = new Uint8Array(TOTAL);   // 0–255

let tickCount = 0;
let terrainChangedThisTick = false;

// Which chunks should run physics this tick (active + face-neighbors)
const chunkShouldProcess = new Uint8Array(TOTAL_CHUNKS);

// --- Index helpers -------------------------------------------------------

function idx(x: number, y: number, z: number): number {
  return x + y * N + z * N * N;
}

function inBounds(x: number, y: number, z: number): boolean {
  return x >= 0 && x < N && y >= 0 && y < N && z >= 0 && z < N;
}

function fi(fluidId: number, cellIdx: number): number {
  return fluidId * TOTAL + cellIdx;
}

function totalOccupancy(cellIdx: number): number {
  let sum = 0;
  for (let f = 0; f < FLUID_COUNT; f++) sum += readFluid[fi(f, cellIdx)];
  return sum;
}

function hasHeavyFluid(cellIdx: number): boolean {
  return readFluid[fi(FluidType.Mud,  cellIdx)] > DEPRESSION
      || readFluid[fi(FluidType.Lava, cellIdx)] > DEPRESSION;
}

// --- Chunk helpers -------------------------------------------------------

function chunkHasAnyFluid(cx: number, cy: number, cz: number): boolean {
  for (let lz = 0; lz < CS; lz++) {
    for (let ly = 0; ly < CS; ly++) {
      for (let lx = 0; lx < CS; lx++) {
        const gi = idx(cx * CS + lx, cy * CS + ly, cz * CS + lz);
        for (let f = 0; f < FLUID_COUNT; f++) {
          if (readFluid[fi(f, gi)] >= DEPRESSION) return true;
        }
      }
    }
  }
  return false;
}

/** Mark chunks to process: any chunk with fluid + its 6 face-neighbors. */
function markShouldProcess(): void {
  chunkShouldProcess.fill(0);
  for (let cz = 0; cz < CPA; cz++) {
    for (let cy = 0; cy < CPA; cy++) {
      for (let cx = 0; cx < CPA; cx++) {
        if (!chunkHasAnyFluid(cx, cy, cz)) continue;
        const DIRS: [number, number, number][] = [
          [0,0,0],[1,0,0],[-1,0,0],[0,1,0],[0,-1,0],[0,0,1],[0,0,-1],
        ];
        for (const [dx, dy, dz] of DIRS) {
          const nx = cx + dx, ny = cy + dy, nz = cz + dz;
          if (nx >= 0 && nx < CPA && ny >= 0 && ny < CPA && nz >= 0 && nz < CPA)
            chunkShouldProcess[nx + ny * CPA + nz * CPA * CPA] = 1;
        }
      }
    }
  }
}

// --- Terrain builders ----------------------------------------------------

function buildDefaultTerrain(): void {
  blockSolid.fill(0);
  surfaceMaterial.fill(0);

  for (let z = 0; z < N; z++) {
    for (let x = 0; x < N; x++) {
      const i = idx(x, 0, z);
      blockSolid[i]      = 1;
      surfaceMaterial[i] = SurfaceMaterial.Concrete;
    }
  }
  for (let y = 0; y < 8; y++) {
    for (let k = 0; k < N; k++) {
      const ws2 = [idx(0,y,k), idx(N-1,y,k), idx(k,y,0), idx(k,y,N-1)];
      for (const wi of ws2) {
        blockSolid[wi]      = 1;
        surfaceMaterial[wi] = SurfaceMaterial.Rock;
      }
    }
  }
  const cx = Math.floor(N / 2), cz = Math.floor(N / 2);
  for (let z = cz - 8; z <= cz + 8; z++) {
    for (let x = cx - 8; x <= cx + 8; x++) {
      const dist = Math.sqrt((x - cx) ** 2 + (z - cz) ** 2);
      const h = Math.max(0, Math.round(10 - dist * 1.2));
      for (let y = 1; y <= h; y++) {
        if (!inBounds(x, y, z)) continue;
        const i = idx(x, y, z);
        blockSolid[i]      = 1;
        surfaceMaterial[i] = y === h ? SurfaceMaterial.Soil : SurfaceMaterial.Rock;
      }
    }
  }
}

function buildUrbanTerrain(): void {
  blockSolid.fill(0);
  surfaceMaterial.fill(0);
  const half = Math.floor(N / 2);

  for (let z = 0; z < N; z++) {
    for (let x = 0; x < N; x++) {
      const i = idx(x, 0, z);
      blockSolid[i] = 1;
      const isRoad = (x % 10 < 2) || (z % 10 < 2);
      surfaceMaterial[i] = isRoad ? SurfaceMaterial.Asphalt : SurfaceMaterial.Concrete;
    }
  }
  for (let bz = 0; bz < N; bz += 10) {
    for (let bx = 0; bx < N; bx += 10) {
      const bh = 2 + Math.floor(Math.random() * 4);
      for (let y = 1; y <= bh; y++) {
        for (let dz = 3; dz < 9; dz++) {
          for (let dx = 3; dx < 9; dx++) {
            const x = bx + dx, z = bz + dz;
            if (!inBounds(x, y, z)) continue;
            const i = idx(x, y, z);
            blockSolid[i]      = 1;
            surfaceMaterial[i] = SurfaceMaterial.Concrete;
          }
        }
      }
    }
  }
  for (let z = 0; z < N; z++) {
    for (let x = half; x < N; x++) {
      const extra = Math.floor((x - half) / 12);
      for (let e = 1; e <= extra; e++) {
        const i = idx(x, e, z);
        if (!blockSolid[i]) {
          blockSolid[i]      = 1;
          surfaceMaterial[i] = SurfaceMaterial.Concrete;
        }
      }
    }
  }
}

function buildVolcanicTerrain(): void {
  blockSolid.fill(0);
  surfaceMaterial.fill(0);
  const cx = Math.floor(N / 2), cz = Math.floor(N / 2);

  for (let z = 0; z < N; z++) {
    for (let x = 0; x < N; x++) {
      const dist = Math.sqrt((x - cx) ** 2 + (z - cz) ** 2);
      const h = Math.max(1, Math.round(N * 0.5 - dist * 0.8));
      for (let y = 0; y <= Math.min(h, N - 1); y++) {
        const i = idx(x, y, z);
        blockSolid[i]      = 1;
        surfaceMaterial[i] = SurfaceMaterial.Rock;
      }
    }
  }
  for (let z = cz - 3; z <= cz + 3; z++) {
    for (let x = cx - 3; x <= cx + 3; x++) {
      const dist = Math.sqrt((x - cx) ** 2 + (z - cz) ** 2);
      if (dist <= 3 && inBounds(x, 0, z)) {
        for (let y = N - 1; y >= 0; y--) {
          if (blockSolid[idx(x, y, z)]) {
            blockSolid[idx(x, y, z)] = 0;
            break;
          }
        }
      }
    }
  }
}

function buildCoastalTerrain(): void {
  blockSolid.fill(0);
  surfaceMaterial.fill(0);
  const shore = Math.floor(N * 0.35);

  for (let z = 0; z < N; z++) {
    for (let x = 0; x < N; x++) {
      const h = x < shore ? 1 : 1 + Math.floor((x - shore) * 0.3);
      for (let y = 0; y <= Math.min(h, N - 1); y++) {
        const i = idx(x, y, z);
        blockSolid[i]      = 1;
        surfaceMaterial[i] = x < shore + 5 ? SurfaceMaterial.Sand : SurfaceMaterial.Grass;
      }
    }
  }
}

function buildHillTerrain(): void {
  blockSolid.fill(0);
  surfaceMaterial.fill(0);

  for (let z = 0; z < N; z++) {
    for (let x = 0; x < N; x++) {
      const h = 1 + Math.floor((N - 1 - x) * 0.5);
      for (let y = 0; y <= Math.min(h, N - 1); y++) {
        const i = idx(x, y, z);
        blockSolid[i]      = 1;
        surfaceMaterial[i] = y === h ? SurfaceMaterial.Soil : SurfaceMaterial.Rock;
      }
    }
  }
}

// --- Physics -------------------------------------------------------------

const LATERAL_DIRS: [number, number][] = [[1,0],[-1,0],[0,1],[0,-1]];

function calculatePhysicsForFluid(fid: number, params: EnvParams): void {
  const props      = FLUID_TABLE[fid];
  const viscDampen = 1.0 - props.viscosity;
  const isLight    = props.density < 1.0;
  const windBias   = [params.windX, -params.windX, params.windZ, -params.windZ];

  for (let cz = 0; cz < CPA; cz++) {
    for (let cy = 0; cy < CPA; cy++) {
      for (let cx = 0; cx < CPA; cx++) {
        if (!chunkShouldProcess[cx + cy * CPA + cz * CPA * CPA]) continue;

        const gxBase = cx * CS;
        const gyBase = cy * CS;
        const gzBase = cz * CS;

        for (let lz = 0; lz < CS; lz++) {
          for (let ly = 0; ly < CS; ly++) {
            const gy = gyBase + ly;
            if (gy === 0) continue; // floor never flows

            for (let lx = 0; lx < CS; lx++) {
              const gx = gxBase + lx;
              const gz = gzBase + lz;
              const i  = idx(gx, gy, gz);

              if (blockSolid[i]) continue;
              const amount = readFluid[fi(fid, i)];
              if (amount < DEPRESSION) continue;

              // Gravity
              const below = idx(gx, gy - 1, gz);
              if (!blockSolid[below]) {
                if (isLight && hasHeavyFluid(below)) {
                  // light fluid (oil) stays above heavy
                } else {
                  const belowOcc = totalOccupancy(below);
                  const space    = MAX_CELL - belowOcc;
                  if (space > 0) {
                    const fall = Math.min(amount, space) * viscDampen;
                    writeFluid[fi(fid, i)]     -= fall;
                    writeFluid[fi(fid, below)] += fall;
                    continue;
                  }
                }
              }

              // Lateral flow
              const mat        = surfaceMaterial[i];
              const matProps   = MATERIAL_TABLE[mat];
              const effSpeed   = params.flowSpeed * viscDampen * matProps.friction;
              const flowBudget = amount * effSpeed;

              let totalFlow = 0;
              for (let d = 0; d < 4; d++) {
                const [dx, dz] = LATERAL_DIRS[d];
                const nx = gx + dx, nz = gz + dz;
                if (!inBounds(nx, gy, nz)) continue;
                const ni = idx(nx, gy, nz);
                if (blockSolid[ni]) continue;

                const neighbourAmt = readFluid[fi(fid, ni)];
                const diff = amount - neighbourAmt + Math.max(0, windBias[d]) * amount;
                if (diff <= DEPRESSION) continue;

                const remaining = flowBudget - totalFlow;
                if (remaining <= 0) break;

                const flow = Math.min(diff * 0.25 * effSpeed, remaining);
                if (flow <= 0) continue;

                writeFluid[fi(fid, i)]  -= flow;
                writeFluid[fi(fid, ni)] += flow;
                totalFlow += flow;
              }
            }
          }
        }
      }
    }
  }
}

function applyRain(rate: number): void {
  if (rate <= 0) return;
  for (let z = 0; z < N; z++) {
    for (let x = 0; x < N; x++) {
      for (let y = N - 1; y >= 0; y--) {
        const i = idx(x, y, z);
        if (!blockSolid[i]) {
          writeFluid[fi(FluidType.Water, i)] += rate;
          break;
        }
      }
    }
  }
}

function applyAbsorption(): void {
  for (let i = 0; i < TOTAL; i++) {
    if (blockSolid[i]) continue;
    const mat     = surfaceMaterial[i];
    const absRate = MATERIAL_TABLE[mat].absorption;
    if (absRate === 0) continue;

    const sat       = soilSat[i] / 255;
    const remaining = 1.0 - sat;
    if (remaining <= 0) continue;

    for (const fid of [FluidType.Water, FluidType.Sewage]) {
      const fi2 = fi(fid, i);
      const amt = writeFluid[fi2];
      if (amt < DEPRESSION) continue;
      const absorbed = amt * absRate * remaining;
      writeFluid[fi2] -= absorbed;
      soilSat[i] = Math.min(255, soilSat[i] + Math.round(absorbed * 40));
    }
  }
}

function applyFluidInteractions(): void {
  for (let i = 0; i < TOTAL; i++) {
    if (blockSolid[i]) continue;

    const waterIdx = fi(FluidType.Water, i);
    const lavaIdx  = fi(FluidType.Lava,  i);
    const mudIdx   = fi(FluidType.Mud,   i);
    const waterAmt = writeFluid[waterIdx];
    const lavaAmt  = writeFluid[lavaIdx];

    // Lava + Water → obsidian
    if (lavaAmt > 0.1 && waterAmt > 0.1) {
      const reacted = Math.min(lavaAmt, waterAmt) * 0.25;
      writeFluid[waterIdx] -= reacted;
      writeFluid[lavaIdx]  -= reacted;
      if (writeFluid[lavaIdx] < DEPRESSION) {
        writeFluid[lavaIdx] = 0;
        blockSolid[i]       = 1;
        surfaceMaterial[i]  = SurfaceMaterial.Rock;
        terrainChangedThisTick = true;
      }
    }

    // Water + saturated Soil/Clay → Mud
    if (waterAmt > 0.3
        && (surfaceMaterial[i] === SurfaceMaterial.Soil || surfaceMaterial[i] === SurfaceMaterial.Clay)
        && soilSat[i] > 220) {
      const converted = waterAmt * 0.03;
      writeFluid[waterIdx] -= converted;
      writeFluid[mudIdx]   += converted;
    }
  }
}

function applyTemperature(ambientTemp: number): void {
  for (let i = 0; i < TOTAL; i++) {
    if (blockSolid[i]) continue;
    const lavaAmt = readFluid[fi(FluidType.Lava, i)];

    if (lavaAmt > DEPRESSION) {
      const mat       = surfaceMaterial[i];
      const retention = MATERIAL_TABLE[mat].heatRetention;
      const cooling   = (1.0 - retention) * 2;
      temperature[i]  = Math.max(
        Math.round(ambientTemp * 10),
        temperature[i] - Math.round(cooling * 10)
      );
      if (temperature[i] < 7000) {
        blockSolid[i]      = 1;
        surfaceMaterial[i] = SurfaceMaterial.Rock;
        writeFluid[fi(FluidType.Lava, i)] = 0;
        terrainChangedThisTick = true;
      }
    } else {
      const diff = ambientTemp * 10 - temperature[i];
      temperature[i] += Math.round(diff * 0.01);
    }
  }
}

function applyEvaporation(ambientTemp: number): void {
  if (ambientTemp <= 30) return;
  const rate = (ambientTemp - 30) * 0.0002;
  for (let i = 0; i < TOTAL; i++) {
    if (blockSolid[i]) continue;
    const wi = fi(FluidType.Water, i);
    if (writeFluid[wi] > 0) writeFluid[wi] = Math.max(0, writeFluid[wi] - rate);
  }
}

function calculatePhysics(params: EnvParams): void {
  writeFluid.set(readFluid);

  markShouldProcess(); // compute active chunk set from current readFluid

  applyRain(params.rainRate);

  for (let fid = 0; fid < FLUID_COUNT; fid++) {
    calculatePhysicsForFluid(fid, params);
  }

  applyAbsorption();
  applyFluidInteractions();
  applyTemperature(params.ambientTemp);
  applyEvaporation(params.ambientTemp);

  for (let idx2 = 0; idx2 < FLUID_COUNT * TOTAL; idx2++) {
    if (writeFluid[idx2] < 0) writeFluid[idx2] = 0;
  }

  const tmp  = readFluid;
  readFluid  = writeFluid;
  writeFluid = tmp;
  tickCount++;

  postResult();
}

// --- postResult: chunk-based transfer ------------------------------------

function postResult(): void {
  const fluidCells: number[] = new Array(FLUID_COUNT).fill(0);
  const chunkHasFluid        = new Uint8Array(TOTAL_CHUNKS);

  // Single pass: count fluid cells + detect active chunks
  for (let f = 0; f < FLUID_COUNT; f++) {
    const off = f * TOTAL;
    for (let i = 0; i < TOTAL; i++) {
      if (readFluid[off + i] >= DEPRESSION) {
        fluidCells[f]++;
        const x   = i % N;
        const y   = Math.floor(i / N) % N;
        const z   = Math.floor(i / (N * N));
        const cid = Math.floor(x / CS) + Math.floor(y / CS) * CPA + Math.floor(z / CS) * CPA * CPA;
        chunkHasFluid[cid] = 1;
      }
    }
  }

  // Pack active chunk fluid data for transfer
  const activeChunks: ActiveChunkData[] = [];
  const chunkActivity  = new Uint8Array(TOTAL_CHUNKS);
  const transferables: ArrayBuffer[]    = [];

  for (let cid = 0; cid < TOTAL_CHUNKS; cid++) {
    if (!chunkHasFluid[cid]) continue;
    chunkActivity[cid] = 1;

    const cx = cid % CPA;
    const cy = Math.floor(cid / CPA) % CPA;
    const cz = Math.floor(cid / (CPA * CPA));

    const chunkFluids = new Float32Array(FLUID_COUNT * CT);
    for (let f = 0; f < FLUID_COUNT; f++) {
      const srcOff = f * TOTAL;
      const dstOff = f * CT;
      for (let lz = 0; lz < CS; lz++) {
        for (let ly = 0; ly < CS; ly++) {
          for (let lx = 0; lx < CS; lx++) {
            const li = lx + ly * CS + lz * CS * CS;
            const gi = idx(cx * CS + lx, cy * CS + ly, cz * CS + lz);
            chunkFluids[dstOff + li] = readFluid[srcOff + gi];
          }
        }
      }
    }
    activeChunks.push({ chunkId: cid, cx, cy, cz, fluidAmounts: chunkFluids });
    transferables.push(chunkFluids.buffer);
  }

  const outTemp = temperature.slice();
  transferables.push(outTemp.buffer, chunkActivity.buffer);

  const msg: WorkerOutMessage = {
    type:           'tickDone',
    activeChunks,
    chunkActivity,
    terrainChanged: terrainChangedThisTick,
    temperature:    outTemp,
    tickCount,
    fluidCells,
  };

  if (terrainChangedThisTick) {
    const outSolid = blockSolid.slice();
    const outMat   = surfaceMaterial.slice();
    msg.blockSolid      = outSolid;
    msg.surfaceMaterial = outMat;
    transferables.push(outSolid.buffer, outMat.buffer);
    terrainChangedThisTick = false;
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (self as any).postMessage(msg, transferables);
}

// --- Scenario helpers ----------------------------------------------------

function placeFluidSphere(
  fluid: number, cx: number, cy: number, cz: number,
  amount: number, radius: number
): void {
  for (let z = cz - radius; z <= cz + radius; z++) {
    for (let y = cy - radius; y <= cy + radius; y++) {
      for (let x = cx - radius; x <= cx + radius; x++) {
        const d = Math.sqrt((x-cx)**2 + (y-cy)**2 + (z-cz)**2);
        if (d > radius || !inBounds(x, y, z)) continue;
        const i = idx(x, y, z);
        if (!blockSolid[i]) {
          readFluid[fi(fluid, i)] = Math.min(
            FLUID_TABLE[fluid].maxStack,
            readFluid[fi(fluid, i)] + amount
          );
        }
      }
    }
  }
}

function initLava(_cy: number): void {
  for (let i = 0; i < TOTAL; i++) {
    if (readFluid[fi(FluidType.Lava, i)] > DEPRESSION) {
      temperature[i] = 12000; // 1200°C × 10
    }
  }
}

// --- Message handler -----------------------------------------------------

self.onmessage = (e: MessageEvent<WorkerInMessage>) => {
  const msg = e.data;

  switch (msg.type) {
    case 'init':
    case 'reset': {
      readFluid.fill(0);
      writeFluid.fill(0);
      soilSat.fill(0);
      temperature.fill(200);
      tickCount = 0;
      terrainChangedThisTick = true;
      buildDefaultTerrain();
      break;
    }

    case 'tick': {
      calculatePhysics(msg.params);
      break;
    }

    case 'addFluid': {
      const { x, y, z, fluid, amount } = msg;
      if (inBounds(x, y, z)) {
        const i   = idx(x, y, z);
        if (!blockSolid[i]) {
          const fid = fi(fluid, i);
          readFluid[fid] = Math.min(FLUID_TABLE[fluid].maxStack, readFluid[fid] + amount);
          if (fluid === FluidType.Lava) temperature[i] = 12000;
        }
      }
      break;
    }

    case 'setTerrain': {
      blockSolid      = msg.blockSolid      as Uint8Array<ArrayBuffer>;
      surfaceMaterial = msg.surfaceMaterial as Uint8Array<ArrayBuffer>;
      readFluid.fill(0);
      writeFluid.fill(0);
      soilSat.fill(0);
      temperature.fill(200);
      tickCount = 0;
      terrainChangedThisTick = true;
      break;
    }

    case 'loadScenario': {
      readFluid.fill(0);
      writeFluid.fill(0);
      soilSat.fill(0);
      temperature.fill(200);
      tickCount = 0;
      terrainChangedThisTick = true;
      const half = Math.floor(N / 2);

      switch (msg.preset) {
        case 'flood':
          buildUrbanTerrain();
          placeFluidSphere(FluidType.Water, 4, 6, half, 0.8, 4);
          break;
        case 'volcanic':
          buildVolcanicTerrain();
          placeFluidSphere(FluidType.Lava, half, N - 3, half, 0.9, 2);
          initLava(N - 3);
          break;
        case 'mudslide':
          buildHillTerrain();
          placeFluidSphere(FluidType.Water, N - 5, Math.floor(N * 0.8), half, 0.7, 4);
          break;
        case 'oilspill':
          buildCoastalTerrain();
          placeFluidSphere(FluidType.Water, Math.floor(N * 0.2), 2, half, 0.8, 6);
          placeFluidSphere(FluidType.Oil,   Math.floor(N * 0.2), 3, half, 0.6, 3);
          break;
        case 'tsunami':
          buildCoastalTerrain();
          placeFluidSphere(FluidType.Water, 2, 8, half, 1.0, 5);
          break;
        default:
          buildDefaultTerrain();
      }
      break;
    }
  }
};

buildDefaultTerrain();
