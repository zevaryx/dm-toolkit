/** What the parts of the DM page share. See section 12 of docs/design/phase-2.md. */
import type { Camera, Size } from '../../shared/camera.ts';
import type { DmView, NotePlace, RulesRef, Square } from '../../shared/protocol.ts';
import type { Ask } from './fit.ts';
import type { IconName } from './panel-ui.ts';

export type Tab = 'map' | 'tokens' | 'fight' | 'sound' | 'maps' | 'setup';
export interface Stage {
  viewport(): Size; camera(): Camera; setCamera(c: Camera): void;
  onDraw(run: () => void): void;            // after each camera, size or view change
  readonly overlay: SVGSVGElement;          // covers the viewport, CSS px, for the grid steps
  setGridMode(on: boolean): void;           // hides tokens, areas and tools
}
/** `label`: the accessible name, where it says more than the words. It contains them. */
export interface MessageAction {
  text: string; label?: string; icon: IconName; run(): void;
  /** Why it is off just now, or ''. Asked again with each new view. */
  whyOff?(): string;
}
export interface DmContext {
  send: Ask; view(): DmView | null; live(): boolean;
  onChange(run: () => void): void;          // new view, or live changed
  openMap(mapId: string): void;             // remembers the wanted map
  serverNow(): number;                      // for the time of a tap
  middleSquare(): Square;                   // nearest square to the middle of this screen
  showTab(tab: Tab): void;                  // closes the small screen that is open
  openHitPoints(tokenIds: readonly string[], halfIds?: readonly string[]): void;
  openNote(at: NotePlace): void;
  openPhones(): void;
  editToken(tokenId: string): void;         // its details, in the Tokens tab
  openRules(ref: RulesRef | null): void;    // an entry, or the list
  openStatBlock(tokenId: string): void;
  openCharacter(tokenId: string): void;
  addMonster(ref: RulesRef): void;          // Add token, in the Tokens tab, filled in from this entry
  /** At the top, on every tab, for 10 s. Read out too, and never takes the focus. */
  message(text: string, actions?: readonly MessageAction[]): void;
  stage: Stage;
}
