export { FluidType, SurfaceMaterial, FLUID_COUNT, FLUID_TABLE, MATERIAL_TABLE } from './materialTable';
export type { FluidProps, MaterialProps } from './materialTable';

export const GRID_SIZE       = 64;  // world side length in voxels
export const CHUNK_SIZE      = 16;  // chunk side length
export const CHUNKS_PER_AXIS = GRID_SIZE / CHUNK_SIZE; // 4
export const TOTAL_CHUNKS    = CHUNKS_PER_AXIS ** 3;   // 64
export const CHUNK_TOTAL     = CHUNK_SIZE ** 3;         // 4096

/** Per-chunk fluid data sent from worker → main (only active chunks) */
export interface ActiveChunkData {
  chunkId:      number;
  cx: number; cy: number; cz: number; // chunk grid coords
  fluidAmounts: Float32Array;          // FLUID_COUNT * CHUNK_TOTAL
}

/** Messages main → worker */
export type WorkerInMessage =
  | { type: 'init' }
  | { type: 'tick'; params: EnvParams }
  | { type: 'addFluid'; x: number; y: number; z: number; fluid: number; amount: number }
  | { type: 'setTerrain'; blockSolid: Uint8Array; surfaceMaterial: Uint8Array }
  | { type: 'loadScenario'; preset: string }
  | { type: 'reset' };

/** Messages worker → main */
export type WorkerOutMessage = {
  type:           'tickDone';
  activeChunks:   ActiveChunkData[]; // only chunks with fluid this tick
  chunkActivity:  Uint8Array;        // TOTAL_CHUNKS: 1=has fluid, 0=empty
  terrainChanged: boolean;
  blockSolid?:      Uint8Array;      // only when terrainChanged
  surfaceMaterial?: Uint8Array;      // only when terrainChanged
  temperature:    Int16Array;
  tickCount:      number;
  fluidCells:     number[];          // count per fluid type
};

export interface EnvParams {
  gravity:     number; // 1.0 default
  flowSpeed:   number; // global horizontal speed multiplier 0–1
  rainRate:    number; // water added per tick to top cells (0 = no rain)
  windX:       number; // lateral flow bias in X, −0.3..0.3
  windZ:       number; // lateral flow bias in Z, −0.3..0.3
  ambientTemp: number; // °C, affects evaporation + lava cooling
}
