/*
 * gui/static/logger.js
 *
 * Registro de actividad del cliente para diagnosticar fallas sin depender de
 * la consola del navegador (útil en el teléfono).
 *
 * Registra automáticamente:
 *   - clics en botones, enlaces, pestañas y chips;
 *   - cambios de campos y texto escrito en el buscador;
 *   - cada petición HTTP a la API (método, URL, estado, duración y fallo);
 *   - cada solicitud de GPS y su resultado o error;
 *   - errores de JavaScript y promesas rechazadas;
 *   - datos de contexto (API, protocolo, contexto seguro, navegador).
 *
 * Los últimos 600 eventos quedan en localStorage. Desde el menú de la app
 * ("Registro de actividad") se descargan como JSON para enviarlos a soporte.
 *
 * API pública:
 *   window.trazographLog(accion, datos, nivel)  // "info" | "warn" | "error"
 *   window.trazograph.logs()                    // array en memoria
 *   window.trazograph.descargar()               // descarga JSON
 *   window.trazograph.copiar()                  // copia al portapapeles
 *   window.trazograph.limpiar()                 // borra el registro
 */
(function () {
  "use strict";

  var CLAVE = "trazograph_logs_v1";
  var CLAVE_SESION = "trazograph_sesion_v1";
  var MAX_ENTRADAS = 600;
  var MAX_TEXTO = 300;
  var inicio = Date.now();
  var memoria = leerGuardado();
  var escrituraPendiente = null;

  var sesion = (function () {
    try {
      var s = sessionStorage.getItem(CLAVE_SESION);
      if (!s) {
        s = "s_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 8);
        sessionStorage.setItem(CLAVE_SESION, s);
      }
      return s;
    } catch (_) {
      return "s_sin_almacenamiento";
    }
  })();

  function leerGuardado() {
    try {
      var crudo = localStorage.getItem(CLAVE);
      var lista = crudo ? JSON.parse(crudo) : [];
      return Array.isArray(lista) ? lista.slice(-MAX_ENTRADAS) : [];
    } catch (_) {
      return [];
    }
  }

  function persistir() {
    if (escrituraPendiente) return;
    escrituraPendiente = setTimeout(function () {
      escrituraPendiente = null;
      try {
        localStorage.setItem(CLAVE, JSON.stringify(memoria.slice(-MAX_ENTRADAS)));
      } catch (_) {
        /* localStorage lleno o bloqueado: el registro sigue en memoria */
      }
    }, 250);
  }

  function recortar(texto) {
    var t = String(texto == null ? "" : texto);
    return t.length > MAX_TEXTO ? t.slice(0, MAX_TEXTO) + "…" : t;
  }

  function redondearCoordenada(valor) {
    var n = Number(valor);
    return Number.isFinite(n) ? Math.round(n * 100000) / 100000 : valor;
  }

  function normalizar(valor, profundidad) {
    profundidad = profundidad || 0;
    if (valor === null || valor === undefined) return valor;
    if (typeof valor === "string") return recortar(valor);
    if (typeof valor === "number" || typeof valor === "boolean") return valor;
    if (typeof valor === "function") return "[función]";
    if (valor instanceof Error) {
      return {
        nombre: valor.name,
        mensaje: recortar(valor.message),
        codigo: valor.code,
        motivo: valor.motivo,
        stack: recortar((valor.stack || "").split("\n").slice(0, 5).join(" | ")),
      };
    }
    if (typeof Element !== "undefined" && valor instanceof Element) {
      return describirElemento(valor);
    }
    if (profundidad >= 4) return "[…]";
    if (Array.isArray(valor)) {
      return valor.slice(0, 25).map(function (v) { return normalizar(v, profundidad + 1); });
    }
    if (typeof valor === "object") {
      var salida = {};
      Object.keys(valor).slice(0, 30).forEach(function (k) {
        try {
          salida[k] = normalizar(valor[k], profundidad + 1);
        } catch (_) {
          salida[k] = "[ilegible]";
        }
      });
      return salida;
    }
    return recortar(valor);
  }

  function describirElemento(el) {
    if (!el || !el.tagName) return null;
    return {
      tag: el.tagName,
      id: el.id || null,
      clase: typeof el.className === "string" ? recortar(el.className) : null,
      texto: recortar(
        String(el.innerText || el.textContent || el.getAttribute("aria-label") || "")
          .trim()
          .replace(/\s+/g, " ")
      ),
      titulo: (el.getAttribute && (el.getAttribute("title") || el.getAttribute("aria-label"))) || null,
      tipo: (el.getAttribute && el.getAttribute("type")) || null,
    };
  }

  function registrar(accion, datos, nivel) {
    nivel = nivel || "info";
    var entrada = {
      t: new Date().toISOString(),
      ms: Date.now() - inicio,
      sesion: sesion,
      nivel: nivel,
      accion: String(accion || "evento"),
      datos: normalizar(datos),
    };
    memoria.push(entrada);
    if (memoria.length > MAX_ENTRADAS) memoria.splice(0, memoria.length - MAX_ENTRADAS);
    persistir();

    try {
      var consola = nivel === "error" ? console.error : (nivel === "warn" ? console.warn : console.log);
      consola.call(console, "[TrazoGraph] " + entrada.accion, entrada.datos);
    } catch (_) { /* consola no disponible */ }

    return entrada;
  }

  function aviso(texto) {
    try {
      if (typeof window.toast === "function") {
        window.toast(texto, 4000, "exito");
        return;
      }
    } catch (_) { /* toast aún no cargado */ }
    try { console.log("[TrazoGraph] " + texto); } catch (_) { /* sin consola */ }
  }

  // --------------------------------------------------------------- API HTTP
  function baseApi() {
    var base = window.TRAZAGRAPH_API_BASE;
    return typeof base === "string" ? base : null;
  }

  function esUrlDeApi(url) {
    var base = baseApi();
    if (base === null) return false;
    if (base === "") return url.charAt(0) === "/";
    return url.indexOf(base) === 0;
  }

  function nuevoIdPeticion() {
    return "web_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 6);
  }

  var fetchOriginal = window.fetch ? window.fetch.bind(window) : null;
  if (fetchOriginal) {
    window.fetch = function (recurso, opciones) {
      var url = typeof recurso === "string" ? recurso : ((recurso && recurso.url) || String(recurso));
      var metodo = String(
        (opciones && opciones.method) || (recurso && recurso.method) || "GET"
      ).toUpperCase();
      var id = nuevoIdPeticion();
      var opcionesFinales = opciones;

      if (esUrlDeApi(url)) {
        opcionesFinales = Object.assign({}, opciones || {});
        try {
          var cabeceras = new Headers(opcionesFinales.headers || {});
          if (!cabeceras.has("X-Request-ID")) cabeceras.set("X-Request-ID", id);
          opcionesFinales.headers = cabeceras;
        } catch (_) { /* sin cabeceras personalizadas */ }
      }

      var t0 = (window.performance && performance.now) ? performance.now() : Date.now();
      registrar("api.peticion", { id: id, metodo: metodo, url: recortar(url) });

      return fetchOriginal(recurso, opcionesFinales).then(
        function (respuesta) {
          var ms = ((window.performance && performance.now) ? performance.now() : Date.now()) - t0;
          registrar(
            respuesta.ok ? "api.respuesta" : "api.error_http",
            {
              id: id,
              metodo: metodo,
              url: recortar(url),
              estado: respuesta.status,
              duracion_ms: Math.round(ms * 10) / 10,
            },
            respuesta.ok ? "info" : "warn"
          );
          return respuesta;
        },
        function (error) {
          var ms = ((window.performance && performance.now) ? performance.now() : Date.now()) - t0;
          registrar(
            "api.fallo_red",
            {
              id: id,
              metodo: metodo,
              url: recortar(url),
              duracion_ms: Math.round(ms * 10) / 10,
              error: error,
            },
            "error"
          );
          throw error;
        }
      );
    };
  }

  // ------------------------------------------------------------- interacción
  document.addEventListener(
    "click",
    function (evento) {
      var objetivo = evento.target;
      if (!objetivo) return;
      var interactivo =
        objetivo.closest &&
        objetivo.closest("button, a, .tab, .chip, .chip-filtro, [role='button'], input[type='submit']");
      var el = interactivo || objetivo;
      if (!el || !el.tagName || el.tagName === "HTML" || el.tagName === "BODY") return;
      registrar("clic", describirElemento(el));
    },
    true
  );

  document.addEventListener(
    "change",
    function (evento) {
      var el = evento.target;
      if (!el || !el.tagName) return;
      var valor = el.type === "password" ? "[oculto]" : el.value;
      registrar("campo.cambiado", { elemento: describirElemento(el), valor: valor });
    },
    true
  );

  var temporizadorBusqueda = null;
  document.addEventListener(
    "input",
    function (evento) {
      var el = evento.target;
      if (!el || el.id !== "txt-buscar") return;
      clearTimeout(temporizadorBusqueda);
      temporizadorBusqueda = setTimeout(function () {
        registrar("busqueda.texto", { texto: el.value });
      }, 500);
    },
    true
  );

  // ------------------------------------------------------------------- GPS
  function envolverGeolocalizacion(nombre) {
    if (!navigator.geolocation || typeof navigator.geolocation[nombre] !== "function") return;
    var original = navigator.geolocation[nombre];
    navigator.geolocation[nombre] = function (exito, fallo, opciones) {
      registrar("geo." + nombre, {
        opciones: opciones || null,
        contexto_seguro: window.isSecureContext,
        protocolo: location.protocol,
      });
      var alExito = typeof exito === "function" ? exito : function () {};
      var alFallo = typeof fallo === "function" ? fallo : function () {};
      try {
        return original.call(
          navigator.geolocation,
          function (posicion) {
            var c = (posicion && posicion.coords) || {};
            registrar("geo.exito", {
              lat: redondearCoordenada(c.latitude),
              lon: redondearCoordenada(c.longitude),
              precision_m: c.accuracy,
            });
            return alExito(posicion);
          },
          function (error) {
            registrar(
              "geo.error",
              { codigo: error && error.code, mensaje: error && error.message },
              "error"
            );
            return alFallo(error);
          },
          opciones
        );
      } catch (error) {
        registrar("geo.excepcion", { error: error }, "error");
        throw error;
      }
    };
  }

  envolverGeolocalizacion("getCurrentPosition");
  envolverGeolocalizacion("watchPosition");

  // ------------------------------------------------------------- errores JS
  window.addEventListener("error", function (evento) {
    registrar(
      "js.error",
      {
        mensaje: evento.message,
        fuente: evento.filename,
        linea: evento.lineno,
        columna: evento.colno,
        error: evento.error,
      },
      "error"
    );
  });

  window.addEventListener("unhandledrejection", function (evento) {
    registrar("js.promesa_rechazada", { motivo: evento.reason }, "error");
  });

  window.addEventListener("online", function () {
    registrar("red.en_linea", { en_linea: true });
  });
  window.addEventListener("offline", function () {
    registrar("red.sin_conexion", { en_linea: false }, "warn");
  });

  // ------------------------------------------------------------- exportación
  function descargar() {
    var contenido = JSON.stringify(
      {
        generado: new Date().toISOString(),
        sesion: sesion,
        total: memoria.length,
        registros: memoria,
      },
      null,
      2
    );
    try {
      var blob = new Blob([contenido], { type: "application/json" });
      var url = URL.createObjectURL(blob);
      var enlace = document.createElement("a");
      enlace.href = url;
      enlace.download = "trazograph-log-" + new Date().toISOString().replace(/[:.]/g, "-") + ".json";
      document.body.appendChild(enlace);
      enlace.click();
      enlace.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 1500);
      registrar("log.descargado", { total: memoria.length });
      aviso("Registro descargado (" + memoria.length + " eventos).");
    } catch (error) {
      registrar("log.error_descarga", { error: error }, "error");
      aviso("No se pudo descargar el registro. Abre la consola y usa trazograph.logs().");
    }
  }

  function copiar() {
    var texto = JSON.stringify(memoria.slice(-200), null, 2);
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(texto).then(
        function () {
          registrar("log.copiado", { total: Math.min(memoria.length, 200) });
          aviso("Registro copiado al portapapeles.");
        },
        function () {
          aviso("No se pudo copiar. Usa el botón de descargar.");
        }
      );
    }
    aviso("El navegador no permite copiar. Usa el botón de descargar.");
    return Promise.resolve();
  }

  function limpiar() {
    memoria.length = 0;
    try { localStorage.removeItem(CLAVE); } catch (_) { /* sin almacenamiento */ }
    registrar("log.limpiado", {});
    aviso("Registro borrado.");
  }

  // --------------------------------------------------------------- contexto
  registrar("app.inicio", {
    api: baseApi() === null ? "(desconocida)" : (baseApi() || "(mismo origen)"),
    contexto_seguro: window.isSecureContext,
    protocolo: location.protocol,
    host: location.host,
    navegador: navigator.userAgent,
    idioma: navigator.language,
    pantalla: (window.screen ? screen.width + "x" + screen.height : null),
    en_linea: navigator.onLine,
  });

  // -------------------------------------------------------------- botones UI
  function enlazarBotones() {
    var descargarBtn = document.getElementById("btn-log");
    if (descargarBtn && !descargarBtn.dataset.logListo) {
      descargarBtn.dataset.logListo = "1";
      descargarBtn.addEventListener("click", function (evento) {
        evento.preventDefault();
        descargar();
        try {
          if (typeof window.cerrarMenu === "function") window.cerrarMenu();
        } catch (_) { /* menú no disponible */ }
      });
    }
    var copiarBtn = document.getElementById("btn-log-copiar");
    if (copiarBtn && !copiarBtn.dataset.logListo) {
      copiarBtn.dataset.logListo = "1";
      copiarBtn.addEventListener("click", function (evento) {
        evento.preventDefault();
        copiar();
      });
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", enlazarBotones);
  } else {
    enlazarBotones();
  }

  window.trazographLog = registrar;
  window.trazograph = {
    registrar: registrar,
    logs: function () { return memoria.slice(); },
    descargar: descargar,
    copiar: copiar,
    limpiar: limpiar,
    sesion: sesion,
  };
})();
