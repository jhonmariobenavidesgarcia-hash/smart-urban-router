/*
 * gui/static/login.js — acceso de demostración a la interfaz de TrazoGraph.
 *
 * No hay campo "Usuario" ni botones de rellenado: la persona escribe sus
 * nombres y apellidos, o entra directo con la cuenta de demostración. La app
 * real (app.js) NO se carga hasta que se elige una de estas opciones.
 */
(function () {
  "use strict";

  var CLAVE_SESION = "trazograph_sesion_v1";
  var overlay = document.getElementById("login-overlay");
  var error = document.getElementById("login-error");
  var aviso = document.getElementById("login-aviso");
  var appCargada = false;
  var U = window.trazographUsuario;
  var C = window.trazographCuenta;

  function cargarApp() {
    if (appCargada || window.__TRAZOGRAPH_APP_CARGADA__) {
      appCargada = true;
      if (overlay) overlay.classList.add("oculto");
      return;
    }
    if (document.querySelector('script[data-trazograph-app], script[src*="app.js"]')) {
      appCargada = true;
      if (overlay) overlay.classList.add("oculto");
      return;
    }
    appCargada = true;
    if (overlay) overlay.classList.add("oculto");
    var script = document.createElement("script");
    script.dataset.trazographApp = "1";
    script.src = "app.js?v=20261127a";
    document.body.appendChild(script);
  }

  function mostrarError(texto) {
    if (error) error.textContent = texto || "";
    if (texto && aviso) aviso.textContent = "";
  }

  function mostrarAviso(texto) {
    if (aviso) aviso.textContent = texto || "";
    if (error) error.textContent = "";
  }

  function seleccionarTab(nombre) {
    var crear = nombre === "crear";
    var tabIngresar = document.getElementById("login-tab-ingresar");
    var tabCrear = document.getElementById("login-tab-crear");
    if (tabIngresar) {
      tabIngresar.classList.toggle("activo", !crear);
      tabIngresar.setAttribute("aria-selected", String(!crear));
    }
    if (tabCrear) {
      tabCrear.classList.toggle("activo", crear);
      tabCrear.setAttribute("aria-selected", String(crear));
    }
    var formIngresar = document.getElementById("login-form");
    var formCrear = document.getElementById("registro-form");
    if (formIngresar) {
      formIngresar.classList.toggle("oculto", crear);
      formIngresar.setAttribute("aria-hidden", String(crear));
    }
    if (formCrear) {
      formCrear.classList.toggle("oculto", !crear);
      formCrear.setAttribute("aria-hidden", String(!crear));
    }
    mostrarError("");
    if (aviso) aviso.textContent = "";
    var primero = document.getElementById(crear ? "registro-nombres" : "login-nombre");
    if (primero && !crear) primero.focus();
  }

  function cerrarSesion() {
    if (U) U.cerrarSesion();
    else {
      sessionStorage.removeItem(CLAVE_SESION);
      sessionStorage.removeItem("trazograph_modo_v1");
    }
    window.location.reload();
  }

  window.trazographCerrarSesion = cerrarSesion;

  var btnSalir = document.getElementById("btn-salir");
  if (btnSalir) btnSalir.addEventListener("click", cerrarSesion);

  var btnAdmin = document.getElementById("btn-admin");
  if (btnAdmin) btnAdmin.addEventListener("click", function () {
    // Misma pestaña: sessionStorage viaja con la sesión ya iniciada.
    window.location.href = "admin.html";
  });

  var btnAuditoria = document.getElementById("btn-auditoria");
  if (btnAuditoria) btnAuditoria.addEventListener("click", function () {
    // Pestaña nueva: auditoria.js recoge el token de esta pestaña.
    window.open("auditoria.html", "_blank");
  });

  if (sessionStorage.getItem(CLAVE_SESION)) {
    cargarApp();
    return;
  }

  function soloLetrasEspacios(valor) {
    return String(valor == null ? "" : valor).replace(/[^A-Za-zÁÉÍÓÚÜÑáéíóúüÑ ]+/g, "").replace(/\s{2,}/g, " ").toUpperCase().slice(0, 50);
  }
  var RE_EMOJI_CORREO=/\p{Extended_Pictographic}|\p{Emoji_Modifier}|\uFE0F|\u200D/gu;
  function limpiarEmojiCorreo(valor){var t=String(valor==null?"":valor); try{RE_EMOJI_CORREO.lastIndex=0; return t.replace(RE_EMOJI_CORREO,"");}catch(_){return t.replace(/[\u2600-\u27BF\uD83C-\uDBFF\uDC00-\uDFFF\uFE0F\u200D]/g,"");}}
  function filtrarCorreo(valor) {
    return limpiarEmojiCorreo(valor).toLowerCase().replace(/[^a-z0-9.!#$%&'*+/=?^_`{|}~@-]/g, "").slice(0, 120);
  }
  function configurarCedula(inputId, prefijoId) {
    var el = document.getElementById(inputId);
    var prefijoInput = document.getElementById(prefijoId);
    if (!el) return;
    function prefijoActual() { return prefijoInput && prefijoInput.value === "E" ? "E" : "V"; }
    function syncBotones(p) {
      if (prefijoInput) prefijoInput.value = p;
      document.querySelectorAll('.cedula-prefijo-btn[data-target="' + inputId + '"]').forEach(function (btn) {
        var activo = btn.getAttribute("data-prefijo") === p;
        btn.classList.toggle("activo", activo);
        btn.setAttribute("aria-pressed", activo ? "true" : "false");
      });
    }
    function aplicar() {
      el.value = String(el.value || "").replace(/[^0-9]/g, "").slice(0, 8);
    }
    document.querySelectorAll('.cedula-prefijo-btn[data-target="' + inputId + '"]').forEach(function (btn) {
      btn.addEventListener("click", function () { syncBotones(btn.getAttribute("data-prefijo") === "E" ? "E" : "V"); el.focus(); });
    });
    el.addEventListener("input", aplicar);
    syncBotones(prefijoActual());
    aplicar();
  }
  function configurarTelefono(inputId, tipoId) {
    var input = document.getElementById(inputId);
    var tipo = document.getElementById(tipoId);
    if (!input || !tipo) return;
    function syncBotones(p) {
      tipo.value = p;
      document.querySelectorAll('.telefono-prefijo-btn[data-target="' + inputId + '"]').forEach(function (btn) {
        var activo = btn.getAttribute("data-prefijo") === p;
        btn.classList.toggle("activo", activo);
        btn.setAttribute("aria-pressed", activo ? "true" : "false");
      });
    }
    function aplicar() {
      if (tipo.value === "extranjero") {
        var ext = String(input.value || "").replace(/[^\d+]/g, "");
        ext = "+" + ext.replace(/\+/g, "").replace(/\D/g, "").slice(0, 15);
        input.value = ext === "+" ? "+" : ext;
        input.maxLength = 16;
        input.minLength = 9;
        input.pattern = "\\+\\d{8,15}";
        input.placeholder = "+573001234567";
        input.title = "Teléfono extranjero: + y 8 a 15 dígitos.";
      } else {
        var d = String(input.value || "").replace(/\D/g, "");
        if (d.length === 12 && d.slice(0, 2) === "58") d = d.slice(2);
        if (d.length === 11 && d.charAt(0) === "0") d = d.slice(1);
        d = d.slice(0, 10);
        input.value = d.length > 3 ? d.slice(0, 3) + "-" + d.slice(3) : d;
        input.maxLength = 11;
        input.minLength = 10;
        input.pattern = "(?:412|414|424|416|426|2\\d\\d)-?\\d{7}";
        input.placeholder = "412-1234567";
        input.title = "Teléfono venezolano: +58 y 10 dígitos (ej. 412-1234567).";
      }
    }
    document.querySelectorAll('.telefono-prefijo-btn[data-target="' + inputId + '"]').forEach(function (btn) {
      btn.addEventListener("click", function () {
        var p = btn.getAttribute("data-prefijo") === "extranjero" ? "extranjero" : "ve";
        syncBotones(p);
        input.value = "";
        aplicar();
        input.focus();
      });
    });
    input.addEventListener("input", aplicar);
    input.addEventListener("focus", function () { if (tipo.value === "extranjero" && !input.value) input.value = "+"; });
    syncBotones(tipo.value === "extranjero" ? "extranjero" : "ve");
    aplicar();
  }
  var RE_EMOJI = null;
  try { RE_EMOJI = new RegExp("\\p{Extended_Pictographic}", "gu"); } catch (_) { RE_EMOJI = /[\u2600-\u27BF\uD83C-\uDBFF\uDC00-\uDFFF]/g; }

  function limpiarEmojiClave(valor) {
    var texto = String(valor || "");
    if (!RE_EMOJI) return { valor: texto, cambio: false };
    RE_EMOJI.lastIndex = 0;
    var limpio = texto.replace(RE_EMOJI, "");
    return { valor: limpio, cambio: limpio !== texto };
  }

  function avisarEmojiClave(el) {
    var msg = el && el.closest(".login-formulario, #form-clave, .cuenta-form");
    var aviso = document.getElementById("login-error");
    if (aviso) {
      aviso.textContent = "Los emojis no están permitidos en la contraseña.";
      aviso.className = "login-aviso";
      clearTimeout(el.__emojiTimer);
      el.__emojiTimer = setTimeout(function () {
        if (aviso.textContent === "Los emojis no están permitidos en la contraseña.") {
          aviso.textContent = "";
          aviso.className = "login-error";
        }
      }, 2200);
    }
  }

  function configurarCampoClave(id) {
    var el = document.getElementById(id);
    if (!el || el.__claveConfigurada) return;
    el.__claveConfigurada = true;
    function limpiar(mostrarAviso) {
      var r = limpiarEmojiClave(el.value);
      if (r.cambio) {
        var pos = el.selectionStart;
        el.value = r.valor;
        if (typeof pos === "number") el.setSelectionRange(Math.max(0, pos - 1), Math.max(0, pos - 1));
        if (mostrarAviso !== false) avisarEmojiClave(el);
      }
    }
    el.addEventListener("input", function () { limpiar(true); });
    el.addEventListener("paste", function () { setTimeout(function () { limpiar(true); }, 0); });
  }

  function inputClaveDesdeBoton(btn) {
    if (!btn) return null;
    var id = btn.getAttribute("data-toggle-password");
    var input = id ? document.getElementById(id) : null;
    if (input) return input;
    var wrap = btn.closest ? btn.closest(".clave-wrap, .login-campo, label, .cuenta-form") : null;
    if (wrap) input = wrap.querySelector('input[type="password"], input[type="text"][autocomplete*="password"], input[type="text"][data-clave-visible="1"]');
    return input;
  }

  function alternarVisibilidadClave(btn) {
    if (!btn) return;
    var input = inputClaveDesdeBoton(btn);
    if (!input) return;
    var mostrar = input.type === "password";
    input.type = mostrar ? "text" : "password";
    if (mostrar) input.setAttribute("data-clave-visible", "1"); else input.removeAttribute("data-clave-visible");
    btn.setAttribute("aria-pressed", mostrar ? "true" : "false");
    btn.setAttribute("aria-label", mostrar ? "Ocultar contraseña" : "Mostrar contraseña");
    var icono = btn.querySelector("i");
    if (icono) icono.className = mostrar ? "fa-regular fa-eye-slash" : "fa-regular fa-eye";
    try { input.focus({ preventScroll: true }); } catch (_) { input.focus(); }
  }

  function configurarTogglesClave(raiz) {
    (raiz || document).querySelectorAll(".btn-ojo[data-toggle-password]").forEach(function (btn) {
      if (btn.__configurado) return;
      btn.__configurado = true;
      btn.setAttribute("type", "button");
      btn.addEventListener("click", function (e) { e.preventDefault(); alternarVisibilidadClave(btn); });
    });
  }

  if (!document.__tgToggleClaveDelegado) {
    document.__tgToggleClaveDelegado = true;
    var handler = function (e) {
      var t = e.target;
      var btn = t && t.closest ? t.closest('.btn-ojo, [data-toggle-password], .clave-wrap button, button[aria-label*="contrase"]') : null;
      if (!btn) return;
      if (!btn.classList.contains("btn-ojo") && !btn.hasAttribute("data-toggle-password")) {
        var enWrap = btn.closest ? btn.closest(".clave-wrap") : null;
        if (!enWrap) return;
      }
      e.preventDefault();
      if (e.stopPropagation) e.stopPropagation();
      alternarVisibilidadClave(btn);
    };
    document.addEventListener("click", handler, true);
    document.addEventListener("pointerdown", function(e){
      var btn = e.target && e.target.closest ? e.target.closest('.btn-ojo[data-toggle-password]') : null;
      if (btn) e.preventDefault();
    }, true);
  }

  function configurarCamposCuenta() {
    ["registro-nombres", "registro-apellidos", "login-nombre"].forEach(function (id) {
      var el = document.getElementById(id);
      if (!el) return;
      el.addEventListener("input", function () {
        var pos = el.selectionStart;
        var antes = el.value;
        el.value = soloLetrasEspacios(el.value);
        if (el.value !== antes && typeof pos === "number") el.setSelectionRange(pos - 1, pos - 1);
      });
    });
    var correo = document.getElementById("registro-correo");
    if (correo) {
      var limpiar = function(){ correo.value = filtrarCorreo(correo.value); };
      correo.addEventListener("input", limpiar);
      correo.addEventListener("paste", function(){ setTimeout(limpiar, 0); });
    }
    configurarCedula("registro-cedula", "registro-cedula-prefijo");
    configurarTelefono("registro-telefono", "registro-tipo-telefono");
    ["login-contrasena", "registro-contrasena", "registro-palabra", "cuenta-palabra"].forEach(configurarCampoClave);
    configurarTogglesClave(document);
  }

  var tabIngresar = document.getElementById("login-tab-ingresar");
  var tabCrear = document.getElementById("login-tab-crear");
  if (tabIngresar) tabIngresar.addEventListener("click", function () { seleccionarTab("ingresar"); });
  if (tabCrear) tabCrear.addEventListener("click", function () { seleccionarTab("crear"); });
  [tabIngresar, tabCrear].forEach(function (tab, i, lista) {
    if (!tab) return;
    tab.addEventListener("keydown", function (e) {
      if (!["ArrowLeft", "ArrowRight"].includes(e.key)) return;
      e.preventDefault();
      var otro = lista[(i + 1) % lista.length];
      seleccionarTab(otro === tabCrear ? "crear" : "ingresar");
      otro.focus();
    });
  });
  configurarCamposCuenta();
  if (new URLSearchParams(location.search).get("crear") === "1") seleccionarTab("crear");

  /** El backend sigue recibiendo {usuario, contrasena}; el nombre de usuario
   *  es un detalle interno que la interfaz ya no le pide a la persona. */
  async function iniciarRemoto(usuario, contrasena) {
    var base = window.TRAZAGRAPH_API_BASE || "";
    var controlador = typeof AbortController !== "undefined" ? new AbortController() : null;
    var timer = controlador ? setTimeout(function () { controlador.abort(); }, 25000) : null;
    var respuesta;
    try {
      respuesta = await fetch(base + "/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ usuario: usuario, contrasena: contrasena }),
        signal: controlador ? controlador.signal : undefined,
      });
    } finally {
      if (timer) clearTimeout(timer);
    }
    if (!respuesta.ok) {
      var detalle = "Credenciales incorrectas";
      try {
        var cuerpo = await respuesta.json();
        detalle = cuerpo.detail || detalle;
      } catch (_) { /* respuesta sin JSON */ }
      throw new Error(detalle);
    }
    var datos = await respuesta.json();
    sessionStorage.setItem(CLAVE_SESION, datos.token);
    sessionStorage.setItem("trazograph_modo_v1", "usuario");
    return datos;
  }

  function errorLegible(fallo, errorLocal) {
    var mensaje = (fallo && (fallo.message || fallo.error)) || "";
    var abortado = fallo && fallo.name === "AbortError";
    if (errorLocal) {
      return errorLocal + " Para la cuenta de demostración, usa el botón 🚀.";
    }
    if (fallo && fallo.servidorDisponible === false) {
      return mensaje || "No pudimos conectar con el servidor. Revisa tu conexión o entra como invitado.";
    }
    if (abortado || !navigator.onLine || /fetch|network|failed|load failed/i.test(mensaje)) {
      return "El servidor no respondió (puede estar despertando). Intenta de nuevo en unos segundos o entra como invitado.";
    }
    if (mensaje === "Credenciales incorrectas") {
      return "No encontramos esa cuenta. Revisa nombres y apellidos o entra como invitado.";
    }
    return mensaje || "No se pudo iniciar sesión. Intenta de nuevo o entra como invitado.";
  }

  // ------------------------------------------------------ crear cuenta
  var formRegistro = document.getElementById("registro-form");
  var botonCrear = document.getElementById("registro-crear");

  if (formRegistro) formRegistro.addEventListener("submit", async function (evento) {
    evento.preventDefault();
    mostrarError("");
    if (!U) { mostrarError("Falta el módulo de usuario."); return; }
    function valor(id) { var el = document.getElementById(id); return el ? el.value.trim() : ""; }
    function clave(id) { var el = document.getElementById(id); return el ? el.value : ""; }
    // Mismo validador que usa cuenta.js y usuario.js: dominios exactos.
    var errorCorreo = U.validarCorreo ? U.validarCorreo(valor("registro-correo"), true) : null;
    if (errorCorreo) { mostrarError(errorCorreo); return; }
    if (botonCrear) { botonCrear.disabled = true; botonCrear.textContent = "Creando…"; }

    // La foto se procesa antes de enviar el registro para que la BD y el
    // localStorage reciban exactamente la misma imagen comprimida.
    var inputFoto = document.getElementById("registro-cedula-foto");
    var archivo = inputFoto && inputFoto.files && inputFoto.files[0];
    var datosFoto = null;
    var nombreFoto = "";
    if (archivo && C) {
      try {
        datosFoto = await C.prepararFotoCedula(archivo);
        nombreFoto = archivo.name;
      } catch (e) {
        if (inputFoto) inputFoto.value = "";
        mostrarAviso(e && e.message ? e.message : "No se pudo adjuntar la foto.");
      }
    }

    var resultado;
    try {
      resultado = await U.crearRemoto({
        nombres: valor("registro-nombres"),
        apellidos: valor("registro-apellidos"),
        contrasena: clave("registro-contrasena"),
        cedula: valor("registro-cedula"),
        cedulaPrefijo: valor("registro-cedula-prefijo") || "V",
        tipoTelefono: valor("registro-tipo-telefono") || "ve",
        telefono: valor("registro-telefono"),
        correo: valor("registro-correo"),
        palabra: clave("registro-palabra"),
        cedulaFoto: datosFoto,
        cedulaFotoNombre: nombreFoto,
      });
    } catch (fallo) {
      resultado = { ok: false, error: (fallo && fallo.message) || "No se pudo crear la cuenta." };
    }
    if (!resultado.ok) {
      mostrarError(resultado.servidorDisponible === false
        ? errorLegible(resultado, "")
        : resultado.error);
      if (botonCrear) { botonCrear.disabled = false; botonCrear.textContent = "Crear cuenta y entrar"; }
      return;
    }

    if (datosFoto && C) C.guardarFotoCedula(datosFoto, nombreFoto, true);
    cargarApp();
  });

  // ------------------------------------------------------------- ingresar
  var form = document.getElementById("login-form");
  var boton = document.getElementById("login-entrar");

  if (form) form.addEventListener("submit", async function (evento) {
    evento.preventDefault();
    mostrarError("");
    var entrada = document.getElementById("login-nombre");
    var nombre = entrada ? entrada.value.trim() : "";
    var contrasena = document.getElementById("login-contrasena").value;

    if (boton) { boton.disabled = true; boton.textContent = "Entrando…"; }
    var remoto = U ? await U.ingresarRemoto(nombre, contrasena) : {
      ok: false, servidorDisponible: false, error: "Falta el módulo de usuario."
    };
    if (remoto.ok) {
      cargarApp();
      return;
    }

    // Si el backend no responde, se permite la copia local con aviso claro.
    // Nunca se presenta como "cuenta no encontrada".
    if (U) {
      var local = U.ingresar(nombre, contrasena);
      if (local.ok) {
        mostrarAviso(remoto.servidorDisponible === false
          ? "Sin conexión con el servidor: entraste con la copia guardada en este dispositivo."
          : "Esta cuenta aún no está sincronizada: entraste con la copia de este dispositivo. Créala de nuevo para usarla en el celular.");
        cargarApp();
        return;
      }
    }
    mostrarError(errorLegible(remoto, ""));
    if (boton) { boton.disabled = false; boton.textContent = "Entrar"; }
  });

  var btnDemo = document.getElementById("login-demo");
  if (btnDemo) btnDemo.addEventListener("click", async function () {
    mostrarError("");
    btnDemo.disabled = true;
    var textoOriginal = btnDemo.textContent;
    btnDemo.textContent = "Entrando…";
    try {
      await iniciarRemoto("demo", "trazograph2026");
      if (U) U.sesionDemo();
      cargarApp();
    } catch (fallo) {
      mostrarError(errorLegible(fallo, ""));
      btnDemo.disabled = false;
      btnDemo.textContent = textoOriginal;
    }
  });

  // -------------------------------------------------------------- invitado
  var btnInvitado = document.getElementById("login-invitado");
  if (btnInvitado) btnInvitado.addEventListener("click", function () {
    if (U) U.iniciarInvitado();
    else {
      sessionStorage.setItem(CLAVE_SESION, "invitado:" + Date.now());
      sessionStorage.setItem("trazograph_modo_v1", "invitado");
    }
    cargarApp();
  });
})();
