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
    script.src = "app.js?v=20261124k";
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

  if (sessionStorage.getItem(CLAVE_SESION)) {
    cargarApp();
    return;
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
    var mensaje = fallo && fallo.message ? fallo.message : "";
    var abortado = fallo && fallo.name === "AbortError";
    if (errorLocal) {
      return errorLocal + " Para la cuenta de demostración, usa el botón 🚀.";
    }
    if (abortado) {
      return "El servidor tardó en responder (puede estar despertando). Intenta de nuevo en unos segundos.";
    }
    if (!navigator.onLine || /fetch|network|failed|load failed/i.test(mensaje)) {
      return "No pudimos conectar con el servidor. Revisa tu conexión o entra como invitado.";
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
    if (botonCrear) { botonCrear.disabled = true; botonCrear.textContent = "Creando…"; }

    // El identificador se deriva en usuario.js; aquí solo se envían los datos
    // que la persona realmente escribió: nombres y apellidos.
    var resultado = U.crear({
      nombres: valor("registro-nombres"),
      apellidos: valor("registro-apellidos"),
      contrasena: clave("registro-contrasena"),
      cedula: valor("registro-cedula"),
      telefono: valor("registro-telefono"),
      correo: valor("registro-correo"),
      palabra: clave("registro-palabra"),
    });
    if (!resultado.ok) {
      mostrarError(resultado.error);
      if (botonCrear) { botonCrear.disabled = false; botonCrear.textContent = "Crear cuenta y entrar"; }
      return;
    }

    var inputFoto = document.getElementById("registro-cedula-foto");
    var archivo = inputFoto && inputFoto.files && inputFoto.files[0];
    if (archivo && C) {
      try {
        var datos = await C.prepararFotoCedula(archivo);
        C.guardarFotoCedula(datos, archivo.name);
      } catch (_) {
        mostrarAviso("Cuenta creada. Puedes adjuntar la foto de la cédula en 👤 Mi cuenta.");
      }
    }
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

    // 1) Cuenta creada en este equipo: se busca por nombre visible.
    var errorLocal = "";
    if (U) {
      var local = U.ingresar(nombre, contrasena);
      if (local.ok) { cargarApp(); return; }
      errorLocal = local.error || "";
    }

    if (boton) { boton.disabled = true; boton.textContent = "Entrando…"; }
    try {
      await iniciarRemoto(nombre, contrasena);
      if (U) U.sesionDemo();
      cargarApp();
    } catch (fallo) {
      mostrarError(errorLegible(fallo, errorLocal));
      if (boton) { boton.disabled = false; boton.textContent = "Entrar"; }
    }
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
