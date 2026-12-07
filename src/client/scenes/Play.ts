// The duel scene: renders the engine board, drives the clock, and replays engine events
// as animations. The engine is the single source of truth; `grid` mirrors s.board and is
// re-synced after every resolveEnd / rise / stonesLand as a safety net.

import * as Phaser from 'phaser';
import { EMPTY, STONE, columnHeight, maxHeight } from '../../shared/engine/board';
import {
  advance,
  applyInput,
  createGame,
  getTimeline,
  type Attack,
  type GameEvent,
  type GameState,
} from '../../shared/engine/game';
import type { Timeline, TimelineEvent } from '../../shared/engine/timeline';
import { attackStonesFor, comboMultHundredths, inLastStand, type Rules } from '../../shared/engine/rules';
import { TWIST_INFO, type Today } from '../data';
import { isMuted, readStore, setMuted, sfx, writeStore } from '../audio';
import {
  ARM_H,
  ARM_KEY,
  ARM_PIVOT,
  ARM_REACH,
  ARM_W,
  BANNER_KEY,
  CAMP_H,
  CLOUD_H,
  CLOUD_KEY,
  CLOUD_W,
  CAMP_KEY,
  CRACK_KEY,
  DANGER_KEY,
  ENGINE_H,
  ENGINE_KEY,
  ENGINE_PIVOT,
  ENGINE_W,
  PALETTE,
  TARGET_KEY,
  SHADOW_KEY,
  SHARD_KEY,
  SPARK_KEY,
  STONE_KEY,
  TEX,
  createTextures,
  crestCss,
  gemKey,
  tileVariant,
} from '../textures';

/** Logical world width; the height adapts to the viewport (see layoutFor). */
export const WORLD_W = 540;
const FONT_BODY = 'Alegreya, Georgia, "Times New Roman", serif';
const FONT_DISPLAY = 'Cinzel, Georgia, "Times New Roman", serif';
const BAR_X0 = 78;
const BAR_W = 384;
/** Smallest board cell for which the tall (full-width board) layout beats the side-panel one. */
const TALL_MIN_CELL = 70;
const MAX_CELL = 84;
/** Baked static backdrop (keep wall, sheet, sky, ridge, towers, HUD panel). */
const BACKDROP_KEY = 'backdrop';

/** Linear blend of two 0xRRGGBB colours. */
const lerpColor = (a: number, b: number, t: number): number => {
  const ch = (c: number, sh: number): number => (c >> sh) & 0xff;
  const m = (sh: number): number => Math.round(ch(a, sh) + (ch(b, sh) - ch(a, sh)) * t) << sh;
  return m(16) | m(8) | m(0);
};

type Anchor = { x: number; y: number; ox: number; oy: number };

/** Every position the HUD and board need; two shapes: side panel (short screens) or top strip (tall phones). */
export type Layout = {
  tall: boolean;
  /** Layout size in world units (w is WORLD_W except on the wide desktop layout). */
  w: number;
  h: number;
  cell: number;
  boardX: number;
  boardTop: number;
  tugY: number;
  bandY: number;
  /** Left/right edge of the INCOMING band. */
  band: { x0: number; x1: number };
  panel: { x: number; y: number; w: number; h: number };
  nextLabel: Anchor;
  queue: { x: number; y: number; size: number }[];
  comboLabel: Anchor;
  comboText: Anchor;
  pips: { x: number; y: number };
  bar: { x: number; y: number; w: number };
  bestLabel: Anchor;
  bestText: Anchor;
  dividers: number[];
  /** HUD label font size: >= 13 CSS px at the zoom this layout is used at on phones. */
  labelSize: number;
};

/** Desktop: HUD column left, a full-height board right, Throne Log under the HUD (see game.css). */
export const WIDE_QUERY = '(min-width: 1000px) and (min-aspect-ratio: 4/3)';

/** Picks the layout for a viewport aspect (height / width). */
export const layoutFor = (aspect: number, cols: number, rows: number, wide = false): Layout => {
  const a = (x: number, y: number, ox = 0, oy = 0): Anchor => ({ x, y, ox, oy });
  /** NEXT / COMBO / BEST strip shared by the tall and wide layouts. */
  const strip = {
    panel: { x: 18, y: 148, w: WORLD_W - 36, h: 68 },
    nextLabel: a(32, 182, 0, 0.5),
    queue: [
      { x: 116, y: 182, size: 54 },
      { x: 168, y: 186, size: 38 },
      { x: 205, y: 189, size: 30 },
    ],
    comboLabel: a(236, 152),
    comboText: a(236, 176),
    pips: { x: 324, y: 164 },
    bar: { x: 312, y: 196, w: 60 },
    bestLabel: a(392, 152),
    bestText: a(392, 176),
    dividers: [224, 382],
  };
  if (wide) {
    // Board right of the HUD column; it takes ~89% of the sheet height (the sheet fills the viewport).
    const cell = MAX_CELL;
    const boardX = WORLD_W + 22;
    const boardTop = 76;
    return {
      tall: true,
      w: boardX + cols * cell + 22,
      h: boardTop + rows * cell + 26,
      cell,
      boardX,
      boardTop,
      tugY: 104,
      bandY: 28,
      band: { x0: boardX - 10, x1: boardX + cols * cell + 10 },
      ...strip,
      labelSize: 18,
    };
  }
  const top = 290;
  const fit = Math.floor((WORLD_W * aspect - top - 26) / rows);
  const cell = Math.min(MAX_CELL, Math.floor((WORLD_W - 36) / cols), fit);
  if (cell >= TALL_MIN_CELL) {
    return {
      tall: true,
      w: WORLD_W,
      h: top + rows * cell + 26,
      cell,
      boardX: (WORLD_W - cols * cell) / 2,
      boardTop: top,
      tugY: 104,
      bandY: 242,
      band: { x0: 22, x1: WORLD_W - 22 },
      ...strip,
      labelSize: 18,
    };
  }
  const c = 68;
  const px = 489;
  const sideTop = 214;
  const m = (x: number, y: number): Anchor => ({ x, y, ox: 0.5, oy: 0 });
  return {
    tall: false,
    w: WORLD_W,
    // Sheet ends just under the board so short/wide (desktop) screens give the board the height.
    h: sideTop + rows * c + 26,
    cell: c,
    boardX: 18,
    boardTop: sideTop,
    tugY: 104,
    bandY: 168,
    band: { x0: 22, x1: WORLD_W - 22 },
    panel: { x: px - 42, y: 208, w: 84, h: 440 },
    nextLabel: m(px, 214),
    queue: [
      { x: px, y: 270, size: 64 },
      { x: px, y: 346, size: 45 },
      { x: px, y: 400, size: 35 },
    ],
    comboLabel: m(px, 440),
    comboText: m(px, 466),
    pips: { x: px - 24, y: 514 },
    bar: { x: px - 32, y: 530, w: 64 },
    bestLabel: m(px, 562),
    bestText: m(px, 612),
    dividers: [],
    labelSize: 20,
  };
};

/** HUD ink colours, all >= 4.5:1 on the parchment panels. */
const INK = '#3a2a1a';
const LABEL = '#5a4426';
const COMBO_IDLE = '#5c4830';
const COMBO_HOT = '#8a3b00';

const DROP_MS = 70;
const BURST_MS = 130;
const FALL_DELAY_MS = 100;
const FALL_MS = 90;
const RISE_MS = 170;

/** Inset of the volley banner's text, bar and icons from its swallowtail ends. */
const BAND_IN = 40;
const CHAIN_COLORS = ['#fff4dc', '#ffe08a', '#ffb347', '#ff7a3d', '#ff3d6e', '#d96bff'];

/** Trebuchet arm angles (deg): cocked with the sling pulled down behind, and the release point. */
const ARM_COCKED = 30;
const ARM_FIRED = -150;
/** Wind-up + swing until the sling lets go (ms). */
const ARM_RELEASE_MS = 290;
const BOULDER_FLIGHT_MS = 420;
/** The rival camp sits far behind the wall: a touch of haze (alpha over the pale sky). */
const CAMP_HAZE = 0.86;
/** Boulder scale at the sling, as a share of a landed stone (it grows as it flies at you). */
const BOULDER_FAR = 0.42;
/** Battle-cry cloth behind the player's chain banner (the YOU blue). */
const CRY_TINT = 0x2d62c4;

/** Rival camp, in world units, derived from the board rect (same on every layout). */
type Camp = {
  ridgeY: number;
  /** Engine scale and its base (bottom centre). */
  s: number;
  ex: number;
  baseY: number;
  pivot: { x: number; y: number };
  /** Where the sling lets go of a boulder. */
  release: { x: number; y: number };
  /** Boulder pile beside the engine. */
  pile: { x: number; y: number }[];
  campX: number;
};

/** Speaker toggle, in the header gap between the timer and the title. */
const MUTE_X = 142;
const MUTE_Y = 34;
/** Set once the "pop crests to smash boulders" tip has been shown in this browser. */
const TIP_KEY = 'toc-tip-smash';
/** The opening hint stays up until the first 2+ chain or this many drops. */
const HINT_MAX_DROPS = 3;
/** The bottom row nudges this long before a rise. */
const RISE_WARN_MS = 1000;

/** Lead-change callouts fire at most this often (game ms). */
const LEAD_DEBOUNCE_MS = 1500;
/** "NECK AND NECK" only in the last stretch, when the scores are within this fraction. */
const NECK_T = 30000;
const NECK_FRAC = 0.08;
/** Game ms at which the gap to the rival is called out above the tug-of-war bar. */
const CHECKPOINTS = [15000, 30000];
/** Knob scale on the tug-of-war bar. */
const KNOB_SCALE = 0.22;

/** Rival name shortened for in-game callouts (full name stays on the result card). */
const shortName = (name: string): string => (name.length > 12 ? `${name.slice(0, 11)}…` : name);

/**
 * Ghost chain behind each volley, by attack id (display only). Mirrors the selection in
 * attacksFromTimeline; any volley whose stone count does not match its chain gets null.
 */
const volleySources = (rules: Rules, events: TimelineEvent[], attacks: Attack[]): (number | null)[] => {
  const chains: number[] = [];
  let last: number | null = null;
  for (const e of events) {
    if (e.chain < rules.attackMinChain) continue;
    if (last !== null && e.t - last < rules.attackCooldownMs) continue;
    if (attackStonesFor(rules, e.chain) <= 0) continue;
    last = e.t;
    chains.push(e.chain);
  }
  return attacks.map((a) => {
    const chain = chains[a.id];
    return chain !== undefined && attackStonesFor(rules, chain) === a.stones ? chain : null;
  });
};

const reducedMotion = (): boolean => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

type Cell = { img: Phaser.GameObjects.Image; v: number };
type Ev<K extends GameEvent['type']> = Extract<GameEvent, { type: K }>;

export type RunResult = {
  score: number;
  maxChain: number;
  stonesBlocked: number;
  /** A column reached the danger zone (top two rows) during the run. */
  dangerHit: boolean;
  /** Best combo multiplier used by a pop, in hundredths (130 = ×1.30). */
  bestCombo: number;
  ghostScore: number;
  ghostName: string;
  win: boolean;
  ko: boolean;
  /** KO only: game time (ms) and 0-based column that overflowed. */
  koT: number | null;
  koCol: number | null;
  /** Game ms the run first went ahead of the rival (null if it never led). */
  firstLeadT: number | null;
  /** Game ms the final lead began (null unless ahead when the clock stopped). */
  leadFromT: number | null;
  /** Total game ms spent ahead of the rival. */
  leadMs: number;
  timeline: Timeline;
};

/** Optional RUN_START payload: the ghost assigned by the server for this run. */
export type RunOpponent = { ghost: Timeline; ghostName: string };

export const RUN_START = 'start-run';
export const RUN_END = 'run-end';
export const SCENE_READY = 'scene-ready';

let textRes = 2;

const txt = (
  scene: Phaser.Scene,
  x: number,
  y: number,
  s: string,
  size: number,
  color = INK,
  extra: Phaser.Types.GameObjects.Text.TextStyle = {}
): Phaser.GameObjects.Text =>
  scene.add.text(x, y, s, { fontFamily: extra.fontStyle === 'bold' ? FONT_DISPLAY : FONT_BODY, fontSize: `${size}px`, color, resolution: textRes, ...extra });

export class Play extends Phaser.Scene {
  private today: Today;
  private s: GameState;
  private grid: (Cell | null)[] = [];
  private mode: 'idle' | 'playing' | 'ended' = 'idle';
  private startAt = 0;
  /** performance.now() when the run was paused (tab hidden); null while the clock runs. */
  private pausedAt: number | null = null;
  private ghostIdx = 0;
  private ghostScore = 0;
  private tugRatio = 0.5;
  private maxChain = 0;
  private stonesBlocked = 0;
  private dangerHit = false;
  private bestCombo = 0;
  private hintStep = 0;
  private hintOn = false;
  private hintDrops = 0;
  private tipOn = false;
  /** First volley of the run already announced early (display only; engine timing unchanged). */
  private preWarned = false;
  /** COMBO / BEST CHAIN readouts: hidden until the run's first pop to cut first-glance clutter. */
  private chainHud: (Phaser.GameObjects.Components.AlphaSingle & Phaser.GameObjects.GameObject)[] = [];
  private chainHudOn = false;
  private ko: { t: number; col: number } | null = null;
  private reduceMotion = false;
  private zoom = 1;
  private endTimer: Phaser.Time.TimerEvent | null = null;
  private landShake: Phaser.Time.TimerEvent | null = null;
  /** Lead sign last announced (1 you, -1 rival, 0 nobody yet) and when (game ms). */
  private leadShown = 0;
  private leadCalloutT = -Infinity;
  private firstLeadT: number | null = null;
  private leadFromT: number | null = null;
  private leadMs = 0;
  /** Game time of the last lead update (for leadMs). */
  private leadT = 0;
  /** Next CHECKPOINTS index to call out. */
  private checkpointIdx = 0;
  private checkpointText: Phaser.GameObjects.Text | null = null;
  /** comboStacks of the previous pop, to hear and see each new stack. */
  private popStacks = 0;
  /** Brief x offset of the tug knob (rival chain jolt). */
  private knobJolt = 0;
  /** Last Stand: last heartbeat second played (-1 before the window opens). */
  private lastBeat = -1;
  private vignette: Phaser.GameObjects.Rectangle;
  /** Ghost chain behind each volley (by attack id), for the INCOMING band. */
  private volleyChains: (number | null)[] = [];

  private timerText: Phaser.GameObjects.Text;
  private scoreText: Phaser.GameObjects.Text;
  private youScoreText: Phaser.GameObjects.Text;
  private ghostScoreText: Phaser.GameObjects.Text;
  private tugYou: Phaser.GameObjects.Rectangle;
  private tugKnob: Phaser.GameObjects.Image;
  private tugBorder: Phaser.GameObjects.Rectangle;
  private neckText: Phaser.GameObjects.Text;
  private band: Phaser.GameObjects.Container;
  private bandBg: Phaser.GameObjects.Image;
  private bandText: Phaser.GameObjects.Text;
  private bandBar: Phaser.GameObjects.Rectangle;
  private bandIcons: Phaser.GameObjects.Image[] = [];
  private queueImgs: Phaser.GameObjects.Image[] = [];
  private comboText: Phaser.GameObjects.Text;
  private comboPips: Phaser.GameObjects.Arc[] = [];
  private comboBar: Phaser.GameObjects.Rectangle;
  private bestText: Phaser.GameObjects.Text;
  private muteIcon: Phaser.GameObjects.Graphics;
  private riseBar: Phaser.GameObjects.Rectangle;
  private hintGlow: Phaser.GameObjects.Rectangle;
  private hintArrow: Phaser.GameObjects.Triangle;
  private colFlash: Phaser.GameObjects.Rectangle;
  /** Lane under the mouse (hover) or a finger (while it is down), so the drop column is clear. */
  private laneHover: Phaser.GameObjects.Rectangle;
  private tip: Phaser.GameObjects.Text;
  private chainText: Phaser.GameObjects.Container | null = null;
  private dangerGlows: Phaser.GameObjects.Image[] = [];
  private dangerCracks: Phaser.GameObjects.Image[] = [];
  private dangerLevel: number[] = [];
  /** Short-lived effects; cleared on restart so killed tweens cannot leak them. */
  private fx: Phaser.GameObjects.Group;
  private L: Layout;
  private camp: Camp;
  private arm: Phaser.GameObjects.Image;
  private campText: Phaser.GameObjects.Text;
  private campTextShown = '';
  /** Boulders waiting beside the engine (one per pending stone, up to 8). */
  private pileImgs: Phaser.GameObjects.Image[] = [];
  private pileShown = 0;
  /** Landing marks on the columns the oldest volley will hit. */
  private targetImgs: Phaser.GameObjects.Image[] = [];
  /** Masonry behind the stacked crests: redrawn only when a column height changes. */
  private wallG: Phaser.GameObjects.Graphics;
  private clouds: Phaser.GameObjects.Image[] = [];
  private cloudX: number[] = [];
  private wallSig = '';
  /** Boulders still in the air (their column's masonry waits for them). */
  private flying = new Set<Phaser.GameObjects.Image>();
  /** Sprite scale for one board cell. */
  private sc = 1;
  private relayoutPending = false;

  constructor() {
    super('Play');
  }

  init(data: Today): void {
    this.today = data;
  }

  create(): void {
    // The scene instance survives restarts (relayout), so reset per-create collections.
    this.grid = [];
    this.bandIcons = [];
    this.queueImgs = [];
    this.pileImgs = [];
    this.targetImgs = [];
    this.comboPips = [];
    this.dangerGlows = [];
    this.dangerCracks = [];
    this.chainText = null;
    this.relayoutPending = false;
    this.mode = 'idle';

    const { width: gw, height: gh } = this.scale.gameSize;
    // Wide (HUD + Throne Log column) only online: offline there is no log, so the narrow sheet is centred.
    this.L = layoutFor(gh / gw, this.cols, this.rows, this.today.online && window.matchMedia(WIDE_QUERY).matches);
    this.sc = (this.L.cell - 4) / TEX;
    const zoom = Math.min(gw / this.L.w, gh / this.L.h);
    this.zoom = zoom;
    textRes = Math.max(1, Math.ceil(zoom));
    this.reduceMotion = reducedMotion();
    this.camp = this.campGeo();

    createTextures(this);
    this.fx = this.add.group();
    const cam = this.cameras.main;
    cam.setZoom(zoom);
    cam.centerOn(this.L.w / 2, this.L.h / 2);
    this.drawBackdrop(gw / zoom, gh / zoom);
    this.createHud();
    this.input.on('pointerdown', (p: Phaser.Input.Pointer) => {
      this.showLane(p);
      this.onPointer(p.worldX, p.worldY);
    });
    this.input.on('pointermove', (p: Phaser.Input.Pointer) => this.showLane(p));
    this.input.on('pointerup', (p: Phaser.Input.Pointer) => {
      if (p.wasTouch) this.laneHover.setVisible(false);
    });
    this.input.on(Phaser.Input.Events.POINTER_UP_OUTSIDE, () => this.laneHover.setVisible(false));
    this.input.on(Phaser.Input.Events.GAME_OUT, () => this.laneHover.setVisible(false));
    this.game.events.on(RUN_START, (opp?: RunOpponent) => this.startRun(opp));
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => this.game.events.off(RUN_START));
    this.prepareRun();
    this.game.events.emit(SCENE_READY);
  }

  /**
   * Adopts a new canvas size (viewport resize / rotation). Rebuilding the layout restarts the
   * scene, so it waits until the current run has ended.
   */
  relayout(width: number, height: number): void {
    const { width: gw, height: gh } = this.scale.gameSize;
    if (gw === width && gh === height) return;
    if (this.mode === 'playing') {
      this.relayoutPending = true;
      this.pendingSize = { width, height };
      return;
    }
    this.scale.setGameSize(width, height);
    this.scene.restart(this.today);
  }

  private pendingSize: { width: number; height: number } | null = null;

  // ---------------------------------------------------------------- layout helpers

  private get rows(): number {
    return this.today.rules.rows;
  }

  private get cols(): number {
    return this.today.rules.cols;
  }

  private get boardBottom(): number {
    return this.L.boardTop + this.rows * this.L.cell;
  }

  private cellX(c: number): number {
    return this.L.boardX + c * this.L.cell + this.L.cell / 2;
  }

  private cellY(r: number): number {
    return this.boardBottom - r * this.L.cell - this.L.cell / 2;
  }

  private colAt(x: number): number | null {
    const c = Math.floor((x - this.L.boardX) / this.L.cell);
    return c >= 0 && c < this.cols ? c : null;
  }

  /**
   * The rival camp sits on a far ridge in the open air over the wall (rows 7 to 9 from the
   * bottom), where the stack rarely reaches: tent and banner left, trebuchet right.
   */
  private campGeo(): Camp {
    const { cell, boardX: bx } = this.L;
    const bw = this.cols * cell;
    const ridgeY = this.boardBottom - 6.6 * cell;
    const s = (2 * cell) / ENGINE_H;
    const ex = bx + bw - 1.5 * cell;
    const baseY = ridgeY + 0.14 * cell;
    const pivot = { x: ex + (ENGINE_PIVOT.x - ENGINE_W / 2) * s, y: baseY - (ENGINE_H - ENGINE_PIVOT.y) * s };
    const a = (ARM_FIRED * Math.PI) / 180;
    const release = { x: pivot.x + Math.cos(a) * ARM_REACH * s, y: pivot.y + Math.sin(a) * ARM_REACH * s };
    const d = 0.3 * cell;
    const px = ex - 1.25 * cell;
    const py = baseY - 0.16 * cell;
    const pile = [
      ...[-1.5, -0.5, 0.5, 1.5].map((k) => ({ x: px + k * d, y: py })),
      ...[-1, 0, 1].map((k) => ({ x: px + k * d, y: py - d * 0.8 })),
      { x: px, y: py - d * 1.6 },
    ];
    return { ridgeY, s, ex, baseY, pivot, release, pile, campX: bx + 1.15 * cell };
  }

  // ---------------------------------------------------------------- static art

  /**
   * Draws the stone keep (filling the whole visible area) and the parchment play sheet. All of it
   * is static, so it is baked once into a screen-resolution texture: a live Graphics with this
   * many shapes would be re-tessellated every frame.
   */
  private drawBackdrop(viewW: number, viewH: number): void {
    const { cell, boardX: bx, boardTop: top, w, h } = this.L;
    const vx = w / 2 - viewW / 2;
    const vy = h / 2 - viewH / 2;
    const g = this.make.graphics({}, false);
    // World -> canvas pixels: the camera's visible area maps 1:1 onto the texture.
    g.scaleCanvas(this.zoom, this.zoom).translateCanvas(-vx, -vy);
    const bw = this.cols * cell;
    const bb = this.boardBottom;

    // Keep wall behind the sheet: only visible on wide (desktop) or extra-tall screens.
    const x0 = w / 2 - viewW / 2 - 2;
    const y0 = h / 2 - viewH / 2 - 2;
    g.fillStyle(PALETTE.wallDark, 1).fillRect(x0, y0, viewW + 4, viewH + 4);
    g.lineStyle(2, PALETTE.mortar, 0.45);
    const course = 34;
    for (let y = y0 + course, row = 0; y < y0 + viewH + course; y += course, row++) {
      g.lineBetween(x0, y, x0 + viewW + 4, y);
      const off = row % 2 === 0 ? 0 : course;
      for (let x = x0 + off; x < x0 + viewW + 4; x += course * 2) g.lineBetween(x, y, x, y - course);
    }

    // Parchment sheet with darker edges.
    g.fillStyle(PALETTE.parchmentDark, 1).fillRoundedRect(0, 0, w, h, 12);
    g.fillStyle(PALETTE.parchment, 1).fillRoundedRect(6, 6, w - 12, h - 12, 10);

    this.drawSky(g, bx, top, bw, bb);
    this.drawRidge(g, bx, bw);
    this.drawTowers(g, bx, top, bw, bb);

    // HUD panel (side column or top strip).
    const p = this.L.panel;
    g.fillStyle(PALETTE.parchmentDark, 0.6).fillRoundedRect(p.x, p.y, p.w, p.h, 10);
    g.lineStyle(2, PALETTE.ink, 0.15);
    for (const x of this.L.dividers) g.lineBetween(x, p.y + 12, x, p.y + p.h - 12);
    const q = this.L.queue[0];
    if (q) {
      const f = q.size + 4;
      g.lineStyle(2, PALETTE.ink, 0.35).strokeRoundedRect(q.x - f / 2, q.y - f / 2, f, f, 8);
    }
    // Strip layouts: the next crests ride a supply cart (plank on two wheels) into the keep.
    const q2 = this.L.queue[this.L.queue.length - 1];
    if (q && q2 && this.L.dividers.length > 0) {
      const y = q.y + q.size / 2 + 6;
      const x0 = q.x - q.size / 2 - 6;
      const x1 = q2.x + q2.size / 2 + 6;
      g.fillStyle(PALETTE.timber, 1).fillRect(x0, y - 4, x1 - x0, 7);
      g.lineStyle(2, PALETTE.ink, 0.8).strokeRect(x0, y - 4, x1 - x0, 7);
      for (const wx of [x0 + 12, x1 - 12]) {
        g.fillStyle(PALETTE.timber, 1).fillCircle(wx, y + 5, 5);
        g.lineStyle(2, PALETTE.ink, 0.8).strokeCircle(wx, y + 5, 5);
      }
    }

    const { width: pw, height: ph } = this.scale.gameSize;
    if (this.textures.exists(BACKDROP_KEY)) this.textures.remove(BACKDROP_KEY);
    g.generateTexture(BACKDROP_KEY, pw, ph).destroy();
    this.add
      .image(vx, vy, BACKDROP_KEY)
      .setOrigin(0)
      .setScale(1 / this.zoom);
  }

  /**
   * Open air over the wall, painted back to front with atmospheric perspective: a sky that
   * pales toward the horizon, a far blue range, the rival's hill, then the nearer ground
   * sloping down to the foot of your wall. Clouds are separate sprites (they drift).
   */
  private drawSky(g: Phaser.GameObjects.Graphics, bx: number, top: number, bw: number, bb: number): void {
    const cell = this.L.cell;
    const horizon = this.camp.ridgeY - 0.9 * cell;
    // Sky: cool at the zenith, washing out toward the horizon.
    const bands = 12;
    for (let i = 0; i < bands; i++) {
      const y0 = top + ((horizon - top) * i) / bands;
      const c = lerpColor(0xd2dad5, 0xf1e9d0, i / (bands - 1));
      g.fillStyle(c, 1).fillRect(bx, y0, bw, (horizon - top) / bands + 1);
    }
    g.fillStyle(0xf1e9d0, 1).fillRect(bx, horizon, bw, bb - horizon);
    // Hatched sky near the top, thinning out toward the wall.
    g.lineStyle(1.5, PALETTE.ink, 0.08);
    for (let i = 0; i < 7; i++) {
      const y = top + 10 + i * 9;
      const inset = (i * 37) % 60;
      g.lineBetween(bx + 10 + inset, y, bx + bw - 14 - ((i * 53) % 70), y);
    }
    // Far range: pale and blue, barely inked, so it sits miles behind the camp.
    const range = (y0: number, amp: number, k: number, ph: number, color: number, ink: number): void => {
      const pts: Phaser.Math.Vector2[] = [];
      const n = 30;
      for (let i = 0; i <= n; i++) {
        const u = i / n;
        const peak = Math.abs(Math.sin(u * Math.PI * k + ph));
        pts.push(new Phaser.Math.Vector2(bx + u * bw, y0 - amp * peak * (0.6 + 0.4 * Math.sin(u * 9.1 + ph))));
      }
      g.fillStyle(color, 1);
      g.fillPoints([...pts, new Phaser.Math.Vector2(bx + bw, bb), new Phaser.Math.Vector2(bx, bb)], true);
      if (ink > 0) g.lineStyle(1.5, PALETTE.ink, ink).strokePoints(pts);
    };
    range(horizon + 0.45 * cell, 0.75 * cell, 2.2, 0.4, 0xc9d1cd, 0.12);
    range(horizon + 0.75 * cell, 0.45 * cell, 3.1, 1.3, 0xc6c7b2, 0.18);
    // Horizon haze over the foot of the range.
    g.fillStyle(0xf4eedb, 0.55).fillRect(bx, horizon + 0.55 * cell, bw, 0.3 * cell);
    // Two birds over the camp.
    g.lineStyle(2, PALETTE.ink, 0.5);
    for (const [x, y] of [
      [bx + bw * 0.4, top + 1.6 * cell],
      [bx + bw * 0.46, top + 1.45 * cell],
    ] as const) {
      g.beginPath();
      g.moveTo(x - 7, y - 3);
      g.lineTo(x, y + 1);
      g.lineTo(x + 7, y - 3);
      g.strokePath();
    }
  }

  /** The rival's hill (the camp stands on its crest) and the ground falling to your wall. */
  private drawRidge(g: Phaser.GameObjects.Graphics, bx: number, bw: number): void {
    const cell = this.L.cell;
    const top = this.L.boardTop;
    const bb = this.boardBottom;
    const y0 = this.camp.ridgeY;
    const n = 24;
    const pts: Phaser.Math.Vector2[] = [];
    for (let i = 0; i <= n; i++) {
      const u = i / n;
      const y = y0 + 0.12 * cell + 0.2 * cell * Math.sin(u * Math.PI * 2.3 + 1.1) * (1 - u * 0.6);
      pts.push(new Phaser.Math.Vector2(bx + u * bw, y));
    }
    // Ground: warmer and darker as it comes nearer (down the screen), in soft bands under the contour.
    const bands = 10;
    for (let i = bands - 1; i >= 0; i--) {
      const off = ((bb - y0) * i) / bands;
      const c = lerpColor(0xd6c9a2, 0xc2b088, i / (bands - 1));
      g.fillStyle(c, 1);
      g.fillPoints([...pts.map((p) => new Phaser.Math.Vector2(p.x, p.y + off)), new Phaser.Math.Vector2(bx + bw, bb), new Phaser.Math.Vector2(bx, bb)], true);
    }
    g.lineStyle(3, PALETTE.ink, 0.7).strokePoints(pts);
    // Woodcut shading: short strokes under the contour.
    const band = 0.5 * cell;
    g.lineStyle(1.5, PALETTE.ink, 0.25);
    pts.forEach((p, i) => {
      if (i % 2) return;
      g.lineBetween(p.x, p.y + 6, p.x - 6, p.y + band * 0.55);
      g.lineBetween(p.x + 8, p.y + band * 0.3, p.x + 3, p.y + band * 0.9);
    });
    // The camp's own shadows on the hill (light from the top left, so they fall right).
    const k = this.camp;
    g.fillStyle(PALETTE.ink, 0.14);
    g.fillEllipse(k.campX + 0.2 * cell, k.baseY, 1.6 * cell, 0.22 * cell);
    g.fillEllipse(k.ex + 0.25 * cell, k.baseY, 2.1 * cell, 0.24 * cell);
    // Drop lanes over everything: every other column a breath darker, edges dotted.
    g.fillStyle(PALETTE.ink, 0.045);
    for (let c = 1; c < this.cols; c += 2) g.fillRect(bx + c * cell, top, cell, bb - top);
    g.fillStyle(PALETTE.ink, 0.16);
    for (let c = 1; c < this.cols; c++) {
      for (let y = top + 6; y < bb; y += 14) g.fillRect(bx + c * cell - 1, y, 2, 6);
    }
    // The highest the wall may rise: a red tie-line between the tower tops.
    g.fillStyle(PALETTE.danger, 0.6);
    for (let x = bx; x < bx + bw; x += 16) g.fillRect(x, top, 9, 3);
  }

  /**
   * Your keep: round towers either side of the board (their tops are the KO line) and a
   * gatehouse foundation. Towers are shaded as drums, lit from the left.
   */
  private drawTowers(g: Phaser.GameObjects.Graphics, bx: number, top: number, bw: number, bb: number): void {
    const tw = 15;
    const capY = top - 12;
    // Drum shading, left to right across a tower: lit, face, turning away, core shadow, reflected.
    const drum = [0x837767, 0x6c6256, 0x5a5148, 0x463f38, 0x3a332d];
    const strips = (x: number, y: number, w: number, h: number, ramp: number[]): void => {
      const sw = w / ramp.length;
      ramp.forEach((c, i) => g.fillStyle(c, 1).fillRect(x + i * sw, y, sw + 0.5, h));
    };
    for (const sx of [bx - tw, bx + bw]) {
      strips(sx, capY, tw, bb - capY, drum);
      // Courses follow the drum: joints, and a lit lip on each course.
      g.lineStyle(1.5, PALETTE.wallDark, 0.9);
      for (let y = capY + 14, k = 0; y < bb; y += 14, k++) {
        g.lineBetween(sx, y, sx + tw, y);
        const jx = sx + (k % 2 ? tw * 0.35 : tw * 0.7);
        g.lineBetween(jx, y, jx, y + 14);
      }
      g.lineStyle(1, 0xb3a68f, 0.35);
      for (let y = capY + 15.5; y < bb; y += 14) g.lineBetween(sx + 1, y, sx + tw * 0.45, y);
      // Corbelled cap: lit top face, shaded front, then two merlons with tops and right sides.
      strips(sx - 3, capY - 4, tw + 6, 8, [0xa8987c, 0x8d7b62, 0x7a6a55, 0x655847]);
      g.fillStyle(0xc4b598, 1).fillRect(sx - 3, capY - 4, tw + 6, 2);
      for (const mx of [sx - 3, sx + tw - 4]) {
        g.fillStyle(PALETTE.wall, 1).fillRect(mx, capY - 14, 7, 10);
        g.fillStyle(0x8d7b62, 1).fillRect(mx, capY - 14, 7, 2.5);
        g.fillStyle(PALETTE.wallDark, 1).fillRect(mx + 5, capY - 11.5, 2, 7.5);
        g.lineStyle(2, PALETTE.ink, 0.9).strokeRect(mx, capY - 14, 7, 10);
      }
      g.lineStyle(2, PALETTE.ink, 0.9);
      g.strokeRect(sx - 3, capY - 4, tw + 6, 8);
      g.strokeRect(sx, capY + 4, tw, bb - capY - 4);
      // Arrow slits, with a lit sill under each.
      for (const f of [0.3, 0.62]) {
        const y = top + (bb - top) * f;
        g.fillStyle(PALETTE.ink, 1).fillRect(sx + tw / 2 - 1.5, y, 3, 14);
        g.fillStyle(0xa8987c, 0.8).fillRect(sx + tw / 2 - 2.5, y + 14, 5, 1.5);
      }
    }
    // Foundation course: lit top edge, shaded underside, gate arch at the centre.
    const fy = bb;
    const fh = 17;
    strips(bx - tw, fy, bw + 2 * tw, fh, [0x6c6256]);
    g.fillStyle(0x3a332d, 1).fillRect(bx - tw, fy + fh - 4, bw + 2 * tw, 4);
    g.fillStyle(0x8d7b62, 1).fillRect(bx - tw, fy, bw + 2 * tw, 2.5);
    g.lineStyle(2, PALETTE.wallDark, 1);
    for (let x = bx - tw + 22; x < bx + bw + tw; x += 44) g.lineBetween(x, fy + 2.5, x, fy + fh);
    g.lineStyle(2, PALETTE.ink, 0.9).strokeRect(bx - tw, fy, bw + 2 * tw, fh);
    const gx = bx + bw / 2;
    g.fillStyle(PALETTE.ink, 1);
    g.fillRect(gx - 16, fy + 6, 32, fh - 6);
    g.fillCircle(gx, fy + 7, 16);
    g.fillStyle(PALETTE.wall, 1).fillRect(gx - 18, fy - 12, 36, 12);
    g.fillStyle(0x8d7b62, 1).fillRect(gx - 18, fy - 12, 36, 2.5);
    g.lineStyle(1.5, PALETTE.timber, 1);
    for (let x = gx - 10; x <= gx + 10; x += 6.6) g.lineBetween(x, fy + 1, x, fy + fh);
  }

  /** Rival camp objects: pavilion + banner, the trebuchet and its arm, the boulder pile, name and score. */
  private createCamp(): void {
    const k = this.camp;
    const cell = this.L.cell;
    this.add
      .image(k.campX, k.baseY, CAMP_KEY)
      .setOrigin(0.5, 1)
      .setScale(k.s * 0.85)
      .setAlpha(CAMP_HAZE)
      .setDepth(0.3);
    this.add.image(k.ex, k.baseY, ENGINE_KEY).setOrigin(0.5, 1).setScale(k.s).setAlpha(CAMP_HAZE).setDepth(0.3);
    this.arm = this.add
      .image(k.pivot.x, k.pivot.y, ARM_KEY)
      .setOrigin(ARM_PIVOT.x / ARM_W, ARM_PIVOT.y / ARM_H)
      .setScale(k.s)
      .setAngle(ARM_COCKED)
      .setAlpha(CAMP_HAZE)
      .setDepth(0.25);
    // Clouds ride above the far range and drift slowly (see startDrift), the nearest layer of sky.
    const top = this.L.boardTop;
    const bw = this.cols * cell;
    this.clouds = (
      [
        [0.22, 1.25, 1],
        [0.6, 0.6, 0.8],
      ] as const
    ).map(([u, v, kk]) =>
      this.add
        .image(this.L.boardX + bw * u, top + v * cell, CLOUD_KEY)
        .setOrigin(80 / CLOUD_W, 34 / CLOUD_H)
        .setScale((0.16 * cell * kk) / 22)
        .setDepth(0.2)
    );
    this.cloudX = this.clouds.map((c) => c.x);
    this.pileImgs = k.pile.map((p) =>
      this.add
        .image(p.x, p.y, STONE_KEY)
        .setScale((0.36 * cell) / TEX)
        .setDepth(0.35)
        .setVisible(false)
    );
    this.campText = txt(this, this.L.boardX + 8, k.baseY - CAMP_H * k.s * 0.85 - 4, '', this.L.labelSize, '#7a1d16', {
      fontStyle: 'bold',
      stroke: '#e4dfc8',
      strokeThickness: 5,
      align: 'left',
    })
      .setLineSpacing(-4)
      .setOrigin(0, 1)
      .setDepth(0.4);
    for (let i = 0; i < 8; i++) {
      this.targetImgs.push(
        this.add
          .image(0, 0, TARGET_KEY)
          .setDisplaySize(cell * 0.62, cell * 0.62)
          .setDepth(1.6)
          .setVisible(false)
      );
    }
    this.wallG = this.add.graphics().setDepth(0.5);
  }

  /** Slow sideways drift of the clouds: the far sky moves, the wall does not (parallax). */
  private startDrift(): void {
    this.clouds.forEach((c, i) => {
      c.setX(this.cloudX[i] ?? c.x);
      if (this.reduceMotion) return;
      this.tweens.add({
        targets: c,
        x: c.x + (i ? -0.45 : 0.35) * this.L.cell,
        duration: i ? 14000 : 11000,
        ease: 'Sine.easeInOut',
        yoyo: true,
        repeat: -1,
      });
    });
  }

  /** Swings the trebuchet: a short wind-up, the release, then it settles and re-cocks. */
  private fireEngine(): void {
    if (this.reduceMotion) return;
    this.tweens.killTweensOf(this.arm);
    this.arm.setAngle(ARM_COCKED);
    this.tweens.chain({
      targets: this.arm,
      tweens: [
        { angle: ARM_COCKED + 12, duration: 120, ease: 'Quad.easeOut' },
        { angle: ARM_FIRED, duration: ARM_RELEASE_MS - 120, ease: 'Cubic.easeIn' },
        { angle: ARM_FIRED + 50, duration: 220, ease: 'Quad.easeOut' },
        { angle: ARM_COCKED, delay: 250, duration: 700, ease: 'Sine.easeInOut' },
      ],
    });
  }

  /**
   * Masonry behind each column's stack, crowned with a coping and two merlons, so the crests
   * build a curtain wall between the towers. Boulders still in flight are not counted yet.
   */
  private drawWall(): void {
    const heights: number[] = [];
    for (let c = 0; c < this.cols; c++) {
      let h = 0;
      while (h < this.rows) {
        const img = this.grid[this.idx(c, h)]?.img;
        if (!img || this.flying.has(img)) break;
        h++;
      }
      heights.push(h);
    }
    const sig = heights.join(',');
    if (sig === this.wallSig) return;
    this.wallSig = sig;
    const g = this.wallG.clear();
    const { cell, boardX: bx } = this.L;
    const bb = this.boardBottom;
    const m = cell * 0.26;
    heights.forEach((h, c) => {
      if (h === 0) return;
      const x = bx + c * cell;
      const y = bb - h * cell;
      g.fillStyle(PALETTE.masonry, 1).fillRect(x, y, cell, h * cell);
      g.lineStyle(2, PALETTE.wallDark, 1);
      for (let r = 1; r < h; r++) g.lineBetween(x, bb - r * cell, x + cell, bb - r * cell);
      g.lineBetween(x, y, x, bb);
      g.lineBetween(x + cell, y, x + cell, bb);
      // Coping: lit top face over a shaded front; merlons with a top face and a dark right side.
      g.fillStyle(PALETTE.masonryLight, 1).fillRect(x, y - 6, cell, 6);
      g.fillStyle(0xb9a789, 1).fillRect(x, y - 6, cell, 2);
      for (const mx of [x + cell * 0.1, x + cell * 0.64]) {
        g.fillStyle(PALETTE.masonry, 1).fillRect(mx, y - 15, m, 9);
        g.fillStyle(0xa8967a, 1).fillRect(mx, y - 15, m, 2.5);
        g.fillStyle(PALETTE.wallDark, 1).fillRect(mx + m - 3, y - 12.5, 3, 6.5);
        g.lineStyle(2, PALETTE.ink, 0.85).strokeRect(mx, y - 15, m, 9);
      }
      g.lineStyle(2, PALETTE.ink, 0.85).lineBetween(x, y - 6, x + cell, y - 6);
      // A taller neighbour to the left shades this column's face.
      if ((heights[c - 1] ?? 0) > h || c === 0) {
        g.fillStyle(0x000000, 0.16).fillRect(x, y - 6, cell * 0.12, h * cell + 6);
      }
    });
  }

  private createHud(): void {
    const L = this.L;
    const ls = L.labelSize;
    const label = (a: Anchor, s: string) =>
      txt(this, a.x, a.y, s, ls, LABEL, { fontStyle: 'bold', align: a.ox === 0.5 ? 'center' : 'left' })
        .setLineSpacing(-4)
        .setOrigin(a.ox, a.oy);

    txt(this, 22, 8, 'TIME', ls, LABEL, { fontStyle: 'bold' });
    this.timerText = txt(this, 22, 28, '45.0', 40, INK, { fontStyle: 'bold' });
    txt(this, WORLD_W - 22, 8, 'SCORE', ls, LABEL, { fontStyle: 'bold' }).setOrigin(1, 0);
    this.scoreText = txt(this, WORLD_W - 22, 28, '0', 40, INK, { fontStyle: 'bold' }).setOrigin(1, 0);
    txt(this, WORLD_W / 2 + 18, 14, 'THRONE OF CHAINS', ls, LABEL, { fontStyle: 'bold' }).setOrigin(0.5, 0);
    txt(this, WORLD_W / 2 + 18, 40, TWIST_INFO[this.today.twistId].name, ls, LABEL, {
      fontStyle: 'italic',
    }).setOrigin(0.5, 0);

    // Tug-of-war: you (left) vs the champion (right).
    const ty = L.tugY;
    txt(this, 22, ty, 'YOU', 16, '#173a7a', { fontStyle: 'bold' }).setOrigin(0, 0.5);
    this.tugBorder = this.add.rectangle(BAR_X0 + BAR_W / 2, ty, BAR_W + 8, 28, PALETTE.ink);
    this.add.rectangle(BAR_X0 + BAR_W / 2, ty, BAR_W, 20, 0xc23a2f);
    this.tugYou = this.add.rectangle(BAR_X0, ty, BAR_W / 2, 20, 0x2d62c4).setOrigin(0, 0.5);
    this.add.rectangle(BAR_X0 + BAR_W / 2, ty, 2, 28, PALETTE.ink, 0.5);
    this.tugKnob = this.add.image(BAR_X0 + BAR_W / 2, ty, STONE_KEY).setScale(KNOB_SCALE);
    this.neckText = txt(this, BAR_X0 + BAR_W / 2, ty - 16, 'NECK AND NECK', 16, '#b3261e', { fontStyle: 'bold' })
      .setOrigin(0.5, 1)
      .setVisible(false);
    this.youScoreText = txt(this, BAR_X0, ty + 15, '0', ls, '#173a7a', { fontStyle: 'bold' });
    this.ghostScoreText = txt(this, BAR_X0 + BAR_W, ty + 15, '', ls, '#7a1d16', { fontStyle: 'bold' }).setOrigin(
      1,
      0
    );

    // Incoming stones band.
    const by = L.bandY;
    const { x0: bx0, x1: bx1 } = L.band;
    // The rival's war banner: a red swallowtail cloth with the boulders it announces.
    this.bandBg = this.add
      .image((bx0 + bx1) / 2, by, BANNER_KEY)
      .setDisplaySize(bx1 - bx0, 46)
      .setTint(PALETTE.danger);
    this.bandText = txt(this, bx1 - BAND_IN, by - 2, '', 16, '#fff4dc', { fontStyle: 'bold' }).setOrigin(1, 0.5);
    this.bandBar = this.add.rectangle(bx0 + BAND_IN, by + 14, bx1 - bx0 - 2 * BAND_IN, 4, 0xfff4dc).setOrigin(0, 0.5);
    for (let i = 0; i < 8; i++) {
      this.bandIcons.push(this.add.image(bx0 + BAND_IN + 12 + i * 30, by - 1, STONE_KEY).setScale(0.22));
    }
    this.band = this.add.container(0, 0, [this.bandBg, this.bandText, this.bandBar, ...this.bandIcons]).setDepth(6);
    this.band.setVisible(false);

    // Queue preview.
    label(L.nextLabel, 'NEXT');
    this.queueImgs = L.queue.map((q) => this.add.image(q.x, q.y, gemKey(0)).setScale(q.size / TEX));

    // Speed combo.
    const comboLabel = label(L.comboLabel, 'COMBO');
    this.comboText = txt(this, L.comboText.x, L.comboText.y, '×1.00', 20, COMBO_IDLE, { fontStyle: 'bold' }).setOrigin(
      L.comboText.ox,
      L.comboText.oy
    );
    for (let i = 0; i < this.today.rules.comboMaxStacks; i++) {
      this.comboPips.push(this.add.circle(L.pips.x + i * 16, L.pips.y, 5, PALETTE.wall, 0.35));
    }
    const comboTrack = this.add.rectangle(L.bar.x, L.bar.y, L.bar.w, 5, PALETTE.wall, 0.25).setOrigin(0, 0.5);
    this.comboBar = this.add.rectangle(L.bar.x, L.bar.y, 0, 5, PALETTE.gold).setOrigin(0, 0.5);

    const bestLabel = label(L.bestLabel, L.tall ? 'BEST CHAIN' : 'BEST\nCHAIN');
    this.bestText = txt(this, L.bestText.x, L.bestText.y, '–', 20, INK, { fontStyle: 'bold' }).setOrigin(
      L.bestText.ox,
      L.bestText.oy
    );
    this.chainHud = [comboLabel, this.comboText, ...this.comboPips, comboTrack, this.comboBar, bestLabel, this.bestText];

    // Sound toggle: drawn speaker icon with a >= 44 CSS px hit area.
    this.muteIcon = this.add.graphics({ x: MUTE_X, y: MUTE_Y });
    const hit = Math.max(48, Math.ceil(48 / this.zoom));
    this.add
      .zone(MUTE_X, MUTE_Y, hit, hit)
      .setInteractive({ useHandCursor: true })
      .on('pointerdown', () => {
        setMuted(!isMuted());
        this.refreshMute();
      });
    this.refreshMute();

    this.createCamp();

    // Column feedback + onboarding hint (gold and ink: they read on both the sky and the masonry).
    const cell = L.cell;
    const top = L.boardTop;
    const bh = this.rows * cell;
    this.colFlash = this.add.rectangle(0, top + bh / 2, cell, bh, PALETTE.gold, 0).setDepth(1);
    this.laneHover = this.add
      .rectangle(0, top + bh / 2, cell, bh, PALETTE.gold, 0.12)
      .setStrokeStyle(2, PALETTE.ink, 0.35)
      .setDepth(1)
      .setVisible(false);
    this.hintGlow = this.add.rectangle(0, top + bh / 2, cell - 2, bh, PALETTE.gold, 0.18).setDepth(1);
    this.hintArrow = this.add.triangle(0, top - 14, 0, 0, 28, 0, 14, 18, PALETTE.gold).setDepth(5);
    this.hintArrow.setStrokeStyle(2, PALETTE.ink);
    this.setHintVisible(false);

    // Rising-row telegraph: a thin bar along the wall foot that fills until the next rise.
    this.riseBar = this.add
      .rectangle(L.boardX, this.boardBottom + 8, 0, 4, PALETTE.gold, 0.85)
      .setOrigin(0, 0.5)
      .setDepth(1);

    // Danger cue per column: red heat from the top plus a crack in the wall lip.
    for (let c = 0; c < this.cols; c++) {
      this.dangerGlows.push(
        this.add
          .image(this.cellX(c), top, DANGER_KEY)
          .setOrigin(0.5, 0)
          .setDisplaySize(cell - 2, cell * 3)
          // Over the crests: the masonry now fills the column behind them, so heat behind would hide.
          .setDepth(2.5)
          .setVisible(false)
      );
      this.dangerCracks.push(
        this.add
          .image(this.cellX(c), top - 8, CRACK_KEY)
          .setOrigin(0.5, 0)
          .setDisplaySize(cell * 0.7, cell * 0.7)
          .setDepth(5)
          .setVisible(false)
      );
    }

    // Last Stand: a red frame around the whole view, pulsing.
    const { width: gw, height: gh } = this.scale.gameSize;
    this.vignette = this.add
      .rectangle(L.w / 2, L.h / 2, gw / this.zoom, gh / this.zoom)
      .setStrokeStyle(28, PALETTE.danger, 1)
      .setDepth(14)
      .setVisible(false);

    // First-volley tip, anchored just under the INCOMING band.
    const tipText = this.today.rules.smashPerStep
      ? 'At "Pop now", pops smash their boulders.\nChain steps smash more: 1, then 2, then 3.'
      : 'At "Pop now", pops smash their boulders';
    this.tip = txt(this, (bx0 + bx1) / 2, L.bandY + 24, tipText, 18, '#fff4dc', {
      fontStyle: 'bold',
      backgroundColor: '#3a2a1a',
      padding: { x: 10, y: 6 },
      align: 'center',
    })
      .setOrigin(0.5, 0)
      .setDepth(20)
      .setVisible(false);
  }

  /** Speaker glyph: sound waves when on, a cross when muted. */
  private refreshMute(): void {
    const muted = isMuted();
    const g = this.muteIcon.clear();
    g.fillStyle(PALETTE.parchmentDark, 1).fillCircle(0, 0, 20);
    g.lineStyle(2, PALETTE.ink, 0.35).strokeCircle(0, 0, 20);
    g.fillStyle(PALETTE.ink, 1);
    g.fillRect(-12, -5, 7, 10);
    g.fillTriangle(-6, -5, 3, -12, 3, 12);
    g.fillTriangle(-6, -5, 3, 12, -6, 5);
    g.lineStyle(3, PALETTE.ink, 1);
    if (muted) {
      g.lineBetween(7, -6, 15, 6);
      g.lineBetween(15, -6, 7, 6);
    } else {
      g.beginPath().arc(4, 0, 7, -0.9, 0.9).strokePath();
      g.beginPath().arc(4, 0, 13, -0.9, 0.9).strokePath();
    }
  }

  private shake(duration: number, intensity: number): void {
    if (!this.reduceMotion) this.cameras.main.shake(duration, intensity);
  }

  // ---------------------------------------------------------------- run lifecycle

  private prepareRun(): void {
    const { rules, seed, ghost } = this.today;
    this.s = createGame(rules, seed, { opponent: ghost });
    this.endTimer?.remove();
    this.endTimer = null;
    // A landing shake still pending from the last run must not fire on this one.
    this.landShake?.remove();
    this.landShake = null;
    this.tweens.killAll();
    this.startDrift();
    this.fx.clear(true, true);
    this.colFlash.setFillStyle(PALETTE.gold, 0);
    this.chainText = null;
    this.flying.clear();
    this.wallSig = '';
    this.arm.setAngle(ARM_COCKED);
    this.pileShown = 0;
    this.pileImgs.forEach((p) => p.setVisible(false));
    this.targetImgs.forEach((p) => p.setVisible(false));
    this.campTextShown = '';
    this.dangerLevel = new Array<number>(this.cols).fill(0);
    this.dangerGlows.forEach((g) => g.setVisible(false));
    this.dangerCracks.forEach((g) => g.setVisible(false));
    for (const cell of this.grid) cell?.img.destroy();
    this.grid = new Array<Cell | null>(this.cols * this.rows).fill(null);
    this.resync();
    this.mode = 'idle';
    this.ghostIdx = 0;
    this.ghostScore = 0;
    this.tugRatio = 0.5;
    this.maxChain = 0;
    this.stonesBlocked = 0;
    this.dangerHit = false;
    this.bestCombo = 0;
    this.hintStep = 0;
    this.hintDrops = 0;
    this.hintOn = this.s.opening.hintMoves.length > 0;
    this.ko = null;
    this.hideTip();
    this.preWarned = false;
    this.leadShown = 0;
    this.leadCalloutT = -Infinity;
    this.firstLeadT = null;
    this.leadFromT = null;
    this.leadMs = 0;
    this.leadT = 0;
    this.checkpointIdx = 0;
    this.checkpointText = null;
    this.popStacks = 0;
    this.knobJolt = 0;
    this.lastBeat = -1;
    this.vignette.setVisible(false);
    this.tugKnob.setScale(KNOB_SCALE);
    this.volleyChains = volleySources(rules, ghost.events, this.s.attacks);
    this.chainHudOn = false;
    this.tweens.killTweensOf(this.chainHud);
    this.chainHud.forEach((o) => o.setAlpha(0));
    this.updateHud(0);
  }

  private startRun(opp?: RunOpponent): void {
    if (opp) this.today = { ...this.today, ...opp };
    // Always rebuild: the opponent may have changed since the scene was prepared.
    this.prepareRun();
    this.mode = 'playing';
    this.startAt = performance.now();
    this.pausedAt = null;
    this.updateHud(0);
  }

  /**
   * Freezes the game clock mid-run (tab hidden / window blurred). Game time t stops, so the
   * timeline and the ghost replay stay consistent. Returns false when there is nothing to pause.
   */
  pauseRun(): boolean {
    if (this.mode !== 'playing' || this.s.over) return false;
    if (this.pausedAt === null) this.pausedAt = performance.now();
    this.laneHover.setVisible(false);
    return true;
  }

  /** Restarts the clock where it stopped: paused wall time never counts as game time. */
  resumeRun(): void {
    if (this.pausedAt === null) return;
    this.startAt += performance.now() - this.pausedAt;
    this.pausedAt = null;
  }

  private now(): number {
    return (this.pausedAt ?? performance.now()) - this.startAt;
  }

  override update(): void {
    if (this.mode !== 'playing' || this.pausedAt !== null) return;
    const t = this.now();
    this.handle(advance(this.s, t));
    this.updateHud(Math.min(t, this.s.rules.durationMs));
  }

  /** Highlights the column a drop would land in: mouse hover, or a finger while it is down. */
  private showLane(p: Phaser.Input.Pointer): void {
    const col =
      this.mode === 'playing' &&
      this.pausedAt === null &&
      (!p.wasTouch || p.isDown) &&
      p.worldY >= this.L.boardTop - 50 &&
      p.worldY <= this.boardBottom + 30
        ? this.colAt(p.worldX)
        : null;
    this.laneHover.setVisible(col !== null);
    if (col !== null) this.laneHover.setX(this.cellX(col));
  }

  private onPointer(x: number, y: number): void {
    if (this.mode !== 'playing' || this.s.over || this.pausedAt !== null) return;
    if (y < this.L.boardTop - 50 || y > this.boardBottom + 30) return;
    const col = this.colAt(x);
    if (col === null) return;
    this.colFlash.setX(this.cellX(col)).setFillStyle(PALETTE.gold, 0.22);
    this.tweens.add({ targets: this.colFlash, fillAlpha: 0, duration: 180 });
    this.handle(applyInput(this.s, col, this.now()));
  }

  private finishRun(): void {
    if (this.mode !== 'playing') return;
    this.mode = 'ended';
    this.setHintVisible(false);
    this.laneHover.setVisible(false);
    const ghostScore = this.today.ghost.final.score;
    const ko = this.s.endReason === 'KO';
    const win = !ko && this.s.score > ghostScore;
    sfx.fanfare(win);
    const result: RunResult = {
      score: this.s.score,
      maxChain: this.maxChain,
      stonesBlocked: this.stonesBlocked,
      dangerHit: this.dangerHit,
      bestCombo: this.bestCombo,
      ghostScore,
      ghostName: this.today.ghostName,
      win,
      ko,
      koT: this.ko?.t ?? null,
      koCol: this.ko?.col ?? null,
      firstLeadT: this.firstLeadT,
      leadFromT: this.leadFromT,
      leadMs: this.leadMs,
      timeline: getTimeline(this.s),
    };
    this.game.events.emit(RUN_END, result);
    const size = this.pendingSize;
    if (this.relayoutPending && size) {
      this.relayoutPending = false;
      this.pendingSize = null;
      this.relayout(size.width, size.height);
    }
  }

  // ---------------------------------------------------------------- event replay

  private handle(evs: GameEvent[]): void {
    let sync = false;
    let dropT = -1;
    for (const e of evs) {
      switch (e.type) {
        case 'drop':
          this.onDrop(e);
          dropT = e.t;
          break;
        case 'buffered':
          sfx.drop();
          break;
        case 'reject':
          if (e.reason === 'full') this.onRejectFull(e.col);
          break;
        case 'pop':
          this.onPop(e, e.t === dropT);
          this.bestCombo = Math.max(this.bestCombo, comboMultHundredths(this.today.rules, e.comboStacks));
          if (e.comboStacks > this.popStacks) this.onComboUp(e.comboStacks);
          this.popStacks = e.comboStacks;
          break;
        case 'resolveEnd':
          this.maxChain = Math.max(this.maxChain, e.chain);
          if (e.chain >= 2) this.hintOn = false;
          sync = true;
          break;
        case 'rise':
          this.onRise(e);
          sync = true;
          break;
        case 'attackIncoming':
          // The first volley was already announced early by updateHud.
          if (!(e.id === 0 && this.preWarned)) this.onAttackIncoming();
          break;
        case 'stonesBlocked':
          this.onStonesBlocked(e);
          break;
        case 'stonesLand':
          this.onStonesLand(e);
          sync = true;
          break;
        case 'ko':
          this.ko = { t: e.t, col: e.col };
          this.onKo();
          break;
        case 'end':
          this.onEnd(e);
          sync = true;
          break;
      }
    }
    if (sync) this.resync();
    // Same threshold as the danger glow (updateDanger): within two rows of the top.
    if (maxHeight(this.s.board) >= this.rows - 2) this.dangerHit = true;
  }

  private idx(c: number, r: number): number {
    return r * this.cols + c;
  }

  /** Spawns so far this scene; mixed into the tile variant so repeat spawn spots still vary. */
  private spawns = 0;

  private makeCell(v: number, x: number, y: number): Cell {
    const img = this.add
      .image(x, y, v === STONE ? STONE_KEY : gemKey(v, tileVariant(x, y + this.spawns++ * 37)))
      .setScale(this.sc)
      .setDepth(2);
    return { img, v };
  }

  private put(c: number, r: number, cell: Cell): void {
    const i = this.idx(c, r);
    this.grid[i]?.img.destroy();
    this.grid[i] = cell;
  }

  private take(c: number, r: number): Cell | null {
    const i = this.idx(c, r);
    const cell = this.grid[i] ?? null;
    this.grid[i] = null;
    return cell;
  }

  /** Retargets a sprite to a cell, cancelling any in-flight movement. */
  private moveTo(img: Phaser.GameObjects.Image, c: number, r: number, delay: number, duration: number, ease: string) {
    this.tweens.killTweensOf(img);
    this.flying.delete(img);
    img.setScale(this.sc).setAlpha(1);
    this.tweens.add({ targets: img, x: this.cellX(c), y: this.cellY(r), delay, duration, ease });
  }

  private onDrop(e: Ev<'drop'>): void {
    const cell = this.makeCell(e.color, this.cellX(e.col), this.L.boardTop - this.L.cell / 2);
    cell.img.setAlpha(0.6);
    this.put(e.col, e.row, cell);
    this.tweens.add({ targets: cell.img, y: this.cellY(e.row), alpha: 1, duration: DROP_MS, ease: 'Quad.easeIn' });
    sfx.drop();
    if (this.hintOn) {
      // Off-hint taps keep the hint up (for a few drops) instead of hiding it silently.
      this.hintDrops++;
      if (e.col === this.s.opening.hintMoves[this.hintStep]) this.hintStep++;
      if (this.hintStep >= this.s.opening.hintMoves.length || this.hintDrops >= HINT_MAX_DROPS) this.hintOn = false;
    }
  }

  private onRejectFull(col: number): void {
    sfx.reject();
    this.colFlash.setX(this.cellX(col)).setFillStyle(PALETTE.danger, 0.4);
    this.tweens.add({ targets: this.colFlash, fillAlpha: 0, duration: 260 });
  }

  private onPop(e: Ev<'pop'>, afterDrop: boolean): void {
    const delay = afterDrop ? DROP_MS : 0;
    let sx = 0;
    let sy = 0;
    for (const p of e.cells) {
      const cell = this.take(p.c, p.r);
      sx += this.cellX(p.c);
      sy += this.cellY(p.r);
      if (cell) this.burst(cell.img, delay, crestCss(p.color), false, e.step);
    }
    for (const p of e.stones) {
      const cell = this.take(p.c, p.r);
      if (cell) this.burst(cell.img, delay, '#9a938a', true);
    }
    for (const f of e.falls) {
      const cell = this.take(f.c, f.fromR);
      if (!cell) continue;
      this.put(f.c, f.toR, cell);
      this.moveTo(cell.img, f.c, f.toR, delay + FALL_DELAY_MS, FALL_MS, 'Quad.easeIn');
    }
    const n = Math.max(1, e.cells.length);
    const first = e.cells[0];
    if (first) this.ring(sx / n, sy / n, crestCss(first.color), delay, e.step);
    const late = inLastStand(this.s.rules, e.t);
    this.floater(sx / n, sy / n, `+${e.gained}`, 22 + Math.min(e.step, 5) * 3, late ? '#ffb347' : '#fff4dc', delay);
    if (!this.reduceMotion) {
      this.tweens.killTweensOf(this.scoreText);
      this.scoreText.setScale(1.18);
      this.tweens.add({ targets: this.scoreText, scale: 1, delay, duration: 220, ease: 'Back.easeOut' });
    }
    if (e.step >= 2) this.chainBanner(e.step);
    if (e.step >= 2) this.shake(90 + 30 * e.step, 0.003 + 0.0025 * Math.min(e.step, 6));
    if (e.step >= 3) sfx.thump(e.step);
    if (e.step >= 4 && !this.reduceMotion) this.cameras.main.flash(90, 255, 224, 138);
    if (this.tipOn) this.hideTip();
    if (!this.chainHudOn) {
      this.chainHudOn = true;
      this.tweens.add({ targets: this.chainHud, alpha: 1, duration: 400 });
    }
    sfx.pop(e.step);
  }

  /** Each new combo stack: a rising tone and its pip pops. */
  private onComboUp(n: number): void {
    sfx.comboUp(n);
    const pip = this.comboPips[n - 1];
    if (!pip || this.reduceMotion) return;
    this.tweens.killTweensOf(pip);
    pip.setScale(1);
    this.tweens.add({ targets: pip, scale: 1.5, duration: 60, yoyo: true, ease: 'Quad.easeOut' });
  }

  private burst(img: Phaser.GameObjects.Image, delay: number, css: string, stone = false, step = 1): void {
    this.tweens.killTweensOf(img);
    this.flying.delete(img);
    img.setDepth(3);
    this.fx.add(img);
    // Punch up, then implode: reads as a "pop" rather than a fade.
    this.tweens.chain({
      targets: img,
      tweens: [
        { scale: this.sc * 1.22, delay, duration: 60, ease: 'Quad.easeOut' },
        // Pops off the wall toward you: swells, tilts and fades as it leaves.
        {
          scale: this.sc * 1.6,
          alpha: { value: 0, ease: 'Quad.easeOut' },
          angle: (Math.random() - 0.5) * 24,
          y: img.y - this.L.cell * 0.12,
          duration: BURST_MS + 40,
          ease: 'Quad.easeIn',
        },
      ],
      onComplete: () => img.destroy(),
    });
    const tint = Phaser.Display.Color.HexStringToColor(css).color;
    const count = stone ? 4 : 6 + 2 * Math.min(step, 5);
    const reach = this.L.cell * 0.75;
    for (let i = 0; i < count; i++) {
      const a = (i / count) * Math.PI * 2 + Math.random() * 0.7;
      const d = reach * (0.6 + Math.random() * 0.5);
      const sp = this.add
        .image(img.x, img.y, stone ? SHARD_KEY : SPARK_KEY)
        .setTint(tint)
        .setDepth(4)
        .setScale(stone ? 1.1 : 1.4)
        .setAlpha(0);
      this.fx.add(sp);
      this.tweens.add({
        targets: sp,
        x: img.x + Math.cos(a) * d,
        y: img.y + Math.sin(a) * d + (stone ? 18 : 0),
        alpha: { from: 1, to: 0 },
        scale: stone ? 0.8 : 0.4,
        angle: stone ? 200 : 0,
        delay: delay + 40,
        duration: 340,
        ease: 'Cubic.easeOut',
        onComplete: () => sp.destroy(),
      });
    }
  }

  /** Expanding shockwave at a popped group's centre; bigger for deeper chain steps. */
  private ring(x: number, y: number, css: string, delay: number, step: number): void {
    const color = Phaser.Display.Color.HexStringToColor(css).color;
    const r = this.add
      .circle(x, y, this.L.cell * 0.45)
      .setStrokeStyle(5, color, 1)
      .setDepth(4)
      .setScale(0.5)
      .setAlpha(0);
    this.fx.add(r);
    this.tweens.add({
      targets: r,
      scale: 1.6 + Math.min(step, 5) * 0.25,
      alpha: { from: 0.9, to: 0 },
      delay: delay + 30,
      duration: 300,
      ease: 'Cubic.easeOut',
      onComplete: () => r.destroy(),
    });
  }

  private floater(x: number, y: number, s: string, size: number, color: string, delay = 0): void {
    const t = txt(this, x, y, s, size, color, { fontStyle: 'bold', stroke: '#3a2a1a', strokeThickness: 5 })
      .setOrigin(0.5)
      .setDepth(15)
      .setAlpha(0);
    this.fx.add(t);
    this.tweens.add({
      targets: t,
      y: y - 50,
      alpha: { from: 1, to: 0 },
      delay,
      duration: 800,
      ease: 'Cubic.easeOut',
      onComplete: () => t.destroy(),
    });
  }

  /** "N CHAIN!" pop: one at a time (a new step replaces the last), on a dark ribbon for contrast. */
  private chainBanner(step: number): void {
    this.chainText?.destroy();
    const color = CHAIN_COLORS[Math.min(step, CHAIN_COLORS.length - 1)] ?? '#fff4dc';
    const size = Math.min(84, 46 + (step - 2) * 10);
    const x = this.L.boardX + (this.cols * this.L.cell) / 2;
    const y = this.L.boardTop + this.rows * this.L.cell * 0.36;
    // A battle cry on a cloth banner, not a floating arcade word.
    const word = txt(this, 0, 0, `${step} CHAIN!`, size, color, {
      fontStyle: 'bold',
      stroke: '#2a1c0e',
      strokeThickness: 9,
      shadow: { offsetX: 0, offsetY: 5, color: '#1a0f06', blur: 0, fill: true, stroke: true },
    }).setOrigin(0.5);
    const cloth = this.add
      .image(0, 2, BANNER_KEY)
      .setDisplaySize(Math.min(this.cols * this.L.cell - 8, word.width + 110), word.height * 1.2)
      .setTint(CRY_TINT);
    const t = this.add
      .container(x, y, [cloth, word])
      .setDepth(16)
      .setScale(this.reduceMotion ? 1 : 0.3)
      .setAngle(this.reduceMotion ? -3 : -5);
    this.chainText = t;
    this.fx.add(t);
    if (!this.reduceMotion) this.tweens.add({ targets: t, scale: 1, angle: -3, duration: 170, ease: 'Back.easeOut' });
    this.tweens.add({
      targets: t,
      alpha: 0,
      y: this.reduceMotion ? y : y - 26,
      scale: this.reduceMotion ? 1 : 0.92,
      delay: 460,
      duration: 220,
      ease: 'Quad.easeIn',
      onComplete: () => {
        if (this.chainText === t) this.chainText = null;
        t.destroy();
      },
    });
    if (this.reduceMotion) return;
    // Gold flare behind the text.
    const flare = this.add.circle(x, y, size * 0.9, PALETTE.gold, 0.35).setDepth(15).setScale(0.4);
    this.fx.add(flare);
    this.tweens.add({
      targets: flare,
      scale: 1.6,
      alpha: 0,
      duration: 320,
      ease: 'Cubic.easeOut',
      onComplete: () => flare.destroy(),
    });
  }

  private onRise(e: Ev<'rise'>): void {
    for (let r = this.rows - 1; r >= 0; r--) {
      for (let c = 0; c < this.cols; c++) {
        const cell = this.take(c, r);
        if (!cell) continue;
        if (r + 1 >= this.rows) {
          cell.img.destroy();
          continue;
        }
        this.put(c, r + 1, cell);
        this.moveTo(cell.img, c, r + 1, 0, RISE_MS, 'Cubic.easeOut');
      }
    }
    e.row.forEach((v, c) => {
      const cell = this.makeCell(v, this.cellX(c), this.cellY(0));
      cell.img.setScale(this.sc, 0).setAlpha(0.4);
      this.put(c, 0, cell);
      this.tweens.add({ targets: cell.img, scaleY: this.sc, alpha: 1, duration: RISE_MS, ease: 'Cubic.easeOut' });
    });
    this.shake(140, 0.0015);
    sfx.rise();
  }

  private onAttackIncoming(): void {
    sfx.incoming();
    // The volley is announced from the rival's camp: boulders rise from the pile to the banner.
    const from = this.camp.pile[0] ?? this.camp.release;
    for (let i = 0; i < 3; i++) {
      const b = this.add.image(from.x, from.y, STONE_KEY).setScale(0.25).setDepth(18).setAlpha(0);
      this.fx.add(b);
      const tx = this.L.band.x0 + BAND_IN + 12 + i * 30;
      this.tweens.add({ targets: b, x: tx, alpha: 1, duration: 520, delay: i * 70, ease: 'Sine.easeInOut' });
      this.tweens.add({
        targets: b,
        y: { from: from.y, to: this.L.bandY },
        angle: 360,
        duration: 520,
        delay: i * 70,
        ease: 'Quad.easeOut',
        onComplete: () => b.destroy(),
      });
    }
    if (readStore(TIP_KEY) !== '1') {
      writeStore(TIP_KEY, '1');
      this.tipOn = true;
      this.tweens.killTweensOf(this.tip);
      this.tip.setVisible(true).setAlpha(1);
    }
  }

  /** Hides the smash tip (first pop after it appeared, the volley landing, or a new run). */
  private hideTip(): void {
    this.tipOn = false;
    this.tweens.killTweensOf(this.tip);
    this.tip.setVisible(false);
  }

  private onStonesBlocked(e: Ev<'stonesBlocked'>): void {
    this.stonesBlocked += e.count;
    sfx.smash();
    for (let i = 0; i < Math.min(e.count, 8); i++) {
      const sh = this.add
        .image(this.L.band.x0 + BAND_IN + 12 + i * 30, this.L.bandY, SHARD_KEY)
        .setDepth(18)
        .setScale(1.4);
      this.fx.add(sh);
      // Smashed boulders fly back at the rival's engine.
      this.tweens.add({
        targets: sh,
        x: this.camp.ex,
        y: this.camp.pivot.y,
        angle: 540,
        alpha: { from: 1, to: 0 },
        duration: 480,
        delay: i * 40,
        ease: 'Cubic.easeIn',
        onComplete: () => sh.destroy(),
      });
    }
    this.floater((this.L.band.x0 + this.L.band.x1) / 2, this.L.bandY + 34, `SMASHED ×${e.count}`, 20, '#ffe08a');
  }

  private onStonesLand(e: Ev<'stonesLand'>): void {
    // The trebuchet lets fly: each boulder arcs from the sling onto its marked column.
    this.fireEngine();
    const lead = this.reduceMotion ? 0 : ARM_RELEASE_MS;
    const { x: sx, y: sy } = this.camp.release;
    e.cells.forEach((p, i) => {
      const cell = this.makeCell(STONE, sx, sy);
      // It starts small (far off, by the engine) and grows as it comes at the wall.
      const img = cell.img.setAlpha(0).setScale(this.sc * BOULDER_FAR);
      this.put(p.c, p.r, cell);
      this.flying.add(img);
      const tx = this.cellX(p.c);
      const ty = this.cellY(p.r);
      const peak = Math.max(this.L.cell * 1.2, (ty - sy) * 0.25);
      // Its shadow on the wall: wide, faint and offset while the boulder is far, gathering under it as it lands.
      const shadow = this.add.image(tx, ty, SHADOW_KEY).setDepth(1.7).setAlpha(0);
      this.fx.add(shadow);
      const sw = this.L.cell / 64;
      this.tweens.addCounter({
        from: 0,
        to: 1,
        delay: lead + i * 70,
        duration: BOULDER_FLIGHT_MS,
        ease: 'Linear',
        onStart: () => {
          img.setAlpha(1);
        },
        onUpdate: (tw) => {
          if (!this.flying.has(img)) {
            shadow.setVisible(false);
            return;
          }
          const u = tw.getValue() ?? 0;
          img.setPosition(sx + (tx - sx) * u, sy + (ty - sy) * u * u - peak * 4 * u * (1 - u));
          img.setAngle(u * 300);
          const off = (1 - u) * this.L.cell * 0.5;
          shadow
            .setPosition(tx + off * 0.6, ty + off)
            .setScale(sw * (1.5 - 0.6 * u), sw * (0.8 - 0.25 * u))
            .setAlpha(0.15 + 0.45 * u * u);
        },
        // A boulder retargeted mid-flight never reaches the landing callback below.
        onComplete: () => shadow.destroy(),
      });
      // Keeps the sprite "tweening" (so resync and the tremble leave it alone) until it lands.
      this.tweens.add({
        targets: img,
        scale: this.sc,
        delay: lead + i * 70,
        duration: BOULDER_FLIGHT_MS,
        ease: 'Quad.easeIn',
        onComplete: () => {
          shadow.destroy();
          if (!this.flying.has(img)) return;
          img.setPosition(tx, ty).setAngle(0);
          this.flying.delete(img);
          this.impact(img, tx, ty);
        },
      });
    });
    this.landShake?.remove();
    this.landShake = this.time.delayedCall(lead + BOULDER_FLIGHT_MS, () => this.shake(180, 0.006));
    if (this.tipOn) this.hideTip();
    sfx.stoneLand();
  }

  /** A boulder strikes the wall: a white flash, a squash into the stone (the dent) and a dust puff. */
  private impact(img: Phaser.GameObjects.Image, x: number, y: number): void {
    if (this.reduceMotion) return;
    const cell = this.L.cell;
    const flash = this.add.image(x, y, SPARK_KEY).setDepth(4).setScale(cell / 14).setAlpha(0.85);
    this.fx.add(flash);
    this.tweens.add({ targets: flash, alpha: 0, scale: cell / 9, duration: 160, ease: 'Quad.easeOut', onComplete: () => flash.destroy() });
    this.tweens.add({ targets: img, scaleX: this.sc * 1.1, scaleY: this.sc * 0.86, duration: 60, yoyo: true, ease: 'Quad.easeOut' });
    for (let i = 0; i < 5; i++) {
      const side = i % 2 ? 1 : -1;
      const d = this.add
        .image(x + side * cell * 0.2, y + cell * 0.3, SPARK_KEY)
        .setTint(0xb9aa8a)
        .setDepth(3.5)
        .setScale(1.6)
        .setAlpha(0.8);
      this.fx.add(d);
      this.tweens.add({
        targets: d,
        x: x + side * cell * (0.45 + 0.12 * i),
        y: y + cell * (0.15 - 0.1 * i),
        scale: 3.2 + 0.3 * i,
        alpha: 0,
        duration: 380 + 40 * i,
        ease: 'Cubic.easeOut',
        onComplete: () => d.destroy(),
      });
    }
  }

  private onKo(): void {
    if (!this.reduceMotion) this.cameras.main.flash(300, 179, 38, 30);
    this.shake(400, 0.01);
    this.banner('WALLS BREACHED', '#ff7a6e');
  }

  private onEnd(e: Ev<'end'>): void {
    this.setHintVisible(false);
    this.hideTip();
    if (e.reason === 'TIME') this.banner('TIME!', '#ffe08a');
    this.endTimer = this.time.delayedCall(e.reason === 'KO' ? 1300 : 1000, () => this.finishRun());
  }

  private banner(s: string, color: string, at: { x: number; y: number; size: number } = this.bannerAt(0.5)): void {
    const t = txt(this, at.x, at.y, s, at.size, color, {
      fontStyle: 'bold',
      stroke: '#2a1c0e',
      strokeThickness: 8,
    })
      .setOrigin(0.5)
      .setDepth(19)
      .setScale(this.reduceMotion ? 1 : 0.4);
    this.fx.add(t);
    if (!this.reduceMotion) this.tweens.add({ targets: t, scale: 1, duration: 220, ease: 'Back.easeOut' });
    this.tweens.add({ targets: t, alpha: 0, delay: 1200, duration: 300, onComplete: () => t.destroy() });
  }

  /** Board-centred banner spot at a fraction of the board height. */
  private bannerAt(frac: number): { x: number; y: number; size: number } {
    return { x: this.L.boardX + (this.cols * this.L.cell) / 2, y: this.L.boardTop + this.rows * this.L.cell * frac, size: 38 };
  }

  /**
   * "YOU LEAD!" / "<rival> LEADS". Sits below the chain banner's spot on the board; while a chain
   * banner is up it moves next to the tug-of-war bar instead, so the two never stack.
   */
  private leadCallout(you: boolean): void {
    const s = you ? 'YOU LEAD!' : `${shortName(this.today.ghostName)} LEADS`;
    const color = you ? '#ffe08a' : '#ff7a6e';
    this.banner(s, color, this.chainText ? { x: BAR_X0 + BAR_W / 2, y: this.L.tugY + 44, size: 26 } : this.bannerAt(0.64));
    if (you) sfx.leadUp();
    else sfx.leadDown();
    if (this.reduceMotion) return;
    this.tweens.killTweensOf(this.tugKnob);
    this.tugKnob.setScale(KNOB_SCALE);
    this.tweens.add({ targets: this.tugKnob, scale: KNOB_SCALE * 1.4, duration: 100, yoyo: true, ease: 'Quad.easeOut' });
  }

  /** Tracks who leads; calls out each change of leader (debounced) and a close race late on. */
  private updateLead(t: number): void {
    const s = this.s;
    const diff = s.score - this.ghostScore;
    const lead = Math.sign(diff);
    const active = this.mode === 'playing' && !s.over;
    if (!active) {
      this.neckText.setVisible(false);
      this.tugBorder.setFillStyle(PALETTE.ink);
      return;
    }
    if (lead > 0) {
      this.firstLeadT ??= t;
      this.leadFromT ??= t;
      this.leadMs += Math.max(0, t - this.leadT);
    } else this.leadFromT = null;
    this.leadT = t;
    const cp = CHECKPOINTS[this.checkpointIdx];
    if (cp !== undefined && t >= cp) {
      this.checkpointIdx++;
      if (s.score > 0 || this.ghostScore > 0) this.checkpoint(diff);
    }
    if (lead !== 0 && lead !== this.leadShown && t - this.leadCalloutT >= LEAD_DEBOUNCE_MS) {
      // The rival scoring first from 0-0 is not a lead change: only overtakes are called out.
      if (lead > 0 || this.leadShown !== 0) {
        this.leadCalloutT = t;
        this.leadCallout(lead > 0);
      }
      this.leadShown = lead;
    }
    const top = Math.max(s.score, this.ghostScore);
    // The checkpoint gap uses the same spot above the bar, so the close-race tag waits for it.
    const neck = t > NECK_T && top > 0 && Math.abs(diff) < NECK_FRAC * top && this.checkpointText === null;
    this.neckText.setVisible(neck);
    // Border throbs red at about 6 Hz (steady red with reduced motion).
    const pulse = this.reduceMotion ? 1 : 0.5 + 0.5 * Math.sin((performance.now() / 1000) * Math.PI * 2 * 6);
    if (neck) this.tugBorder.setFillStyle(PALETTE.danger, 0.4 + 0.6 * pulse);
    else this.tugBorder.setFillStyle(PALETTE.ink);
  }

  /**
   * Checkpoint gap ("+120 vs Old Garran", blue ahead / red behind) just above the tug-of-war bar,
   * clear of the board's chain banners and lead callouts.
   */
  private checkpoint(diff: number): void {
    const gap = diff > 0 ? `+${diff}` : diff < 0 ? `-${-diff}` : 'Level';
    const s = `${gap} ${diff === 0 ? 'with' : 'vs'} ${shortName(this.today.ghostName)}`;
    const color = diff > 0 ? '#173a7a' : diff < 0 ? '#b3261e' : '#3a2a1a';
    this.checkpointText?.destroy();
    const t = txt(this, BAR_X0 + BAR_W / 2, this.L.tugY - 16, s, 20, color, {
      fontStyle: 'bold',
      backgroundColor: '#efe0bd',
      padding: { x: 8, y: 1 },
    })
      .setOrigin(0.5, 1)
      .setDepth(15)
      .setAlpha(0);
    this.checkpointText = t;
    this.fx.add(t);
    this.tweens.add({ targets: t, alpha: 1, duration: 150 });
    this.tweens.add({
      targets: t,
      alpha: 0,
      delay: 1800,
      duration: 300,
      onComplete: () => {
        if (this.checkpointText === t) this.checkpointText = null;
        t.destroy();
      },
    });
  }

  /** Final-seconds multiplier window (r3 rules): banner on entry, heartbeat each second, red frame. */
  private updateLastStand(t: number): void {
    const s = this.s;
    const on = this.mode === 'playing' && !s.over && inLastStand(s.rules, t);
    this.vignette.setVisible(on);
    if (!on) return;
    const pulse = this.reduceMotion ? 0.5 : 0.5 + 0.5 * Math.sin(performance.now() / 160);
    this.vignette.setStrokeStyle(28, PALETTE.danger, 0.25 + 0.4 * pulse);
    const sec = Math.floor(t / 1000);
    if (sec === this.lastBeat) return;
    if (this.lastBeat < 0) {
      const mult = ((s.rules.lastStandMultHundredths ?? 100) / 100).toFixed(1);
      this.banner(`LAST STAND ×${mult}`, '#ff7a6e');
    }
    this.lastBeat = sec;
    sfx.heartbeat();
  }

  /** A rival chain, shown as it happens inside the top right of the board (clear of the HUD labels). */
  private ghostChain(chain: number, gain: number): void {
    this.fireEngine();
    const x = this.L.boardX + this.cols * this.L.cell - 8;
    const y = this.L.boardTop + 8;
    // On a dark tag so it reads over the crests; grows a little with the chain.
    const t = txt(this, x, y, `${shortName(this.today.ghostName)} ${chain} CHAIN +${gain}`, Math.min(24, 14 + 2 * chain), '#ff9a8e', {
      fontStyle: 'bold',
      backgroundColor: '#3a2a1a',
      padding: { x: 8, y: 3 },
    })
      .setOrigin(1, 0)
      .setDepth(15);
    this.fx.add(t);
    if (!this.reduceMotion) this.tweens.add({ targets: t, y: y + 12, duration: 1200, ease: 'Cubic.easeOut' });
    this.tweens.add({ targets: t, alpha: 0, delay: 800, duration: 400, onComplete: () => t.destroy() });
    if (chain < 3 || this.reduceMotion) return;
    this.tweens.addCounter({
      from: 0,
      to: -6,
      duration: 120,
      yoyo: true,
      onUpdate: (tw) => {
        this.knobJolt = tw.getValue() ?? 0;
      },
      onComplete: () => {
        this.knobJolt = 0;
      },
    });
  }

  /** Safety net: make `grid` match s.board exactly (recreating any mismatched sprite). */
  private resync(): void {
    const b = this.s.board;
    for (let r = 0; r < this.rows; r++) {
      for (let c = 0; c < this.cols; c++) {
        const i = this.idx(c, r);
        const v = b.cells[i] ?? EMPTY;
        const cur = this.grid[i] ?? null;
        if (v === EMPTY) {
          if (cur) {
            cur.img.destroy();
            this.grid[i] = null;
          }
        } else if (!cur || cur.v !== v) {
          this.put(c, r, this.makeCell(v, this.cellX(c), this.cellY(r)));
        } else if (!this.tweens.isTweening(cur.img)) {
          cur.img.setPosition(this.cellX(c), this.cellY(r)).setScale(this.sc).setAlpha(1);
        }
      }
    }
  }

  // ---------------------------------------------------------------- HUD

  /** Warns before a KO: columns within two rows of the top glow, crack and tremble. */
  private updateDanger(): void {
    const now = performance.now();
    const active = this.mode === 'playing' && !this.s.over;
    for (let c = 0; c < this.cols; c++) {
      const h = columnHeight(this.s.board, c);
      const level = !active ? 0 : h >= this.rows ? 2 : h >= this.rows - 2 ? 1 : 0;
      const prev = this.dangerLevel[c] ?? 0;
      this.dangerLevel[c] = level;
      const glow = this.dangerGlows[c];
      const crack = this.dangerCracks[c];
      if (!glow || !crack) continue;
      glow.setVisible(level > 0);
      crack.setVisible(level > 0);
      if (level > 0) {
        const pulse = 0.5 + 0.5 * Math.sin(now / (level === 2 ? 90 : 140));
        glow.setAlpha((level === 2 ? 0.4 : 0.2) + 0.2 * pulse);
        crack.setAlpha(0.75 + 0.25 * pulse);
        if (prev < level) this.shake(110, 0.0025 * level);
      }
      // Tremble the top two crests of the column (only when nothing is animating them).
      for (let r = Math.max(0, h - 2); r < h; r++) {
        const img = this.grid[this.idx(c, r)]?.img;
        if (!img || this.tweens.isTweening(img)) continue;
        const dx = level > 0 && !this.reduceMotion ? Math.sin(now / 26 + c * 1.7 + r) * (level === 2 ? 1.8 : 1.1) : 0;
        img.setX(this.cellX(c) + dx);
      }
    }
  }

  private setHintVisible(on: boolean): void {
    this.hintGlow.setVisible(on);
    this.hintArrow.setVisible(on);
  }

  private updateHud(t: number): void {
    const s = this.s;
    const rules = s.rules;
    // Once the run is over (KO or time), the clock freezes at the end instead of ticking on.
    const remain = Math.max(0, rules.durationMs - Math.min(t, s.endT ?? t)) / 1000;
    this.timerText.setText(remain.toFixed(1)).setColor(remain < 10 ? '#b3261e' : '#3a2a1a');
    this.scoreText.setText(String(s.score));

    // Ghost score at the same game time.
    const gev = this.today.ghost.events;
    while (this.ghostIdx < gev.length && (gev[this.ghostIdx]?.t ?? Infinity) <= t) {
      const ge = gev[this.ghostIdx];
      if (ge) {
        const gain = ge.scoreAfter - this.ghostScore;
        this.ghostScore = ge.scoreAfter;
        if (ge.chain >= 2 && this.mode === 'playing') this.ghostChain(ge.chain, gain);
      }
      this.ghostIdx++;
    }
    const total = s.score + this.ghostScore;
    const target = total === 0 ? 0.5 : s.score / total;
    this.tugRatio += (target - this.tugRatio) * 0.12;
    this.tugYou.width = BAR_W * this.tugRatio;
    this.tugKnob.setX(BAR_X0 + BAR_W * this.tugRatio + this.knobJolt);
    this.youScoreText.setText(String(s.score));
    this.ghostScoreText.setText(`${this.today.ghostName} ${this.ghostScore}`);
    this.updateLead(t);
    this.updateLastStand(t);

    // Incoming stones.
    const live = s.pending.filter((a) => a.remaining > 0);
    // First volley of a run: telegraph it one countdown before it is due, so a newcomer gets the
    // tip and the band well before the boulders land (display only; the engine is unchanged).
    const first = s.nextAttack === 0 ? s.attacks[0] : undefined;
    if (first && this.mode === 'playing' && t >= first.arriveT - rules.attackCountdownMs) {
      if (!this.preWarned) {
        this.preWarned = true;
        this.onAttackIncoming();
      }
      live.unshift(first);
    }
    const pending = live.reduce((n, a) => n + a.remaining, 0);
    const oldest = live[0];
    // Banner, pile and landing marks go as soon as the run ends (KO), not when the result card shows.
    const active = this.mode === 'playing' && !s.over;
    if (pending > 0 && oldest && active) {
      this.band.setVisible(true);
      // Before arrival pops don't count yet (engine: only inputs at/after arriveT block), so the
      // pre-warning counts down to the volley; after it, "Pop now" counts down to impact.
      const early = t < oldest.arriveT;
      const left = Math.max(0, (early ? oldest.arriveT : oldest.deadline) - t);
      const secs = `${(left / 1000).toFixed(1)}s`;
      this.bandText.setText(early ? `Volley in ${secs}` : left > 0 ? `Pop now! ${secs}` : 'Pop now!');
      // Pre-warning names the rival chain behind it when it fits beside the boulder icons.
      const src = early ? this.volleyChains[oldest.id] : null;
      if (src) {
        const plain = this.bandText.text;
        this.bandText.setText(`${shortName(this.today.ghostName)}'s ${src}-chain: volley in ${secs}`);
        const room = this.L.band.x1 - BAND_IN - (this.L.band.x0 + BAND_IN + Math.min(pending, 8) * 30);
        if (this.bandText.width > room) this.bandText.setText(plain);
      }
      this.bandBar.width = (this.L.band.x1 - this.L.band.x0 - 2 * BAND_IN) * Math.min(1, left / rules.attackCountdownMs);
      this.bandIcons.forEach((img, i) => img.setVisible(i < pending));
      this.bandBg.setAlpha(0.85 + 0.15 * Math.sin(t / 90));
    } else {
      this.band.setVisible(false);
    }
    this.updateSiege(active ? pending : 0, oldest && active ? oldest : null);

    // Queue.
    this.queueImgs.forEach((img, i) => img.setTexture(gemKey(s.queue[i] ?? 0)));

    // Combo: live while resolving or within the window after the last resolution.
    const sinceEnd = s.lastResolveEnd === null ? Infinity : t - s.lastResolveEnd;
    const windowLeft = s.res ? rules.comboWindowMs : Math.max(0, rules.comboWindowMs - sinceEnd);
    const stacks = windowLeft > 0 ? s.comboStacks : 0;
    this.comboText
      .setText(`×${(comboMultHundredths(rules, stacks) / 100).toFixed(2)}`)
      .setColor(stacks > 0 ? COMBO_HOT : COMBO_IDLE)
      .setFontSize(20 + stacks * 3);
    this.comboPips.forEach((p, i) => p.setFillStyle(i < stacks ? PALETTE.gold : PALETTE.wall, i < stacks ? 1 : 0.35));
    this.comboBar.width = s.lastResolveEnd === null ? 0 : this.L.bar.w * (windowLeft / rules.comboWindowMs);
    this.bestText.setText(this.maxChain > 0 ? String(this.maxChain) : '–');

    this.drawWall();
    this.updateDanger();
    this.updateRise(t);

    // Onboarding hint.
    const hintCol = this.s.opening.hintMoves[this.hintStep];
    const showHint = this.hintOn && hintCol !== undefined && !s.over;
    this.setHintVisible(showHint);
    if (showHint) {
      const x = this.cellX(hintCol);
      const pulse = 0.5 + 0.5 * Math.sin(performance.now() / 160);
      this.hintGlow.setX(x).setFillStyle(PALETTE.gold, 0.2 + 0.22 * pulse);
      this.hintArrow.setPosition(x, this.L.boardTop - 14 + pulse * 3);
    }
  }

  /**
   * Rival camp state: its name and score, a boulder in the pile per pending stone (each new one
   * drops in), and a landing mark on every cell the oldest volley will hit.
   */
  private updateSiege(pending: number, oldest: Attack | null): void {
    const label = `${shortName(this.today.ghostName)}\n${this.ghostScore}`;
    if (label !== this.campTextShown) {
      this.campTextShown = label;
      this.campText.setText(label);
    }
    const n = Math.min(pending, this.pileImgs.length);
    this.pileImgs.forEach((img, i) => {
      const on = i < n;
      if (on && i >= this.pileShown && !this.reduceMotion) {
        const y = this.camp.pile[i]?.y ?? img.y;
        this.tweens.killTweensOf(img);
        this.tweens.add({
          targets: img,
          y: { from: y - this.L.cell, to: y },
          duration: 260,
          delay: (i - this.pileShown) * 50,
          ease: 'Bounce.easeOut',
        });
      }
      img.setVisible(on);
    });
    this.pileShown = n;
    const marks: { c: number; r: number }[] = [];
    if (oldest) {
      const stacked = new Array<number>(this.cols).fill(0);
      for (const c of oldest.cols.slice(0, oldest.remaining)) {
        const k = stacked[c] ?? 0;
        stacked[c] = k + 1;
        marks.push({ c, r: Math.min(this.rows - 1, columnHeight(this.s.board, c) + k) });
      }
    }
    const pulse = 0.65 + 0.35 * Math.sin(performance.now() / 120);
    this.targetImgs.forEach((img, i) => {
      const m = marks[i];
      img.setVisible(m !== undefined);
      if (m) img.setPosition(this.cellX(m.c), this.cellY(m.r)).setAlpha(this.reduceMotion ? 0.9 : pulse);
    });
  }

  /** Fills the wall-foot bar toward the next rise; the bottom row lifts slightly just before it. */
  private updateRise(t: number): void {
    const s = this.s;
    const active = this.mode === 'playing' && !s.over;
    const left = s.nextRiseT - t;
    const frac = Phaser.Math.Clamp(1 - left / s.rules.riseIntervalMs, 0, 1);
    const warn = active && left <= RISE_WARN_MS;
    this.riseBar.setVisible(active).setFillStyle(warn ? PALETTE.danger : PALETTE.gold, 0.85);
    this.riseBar.width = this.cols * this.L.cell * frac;
    const lift = warn && !this.reduceMotion ? 2 + 1.5 * Math.sin(performance.now() / 45) : 0;
    for (let c = 0; c < this.cols; c++) {
      const img = this.grid[this.idx(c, 0)]?.img;
      if (img && !this.tweens.isTweening(img)) img.setY(this.cellY(0) - lift);
    }
  }
}
