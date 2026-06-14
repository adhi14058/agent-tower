import { createRoot } from 'react-dom/client';
import App from './App';
import DialogProvider from './components/DialogProvider';
import { ContextMenuProvider } from './components/ContextMenu';
import './styles/index.css';

// NOTE: intentionally NOT wrapped in <React.StrictMode>. StrictMode double-invokes
// effects in dev, which would double-attach each terminal (the attach-once
// invariant). The build runs without StrictMode anyway, but we omit it everywhere
// so dev behaves like prod for the terminal contract.
createRoot(document.getElementById('root')!).render(
  <DialogProvider><ContextMenuProvider><App /></ContextMenuProvider></DialogProvider>,
);
