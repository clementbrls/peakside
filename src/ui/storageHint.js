// One-time hint for iPhone / iPad players outside the installed app: Safari erases the saves of a site not visited for
// 7 days. Shown once per device, after the first autosave of a game (there is something to lose), when no other modal
// is open: install the game on the home screen, or export the game now and then.
import { el } from './dom.js';
import { t } from '../core/i18n.js';
import { openModal, whenNoModal } from './kit.js';
import { iosStorageAtRisk } from '../pwa/pwa.js';
import { exportToFile } from '../core/save.js';

const KEY = 'peakside.iosStorageHint';

function seen() { try { return localStorage.getItem(KEY) === '1'; } catch (e) { return true; } }
function markSeen() { try { localStorage.setItem(KEY, '1'); } catch (e) { /* ignore */ } }

/** @param {object} game running game (call on 'autosaved') */
export function maybeStorageHint(game) {
  if (!iosStorageAtRisk() || seen()) return;
  whenNoModal(() => {
    if (!game.ui || seen()) return; // the game was left meanwhile
    markSeen();
    const m = openModal(game.ui.root, { title: t('saves.ios.title'), game, className: 'modal-sm' });
    m.body.append(
      el('p', { text: t('saves.ios.text') }),
      el('p', { class: 'dim', text: t('saves.ios.install') }),
      el('div', { class: 'row-end' }, [
        el('button', {
          class: 'btn', type: 'button', text: t('saves.crash.export'),
          onclick: () => { exportToFile(game); game.events.emit('toast', { text: 'panel.exported', kind: 'good' }); },
        }),
        el('button', { class: 'btn btn-primary', type: 'button', text: t('saves.ios.ok'), onclick: () => m.close() }),
      ]),
    );
  });
}
