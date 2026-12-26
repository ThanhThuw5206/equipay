'use client';

import { Moon, Sun } from 'lucide-react';

export function ThemeToggle() {
  function toggle() {
    const root = document.documentElement;
    const theme = root.dataset.theme === 'light' ? 'dark' : 'light';
    root.dataset.theme = theme;
    try {
      localStorage.setItem('equipay-theme', theme);
    } catch {
      // Storage may be disabled. Keep the choice for this page.
    }
  }

  return (
    <button type="button" onClick={toggle} title="Đổi giao diện sáng / tối"
      className="theme-switch grid size-11 place-items-center rounded-xl border border-slate-800 bg-slate-900 text-slate-200 hover:bg-slate-800 transition">
      <span className="light-action"><Sun size={19} /><span className="sr-only">Chuyển sang giao diện sáng</span></span>
      <span className="dark-action"><Moon size={19} /><span className="sr-only">Chuyển sang giao diện tối</span></span>
    </button>
  );
}
