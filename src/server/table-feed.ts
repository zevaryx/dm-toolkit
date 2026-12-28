/** What the table and the phones were last told: tile addresses, public token ids, and whether anything changed. */
import type { Fit, GameView, Measure, SoundOut, TableActivity, TableHandout, TableView } from '../shared/protocol.ts';
import { emptySet } from '../shared/squares.ts';
import { tableTurn } from './campaign-fight.ts';
import { isVisible, newId, tableMapOf } from './campaign.ts';
import type { CampaignState, MapRow, TokenRow } from './campaign.ts';
import type { ShownMap, Tiles } from './tiles.ts';
import { gameView, silentOut, tableView } from './views.ts';
import type { TableParts } from './views.ts';

export interface TableInput {
  state: CampaignState; measure: Measure | null; fit: Fit | null; activity: TableActivity; textBothSides: boolean;
  /** The table that plays, and what it hears. */
  sounding: { clientId: string | null; out: SoundOut };
  /** The one that is up, under its address. */
  handout: TableHandout | null;
  /** The picture that players get: the address of a portrait, or a starter id. */
  artOf(token: Pick<TokenRow, 'art' | 'portraitId'>): string;
}
export interface TableFeed {
  /** Call after every change, before any view is sent. Old tile addresses are dead afterwards. */
  update(input: TableInput): void;
  /**
   * `sound` is null for a table that does not play. `rev` rises only when the content for that kind
   * of table changes, passing time not counted.
   */
  view(activity: TableActivity, sound: SoundOut | null): TableView;
  /** For the phone that plays this token. */
  player(own: { tokenId: string; name: string; art: string }): Omit<GameView, 'rev'>;
  /** Of the map in the latest view. */
  mapKey(): string;
  /** Only ids in the latest view are known. */
  tokenIdOf(publicId: string): string | null;
  /** Makes the next update a map switch, even for the same map. */
  forget(): void;
}

/** One hidden square. Showing it between two maps makes `tiles` drop everything it had. */
const NOTHING: ShownMap = {
  mapId: '', pictureId: '', gridId: '', cols: 1, rows: 1, tilePx: 8, revealed: emptySet(1, 1),
};

/** Without the positions, which move by themselves. */
function timelessSound(out: SoundOut): SoundOut {
  return {
    ...out,
    music: out.music && { ...out.music, atMs: 0 },
    ambience: out.ambience.map((item) => ({ ...item, atMs: 0 })),
    effects: out.effects.map((effect) => ({ ...effect, ageMs: 0 })),
    video: out.video && { ...out.video, atMs: 0 },
  };
}

export function createTableFeed(tiles: Tiles): TableFeed {
  let publicIds = new Map<string, string>();
  /** The private id of the token whose turn the table shows. */
  let turnTokenId: string | null = null;
  let gridId = '';
  let shown: { key: string; tiles: (string | null)[] } = { key: '', tiles: [] };
  let parts: Omit<TableParts, 'rev' | 'sound'> | null = null;
  /**
   * One for the table that plays, one for all others. They share the counter, and a table that takes
   * over gets a new number, so nobody sees `rev` stay or go down when the content changes.
   */
  const versions = { sounding: { content: '', rev: 0 }, silent: { content: '', rev: 0 } };
  let lastRev = 0;
  let player: string | null = null;

  function showTiles(map: MapRow): void {
    if (!map.play) throw new Error('The map at the table has no grid.');
    const { play } = map;
    shown = tiles.show({
      mapId: map.id, pictureId: map.picture.pictureId, gridId: play.gridId,
      cols: play.grid.cols, rows: play.grid.rows, tilePx: play.tilePx, revealed: play.revealed,
    });
    if (gridId !== play.gridId) publicIds = new Map(); // a new map or grid
    gridId = play.gridId;
  }

  /** Keeps the ids of tokens that stay visible. One that comes back gets a new id. */
  function nameTokens(state: CampaignState, map: MapRow, artOf: TableInput['artOf']): TableParts['tokens'] {
    const visible = (state.tokens.get(map.id) ?? []).filter((token) => isVisible(token, map));
    const named = visible.map((token) => ({
      publicId: publicIds.get(token.id) ?? newId(), token: { ...token, art: artOf(token) },
    }));
    publicIds = new Map(named.map(({ publicId, token }) => [token.id, publicId]));
    return named;
  }

  /** With the public id. Call after nameTokens. */
  function turnFor(state: CampaignState): TableParts['turn'] {
    const turn = tableTurn(state);
    const { fight } = state;
    turnTokenId = (turn && fight?.entries.find(({ id }) => id === fight.shownId)?.tokenId) ?? null;
    if (!turn || 'name' in turn) return turn;
    const publicId = publicIds.get(turn.tokenId);
    return publicId === undefined ? null : { tokenId: publicId };
  }

  return {
    update({ state, measure, fit, activity, textBothSides, sounding, handout, artOf }) {
      const map = tableMapOf(state);
      if (parts?.map !== map) showTiles(map); // the state is read again after each commit
      const base = {
        map, key: shown.key, tiles: shown.tiles, tokens: nameTokens(state, map, artOf), measure,
        playersMayMove: state.campaign.playersMayMove, fit, activity, textBothSides,
        showBloodied: state.campaign.showBloodied, turn: turnFor(state), handout,
      };
      parts = base;
      const timeless = activity.kind === 'test' ? { ...activity, endsInMs: 0 } : activity;
      const contentWith = (sound: SoundOut): string =>
        JSON.stringify(tableView({ ...base, rev: 0, activity: timeless, sound }));
      const isNewPlayer = player !== sounding.clientId;
      player = sounding.clientId;
      const next = lastRev + 1;
      for (const [version, content] of [
        [versions.silent, contentWith(silentOut())],
        [versions.sounding, contentWith(timelessSound(sounding.out))],
      ] as const) {
        if (content === version.content && !(isNewPlayer && version === versions.sounding)) continue;
        version.content = content;
        version.rev = next;
        lastRev = next;
      }
    },
    view(activity, sound) {
      if (!parts) throw new Error('Nothing is at the table yet.');
      const { rev } = sound ? versions.sounding : versions.silent;
      return tableView({ ...parts, rev, activity, sound: sound ?? silentOut() });
    },
    player({ tokenId, name, art }) {
      if (!parts) throw new Error('Nothing is at the table yet.');
      return gameView(parts, {
        publicId: publicIds.get(tokenId) ?? null, name, art, hasTurn: tokenId === turnTokenId,
      });
    },
    mapKey: () => shown.key,
    tokenIdOf(publicId) {
      for (const [id, known] of publicIds) if (known === publicId) return id;
      return null;
    },
    forget() {
      tiles.show(NOTHING);
      publicIds = new Map();
      parts = null;
    },
  };
}
