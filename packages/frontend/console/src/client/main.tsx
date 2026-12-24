import { createRoot } from 'react-dom/client';
import '@angarika/ui/ui.css';
import './styles.css';
import { App } from './App.js';

const container = document.getElementById('root');
if (container !== null) {
  createRoot(container).render(<App />);
}
