/** What the Setup tab adds: the rules edition, what players see of hit points, and backups. */
import type { BackupInfo, Edition } from '../../shared/protocol.ts';
import type { DmContext } from './context.ts';
import { ask, setText } from './dom.ts';
import {
  choice, createNote, errorLine, errorText, h, keyedList, LOCKED, oneAtATime, pressButton, toggle, uid,
} from './panel-ui.ts';
import type { Row } from './panel-ui.ts';

const SHOWN_AT_FIRST = 5;
const REASONS: Record<BackupInfo['reason'], string> = {
  'before-update': 'Before update', 'before-restore': 'Before restore', 'before-import': 'Before import',
  'made-by-you': 'Made by you',
};
export const CONNECTION_LOST = 'The connection was lost. Check the maps before you try again.';

/** As in "3 May, 19:40", with the year only when it is not this one. */
export function backupTime(madeAt: string, now = new Date()): string {
  const made = new Date(madeAt);
  const sameYear = made.getFullYear() === now.getFullYear();
  const day = made.toLocaleDateString('en-GB', {
    day: 'numeric', month: 'long', ...(sameYear ? {} : { year: 'numeric' }),
  });
  return `${day}, ${made.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}`;
}

export function createCampaignPanel(campaignHost: HTMLElement, backupsHost: HTMLElement, ctx: DmContext): void {
  const editionError = errorLine();
  let settingEdition = 0;
  const edition = choice<Edition>('Rules edition',
    [{ value: '2024', text: '2024' }, { value: '2014', text: '2014' }], 'pn-segments', (value) => {
      setText(editionError, '');
      settingEdition += 1;
      void ctx.send({ name: 'campaign.edition', edition: value }).then((result) => {
        settingEdition -= 1;
        if (!result.ok) setText(editionError, errorText(result.error));
        update();
      });
    });
  const bloodiedError = errorLine();
  const bloodied = toggle('Show Bloodied to players', async (shown) => {
    setText(bloodiedError, '');
    const result = await ctx.send({ name: 'campaign.bloodied', shown });
    if (!result.ok) setText(bloodiedError, errorText(result.error));
  });
  const bloodiedBox = h('div', { class: 'pn-bloodied' }, bloodied.element,
    h('p', { class: 'pn-hint' }, 'Adds the word Bloodied to tokens at half their hit points or fewer.'), bloodiedError);
  campaignHost.append(h('h3', {}, 'Campaign'), edition.element,
    h('p', { class: 'pn-hint' }, 'Rules shows this edition. Monsters you already added keep theirs. '
      + 'Distances are the same in both.'), editionError, bloodiedBox);

  const note = createNote(backupsHost);
  const problem = errorLine();
  const locked = h('p', { class: 'pn-hint', id: uid() }, LOCKED);
  const empty = h('p', { class: 'pn-empty' }, 'No backups yet. One is made before every update.');
  const list = h('ul', { class: 'pn-list' });
  let showAll = false;
  let restoring: string | null = null;

  const make = pressButton('Make backup now', { icon: 'backup' }, oneAtATime(async () => {
    note.clear();
    setText(problem, '');
    const result = await ctx.send({ name: 'backup.make' });
    if (result.ok) note.say('Backup made.');
    else {
      setText(problem, errorText(result.error, {
        'save-failed': 'Could not make a backup. Check the free disk space on the computer running the app.',
      }));
    }
  }));

  async function restore(backup: BackupInfo): Promise<void> {
    if (restoring !== null) return;
    note.clear();
    setText(problem, '');
    const question = `Go back to ${backupTime(backup.madeAt)}? Maps, tokens, characters, hit points, notes, the fight, handouts, `
      + 'scenes, hidden areas and sound pack switches return to that time, and the table may show a different map. Sound stops. A backup of now is made first.';
    if (!(await ask(question, 'Keep current', 'Restore'))) return;
    restoring = backup.id;
    update();
    const result = await ctx.send({ name: 'backup.restore', backupId: backup.id });
    restoring = null;
    update();
    if (result.ok) note.say('Backup restored.');
    else {
      setText(problem, errorText(result.error, {
        lost: CONNECTION_LOST, 'table-locked': LOCKED,
        'save-failed': 'Could not restore. Nothing was changed.', stale: 'Could not restore. Nothing was changed.',
        busy: 'Could not restore. Nothing was changed. Finish the table fit, load test or upload first.',
      }));
    }
  }

  function backupRow(backup: BackupInfo): Row<BackupInfo> {
    const when = backupTime(backup.madeAt);
    const words = h('span', {}, 'Restore');
    const button = h('button', { type: 'button', class: 'pn-button' }, words);
    button.addEventListener('click', () => void restore(backup));
    return {
      element: h('li', { class: 'pn-backup' }, h('span', { class: 'pn-row-text' },
        h('span', { class: 'pn-name' }, when), h('span', { class: 'pn-detail' }, REASONS[backup.reason])), button),
      update() {
        const isRestoring = restoring === backup.id;
        const isLocked = ctx.view()?.tableView.locked ?? false;
        setText(words, isRestoring ? 'Restoring…' : 'Restore');
        button.setAttribute('aria-label', `${isRestoring ? 'Restoring…' : 'Restore'} ${when}`);
        button.disabled = !ctx.live() || isLocked;
        if (isLocked) button.setAttribute('aria-describedby', locked.id);
        else button.removeAttribute('aria-describedby');
      },
    };
  }
  const rows = keyedList<BackupInfo>(list, backupRow);
  const all = pressButton('Show all', { icon: 'more', look: 'quiet' }, () => {
    showAll = true;
    const next = ctx.view()?.backups[SHOWN_AT_FIRST];
    update();
    if (next) rows.row(next.id)?.element.querySelector('button')?.focus();
  });
  backupsHost.append(h('h3', {}, 'Backups'), make, note.element, problem, locked, empty, list, all);

  function update(): void {
    const view = ctx.view();
    if (!view) return;
    if (settingEdition === 0) edition.set(view.campaign.edition);
    for (const input of edition.inputs) input.disabled = !ctx.live();
    bloodied.set(view.campaign.showBloodied);
    bloodied.element.disabled = !ctx.live();
    make.disabled = !ctx.live();
    const { backups } = view;
    // A row being restored stays in sight when the backup made first pushes it down the list.
    rows.update(backups.filter((b, i) => showAll || i < SHOWN_AT_FIRST || b.id === restoring));
    locked.hidden = !view.tableView.locked || backups.length === 0;
    empty.hidden = backups.length > 0;
    list.hidden = backups.length === 0;
    all.hidden = showAll || backups.length <= SHOWN_AT_FIRST;
    setText(all.lastElementChild ?? all, `Show all ${backups.length}`);
  }
  update();
  ctx.onChange(update);
}
