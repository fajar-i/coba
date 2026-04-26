// Shared lookup tables — imported by both worker and main thread

export const enum FluidType {
  Water  = 0,
  Mud    = 1,
  Lava   = 2,
  Oil    = 3,
  Sewage = 4,
}

export const FLUID_COUNT = 5;

export const enum SurfaceMaterial {
  Bare     = 0,
  Concrete = 1,
  Soil     = 2,
  Sand     = 3,
  Rock     = 4,
  Forest   = 5,
  Grass    = 6,
  Asphalt  = 7,
  Clay     = 8,
  Gravel   = 9,
}

export interface MaterialProps {
  roughness:     number; // 0–1, resistance to lateral flow
  absorption:    number; // fraction of water absorbed per tick
  heatRetention: number; // slows lava cooling
  friction:      number; // lateral drag multiplier for viscous fluids
  color:         number; // 0xRRGGBB for terrain mesh
}

export interface FluidProps {
  density:   number; // relative to water=1.0
  viscosity: number; // 0–1, resistance to flow
  maxStack:  number; // max amount per cell
  colorHex:  number; // 0xRRGGBB
  opacity:   number; // 0–1
  emissive:  number; // 0xRRGGBB, 0 = none (lava only)
}

export const MATERIAL_TABLE: MaterialProps[] = [
  /* Bare     */ { roughness: 0.20, absorption: 0.02, heatRetention: 0.10, friction: 0.70, color: 0x9e9e7e },
  /* Concrete */ { roughness: 0.05, absorption: 0.00, heatRetention: 0.10, friction: 0.85, color: 0xa0a0a0 },
  /* Soil     */ { roughness: 0.35, absorption: 0.08, heatRetention: 0.20, friction: 0.55, color: 0x7a5c3a },
  /* Sand     */ { roughness: 0.20, absorption: 0.15, heatRetention: 0.15, friction: 0.60, color: 0xd4b483 },
  /* Rock     */ { roughness: 0.55, absorption: 0.01, heatRetention: 0.05, friction: 0.90, color: 0x6b6b6b },
  /* Forest   */ { roughness: 0.75, absorption: 0.12, heatRetention: 0.30, friction: 0.40, color: 0x2d5a1b },
  /* Grass    */ { roughness: 0.40, absorption: 0.06, heatRetention: 0.20, friction: 0.60, color: 0x4a8c2a },
  /* Asphalt  */ { roughness: 0.08, absorption: 0.00, heatRetention: 0.15, friction: 0.80, color: 0x333333 },
  /* Clay     */ { roughness: 0.50, absorption: 0.03, heatRetention: 0.25, friction: 0.45, color: 0x8c5a3a },
  /* Gravel   */ { roughness: 0.45, absorption: 0.10, heatRetention: 0.08, friction: 0.70, color: 0x808060 },
];

export const FLUID_TABLE: FluidProps[] = [
  /* Water  */ { density: 1.00, viscosity: 0.05, maxStack: 1.0, colorHex: 0x1a6bff, opacity: 0.78, emissive: 0 },
  /* Mud    */ { density: 1.80, viscosity: 0.55, maxStack: 1.2, colorHex: 0x5c3a1e, opacity: 0.95, emissive: 0 },
  /* Lava   */ { density: 2.80, viscosity: 0.80, maxStack: 1.0, colorHex: 0xff4500, opacity: 1.00, emissive: 0xff2200 },
  /* Oil    */ { density: 0.85, viscosity: 0.30, maxStack: 1.0, colorHex: 0x1a1a00, opacity: 0.88, emissive: 0 },
  /* Sewage */ { density: 1.05, viscosity: 0.12, maxStack: 1.0, colorHex: 0x4a6c2f, opacity: 0.85, emissive: 0 },
];
