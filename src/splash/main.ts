/**
 * Draws the graph of the start banner (`splash.html`). The history grows to the right for as long as the banner is in
 * view. Two more histories, small and dim, lie behind it: a project has more than one repository.
 */
import { type Branch, createHistory, seeded } from "./history";

const TILE = "#191a1c"; // the tile of the app icon, and the background of the page
const TRUNK = "#4a86ff"; // the accent of the app icon
const COLOURS = ["#2fe08a", "#ffb52e", "#22d8ee", "#ff8a33", "#d65cff", "#ff5f7a"]; // --dg-lane-* of the dark theme

interface Layer {
  branches: Branch[];
  colours: string[];
  /** Width of the window, in columns. */
  across: number;
  /** Place of the trunk and height of a lane, as a share of the window height. A negative height goes down. */
  trunk: number;
  lane: number;
  alpha: number;
  /** Speed compared with the history in front. */
  speed: number;
}

/** Enough columns for the longest start (15 s, `LIMIT` in splash.rs). */
const COLUMNS = 48;
/** The history stops here, as a share of the window width: the place of the newest commit. */
const FRONT = 0.96;
/** The first part of the growth, which fills the window, and then the steady speed, in columns per second. */
const FILL_SECONDS = 1.5;
const COLUMNS_PER_SECOND = 1.1;

const random = seeded((Math.random() * 2 ** 32) >>> 0);
/** One colour for each branch: never the one of the branch that it starts from, or of the one before it. */
function coloursOf(branches: Branch[]): string[] {
  const colours: string[] = [];
  branches.forEach((b, i) => {
    const parent = branches.findIndex((p) => p.lane === b.from && p.start <= b.start && p.end >= b.end);
    const free = COLOURS.filter((c) => c !== colours[parent] && c !== colours[i - 1]);
    colours.push(b.from === null ? TRUNK : free[Math.floor(random() * free.length)]);
  });
  return colours;
}
function layer(lanes: number, rest: Omit<Layer, "branches" | "colours">): Layer {
  const branches = createHistory({ columns: COLUMNS, lanes, random });
  return { branches, colours: coloursOf(branches), ...rest };
}
const LAYERS: Layer[] = [
  layer(5, { across: 25, trunk: 0.93, lane: 0.075, alpha: 0.2, speed: 0.5 }),
  layer(4, { across: 20, trunk: 0.76, lane: 0.095, alpha: 0.32, speed: 0.7 }),
  layer(5, { across: 15.5, trunk: 0.52, lane: 0.11, alpha: 1, speed: 1 }),
];

const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
const canvas = document.getElementById("graph") as HTMLCanvasElement;
const ctx = canvas.getContext("2d")!;

const easeOut = (t: number): number => 1 - (1 - Math.min(1, t)) ** 3;
/** Goes a little over 1 and comes back: a commit "lands" on its line. */
const pop = (t: number): number => {
  const u = Math.min(1, Math.max(0, t)) - 1;
  return Math.max(0, 1 + 2.7 * u ** 3 + 1.7 * u ** 2); // the rounding of floats can give less than 0
};

function drawLayer(l: Layer, seconds: number, width: number, height: number): void {
  const column = width / l.across;
  const visible = l.across * FRONT;
  const front = Math.min(COLUMNS - 1, easeOut(seconds / FILL_SECONDS) * visible + Math.max(0, seconds - FILL_SECONDS / 2) * COLUMNS_PER_SECOND * l.speed);
  const camera = Math.max(0, front - visible);
  const x = (c: number): number => (c - camera - 0.5) * column;
  const y = (lane: number): number => (l.trunk - lane * l.lane) * height;
  const stroke = l.lane * height * 0.2;
  // A line comes out of nothing: it has no hard edge at its newest place.
  const growing = (colour: string): CanvasGradient => {
    const gradient = ctx.createLinearGradient(x(front - 1.6), 0, x(front), 0);
    gradient.addColorStop(0, colour);
    gradient.addColorStop(1, `${colour}00`);
    return gradient;
  };
  const inView = (b: Branch): boolean => x(b.end) > -column && b.start <= front;

  ctx.globalAlpha = l.alpha;
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, Math.max(0, x(front)), height);
  ctx.clip();
  ctx.lineWidth = stroke;
  ctx.lineJoin = "round";
  // The trunk is the last one, on top of the places where branches leave it.
  for (let i = l.branches.length - 1; i >= 0; i--) {
    const b = l.branches[i];
    if (!inView(b)) continue;
    ctx.strokeStyle = growing(l.colours[i]);
    ctx.beginPath();
    if (b.from === null) {
      ctx.moveTo(Math.min(0, x(0)), y(b.lane));
      ctx.lineTo(x(b.end), y(b.lane));
    } else {
      const curve = (from: number, laneFrom: number, laneTo: number): void =>
        ctx.bezierCurveTo(x(from + 0.55), y(laneFrom), x(from + 0.45), y(laneTo), x(from + 1), y(laneTo));
      ctx.moveTo(x(b.start), y(b.from));
      curve(b.start, b.from, b.lane);
      ctx.lineTo(x(b.merged ? b.end - 1 : b.end), y(b.lane));
      if (b.merged) curve(b.end - 1, b.lane, b.from);
    }
    ctx.stroke();
  }
  ctx.restore();

  ctx.lineWidth = stroke * 0.45;
  ctx.strokeStyle = TILE;
  ctx.globalAlpha = 1;
  l.branches.forEach((b, i) => {
    if (!inView(b)) return;
    for (const c of b.commits) {
      const size = pop((front - c) / 0.7);
      if (c > front || x(c) < -column) continue;
      ctx.beginPath();
      ctx.arc(x(c), y(b.lane), stroke * 1.15 * size, 0, Math.PI * 2);
      // First the tile colour, so that a dim commit does not show the line below it.
      ctx.globalAlpha = 1;
      ctx.fillStyle = TILE;
      ctx.fill();
      ctx.stroke();
      ctx.globalAlpha = l.alpha;
      ctx.fillStyle = l.colours[i];
      ctx.fill();
    }
  });
  ctx.globalAlpha = 1;
}

function draw(seconds: number): void {
  // WebKit on Linux can report a smaller `devicePixelRatio` than the real one; 2 is then a good picture for the price.
  const ratio = Math.min(2, Math.max(1, devicePixelRatio));
  const width = Math.round(innerWidth * ratio);
  const height = Math.round(innerHeight * ratio);
  if (canvas.width !== width || canvas.height !== height) {
    canvas.width = width;
    canvas.height = height;
  }
  ctx.clearRect(0, 0, width, height);
  const [far, near, main] = LAYERS;
  drawLayer(far, seconds, width, height);
  drawLayer(near, seconds, width, height);
  // The name has a calm background: the histories behind it come out of the dark to its right.
  const shade = ctx.createLinearGradient(width * 0.5, 0, width * 0.85, 0);
  shade.addColorStop(0, TILE);
  shade.addColorStop(1, `${TILE}00`);
  ctx.fillStyle = shade;
  ctx.fillRect(0, 0, width, height);
  drawLayer(main, seconds, width, height);
}

if (still) {
  const picture = (): void => draw(FILL_SECONDS);
  picture();
  addEventListener("resize", picture);
} else {
  let start: number | undefined;
  const frame = (now: number): void => {
    start ??= now;
    draw((now - start) / 1000);
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}
