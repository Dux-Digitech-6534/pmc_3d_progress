// After `vite build --mode frappe`: the built index.html becomes the Frappe www page /pmc-3d.
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
const from = '../pmc_3d_progress/public/frontend/index.html';
const to = '../pmc_3d_progress/www/pmc-3d.html';
if (existsSync(to)) rmSync(to);
renameSync(from, to);
console.log('Frappe page: pmc_3d_progress/www/pmc-3d.html (assets in pmc_3d_progress/public/frontend)');
// Sketch to 3D: the same build as a page of its own, /sketch-to-3d (src/SketchApp.tsx).
const sketch = '../pmc_3d_progress/www/sketch-to-3d.html';
const html = readFileSync(to, 'utf8');
if (!html.includes('<title>PMC 3D Progress</title>')) throw new Error('page title not found: ' + to);
writeFileSync(sketch, html.replace('<title>PMC 3D Progress</title>', '<title>Sketch to 3D</title>'));
console.log('Frappe page: pmc_3d_progress/www/sketch-to-3d.html');
