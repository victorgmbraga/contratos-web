import { detailDocumentPath, readDetailUrl, writeDetailUrl } from '../src/browser/detail-url.js';
import { querySearch, createSavedSearches } from './search-library.js';

const key = 'contratos-web:monitor:v1';
const fields = [
  'titulo',
  'data_atualizacao_pncp',
  'situacao_compra_nome_pncp',
  'valor_global',
  'valor_total_estimado',
  'valor_total_homologado',
  'data_fim_vigencia',
  'prazo_manifestacao_interesse',
  'cancelado'
];
const labels = [
  'título',
  'atualização',
  'situação',
  'valor global',
  'estimativa',
  'homologação',
  'prazo',
  'prazo de manifestação',
  'cancelamento'
];
const title = row => [row.titulo, row.orgao_nome].filter(Boolean).join(' · ').slice(0, 160);
const path = row => (row._document && !row._identity_conflict ? detailDocumentPath(row._document) : null);
export function comparePage(previous, rows) {
  const snapshot = rows.flatMap(row => {
    const id = path(row);
    return id ? [[id, fields.map(k => String(row[k] ?? '').slice(0, 150))]] : [];
  });
  const old = new Map(previous ?? []);
  const changes = [];
  if (previous)
    for (const [id, current] of snapshot) {
      const before = old.get(id);
      if (!before) changes.push({ id, label: 'Novo na página', name: current[0] });
      else if (Array.isArray(before) && before.some((v, i) => v !== current[i])) {
        const changed = labels.filter((_, i) => current[i] !== before[i]);
        changes.push({ id, label: 'Atualizado', name: current[0], fields: changed.join(', ') });
      }
    }
  return { snapshot, changes };
}

export function createMonitor({ window, $, el, state }) {
  const saved = createSavedSearches(() => window.localStorage);
  let data = { favorites: [], searches: [] },
    persistent = true;
  function read() {
    if (!persistent) return;
    try {
      const stored = JSON.parse(window.localStorage.getItem(key) || '{}');
      data = {
        favorites: Array.isArray(stored?.favorites)
          ? stored.favorites.filter(f => typeof f?.id === 'string' && typeof f.name === 'string').slice(0, 100)
          : [],
        searches: Array.isArray(stored?.searches)
          ? stored.searches
              .filter(
                s =>
                  typeof s?.search === 'string' &&
                  Array.isArray(s.snapshot) &&
                  s.snapshot.every(Array.isArray) &&
                  Array.isArray(s.history)
              )
              .slice(0, 30)
          : []
      };
    } catch {
      persistent = false;
    }
  }
  function write() {
    try {
      if (persistent) window.localStorage.setItem(key, JSON.stringify(data));
    } catch {
      persistent = false;
    }
  }
  function observe(query, result, initial = false) {
    if (!query || query.page !== 1 || !result) return '';
    const search = querySearch(query, state.schema);
    if (!saved.list().some(e => e.search === search)) return '';
    read();
    const existing = data.searches.find(item => item.search === search);
    if (existing && initial) return '';
    const { snapshot, changes } = comparePage(existing?.snapshot, result.data);
    const at = new Date().toLocaleString('pt-BR');
    const history = existing?.history ?? [];
    if (changes.length) history.unshift({ at, changes });
    data.searches = [
      { search, snapshot, history: history.slice(0, 5), at },
      ...data.searches.filter(item => item !== existing)
    ].slice(0, 30);
    write();
    if (!existing || !changes.length) return '';
    const added = changes.filter(c => c.label === 'Novo na página').length;
    return (
      'Busca salva · Primeira página desde ' +
      existing.at +
      ' · Novos: ' +
      added +
      ' · Atualizados: ' +
      (changes.length - added) +
      '. Veja o histórico em Minhas buscas.'
    );
  }
  function sync() {
    read();
    const list = saved.list();
    data.searches = data.searches.filter(item => list.some(e => e.search === item.search));
    write();
    observe(state.lastQuery, state.lastResult, true);
    render();
  }
  function link(id, text) {
    try {
      const selection = readDetailUrl('https://local.invalid/?detalhe=' + encodeURIComponent(id));
      if (!selection) return null;
      const a = el('a', text);
      a.href = writeDetailUrl(window.location.href, selection);
      return a;
    } catch {
      return null;
    }
  }
  function render() {
    read();
    const favorites = $('favorite-list'),
      history = $('search-changes');
    if (!favorites || !history) return;
    favorites.replaceChildren();
    history.replaceChildren();
    for (const f of data.favorites) {
      const a = link(f.id, f.name || f.id);
      if (!a) continue;
      const li = el('li'),
        remove = el('button', '×', 'search-library-remove');
      remove.type = 'button';
      remove.setAttribute('aria-label', 'Remover favorito ' + f.name);
      remove.addEventListener('click', () => {
        read();
        data.favorites = data.favorites.filter(item => item.id !== f.id);
        write();
        render();
        $('favorite-title').focus();
      });
      li.append(a, remove);
      favorites.append(li);
    }
    $('favorites-empty').hidden = !!data.favorites.length;
    $('monitor-storage').hidden = persistent;
    for (const entry of saved.list()) {
      const item = data.searches.find(s => s.search === entry.search);
      if (!item) continue;
      const group = el('details');
      group.append(el('summary', entry.name + ' · ' + item.at));
      if (!item.history.length) group.append(el('p', 'Sem alterações registradas.'));
      for (const event of item.history) {
        if (!Array.isArray(event?.changes)) continue;
        group.append(el('p', event.at));
        for (const change of event.changes) {
          const a = link(
            change?.id,
            change?.label + ' · ' + (change?.name || change?.id) + (change?.fields ? ' (' + change.fields + ')' : '')
          );
          if (a) group.append(a);
        }
      }
      history.append(group);
    }
  }
  function favorite(doc) {
    read();
    const button = $('favorite-button');
    if (!button) return;
    const id = path(doc);
    button.hidden = !id;
    $('favorite-status').textContent = '';
    if (!id) return;
    const update = () => {
      const on = data.favorites.some(f => f.id === id);
      button.setAttribute('aria-pressed', String(on));
      button.title = on ? 'Remover dos favoritos' : 'Adicionar aos favoritos';
      button.setAttribute('aria-label', button.title);
    };
    update();
    button.onclick = () => {
      read();
      if (data.favorites.some(f => f.id === id)) data.favorites = data.favorites.filter(f => f.id !== id);
      else if (data.favorites.length < 100)
        data.favorites.unshift({
          id,
          name: doc._direct_link
            ? [$('details-kind').textContent, doc._document.cnpj, doc._document.sequencial]
                .filter(Boolean)
                .join(' · ')
                .slice(0, 160)
            : title(doc)
        });
      else {
        button.title = 'Limite de 100 favoritos atingido.';
        button.setAttribute('aria-label', button.title);
        $('favorite-status').textContent = button.title;
        return;
      }
      write();
      update();
      $('favorite-status').textContent = persistent ? '' : 'Alteração nos favoritos válida apenas nesta sessão.';
    };
  }
  $('search-help')?.addEventListener('beforetoggle', event => {
    if (event.newState === 'open') render();
  });
  return { saved, favorite, observe, sync };
}
