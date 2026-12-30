import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import SessionApp from './SessionApp.jsx';
import './styles.css';
import './account.css';

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <SessionApp />
  </StrictMode>
);
