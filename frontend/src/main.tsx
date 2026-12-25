import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import SketchApp from './SketchApp';
import { IS_SKETCH_PAGE } from './config';
import './styles.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {IS_SKETCH_PAGE ? <SketchApp /> : <App />}
  </StrictMode>,
);
