/**
 * The data contract. These types formalize the JSON formats adopted from the
 * MIT-licensed vsav-engine reference (game.json / terrain.json / scenario.json)
 * so its encoded games load unchanged.
 */

export type Orient = "flat" | "pointy";

export interface GridConfig {
  dx: number;
  dy: number;
  x0?: number;
  y0?: number;
  /** "flat": flat-top hexes, staggered columns. "pointy": pointy-top, staggered rows. */
  orient?: Orient;
  stagger?: boolean;
  /** flat only: +1 = odd columns shift down, -1 = up */
  stagger_sign?: number;
  /** flat only: row-number carry applied to odd columns */
  odd_row_carry?: number;
  /** pointy only: rows with row % 2 === offset_parity shift +dx/2 */
  offset_parity?: number;
  hexnum_digits?: number;
  naming?: { style?: string; row0?: number; num0?: number };
  provenance?: string;
}

/** hexside rule effects, applied in spec order (see GameSpec.moveCost) */
export interface HexsideRule {
  feature: string;
  value: unknown;
  effect: "prohibit" | "override" | "add" | "cap";
  mp?: number;
  /** feature that disables this rule when present (e.g. a bridge over a creek) */
  unless?: string;
  cite?: string;
}

export interface ZocConfig {
  exerts?: boolean;
  /** entering an enemy ZOC hex ends movement */
  stop_on_enter?: boolean;
  /** a unit starting in enemy ZOC may not move at all */
  locked_at_start?: boolean;
  /** unit classes that never exert ZOC */
  exempt_classes?: string[];
  /** terrain a unit stands on that stops it exerting ZOC */
  no_exert_terrain?: string[];
  /** terrain ZOC never extends into */
  immune_terrain?: string[];
  /** ZOC does not reach across prohibited hexsides */
  blocked_by_prohibited_hexsides?: boolean;
  /** ZOC does not reach across these hexside features (e.g. non-bridge rivers) */
  blocked_by_side_features?: Array<{ feature: string; value: unknown; unless?: string }>;
  cite?: string;
  // Not yet ported from the reference (Afrika-Korps-specific extended
  // semantics): same_unit_first_step, supply_no_enter.
  [key: string]: unknown;
}

export interface StackingConfig {
  max: number;
  exempt_classes?: string[];
  [key: string]: unknown;
}

export interface MovementConfig {
  terrain_mp: Record<string, number>;
  default_mp?: number;
  impassable_terrain?: string[];
  hexside_rules?: HexsideRule[];
  zoc?: ZocConfig;
  enter_enemy_hex?: boolean;
  stacking?: StackingConfig;
  bounds?: { cols: [number, number]; rows: [number, number] };
  night?: { turns: number[]; cite?: string };
  /** our declarative extension: per-class special rules (e.g. the Train) */
  class_rules?: Record<
    string,
    { road_bound?: boolean; blocks_through?: boolean; no_stack?: boolean; cite?: string }
  >;
  /** extended movement (Afrika Korps family) */
  terrain_stop?: string[];
  road_bonus?: { feature: string; mp: number };
  road_through_pairs?: Record<string, Array<[[number, number], [number, number]]>>;
  enemy_hex?: { pass_classes?: string[] };
  [key: string]: unknown;
}

export interface ExitConfig {
  hexes: Array<[number, number]>;
  mp?: number;
  cite?: string;
}

export interface VpConfig {
  per_enemy_csp_eliminated?: number;
  exit_per_csp?: Record<string, number>;
  confederate_train_fail?: number;
  occupation?: Record<string, Record<string, number>>;
  start_occupation?: Record<string, string[]>;
  loc_union_path?: number;
  [key: string]: unknown;
}

export interface SidesConfig {
  order: [string, string];
  default: string;
  labels?: Record<string, string>;
  /** name-fragment tokens that assign a unit to a side */
  detect_tokens?: Record<string, string[]>;
}

export interface StatsConfig {
  /** ordered [name-fragment, [attack, defense, movement-allowance]] */
  patterns?: Array<[string, [number, number, number]]>;
  default?: [number, number, number];
}

export interface GameSpecJson {
  name: string;
  grid: GridConfig;
  sides: SidesConfig;
  stats?: StatsConfig;
  movement: MovementConfig;
  /** enforcement tier: 0 free play, 1 movement enforced, 2 full gate.
   *  Default: 2 when a combat config is present, else 1. */
  tier?: 0 | 1 | 2;
  exit?: ExitConfig;
  /** class name -> list of unit names (e.g. "artillery", "train") */
  classes?: Record<string, string[] | unknown>;
  facing?: { count: number; step_deg: number; offset_deg?: number } | null;
  terrain_file?: string;
  scenario?: string;
  ui?: { counter_px?: number };
  credits?: unknown;
  source_defects?: unknown;
  [key: string]: unknown;
}

export interface TerrainJson {
  /** hexnum key -> { t: terrain type } */
  hexes: Record<string, { t: string }>;
  /** "AAAA|BBBB" hexside key -> feature map ({ road: true, creek: true, ... }) */
  sides?: Record<string, Record<string, unknown>>;
  provenance?: string;
}

export interface ScenarioUnit {
  id: string;
  slot: string;
  side: string;
  hex: [number, number];
  img?: string;
  str?: number;
  cls?: string;
  facing?: number;
  [key: string]: unknown;
}

export interface ScenarioJson {
  name: string;
  mode?: string;
  game: {
    turns: number;
    first_player: string;
    turn_labels?: string[];
    [key: string]: unknown;
  };
  units: ScenarioUnit[];
  reserve?: Array<ScenarioUnit & { due?: number; entry?: Array<[number, number]> }>;
  vp?: VpConfig;
  rules_scope?: string;
  [key: string]: unknown;
}

/** A counter on the board as the movement engine sees it. */
export interface BoardUnit {
  id: string;
  name: string;
  side: string;
  col: number;
  row: number;
}

export type Hex = [number, number];

export interface Destination {
  col: number;
  row: number;
  cost: number;
}
