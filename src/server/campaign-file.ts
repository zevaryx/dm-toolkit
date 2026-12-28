/** The format of a campaign file: a header with the rows as JSON, then the pictures and sounds. */

export const MAGIC = 'DMTKCAMP';
/** Another number means that older apps cannot read the file. */
export const FORMAT = 1;
export const MAX_HEADER_BYTES = 32 * 1024 * 1024;
export const HASH_BYTES = 32;

export interface FileHeader {
  /** The version of the database that the rows come from. */
  schema: number; madeAt: string;
  /** Per table the columns, then the rows in rowid order. BLOB as base64. */
  tables: Record<string, { columns: string[]; rows: (string | number | null)[][] }>;
  /** In the order in which their bytes follow. `id`: picture_id, or sound.ref. */
  files: { kind: 'map' | 'handout' | 'portrait' | 'sound'; id: string; bytes: number }[];
}

// The rest of this file is for package F.
