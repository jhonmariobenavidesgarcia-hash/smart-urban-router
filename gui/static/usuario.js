/*
 * gui/static/usuario.js — identidad de demostración de TrazoGraph.
 *
 * La persona se identifica por sus NOMBRES y APELLIDOS (puede escribir dos de
 * cada uno). El "usuario" con @ desapareció de la interfaz: internamente se
 * guarda un identificador derivado del primer nombre y primer apellido para
 * conservar compatibilidad con cuentas ya creadas en este navegador.
 *
 * Es una SIMULACIÓN: los usuarios se guardan en localStorage de este navegador
 * y las contraseñas se guardan como huella simple, nunca en claro. No es
 * autenticación de producción ni sustituye al /login del backend.
 */
(function () {
  "use strict";

  var CLAVE_USUARIOS = "trazograph_usuarios_v1";
  var CLAVE_ACTIVO = "trazograph_usuario_activo_v1";
  var CLAVE_SESION = "trazograph_sesion_v1";
  var CLAVE_MODO = "trazograph_modo_v1";
  var CLAVE_CUENTA = "trazograph_cuenta_v1";

  // ------------------------------------------------------------- utilidades
  function leerJSON(clave, respaldo) {
    try {
      var valor = localStorage.getItem(clave);
      return valor ? JSON.parse(valor) : respaldo;
    } catch (e) { return respaldo; }
  }

  function guardarJSON(clave, valor) {
    try { localStorage.setItem(clave, JSON.stringify(valor)); return true; }
    catch (e) { return false; }
  }

  function normalizar(texto) {
    return String(texto == null ? "" : texto)
      .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
      .toLowerCase().replace(/[^a-z0-9]/g, "");
  }

  var RE_NOMBRE_PERSONA = /^[A-Za-zÁÉÍÓÚÜÑáéíóúüÑ]+(?:[ '\-][A-Za-zÁÉÍÓÚÜÑáéíóúüÑ]+)*$/;
  var RE_CEDULA_VE = /^(?:[VE][-\s.]*)?(?:\d{1,3}(?:[.\s]?\d{3}){1,2}|\d{6,8})$/i;
  var RE_TELEFONO_VE = /^(?:(?:\+?58|0)[-\s.]*)?(?:4(?:12|14|24|16|22))[-\s.]?\d{3}[-\s.]?\d{4}$/;

  function digitos(texto) { return String(texto == null ? "" : texto).replace(/\D/g, ""); }

  function validarNombrePersona(valor, etiqueta) {
    var v = String(valor == null ? "" : valor).trim().replace(/\s+/g, " ");
    if (v.length < 2) return "Escribe " + etiqueta + " (mínimo 2 letras).";
    if (v.length > 80) return etiqueta.charAt(0).toUpperCase() + etiqueta.slice(1) + " es muy largo.";
    if (!RE_NOMBRE_PERSONA.test(v)) return etiqueta.charAt(0).toUpperCase() + etiqueta.slice(1) + ": solo letras, espacios, apóstrofes o guiones.";
    return null;
  }

  function normalizarCedula(valor) {
    var v = String(valor == null ? "" : valor).trim().toUpperCase().replace(/\s+/g, "");
    var prefijo = /^[VE]/.test(v) ? v.charAt(0) : "V";
    var d = digitos(v);
    if (d.length < 6 || d.length > 8) return v;
    return prefijo + "-" + Number(d).toLocaleString("es-VE");
  }

  function validarCedula(valor, obligatorio) {
    var v = String(valor == null ? "" : valor).trim();
    if (!v) return obligatorio ? "Escribe tu cédula." : null;
    if (!RE_CEDULA_VE.test(v)) return "Cédula inválida. Usa V/E y 6 a 8 dígitos.";
    var d = digitos(v);
    if (d.length < 6 || d.length > 8) return "La cédula debe tener 6 a 8 dígitos.";
    return null;
  }

  function normalizarTelefono(valor) {
    var d = digitos(valor);
    if (d.length === 11 && d.charAt(0) === "0") return d.slice(0, 4) + "-" + d.slice(4, 7) + "-" + d.slice(7);
    if (d.length === 12 && d.slice(0, 2) === "58") {
      var local = "0" + d.slice(2);
      return local.slice(0, 4) + "-" + local.slice(4, 7) + "-" + local.slice(7);
    }
    return String(valor == null ? "" : valor).trim();
  }

  function validarTelefono(valor, obligatorio) {
    var v = String(valor == null ? "" : valor).trim();
    if (!v) return obligatorio ? "Escribe tu teléfono." : null;
    if (!RE_TELEFONO_VE.test(v)) return "Teléfono inválido. Usa 0412/0414/0424/0416/0422 (10-11 dígitos).";
    var d = digitos(v);
    var efectivo = d.length === 12 && d.slice(0, 2) === "58" ? d.length - 1 : d.length;
    if (efectivo < 10 || efectivo > 11) return "El teléfono debe tener 10 a 11 dígitos.";
    return null;
  }

  // Misma huella que cuenta.js: suficiente para la demo, NO criptografía.
  function hash(texto) {
    var s = normalizar(texto);
    var h = 5381;
    for (var i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
    return "h" + h.toString(16);
  }

  function primerToken(texto) {
    return String(texto == null ? "" : texto).trim().split(/\s+/)[0] || "";
  }

  /** Identificador interno: primer nombre + primer apellido, sin @. */
  function identificador(nombres, apellidos) {
    var n = normalizar(primerToken(nombres));
    var a = normalizar(primerToken(apellidos));
    return n && a ? n + "." + a : (n || a);
  }

  /** Nombre visible: "Ana González", derivado de los mismos dos datos. */
  function nombreVisibleDesde(nombres, apellidos) {
    return [primerToken(nombres), primerToken(apellidos)].filter(Boolean).join(" ");
  }

  function nombreVisible(u) {
    if (!u) return "";
    return nombreVisibleDesde(u.nombres, u.apellidos) || u.usuario || "";
  }

  function usuarios() {
    var lista = leerJSON(CLAVE_USUARIOS, []);
    return Array.isArray(lista) ? lista : [];
  }

  function guardarUsuarios(lista) { guardarJSON(CLAVE_USUARIOS, lista); }

  function porUsuario(usuario) {
    var buscado = normalizar(usuario);
    var lista = usuarios();
    for (var i = 0; i < lista.length; i++) {
      if (normalizar(lista[i].usuario) === buscado) return lista[i];
    }
    return null;
  }

  function porId(id) {
    var lista = usuarios();
    for (var i = 0; i < lista.length; i++) if (lista[i].id === id) return lista[i];
    return null;
  }

  /** Busca por el texto que la persona ve: "Ana González" o "ana.gonzalez". */
  function porNombre(texto) {
    var limpio = String(texto == null ? "" : texto).trim();
    var palabras = limpio.split(/\s+/).filter(Boolean);
    var derivado = palabras.length > 1
      ? identificador(palabras[0], palabras[1]) : normalizar(limpio);
    var encontrado = porUsuario(derivado) || porUsuario(normalizar(limpio).replace(/\s+/g, "."));
    if (encontrado) return encontrado;

    var buscado = normalizar(limpio);
    var lista = usuarios();
    for (var i = 0; i < lista.length; i++) {
      var u = lista[i];
      if (normalizar(nombreVisible(u)) === buscado ||
          normalizar([u.nombres, u.apellidos].filter(Boolean).join(" ")) === buscado) {
        return u;
      }
    }
    return null;
  }

  function modo() {
    if (!sessionStorage.getItem(CLAVE_SESION)) return "sin-sesion";
    var m = sessionStorage.getItem(CLAVE_MODO);
    if (m === "invitado" || m === "usuario") return m;
    var token = sessionStorage.getItem(CLAVE_SESION) || "";
    return token.indexOf("invitado") === 0 ? "invitado" : "usuario";
  }

  function esUsuario() { return modo() === "usuario"; }
  function esInvitado() { return modo() === "invitado"; }
  function tieneCuentaGuardada() { return usuarios().length > 0; }

  function activo() {
    if (!esUsuario()) return null;
    return porId(localStorage.getItem(CLAVE_ACTIVO));
  }

  function nombre() {
    var u = activo();
    if (!u) return esInvitado() ? "Invitado" : "";
    return [u.nombres, u.apellidos].filter(Boolean).join(" ") || nombreVisible(u);
  }

  function nombreCorto() {
    var u = activo();
    if (!u) return esInvitado() ? "Invitado" : "";
    return primerToken(u.nombres) || nombreVisible(u).split(" ")[0] || "Hola";
  }

  // Se conserva para la barra de la landing: ahora es "ana.gonzalez", sin @.
  function handle() {
    var u = activo();
    if (!u) return "";
    return identificador(u.nombres, u.apellidos) || u.usuario || "";
  }

  function iniciales() {
    var u = activo();
    if (!u) return esInvitado() ? "?" : "T";
    var a = primerToken(u.nombres).charAt(0);
    var b = primerToken(u.apellidos).charAt(0);
    return (a + (b || "")).toUpperCase() || "T";
  }

  function planActivo() {
    try {
      var p = JSON.parse(localStorage.getItem("trazograph_pase") || "null");
      if (!p || !p.expira || p.expira <= Date.now()) return null;
      return p.plan || "mensual";
    } catch (e) { return null; }
  }

  function ponerSesion(token, modoSesion) {
    sessionStorage.setItem(CLAVE_SESION, token);
    sessionStorage.setItem(CLAVE_MODO, modoSesion);
  }

  function cerrarSesion() {
    sessionStorage.removeItem(CLAVE_SESION);
    sessionStorage.removeItem(CLAVE_MODO);
    // La cuenta sigue registrada en este equipo: al volver se ofrece "Ingresar".
  }

  function sincronizarCuenta(u, palabra) {
    var cuenta = leerJSON(CLAVE_CUENTA, {}) || {};
    // Los datos personales guardados por la persona mandan sobre el marcador
    // genérico de la cuenta demo; así no reaparece "Usuario / Demo" al entrar.
    var generico = normalizar(cuenta.nombres) === "usuario" &&
      normalizar(cuenta.apellidos) === "demo";
    if (generico || !cuenta.nombres) cuenta.nombres = u.nombres || "";
    if (generico || !cuenta.apellidos) cuenta.apellidos = u.apellidos || "";
    cuenta.nombres = u.nombres || cuenta.nombres || "";
    cuenta.apellidos = u.apellidos || cuenta.apellidos || "";
    cuenta.cedula = u.cedula || cuenta.cedula || "";
    cuenta.telefono = u.telefono || cuenta.telefono || "";
    cuenta.correo = u.correo || cuenta.correo || "";
    if (palabra) cuenta.claveHash = hash(palabra);
    cuenta.usuario = u.usuario;                       // solo interno, nunca visible
    cuenta.nombreVisible = nombreVisible(u);
    cuenta.actualizado = new Date().toISOString();
    guardarJSON(CLAVE_CUENTA, cuenta);
    if (!localStorage.getItem("trazograph_usuario_id")) {
      localStorage.setItem("trazograph_usuario_id", String(u.id));
    }
  }

  function validarPalabra(palabra, datos) {
    var p = normalizar(palabra);
    if (p.length < 4) return "La palabra de seguridad debe tener al menos 4 caracteres.";
    if (/^\d+$/.test(p)) return "No uses solo números como palabra de seguridad.";
    if (/(19|20)\d{2}/.test(p)) return "No uses años ni fechas de nacimiento.";
    var prohibidas = [
      datos.nombres, datos.apellidos, datos.cedula,
      datos.telefono, String(datos.correo || "").split("@")[0],
    ];
    String(datos.nombres || "").split(/\s+/).forEach(function (x) { prohibidas.push(x); });
    String(datos.apellidos || "").split(/\s+/).forEach(function (x) { prohibidas.push(x); });
    for (var i = 0; i < prohibidas.length; i++) {
      var token = normalizar(prohibidas[i]);
      if (token.length >= 4 && (p.indexOf(token) !== -1 || token.indexOf(p) !== -1)) {
        return "La palabra no puede contener tu nombre, apellido, cédula, teléfono ni correo.";
      }
    }
    return null;
  }

  function nuevoId() {
    var id;
    do { id = String(Math.floor(100000 + Math.random() * 900000)); }
    while (porId(id));
    return id;
  }

  // ---------------------------------------------------------------- acciones
  function crear(datos) {
    datos = datos || {};
    var nombres = String(datos.nombres || "").trim().replace(/\s+/g, " ");
    var apellidos = String(datos.apellidos || "").trim().replace(/\s+/g, " ");
    var cedula = String(datos.cedula || "").trim();
    var telefono = String(datos.telefono || "").trim();
    var correo = String(datos.correo || "").trim();
    var contrasena = String(datos.contrasena || "");

    var error = validarNombrePersona(nombres, "nombres");
    if (error) return { ok: false, error: error };
    error = validarNombrePersona(apellidos, "apellidos");
    if (error) return { ok: false, error: error };
    if (contrasena.length < 4 || contrasena.length > 60) {
      return { ok: false, error: "La contraseña debe tener entre 4 y 60 caracteres." };
    }
    error = validarCedula(cedula, true);
    if (error) return { ok: false, error: error };
    error = validarTelefono(telefono, false);
    if (error) return { ok: false, error: error };
    if (!correo) return { ok: false, error: "Escribe tu correo de verificación." };
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(correo)) {
      return { ok: false, error: "Correo inválido." };
    }
    var errorPalabra = validarPalabra(datos.palabra, {
      nombres: nombres, apellidos: apellidos, cedula: cedula, telefono: telefono, correo: correo,
    });
    if (errorPalabra) return { ok: false, error: errorPalabra };

    cedula = normalizarCedula(cedula);
    telefono = telefono ? normalizarTelefono(telefono) : "";

    var base = identificador(nombres, apellidos);
    var usuario = base;
    var sufijo = 2;
    // Si dos personas se llaman igual en este equipo, no se sobrescriben.
    while (porUsuario(usuario)) { usuario = base + "." + sufijo++; }

    var u = {
      id: nuevoId(),
      usuario: usuario,                               // derivado, no escrito a mano
      contrasenaHash: hash(contrasena),
      nombres: nombres,
      apellidos: apellidos,
      cedula: cedula,
      telefono: telefono,
      correo: correo,
      creado: new Date().toISOString(),
    };
    var lista = usuarios();
    lista.push(u);
    guardarUsuarios(lista);
    localStorage.setItem(CLAVE_ACTIVO, u.id);
    ponerSesion("local:" + u.id + ":" + Date.now(), "usuario");
    sincronizarCuenta(u, datos.palabra);
    return { ok: true, usuario: u };
  }

  function ingresar(nombre, contrasena) {
    var u = porUsuario(nombre) || porNombre(nombre);
    if (!u || u.contrasenaHash !== hash(contrasena)) {
      return { ok: false, error: "No encontramos esa cuenta o la contraseña es incorrecta." };
    }
    localStorage.setItem(CLAVE_ACTIVO, u.id);
    ponerSesion("local:" + u.id + ":" + Date.now(), "usuario");
    sincronizarCuenta(u);
    return { ok: true, usuario: u };
  }

  /** Legacy: sesiones anteriores guardaron el marcador "Usuario Demo" como si
   *  fuera una persona. Se corrige al cargar, sin esperar a pulsar el demo. */
  function migrarCuentasAntiguas() {
    var lista = usuarios();
    var cambio = false;
    for (var i = 0; i < lista.length; i++) {
      var u = lista[i];
      if (normalizar(u.usuario) !== "demo") continue;
      if (normalizar(u.nombres) === "usuario" || normalizar(u.apellidos) === "demo") {
        u.nombres = "Ana María";
        u.apellidos = "González Pérez";
        cambio = true;
      }
    }
    if (cambio) guardarUsuarios(lista);
    var cuenta = leerJSON(CLAVE_CUENTA, {}) || {};
    if (normalizar(cuenta.usuario) === "demo" &&
        (normalizar(cuenta.nombres) === "usuario" ||
         normalizar(cuenta.apellidos) === "demo")) {
      var demo = porUsuario("demo");
      if (demo) sincronizarCuenta(demo);
    }
  }
  migrarCuentasAntiguas();

  function sesionDemo() {
    migrarCuentasAntiguas();
    // Buscar dentro del MISMO arreglo que se va a guardar: leerJSON() devuelve
    // una copia nueva en cada llamada y, si no, la migración no se persiste.
    var lista = usuarios();
    var demo = null;
    for (var i = 0; i < lista.length; i++) {
      if (normalizar(lista[i].usuario) === "demo") { demo = lista[i]; break; }
    }
    if (!demo) {
      demo = {
        id: "demo",
        usuario: "demo",
        contrasenaHash: hash("trazograph2026"),
        // Nombre humano: nunca mostramos "Usuario" como si fuera una persona.
        nombres: "Ana María",
        apellidos: "González Pérez",
        cedula: "V-00.000.000",
        telefono: "0412-000-0000",
        correo: "demo@trazograph.local",
        creado: new Date().toISOString(),
      };
      lista.push(demo);
    } else if (normalizar(demo.nombres) === "usuario") {
      // Migración de sesiones anteriores que guardaron el marcador "Usuario".
      demo.nombres = "Ana María";
      demo.apellidos = "González Pérez";
    }
    guardarUsuarios(lista);
    localStorage.setItem(CLAVE_ACTIVO, demo.id);
    ponerSesion("local:demo:" + Date.now(), "usuario");
    // Si la persona ya guardó sus datos, no los sobrescribimos; pero el viejo
    // marcador "Usuario / Demo" sí se corrige con el nombre real de la demo.
    var cuenta = leerJSON(CLAVE_CUENTA, {}) || {};
    var generico = normalizar(cuenta.nombres) === "usuario" &&
      normalizar(cuenta.apellidos) === "demo";
    if (!cuenta.nombres && !cuenta.correo || generico) sincronizarCuenta(demo);
    return demo;
  }

  function iniciarInvitado() {
    ponerSesion("invitado:" + Date.now(), "invitado");
  }

  // -------------------------------------------------------------- pintado UI
  function aplicarMenu() {
    var esUsu = esUsuario();
    document.body.classList.toggle("modo-usuario", esUsu);
    document.body.classList.toggle("modo-invitado", !esUsu);

    var menu = document.getElementById("menu");
    if (menu) {
      menu.classList.toggle("menu-usuario", esUsu);
      menu.classList.toggle("menu-invitado", !esUsu);
    }

    var identidad = document.getElementById("menu-identidad");
    if (identidad) {
      identidad.classList.toggle("oculto", !esUsu);
      if (esUsu) {
        identidad.innerHTML =
          '<span class="menu-avatar">' + iniciales() + "</span>" +
          "<span class=\"menu-identidad-datos\"><b>" +
          escaparHtml(nombreVisible(activo()) || nombreCorto()) + "</b><small>" +
          (planActivo() ? "Pase Libre" : "Sin plan") +
          "</small></span>";
      }
    }

    var invitado = document.getElementById("menu-invitado");
    if (invitado) invitado.classList.toggle("oculto", esUsu);

    // El chip mantiene sus hijos estables: app.js actualiza la sección activa
    // en #chip-usuario-seccion sin que este repintado la borre.
    var chip = document.getElementById("chip-usuario-top");
    if (chip) {
      chip.classList.toggle("oculto", !esUsu);
      var avatar = document.getElementById("chip-usuario-avatar");
      var nombreCortoEl = document.getElementById("chip-usuario-nombre");
      if (avatar) avatar.textContent = esUsu ? iniciales() : "";
      if (nombreCortoEl) nombreCortoEl.textContent = esUsu ? nombreCorto() : "";
    }
    var disparadorOpciones = document.getElementById("btn-menu");
    if (disparadorOpciones) {
      disparadorOpciones.classList.toggle("oculto", esUsu);
      disparadorOpciones.setAttribute("aria-label", esUsu ? "Opciones de tu cuenta" : "Opciones");
    }

    var salir = document.getElementById("btn-salir");
    if (salir) salir.classList.toggle("oculto", !esUsu);
    var cuenta = document.getElementById("btn-cuenta");
    if (cuenta) cuenta.classList.toggle("oculto", !esUsu);
  }

  function escaparHtml(texto) {
    return String(texto == null ? "" : texto).replace(/[&<>"]/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c];
    });
  }

  window.trazographUsuario = {
    crear: crear,
    ingresar: ingresar,
    sesionDemo: sesionDemo,
    iniciarInvitado: iniciarInvitado,
    cerrarSesion: cerrarSesion,
    esUsuario: esUsuario,
    esInvitado: esInvitado,
    tieneCuentaGuardada: tieneCuentaGuardada,
    activo: activo,
    nombre: nombre,
    nombreCorto: nombreCorto,
    nombreVisible: function () { return nombreVisible(activo()); },
    identificador: identificador,
    handle: handle,
    iniciales: iniciales,
    planActivo: planActivo,
    aplicarMenu: aplicarMenu,
    validarNombrePersona: validarNombrePersona,
    validarCedula: validarCedula,
    validarTelefono: validarTelefono,
    normalizarCedula: normalizarCedula,
    normalizarTelefono: normalizarTelefono,
  };
})();
