import { createResultsTable } from '../public/results-table.js';
const rows = Array.from({ length: 100 }, (_, index) => ({
  titulo: `Documento ${index + 1}`,
  objeto: 'Objeto longo '.repeat(20),
  orgao: '<img src=x onerror="window.injected=true">'
}));
const columns = [
  { field: 'titulo', title: 'Título', width: 260 },
  { field: 'objeto', title: 'Objeto', width: 280, filterable: true },
  { field: 'orgao', title: 'Órgão', width: 260, filterable: true, native_order: { asc: 'orgao', desc: '-orgao' } }
];
const calls = { pages: [], opened: [], versions: [], actions: [], sorts: [] };
const instance = createResultsTable({
  container: document.getElementById('results-table'),
  columns,
  footerContent: document.getElementById('counter'),
  menuIcon: '<svg class="header-filter-icon" aria-hidden="true"></svg>',
  onPageChange: page => {
    calls.pages.push(page);
    instance.renderPage({ rows, page, lastPage: 100 });
  },
  onOpenDocument: row => {
    calls.opened.push(row.titulo);
    calls.versions.push(row.version || 1);
  },
  onColumnAction: (...action) => {
    calls.actions.push(action);
    if (action[1] !== 'filter') {
      instance.setStatus('loading');
      setTimeout(() => instance.setStatus('idle'), 50);
    }
  },
  // Como na aplicação: a ordenação deixa a tabela inerte até a nova página chegar.
  onSort: (...sort) => {
    calls.sorts.push(sort);
    instance.setStatus('loading');
    setTimeout(() => instance.setStatus('idle'), 50);
  }
});
instance.renderPage({ rows, page: 1, lastPage: 100 });
window.tableFixture = { instance, calls, rows, columns };
