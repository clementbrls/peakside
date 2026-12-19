// Multiplayer UI in game: the room chip (players + code, under the HUD) and the room panel (code to share, players,
// open the game to friends / leave the room). See docs/MULTIPLAYER.md.
import { el } from './dom.js';
import { openModal } from './kit.js';
import { t, onLangChange } from '../core/i18n.js';
import { hostGame, MAX_PLAYERS } from '../net/index.js';

export class NetChip {
  constructor(game, parent) {
    this.game = game;
    this.root = el('button', { class: 'net-chip', type: 'button', onclick: () => game.events.emit('ui:open', { panel: 'net' }) });
    this.root.hidden = true;
    parent.append(this.root);
    const r = () => this.refresh();
    this._offs = [game.events.on('net:roster', r), game.events.on('net:status', r), onLangChange(r)];
    this.refresh();
  }

  refresh() {
    const net = this.game.net;
    this.root.hidden = !net;
    if (!net) return;
    const s = net.session;
    this.root.replaceChildren(
      el('span', { class: 'net-dots' }, s.players.map((p) => el('i', { style: { background: p.color }, title: p.name }))),
      el('span', { class: 'net-chip-code', text: s.code }),
    );
    this.root.title = t('net.chip.title', { n: s.players.length });
  }

  dispose() { for (const off of this._offs) off(); this.root.remove(); }
}

/** the room panel (modal) */
export function openNetPanel(game, parent) {
  // no clock hold: showing the code must not pause the game for everybody
  const m = openModal(parent, { title: t('net.panel.title'), className: 'modal-net' });
  let busy = false, err = '';
  const render = () => {
    m.body.replaceChildren();
    const net = game.net;
    if (!net) {
      m.body.append(
        el('p', { text: t('net.panel.soloHint') }),
        el('p', { class: 'dim net-beta-note', text: t('net.betaNote') }),
        ...(err ? [el('div', { class: 'form-error', text: err })] : []), // (a null child would print "null")
        el('div', { class: 'row-end' }, el('button', {
          class: 'btn btn-primary', text: busy ? t('net.panel.opening') : t('net.panel.open'), disabled: busy ? 'disabled' : undefined,
          onclick: () => {
            busy = true; err = ''; render();
            hostGame(game).then(() => { busy = false; render(); }).catch((e) => { console.error(e); busy = false; err = t(navigator.onLine === false ? 'net.err.offline' : 'net.err.hostFailed'); render(); });
          },
        })),
      );
      return;
    }
    const s = net.session;
    const copy = el('button', {
      class: 'btn', text: t('net.panel.copy'),
      onclick: () => { navigator.clipboard?.writeText(s.code).then(() => { copy.textContent = t('net.panel.copied'); }, () => {}); },
    });
    m.body.append(
      el('div', { class: 'net-code-box' }, [
        el('div', { class: 'dim', text: t('net.panel.codeHint') }),
        el('div', { class: 'net-code', text: s.code }),
        copy,
      ]),
      el('div', { class: 'sec-title', text: t('net.panel.players', { n: s.players.length, max: MAX_PLAYERS }) }),
      el('div', { class: 'net-players' }, s.players.map((p) => el('div', { class: 'net-player' }, [
        el('i', { class: 'net-dot', style: { background: p.color } }),
        el('span', { class: 'net-pname', text: p.name }),
        p.slot === s.hostSlot ? el('span', { class: 'net-tag', text: t('net.panel.host') }) : null,
        p.slot === s.slot ? el('span', { class: 'net-tag me', text: t('net.panel.you') }) : null,
      ]))),
      el('p', { class: 'dim net-tips', text: t(net.isHost ? 'net.panel.tipsHost' : 'net.panel.tipsGuest') }),
      el('div', { class: 'row-end' }, el('button', {
        class: 'btn btn-danger', text: t('net.panel.leave'),
        onclick: () => { net.leave(); render(); },
      })),
    );
  };
  render();
  const offs = [game.events.on('net:roster', render), game.events.on('net:status', render), onLangChange(render)];
  const close = m.close;
  m.close = () => { for (const off of offs) off(); close(); };
  return m;
}
