let items = [];
let currentFilter = 'all';
const historyEl = document.getElementById('history');
const emptyEl = document.getElementById('empty');
const searchInput = document.getElementById('searchInput');
const noteDialog = document.getElementById('noteDialog');
const noteInput = document.getElementById('noteInput');
const notePreview = document.getElementById('notePreview');
const retentionDialog = document.getElementById('retentionDialog');
const retentionInput = document.getElementById('retentionInput');
const clipPreview = document.getElementById('clipPreviewDialog');
const clipPreviewText = document.getElementById('clipPreviewText');
const clipPreviewImage = document.getElementById('clipPreviewImage');
const clipPreviewNote = document.getElementById('clipPreviewNote');
const clipPreviewCopy = document.getElementById('clipPreviewCopy');
let previewId = null;
let visibleItems = [];
let selectedId = null;
let retentionDays = 7;
let editingNoteId = null;
const revealedIds = new Set();

function timeText(iso) { const d = new Date(iso); const diff = Date.now() - d.getTime(); if (diff < 60000) return '刚刚'; if (diff < 3600000) return `${Math.floor(diff / 60000)} 分钟前`; if (diff < 86400000) return `${Math.floor(diff / 3600000)} 小时前`; return d.toLocaleString('zh-CN', { month:'numeric', day:'numeric', hour:'2-digit', minute:'2-digit' }); }
function render() {
  const q = searchInput.value.trim().toLowerCase();
  const visible = items.filter(item => (currentFilter === 'all' || item.type === currentFilter) && (!q || `${item.content || ''} ${item.note || ''}`.toLowerCase().includes(q))).sort((a,b) => Number(b.permanent) - Number(a.permanent) || new Date(b.createdAt) - new Date(a.createdAt));
  visibleItems = visible;
  if (!visible.some(item => item.id === selectedId)) selectedId = null;
  historyEl.innerHTML = visible.map(item => { const isMasked = Boolean(item.masked); const isRevealed = revealedIds.has(item.id); const text = isMasked && !isRevealed ? '••••••••••••••••' : escapeHtml(item.content); const conceal = isMasked && !isRevealed; return `<article data-clip-id="${escapeHtml(item.id)}" class="history-card ${item.permanent ? 'permanent-card' : ''}"><div class="type-icon">${item.type === 'image' ? '▧' : 'T'}</div>${item.type === 'image' ? `<button class="thumb-preview preview-trigger" data-preview="${item.id}" aria-label="查看完整图片">${conceal ? '<span class="thumb thumb-masked">已遮挡</span>' : `<img class="thumb" src="${item.imageDataUrl || item.filePath || ''}" alt="" onerror="this.style.display='none'" />`}</button>` : ''}<div class="content"><button class="clip-text preview-trigger ${isMasked ? 'masked-text' : ''}" data-preview="${item.id}" title="查看完整预览">${item.type === 'image' ? '图片内容' : text}</button>${item.note ? `<div class="note">✎ ${escapeHtml(item.note)}</div>` : ''}<div class="meta">${isMasked ? '● 已遮挡 · ' : ''}${item.permanent ? '★ 永久保存 · ' : ''}${timeText(item.createdAt)}</div></div><div class="card-actions"><button class="copy-btn" data-copy="${item.id}">复制</button><button class="keep-btn ${item.permanent ? 'is-kept' : ''}" data-keep="${item.id}">${item.permanent ? '★ 已保存' : '☆ 永久保存'}</button><button class="note-btn" data-note="${item.id}">备注</button><button class="protect-btn ${isMasked ? 'is-protected' : ''}" data-protect="${item.id}">${isMasked ? (isRevealed ? '隐藏' : '显示') : '遮挡'}</button><button class="delete-btn" data-delete="${item.id}">删除</button></div></article>`; }).join('');
  emptyEl.classList.toggle('hidden', visible.length !== 0); historyEl.classList.toggle('hidden', visible.length === 0);
  updateSelection();
  document.querySelectorAll('[data-preview]').forEach(button => {
    button.onclick = () => openClipPreview(items.find(item => item.id === button.dataset.preview));
  });
  document.querySelectorAll('[data-copy]').forEach(button => {
    button.onclick = () => copyWithFeedback(button.dataset.copy, button);
  });
  document.querySelectorAll('[data-delete]').forEach(button => {
    button.onclick = async () => {
      const item = items.find(entry => entry.id === button.dataset.delete);
      if (!item || (item.permanent && !confirm('确定删除这条永久保存的记录及其备注吗？'))) return;
      items = await window.blueclip.deleteItem(item.id);
      revealedIds.delete(item.id);
      render();
    };
  });
  document.querySelectorAll('[data-keep]').forEach(b => b.onclick = async () => { const item = items.find(x => x.id === b.dataset.keep); items = await window.blueclip.updateItem({ id: item.id, permanent: !item.permanent }); render(); });
  document.querySelectorAll('[data-note]').forEach(b => b.onclick = () => openNoteEditor(items.find(x => x.id === b.dataset.note)));
  document.querySelectorAll('[data-protect]').forEach(b => b.onclick = async () => { const item = items.find(x => x.id === b.dataset.protect); if (!item) return; if (item.masked) { if (revealedIds.has(item.id)) revealedIds.delete(item.id); else revealedIds.add(item.id); render(); return; } items = await window.blueclip.updateItem({ id: item.id, masked: true }); render(); });
}
function escapeHtml(s='') { return s.replace(/[&<>'"]/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;',"'":'&#39;','"':'&quot;'}[c])); }
function updateSelection(scroll = false) {
  for (const card of historyEl.children) {
    const selected = Boolean(selectedId) && card.dataset.clipId === selectedId;
    card.classList.toggle('keyboard-selected', selected);
    if (selected && scroll) card.scrollIntoView({ block: 'nearest' });
  }
}

async function copyWithFeedback(id, button) {
  try {
    await window.blueclip.copyItem(id);
    button.textContent = '已复制';
  } catch {
    button.textContent = '复制失败';
  }
  setTimeout(() => { button.textContent = '复制'; }, 1000);
}

function openClipPreview(item) {
  if (!item) return;
  previewId = item.id;
  const masked = item.masked && !revealedIds.has(item.id);
  const isImage = item.type === 'image';
  clipPreviewText.hidden = !masked && isImage && Boolean(item.imageDataUrl);
  clipPreviewText.textContent = masked ? '请先在卡片上点击「显示」。'
    : isImage ? '图片文件无法读取。' : item.content;
  clipPreviewImage.hidden = !clipPreviewText.hidden;
  if (!clipPreviewImage.hidden) clipPreviewImage.src = item.imageDataUrl;
  clipPreviewNote.hidden = !item.note;
  clipPreviewNote.textContent = item.note || '';
  clipPreviewCopy.disabled = masked || (isImage && !item.imageDataUrl);
  clipPreviewCopy.textContent = '复制';
  clipPreview.showModal();
  clipPreview.querySelector('.clip-preview-body').scrollTop = 0;
}

document.getElementById('clipPreviewClose').onclick = () => clipPreview.close();
clipPreviewCopy.onclick = () => copyWithFeedback(previewId, clipPreviewCopy);
clipPreview.addEventListener('close', () => {
  if (clipPreview.open) return;
  previewId = null;
  clipPreviewText.textContent = '';
  clipPreviewImage.removeAttribute('src');
  clipPreviewNote.textContent = '';
});

function openNoteEditor(item) {
  if (!item) return;
  editingNoteId = item.id;
  notePreview.textContent = item.type === 'image' ? '图片剪贴内容'
    : item.masked && !revealedIds.has(item.id) ? '••••••••••••••••' : item.content;
  noteInput.value = item.note || '';
  noteDialog.classList.remove('hidden');
  noteInput.focus();
}
function closeNoteEditor() { noteDialog.classList.add('hidden'); editingNoteId = null; }
document.querySelectorAll('[data-note-close]').forEach(button => button.addEventListener('click', closeNoteEditor));
document.getElementById('saveNoteBtn').addEventListener('click', async () => {
  if (!editingNoteId) return;
  items = await window.blueclip.updateItem({ id: editingNoteId, note: noteInput.value });
  closeNoteEditor();
  render();
});
document.querySelectorAll('[data-retention-close]').forEach(button => button.addEventListener('click', () => retentionDialog.classList.add('hidden')));
document.getElementById('retentionBtn').addEventListener('click', () => { retentionInput.value = retentionDays; retentionDialog.classList.remove('hidden'); retentionInput.focus(); });
document.getElementById('saveRetentionBtn').addEventListener('click', async () => {
  const days = Number(retentionInput.value);
  if (!Number.isInteger(days) || days < 1 || days > 3650) { retentionInput.focus(); return; }
  const result = await window.blueclip.setRetention(days);
  retentionDays = result.retentionDays;
  items = result.items;
  document.getElementById('retentionBtn').textContent = `保留 ${days} 天⌄`;
  retentionDialog.classList.add('hidden');
  render();
});
window.blueclip.onFocusSearch(() => {
  if (clipPreview.open || !noteDialog.classList.contains('hidden') || !retentionDialog.classList.contains('hidden')) return;
  selectedId = visibleItems[0]?.id ?? null;
  updateSelection();
  searchInput.focus();
  searchInput.select();
});

document.addEventListener('keydown', async event => {
  if (event.isComposing || clipPreview.open) return;
  if (event.key === 'Escape') {
    if (!noteDialog.classList.contains('hidden')) closeNoteEditor();
    else if (!retentionDialog.classList.contains('hidden')) retentionDialog.classList.add('hidden');
    else {
      selectedId = null;
      updateSelection();
      await window.blueclip.hideWindow();
    }
    return;
  }
  if (event.target !== searchInput || !visibleItems.length) return;
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault();
    const current = visibleItems.findIndex(item => item.id === selectedId);
    const step = event.key === 'ArrowDown' ? 1 : -1;
    const next = current < 0 ? 0 : Math.max(0, Math.min(current + step, visibleItems.length - 1));
    selectedId = visibleItems[next].id;
    updateSelection(true);
  } else if (event.key === 'Enter' && !event.repeat) {
    event.preventDefault();
    const id = selectedId || visibleItems[0].id;
    try {
      await window.blueclip.copyItem(id);
      selectedId = null;
      updateSelection();
      await window.blueclip.hideWindow();
    } catch {
      alert('无法复制这条记录。');
    }
  }
});
async function load() { [items, { retentionDays }] = await Promise.all([window.blueclip.getHistory(), window.blueclip.getSettings()]); document.getElementById('retentionBtn').textContent = `保留 ${retentionDays} 天⌄`; render(); }
searchInput.oninput = () => { selectedId = null; render(); };
document.querySelectorAll('.filter').forEach(btn => btn.onclick = () => { currentFilter = btn.dataset.filter; document.querySelectorAll('.filter').forEach(x => x.classList.remove('active')); btn.classList.add('active'); render(); });
document.getElementById('clearBtn').onclick = async () => { if (confirm('确定清空普通历史吗？永久保存的记录和备注会保留。')) { items = await window.blueclip.clearHistory(); render(); } };
window.blueclip.onHistoryUpdated(load); load();
