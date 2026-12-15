import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App';
import './index.css';

// Sync HeroUI .dark / [data-theme] tokens with OS color scheme (including runtime changes)
if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
  const mq = window.matchMedia('(prefers-color-scheme: dark)');
  const applyScheme = (isDark: boolean) => {
    document.documentElement.classList.toggle('dark', isDark);
    document.documentElement.classList.toggle('light', !isDark);
    document.documentElement.dataset.theme = isDark ? 'dark' : 'light';
  };
  applyScheme(mq.matches);
  mq.addEventListener('change', (e) => applyScheme(e.matches));
}

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
