/*
 * gui/static/config.js — Configuración en tiempo de ejecución (sin build).
 *
 * No requiere comando de compilación: este archivo se publica tal cual.
 * Decide a qué backend apuntar según el host que sirve la GUI:
 *
 *   - Local / LAN (localhost, 127.0.0.1, 192.168.x.x, 10.x, 172.16-31.x
 *     y 26.x de Radmin VPN): usa el MISMO origen ("") para hablar con el
 *     FastAPI local.
 *   - Cualquier otro host (Netlify, dominio propio): usa el backend público
 *     configurado en la línea TRAZAGRAPH_API_BASE.
 *
 * Si otro script define window.TRAZAGRAPH_API_BASE antes que este, se respeta.
 */
(function () {
  if (window.TRAZAGRAPH_API_BASE) return;

  var h = location.hostname;
  var esLocal =
    h === "localhost" ||
    h === "127.0.0.1" ||
    h === "::1" ||
    /^192\.168\./.test(h) ||
    /^10\./.test(h) ||
    /^172\.(1[6-9]|2[0-9]|3[01])\./.test(h) ||
    /^26\./.test(h); // Radmin VPN: también es acceso directo a esta PC

  window.TRAZAGRAPH_API_BASE = esLocal
    ? ""
    : "https://trazograph-api.onrender.com";
})();
