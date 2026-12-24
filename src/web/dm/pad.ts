/** Eight arrow buttons: for the map, a token, the table view and the fit corners. */
const DIRECTIONS = [
  { name: 'Up left', dx: -1, dy: -1, angle: -45 }, { name: 'Up', dx: 0, dy: -1, angle: 0 },
  { name: 'Up right', dx: 1, dy: -1, angle: 45 }, { name: 'Left', dx: -1, dy: 0, angle: -90 },
  { name: 'Right', dx: 1, dy: 0, angle: 90 }, { name: 'Down left', dx: -1, dy: 1, angle: -135 },
  { name: 'Down', dx: 0, dy: 1, angle: 180 }, { name: 'Down right', dx: 1, dy: 1, angle: 135 },
];
const HOLD_MS = 400;
const REPEAT_MS = 100;
const SVG = 'http://www.w3.org/2000/svg';

function arrow(angle: number): SVGSVGElement {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(SVG, 'path');
  path.setAttribute('d', 'M12 20V5M5 12l7-7 7 7');
  path.setAttribute('fill', 'none');
  path.setAttribute('stroke', 'currentColor');
  path.setAttribute('stroke-width', '2.5');
  path.setAttribute('transform', `rotate(${angle} 12 12)`);
  svg.append(path);
  return svg;
}

/** `press` is called once per tap or key press; with `repeat`, also while a button is held. */
export function buildPad(
  container: HTMLElement,
  press: (dx: number, dy: number) => void,
  { repeat }: { repeat: boolean },
): HTMLButtonElement[] {
  return DIRECTIONS.map(({ name, dx, dy, angle }) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.setAttribute('aria-label', name);
    b.append(arrow(angle));
    // Keep the 3x3 shape: the middle cell stays empty.
    b.style.gridArea = `${dy + 2} / ${dx + 2}`;
    if (repeat) {
      let timer = 0;
      const stop = (): void => window.clearTimeout(timer);
      const again = (): void => {
        if (b.disabled || !b.isConnected || b.offsetParent === null) return;
        press(dx, dy);
        timer = window.setTimeout(again, REPEAT_MS);
      };
      b.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        stop();
        press(dx, dy);
        timer = window.setTimeout(again, HOLD_MS);
      });
      for (const type of ['pointerup', 'pointercancel', 'pointerleave', 'blur']) {
        b.addEventListener(type, stop);
      }
      b.addEventListener('contextmenu', (e) => e.preventDefault());
      // Pointer presses are handled above; a click with no detail comes from the keyboard.
      b.addEventListener('click', (e) => {
        if (e.detail === 0) press(dx, dy);
      });
    } else {
      b.addEventListener('click', () => press(dx, dy));
    }
    container.append(b);
    return b;
  });
}
