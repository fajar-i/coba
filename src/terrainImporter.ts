import { GRID_SIZE, SurfaceMaterial } from './types';

export interface DEMResult {
  blockSolid:      Uint8Array;
  surfaceMaterial: Uint8Array;
  gridSize:        number;
}

const N = GRID_SIZE;

function idx(x: number, y: number, z: number): number {
  return x + y * N + z * N * N;
}

function bilinearSample(
  grid: number[][],
  sx: number, sz: number,
  nodata: number, fallback: number,
): number {
  const x0 = Math.floor(sx), z0 = Math.floor(sz);
  const x1 = Math.min(x0 + 1, grid[0].length - 1);
  const z1 = Math.min(z0 + 1, grid.length - 1);
  const fx = sx - x0, fz = sz - z0;

  const v00 = grid[z0]?.[x0] ?? nodata;
  const v10 = grid[z0]?.[x1] ?? nodata;
  const v01 = grid[z1]?.[x0] ?? nodata;
  const v11 = grid[z1]?.[x1] ?? nodata;

  const fix = (v: number) => v === nodata ? fallback : v;
  return (fix(v00) * (1-fx) + fix(v10) * fx) * (1-fz)
       + (fix(v01) * (1-fx) + fix(v11) * fx) *    fz;
}

function inferSurface(elevM: number, voxelY: number, topVoxelY: number): SurfaceMaterial {
  if (voxelY < topVoxelY) return SurfaceMaterial.Rock;
  if (elevM > 2000)       return SurfaceMaterial.Rock;
  if (elevM > 800)        return SurfaceMaterial.Grass;
  if (elevM > 200)        return SurfaceMaterial.Soil;
  return SurfaceMaterial.Sand;
}

/** Parse ESRI ASCII Grid (.asc) format */
export function parseDEMAscii(text: string): DEMResult {
  const lines  = text.trim().split(/\r?\n/);
  const header: Record<string, number> = {};
  let dataStart = 0;

  for (let i = 0; i < Math.min(10, lines.length); i++) {
    const parts = lines[i].trim().split(/\s+/);
    if (parts.length === 2 && !isNaN(Number(parts[1]))) {
      header[parts[0].toLowerCase()] = Number(parts[1]);
      dataStart = i + 1;
    } else break;
  }

  const ncols  = header['ncols']        ?? 64;
  const nrows  = header['nrows']        ?? 64;
  const nodata = header['nodata_value'] ?? -9999;

  const rawGrid: number[][] = [];
  for (let r = dataStart; r < lines.length; r++) {
    const row = lines[r].trim().split(/\s+/).map(Number);
    if (row.length >= 2) rawGrid.push(row);
  }

  let minE = Infinity, maxE = -Infinity;
  for (const row of rawGrid) {
    for (const v of row) {
      if (v !== nodata) { minE = Math.min(minE, v); maxE = Math.max(maxE, v); }
    }
  }
  const elevRange  = maxE - minE || 1;
  const maxVoxelH  = Math.floor(N * 0.65);

  const blockSolid      = new Uint8Array(N * N * N);
  const surfaceMaterial = new Uint8Array(N * N * N);

  for (let gz = 0; gz < N; gz++) {
    for (let gx = 0; gx < N; gx++) {
      const sx   = (gx / (N - 1)) * (ncols - 1);
      const sz   = (gz / (N - 1)) * (nrows - 1);
      const elev = bilinearSample(rawGrid, sx, sz, nodata, minE);
      const voxH = Math.max(1, Math.round(((elev - minE) / elevRange) * maxVoxelH) + 1);

      for (let y = 0; y < Math.min(voxH, N); y++) {
        const i = idx(gx, y, gz);
        blockSolid[i]      = 1;
        surfaceMaterial[i] = inferSurface(elev, y, voxH - 1);
      }
    }
  }

  return { blockSolid, surfaceMaterial, gridSize: N };
}

/** Parse heightmap PNG — grayscale brightness → elevation */
export async function parseHeightmapPNG(file: File): Promise<DEMResult> {
  const bitmap = await createImageBitmap(file);
  const canvas = new OffscreenCanvas(N, N);
  const ctx    = canvas.getContext('2d')!;
  ctx.drawImage(bitmap, 0, 0, N, N);
  const pixels = ctx.getImageData(0, 0, N, N).data;

  const maxVoxelH = Math.floor(N * 0.65);
  const blockSolid      = new Uint8Array(N * N * N);
  const surfaceMaterial = new Uint8Array(N * N * N);

  for (let gz = 0; gz < N; gz++) {
    for (let gx = 0; gx < N; gx++) {
      const pi    = (gz * N + gx) * 4;
      // R + G as 16-bit, or just use R as 8-bit grayscale
      const norm  = pixels[pi] / 255;
      const voxH  = Math.max(1, Math.round(norm * maxVoxelH) + 1);
      const elevM = norm * 3000; // assume max 3000m

      for (let y = 0; y < Math.min(voxH, N); y++) {
        const i = idx(gx, y, gz);
        blockSolid[i]      = 1;
        surfaceMaterial[i] = inferSurface(elevM, y, voxH - 1);
      }
    }
  }

  return { blockSolid, surfaceMaterial, gridSize: N };
}
