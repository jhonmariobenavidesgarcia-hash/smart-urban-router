/*
 * gui/static/usuario.js — identidad de demostración de TrazoGraph.
 *
 * La persona se identifica por sus NOMBRES y APELLIDOS (puede escribir dos de
 * cada uno). El "usuario" con @ desapareció de la interfaz: internamente se
 * guarda un identificador derivado del primer nombre y primer apellido para
 * conservar compatibilidad con cuentas ya creadas en este navegador.
 *
 * Las cuentas nuevas se crean en el backend (POST /cuentas/registro) y se
 * autentican contra él (POST /cuentas/login), así sirven en PC y en el celular.
 * La copia en localStorage es solo el respaldo compatible con trazograph_pase
 * y con las cuentas antiguas creadas antes de conectar el servidor.
 */
(function () {
  "use strict";

  var CLAVE_USUARIOS = "trazograph_usuarios_v1";
  var CLAVE_ACTIVO = "trazograph_usuario_activo_v1";
  var CLAVE_SESION = "trazograph_sesion_v1";
  var CLAVE_MODO = "trazograph_modo_v1";
  var CLAVE_CUENTA = "trazograph_cuenta_v1";
  var CLAVE_REMOTA = "trazograph_sesion_remota_v1";
  var CLAVE_ROL = "trazograph_rol_v1";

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

  var RE_NOMBRE_PERSONA = /^[A-Za-zÁÉÍÓÚÜÑáéíóúüÑ]+(?: [A-Za-zÁÉÍÓÚÜÑáéíóúüÑ]+)*$/;
  var RE_CEDULA_VE = /^[VE]-[1-9]\d{6,7}$/;
  var RE_TELEFONO_VE = /^(?:412|414|424|416|426|2\d\d)\d{7}$/;
  var RE_TELEFONO_EXT = /^\+\d{8,15}$/;
  var RE_CORREO = /^[A-Za-z0-9](?:[A-Za-z0-9._%+-]{0,62}[A-Za-z0-9])?@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,}$/i;
  var CORREO = window.TRAZAGRAPH_CORREO || {
    dominios: ["gmail.com", "yahoo.com", "yahoo.es", "outlook.com", "outlook.es"],
    mensaje: "Correo inválido. Usa @gmail.com, @yahoo.com, @yahoo.es, @outlook.com o @outlook.es.",
    permitido: function (valor) {
      var v = String(valor == null ? "" : valor).toLowerCase();
      var arroba = v.lastIndexOf("@");
      return arroba > 0 && this.dominios.indexOf(v.slice(arroba + 1)) !== -1;
    },
  };

  function digitos(texto) { return String(texto == null ? "" : texto).replace(/\D/g, ""); }

  function limpiarNombre(valor) {
    var v = String(valor == null ? "" : valor).replace(/[^A-Za-zÁÉÍÓÚÜÑáéíóúüÑ ]+/g, "").replace(/\s{2,}/g, " ");
    // Toda cuenta nueva guarda nombres y apellidos en MAYÚSCULAS.
    return v.toUpperCase().slice(0, 50);
  }

  function validarNombrePersona(valor, etiqueta) {
    var v = String(valor == null ? "" : valor).trim().replace(/\s+/g, " ");
    var campo = etiqueta.charAt(0).toUpperCase() + etiqueta.slice(1);
    if (v.length < 2) return "Escribe " + etiqueta + " (mínimo 2 letras).";
    if (v.length > 50) return campo + ": máximo 50 caracteres.";
    if (!RE_NOMBRE_PERSONA.test(v)) return campo + ": solo letras y espacios simples.";
    return null;
  }

  function normalizarCedula(valor, prefijoIn) {
    var raw = String(valor == null ? "" : valor).toUpperCase();
    var p = String(prefijoIn || "").toUpperCase();
    if (p !== "V" && p !== "E") p = raw.charAt(0) === "E" ? "E" : "V";
    var d = raw.replace(/[^0-9]/g, "").slice(0, 8);
    return p + "-" + d;
  }

  function validarCedula(valor, obligatorio, prefijoIn) {
    var v = normalizarCedula(valor, prefijoIn);
    if (!v || v === "V-" || v === "E-") return obligatorio ? "Escribe tu cédula." : null;
    if (!RE_CEDULA_VE.test(v)) return "Cédula inválida. Usa V- o E- y 7 u 8 dígitos (desde 1.000.000).";
    var n = Number(v.slice(2));
    if (n < 1000000 || n > 99999999) return "Cédula inválida: debe ser desde 1.000.000 en adelante.";
    return null;
  }

  function normalizarTelefono(valor, tipo) {
    var raw = String(valor == null ? "" : valor).trim();
    if ((tipo || "ve") === "extranjero") {
      var ext = raw.replace(/[^\d+]/g, "");
      if (ext.charAt(0) !== "+") ext = "+" + ext.replace(/\+/g, "");
      ext = "+" + ext.slice(1).replace(/\D/g, "").slice(0, 15);
      return ext === "+" ? "+" : ext;
    }
    var d = digitos(raw);
    if (d.length === 12 && d.slice(0, 2) === "58") d = d.slice(2);
    if (d.length === 11 && d.charAt(0) === "0") d = d.slice(1);
    d = d.slice(0, 10);
    return d;
  }

  function validarTelefono(valor, obligatorio, tipo) {
    var v = String(valor == null ? "" : valor).trim();
    var esExt = (tipo || "ve") === "extranjero";
    if (!v || (esExt && v === "+")) return obligatorio ? "Escribe tu teléfono." : null;
    if (esExt) {
      if (!RE_TELEFONO_EXT.test(v)) return "Teléfono extranjero inválido. Usa + y 8 a 15 dígitos.";
      return null;
    }
    var n = normalizarTelefono(v, "ve");
    if (!RE_TELEFONO_VE.test(n)) return "Teléfono venezolano inválido: +58 y 10 dígitos (ej. 4121234567).";
    return null;
  }

  function formatearTelefono(valor, tipo) {
    if ((tipo || "ve") === "extranjero") return normalizarTelefono(valor, "extranjero");
    var n = normalizarTelefono(valor, "ve");
    if (n.length > 3) return n.slice(0, 3) + "-" + n.slice(3);
    return n;
  }

  var RE_EMOJI_CORREO=/\p{Extended_Pictographic}|\p{Emoji_Modifier}|\uFE0F|\u200D/gu;
  function limpiarEmojiCorreo(valor){var t=String(valor==null?"":valor); try{RE_EMOJI_CORREO.lastIndex=0; return t.replace(RE_EMOJI_CORREO,"");}catch(_){return t.replace(/[\u2600-\u27BF\uD83C-\uDBFF\uDC00-\uDFFF\uFE0F\u200D]/g,"");}}
  function normalizarCorreo(valor) {
    var v = limpiarEmojiCorreo(valor).toLowerCase();
    v = v.replace(/[^a-z0-9.!#$%&'*+/=?^_`{|}~@-]/g, "");
    return v.slice(0, 120);
  }

  function validarCorreo(valor, obligatorio) {
    var v = normalizarCorreo(valor);
    if (!v) return obligatorio ? "Escribe tu correo de verificación." : null;
    if (v.length > 120) return "Correo inválido: máximo 120 caracteres.";
    if (!RE_CORREO.test(v) || !CORREO.permitido(v)) return CORREO.mensaje;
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

  /** Nombre visible: "ANA GONZÁLEZ", en MAYÚSCULAS en cada presentación. */
  function nombreVisibleDesde(nombres, apellidos) {
    return [primerToken(nombres), primerToken(apellidos)]
      .filter(Boolean).join(" ").toUpperCase();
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
  function rol() {
    try { return localStorage.getItem(CLAVE_ROL) || "usuario"; }
    catch (e) { return "usuario"; }
  }
  function esAdmin() { return esUsuario() && rol() === "administrador"; }

  // No hay casilla de vista: la interfaz sigue al ROL REAL de la cuenta.
  // Un usuario común nunca puede activar opciones de administrador por su cuenta.
  function vista() { return esAdmin() ? "administrador" : "invitado"; }
  function esAdminInterfaz() { return esAdmin(); }
  function tieneCuentaGuardada() { return usuarios().length > 0; }

  function activo() {
    if (!esUsuario()) return null;
    return porId(localStorage.getItem(CLAVE_ACTIVO));
  }

  function nombre() {
    var u = activo();
    if (!u) return esInvitado() ? "INVITADO" : "";
    return ([u.nombres, u.apellidos].filter(Boolean).join(" ") || nombreVisible(u))
      .toUpperCase();
  }

  function nombreCorto() {
    var u = activo();
    if (!u) return esInvitado() ? "INVITADO" : "";
    return (primerToken(u.nombres) || nombreVisible(u).split(" ")[0] || "HOLA")
      .toUpperCase();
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
    var token = sessionStorage.getItem(CLAVE_SESION) || "";
    // Avisa al backend para que registre la salida y revoque el token.
    // Es fire-and-forget: la interfaz no espera a la red para cerrar.
    if (token && token.indexOf("local:") !== 0 && token.indexOf("invitado:") !== 0) {
      try {
        fetch(rutaApi("/cuentas/salida"), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ token: token }),
          keepalive: true,
        }).catch(function () {});
      } catch (e) { /* sin red: se cierra igual */ }
    }
    sessionStorage.removeItem(CLAVE_SESION);
    sessionStorage.removeItem(CLAVE_MODO);
    try {
      localStorage.removeItem(CLAVE_REMOTA);
      localStorage.removeItem(CLAVE_ROL);
    } catch (e) { /* modo privado */ }
    // La cuenta sigue registrada en este equipo: al volver se ofrece "Ingresar".
  }

  // ------------------------------------------------------------ backend (API)
  function leerSesionRemota() {
    try { return leerJSON(CLAVE_REMOTA, null); } catch (e) { return null; }
  }

  function rutaApi(ruta) {
    return (window.TRAZAGRAPH_API_BASE || "") + ruta;
  }

  /** Devuelve {ok, datos} o {ok:false, servidorDisponible, error, status}. */
  async function pedirApi(ruta, opciones) {
    var controlador = typeof AbortController !== "undefined" ? new AbortController() : null;
    var temporizador = controlador
      ? setTimeout(function () { controlador.abort(); }, 30000)
      : null;
    var opcionesCompletas = Object.assign({}, opciones || {}, {
      headers: Object.assign(
        { "Content-Type": "application/json" },
        (opciones && opciones.headers) || {}
      ),
      signal: controlador ? controlador.signal : undefined,
    });
    try {
      var respuesta = await fetch(rutaApi(ruta), opcionesCompletas);
      var texto = await respuesta.text();
      var cuerpo = {};
      try { cuerpo = texto ? JSON.parse(texto) : {}; } catch (e) { /* sin JSON */ }
      if (!respuesta.ok) {
        return {
          ok: false,
          status: respuesta.status,
          servidorDisponible: true,
          error: cuerpo.detail || "No se pudo completar la solicitud.",
        };
      }
      return { ok: true, status: respuesta.status, servidorDisponible: true, datos: cuerpo };
    } catch (fallo) {
      var abortado = fallo && fallo.name === "AbortError";
      return {
        ok: false,
        status: 0,
        servidorDisponible: false,
        error: abortado
          ? "El servidor tardó en responder (puede estar despertando). Intenta de nuevo en unos segundos."
          : "No pudimos conectar con el servidor. Revisa tu conexión e inténtalo de nuevo.",
      };
    } finally {
      if (temporizador) clearTimeout(temporizador);
    }
  }

  /** Copia local del respuesta del backend: mantiene pase y cuenta alineados. */
  function aplicarCuentaRemota(respuesta, contrasena) {
    var u = {
      id: String(respuesta.id),
      usuario: respuesta.usuario,
      contrasenaHash: contrasena ? hash(contrasena) : "remoto",
      nombres: respuesta.nombres || "",
      apellidos: respuesta.apellidos || "",
      cedula: respuesta.cedula || "",
      telefono: respuesta.telefono || "",
      tipoTelefono: respuesta.tipo_telefono || "ve",
      correo: respuesta.correo || "",
      creado: new Date().toISOString(),
    };
    var lista = usuarios().filter(function (x) {
      return normalizar(x.usuario) !== normalizar(u.usuario);
    });
    lista.push(u);
    guardarUsuarios(lista);
    localStorage.setItem(CLAVE_ACTIVO, u.id);
    ponerSesion(respuesta.token, "usuario");
    guardarJSON(CLAVE_REMOTA, { token: respuesta.token, usuario: respuesta.usuario });
    try {
      localStorage.setItem(CLAVE_ROL, String(respuesta.rol || "usuario"));
    } catch (e) { /* modo privado */ }

    var cuenta = leerJSON(CLAVE_CUENTA, {}) || {};
    cuenta.nombres = u.nombres;
    cuenta.apellidos = u.apellidos;
    cuenta.cedula = u.cedula;
    cuenta.telefono = u.telefono;
    cuenta.tipoTelefono = u.tipoTelefono;
    cuenta.correo = u.correo;
    cuenta.usuario = u.usuario;
    cuenta.nombreVisible = nombreVisible(u);
    cuenta.actualizado = new Date().toISOString();
    if (respuesta.tiene_palabra && !cuenta.claveHash) cuenta.claveHash = "remoto";
    if (!respuesta.tiene_palabra) delete cuenta.claveHash;
    if (respuesta.cedula_foto) {
      cuenta.cedulaFoto = respuesta.cedula_foto;
      cuenta.cedulaFotoNombre = respuesta.cedula_foto_nombre || "foto-cedula";
    } else {
      delete cuenta.cedulaFoto;
      delete cuenta.cedulaFotoNombre;
    }
    guardarJSON(CLAVE_CUENTA, cuenta);
    localStorage.setItem("trazograph_usuario_id", String(respuesta.id));

    var pase = respuesta.pase;
    if (pase && pase.expira) guardarJSON("trazograph_pase", pase);
    return u;
  }

  function esCuentaRemota() {
    var remota = leerSesionRemota();
    return Boolean(
      remota && remota.token && sessionStorage.getItem(CLAVE_SESION) === remota.token
    );
  }

  /** Sincroniza perfil, foto y pase con el backend. La UI local ya se guardó. */
  async function sincronizarPerfilRemoto(cuenta, pase) {
    var remota = leerSesionRemota();
    if (!esCuentaRemota()) return { ok: false, omitido: true };
    var c = cuenta || leerJSON(CLAVE_CUENTA, {}) || {};
    var foto = c.cedulaFoto && String(c.cedulaFoto).indexOf("data:image/") === 0
      ? c.cedulaFoto : null;
    var activoActual = activo();
    var cuerpo = {
      token: remota.token,
      usuario: remota.usuario || (activoActual && activoActual.usuario) || c.usuario || "",
      nombres: c.nombres || "",
      apellidos: c.apellidos || "",
      cedula: c.cedula || "",
      telefono: c.telefono || "",
      tipo_telefono: c.tipoTelefono || "ve",
      correo: c.correo || "",
      limpiar_palabra: !c.claveHash,
      cedula_foto: foto,
      cedula_foto_nombre: c.cedulaFotoNombre || null,
      pase: pase || leerJSON("trazograph_pase", {}) || {},
    };
    var resultado = await pedirApi("/cuentas/perfil", {
      method: "PUT",
      body: JSON.stringify(cuerpo),
    });
    if (resultado.ok) {
      guardarJSON(CLAVE_REMOTA, {
        token: resultado.datos.token,
        usuario: resultado.datos.usuario,
      });
      return { ok: true, datos: resultado.datos };
    }
    if (resultado.status === 401) {
      try { localStorage.removeItem(CLAVE_REMOTA); } catch (e) { /* ignore */ }
    }
    return resultado;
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
  /** Valida igual en local y antes de enviar al backend; no guarda nada. */
  function prepararDatos(datos) {
    datos = datos || {};
    var nombres = limpiarNombre(datos.nombres).trim().replace(/\s+/g, " ");
    var apellidos = limpiarNombre(datos.apellidos).trim().replace(/\s+/g, " ");
    var cedula = normalizarCedula(datos.cedula, datos.cedulaPrefijo || datos.prefijoCedula);
    var tipoTelefono = String(datos.tipoTelefono || "ve");
    var telefono = normalizarTelefono(datos.telefono, tipoTelefono);
    var correo = normalizarCorreo(datos.correo);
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
    error = validarTelefono(telefono, false, tipoTelefono);
    if (error) return { ok: false, error: error };
    if (tipoTelefono !== "extranjero" && telefono) telefono = normalizarTelefono(telefono, "ve");
    if (tipoTelefono === "extranjero" && telefono === "+") telefono = "";
    error = validarCorreo(correo, true);
    if (error) return { ok: false, error: error };
    var errorPalabra = validarPalabra(datos.palabra, {
      nombres: nombres, apellidos: apellidos, cedula: cedula, telefono: telefono, correo: correo,
    });
    if (errorPalabra) return { ok: false, error: errorPalabra };

    return {
      ok: true,
      datos: {
        nombres: nombres,
        apellidos: apellidos,
        cedula: cedula,
        telefono: telefono,
        tipoTelefono: tipoTelefono,
        correo: correo,
        contrasena: contrasena,
        palabra: String(datos.palabra || ""),
      },
    };
  }

  function crear(datos) {
    var preparado = prepararDatos(datos);
    if (!preparado.ok) return preparado;
    var d = preparado.datos;

    var base = identificador(d.nombres, d.apellidos);
    var usuario = base;
    var sufijo = 2;
    // Si dos personas se llaman igual en este equipo, no se sobrescriben.
    while (porUsuario(usuario)) { usuario = base + "." + sufijo++; }

    var u = {
      id: nuevoId(),
      usuario: usuario,                               // derivado, no escrito a mano
      contrasenaHash: hash(d.contrasena),
      nombres: d.nombres,
      apellidos: d.apellidos,
      cedula: d.cedula,
      telefono: d.telefono,
      tipoTelefono: d.tipoTelefono,
      correo: d.correo,
      creado: new Date().toISOString(),
    };
    var lista = usuarios();
    lista.push(u);
    guardarUsuarios(lista);
    localStorage.setItem(CLAVE_ACTIVO, u.id);
    ponerSesion("local:" + u.id + ":" + Date.now(), "usuario");
    sincronizarCuenta(u, d.palabra);
    return { ok: true, usuario: u };
  }

  /** Registro centralizado: la cuenta nace en la BD y luego se guarda el pase. */
  async function crearRemoto(datos) {
    var preparado = prepararDatos(datos);
    if (!preparado.ok) return preparado;
    var d = preparado.datos;
    var resultado = await pedirApi("/cuentas/registro", {
      method: "POST",
      body: JSON.stringify({
        nombres: d.nombres,
        apellidos: d.apellidos,
        contrasena: d.contrasena,
        cedula: d.cedula,
        telefono: d.telefono,
        tipo_telefono: d.tipoTelefono,
        correo: d.correo,
        palabra: d.palabra,
        cedula_foto: datos.cedulaFoto || null,
        cedula_foto_nombre: datos.cedulaFotoNombre || null,
        pase: leerJSON("trazograph_pase", {}) || {},
      }),
    });
    if (!resultado.ok) return resultado;
    var u = aplicarCuentaRemota(resultado.datos, d.contrasena);
    return { ok: true, usuario: u, token: resultado.datos.token, datos: resultado.datos };
  }

  /** Ingreso centralizado: funciona aunque el dispositivo no tenga la cuenta. */
  async function ingresarRemoto(nombre, contrasena, rolSolicitado) {
    var cuerpo = { usuario: nombre, contrasena: contrasena };
    if (rolSolicitado) cuerpo.rol = rolSolicitado;
    var resultado = await pedirApi("/cuentas/login", {
      method: "POST",
      body: JSON.stringify(cuerpo),
    });
    if (!resultado.ok) return resultado;
    aplicarCuentaRemota(resultado.datos, contrasena);
    return {
      ok: true,
      usuario: activo(),
      token: resultado.datos.token,
      datos: resultado.datos,
    };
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

  /** Los datos guardados antes del cambio también pasan a MAYÚSCULAS. */
  function migrarNombresMayusculas() {
    var lista = usuarios();
    var cambio = false;
    for (var i = 0; i < lista.length; i++) {
      var u = lista[i];
      var n = String(u.nombres || "").toUpperCase();
      var a = String(u.apellidos || "").toUpperCase();
      if (u.nombres !== n || u.apellidos !== a) {
        u.nombres = n;
        u.apellidos = a;
        cambio = true;
      }
    }
    if (cambio) guardarUsuarios(lista);

    var cuenta = leerJSON(CLAVE_CUENTA, {}) || {};
    if (cuenta.nombres || cuenta.apellidos) {
      var cn = String(cuenta.nombres || "").toUpperCase();
      var ca = String(cuenta.apellidos || "").toUpperCase();
      if (cuenta.nombres !== cn || cuenta.apellidos !== ca) {
        cuenta.nombres = cn;
        cuenta.apellidos = ca;
        guardarJSON(CLAVE_CUENTA, cuenta);
      }
    }
  }
  migrarNombresMayusculas();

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
    // Acceso interno: SOLO para una cuenta con rol administrador real.
    var admin = document.getElementById("btn-admin");
    if (admin) admin.classList.toggle("oculto", !esAdmin());
    var detalle = document.getElementById("btn-auditoria");
    if (detalle) detalle.classList.toggle("oculto", !esAdmin());

    var pista = document.getElementById("menu-vista-pista");
    if (pista && !esUsu) {
      pista.innerHTML = "Estás en <b>modo consulta</b>: puedes ver paradas, rutas y alertas. " +
        "Si tienes cuenta en este equipo, ingresa para ver tu menú.";
    }
    var barra = document.getElementById("vista-admin-bar");
    if (barra) barra.classList.toggle("oculto", !esAdmin());
    document.body.dataset.vista = vista();
    pintarPermisos();
  }

  /** Apartado visible en Mi cuenta: nivel de autoridad real de la sesión. */
  function pintarPermisos() {
    var box = document.getElementById("permisos-box");
    if (!box) return;
    box.classList.toggle("oculto", !esUsuario());
    box.classList.toggle("es-admin", esAdmin());
    if (!esUsuario()) { box.innerHTML = ""; return; }
    box.innerHTML = esAdmin()
      ? "<h3>Permisos y autoridad</h3>" +
        "<p><b>Nivel: administrador.</b> Tu cuenta está verificada con permisos " +
        "de administración en el servidor.</p>" +
        "<ul><li>Puedes abrir el panel de auditoría y la auditoría detallada.</li>" +
        "<li>Los datos se validan de nuevo en el backend en cada consulta.</li></ul>"
      : "<h3>Permisos y autoridad</h3>" +
        "<p><b>Nivel: usuario común.</b> Puedes consultar rutas, usar tu pase y " +
        "reportar eventos; no tienes acceso a auditoría.</p>" +
        "<ul><li>Sin permisos para ver cuentas, ingresos ni registros internos.</li>" +
        "<li>Si necesitas acceso administrativo, usa una cuenta autorizada.</li></ul>";
  }

  function escaparHtml(texto) {
    return String(texto == null ? "" : texto).replace(/[&<>"]/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c];
    });
  }

  window.trazographUsuario = {
    crear: crear,
    crearRemoto: crearRemoto,
    ingresar: ingresar,
    ingresarRemoto: ingresarRemoto,
    esCuentaRemota: esCuentaRemota,
    rol: rol,
    esAdmin: esAdmin,
    vista: vista,
    esAdminInterfaz: esAdminInterfaz,
    sincronizarPerfilRemoto: sincronizarPerfilRemoto,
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
    validarCorreo: validarCorreo,
    normalizarCedula: normalizarCedula,
    normalizarTelefono: normalizarTelefono,
    formatearTelefono: formatearTelefono,
    normalizarCorreo: normalizarCorreo,
    limpiarNombre: limpiarNombre,
  };

  // Los accesos de auditoría dependen solo del rol real; no hay casilla ni
  // estado de vista almacenado que un usuario común pueda manipular.
  var barraPanel = document.getElementById("btn-admin-panel");
  if (barraPanel) barraPanel.addEventListener("click", function () {
    window.location.href = "admin.html";
  });
  var barraDetalle = document.getElementById("btn-admin-detalle");
  if (barraDetalle) barraDetalle.addEventListener("click", function () {
    window.open("auditoria.html", "_blank");
  });
  aplicarMenu();
})();
