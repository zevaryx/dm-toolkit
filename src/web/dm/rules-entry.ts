/** Draws an entry of the rules. All of its text goes in as text, never as HTML. */
import type { Block, Inline, RulesEntry } from '../../shared/rules.ts';
import { h } from './panel-ui.ts';

const ABILITIES = [
  ['Str', 'Strength'], ['Dex', 'Dexterity'], ['Con', 'Constitution'],
  ['Int', 'Intelligence'], ['Wis', 'Wisdom'], ['Cha', 'Charisma'],
] as const;

/** `+2` or `−1`. */
export const signed = (n: number): string => (n < 0 ? `\u2212${-n}` : `+${n}`);
/** Shown in one way and read out in another. */
const spokenAs = (shown: string, spoken: string): HTMLElement[] =>
  [h('span', { 'aria-hidden': 'true' }, shown), h('span', { class: 'sr' }, spoken)];
const signedNumber = (n: number): HTMLElement[] => spokenAs(signed(n), `${n < 0 ? 'minus' : 'plus'} ${Math.abs(n)}`);

/** A dash before a number is a minus, which screen readers say. */
const withMinus = (text: string): string => text.replace(/(^|[\s(/])[-\u2013](?=\d)/g, '$1\u2212');

function drawInline(parts: readonly Inline[], openEntry: (id: string) => void): (Node | string)[] {
  return parts.map((part) => {
    if (typeof part === 'string') return withMinus(part);
    if ('b' in part) return h('strong', {}, ...drawInline(part.b, openEntry));
    if ('i' in part) return h('em', {}, ...drawInline(part.i, openEntry));
    const link = h('button', { type: 'button', class: 'rules-link' }, part.text);
    link.addEventListener('click', () => openEntry(part.to));
    return link;
  });
}

/** Takes the focus only while there is something to scroll to. */
const wide = new ResizeObserver((changes) => {
  for (const { target } of changes) {
    if (target.scrollWidth > target.clientWidth) target.setAttribute('tabindex', '0');
    else target.removeAttribute('tabindex');
  }
});

/** `openEntry` gets the id behind a link. `name` is for a table without a name of its own. */
export function drawBlocks(blocks: readonly Block[], openEntry: (id: string) => void, name = 'Table'): HTMLElement[] {
  const inline = (parts: readonly Inline[]): (Node | string)[] => drawInline(parts, openEntry);
  return blocks.map((block) => {
    if ('h' in block) return h('h3', {}, block.h);
    if ('p' in block) return h('p', {}, ...inline(block.p));
    if ('list' in block) return h('ul', {}, ...block.list.map((item) => h('li', {}, ...inline(item))));
    const { name: caption, head, rows } = block.table;
    const box = h('div', { class: 'rules-table', role: 'region', 'aria-label': caption || `${name}, table` }, h('table', {},
      caption ? h('caption', {}, caption) : null,
      h('thead', {}, h('tr', {}, ...head.map((cell) => h('th', { scope: 'col' }, ...inline(cell))))),
      h('tbody', {}, ...rows.map((row) => h('tr', {}, ...row.map((cell) => h('td', {}, ...inline(cell))))))));
    wide.observe(box);
    return box;
  });
}

const fact = (label: string, ...value: (Node | string)[]): HTMLElement =>
  h('div', {}, h('dt', {}, label), ' ', h('dd', {}, ...value));

function drawMonster(monster: NonNullable<RulesEntry['monster']>): HTMLElement[] {
  return [
    h('dl', { class: 'rules-top' },
      fact('Armor class', monster.ac), fact('Hit points', `${monster.hp} (${withMinus(monster.dice)})`),
      fact('Speed', monster.speed), fact('Initiative', ...signedNumber(monster.initiative))),
    h('dl', { class: 'rules-abilities' }, ...ABILITIES.map(([short, name], i) => {
      const score = monster.abilities[i] ?? 10;
      return h('div', {}, h('dt', {}, ...spokenAs(short, name)),
        h('dd', {}, h('span', {}, String(score)), ' ', ...signedNumber(Math.floor((score - 10) / 2))));
    })),
  ];
}

/** Everything of an entry but its name. */
export function drawEntry(entry: RulesEntry, openEntry: (id: string) => void): HTMLElement[] {
  const { monster, facts, body, line, name } = entry;
  return [
    h('p', { class: 'rules-kind' }, monster ? monster.kind : line),
    ...(monster ? drawMonster(monster) : []),
    ...(facts.length > 0
      ? [h('dl', { class: 'rules-facts' }, ...facts.map(([label, value]) => fact(label, ...drawInline(value, openEntry))))] : []),
    ...drawBlocks(body, openEntry, name),
  ];
}
