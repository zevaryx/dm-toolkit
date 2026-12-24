/**
 * Draws the bundled sample map, assets/maps/sample.png: a tavern, seen from above.
 * 2000 x 1100 px, 40 x 22 squares of 50 px. Run: node assets/maps/make-sample.ts
 */
import { writeFile } from 'node:fs/promises';
import { chromium } from 'playwright';

/** Runs inside Chromium, so it must not use anything from outside its own body. */
function draw(): string {
  const S = 50;
  const canvas = document.createElement('canvas');
  canvas.width = 40 * S;
  canvas.height = 22 * S;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('No 2D canvas');
  const g: CanvasRenderingContext2D = context;

  // A fixed seed gives the same picture every run.
  let seed = 7;
  const random = (): number => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const between = (a: number, b: number): number => a + random() * (b - a);

  function rect(x: number, y: number, w: number, h: number, fill: string, line?: string, width = 3): void {
    g.fillStyle = fill;
    g.fillRect(x * S, y * S, w * S, h * S);
    if (line) {
      g.strokeStyle = line;
      g.lineWidth = width;
      g.strokeRect(x * S, y * S, w * S, h * S);
    }
  }
  function disc(x: number, y: number, r: number, fill: string, line = '#4a3623', width = 3): void {
    g.beginPath();
    g.arc(x * S, y * S, r * S, 0, Math.PI * 2);
    g.fillStyle = fill;
    g.fill();
    g.strokeStyle = line;
    g.lineWidth = width;
    g.stroke();
  }

  // Grass outside.
  rect(0, 0, 40, 22, '#b9c98f');
  for (let i = 0; i < 1400; i++) {
    disc(between(0, 40), between(0, 22), between(0.03, 0.09), random() < 0.5 ? '#a8bb7c' : '#c8d6a0', 'transparent', 0);
  }
  // The path to the door.
  rect(0, 10, 3, 2, '#d9c59a');
  for (let i = 0; i < 90; i++) disc(between(0.1, 2.9), between(10.1, 11.9), between(0.04, 0.12), '#c4ae82', 'transparent', 0);

  // Hall floor: planks.
  for (let y = 2; y < 20; y += 0.5) {
    let x = 3;
    while (x < 25) {
      const w = Math.min(between(2, 5), 25 - x);
      rect(x, y, w, 0.5, `hsl(33 ${between(42, 52)}% ${between(68, 75)}%)`, 'rgb(110 80 45 / .45)', 1.5);
      x += w;
    }
  }
  // Kitchen and store room floors: flagstones.
  function flags(x0: number, y0: number, x1: number, y1: number, hue: number): void {
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        rect(x, y, 1, 1, `hsl(${hue} ${between(8, 14)}% ${between(72, 80)}%)`, 'rgb(90 90 90 / .35)', 2);
      }
    }
  }
  flags(25, 2, 37, 10, 30);
  flags(25, 10, 37, 20, 210);

  // Rug in front of the hearth.
  rect(5, 7.5, 5, 7, '#c4655a', '#7d332c', 6);
  rect(5.4, 7.9, 4.2, 6.2, 'transparent', '#e8c56d', 5);

  // Hearth on the west wall.
  rect(3, 3, 2, 3.5, '#9d968c', '#4d4841', 4);
  rect(3, 3.6, 1.3, 2.3, '#3b302a');
  for (let i = 0; i < 26; i++) {
    disc(between(3.2, 3.9), between(3.9, 5.6), between(0.06, 0.22), ['#f08a24', '#ffc247', '#d9501f'][i % 3] ?? '#f08a24', 'transparent', 0);
  }

  // Bar with stools and bottles.
  rect(12, 2, 10, 1, '#8c6a45', '#4a3623');
  for (let x = 12.4; x < 22; x += 0.55) disc(x, between(2.3, 2.5), 0.17, ['#6f9f6a', '#a85b4c', '#5f7fa8'][Math.floor(x * 3) % 3] ?? '#6f9f6a', '#333', 1.5);
  rect(11, 4, 12, 1, '#b4864f', '#4a3623', 4);
  for (let x = 11.5; x < 23; x += 1.5) disc(x, 5.6, 0.32, '#9b7248');
  for (const x of [12.5, 15.5, 18.5, 21.5]) disc(x, 4.5, 0.2, '#e8dfc8', '#666', 2);

  // Round tables.
  function table(x: number, y: number, seats: number, turn: number): void {
    for (let i = 0; i < seats; i++) {
      const a = turn + (i * Math.PI * 2) / seats;
      disc(x + Math.cos(a) * 1.55, y + Math.sin(a) * 1.55, 0.36, '#a97f52');
    }
    disc(x, y, 1.1, '#b98c57', '#4a3623', 5);
    disc(x, y, 0.85, 'transparent', 'rgb(74 54 35 / .4)', 2);
    for (let i = 0; i < 3; i++) disc(x + between(-0.6, 0.6), y + between(-0.6, 0.6), 0.16, '#ece5d3', '#666', 2);
  }
  table(14, 9, 4, 0.4);
  table(20, 10, 5, 0);
  table(15, 15.5, 5, 0.9);
  table(21, 16, 3, 0.2);
  // Long table with benches.
  rect(5, 16.5, 6, 1.5, '#b98c57', '#4a3623', 5);
  rect(5.3, 15.6, 5.4, 0.5, '#a97f52', '#4a3623');
  rect(5.3, 18.4, 5.4, 0.5, '#a97f52', '#4a3623');

  // Kitchen: oven, work table, sacks.
  rect(33, 2, 4, 2, '#a89186', '#4d4841', 4);
  disc(35, 3, 0.65, '#3b302a', '#222');
  disc(35, 3.1, 0.3, '#f08a24', 'transparent', 0);
  rect(28, 5, 5, 2, '#c39a66', '#4a3623', 4);
  disc(29, 6, 0.45, '#9aa0a6');
  disc(31.5, 5.8, 0.35, '#d98d5f');
  disc(30.4, 6.3, 0.28, '#8fb06a');
  for (const [x, y] of [[25.8, 2.8], [26.8, 2.7], [26, 3.8], [36.2, 8.9], [35.2, 9.1]] as const) disc(x, y, 0.48, '#d8c49a', '#7a6641');

  // Store room: barrels, crates, stairs down.
  function barrel(x: number, y: number): void {
    disc(x, y, 0.46, '#b07c48', '#43301d', 4);
    disc(x, y, 0.28, 'transparent', '#6b6259', 3);
  }
  for (const [x, y] of [[25.7, 18.3], [26.7, 18.4], [27.7, 18.3], [25.7, 17.3], [26.8, 17.4], [22.6, 2.6], [23.6, 2.6], [23.6, 3.6]] as const) barrel(x, y);
  function crate(x: number, y: number): void {
    rect(x, y, 1, 1, '#c9a46a', '#5a4327', 4);
    g.beginPath();
    g.moveTo(x * S, y * S);
    g.lineTo((x + 1) * S, (y + 1) * S);
    g.moveTo((x + 1) * S, y * S);
    g.lineTo(x * S, (y + 1) * S);
    g.stroke();
  }
  crate(29, 18);
  crate(30, 18);
  crate(29, 17);
  crate(27, 11);
  rect(33, 15, 4, 5, '#8f8a82', '#4d4841', 4);
  for (let i = 0; i < 8; i++) rect(33, 15 + i * 0.625, 4, 0.625, `hsl(30 6% ${62 - i * 6}%)`, '#4d4841', 2);

  // Grid, over floors and furniture, so a mini can be lined up anywhere.
  g.strokeStyle = 'rgb(45 35 25 / .38)';
  g.lineWidth = 2;
  g.beginPath();
  for (let x = 0; x <= 40; x++) {
    g.moveTo(x * S, 0);
    g.lineTo(x * S, 22 * S);
  }
  for (let y = 0; y <= 22; y++) {
    g.moveTo(0, y * S);
    g.lineTo(40 * S, y * S);
  }
  g.stroke();

  // Walls, centred on grid lines, with gaps for doors.
  function wall(x1: number, y1: number, x2: number, y2: number): void {
    g.strokeStyle = '#3f3a35';
    g.lineWidth = 18;
    g.lineCap = 'square';
    g.beginPath();
    g.moveTo(x1 * S, y1 * S);
    g.lineTo(x2 * S, y2 * S);
    g.stroke();
  }
  wall(3, 2, 37, 2);
  wall(3, 20, 37, 20);
  wall(37, 2, 37, 20);
  wall(3, 2, 3, 10);
  wall(3, 12, 3, 20);
  wall(25, 2, 25, 6);
  wall(25, 8, 25, 13);
  wall(25, 15, 25, 20);
  wall(25, 10, 31, 10);
  wall(33, 10, 37, 10);
  // Doors, standing open.
  rect(3, 10, 1.6, 0.22, '#9b6b3a', '#43301d', 2);
  rect(25, 6, 1.6, 0.22, '#9b6b3a', '#43301d', 2);
  rect(25, 13, 1.6, 0.22, '#9b6b3a', '#43301d', 2);
  rect(31, 10, 0.22, 1.6, '#9b6b3a', '#43301d', 2);

  return canvas.toDataURL('image/png');
}

const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  const url = await page.evaluate(draw);
  const png = Buffer.from(url.slice(url.indexOf(',') + 1), 'base64');
  await writeFile(new URL('sample.png', import.meta.url), png);
} finally {
  await browser.close();
}
