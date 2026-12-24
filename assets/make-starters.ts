/**
 * Draws the starter art: assets/maps/<id>.png (50 px a square) and assets/tokens/<id>.svg.
 * Every picture is original, built here as SVG text from a fixed seed, with no fonts. The maps
 * are rendered to PNG with sharp. maps/sample.png is older hand-made art and is not redrawn.
 * Run: node assets/make-starters.ts
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import { STARTER_MAPS, STARTER_TOKENS } from '../src/shared/starters.ts';

const S = 50;

type Point = readonly [number, number];
interface Random {
  (): number;
  between(a: number, b: number): number;
  pick(list: readonly string[]): string;
}

/** A small seeded generator, so every run draws the same picture. */
function seeded(seed: number): Random {
  let state = seed;
  const next = (): number => (state = (state * 48271) % 2147483647) / 2147483647;
  return Object.assign(next, {
    between: (a: number, b: number): number => a + next() * (b - a),
    pick: (list: readonly string[]): string => list[Math.floor(next() * list.length)] ?? '',
  });
}

// ---------------------------------------------------------------- SVG text

const n = (v: number): string => String(Math.round(v * 10) / 10);

function paint(fill: string, line?: string, width = 3, extra = ''): string {
  const stroke = line ? ` stroke="${line}" stroke-width="${n(width)}" stroke-linejoin="round" stroke-linecap="round"` : '';
  return `fill="${fill}"${stroke}${extra ? ` ${extra}` : ''}`;
}
const path = (d: string, fill: string, line?: string, width?: number, extra?: string): string =>
  `<path d="${d}" ${paint(fill, line, width, extra)}/>`;
const circle = (x: number, y: number, r: number, fill: string, line?: string, width?: number, extra?: string): string =>
  `<circle cx="${n(x)}" cy="${n(y)}" r="${n(r)}" ${paint(fill, line, width, extra)}/>`;
const ellipse = (x: number, y: number, rx: number, ry: number, fill: string, line?: string, width?: number, extra?: string): string =>
  `<ellipse cx="${n(x)}" cy="${n(y)}" rx="${n(rx)}" ry="${n(ry)}" ${paint(fill, line, width, extra)}/>`;
const rect = (x: number, y: number, w: number, h: number, fill: string, line?: string, width?: number, extra?: string): string =>
  `<rect x="${n(x)}" y="${n(y)}" width="${n(w)}" height="${n(h)}" ${paint(fill, line, width, extra)}/>`;
const poly = (points: readonly Point[], fill: string, line?: string, width?: number, extra?: string): string =>
  path(`M${points.map(([x, y]) => `${n(x)} ${n(y)}`).join('L')}Z`, fill, line, width, extra);
const turned = (x: number, y: number, degrees: number, body: string): string =>
  `<g transform="translate(${n(x)} ${n(y)}) rotate(${n(degrees)})">${body}</g>`;

/** A closed curve that passes smoothly near the points. */
function smooth(points: readonly Point[]): string {
  const at = (i: number): Point => points[i % points.length] ?? [0, 0];
  const mid = (i: number): string => `${n((at(i)[0] + at(i + 1)[0]) / 2)} ${n((at(i)[1] + at(i + 1)[1]) / 2)}`;
  let d = `M${mid(0)}`;
  for (let i = 1; i <= points.length; i++) d += `Q${n(at(i)[0])} ${n(at(i)[1])} ${mid(i)}`;
  return `${d}Z`;
}

/** An uneven round shape, for stones, leaves and puddles. */
function blob(r: Random, x: number, y: number, radius: number, rough = 0.2, sides = 9): string {
  const points: Point[] = [];
  for (let i = 0; i < sides; i++) {
    const a = (i / sides) * Math.PI * 2;
    const d = radius * (1 + r.between(-rough, rough));
    points.push([x + Math.cos(a) * d, y + Math.sin(a) * d]);
  }
  return smooth(points);
}

// ---------------------------------------------------------------- areas made of whole squares

/**
 * The outline of the squares where `inside` is true, as one path. The edge follows the grid lines,
 * with a little wobble and rounded corners, so a mini is clearly in or out.
 */
function outline(cols: number, rows: number, inside: (c: number, r: number) => boolean, seed: number, wobble = 0.16): string {
  // One extra ring of squares copies the border, so that outlines close outside the picture.
  const has = (c: number, r: number): boolean =>
    c >= -1 && r >= -1 && c <= cols && r <= rows &&
    inside(Math.min(Math.max(c, 0), cols - 1), Math.min(Math.max(r, 0), rows - 1));
  const edges = new Map<string, Point[]>();
  const add = (a: Point, b: Point): void => {
    const key = a.join();
    edges.set(key, [...(edges.get(key) ?? []), b]);
  };
  for (let r = -1; r <= rows; r++) {
    for (let c = -1; c <= cols; c++) {
      if (!has(c, r)) continue;
      if (!has(c, r - 1)) add([c, r], [c + 1, r]);
      if (!has(c + 1, r)) add([c + 1, r], [c + 1, r + 1]);
      if (!has(c, r + 1)) add([c + 1, r + 1], [c, r + 1]);
      if (!has(c - 1, r)) add([c, r + 1], [c, r]);
    }
  }
  const jitter = (x: number, y: number): Point => {
    const r = seeded(1 + seed + Math.round((x + 3) * 2) * 7919 + Math.round((y + 3) * 2) * 104729);
    r();
    r();
    return [(x + r.between(-wobble, wobble)) * S, (y + r.between(-wobble, wobble)) * S];
  };
  let d = '';
  for (const [key, ends] of edges) {
    while (ends.length > 0) {
      const points: Point[] = [];
      let from = key.split(',').map(Number) as [number, number];
      let to = ends.pop();
      while (to) {
        // One point per side of a square: the curve then cuts each corner a little.
        points.push(jitter((from[0] + to[0]) / 2, (from[1] + to[1]) / 2));
        const next: Point | undefined = edges.get(to.join())?.pop();
        from = [to[0], to[1]];
        to = next;
      }
      d += smooth(points);
    }
  }
  return d;
}

const inRows = (layout: readonly string[], marks: string) => (c: number, r: number): boolean =>
  marks.includes(layout[r]?.[c] ?? '?');

/**
 * A band with smooth, slightly uneven sides, such as a road or a stream. `edges(i)` gives where
 * its two sides are, in squares, at step `i` along it.
 */
function band(r: Random, length: number, across: boolean, edges: (i: number) => readonly [number, number]): string {
  const at = (i: number, side: 0 | 1): Point => {
    const along = (i < 0 ? -1 : i >= length ? length + 1 : i + 0.5) * S;
    const off = (edges(Math.min(Math.max(i, 0), length - 1))[side] + r.between(-0.13, 0.13)) * S;
    return across ? [along, off] : [off, along];
  };
  const points: Point[] = [];
  for (let i = -1; i <= length; i++) points.push(at(i, 0));
  for (let i = length; i >= -1; i--) points.push(at(i, 1));
  return smooth(points);
}

/** Water with a bank, a lighter middle and a few ripples. */
function water(r: Random, d: string, cells: readonly Point[]): string {
  let out = path(d, '#8fc7d9', '#5d7f86', 7, 'fill-rule="evenodd"');
  out += path(d, 'none', '#c4e6ee', 2.5, 'opacity="0.9"');
  for (const [c, row] of cells) {
    if (r() > 0.4) continue;
    const x = (c + r.between(0.25, 0.6)) * S;
    const y = (row + r.between(0.3, 0.7)) * S;
    out += path(`M${n(x)} ${n(y)}q8 -5 16 0q8 5 16 0`, 'none', '#e6f6f9', 2.5);
  }
  return out;
}

const cellsOf = (cols: number, rows: number, inside: (c: number, r: number) => boolean): Point[] => {
  const cells: Point[] = [];
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) if (inside(c, r)) cells.push([c, r]);
  return cells;
};

// ---------------------------------------------------------------- things on maps (positions in squares)

function speckle(r: Random, count: number, w: number, h: number, colours: readonly string[], min: number, max: number): string {
  let out = '';
  for (let i = 0; i < count; i++) {
    out += circle(r.between(0, w) * S, r.between(0, h) * S, r.between(min, max), r.pick(colours));
  }
  return out;
}

function shadow(x: number, y: number, rx: number, ry = rx): string {
  return ellipse((x + 0.15) * S, (y + 0.2) * S, rx * S, ry * S, '#000', undefined, 0, 'opacity="0.2"');
}

function boulder(r: Random, x: number, y: number, radius: number): string {
  return shadow(x, y, radius) +
    path(blob(r, x * S, y * S, radius * S, 0.16, 8), '#aaa9a2', '#55534e', 4) +
    path(blob(r, (x - radius * 0.2) * S, (y - radius * 0.25) * S, radius * 0.55 * S, 0.2, 7), '#c9c8c0');
}

function tree(r: Random, x: number, y: number, radius: number): string {
  const tone = r.pick(['#5f9450', '#6da055', '#548a55']);
  return shadow(x + 0.2, y + 0.25, radius) +
    path(blob(r, x * S, y * S, radius * S, 0.13, 13), tone, '#35582f', 4) +
    path(blob(r, (x - 0.15) * S, (y - 0.2) * S, radius * 0.68 * S, 0.22, 11), '#84b464', undefined, 0, 'opacity="0.85"') +
    path(blob(r, (x - 0.3) * S, (y - 0.38) * S, radius * 0.33 * S, 0.3, 8), '#a9cd7e');
}

function bush(r: Random, x: number, y: number): string {
  let out = shadow(x, y, 0.38);
  for (const [dx, dy] of [[-0.16, -0.05], [0.18, -0.12], [0.04, 0.18]] as const) {
    out += path(blob(r, (x + dx) * S, (y + dy) * S, 0.27 * S, 0.22, 9), '#76a556', '#426635', 3);
  }
  return out + circle((x - 0.1) * S, (y - 0.1) * S, 4, '#b4d486') + circle((x + 0.15) * S, (y + 0.1) * S, 3, '#b4d486');
}

function log(x: number, y: number, length: number, degrees: number): string {
  const w = length * S;
  return turned(x * S, y * S, degrees,
    rect(-w / 2 + 6, -12, w, 36, '#000', undefined, 0, 'opacity="0.18" rx="16"') +
    rect(-w / 2, -18, w, 36, '#9c7047', '#4f361f', 4, 'rx="14"') +
    path(`M${n(-w / 2 + 24)} -7h${n(w * 0.55)}M${n(-w / 2 + 40)} 6h${n(w * 0.6)}`, 'none', '#6f4c2d', 3) +
    ellipse(w / 2 - 9, 0, 9, 17, '#d8b98a', '#4f361f', 3) +
    ellipse(w / 2 - 9, 0, 4, 8, 'none', '#9c7047', 2));
}

function crate(x: number, y: number): string {
  const a = x * S + 5;
  const b = y * S + 5;
  return rect(a + 6, b + 8, 40, 40, '#000', undefined, 0, 'opacity="0.2"') +
    rect(a, b, 40, 40, '#cda66b', '#5a4327', 4) +
    path(`M${a} ${b}l40 40M${a + 40} ${b}l-40 40`, 'none', '#7d5e35', 4) +
    rect(a, b, 40, 40, 'none', '#5a4327', 4);
}

function barrel(x: number, y: number): string {
  return shadow(x, y, 0.42) + circle(x * S, y * S, 21, '#b57f49', '#43301d', 4) +
    circle(x * S, y * S, 13, '#c99860', '#6b6259', 3) +
    path(`M${n(x * S - 12)} ${n(y * S)}h24`, 'none', '#7d5430', 2);
}

function campfire(r: Random, x: number, y: number): string {
  let out = circle(x * S, y * S, 46, '#ffd27a', undefined, 0, 'opacity="0.3"') + circle(x * S, y * S, 20, '#5a4636');
  for (let i = 0; i < 9; i++) {
    const a = (i / 9) * Math.PI * 2;
    out += path(blob(r, x * S + Math.cos(a) * 24, y * S + Math.sin(a) * 24, 8, 0.2, 7), '#b4b0a8', '#55534e', 2.5);
  }
  return out + path(blob(r, x * S, y * S, 15, 0.45, 11), '#f08a24') + path(blob(r, x * S, y * S, 8, 0.4, 9), '#ffd451');
}

function bedroll(x: number, y: number, degrees: number, colour: string): string {
  return turned(x * S, y * S, degrees,
    rect(-18, -40, 36, 80, colour, '#4a3623', 3, 'rx="9"') +
    rect(-13, -36, 26, 20, '#efe7d2', '#7a6641', 2, 'rx="7"') +
    path('M-18 -8h36', 'none', '#4a3623', 3));
}

function chest(x: number, y: number): string {
  const a = x * S;
  const b = y * S;
  return rect(a - 17, b - 9, 46, 34, '#000', undefined, 0, 'opacity="0.2"') +
    rect(a - 22, b - 16, 44, 32, '#a8652f', '#43301d', 4, 'rx="4"') +
    path(`M${n(a - 22)} ${n(b - 3)}h44M${n(a - 12)} ${n(b - 16)}v32M${n(a + 12)} ${n(b - 16)}v32`, 'none', '#f0c24f', 4) +
    rect(a - 5, b - 7, 10, 10, '#f7d774', '#43301d', 2);
}

// ---------------------------------------------------------------- forest road, 40 x 22

function forestRoad(): string {
  const r = seeded(11);
  const [cols, rows] = [40, 22];
  let out = rect(0, 0, cols * S, rows * S, '#b7cf85');
  for (let i = 0; i < 130; i++) {
    out += path(blob(r, r.between(0, cols) * S, r.between(0, rows) * S, r.between(25, 90), 0.35), r.pick(['#abc678', '#c2d892']), undefined, 0, 'opacity="0.7"');
  }
  for (let i = 0; i < 700; i++) {
    const x = r.between(0, cols) * S;
    const y = r.between(0, rows) * S;
    out += path(`M${n(x - 6)} ${n(y - 7)}l5 9l2 -12l2 12l5 -9`, 'none', '#8fae5e', 2);
  }

  // The road, three to four squares wide, and a side track to the camp.
  const top = (c: number): number => (c < 8 ? 10 : c < 14 ? 9 : c < 30 ? 9 : c < 35 ? 10 : 11);
  const road = (c: number, row: number): boolean =>
    (row >= top(c) && row < top(c) + 4) || (c >= 7 && c < 9 && row >= 4 && row < top(c));
  const roadPath = band(r, cols, true, (c) => [top(c), top(c) + 4]);
  const track = `M${8.2 * S} ${4 * S}Q${7.6 * S} ${7 * S} ${8 * S} ${11 * S}`;
  out += path(track, 'none', '#c2a66f', 102) + path(roadPath, '#e3cc98', '#c2a66f', 10) + path(track, 'none', '#e3cc98', 90);
  for (let c = 0; c < cols; c++) {
    for (const lane of [1.1, 2.9]) {
      out += path(`M${c * S} ${n((top(c) + lane + r.between(-0.08, 0.08)) * S)}q25 ${n(r.between(-5, 5))} 50 0`, 'none', '#c9ae78', 6, 'opacity="0.7"');
    }
  }
  for (const [c, row] of cellsOf(cols, rows, road)) {
    for (let i = 0; i < 3; i++) {
      out += circle((c + r.between(0.1, 0.9)) * S, (row + r.between(0.1, 0.9)) * S, r.between(2, 5), r.pick(['#cdb27c', '#efddb2', '#bda06c']));
    }
  }

  // A stream with a bridge on the road and a ford to the south.
  const left = (row: number): number => (row < 4 ? 22 : row < 8 ? 21 : row < 15 ? 20 : row < 18 ? 21 : 23);
  const stream = (c: number, row: number): boolean => c >= left(row) && c < left(row) + 3;
  out += water(r, band(r, rows, false, (row) => [left(row), left(row) + 3]), cellsOf(cols, rows, stream));
  // Bridge: two squares wide, a chokepoint.
  const bx = 19 * S;
  out += rect(bx + 8, 10 * S + 14, 5 * S, 2 * S, '#000', undefined, 0, 'opacity="0.2"');
  out += rect(bx, 10 * S, 5 * S, 2 * S, '#c99d67', '#5a4023', 4);
  for (let x = bx + 25; x < bx + 5 * S; x += 25) out += path(`M${x} ${10 * S}v${2 * S}`, 'none', '#7d5a35', 2.5);
  for (const y of [10, 12]) {
    out += rect(bx - 4, y * S - 6, 5 * S + 8, 12, '#8d6238', '#43301d', 3);
    for (let i = 0; i <= 5; i++) out += rect(bx + i * S - 7, y * S - 9, 14, 18, '#a97a4a', '#43301d', 3);
  }
  // Ford: stepping stones.
  for (const [x, y] of [[21.5, 17.5], [22.5, 17.5], [23.5, 17.5]] as const) {
    out += path(blob(r, x * S, y * S, 18, 0.15, 8), '#c6c3b8', '#55534e', 3);
  }

  // Camp clearing north of the road.
  out += path(blob(r, 9 * S, 3.6 * S, 3.4 * S, 0.14, 14), '#d8c693', '#c2b37c', 4);
  out += campfire(r, 9, 3.5) + bedroll(7, 3, -65, '#b9584b') + bedroll(11, 2.5, 55, '#5b7da8');
  out += crate(10, 5) + crate(11, 5) + barrel(6.5, 5.5);

  // Overturned cart on the road: cover.
  out += shadow(31.6, 11.8, 2, 1.1);
  out += turned(31.5 * S, 11.5 * S, -12,
    rect(-75, -42, 135, 84, '#b98a55', '#4a3220', 5) +
    path('M-75 -14h135M-75 14h135', 'none', '#7d5a35', 3) +
    rect(60, -7, 62, 14, '#9c7047', '#4a3220', 3));
  for (const [x, y] of [[30.2, 10.4], [32.3, 13.2]] as const) {
    out += circle(x * S, y * S, 24, 'none', '#4a3220', 9) +
      path(`M${n(x * S - 22)} ${n(y * S)}h44M${n(x * S)} ${n(y * S - 22)}v44`, 'none', '#4a3220', 5) +
      circle(x * S, y * S, 6, '#9c7047', '#4a3220', 3);
  }
  out += crate(28, 12) + barrel(33.6, 10.4) + barrel(29.5, 13.6);

  // Fallen log, boulders and an old stone wall.
  out += log(15.5, 11, 4.4, 74);
  for (const [x, y, s] of [[5, 15, 0.95], [6.4, 15.8, 0.6], [17.5, 6.5, 0.9], [27.5, 16.5, 0.95], [28.7, 17.5, 0.55], [27, 5.5, 0.6], [37, 9, 0.9], [13, 13.8, 0.55], [18.5, 19.5, 0.7]] as const) {
    out += boulder(r, x, y, s);
  }
  for (const [c, row] of [[30, 6], [31, 6], [32, 6], [33, 6], [35, 6], [36, 6], [36, 5], [36, 4], [30, 5]] as const) {
    const upright = c === 36 && row < 6;
    const stone = (i: number, fill: string): string => {
      const [x, y] = upright ? [13, i * 25] : [i * 25, 13];
      return rect(c * S + x, row * S + y, upright ? 24 : 25, upright ? 25 : 24, fill, '#57544d', 3, 'rx="7"');
    };
    out += upright ? rect(c * S + 19, row * S + 6, 24, S, '#000', undefined, 0, 'opacity="0.2"') : rect(c * S + 6, row * S + 19, S, 24, '#000', undefined, 0, 'opacity="0.2"');
    out += stone(0, '#b9b6ac') + stone(1, '#a6a399');
  }

  // Undergrowth: difficult ground.
  for (const [x, y] of [[3.5, 7.5], [4.5, 8], [12.5, 15.5], [13.5, 16.3], [14.2, 15.4], [17.5, 14], [26.5, 8], [27.4, 7.4], [34.5, 15.5], [35.5, 15], [38, 16], [15, 4], [16, 3.3], [2.5, 14], [31, 3.5], [33.5, 2.5], [25.5, 12.5]] as const) {
    out += bush(r, x, y);
  }
  // Trees: thick at the edges, a few in the open for cover.
  const trees: readonly (readonly [number, number, number])[] = [
    [1, 1, 1.6], [3.5, 1.5, 1.2], [1.5, 4, 1.3], [14, 1, 1.5], [16.5, 1.2, 1.1], [19, 2.5, 1.4], [26, 1.5, 1.5], [29, 1, 1.2], [35, 1.5, 1.6], [38.5, 2, 1.4], [38, 5, 1.2], [13, 6, 1.1], [1, 7.5, 1.1], [25, 4, 1.1],
    [1.5, 18.5, 1.7], [4.5, 20.5, 1.4], [8, 19, 1.5], [11, 20.8, 1.3], [15.5, 19.5, 1.6], [10, 16, 1.1], [27, 20.5, 1.5], [31, 19, 1.6], [34.5, 20.5, 1.4], [38.5, 19.5, 1.7], [39, 7, 1], [33, 16.5, 1],
  ];
  for (const [x, y, s] of trees) out += tree(r, x, y, s);
  return out;
}

// ---------------------------------------------------------------- cave, 30 x 22

/** `.` floor, `#` rock, `~` water, `v` chasm. */
const CAVE = [
  '##############################',
  '##############################',
  '###......########......#######',
  '##........######.........#####',
  '##........#####...........####',
  '##.........###......~~~....###',
  '###................~~~~~...###',
  '####......####.....~~~~~~..###',
  '#####..########....~~~~~...###',
  '#####..#########....~~....####',
  '.....#..#########........#####',
  '.........########....#..######',
  '.........#######vvvvv#..######',
  '.....#....######vvvvv#..######',
  '######.....####.vvvvv......###',
  '######......##...............#',
  '#######...........###........#',
  '########.....#....####.......#',
  '#########...###..######.....##',
  '##########..############...###',
  '##############################',
  '##############################',
];

function cave(): string {
  const r = seeded(23);
  const [cols, rows] = [30, 22];
  let out = rect(0, 0, cols * S, rows * S, '#75665a');
  for (let i = 0; i < 700; i++) {
    out += path(blob(r, r.between(0, cols) * S, r.between(0, rows) * S, r.between(9, 30), 0.35, 6), r.pick(['#6a5c51', '#817165', '#8a7a6c']));
  }
  const floor = outline(cols, rows, inRows(CAVE, '.~v'), 7);
  out += path(floor, 'none', '#4a3e35', 26, 'opacity="0.55"');
  out += path(floor, '#dfceab', '#3a3029', 8, 'fill-rule="evenodd"');
  out += path(floor, 'none', '#c4b08c', 5, 'opacity="0.7"');
  for (const [c, row] of cellsOf(cols, rows, inRows(CAVE, '.'))) {
    for (let i = 0; i < 3; i++) {
      out += circle((c + r.between(0.15, 0.85)) * S, (row + r.between(0.15, 0.85)) * S, r.between(1.5, 4.5), r.pick(['#c9b490', '#ecdfc0', '#bda884']));
    }
    if (r() < 0.07) {
      out += path(`M${n((c + 0.2) * S)} ${n((row + r.between(0.2, 0.8)) * S)}l14 ${n(r.between(-9, 9))}l10 ${n(r.between(-9, 9))}l12 ${n(r.between(-6, 6))}`, 'none', '#b49f7c', 2);
    }
  }
  out += water(r, outline(cols, rows, inRows(CAVE, '~'), 9), cellsOf(cols, rows, inRows(CAVE, '~')));

  // Chasm with a rope bridge one square wide.
  const chasm = outline(cols, rows, inRows(CAVE, 'v'), 13, 0.18);
  out += path(chasm, '#4b3f37', '#2c231d', 7);
  out += ellipse(18.5 * S, 13.5 * S, 2.25 * S, 1.3 * S, '#382e27') + ellipse(18.5 * S, 13.5 * S, 1.8 * S, 0.9 * S, '#261e19');
  for (const [x, y] of [[16.3, 12.4], [19.7, 12.3], [16.4, 14.5], [19.8, 14.6]] as const) {
    out += path(`M${n(x * S)} ${n(y * S)}l18 6l14 -4`, 'none', '#7d6b5c', 4);
  }
  const bx = 18 * S;
  const [north, south] = [12 * S - 20, 15 * S + 20];
  out += rect(bx + 4, north, 42, south - north, '#c69a66', '#5a4023', 3);
  for (let y = north + 16; y < south - 8; y += 17) out += path(`M${bx + 4} ${y}h42`, 'none', '#6f4c2d', 3);
  for (const x of [bx + 2, bx + 48]) {
    out += path(`M${x} ${north}V${south}`, 'none', '#8d6238', 6);
    for (const y of [north, south]) out += circle(x, y, 7, '#a97a4a', '#43301d', 3);
  }

  // Stalagmites: cover.
  const stalagmite = (x: number, y: number, s: number): string =>
    shadow(x, y, s) +
    path(blob(r, x * S, y * S, s * S, 0.15, 9), '#b7a488', '#54463a', 4) +
    path(blob(r, (x - s * 0.12) * S, (y - s * 0.15) * S, s * 0.62 * S, 0.18, 8), '#d2c2a5', '#8b7863', 2) +
    circle((x - s * 0.2) * S, (y - s * 0.25) * S, s * 11, '#f0e6d0');
  for (const [x, y, s] of [[7.6, 5.2, 0.45], [8.4, 7.4, 0.4], [17.5, 4, 0.45], [16.5, 7.5, 0.5], [22.5, 10, 0.4], [26, 16.5, 0.5], [27, 17.5, 0.35], [24.5, 15.5, 0.35], [8.5, 14.5, 0.45], [11, 16.5, 0.35], [3, 12.5, 0.35]] as const) {
    out += stalagmite(x, y, s);
  }
  // Rubble.
  for (const [x, y] of [[12.5, 6.5], [13.5, 6.3], [6.5, 10.5], [15, 16.5], [23, 4], [23.5, 13], [26.5, 14.8], [10.5, 19]] as const) {
    for (let i = 0; i < 7; i++) {
      out += path(blob(r, (x + r.between(-0.45, 0.45)) * S, (y + r.between(-0.35, 0.35)) * S, r.between(5, 12), 0.3, 6), r.pick(['#a39684', '#b9ad9a']), '#54463a', 2);
    }
  }
  // Mushrooms by the pool.
  for (const [x, y] of [[18, 3.6], [18.6, 3.3], [25.5, 6.5], [26.2, 7], [25.6, 8.6], [21, 2.6]] as const) {
    for (let i = 0; i < 3; i++) {
      const px = (x + r.between(-0.3, 0.3)) * S;
      const py = (y + r.between(-0.3, 0.3)) * S;
      const s = r.between(6, 11);
      out += circle(px, py, s + 6, '#a8e0d0', undefined, 0, 'opacity="0.4"') + circle(px, py, s, '#c05f72', '#5e2733', 2.5) + circle(px - 2, py - 2, s * 0.25, '#f6dfe3');
    }
  }
  // Lair in the north-west chamber.
  out += campfire(r, 6, 6) + bedroll(3.6, 4, -20, '#8a7a4c') + bedroll(4.6, 3.4, 10, '#96584a') + bedroll(8.6, 3.8, 35, '#66785c');
  out += crate(2, 5) + barrel(3.5, 6.5);
  // Treasure in the east of the lower chamber.
  out += chest(28, 16.5) + barrel(28.4, 15.5);
  for (let i = 0; i < 45; i++) {
    out += circle(r.between(27, 28.8) * S, r.between(16.8, 17.7) * S, r.between(3, 6), r.pick(['#f2c441', '#ffdf6e']), '#8a6a12', 1.5);
  }
  // Old bones.
  for (const [x, y, a] of [[9, 12, 25], [9.4, 12.5, -50], [21, 16, 70], [11.6, 15.5, 5]] as const) {
    out += turned(x * S, y * S, a, path('M-13 0h26', 'none', '#f6f1e2', 6) + circle(-14, -3, 4, '#f6f1e2') + circle(-14, 3, 4, '#f6f1e2') + circle(14, -3, 4, '#f6f1e2') + circle(14, 3, 4, '#f6f1e2'));
  }
  return out;
}

// ---------------------------------------------------------------- ruined temple, 24 x 18

function temple(): string {
  const r = seeded(31);
  const [cols, rows] = [24, 18];
  let out = rect(0, 0, cols * S, rows * S, '#bccb8d');
  for (let i = 0; i < 90; i++) {
    out += path(blob(r, r.between(0, cols) * S, r.between(0, rows) * S, r.between(20, 70), 0.35), r.pick(['#afc07e', '#c9d69d', '#cdbf8e']), undefined, 0, 'opacity="0.7"');
  }
  out += speckle(r, 800, cols, rows, ['#9fb372', '#d4dfae'], 2, 4);

  // Flagstones: the hall (columns 2 to 21, rows 2 to 15) and the approach steps.
  const slab = (x: number, y: number, w: number, h: number, light: number): string => {
    const tone = `hsl(40,${n(r.between(14, 22))}%,${n(light + r.between(-3, 3))}%)`;
    let s = rect(x * S, y * S, w * S, h * S, tone, '#a89c84', 2.5);
    if (r() < 0.12) {
      s += path(`M${n((x + r.between(0.1, 0.5)) * S)} ${n(y * S)}l${n(r.between(-8, 16))} 18l${n(r.between(-8, 14))} 14l${n(r.between(-6, 12))} ${n(h * S - 32)}`, 'none', '#8f836c', 2);
    }
    return s;
  };
  for (let y = 2; y < 16; y++) for (let x = 2; x < 22; x++) out += slab(x, y, 1, 1, 79);
  for (let x = 0; x < 2; x++) for (let y = 7; y < 11; y++) out += slab(x, y, 1, 1, 72);
  // Red runner from the door to the altar, torn in places.
  out += rect(2 * S, 8 * S + 8, 13 * S, 2 * S - 16, '#c2685a', '#85372e', 5);
  out += path(`M${2 * S} ${8 * S + 18}h${13 * S}M${2 * S} ${10 * S - 18}h${13 * S}`, 'none', '#e6c067', 4);
  for (const [x, y] of [[5.5, 8.2], [9, 9.8], [12.5, 8.9]] as const) out += path(blob(r, x * S, y * S, 20, 0.45, 9), '#d8cdb2');

  // Flooded south-east corner.
  const flood = (c: number, row: number): boolean =>
    (row === 15 && c >= 9 && c < 15) || (row === 14 && c >= 11 && c < 15) || (row === 13 && c >= 12 && c < 14);
  out += water(r, outline(cols, rows, flood, 17, 0.2), cellsOf(cols, rows, flood));

  // Dais and altar.
  out += rect(15 * S + 8, 5 * S + 10, 5 * S, 8 * S, '#000', undefined, 0, 'opacity="0.18"');
  out += rect(15 * S, 5 * S, 5 * S, 8 * S, '#e6ddc6', '#857963', 5);
  out += rect(15 * S + 17, 5 * S + 17, 5 * S - 34, 8 * S - 34, '#efe8d5', '#a1957c', 3);
  out += circle(18 * S, 9 * S, 2 * S, 'none', '#8fb8b4', 8) + circle(18 * S, 9 * S, 1.6 * S, 'none', '#8fb8b4', 3);
  out += shadow(18, 9, 0.6, 1.2);
  out += rect(17.5 * S, 8 * S, S, 2 * S, '#c9c6bd', '#4d4a43', 5);
  out += rect(17.5 * S + 7, 8 * S + 7, S - 14, 2 * S - 14, '#8d3f4a', '#e6c067', 3);
  out += circle(18 * S, 9 * S, 9, '#f2d06a', '#6b5316', 2);
  for (const y of [6, 12]) {
    out += circle(16 * S, y * S, 44, '#ffd27a', undefined, 0, 'opacity="0.35"') + circle(16 * S, y * S, 18, '#8a6f4a', '#3d2f1c', 4) +
      path(blob(r, 16 * S, y * S, 11, 0.45, 9), '#f08a24') + circle(16 * S, y * S, 5, '#ffd451');
  }

  // Pillars, two rows, each filling one square. One has fallen.
  const pillar = (c: number, row: number): string =>
    shadow(c + 0.6, row + 0.6, 0.48) + rect(c * S + 2, row * S + 2, S - 4, S - 4, '#b8ae98', '#5b5345', 3) +
    circle((c + 0.5) * S, (row + 0.5) * S, 19, '#e4dcc6', '#5b5345', 3) + circle((c + 0.5) * S, (row + 0.5) * S, 10, '#cfc5ac', '#8a806d', 2);
  for (const c of [5, 8, 11, 14]) {
    out += pillar(c, 5);
    if (c !== 8) out += pillar(c, 12);
  }
  const drum = (x: number, y: number, a: number): string =>
    turned(x * S, y * S, a, rect(-19, -15, 46, 40, '#000', undefined, 0, 'opacity="0.18"') + rect(-23, -21, 46, 42, '#d6cdb5', '#5b5345', 4, 'rx="8"') + path('M-9 -21v42M9 -21v42', 'none', '#a89e88', 3));
  out += rect(8 * S + 3, 12 * S + 3, S - 6, S - 6, '#b8ae98', '#5b5345', 3);
  out += drum(8.6, 11.5, -68) + drum(9.1, 10.5, -55) + drum(9.9, 9.7, -38);

  // Walls fill whole squares. Gaps are doors and breaches.
  const walls = new Set<string>();
  const run = (c0: number, r0: number, c1: number, r1: number): void => {
    for (let row = r0; row <= r1; row++) for (let c = c0; c <= c1; c++) walls.add(`${c},${row}`);
  };
  run(2, 1, 9, 1);
  run(12, 1, 22, 1);
  run(2, 16, 7, 16);
  run(9, 16, 22, 16);
  run(1, 1, 1, 6);
  run(1, 11, 1, 16);
  run(22, 2, 22, 15);
  // North-west vestry and south-west crypt.
  run(2, 5, 2, 5);
  run(4, 2, 4, 2);
  run(19, 2, 19, 3);
  run(19, 4, 19, 4);
  run(21, 4, 21, 4);
  run(19, 14, 19, 15);
  run(20, 13, 21, 13);
  run(2, 13, 3, 13);
  run(5, 13, 6, 13);
  run(6, 14, 6, 15);
  for (const key of walls) {
    const [c = 0, row = 0] = key.split(',').map(Number);
    out += rect(c * S + 7, row * S + 9, S, S, '#000', undefined, 0, 'opacity="0.18"');
  }
  for (const key of walls) {
    const [c = 0, row = 0] = key.split(',').map(Number);
    out += rect(c * S, row * S, S, S, '#746b5e');
    out += rect(c * S + 5, row * S + 5, S - 10, S - 10, r.pick(['#8d8374', '#968c7b', '#857b6d']), undefined, 0, 'rx="6"');
  }
  for (const key of walls) {
    const [c = 0, row = 0] = key.split(',').map(Number);
    const x = c * S;
    const y = row * S;
    let d = '';
    if (!walls.has(`${c},${row - 1}`)) d += `M${x} ${y}h${S}`;
    if (!walls.has(`${c},${row + 1}`)) d += `M${x} ${y + S}h${S}`;
    if (!walls.has(`${c - 1},${row}`)) d += `M${x} ${y}v${S}`;
    if (!walls.has(`${c + 1},${row}`)) d += `M${x + S} ${y}v${S}`;
    if (d) out += path(d, 'none', '#36302a', 6);
  }

  // Rubble spilling from the breaches.
  for (const [x, y, count] of [[10.3, 1.6, 9], [11.7, 2.4, 8], [11, 0.8, 7], [8.5, 16.3, 8], [8.3, 15.4, 4], [20.6, 4.6, 5], [4.6, 13.4, 4]] as const) {
    for (let i = 0; i < count; i++) {
      out += path(blob(r, (x + r.between(-0.6, 0.6)) * S, (y + r.between(-0.45, 0.45)) * S, r.between(7, 16), 0.3, 6), r.pick(['#a9a091', '#bfb6a5', '#958b7c']), '#4a4339', 2.5);
    }
  }
  // Sarcophagi in the crypt, shelves and a chest in the vestry.
  for (const x of [2.5, 4.5]) {
    out += rect(x * S - 12, 14 * S + 6, S + 4, 2 * S - 12, '#000', undefined, 0, 'opacity="0.18"');
    out += rect(x * S - 20, 14 * S + 3, 40, 2 * S - 8, '#b3ada0', '#4d4a43', 4, 'rx="10"');
    out += circle(x * S, 14 * S + 26, 9, '#d3cec2', '#6d695f', 2) + path(`M${x * S} ${14 * S + 36}v46M${x * S - 9} ${14 * S + 50}h18`, 'none', '#6d695f', 4);
  }
  out += chest(21, 2.5) + barrel(20.5, 14.5) + crate(21, 15) + crate(2, 2);
  // Statue in the north-east of the hall, and benches.
  out += shadow(13.5, 3, 0.8) + rect(12.7 * S, 2.2 * S, 1.6 * S, 1.6 * S, '#c4bcaa', '#514a3e', 4) +
    path(blob(r, 13.5 * S, 3 * S, 31, 0.08, 10), '#8aa596', '#3f5a4c', 3) +
    ellipse(13.5 * S, 3 * S, 30, 15, '#a3bbac', '#3f5a4c', 3) + circle(13.5 * S, 2.9 * S, 12, '#c3d5c9', '#3f5a4c', 3) +
    path(`M${13.5 * S - 27} ${3.3 * S}h54M${13.5 * S + 15} ${3.3 * S - 8}v16`, 'none', '#56705f', 7);
  for (const [x, y, a] of [[5, 3, 0], [8, 3.4, 9], [6, 10.8, -14], [12, 6.8, 4]] as const) {
    out += turned(x * S + 25, y * S + 25, a, rect(-46, -6, 100, 26, '#000', undefined, 0, 'opacity="0.18"') + rect(-50, -13, 100, 26, '#b88c58', '#4a3623', 4) + path('M-50 0h100', 'none', '#7d5a35', 3));
  }
  // Plants taking over.
  for (const [x, y] of [[0.6, 2], [0.8, 3.5], [23.2, 6], [23, 7.2], [23.4, 12], [0.7, 14], [5, 0.4], [16, 17.3], [17.2, 17.5], [2.6, 12.4], [21.4, 6], [10.4, 2.8]] as const) {
    out += bush(r, x, y);
  }
  for (const [x, y, s] of [[0, 0, 1.2], [23.6, 0.5, 1.3], [23.8, 17, 1.4], [0.3, 17.3, 1.2], [23.8, 15, 0.8]] as const) out += tree(r, x, y, s);
  return out;
}

// ---------------------------------------------------------------- tokens

const INK = '#1d1a24';
const BONE = '#f7f1df';

/** A full square of colour with a darker rim, which suits both round and square clipping. */
function token(background: string, rim: string, body: string): string {
  return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width="100" height="100">' +
    rect(0, 0, 100, 100, background) + circle(50, 50, 48, 'none', rim, 4) + body + '</svg>\n';
}
const shape = (d: string, fill: string, width = 4): string => path(d, fill, INK, width);
const line = (d: string, colour = INK, width = 4): string => path(d, 'none', colour, width);
const dot = (x: number, y: number, r: number, fill = INK): string => circle(x, y, r, fill);

const TOKENS: Record<string, () => string> = {
  // Sword standing behind a shield.
  fighter: () => token('#b9433b', '#7a231f',
    shape('M45 26L45 14L50 6L55 14L55 26Z', '#e9edf2') +
    shape('M22 26Q50 16 78 26Q80 68 50 90Q20 68 22 26Z', '#dfe4ea', 5) +
    path('M45 24h10v20h19v11H55v27L50 86l-5 -4V55H26V44h19Z', '#b9433b')),
  // Pointed hat with a star.
  wizard: () => token('#3a4fa8', '#222f6b',
    shape('M27 70Q40 50 45 30Q50 10 76 14Q62 20 63 32Q66 52 75 70Z', '#7fb2f0') +
    shape('M8 72Q50 56 92 72Q50 94 8 72Z', '#7fb2f0') +
    path('M30 66Q50 74 72 66l2 7Q50 82 28 73Z', '#f4c542') +
    shape('M50 34l4 9l10 1l-8 7l3 10l-9 -6l-9 6l3 -10l-8 -7l10 -1Z', '#ffe27a', 2.5)),
  // Sun disc with rays.
  cleric: () => {
    const rays: Point[] = [];
    for (let i = 0; i < 24; i++) {
      const a = (i / 24) * Math.PI * 2;
      const d = i % 2 === 0 ? 43 : 27;
      rays.push([50 + Math.cos(a) * d, 50 + Math.sin(a) * d]);
    }
    return token('#e8e2cf', '#b09a55', poly(rays, '#f2b824', INK, 3) + circle(50, 50, 24, '#ffe58a', INK, 4) +
      shape('M45 34h10v11h11v10H55v13H45V55H34V45h11Z', '#a8561d', 3));
  },
  // Hood with eyes in shadow.
  rogue: () => token('#4b4458', '#2a2533',
    shape('M50 8Q80 22 80 56Q82 76 90 86Q70 96 50 92Q30 96 10 86Q18 76 20 56Q20 22 50 8Z', '#8d829e') +
    shape('M50 24Q68 34 68 58Q64 78 50 84Q36 78 32 58Q32 34 50 24Z', INK) +
    path('M37 53l11 3l-3 6l-7 -2ZM63 53l-11 3l3 6l7 -2Z', '#ffe27a')),
  // Drawn bow with an arrow.
  ranger: () => token('#3f7a45', '#234a2a',
    line('M30 10Q92 50 30 90', INK, 13) + line('M30 10Q92 50 30 90', '#d99a4e', 7) +
    line('M30 11L42 50L30 89', BONE, 3) +
    line('M16 50H80', INK, 9) + line('M16 50H80', BONE, 4) +
    shape('M94 50L76 40L80 50L76 60Z', '#e9edf2', 3) +
    shape('M10 39h13l8 11l-8 11H10l8 -11Z', '#f06a4f', 3)),
  // Double headed axe.
  barbarian: () => token('#d9772b', '#8d4513',
    shape('M45 12h10v78h-10Z', '#8a5a33', 3) +
    shape('M45 24Q28 24 16 12Q4 38 16 62Q28 50 45 50Z', '#e9edf2') +
    shape('M55 24Q72 24 84 12Q96 38 84 62Q72 50 55 50Z', '#e9edf2') +
    line('M18 22Q11 38 18 52M82 22Q89 38 82 52', '#98a3b0', 3) +
    shape('M43 70h14v7H43ZM42 88h16v7H42Z', '#f4c542', 2.5)),
  // Lute.
  bard: () => token('#8c4fa3', '#562c67',
    turned(50, 50, 40,
      shape('M-6 -40h12v44h-12Z', '#8a5a33', 3) + shape('M-10 -48h20v12h-20Z', '#f4c542', 3) +
      line('M-10 -45h-6M-10 -39h-6M10 -45h6M10 -39h6') +
      shape('M0 -6C14 -6 14 6 17 12C30 22 26 44 0 44C-26 44 -30 22 -17 12C-14 6 -14 -6 0 -6Z', '#f0b765') +
      circle(0, 18, 8, INK) + shape('M-10 31h20v5h-20Z', '#8a5a33', 2) + line('M-3 -36V32M3 -36V32', BONE, 1.6))),
  // Great helm with wings.
  paladin: () => token('#2f7f9e', '#174a5e',
    shape('M30 42Q14 36 6 16Q22 24 34 24Q28 30 32 32ZM70 42Q86 36 94 16Q78 24 66 24Q72 30 68 32Z', BONE, 3) +
    shape('M28 32Q30 14 50 12Q70 14 72 32L70 78L50 90L30 78Z', '#f4c542') +
    path('M33 40h34v9H55v27h-10V49H33Z', INK) +
    dot(37, 62, 2.5) + dot(37, 71, 2.5) + dot(63, 62, 2.5) + dot(63, 71, 2.5)),
  // Wide ears, pointed chin, grin.
  goblin: () => token('#c9a227', '#80650f',
    shape('M32 38L3 22Q8 52 30 60ZM68 38L97 22Q92 52 70 60Z', '#7cb342') +
    shape('M50 16Q76 18 74 48Q70 68 50 88Q30 68 26 48Q24 18 50 16Z', '#8bc34a') +
    shape('M31 40l16 7q-4 10 -13 5ZM69 40l-16 7q4 10 13 5Z', '#fff07a', 3) +
    dot(40, 47, 2.5) + dot(60, 47, 2.5) + line('M50 48l-4 12h8') +
    shape('M34 66Q50 72 66 66Q60 80 50 80Q40 80 34 66Z', INK, 2) +
    path('M39 69l4 7l3 -6ZM61 69l-4 7l-3 -6Z', BONE)),
  // Square jaw, two big tusks, topknot.
  orc: () => token('#8d3b2f', '#55201a',
    shape('M42 22Q40 4 62 6Q52 10 58 22Z', INK, 3) +
    shape('M24 34Q28 18 50 18Q72 18 76 34L86 66Q76 90 50 90Q24 90 14 66Z', '#5f8f4e') +
    shape('M26 40L48 48L46 55L30 52ZM74 40L52 48L54 55L70 52Z', '#ffd451', 3) +
    line('M22 36L48 45M78 36L52 45', INK, 6) + dot(44, 60, 3) + dot(56, 60, 3) +
    line('M26 72Q50 66 74 72', INK, 5) +
    shape('M28 74Q24 60 30 50Q38 62 40 72ZM72 74Q76 60 70 50Q62 62 60 72Z', BONE, 3)),
  // Skull over crossed bones.
  skeleton: () => token('#46505c', '#252b33',
    line('M17 68L83 90M83 68L17 90', INK, 13) + line('M17 68L83 90M83 68L17 90', BONE, 7) +
    shape('M50 9Q84 10 82 42Q81 55 70 60L69 75H31L30 60Q19 55 18 42Q16 10 50 9Z', BONE) +
    ellipse(36, 42, 10, 11, INK) + ellipse(64, 42, 10, 11, INK) +
    path('M50 51l6 11h-12Z', INK) + line('M40 66v9M50 66v9M60 66v9', INK, 3)),
  // Hand reaching out of the ground.
  zombie: () => token('#6b5a7e', '#41354f',
    shape('M38 78L34 58L14 46Q11 37 20 37L34 45L27 18Q29 10 36 15L45 40L46 9Q52 3 57 9L57 40L65 15Q73 11 73 19L68 46L77 34Q86 31 85 40L72 62L66 78Z', '#a9c97c') +
    line('M40 56l20 8M46 53l-3 10M55 57l-3 10', INK, 3) +
    shape('M8 92Q12 72 30 76L38 70L48 78L60 71L70 77Q90 72 92 92Q50 100 8 92Z', '#8a6440')),
  // Wide brimmed hat and a mask.
  bandit: () => token('#c7b08a', '#8a7049',
    shape('M28 46Q28 84 50 88Q72 84 72 46Z', '#e8b48a') +
    shape('M26 62Q50 54 74 62L68 80L50 94L32 80Z', '#b3362d') + line('M34 70l8 6M66 70l-8 6', '#e8776b', 3) +
    dot(40, 50, 4) + dot(60, 50, 4) + line('M33 44l13 3M67 44l-13 3') +
    shape('M28 34Q26 8 40 12Q50 18 60 12Q74 8 72 34Z', '#5a3f2b') +
    shape('M4 34Q20 28 50 32Q80 28 96 34Q80 46 50 42Q20 46 4 34Z', '#5a3f2b') +
    line('M29 29Q50 34 71 29', '#f4c542', 4)),
  // Kettle helmet with a spear beside it.
  guard: () => token('#5472a8', '#2f446b',
    line('M80 20V92', INK, 9) + line('M80 20V92', '#c99456', 4) + shape('M80 4L89 22L80 29L71 22Z', '#e9edf2', 3) +
    shape('M26 44Q26 84 44 90Q62 84 62 44Z', '#e8b48a') +
    dot(36, 54, 3.5) + dot(52, 54, 3.5) + line('M36 72q8 5 16 0') +
    shape('M20 40Q20 10 44 10Q68 10 68 40Z', '#d5dbe3') +
    shape('M6 40H82Q80 52 70 50Q44 42 18 50Q8 52 6 40Z', '#d5dbe3') + line('M44 12V38', '#98a3b0', 4)),
  // Spiked club.
  ogre: () => token('#7e8b3d', '#4b5420',
    turned(50, 50, 40,
      shape('M-9 -26L-34 -32L-18 -16ZM9 -30L32 -40L22 -20ZM-18 -2L-36 8L-16 10ZM18 -6L36 2L18 12ZM-6 -40L0 -56L7 -40Z', '#e9edf2', 3) +
      shape('M-7 46L-9 16Q-27 -4 -20 -26Q-14 -44 2 -42Q24 -40 22 -18Q22 2 9 16L7 46Z', '#a9713f') +
      line('M-9 -26q9 8 3 18M10 -16q-6 9 2 16', '#6f4522', 3) +
      line('M-7 28l15 4M-7 36l15 4', INK, 4))),
  // Long eared head with a light muzzle.
  wolf: () => token('#2d5d7b', '#17364a',
    shape('M18 6L42 28L58 28L82 6L84 46L94 62L76 64L66 80L50 94L34 80L24 64L6 62L16 46Z', '#aab4c0') +
    path('M23 17l13 13l-12 8ZM77 17l-13 13l12 8Z', '#5d6876') +
    shape('M50 46L62 58L64 76L50 90L36 76L38 58Z', BONE, 2.5) +
    shape('M27 44l16 8l-4 6l-9 -3ZM73 44l-16 8l4 6l9 -3Z', '#ffd451', 2.5) +
    shape('M41 68h18l-9 11Z', INK, 2) + line('M50 78v7', INK, 3)),
  // Round head and round ears.
  bear: () => token('#d8a25e', '#96662c',
    circle(23, 26, 15, '#6e4628', INK, 4) + circle(77, 26, 15, '#6e4628', INK, 4) +
    dot(23, 26, 6, '#c2916a') + dot(77, 26, 6, '#c2916a') +
    circle(50, 56, 34, '#6e4628', INK, 4) + ellipse(50, 70, 19, 15, '#d8b08a', INK, 3) +
    dot(37, 48, 4.5) + dot(63, 48, 4.5) + ellipse(50, 63, 8, 6, INK) + line('M50 68v8M41 77q9 5 18 0', INK, 3)),
  // Eight bent legs.
  spider: () => token('#d9d3c4', '#8d8672',
    line('M42 44L22 24L13 40M42 50L17 42L7 62M43 56L20 62L16 84M46 60L32 76L34 92M58 44L78 24L87 40M58 50L83 42L93 62M57 56L80 62L84 84M54 60L68 76L66 92', INK, 6) +
    ellipse(50, 33, 20, 23, INK) + circle(50, 61, 13, INK) +
    path('M50 20l8 10l-8 6l-8 -6ZM50 36l7 10H43Z', '#e0483c') +
    dot(45, 66, 3.5, '#ff6a50') + dot(55, 66, 3.5, '#ff6a50') + line('M46 73l-2 7M54 73l2 7', INK, 3)),
  // Side view with a long curling tail.
  rat: () => token('#9fc0a0', '#5f8762',
    line('M30 68Q6 70 10 50Q14 32 32 30Q44 28 40 18', INK, 9) + line('M30 68Q6 70 10 50Q14 32 32 30Q44 28 40 18', '#e59a9a', 4.5) +
    shape('M22 70Q22 40 50 42Q62 42 70 46L94 66Q84 74 72 74Q62 80 30 78Z', '#7d6b62') +
    circle(62, 40, 11, '#7d6b62', INK, 4) + dot(62, 40, 5, '#e59a9a') +
    dot(74, 57, 3.5) + dot(93, 66, 4, '#e59a9a') + line('M82 68l8 12M78 70l2 13', INK, 2) +
    line('M36 76v9h8M62 76v9h8', INK, 5)),
  // Spread wings.
  bat: () => token('#e59a57', '#9d5a22',
    shape('M50 40Q36 20 4 24Q14 36 8 62Q18 52 26 64Q34 54 40 68L50 62L60 68Q66 54 74 64Q82 52 92 62Q86 36 96 24Q64 20 50 40Z', '#4a3b5c') +
    shape('M37 22L44 36H56L63 22L65 46Q64 66 50 76Q36 66 35 46Z', '#5d4a73') +
    dot(44, 47, 4, '#ffe27a') + dot(56, 47, 4, '#ffe27a') + path('M43 58h14l-3 8l-4 -5l-4 5Z', BONE)),
  // Horned head in profile, jaws open.
  dragon: () => token('#f0c75e', '#a8801f',
    shape('M40 30Q30 6 6 6Q22 16 24 36ZM52 26Q50 10 34 4Q42 14 40 28Z', BONE, 3) +
    shape('M14 92Q14 46 34 30Q48 20 62 30L94 44L92 55L58 56L86 68L78 76Q60 76 52 72Q44 80 46 94Z', '#c23b32') +
    path('M62 56l4 8l4 -7l5 8l4 -8l4 6l5 -7ZM64 66l5 -6l3 9l6 -4l2 8Z', BONE) +
    shape('M42 40l18 4q-5 10 -18 4Z', '#ffe27a', 2.5) + line('M51 42v9', INK, 3) + dot(84, 46, 3) +
    shape('M18 62l-10 -2l9 12ZM16 76l-10 2l11 9Z', '#8f2420', 3)),
  // Sheet with a wavy hem.
  ghost: () => token('#27405c', '#122236',
    circle(50, 46, 42, '#4a6c8f') +
    shape('M50 10Q76 12 76 44Q76 62 88 68Q78 72 74 68Q76 84 82 92Q70 92 64 82Q60 92 50 92Q42 92 38 82Q32 92 18 92Q26 82 26 68Q22 72 12 68Q24 62 24 44Q24 12 50 10Z', '#eaf7fb') +
    ellipse(40, 40, 6, 9, INK) + ellipse(60, 40, 6, 9, INK) + ellipse(50, 62, 8, 11, INK)),
  // Dripping dome with a bubble.
  slime: () => token('#4f3d6b', '#2f2242',
    shape('M8 78Q14 70 18 66Q18 24 50 20Q82 24 82 66Q86 70 94 78Q92 88 76 84Q72 94 62 86Q50 92 40 86Q30 96 24 84Q8 90 8 78Z', '#8ee04e') +
    ellipse(34, 40, 8, 11, '#d9ffb8') + circle(68, 64, 6, '#c6f59a', '#4f8f24', 2.5) + dot(62, 36, 3, '#d9ffb8') +
    circle(38, 58, 8, BONE, INK, 3) + circle(60, 55, 11, BONE, INK, 3) + dot(40, 59, 4) + dot(61, 57, 5) +
    line('M42 74q10 5 20 -2')),
};

// ---------------------------------------------------------------- output

const MAPS: Record<string, () => string> = { 'forest-road': forestRoad, cave, temple };

/** The SVG text of every token picture, by id. */
export function tokenSvgs(): Map<string, string> {
  return new Map(
    STARTER_TOKENS.map(({ id }) => {
      const draw = TOKENS[id];
      if (!draw) throw new Error(`No drawing for token ${id}`);
      return [id, draw()];
    }),
  );
}

async function writeAll(root: URL): Promise<void> {
  await mkdir(new URL('maps/', root), { recursive: true });
  await mkdir(new URL('tokens/', root), { recursive: true });
  for (const { id, cols, rows } of STARTER_MAPS) {
    if (id === 'sample') continue;
    const draw = MAPS[id];
    if (!draw) throw new Error(`No drawing for map ${id}`);
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${cols * S}" height="${rows * S}">${draw()}</svg>`;
    await sharp(Buffer.from(svg))
      .removeAlpha()
      .png({ compressionLevel: 9, palette: true, quality: 95, dither: 0.5 })
      .toFile(fileURLToPath(new URL(`maps/${id}.png`, root)));
  }
  for (const [id, svg] of tokenSvgs()) await writeFile(new URL(`tokens/${id}.svg`, root), svg);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await writeAll(new URL('.', import.meta.url));
}
