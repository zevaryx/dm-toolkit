/** Small DOM helpers for the table page. */
export function byId<T extends Element>(id: string, type: new () => T): T {
  const element = document.getElementById(id);
  if (!(element instanceof type)) throw new Error(`Missing #${id}`);
  return element;
}

export const el = (id: string): HTMLElement => byId(id, HTMLElement);

export function setText(element: Element, text: string): void {
  if (element.textContent !== text) element.textContent = text;
}
