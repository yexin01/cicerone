import './app/zodSetup.ts';
import { createRoot } from 'react-dom/client';
import App from './app/App.tsx';
import './index.css';

// after a deployment an open tab asks for chunks that are gone: load the new build, but never loop
window.addEventListener('vite:preloadError', (event) => {
  const key = 'cicerone:reloaded';
  if (Date.now() - Number(sessionStorage.getItem(key)) < 60_000) return;
  sessionStorage.setItem(key, String(Date.now()));
  event.preventDefault();
  window.location.reload();
});

const root = document.getElementById('root');
if (!root) throw new Error('Missing #root');
createRoot(root).render(<App />);
