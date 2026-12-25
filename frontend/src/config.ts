/**
 * Where data lives.
 *  - 'local'  (npm run dev / build:standalone): everything in this browser, demo role switch.
 *  - 'frappe' (npm run build:frappe): served by the pmc_3d_progress Frappe app at /pmc-3d; data,
 *    files, roles and AI reading on the Frappe server.
 */
export const BACKEND: 'local' | 'frappe' = import.meta.env.VITE_BACKEND === 'frappe' ? 'frappe' : 'local';
export const IS_FRAPPE = BACKEND === 'frappe';

/** Sketch to 3D has its own page (www/sketch-to-3d.html, same build): is this it? */
export const IS_SKETCH_PAGE = IS_FRAPPE && typeof window !== 'undefined' && /^\/sketch-to-3d\/?$/.test(window.location.pathname);
/**
 * Show Sketch to 3D inside PMC Progress too: a menu item, and saving the 3D straight to a project.
 * Off until the two are joined; the page's 3D file can be uploaded in 3D + BOQ Upload meanwhile.
 */
export const SKETCH_IN_PMC = false;
