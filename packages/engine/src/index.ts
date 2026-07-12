export { Grid } from "./grid.ts";
export { GameSpec } from "./spec.ts";
export { legalDestinations, reachableWithin } from "./movement.ts";
export type { MoveOptions } from "./movement.ts";
export { SeededRng } from "./rng.ts";
export { sha256Hex, canonicalJson, stateHash } from "./hash.ts";
export { TurnGate, MovementGate } from "./gate.ts";
export type {
  GateUnit,
  Verdict,
  GateAction,
  LogEntry,
  CombatOutcome,
  PendingRetreat,
  PendingExchange,
  PendingAdvance,
  Score,
} from "./gate.ts";
export {
  oddsColumn,
  crtLookup,
  defenseMultiplier,
  exchangeLosses,
  validateExchangeChoice,
  retreatOptions,
  pickRetreatHex,
  printedStrength,
  inContact,
  isAdjacent,
  isRoadBound,
  isNoStack,
  blockedThroughHexes,
  roadOrTrailSide,
} from "./combat.ts";
export type { CombatConfig, CrtConfig, RetreatOptions, ClassRules } from "./combat.ts";
export { traceLos, losClear, losCrossesFeatureOrImpassable } from "./los.ts";
export type { LosTrace } from "./los.ts";
export { SquareGrid, GraphBoard } from "./topology.ts";
export type { SquareGridConfig, GraphBoardConfig, GraphEdge, GraphNeighbor, Cell } from "./topology.ts";
export { facingToDeg, normalizeFacing, pivotSteps, facingOfStep } from "./facing.ts";
export type { FacingConfig } from "./facing.ts";
export { AiStepper, turnPlan, takeTurn, playGame, suggestNext } from "./ai.ts";
export type { Proposal } from "./ai.ts";
export { AkGate } from "./ak.ts";
export type { AkAction, AkUnit, AkLogEntry } from "./ak.ts";
export { AkAiStepper, akTurnPlan, akSuggestNext, akPlayGame } from "./ai-ak.ts";
export type * from "./types.ts";
