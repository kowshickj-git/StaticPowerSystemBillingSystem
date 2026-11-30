import { createRoot } from 'react-dom/client';
import { App } from './App';
import './styles/base.css';
import './styles/screens.css';

// A file dropped outside an attachment box must not replace the app's page.
for (const type of ['dragover', 'drop'] as const) window.addEventListener(type, (e) => e.preventDefault());

createRoot(document.getElementById('root')!).render(<App />);
