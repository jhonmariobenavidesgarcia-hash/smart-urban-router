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
 *
 * TARIFAS: una sola fuente de verdad para la GUI. Coincide con api/enrich.py.
 * El pasaje de transporte público en Maracaibo cuesta US$ 0,50 por persona y
 * abordaje (ley de transporte público). La tasa Bs/USD es de referencia de la
 * demo y se puede ajustar en un solo lugar.
 */
(function () {
  // --- Precios y planes (no dependen del host) -----------------------------
  window.TRAZAGRAPH_TARIFAS = {
    pasajeUsd: 0.5,
    tasaBsPorUsd: 400,          // 1 USD = 400 Bs (referencia de la demo)
    planes: [
      // Bs 9.500 / 30 días es el precio EXACTO que ya publica la landing.
      { id: "mensual", nombre: "Mensual", dias: 30, bs: 9500, descuento: 0 },
      { id: "trimestral", nombre: "Trimestral", dias: 90, bs: 25650, descuento: 10 },
      { id: "anual", nombre: "Anual", dias: 365, bs: 91200, descuento: 20 },
    ],
  };
  var T = window.TRAZAGRAPH_TARIFAS;
  T.pasajeBs = T.pasajeUsd * T.tasaBsPorUsd;

  // Helpers compartidos (landing, cuenta y app): un solo lugar para formatear
  // y para resolver un plan por id, sin repetir precios en cada archivo.
  T.bs = function (valor) {
    return "Bs " + Number(valor || 0).toLocaleString("es-VE", {
      minimumFractionDigits: 0, maximumFractionDigits: 0,
    });
  };
  T.usd = function (valor) {
    return "US$ " + Number(valor || 0).toLocaleString("es-VE", {
      minimumFractionDigits: 2, maximumFractionDigits: 2,
    });
  };
  T.planPorId = function (id) {
    for (var i = 0; i < T.planes.length; i++) {
      if (T.planes[i].id === id) return T.planes[i];
    }
    return T.planes[0] || null;
  };

  // Dominios de correo ACEPTADOS por el frontend y por el backend.
  // Esta es la única fuente de verdad en la GUI: usuario.js, cuenta.js y
  // login.js la usan; api/validacion_cuentas.py replica exactamente la lista.
  window.TRAZAGRAPH_CORREO = {
    dominios: ["gmail.com", "yahoo.com", "yahoo.es", "outlook.com", "outlook.es"],
    mensaje: "Correo inválido. Usa @gmail.com, @yahoo.com, @yahoo.es, " +
      "@outlook.com o @outlook.es.",
    permitido: function (valor) {
      var v = String(valor == null ? "" : valor).toLowerCase();
      var arroba = v.lastIndexOf("@");
      if (arroba < 1) return false;
      return this.dominios.indexOf(v.slice(arroba + 1)) !== -1;
    },
  };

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
