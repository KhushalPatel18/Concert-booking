import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import SessionApp from './SessionApp.jsx';
import './tokens.css';
import './components.css';
import './pages.css';

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <SessionApp />
  </StrictMode>
);
