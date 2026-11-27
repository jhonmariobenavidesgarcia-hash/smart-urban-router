/*
 * gui/static/auditoria.js — vista detallada de auditoría de TrazoGraph.
 *
 * Página independiente: no carga login.js ni app.js. Reutiliza el token del
 * panel admin (o de la app, si se abrió desde el menú) y el backend vuelve a
 * verificar el rol antes de entregar cualquier dato.
 */
(function () {
  "use strict";

  var CLAVE_ADMIN = "trazograph_admin_token";
  var CLAVE_SESION = "trazograph_sesion_v1";
  var CLAVE_MODO = "trazograph_modo_v1";
  var CLAVE_ROL = "trazograph_rol_v1";
  var CLAVE_REMOTA = "trazograph_sesion_remota_v1";
  var TAMANO = 25;
  var nombreAdmin = "";
  var datos = null;
  var estado = {
    tabla: "eventos",
    pagina: { eventos: 1, ingresos: 1, cuentas: 1 },
  };

  function $(id) { return document.getElementById(id); }

  function prefijo(tabla) {
    return { eventos: "au-e-", ingresos: "au-i-", cuentas: "au-c-" }[tabla];
  }

  function escapar(texto) {
    return String(texto == null ? "" : texto).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }

  function base() { return window.TRAZAGRAPH_API_BASE || ""; }

  function tokenActual() {
    var token = "";
    try {
      token = sessionStorage.getItem(CLAVE_ADMIN) ||
        sessionStorage.getItem(CLAVE_SESION) || "";
    } catch (e) { /* modo privado */ }
    if (!token) {
      // Al abrir desde el menú con window.open, el token viaja en la copia de
      // sessionStorage de la pestaña de origen.
      try {
        if (window.opener && window.opener.sessionStorage) {
          token = window.opener.sessionStorage.getItem(CLAVE_ADMIN) ||
            window.opener.sessionStorage.getItem(CLAVE_SESION) || "";
        }
      } catch (e) { /* otro origen */ }
    }
    if (window.opener) {
      try { window.opener = null; } catch (e) { /* ya desvinculada */ }
    }
    return token || "";
  }

  async function pedir(ruta, opciones, token) {
    var control = typeof AbortController !== "undefined"
      ? new AbortController() : null;
    var temporizador = control
      ? setTimeout(function () { control.abort(); }, 30000) : null;
    var cabeceras = { "Content-Type": "application/json" };
    if (token) cabeceras.Authorization = "Bearer " + token;
    try {
      var respuesta = await fetch(base() + ruta, {
        method: opciones.method || "GET",
        headers: cabeceras,
        body: opciones.body ? JSON.stringify(opciones.body) : undefined,
        signal: control ? control.signal : undefined,
        keepalive: Boolean(opciones.keepalive),
      });
      var texto = await respuesta.text();
      var cuerpo = {};
      try { cuerpo = texto ? JSON.parse(texto) : {}; } catch (e) { /* vacío */ }
      return { ok: respuesta.ok, status: respuesta.status, datos: cuerpo };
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
    $("au-panel").classList.add("oculto");
    $("au-acceso").classList.remove("oculto");
    $("au-error").textContent = mensaje || "";
  }

  function mostrarPanel() {
    $("au-acceso").classList.add("oculto");
    $("au-panel").classList.remove("oculto");
    $("au-error").textContent = "";
  }

  function fecha(texto) {
    if (!texto) return "—";
    try {
      var d = new Date(texto);
      return isNaN(d.getTime()) ? String(texto) : d.toLocaleString("es-VE");
    } catch (e) { return String(texto); }
  }

  function dia(texto) { return texto ? String(texto).slice(0, 10) : ""; }

  function numero(valor) {
    return typeof valor === "number" ? String(valor) : String(valor == null ? 0 : valor);
  }

  var EVENTOS = {
    ingreso: "Ingresos", salida: "Salidas", ruta: "Consultas de ruta",
    perfil: "Ediciones de perfil", reporte: "Reportes",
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
    try { return JSON.stringify(detalle).slice(0, 120); } catch (e) { return "—"; }
  }

  function filasDe(tabla) {
    if (!datos) return [];
    return datos[tabla] || [];
  }

  function buscarEn(tabla, fila) {
    if (tabla === "eventos") {
      return [fila.usuario, fila.evento, fila.ip, JSON.stringify(fila.detalle || {})].join(" ");
    }
    if (tabla === "ingresos") {
      return [fila.usuario, fila.motivo, fila.ip,
        fila.exito ? "ingreso correcto" : "fallo"].join(" ");
    }
    return [fila.usuario, fila.nombres, fila.apellidos, fila.cedula,
      fila.correo, fila.telefono, fila.rol].join(" ");
  }

  function fechaDe(tabla, fila) {
    return tabla === "cuentas" ? fila.creado_en : fila.momento;
  }

  function filadas(tabla) {
    var p = prefijo(tabla);
    var q = $(p + "buscar").value.trim().toLowerCase();
    var desde = $(p + "desde") ? $(p + "desde").value : "";
    var hasta = $(p + "hasta") ? $(p + "hasta").value : "";
    var evento = tabla === "eventos" ? $(p + "evento").value : "";
    var resultado = tabla === "ingresos" ? $(p + "resultado").value : "";
    var motivo = tabla === "ingresos" ? $(p + "motivo").value : "";
    var rol = tabla === "cuentas" ? $(p + "rol").value : "";

    return filasDe(tabla).filter(function (f) {
      if (q && buscarEn(tabla, f).toLowerCase().indexOf(q) === -1) return false;
      if (evento && f.evento !== evento) return false;
      if (resultado === "exito" && !f.exito) return false;
      if (resultado === "fallo" && f.exito) return false;
      if (motivo && (f.motivo || "sin_motivo") !== motivo) return false;
      if (rol && (f.rol || "usuario") !== rol) return false;
      var fechaFila = dia(fechaDe(tabla, f));
      if (desde && (!fechaFila || fechaFila < desde)) return false;
      if (hasta && (!fechaFila || fechaFila > hasta)) return false;
      return true;
    });
  }

  function celda(texto) { return "<td>" + escapar(texto == null ? "—" : texto) + "</td>"; }

  function filaHtml(tabla, fila, indice) {
    var inicio = '<tr data-idx="' + indice + '" tabindex="0">';
    if (tabla === "eventos") {
      return inicio + celda(fecha(fila.momento)) + celda(fila.usuario) +
        "<td><span class=\"au-etiqueta\">" + escapar(EVENTOS[fila.evento] || fila.evento) +
        "</span></td>" + celda(detalleTexto(fila.detalle)) + celda(fila.ip) + "</tr>";
    }
    if (tabla === "ingresos") {
      var exito = Boolean(fila.exito);
      return inicio + celda(fecha(fila.momento)) + celda(fila.usuario) +
        "<td><span class=\"au-etiqueta " + (exito ? "au-etiqueta-bien" : "au-etiqueta-mal") +
        "\">" + (exito ? "Ingreso" : "Fallo") + "</span></td>" +
        celda(MOTIVOS[fila.motivo] || fila.motivo || "—") + celda(fila.ip) + "</tr>";
    }
    return inicio + celda(fila.usuario) +
      celda([fila.nombres, fila.apellidos].filter(Boolean).join(" ") || "—") +
      celda(fila.cedula) + celda(fila.correo) +
      "<td><span class=\"au-etiqueta" +
      (fila.rol === "administrador" ? " au-etiqueta-bien" : "") + "\">" +
      escapar(fila.rol || "usuario") + "</span></td>" +
      celda(fecha(fila.creado_en)) + "</tr>";
  }

  function renderTabla(tabla) {
    var p = prefijo(tabla);
    var filas = filadas(tabla);
    var paginas = Math.max(1, Math.ceil(filas.length / TAMANO));
    estado.pagina[tabla] = Math.min(Math.max(estado.pagina[tabla], 1), paginas);
    var desde = (estado.pagina[tabla] - 1) * TAMANO;
    var vista = filas.slice(desde, desde + TAMANO);
    var columnas = tabla === "cuentas" ? 6 : 5;
    var destino = $(p + "tbody");

    if (!vista.length) {
      destino.innerHTML = '<tr class="sin-datos"><td colspan="' + columnas +
        '">Sin registros con esos filtros.</td></tr>';
    } else {
      destino.innerHTML = vista.map(function (f) {
        return filaHtml(tabla, f, filas.indexOf(f));
      }).join("");
    }
    $(p + "info").textContent = filas.length
      ? "Página " + estado.pagina[tabla] + " de " + paginas + " · " +
        filas.length + " registros"
      : "0 registros";
  }

  function llenarSelect(id, valores, textoInicial) {
    var select = $(id);
    var actual = select.value;
    var html = '<option value="">' + escapar(textoInicial) + "</option>";
    valores.forEach(function (valor) {
      html += '<option value="' + escapar(valor) + '">' + escapar(valor) + "</option>";
    });
    select.innerHTML = html;
    select.value = actual;
  }

  function render(datosNuevos) {
    datos = datosNuevos;
    var t = datos.totales || {};
    $("au-m-cuentas").textContent = numero(t.cuentas);
    $("au-m-eventos").textContent = numero(t.eventos);
    $("au-m-ingresos").textContent = numero(t.ingresos);
    $("au-m-exitos").textContent = numero(t.exitos);
    $("au-m-fallos").textContent = numero(t.fallos);
    $("au-n-eventos").textContent = numero(t.eventos);
    $("au-n-ingresos").textContent = numero(t.ingresos);
    $("au-n-cuentas").textContent = numero(t.cuentas);
    $("au-actualizado").textContent = "Actualizado " + fecha(datos.generado_en);
    $("au-identidad").textContent = "Sesión de administrador" +
      (nombreAdmin ? " · " + nombreAdmin : "");

    var eventos = [];
    (datos.eventos || []).forEach(function (f) {
      if (f.evento && eventos.indexOf(f.evento) === -1) eventos.push(f.evento);
    });
    var motivos = [];
    (datos.ingresos || []).forEach(function (f) {
      var m = f.motivo || "sin_motivo";
      if (motivos.indexOf(m) === -1) motivos.push(m);
    });
    llenarSelect("au-e-evento", eventos, "Todos los eventos");
    llenarSelect("au-i-motivo", motivos, "Todos los motivos");

    renderTabla("eventos");
    renderTabla("ingresos");
    renderTabla("cuentas");
  }

  function cambiarTabla(tabla) {
    estado.tabla = tabla;
    ["eventos", "ingresos", "cuentas"].forEach(function (nombre) {
      $("au-seccion-" + nombre).classList.toggle("oculto", nombre !== tabla);
    });
    Array.prototype.forEach.call(document.querySelectorAll(".au-pestana"), function (boton) {
      var activo = boton.getAttribute("data-tabla") === tabla;
      boton.classList.toggle("activo", activo);
      boton.setAttribute("aria-selected", activo ? "true" : "false");
    });
  }

  function abrirDetalle(tabla, indice) {
    var fila = filadas(tabla)[indice];
    if (!fila) return;
    var titulos = {
      eventos: "Detalle del evento",
      ingresos: "Detalle del ingreso",
      cuentas: "Detalle de la cuenta",
    };
    $("au-modal-titulo").textContent = titulos[tabla];
    $("au-modal-cuerpo").textContent = JSON.stringify(fila, null, 2);
    $("au-modal-copiar").textContent = "Copiar JSON";
    $("au-modal").classList.remove("oculto");
    $("au-modal-cerrar").focus();
  }

  function cerrarDetalle() { $("au-modal").classList.add("oculto"); }

  async function cargar() {
    var token = tokenActual();
    if (!token) { mostrarAcceso(); return; }
    var respuesta = await pedir("/cuentas/admin/auditoria/detalle", {}, token);
    if (!respuesta.ok) {
      if (respuesta.status === 401 || respuesta.status === 403) {
        try { sessionStorage.removeItem(CLAVE_ADMIN); } catch (e) { /* privado */ }
        mostrarAcceso("Solo puede entrar la cuenta administradora.");
      } else {
        $("au-aviso").textContent = respuesta.error ||
          "No se pudo cargar la auditoría. Intenta de nuevo.";
      }
      return;
    }
    $("au-aviso").textContent = "";
    mostrarPanel();
    render(respuesta.datos);
  }

  async function entrar(evento) {
    evento.preventDefault();
    var boton = $("au-entrar");
    boton.disabled = true;
    boton.textContent = "Entrando…";
    $("au-error").textContent = "";
    var respuesta = await pedir("/cuentas/login", {
      method: "POST",
      body: {
        usuario: $("au-usuario").value.trim(),
        contrasena: $("au-contrasena").value,
        rol: "administrador",
      },
    });
    boton.disabled = false;
    boton.textContent = "Entrar a la auditoría";
    if (!respuesta.ok || respuesta.datos.rol !== "administrador") {
      $("au-error").textContent =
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
      try {
        pedir("/cuentas/salida",
          { method: "POST", body: { token: token }, keepalive: true }, token);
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

  function instalarEventos() {
    $("au-form").addEventListener("submit", entrar);
    $("au-actualizar").addEventListener("click", cargar);
    $("au-salir").addEventListener("click", salir);
    $("au-modal-cerrar").addEventListener("click", cerrarDetalle);
    $("au-modal").addEventListener("click", function (evento) {
      if (evento.target === $("au-modal")) cerrarDetalle();
    });
    $("au-modal-copiar").addEventListener("click", async function () {
      var boton = $("au-modal-copiar");
      try {
        await navigator.clipboard.writeText($("au-modal-cuerpo").textContent);
        boton.textContent = "Copiado";
      } catch (e) {
        boton.textContent = "Selecciona y copia";
      }
    });

    Array.prototype.forEach.call(document.querySelectorAll(".au-pestana"), function (boton) {
      boton.addEventListener("click", function () {
        cambiarTabla(boton.getAttribute("data-tabla"));
      });
    });

    ["eventos", "ingresos", "cuentas"].forEach(function (tabla) {
      var p = prefijo(tabla);
      var controles = [
        p + "buscar", p + "evento", p + "resultado", p + "motivo",
        p + "rol", p + "desde", p + "hasta",
      ];
      controles.forEach(function (id) {
        var control = $(id);
        if (!control) return;
        control.addEventListener(control.tagName === "INPUT" && control.type === "search"
          ? "input" : "change", function () {
          estado.pagina[tabla] = 1;
          renderTabla(tabla);
        });
      });

      document.querySelectorAll('[data-limpiar="' + tabla + '"]').forEach(function (boton) {
        boton.addEventListener("click", function () {
          controles.forEach(function (id) {
            var control = $(id);
            if (control) control.value = "";
          });
          estado.pagina[tabla] = 1;
          renderTabla(tabla);
        });
      });

      document.querySelectorAll('[data-pagina="' + tabla + '"]').forEach(function (boton) {
        boton.addEventListener("click", function () {
          estado.pagina[tabla] += Number(boton.getAttribute("data-paso"));
          renderTabla(tabla);
        });
      });

      var cuerpo = $(p + "tbody");
      cuerpo.addEventListener("click", function (evento) {
        var fila = evento.target.closest("tr[data-idx]");
        if (fila) abrirDetalle(tabla, Number(fila.getAttribute("data-idx")));
      });
      cuerpo.addEventListener("keydown", function (evento) {
        if (evento.key !== "Enter") return;
        var fila = evento.target.closest("tr[data-idx]");
        if (fila) abrirDetalle(tabla, Number(fila.getAttribute("data-idx")));
      });
    });
  }

  instalarEventos();
  if (tokenActual()) cargar();
  else mostrarAcceso();

  setInterval(function () {
    if (!$("au-panel").classList.contains("oculto")) cargar();
  }, 60000);
})();
