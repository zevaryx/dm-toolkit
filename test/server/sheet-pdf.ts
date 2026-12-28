/** Makes PDFs built like the ones from D&D Beyond, with invented values: form fields on the pages, and no list of them. */
import { deflateSync } from 'node:zlib';

/** An invented character. The scores are in the fields with `mod`, as D&D Beyond has them. */
export const SHEET: Readonly<Record<string, string>> = {
  CharacterName: 'Mirabel Thornwick Ashgrove', 'CLASS  LEVEL': 'Bard 3 / Fighter 2', AC: '15', MaxHP: '38', CurrentHP: '', TempHP: '--',
  Speed: '30 ft. (Walking)', Init: '+3', Passive1: '13',
  STR: '-1', STRmod: '8', DEX: '+3', 'DEXmod ': '16', CON: '+2', CONmod: '14', INT: '+0', INTmod: '10', WIS: '+1', WISmod: '12',
  CHA: '+4', CHamod: '18',
};

const escaped = (text: string): string => text.replace(/[()\\]/g, '\\$&');
export const literal = (text: string): string => `(${escaped(text)})`;
export const hex = (text: string): string => `<${Buffer.from(text, 'latin1').toString('hex')}>`;
/** UTF-16BE, as writers use for letters that Latin-1 does not have. */
export const utf16 = (text: string): string => `<FEFF${Buffer.from(text, 'utf16le').swap16().toString('hex')}>`;

export const widget = (name: string, value: string): string =>
  `<<\n/Type/Annot/Subtype/Widget/FT/Tx/F 4\n/Rect[10 20 110 40]\n/T${literal(name)}\n/V${/^[\w%]/.test(value) ? ' ' : ''}${value}\n>>`;

/** `objects` are numbered from 1. `trailer` goes into the trailer. */
export function pdf(objects: readonly string[], trailer = '/Root 1 0 R'): Buffer {
  const body = objects.map((text, i) => `${i + 1} 0 obj\n${text}\nendobj\n`).join('');
  return Buffer.from(`%PDF-1.4\n%\xd3\xf4\xcc\xe1\n${body}xref\n0 1\n0000000000 65535 f \ntrailer\n<<${trailer}>>\nstartxref\n0\n%%EOF\n`, 'latin1');
}

export function stream(about: string, bytes: Uint8Array): string {
  return `<<${about}/Length ${bytes.length}>>\nstream\n${Buffer.from(bytes).toString('latin1')}\nendstream`;
}
/** Objects from number `first` on, in one packed object. */
export function packed(objects: readonly string[], first = 100): string {
  let at = 0;
  const places = objects.map((text, i) => {
    const place = `${first + i} ${at}`;
    at += text.length + 1;
    return place;
  }).join(' ');
  const text = `${places}\n${objects.join('\n')}\n`;
  return stream(`/Type/ObjStm/N ${objects.length}/First ${places.length + 1}/Filter/FlateDecode`, deflateSync(Buffer.from(text, 'latin1')));
}

const CATALOG = '<</Type/Catalog/Pages 2 0 R>>';
const PAGES = '<</Type/Pages/Kids[]/Count 0>>';
const PICTURE = stream('/Filter/FlateDecode', deflateSync(Buffer.from('0 0 m (not a field) Tj')));

/** A sheet with these fields in place of those of `SHEET`. Undefined leaves a field out. */
export function sheetPdf(changes: Readonly<Record<string, string | undefined>> = {}, write: (value: string) => string = literal): Buffer {
  const fields = Object.entries({ ...SHEET, ...changes });
  return pdf([CATALOG, PAGES, PICTURE, ...fields.flatMap(([name, value]) => (value === undefined ? [] : [widget(name, write(value))]))]);
}
/** The same fields, with nothing readable outside a packed object. */
export const packedSheet = (): Buffer =>
  pdf([CATALOG, PAGES, packed(Object.entries(SHEET).map(([name, value]) => widget(name, literal(value))))]);
