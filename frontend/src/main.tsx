import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { TooltipLayer } from './components/TooltipLayer';
import { FileWindow } from './pages/FileWindow';
import { TemplateWindow } from './pages/TemplateWindow';
import { SettingsWindow } from './pages/SettingsWindow';
import './index.css';

const windowKind = new URLSearchParams(window.location.search).get('window');

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {windowKind === 'settings' ? (
      <SettingsWindow />
    ) : windowKind === 'file' ? (
      <FileWindow />
    ) : windowKind === 'template' ? (
      <TemplateWindow />
    ) : (
      <App />
    )}
    <TooltipLayer />
  </StrictMode>,
);
