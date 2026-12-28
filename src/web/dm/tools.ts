/** Which tool is on, the action bar it shows, and the keys that work while the map has focus. */
import type { Point, Square } from '../../shared/protocol.ts';
import type { Gesture } from '../common/gestures.ts';
import type { DmContext } from './context.ts';
import { announce, el } from './dom.ts';
import type { MapStage } from './stage.ts';

export const NOT_SENT = 'Not sent. Try again.';
export const NOT_AT_TABLE = 'This map is not at the table.';
export const UNLOCK_FIRST = 'Unlock the table view first.';
const PAN_PX = 80;
const FAR_PAN_PX = 320;

export type ToolName = 'move' | 'measure' | 'areas' | 'table';

export interface MapParts { ctx: DmContext; stage: MapStage }

/** What a tool does with the map while it is on. */
export interface Tool {
  press(at: Point): Gesture;
  /** An arrow key. */
  arrow(dx: number, dy: number, shift: boolean): void;
  /** Any other key. True if the tool used it. */
  key?(key: string): boolean;
  /** Esc: true if there was a selection to clear. */
  clear(): boolean;
  /** Another tool is chosen, or another map is open. */
  leave(): void;
  render(): void;
}

export interface Tools {
  current(): ToolName;
  /** Back to Move with nothing selected, as when a map is opened. */
  reset(): void;
  render(): void;
}

/** What the arrow keys and the pad do in the Move tool. */
export function panMap(stage: MapStage, dx: number, dy: number, shift = false): void {
  const px = shift ? FAR_PAN_PX : PAN_PX;
  stage.pan(-dx * px, -dy * px);
}

const isTool = (name: string | undefined): name is ToolName =>
  name === 'move' || name === 'measure' || name === 'areas' || name === 'table';

/** The map as the DM sees it is not the one that the players see. */
export function isAtTable(ctx: DmContext): boolean {
  const view = ctx.view();
  return view !== null && view.tableView.mapId === view.open.id;
}

/** "column 3, row 4", counted from 1. */
export const describe = ({ col, row }: Square): string => `column ${col + 1}, row ${row + 1}`;

export function createTools({ stage, ctx }: MapParts, tools: Record<ToolName, Tool>): Tools {
  const buttons = [...el('tools').querySelectorAll('button')];
  const panels = [...el('action-bar').querySelectorAll<HTMLElement>('.tool-panel')];
  const map = el('map-focus');
  let name: ToolName = 'move';

  function render(): void {
    const hasGrid = stage.grid() !== null;
    for (const b of buttons) {
      b.setAttribute('aria-pressed', String(b.dataset['tool'] === name));
      b.disabled = !stage.ready() || (b.dataset['tool'] !== 'move' && !hasGrid);
    }
    for (const panel of panels) panel.hidden = panel.dataset['tool'] !== name;
    el('viewport').dataset['cursor'] = name === 'move' ? 'pan' : name === 'table' ? 'move' : 'cross';
    for (const tool of Object.values(tools)) tool.render();
  }

  function choose(next: ToolName): void {
    if (next === name) return;
    stage.cancelDrag();
    const before = tools[name];
    name = next;
    before.leave();
    render();
    announce(buttons.find((b) => b.dataset['tool'] === next)?.textContent?.trim() ?? '');
  }

  for (const b of buttons) {
    b.addEventListener('click', () => {
      const wanted = b.dataset['tool'];
      if (isTool(wanted)) choose(wanted);
    });
  }
  stage.onPress((at) => tools[name].press(at));
  stage.onReady(render);
  ctx.onChange(render);

  map.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey || !stage.ready()) return;
    const zoom = ({ '+': 'in', '=': 'in', '-': 'out', '0': 'whole' } as const)[e.key];
    const delta = {
      ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1],
    }[e.key];
    if (zoom) stage.zoom(zoom);
    else if (delta) tools[name].arrow(delta[0] ?? 0, delta[1] ?? 0, e.shiftKey);
    else if (!tools[name].key?.(e.key)) return;
    e.preventDefault();
  });
  map.addEventListener('focus', () => tools[name].render());
  map.addEventListener('blur', () => tools[name].render());

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || el('app').hidden || el('app').hasAttribute('data-grid')) return;
    if (document.querySelector('dialog[open]')) return;
    // Esc in a panel belongs to the panel.
    if (e.defaultPrevented || (e.target instanceof Node && el('panel').contains(e.target))) return;
    if (stage.cancelDrag() || tools[name].clear()) return;
    choose('move');
  });

  function reset(): void {
    stage.cancelDrag();
    for (const tool of Object.values(tools)) tool.leave();
    name = 'move';
    render();
  }
  // Otherwise the arrow keys would still work the tool that was on.
  stage.onGridMode(reset);

  return {
    current: () => name,
    reset,
    render,
  };
}
