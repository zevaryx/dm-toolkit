/** What the table was last told: tile addresses, public token ids, and whether anything changed. */
import type { Fit, Measure, TableActivity, TableView } from '../shared/protocol.ts';
import { emptySet } from '../shared/squares.ts';
import { isVisible, newId } from './campaign.ts';
import type { CampaignState, MapRow } from './campaign.ts';
import type { ShownMap, Tiles } from './tiles.ts';
import { tableView } from './views.ts';
import type { TableParts } from './views.ts';

export interface TableInput {
  state: CampaignState; measure: Measure | null; fit: Fit | null; activity: TableActivity;
}
export interface TableFeed {
  /** Call after every change, before any view is sent. Old tile addresses are dead afterwards. */
  update(input: TableInput): void;
  /** Its `rev` rises only when the content changes, passing time not counted. */
  view(activity: TableActivity): TableView;
  /** Only ids in the latest view are known. */
  tokenIdOf(publicId: string): string | null;
  /** Makes the next update a map switch, even for the same map. */
  forget(): void;
}

export function tableMapOf(state: CampaignState): MapRow {
  const map = state.maps.find((m) => m.id === state.campaign.tableMapId);
  if (!map) throw new Error('The map at the table is missing.');
  return map;
}

/** One hidden square. Showing it between two maps makes `tiles` drop everything it had. */
const NOTHING: ShownMap = {
  mapId: '', pictureId: '', gridId: '', cols: 1, rows: 1, tilePx: 8, revealed: emptySet(1, 1),
};

export function createTableFeed(tiles: Tiles): TableFeed {
  let publicIds = new Map<string, string>();
  let gridId = '';
  let shown: { key: string; tiles: (string | null)[] } = { key: '', tiles: [] };
  let parts: TableParts | null = null;
  let content = '';
  let rev = 0;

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
  function nameTokens(state: CampaignState, map: MapRow): TableParts['tokens'] {
    const visible = (state.tokens.get(map.id) ?? []).filter((token) => isVisible(token, map));
    const named = visible.map((token) => ({ publicId: publicIds.get(token.id) ?? newId(), token }));
    publicIds = new Map(named.map(({ publicId, token }) => [token.id, publicId]));
    return named;
  }

  return {
    update({ state, measure, fit, activity }) {
      const map = tableMapOf(state);
      if (parts?.map !== map) showTiles(map); // the state is read again after each commit
      parts = {
        rev: 0, map, key: shown.key, tiles: shown.tiles, tokens: nameTokens(state, map), measure,
        playersMayMove: state.campaign.playersMayMove, fit, activity,
      };
      const timeless = activity.kind === 'test' ? { ...activity, endsInMs: 0 } : activity;
      const next = JSON.stringify(tableView({ ...parts, activity: timeless }));
      if (next === content) return;
      content = next;
      rev += 1;
    },
    view(activity) {
      if (!parts) throw new Error('Nothing is at the table yet.');
      return tableView({ ...parts, rev, activity });
    },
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
