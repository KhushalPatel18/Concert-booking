import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import SessionApp from './SessionApp.jsx';
import './styles.css';
import './account.css';
import './phase3.css';

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <SessionApp />
  </StrictMode>
);
