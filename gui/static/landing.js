/*
 * gui/static/landing.js — portada: navbar por estado y precios del plan.
 *
 * Tres estados para la misma navbar:
 *   - Sin cuenta en este equipo: "Crear cuenta" + "Probar la app".
 *   - Con cuenta guardada pero sesión cerrada: "Ingresar" + "Modo consulta".
 *   - Con sesión iniciada (usuario o demo): avatar con nombre y menú de usuario.
 *
 * Todos los importes visibles salen de config.js (TRAZAGRAPH_TARIFAS), la
 * misma fuente que usan cuenta.js y app.js; aquí no se repite ningún precio.
 */
(function () {
  "use strict";

  var U = window.trazographUsuario;
  var T = window.TRAZAGRAPH_TARIFAS;
  var invitado = document.getElementById("nav-invitado");
  var guardada = document.getElementById("nav-guardada");
  var logueado = document.getElementById("nav-logueado");
  var menu = document.getElementById("nav-user-menu");
  var botonUser = document.getElementById("nav-user-btn");

  function mostrar(el, si) { if (el) el.classList.toggle("oculto", !si); }
  function texto(id, valor) {
    var el = document.getElementById(id);
    if (el) el.textContent = valor;
  }
  function enriquecido(id, valor) {
    var el = document.getElementById(id);
    if (el) el.innerHTML = valor;
  }

  /** Pinta los precios de la portada desde la configuración compartida. */
  function pintarPrecios() {
    if (!T || !T.planes || !T.planes.length) return; // fallback: texto HTML
    var bs = T.bs || function (v) {
      return "Bs " + Number(v || 0).toLocaleString("es-VE");
    };
    var usd = T.usd || function (v) { return "US$ " + Number(v || 0).toFixed(2); };
    var planes = T.planes;
    var mensual = T.planPorId ? T.planPorId("mensual") : planes[0];
    var dias = mensual.dias;

    texto("pase-eyebrow", "Pago único · " + dias + " días");
    texto("pase-lead-dias", String(dias));
    texto("precio-mensual", bs(mensual.bs));
    texto("periodo-mensual", "/ " + dias + " días");
    // Comparativa ilustrativa: 60 y 100 pasajes al mes a la tarifa legal.
    texto("precio-diario", bs(T.pasajeBs * 60) + " – " + bs(T.pasajeBs * 100));
    texto("precio-pase-mensual", bs(mensual.bs) + " / mes");
    texto("precio-ahorro", "Ahorra hasta " +
      bs(Math.max(0, T.pasajeBs * 100 - mensual.bs)) + " al mes");
    texto("precio-dias-lista", String(dias));
    texto("precio-dias-vigencia", String(dias));
    texto("precio-nota-dias", String(dias));
    texto("precio-pasaje", usd(T.pasajeUsd));

    var otros = planes.filter(function (p) {
      return p.id !== mensual.id;
    }).map(function (p) {
      return p.nombre + " <b>" + bs(p.bs) + "</b> (–" + p.descuento + "%)";
    });
    enriquecido("precio-nota-planes", otros.join(" · "));
    texto("modal-dias", String(dias));
    texto("modal-nota-dias", String(dias));
    pintarPlanes(bs, usd);
  }

  /** Muestra los MISMOS tres planes del sistema, con Bs y su equivalente USD. */
  function pintarPlanes(bs, usd) {
    var contenedor = document.getElementById("planes-lista");
    if (!contenedor || !T || !T.planes) return;
    contenedor.innerHTML = T.planes.map(function (p, i) {
      var descuento = p.descuento
        ? p.descuento + "% de descuento" : "Sin descuento";
      var dolares = usd(Number(p.bs) / Number(T.tasaBsPorUsd || 1));
      return '<div class="plan-card' + (i === 0 ? " destacado" : "") + '">' +
        "<b>" + (p.nombre || "Plan") + "</b>" +
        "<span>" + p.dias + " días · " + descuento + "</span>" +
        "<strong>" + bs(p.bs) + "<small>" + dolares + "</small></strong>" +
        "</div>";
    }).join("");
  }

  function pintar() {
    var usuario = U && U.esUsuario();
    var hayCuenta = U && U.tieneCuentaGuardada();

    mostrar(invitado, !usuario && !hayCuenta);
    mostrar(guardada, !usuario && hayCuenta);
    mostrar(logueado, usuario);

    if (!usuario || !U) return;
    var avatar = document.getElementById("nav-avatar");
    var nombre = document.getElementById("nav-user-nombre");
    var completo = document.getElementById("nav-user-nombre-completo");
    var plan = document.getElementById("nav-user-plan");
    if (avatar) avatar.textContent = U.iniciales();
    if (nombre) nombre.textContent = U.nombreCorto();
    if (completo) completo.textContent = U.nombre();
    if (plan) plan.textContent = U.handle() + " · " +
      (U.planActivo() ? "Pase Libre activo" : "Sin plan");
  }

  function abrirMenu(abrir) {
    if (!menu) return;
    menu.classList.toggle("oculto", !abrir);
    if (botonUser) botonUser.setAttribute("aria-expanded", String(abrir));
  }

  if (botonUser) botonUser.addEventListener("click", function (e) {
    e.stopPropagation();
    abrirMenu(menu && menu.classList.contains("oculto"));
  });

  var btnIngresar = document.getElementById("nav-ingresar");
  if (btnIngresar) btnIngresar.addEventListener("click", function () {
    window.location.href = "app.html";
  });
  var btnCrear = document.getElementById("nav-crear");
  if (btnCrear) btnCrear.addEventListener("click", function () {
    window.location.href = "app.html?crear=1";
  });
  var btnCerrar = document.getElementById("nav-cerrar");
  if (btnCerrar && U) btnCerrar.addEventListener("click", function () {
    U.cerrarSesion();
    window.location.reload();
  });

  document.addEventListener("click", function (e) {
    if (!e.target.closest("#nav-logueado")) abrirMenu(false);
  });

  // app.html interpreta ?crear=1 para abrir directamente el formulario de
  // registro; el landing solo necesita llevar al visitante hasta allí.
  pintarPrecios();
  pintar();
})();
