/** What the DM page says about scenes: what Start did, and which scenes use something that is deleted. */
import type { DmScene, DmView, ErrorCode, StartReport, UndoReport } from '../../shared/protocol.ts';
import { errorText, nameList } from './panel-ui.ts';
import { tableProblem } from './sound-parts.ts';
import { FULL_MAP } from './token-fields.ts';

const ALL_HIDDEN = 'Everything on this map is hidden. Use Areas to reveal part of it.';
/** More names than this do not help. */
const MOST_NAMES = 3;

/** `Kira is`, `Kira and Tom are`. */
const areWords = (names: readonly string[]): string => `${nameList(names)} ${names.length === 1 ? 'is' : 'are'}`;

// ---- Before something is deleted

/** Added to the question. Empty if no scene uses the map. */
export function scenesOnMap(view: DmView | null, mapId: string): string {
  const count = view?.scenes.list.filter((scene) => scene.mapId === mapId).length ?? 0;
  if (count === 0) return '';
  return count === 1 ? '1 scene uses it and will need another map.' : `${count} scenes use it and will need another map.`;
}

function usedIn(scenes: readonly DmScene[] = []): string {
  if (scenes.length === 0) return '';
  if (scenes.length > MOST_NAMES) return `It is used in ${scenes.length} scenes.`;
  return `It is used in the ${scenes.length === 1 ? 'scene' : 'scenes'} ${nameList(scenes.map(({ name }) => `"${name}"`))}.`;
}
export const scenesWithSound = (view: DmView | null, soundId: string): string => usedIn(view?.scenes.list
  .filter(({ sound }) => sound !== null && (sound.musicId === soundId || sound.ambienceIds.includes(soundId))));
export const scenesWithHandout = (view: DmView | null, handoutId: string): string =>
  usedIn(view?.scenes.list.filter((scene) => scene.handoutId === handoutId));

// ---- After Start

function soundWords(view: DmView, error: ErrorCode): string {
  if (error !== 'no-output') return `The sound did not change. ${errorText(error)}`;
  const { sounds, table } = view.sound.outputs;
  // With the other sounds ready, it is a video that is shown on the table.
  if (sounds.where !== 'table' && sounds.state !== 'ready') return `The sound did not change. ${errorText(error)}`;
  return table === 'away' ? 'The sound did not change: the table computer is not connected.'
    : `The sound did not change. ${tableProblem(table, 'Sound', '')}`;
}

function missingWords(count: number, names: readonly string[]): string {
  if (count === 0) return '';
  // A sound that was deleted has no name any more.
  if (names.length === count) {
    return `${nameList(names.map((name) => `"${name}"`))} ${count === 1 ? 'is missing and was' : 'are missing and were'} left out.`;
  }
  return count === 1 ? '1 sound is missing and was left out.' : `${count} sounds are missing and were left out.`;
}

/** What went wrong with the sound, or nothing. */
const aboutSound = (view: DmView, { sound, missingSounds }: UndoReport, missingNames: readonly string[]): string[] =>
  [sound === 'changed' || sound === 'unchanged' ? '' : soundWords(view, sound), missingWords(missingSounds, missingNames)];

/** `view`: after the Undo. The map is back in any case. */
export const undoWords = (view: DmView, name: string, undo: UndoReport): string =>
  [`The start of "${name}" was undone.`, ...aboutSound(view, undo, [])].filter(Boolean).join(' ');

/** What the DM may want to put right after a start, or ''. `view` and `missingNames` as below. */
export function startWarnings(view: DmView, start: StartReport, missingNames: readonly string[]): string {
  const { hidden, tooBig, noRoom, handoutMissing } = start;
  const atTable = view.maps.find(({ id }) => id === view.tableView.mapId);
  return [
    atTable?.revealedCount === 0 ? ALL_HIDDEN
      : hidden.length > 0 ? `${areWords(hidden)} in a hidden area.` : '',
    tooBig.length > 0 ? `Too big for this map: ${tooBig.join(', ')}.` : '',
    noRoom.length > 0 ? `No room for ${nameList(noRoom)}. ${FULL_MAP}` : '',
    ...aboutSound(view, start, missingNames),
    handoutMissing ? 'The handout is missing and was not shown.' : '',
  ].filter(Boolean).join(' ');
}

/** `view`: after the start. `missingNames`: of the scene's sounds whose files are gone. */
export const startWords = (view: DmView, name: string, start: StartReport, missingNames: readonly string[]): string => [
  `"${name}" started.`, start.cameAlong.length > 0 ? `${nameList(start.cameAlong)} came along.` : '',
  startWarnings(view, start, missingNames),
].filter(Boolean).join(' ');
