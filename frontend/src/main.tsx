import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { SettingsWindow } from './pages/SettingsWindow';
import './index.css';

const isSettingsWindow =
  new URLSearchParams(window.location.search).get('window') === 'settings';

createRoot(document.getElementById('root')!).render(
  <StrictMode>{isSettingsWindow ? <SettingsWindow /> : <App />}</StrictMode>,
);
