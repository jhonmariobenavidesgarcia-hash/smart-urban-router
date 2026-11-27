/*
 * gui/static/admin.js — panel interno de auditoría de TrazoGraph.
 *
 * No carga login.js ni app.js: es una página independiente con su propia
 * sesión (trazograph_admin_token). Si se llega desde el menú de la app en la
 * misma pestaña, reutiliza el token de sesión ya presente y el backend vuelve
 * a verificar el rol antes de entregar cualquier dato.
 */
(function () {
  "use strict";

  var CLAVE_ADMIN = "trazograph_admin_token";
  var CLAVE_SESION = "trazograph_sesion_v1";
  var CLAVE_MODO = "trazograph_modo_v1";
  var CLAVE_ROL = "trazograph_rol_v1";
  var CLAVE_REMOTA = "trazograph_sesion_remota_v1";
  var nombreAdmin = "";

  function $(id) { return document.getElementById(id); }

  function escapar(texto) {
    return String(texto == null ? "" : texto).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  function base() { return window.TRAZAGRAPH_API_BASE || ""; }

  function tokenActual() {
    try {
      return sessionStorage.getItem(CLAVE_ADMIN) || sessionStorage.getItem(CLAVE_SESION) || "";
    } catch (e) { return ""; }
  }

  async function pedir(ruta, opciones, token) {
    var control = typeof AbortController !== "undefined" ? new AbortController() : null;
    var temporizador = control
      ? setTimeout(function () { control.abort(); }, 25000)
      : null;
    var cabeceras = { "Content-Type": "application/json" };
    if (token) cabeceras.Authorization = "Bearer " + token;
    try {
      var respuesta = await fetch(base() + ruta, {
        method: opciones.method || "GET",
        headers: cabeceras,
        body: opciones.body ? JSON.stringify(opciones.body) : undefined,
        signal: control ? control.signal : undefined,
        // La salida debe llegar aunque la página se cierre justo después.
        keepalive: Boolean(opciones.keepalive),
      });
      var texto = await respuesta.text();
      var datos = {};
      try { datos = texto ? JSON.parse(texto) : {}; } catch (e) { /* cuerpo vacío */ }
      return { ok: respuesta.ok, status: respuesta.status, datos: datos };
    } catch (e) {
      return {
        ok: false,
        status: 0,
        datos: {},
        error: e && e.name === "AbortError"
          ? "El servidor tardó demasiado en responder."
          : "No hay conexión con el servidor.",
      };
    } finally {
      if (temporizador) clearTimeout(temporizador);
    }
  }

  function mostrarAcceso(mensaje) {
    $("admin-panel").classList.add("oculto");
    $("admin-acceso").classList.remove("oculto");
    $("admin-error").textContent = mensaje || "";
  }

  function mostrarPanel() {
    $("admin-acceso").classList.add("oculto");
    $("admin-panel").classList.remove("oculto");
    $("admin-error").textContent = "";
  }

  function fecha(texto) {
    if (!texto) return "—";
    try {
      var d = new Date(texto);
      return isNaN(d.getTime()) ? String(texto) : d.toLocaleString("es-VE");
    } catch (e) { return String(texto); }
  }

  function numero(valor) {
    return typeof valor === "number" ? String(valor) : String(valor == null ? 0 : valor);
  }

  var EVENTOS = {
    ingreso: "Ingresos",
    salida: "Salidas",
    ruta: "Consultas de ruta",
    perfil: "Ediciones de perfil",
    reporte: "Reportes",
  };

  var MOTIVOS = {
    cuenta_no_encontrada: "Cuenta no encontrada",
    contrasena_incorrecta: "Contraseña incorrecta",
    rol_incorrecto: "Rol incorrecto",
    sin_motivo: "Sin motivo",
  };

  function detalleTexto(detalle) {
    if (!detalle || typeof detalle !== "object") return "—";
    if (detalle.origen != null && detalle.destino != null) {
      return "Nodos " + detalle.origen + " → " + detalle.destino +
        (detalle.ms != null ? " · " + detalle.ms + " ms" : "");
    }
    if (detalle.rol) return "Rol: " + detalle.rol;
    try { return JSON.stringify(detalle).slice(0, 90); } catch (e) { return "—"; }
  }

  function renderListado(destino, filas, nombres) {
    if (!filas || !filas.length) {
      destino.innerHTML = '<p class="admin-vacio">Sin eventos registrados.</p>';
      return;
    }
    destino.innerHTML = filas.map(function (f) {
      var clave = String(f.evento || f.motivo || "");
      return '<div class="admin-fila"><span>' + escapar(nombres[clave] || clave) +
        "</span><b>" + numero(f.total) + "</b></div>";
    }).join("");
  }

  function renderTabla(destino, filas, esIngreso) {
    if (!filas || !filas.length) {
      destino.innerHTML = "<tr><td colspan=\"5\">Sin registros.</td></tr>";
      return;
    }
    destino.innerHTML = filas.map(function (f) {
      if (esIngreso) {
        var exito = Boolean(f.exito);
        return "<tr><td>" + escapar(fecha(f.momento)) + "</td><td>" +
          escapar(f.usuario || "—") + "</td><td><span class=\"admin-etiqueta " +
          (exito ? "admin-etiqueta-bien" : "admin-etiqueta-mal") + "\">" +
          (exito ? "Ingreso" : "Fallo") + "</span></td><td>" +
          escapar(MOTIVOS[f.motivo] || f.motivo || "—") + "</td><td>" +
          escapar(f.ip || "—") + "</td></tr>";
      }
      return "<tr><td>" + escapar(fecha(f.momento)) + "</td><td>" +
        escapar(f.usuario || "—") + "</td><td>" +
        '<span class="admin-etiqueta">' + escapar(EVENTOS[f.evento] || f.evento) +
        "</span></td><td>" + escapar(detalleTexto(f.detalle)) + "</td><td>" +
        escapar(f.ip || "—") + "</td></tr>";
    }).join("");
  }

  function render(datos) {
    $("m-cuentas").textContent = numero(datos.total_cuentas);
    $("m-entradas").textContent = numero(datos.total_ingresos);
    $("m-salidas").textContent = numero(datos.total_salidas);
    $("m-rutas").textContent = numero(datos.total_rutas);
    $("m-fallos").textContent = numero(datos.total_fallos);
    $("admin-actualizado").textContent = "Actualizado " + fecha(datos.generado_en);
    $("admin-identidad").textContent =
      "Sesión de administrador" + (nombreAdmin ? " · " + nombreAdmin : "");
    var uso = Object.keys(datos.por_evento || {}).map(function (clave) {
      return { evento: clave, total: datos.por_evento[clave] };
    }).sort(function (a, b) { return b.total - a.total; });
    renderListado($("admin-uso"), uso, EVENTOS);
    renderListado($("admin-fallos"), datos.fallos, MOTIVOS);
    renderTabla($("admin-recientes"), datos.recientes, false);
    renderTabla($("admin-entradas"), datos.entradas, true);
  }

  async function cargar() {
    var token = tokenActual();
    if (!token) { mostrarAcceso(); return; }
    var respuesta = await pedir("/cuentas/admin/auditoria", {}, token);
    if (!respuesta.ok) {
      if (respuesta.status === 401 || respuesta.status === 403) {
        try { sessionStorage.removeItem(CLAVE_ADMIN); } catch (e) { /* privado */ }
        mostrarAcceso("Solo puede entrar la cuenta administradora.");
      } else {
        $("admin-aviso").textContent = respuesta.error ||
          "No se pudo cargar la auditoría. Intenta de nuevo.";
      }
      return;
    }
    $("admin-aviso").textContent = "";
    mostrarPanel();
    render(respuesta.datos);
  }

  async function entrar(evento) {
    evento.preventDefault();
    var boton = $("admin-entrar");
    boton.disabled = true;
    boton.textContent = "Entrando…";
    $("admin-error").textContent = "";
    var respuesta = await pedir("/cuentas/login", {
      method: "POST",
      body: {
        usuario: $("admin-usuario").value.trim(),
        contrasena: $("admin-contrasena").value,
        rol: "administrador",
      },
    });
    boton.disabled = false;
    boton.textContent = "Entrar al panel";
    if (!respuesta.ok || respuesta.datos.rol !== "administrador") {
      $("admin-error").textContent =
        "Credenciales incorrectas o la cuenta no tiene acceso administrativo.";
      return;
    }
    nombreAdmin = [respuesta.datos.nombres, respuesta.datos.apellidos]
      .filter(Boolean).join(" ") || respuesta.datos.usuario;
    try { sessionStorage.setItem(CLAVE_ADMIN, respuesta.datos.token); } catch (e) { /* privado */ }
    await cargar();
  }

  function salir() {
    var token = tokenActual();
    if (token) {
      // Igual que en usuario.js: keepalive garantiza que el aviso llegue al
      // backend aunque la navegación cancele la petición al salir de la página.
      try {
        pedir(
          "/cuentas/salida",
          { method: "POST", body: { token: token }, keepalive: true },
          token
        );
      } catch (e) { /* sin red: se cierra igual */ }
    }
    try {
      sessionStorage.removeItem(CLAVE_ADMIN);
      sessionStorage.removeItem(CLAVE_SESION);
      sessionStorage.removeItem(CLAVE_MODO);
      localStorage.removeItem(CLAVE_ROL);
      localStorage.removeItem(CLAVE_REMOTA);
    } catch (e) { /* modo privado */ }
    window.location.href = "app.html";
  }

  $("admin-form").addEventListener("submit", entrar);
  $("admin-actualizar").addEventListener("click", cargar);
  $("admin-salir").addEventListener("click", salir);
  // Sin "noopener": auditoria.js toma el token de esta pestaña y luego
  // desvincula window.opener, así no hace falta volver a iniciar sesión.
  $("admin-detalle").addEventListener("click", function () {
    window.open("auditoria.html", "_blank");
  });

  if (tokenActual()) cargar();
  else mostrarAcceso();

  setInterval(function () {
    if (!$("admin-panel").classList.contains("oculto")) cargar();
  }, 30000);
})();
