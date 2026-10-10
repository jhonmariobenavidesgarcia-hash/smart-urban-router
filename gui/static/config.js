/*
 * gui/static/config.js — Configuración de tiempo de despliegue.
 *
 * Deja vacío el valor para usar la API en el MISMO origen (desarrollo local
 * sirviendo la GUI desde el propio FastAPI, o un proxy del hosting).
 *
 * En producción, Netlify reescribe este archivo durante el build a partir de
 * la variable de entorno TRAZAGRAPH_API_BASE, por ejemplo:
 *     window.TRAZAGRAPH_API_BASE = 'https://trazograph-api.up.railway.app';
 */
window.TRAZAGRAPH_API_BASE = window.TRAZAGRAPH_API_BASE || "";
