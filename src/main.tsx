import { createRoot } from 'react-dom/client';
import './index.css';
import App from './App.tsx';

function renderMountFailure(err: unknown): void {
  const root = document.getElementById('root');
  if (!root) return;
  const wrap = document.createElement('div');
  wrap.className = 'min-h-screen bg-[#050811] text-slate-100 flex items-center justify-center p-6';
  const card = document.createElement('div');
  card.className = 'max-w-lg w-full nexus-surface rounded-xl p-6 space-y-4';
  const title = document.createElement('h2');
  title.className = 'text-lg font-semibold text-rose-400';
  title.textContent = 'Không thể khởi động ứng dụng BQI NEXUS MEDIA';
  const msg = document.createElement('p');
  msg.className = 'text-sm text-slate-300 font-mono break-words bg-black/40 p-3 rounded-lg border border-white/10';
  msg.textContent = err instanceof Error ? err.message : String(err);
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'px-4 py-2 text-sm font-medium bg-cyan-500 text-slate-950 rounded-lg hover:bg-cyan-400 transition-colors';
  btn.textContent = 'Tải lại ứng dụng';
  btn.onclick = () => window.location.reload();
  card.append(title, msg, btn);
  wrap.appendChild(card);
  root.replaceChildren(wrap);
}

try {
  const rootEl = document.getElementById('root');
  if (!rootEl) {
    throw new Error('Không tìm thấy phần tử gốc #root trong trang.');
  }
  createRoot(rootEl).render(<App />);
} catch (err) {
  console.error('BQI NEXUS mount error:', err);
  renderMountFailure(err);
}
