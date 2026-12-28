/** Small DOM helpers for the pages that draw the map for players. */
const SVG = 'http://www.w3.org/2000/svg';

export function byId<T extends Element>(id: string, type: new () => T): T {
  const element = document.getElementById(id);
  if (!(element instanceof type)) throw new Error(`Missing #${id}`);
  return element;
}

export const el = (id: string): HTMLElement => byId(id, HTMLElement);

export function setText(element: Element, text: string): void {
  if (element.textContent !== text) element.textContent = text;
}

export type Attributes = Record<string, string | number>;

export function shape<K extends keyof SVGElementTagNameMap>(
  tag: K, attributes: Attributes, content?: string | SVGElement[],
): SVGElementTagNameMap[K] {
  const element = document.createElementNS(SVG, tag);
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, String(value));
  if (typeof content === 'string') element.textContent = content;
  else if (content) element.append(...content);
  return element;
}
