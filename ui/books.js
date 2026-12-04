// Book list storage and UI. Books share the planner database, so todo links resolve without a separate data source.
const BOOK_STATUSES = ['Not started', 'In progress', 'Finished'];
const B = { books: [], todos: [], selected: null, filter: 'all', category: '', query: '', sort: 'updated' };
const $ = id => document.getElementById(id);

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function toast(message) {
  const el = $('d-toast');
  el.textContent = message;
  el.className = 'show';
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { el.className = ''; }, 2000);
}
const showToast = toast;
function newBook() {
  const now = Date.now();
  return { id: designUid(), title: '', author: '', totalPages: '', pagesRead: 0, location: '', format: 'Physical', circulation: '', year: '', status: 'Not started', category: '', notes: '', todoLinks: [], created: now, updated: now };
}
function selectedBook() { return B.books.find(book => book.id === B.selected) || null; }
function isFinished(book) { return book.status === 'Finished'; }
function percent(book) {
  const total = Number(book.totalPages) || 0;
  return total ? Math.min(100, Math.max(0, Math.round((Number(book.pagesRead) || 0) / total * 100))) : 0;
}
function todoTitle(todo) { return todo.title || 'Untitled todo'; }
function todoIsDone(todo) { return !!todo.done || (todo.props || []).some(p => p.key === 'status' && p.value === 'Done'); }
function saveBook(book) {
  book.updated = Date.now();
  clearTimeout(saveBook.timers.get(book.id));
  const timer = setTimeout(async () => {
    saveBook.timers.delete(book.id);
    await plannerPut('books', book);
    renderFilters();
    renderList();
  }, 180);
  saveBook.timers.set(book.id, timer);
}
saveBook.timers = new Map();
window.addEventListener('beforeunload', () => {
  for (const book of B.books) if (saveBook.timers.has(book.id)) plannerPut('books', book);
});

function visibleBooks() {
  const q = B.query.trim().toLowerCase();
  return B.books.filter(book => {
    const matchesFilter = B.filter === 'all' || (B.filter === 'finished' ? isFinished(book) : (B.filter === 'reading' ? book.status === 'In progress' : book.status === 'Not started'));
    const matchesCategory = !B.category || book.category === B.category;
    const matchesQuery = !q || [book.title, book.author, book.category, book.location].some(v => String(v || '').toLowerCase().includes(q));
    return matchesFilter && matchesCategory && matchesQuery;
  }).sort((a, b) => {
    if (B.sort === 'title') return (a.title || '').localeCompare(b.title || '');
    if (B.sort === 'author') return (a.author || '').localeCompare(b.author || '');
    if (B.sort === 'year') return (Number(b.year) || 0) - (Number(a.year) || 0);
    if (B.sort === 'progress') return percent(b) - percent(a);
    return b.updated - a.updated;
  });
}

function renderFilters() {
  const defs = [
    ['all', 'All books', () => true],
    ['reading', 'Reading', book => book.status === 'In progress'],
    ['unread', 'Not started', book => book.status === 'Not started'],
    ['finished', 'Finished', isFinished],
  ];
  $('b-filters').innerHTML = defs.map(([id, label, pred]) => `<button class="b-filter${B.filter === id ? ' active' : ''}" data-filter="${id}"><span>${label}</span><span class="b-count">${B.books.filter(pred).length}</span></button>`).join('');
  const categories = [...new Set(B.books.map(book => book.category).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  $('b-categories').innerHTML = categories.map(category => `<button class="b-filter${B.category === category ? ' active' : ''}" data-category="${esc(category)}"><span>${esc(category)}</span><span class="b-count">${B.books.filter(book => book.category === category).length}</span></button>`).join('') || '<div class="d-empty">No categories yet.</div>';
}

function renderList() {
  const list = visibleBooks();
  $('b-summary').textContent = `${B.books.filter(isFinished).length} of ${B.books.length} finished`;
  $('b-list').innerHTML = list.map(book => {
    const meta = [book.format, book.year, book.category, book.location, book.todoLinks.length ? `🔗 ${book.todoLinks.length}` : ''].filter(Boolean);
    return `<article class="b-row${book.id === B.selected ? ' selected' : ''}${isFinished(book) ? ' finished' : ''}" data-id="${book.id}">
      <input class="b-check" type="checkbox" ${isFinished(book) ? 'checked' : ''} title="Mark as finished">
      <div class="b-cover">${esc((book.title || '?').slice(0, 1).toUpperCase())}</div>
      <div class="b-main"><div class="b-title">${esc(book.title) || '<i>Untitled book</i>'}</div><div class="b-author">${esc(book.author) || 'Unknown author'}</div>
        <div class="b-meta">${meta.map(v => `<span class="b-chip">${esc(v)}</span>`).join('')}</div>
      </div>
      <div class="b-progress"><div class="b-progress-label">${Number(book.pagesRead) || 0}/${Number(book.totalPages) || '–'} · ${percent(book)}%</div><div class="b-progress-track"><div class="b-progress-fill" style="width:${percent(book)}%"></div></div></div>
      <button class="d-icon-btn b-delete" title="Delete book">×</button>
    </article>`;
  }).join('') || '<div class="b-empty">No books match this view. Add a book to start your reading list.</div>';
}

function linkedTodoRows(book) {
  if (!book.todoLinks.length) return '<div class="d-empty">No linked todos.</div>';
  return book.todoLinks.map(link => {
    const live = B.todos.find(todo => todo.id === link.id);
    const title = live ? todoTitle(live) : link.title;
    const status = live ? (todoIsDone(live) ? 'Done' : 'Open') : 'Missing';
    return `<div class="b-todo" data-todo-id="${link.id}"><span class="b-todo-title">${esc(title)}</span><span class="b-todo-status">${status}</span><button class="d-icon-btn" data-remove-todo="${link.id}" title="Unlink todo">×</button></div>`;
  }).join('');
}
function field(label, key, type = 'text', value = '') {
  return `<div class="b-field"><label>${label}</label><input type="${type}" data-field="${key}" value="${esc(value)}"></div>`;
}
function renderEditor() {
  const book = selectedBook();
  document.body.classList.toggle('editing', !!book && innerWidth <= 650);
  if (!book) { $('b-editor').innerHTML = '<div class="d-empty">Select a book to edit it, or add a new one.</div>'; return; }
  $('b-editor').innerHTML = `
    <div class="b-editor-head"><input class="b-editor-title" data-field="title" placeholder="Book title" value="${esc(book.title)}"><button class="d-icon-btn" id="b-close-editor" title="Close">×</button></div>
    <button class="d-wide b-complete" id="b-toggle-finished">${isFinished(book) ? 'Mark as not finished' : 'Mark as finished'}</button>
    ${field('Author', 'author', 'text', book.author)}
    <div class="b-grid">${field('Pages total', 'totalPages', 'number', book.totalPages)}${field('Pages read', 'pagesRead', 'number', book.pagesRead)}</div>
    <div class="b-grid">${field('Published', 'year', 'number', book.year)}${field('Category', 'category', 'text', book.category)}</div>
    ${field('Current location', 'location', 'text', book.location)}
    <div class="b-grid"><div class="b-field"><label>Format</label><select data-field="format">${['Physical', 'Ebook'].map(v => `<option${book.format === v ? ' selected' : ''}>${v}</option>`).join('')}</select></div>
      <div class="b-field"><label>Status</label><select data-field="status">${BOOK_STATUSES.map(v => `<option${book.status === v ? ' selected' : ''}>${v}</option>`).join('')}</select></div></div>
    ${field('Circulation / loan', 'circulation', 'text', book.circulation)}
    <div class="b-field"><label>Notes</label><textarea data-field="notes">${esc(book.notes)}</textarea></div>
    <div class="b-section-title" style="padding-left:0;padding-right:0">Linked todos <button class="d-icon-btn" id="b-link-todo" title="Link todo">+</button></div>
    <div id="b-linked-todos">${linkedTodoRows(book)}</div>
    <button class="d-wide p-danger" id="b-delete" style="margin-top:18px">Delete book</button>`;
}
function render() { renderFilters(); renderList(); renderEditor(); }

async function addBook() {
  const book = newBook();
  B.books.unshift(book);
  B.selected = book.id;
  await plannerPut('books', book);
  render();
  $('b-editor').querySelector('[data-field="title"]').focus();
}
async function deleteBook(book) {
  if (!book || !confirm(`Delete "${book.title || 'this book'}"?`)) return;
  await plannerDelete('books', book.id);
  B.books = B.books.filter(item => item.id !== book.id);
  if (B.selected === book.id) B.selected = null;
  render();
}
function openTodoPicker() {
  const book = selectedBook();
  if (!book) return;
  document.body.insertAdjacentHTML('beforeend', `<div class="b-modal-back" id="b-todo-modal"><div class="b-modal">
    <div class="b-modal-head"><b>Link planner todos</b><button class="d-icon-btn" data-close>×</button></div>
    <input id="b-todo-search" type="search" placeholder="Search todos…" autocomplete="off">
    <div id="b-todo-list"></div>
    <button class="d-wide d-primary" data-close>Done</button></div></div>`);
  const back = $('b-todo-modal');
  const renderTodos = () => {
    const q = $('b-todo-search').value.trim().toLowerCase();
    const todos = B.todos.filter(todo => !q || todoTitle(todo).toLowerCase().includes(q));
    $('b-todo-list').innerHTML = todos.map(todo => `<label class="b-pick"><input type="checkbox" data-todo="${todo.id}" ${book.todoLinks.some(link => link.id === todo.id) ? 'checked' : ''}><span>${esc(todoTitle(todo))}</span><small>${todoIsDone(todo) ? 'Done' : 'Open'}</small></label>`).join('') || '<div class="d-empty">No planner todos found.</div>';
  };
  renderTodos();
  $('b-todo-search').addEventListener('input', renderTodos);
  back.addEventListener('click', e => {
    if (e.target === back || e.target.closest('[data-close]')) back.remove();
  });
  back.addEventListener('change', e => {
    const input = e.target.closest('[data-todo]');
    if (!input) return;
    const todo = B.todos.find(item => item.id === input.dataset.todo);
    if (!todo) return;
    book.todoLinks = book.todoLinks.filter(link => link.id !== todo.id);
    if (input.checked) book.todoLinks.push({ id: todo.id, title: todoTitle(todo) });
    saveBook(book);
  });
}

function wire() {
  $('b-new').addEventListener('click', addBook);
  $('b-search').addEventListener('input', e => { B.query = e.target.value; renderList(); });
  $('b-sort').addEventListener('change', e => { B.sort = e.target.value; renderList(); });
  $('b-left').addEventListener('click', e => {
    const filter = e.target.closest('[data-filter]');
    const category = e.target.closest('[data-category]');
    if (filter) { B.filter = filter.dataset.filter; B.category = ''; render(); }
    if (category) { B.category = B.category === category.dataset.category ? '' : category.dataset.category; render(); }
  });
  $('b-list').addEventListener('click', e => {
    const row = e.target.closest('.b-row');
    if (!row) return;
    const book = B.books.find(item => item.id === row.dataset.id);
    if (e.target.closest('.b-delete')) { deleteBook(book); return; }
    if (e.target.closest('.b-check')) return;
    B.selected = book.id;
    render();
  });
  $('b-list').addEventListener('change', e => {
    if (!e.target.classList.contains('b-check')) return;
    const book = B.books.find(item => item.id === e.target.closest('.b-row').dataset.id);
    book.status = e.target.checked ? 'Finished' : 'In progress';
    if (book.status === 'Finished' && book.totalPages) book.pagesRead = Number(book.totalPages);
    saveBook(book);
    render();
  });
  $('b-editor').addEventListener('input', e => {
    const field = e.target.dataset.field;
    if (!field) return;
    const book = selectedBook();
    book[field] = e.target.type === 'number' ? e.target.value : e.target.value;
    if (field === 'totalPages' || field === 'pagesRead') book[field] = Math.max(0, Number(book[field]) || 0);
    saveBook(book);
  });
  $('b-editor').addEventListener('change', e => {
    const field = e.target.dataset.field;
    if (!field) return;
    const book = selectedBook();
    book[field] = e.target.value;
    if (field === 'status' && isFinished(book) && book.totalPages) book.pagesRead = Number(book.totalPages);
    saveBook(book);
  });
  $('b-editor').addEventListener('click', e => {
    const book = selectedBook();
    if (e.target.closest('#b-close-editor')) { B.selected = null; render(); return; }
    if (e.target.closest('#b-link-todo')) { openTodoPicker(); return; }
    if (e.target.closest('#b-toggle-finished') && book) {
      book.status = isFinished(book) ? 'In progress' : 'Finished';
      if (isFinished(book) && book.totalPages) book.pagesRead = Number(book.totalPages);
      saveBook(book); render();
      return;
    }
    const remove = e.target.closest('[data-remove-todo]');
    if (remove && book) {
      e.stopPropagation();
      book.todoLinks = book.todoLinks.filter(link => link.id !== remove.dataset.removeTodo);
      saveBook(book); renderEditor();
      return;
    }
    const todo = e.target.closest('[data-todo-id]');
    if (todo && e.target.tagName !== 'BUTTON') {
      location.href = 'planner.html?todo=' + encodeURIComponent(todo.dataset.todoId);
      return;
    }
    if (e.target.closest('#b-delete')) deleteBook(book);
  });
  window.addEventListener('resize', () => document.body.classList.toggle('editing', !!selectedBook() && innerWidth <= 650));
}

(async function boot() {
  const [books, todos] = await Promise.all([plannerGetAll('books'), plannerGetAll('items')]);
  B.books = books;
  B.todos = todos.filter(item => !item.deleted && item.kind === 'todo');
  wire();
  render();
})();
