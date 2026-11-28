/*
 * gui/static/cuenta.js — cuenta de demostración, planes del Pase Libre,
 * boleto con QR y registro de viajes de TrazoGraph.
 *
 * Todo se guarda en localStorage de este navegador: es una SIMULACIÓN, no un
 * sistema de pagos ni una autenticación real. El boleto reutiliza la misma
 * clave `trazograph_pase` que ya usa la landing, para que un pase comprado
 * allí aparezca aquí y viceversa.
 */
(function () {
  "use strict";

  var TARIFAS = window.TRAZAGRAPH_TARIFAS || {
    pasajeUsd: 0.5,
    tasaBsPorUsd: 400,
    pasajeBs: 200,
    planes: [],
  };
  var CLAVE_CUENTA = "trazograph_cuenta_v1";
  var CLAVE_PASE = "trazograph_pase";
  var CLAVE_VIAJES = "trazograph_viajes_v1";
  var U = window.trazographUsuario;

  var modal = document.getElementById("modal-cuenta");
  var mensaje = document.getElementById("cuenta-mensaje");
  var mensajeBoleto = document.getElementById("boleto-mensaje");
  // Dos mensajes visibles, uno por vista: cuenta (datos + plan) y pase/viajes.
  var seccionActual = "cuenta";
  var planElegido = null;
  var boletoDesbloqueado = false;
  var rutaActual = null;
  var confirmandoBorrar = false;
  var confirmacionPlan = null;

  // ------------------------------------------------------------- utilidades
  function $(id) { return document.getElementById(id); }

  function escapar(texto) {
    return String(texto == null ? "" : texto).replace(/[&<>"]/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c];
    });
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
    // Los cambios de perfil también se guardan en MAYÚSCULAS.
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

  function formatearBs(valor) {
    return Number(valor || 0).toLocaleString("es-VE", {
      minimumFractionDigits: 0, maximumFractionDigits: 2,
    }) + " Bs";
  }

  function formatearUsd(valor) {
    return "US$ " + Number(valor || 0).toFixed(2);
  }

  // Hash deliberadamente simple: disuade de leer la palabra a simple vista en
  // localStorage, NO es criptografía. Está marcado como demo en la interfaz.
  function hashPalabra(texto) {
    var s = normalizar(texto);
    var h = 5381;
    for (var i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
    return "h" + h.toString(16);
  }

  function leerJSON(clave, porDefecto) {
    try {
      var valor = localStorage.getItem(clave);
      return valor ? JSON.parse(valor) : porDefecto;
    } catch (e) { return porDefecto; }
  }

  function guardarJSON(clave, valor) {
    try { localStorage.setItem(clave, JSON.stringify(valor)); return true; }
    catch (e) { return false; }
  }

  function leerCuenta() {
    var c = leerJSON(CLAVE_CUENTA, {});
    return c && typeof c === "object" ? c : {};
  }

  function guardarCuenta(c, sinSincronizar) {
    c.actualizado = new Date().toISOString();
    guardarJSON(CLAVE_CUENTA, c);
    if (sinSincronizar || !U || !U.sincronizarPerfilRemoto) return;
    // El guardado local es inmediato; el backend se actualiza en segundo plano.
    U.sincronizarPerfilRemoto(c, leerJSON(CLAVE_PASE, {})).then(function (resultado) {
      if (resultado && !resultado.ok && !resultado.omitido) {
        decir("Cambios guardados en este equipo, pero no se pudo sincronizar: " +
          resultado.error, true);
      }
    }).catch(function () {
      decir("Cambios guardados en este equipo, pero no se pudo sincronizar.", true);
    });
  }

  function leerPase() {
    var p = leerJSON(CLAVE_PASE, null);
    if (!p || !p.expira || p.expira <= Date.now()) return null;
    // Un pase generado antes de los planes (desde la landing) era mensual.
    if (!p.plan) p.plan = "mensual";
    return p;
  }

  function planPorId(id) {
    var planes = TARIFAS.planes || [];
    for (var i = 0; i < planes.length; i++) if (planes[i].id === id) return planes[i];
    return null;
  }

  // Cada vista tiene su propio aviso visible: el plan comparte el de la cuenta.
  function nodoMensaje() {
    if (seccionActual === "boleto" && mensajeBoleto) return mensajeBoleto;
    return mensaje;
  }

  function decir(texto, esError) {
    var el = nodoMensaje();
    if (!el) return;
    el.textContent = texto
      ? (esError ? "⚠️ " : "✅ ") + texto
      : "";
    el.classList.toggle("es-error", Boolean(esError) && Boolean(texto));
    el.classList.toggle("es-exito", !esError && Boolean(texto));
  }

  function limpiarMensajes() {
    [mensaje, mensajeBoleto].forEach(function (el) {
      if (!el) return;
      el.textContent = "";
      el.classList.remove("es-error", "es-exito");
    });
  }

  function reiniciarBorrado() {
    confirmandoBorrar = false;
    var b = $("btn-borrar-viajes");
    if (!b) return;
    b.textContent = "Borrar historial";
    b.classList.remove("btn-peligro");
  }

  // -------------------------------------------------- palabra de seguridad
  function validarPalabra(palabra, cuenta) {
    var p = normalizar(palabra);
    if (p.length < 4) return "Usa una palabra de al menos 4 caracteres.";
    if (/^\d+$/.test(p)) return "No uses solo números como palabra de seguridad.";
    if (/(19|20)\d{2}/.test(p)) return "No uses años ni fechas de nacimiento.";
    if (/^(demo|trazograph|password|clave|contrasena|contraseña|usuario)$/.test(p)) {
      return "Elige una palabra propia, no una genérica.";
    }

    var correo = String(cuenta.correo || "").split("@")[0];
    var prohibidas = [
      cuenta.nombres, cuenta.apellidos, cuenta.cedula, cuenta.telefono, correo,
    ];
    String(cuenta.nombres || "").split(/\s+/).forEach(function (x) { prohibidas.push(x); });
    String(cuenta.apellidos || "").split(/\s+/).forEach(function (x) { prohibidas.push(x); });

    for (var i = 0; i < prohibidas.length; i++) {
      var token = normalizar(prohibidas[i]);
      if (token.length >= 4 && (p.indexOf(token) !== -1 || token.indexOf(p) !== -1)) {
        return "La palabra no puede contener tu nombre, apellido, cédula, teléfono ni correo.";
      }
    }
    return null;
  }

  // --------------------------------------------------------------- pintado
  function pintarResumen() {
    var c = leerCuenta();
    var pase = leerPase();
    var plan = pase ? planPorId(pase.plan) : null;
    var el = $("cuenta-resumen");
    if (!el) return;

    var partes = [];
    var visible = window.trazographUsuario && window.trazographUsuario.nombreVisible
      ? window.trazographUsuario.nombreVisible() : "";
    if (visible) {
      // Nombre real derivado del primer nombre y primer apellido. Sin @.
      partes.push('<span class="cuenta-pill activo">👤 ' + escapar(visible) + "</span>");
    } else if (c.nombres || c.apellidos) {
      partes.push('<span class="cuenta-pill">👤 ' +
        escapar(limpiarNombre([c.nombres, c.apellidos].filter(Boolean).join(" "))) +
        "</span>");
    }
    if (c.cedula) partes.push('<span class="cuenta-pill">🪪 ' + escapar(c.cedula) + "</span>");
    if (c.telefono) partes.push('<span class="cuenta-pill">📞 ' + escapar((c.tipoTelefono === "extranjero" ? "" : "+58 ") + formatearTelefono(c.telefono, c.tipoTelefono || "ve")) + "</span>");
    if (c.correo) partes.push('<span class="cuenta-pill">✉️ ' + escapar(c.correo) + "</span>");
    partes.push(pase
      ? '<span class="cuenta-pill activo">🎫 ' + escapar(plan ? plan.nombre : "Pase Libre") + " activo</span>"
      : '<span class="cuenta-pill">💳 Sin plan · pasaje de contado</span>');
    el.innerHTML = partes.join("");
  }

  function pintarDatos() {
    var c = leerCuenta();
    ["nombres", "apellidos", "cedula", "telefono", "correo"].forEach(function (campo) {
      var input = $("cuenta-" + campo);
      if (!input) return;
      // Los nombres se muestran siempre en MAYÚSCULAS, incluso en datos
      // guardados antes de este cambio.
      input.value = (campo === "nombres" || campo === "apellidos")
        ? limpiarNombre(c[campo] || "")
        : (c[campo] || "");
    });
    var cedula = $("cuenta-cedula");
    var cedulaPref = $("cuenta-cedula-prefijo");
    var cedulaCompleta = c.cedula ? normalizarCedula(c.cedula) : "V-";
    var pCed = cedulaCompleta.charAt(0) === "E" ? "E" : "V";
    if (cedulaPref) cedulaPref.value = pCed;
    if (cedula) cedula.value = cedulaCompleta.slice(2);
    var tipo = $("cuenta-tipo-telefono");
    if (tipo) tipo.value = c.tipoTelefono === "extranjero" ? "extranjero" : "ve";
    var tel = $("cuenta-telefono");
    if (tel) {
      var tv = c.tipoTelefono === "extranjero" ? "extranjero" : "ve";
      tel.value = c.telefono ? formatearTelefono(c.telefono, tv) : "";
      if (window.__cuentaAplicarTel) window.__cuentaAplicarTel();
    }
    var correo = $("cuenta-correo");
    if (correo) correo.value = normalizarCorreo(c.correo || "");
    var aviso = $("cuenta-palabra");
    if (aviso) aviso.value = "";
    pintarResumen();
  }

  function pintarPlanes() {
    var contenedor = $("lista-planes");
    if (!contenedor) return;
    var pase = leerPase();
    var planes = TARIFAS.planes || [];
    var html = planes.map(function (p) {
      var usd = p.bs / TARIFAS.tasaBsPorUsd;
      var porDia = p.bs / p.dias;
      return '<button class="plan-opcion' + (planElegido === p.id ? " activo" : "") +
        '" data-plan="' + escapar(p.id) + '" type="button" aria-pressed="' +
        (planElegido === p.id) + '">' +
        "<b>" + escapar(p.nombre) + " · " + p.dias + " días</b>" +
        "<small>" + (p.descuento
          ? p.descuento + "% de descuento · " + formatearBs(porDia) + "/día"
          : "Sin descuento · " + formatearBs(porDia) + "/día") + "</small>" +
        '<span class="plan-precio"><b>' + formatearBs(p.bs) + "</b>" +
        "<small>" + formatearUsd(usd) + "</small></span>" +
        "</button>";
    }).join("");
    contenedor.innerHTML = html;
    var estado = $("estado-plan");
    if (estado) {
      estado.innerHTML = pase
        ? "✅ Tu <b>" + escapar((planPorId(pase.plan) || {}).nombre || "Pase Libre") +
          "</b> está activo. Viajas con QR y no pagas pasaje hasta que venza."
        : "Sin pase, el abordaje cuesta <b>" + formatearBs(TARIFAS.pasajeBs) +
          " (" + formatearUsd(TARIFAS.pasajeUsd) + ")</b> por persona. El transporte público sigue disponible para todos.";
    }

    var boton = $("btn-activar-plan");
    if (!boton) {
      boton = document.createElement("button");
      boton.id = "btn-activar-plan";
      boton.type = "button";
      boton.className = "btn primario ancho";
      boton.textContent = "Simular pago y activar boleto";
      contenedor.parentNode.insertBefore(boton, estado);
      boton.addEventListener("click", activarPlan);
    }
    boton.textContent = pase ? "Revisar cambio de plan (demo)" : "Revisar plan y continuar";

    Array.prototype.forEach.call(contenedor.querySelectorAll(".plan-opcion"), function (opcion) {
      opcion.addEventListener("click", function () {
        var id = opcion.getAttribute("data-plan");
        var teniaFoco = document.activeElement === opcion;
        planElegido = id;
        pintarPlanes();
        if (teniaFoco) {
          Array.prototype.forEach.call(contenedor.querySelectorAll(".plan-opcion"), function (nueva) {
            if (nueva.getAttribute("data-plan") === id) nueva.focus();
          });
        }
      });
    });
  }

  /** Dibuja el QR del pase activo. No pide palabra de seguridad: el chofer
   *  necesita verlo de un toque, sin fricción ni textos confusos. */
  function dibujarQR() {
    var pase = leerPase();
    var qr = $("boleto-qr");
    if (!pase || !qr) return;
    qr.innerHTML = "";
    if (window.QRCode) {
      try {
        new QRCode(qr, {
          text: pase.token, width: 176, height: 176,
          colorDark: "#0F172A", colorLight: "#ffffff",
          correctLevel: QRCode.CorrectLevel.M,
        });
      } catch (e) { qr.textContent = pase.token; }
    } else {
      qr.innerHTML = '<div class="token-txt">' + escapar(pase.token) + "</div>";
    }
  }

  function pintarBoleto() {
    var cont = $("boleto-contenido");
    var qr = $("boleto-qr");
    var registrar = $("btn-registrar-abordaje");
    if (qr) qr.innerHTML = "";
    if (registrar) registrar.classList.add("oculto");
    boletoDesbloqueado = false;
    if (!cont) return;

    var pase = leerPase();
    if (!pase) {
      cont.innerHTML = '<div class="boleto-vacio">Aún no tienes pase activo. Elige un plan en <b>👤 Mi cuenta</b> y tu QR aparecerá aquí al instante.</div>';
      if (qr) qr.innerHTML = '<div class="qr-bloqueado">🔒 Sin pase activo</div>';
      if (mensajeBoleto) {
        mensajeBoleto.textContent = "Cuando actives un plan, verás aquí tu pase listo para mostrar.";
        mensajeBoleto.classList.remove("es-error", "es-exito");
      }
      return;
    }

    boletoDesbloqueado = true;
    var plan = planPorId(pase.plan);
    var d = new Date(pase.expira);
    cont.innerHTML =
      '<div class="boleto-estado">✅ VIGENTE · PASAJE CUBIERTO · MUESTRA AL CHOFER</div>' +
      '<div class="marca-pase">PASE LIBRE TRAZAGRAPH</div>' +
      '<div class="boleto-codigo">' + escapar(pase.code) + "</div>" +
      '<div class="boleto-plan">' + escapar(plan ? plan.nombre : "Pase Libre") +
      " · " + formatearBs(plan ? plan.bs : 0) + " pagados</div>" +
      '<div class="boleto-vence">Vigente hasta: <b>' +
      escapar(d.toLocaleString("es-VE", { day: "2-digit", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit" })) +
      "</b></div>";
    dibujarQR();
    if (registrar) {
      registrar.classList.remove("oculto");
      registrar.disabled = !rutaActual;
      registrar.textContent = rutaActual
        ? "✅ Registrar este viaje con mi pase (Bs 0 en efectivo)"
        : "✅ Registrar un viaje (calcula una ruta primero)";
      registrar.title = rutaActual
        ? "Guarda el comprobante de la ruta actual"
        : "Calcula una ruta para poder registrar el abordaje";
    }
    if (mensajeBoleto) {
      mensajeBoleto.textContent = rutaActual
        ? "QR listo para el chofer. Tu viaje también queda en Viajes guardados."
        : "QR listo para el chofer. No necesitas desbloquearlo ni escribir claves.";
      mensajeBoleto.classList.remove("es-error", "es-exito");
    }
  }

  function mostrarQR() {
    var pase = leerPase();
    if (!pase) return;
    boletoDesbloqueado = true;
    dibujarQR();
    var registrar = $("btn-registrar-abordaje");
    if (registrar) registrar.disabled = !rutaActual;
    decir(rutaActual
      ? "QR listo. Muéstralo al conductor y registra el abordaje."
      : "QR listo. Muéstralo al conductor al abordar.");
  }

  function pintarViajes() {
    var cont = $("lista-viajes");
    if (!cont) return;
    var viajes = leerJSON(CLAVE_VIAJES, []);
    if (!Array.isArray(viajes) || !viajes.length) {
      cont.innerHTML = '<p class="viaje-vacio">Todavía no hay viajes registrados. Al calcular una ruta podrás guardar el comprobante del pasaje.</p>';
      return;
    }
    cont.innerHTML = viajes.map(function (v) {
      var d = new Date(v.fecha);
      var fecha = isNaN(d.getTime())
        ? String(v.fecha)
        : d.toLocaleString("es-VE", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
      return '<div class="viaje-item"><span class="viaje-icono">' +
        (v.forma === "Pase Libre" ? "🎫" : "💵") + "</span>" +
        '<span><span class="viaje-ruta">' + escapar(v.origen) + " → " + escapar(v.destino) + "</span>" +
        '<span class="viaje-fecha">' + escapar(fecha) + " · " + escapar(v.forma) +
        " · " + Number(v.abordajes || 1) + " abordaje(s)</span></span>" +
        '<span class="viaje-monto">' + escapar(v.montoTxt) +
        (v.detalleTxt ? '<small class="viaje-detalle">' + escapar(v.detalleTxt) + "</small>" : "") +
        "</span></div>";
    }).join("");
  }

  // -------------------------------------------------- foto opcional de cédula
  /** Valida y reduce la foto de cédula en navegador antes de guardarla localmente. */
  function validarArchivoFotoCedula(file) {
    if (!file) return { ok: false, error: "No se seleccionó ningún archivo." };
    var nombre = String(file.name || "");
    var ext = (nombre.split(".").pop() || "").toLowerCase();
    var permitidas = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp" };
    var mime = String(file.type || "").toLowerCase();
    var maxBytes = 5 * 1024 * 1024;
    if (!Object.prototype.hasOwnProperty.call(permitidas, ext)) {
      return { ok: false, error: "Formato no permitido. Usa JPG, PNG o WEBP." };
    }
    if (mime && mime !== permitidas[ext]) {
      return { ok: false, error: "El tipo del archivo no coincide con la extensión permitida." };
    }
    if (!/^image\/(jpeg|png|webp)$/.test(mime || permitidas[ext])) {
      return { ok: false, error: "Solo se permiten imágenes reales JPG, PNG o WEBP." };
    }
    if (!file.size || file.size > maxBytes) {
      return { ok: false, error: "La imagen supera el tamaño máximo de 5 MB." };
    }
    return { ok: true, mime: permitidas[ext] };
  }

  function prepararFotoCedula(file) {
    return new Promise(function (resolve, reject) {
      if (!file) { resolve(null); return; }
      var validacion = validarArchivoFotoCedula(file);
      if (!validacion.ok) { reject(new Error(validacion.error)); return; }
      var lector = new FileReader();
      lector.onerror = function () { reject(new Error("No pudimos leer la imagen.")); };
      lector.onload = function () {
        var img = new Image();
        img.onerror = function () { reject(new Error("El archivo no es una imagen válida.")); };
        img.onload = function () {
          var ancho = img.naturalWidth || img.width;
          var alto = img.naturalHeight || img.height;
          if (!ancho || !alto) { reject(new Error("No pudimos validar la imagen.")); return; }
          var max = 900;
          if (ancho > max || alto > max) {
            var ratio = Math.min(max / ancho, max / alto);
            ancho = Math.round(ancho * ratio);
            alto = Math.round(alto * ratio);
          }
          var canvas = document.createElement("canvas");
          canvas.width = ancho; canvas.height = alto;
          canvas.getContext("2d").drawImage(img, 0, 0, ancho, alto);
          var datos;
          try { datos = canvas.toDataURL("image/jpeg", 0.72); }
          catch (e) { reject(new Error("No pudimos procesar la imagen de forma segura.")); return; }
          if (typeof datos !== "string" || datos.indexOf("data:image/jpeg") !== 0) {
            reject(new Error("La imagen no tiene un formato válido."));
            return;
          }
          resolve(datos);
        };
        img.src = lector.result;
      };
      lector.readAsDataURL(file);
    });
  }

  function guardarFotoCedula(datos, nombre, sinSincronizar) {
    if (typeof datos !== "string" || datos.indexOf("data:image/") !== 0) return false;
    var c = leerCuenta();
    c.cedulaFoto = datos;
    c.cedulaFotoNombre = String(nombre || "foto-cedula");
    guardarCuenta(c, sinSincronizar);
    pintarFotoCedula();
    return true;
  }

  function quitarFotoCedula() {
    var c = leerCuenta();
    delete c.cedulaFoto;
    delete c.cedulaFotoNombre;
    guardarCuenta(c);
    pintarFotoCedula();
  }

  function pintarFotoCedula() {
    var cont = $("foto-cedula-vista");
    if (!cont) return;
    var c = leerCuenta();
    if (!c.cedulaFoto) { cont.innerHTML = ""; return; }
    cont.innerHTML =
      '<span class="foto-cedula-chip">📎 ' + escapar(c.cedulaFotoNombre || "Foto de cédula") + "</span>" +
      '<img class="foto-cedula-mini" src="' + escapar(c.cedulaFoto) + '" alt="Foto de cédula adjunta" />' +
      '<button id="btn-quitar-foto" class="btn-mini" type="button">Quitar foto</button>';
    var quitar = $("btn-quitar-foto");
    if (quitar) quitar.addEventListener("click", function () {
      quitarFotoCedula();
      decir("Foto de cédula eliminada.");
    });
  }

  function pintarTodo() {
    pintarDatos();
    pintarPlanes();
    pintarBoleto();
    pintarViajes();
    pintarFotoCedula();
    var precio = $("precio-contado");
    if (precio) {
      precio.textContent = formatearBs(TARIFAS.pasajeBs) + " (" +
        formatearUsd(TARIFAS.pasajeUsd) + ")";
    }
  }

  // ---------------------------------------------------------------- acciones
  function seleccionarSeccion(nombre) {
    // Compatibilidad con enlaces antiguos a "datos", "plan" o "viajes".
    if (nombre === "datos" || nombre === "plan") nombre = "cuenta";
    if (nombre === "viajes") nombre = "boleto";
    seccionActual = nombre;
    ["cuenta", "boleto"].forEach(function (s) {
      var el = $("cuenta-seccion-" + s);
      if (el) {
        el.classList.toggle("oculto", s !== nombre);
        el.setAttribute("aria-hidden", String(s !== nombre));
      }
    });
    Array.prototype.forEach.call(document.querySelectorAll(".cuenta-tab"), function (b) {
      var activo = b.getAttribute("data-seccion") === nombre;
      b.classList.toggle("activo", activo);
      b.setAttribute("aria-selected", String(activo));
      b.tabIndex = activo ? 0 : -1;
    });
    if (nombre !== "cuenta") ocultarConfirmacionPlan();
    if (nombre !== "boleto") reiniciarBorrado();
    if (nombre === "cuenta") pintarPlanes();
    if (nombre === "boleto") { pintarBoleto(); pintarViajes(); }
    limpiarMensajes();
  }

  function abrir(seccion) {
    if (!modal) return;
    modal.classList.remove("oculto");
    if (window.trazographCederPaso) window.trazographCederPaso();
    document.body.classList.add("modal-abierto");
    seleccionarSeccion(seccion || "cuenta");
    pintarTodo();
    var activa = document.querySelector('.cuenta-tab[aria-selected="true"]') || $("btn-cerrar-cuenta");
    if (activa) activa.focus();
  }

  function cerrar() {
    if (!modal) return;
    modal.classList.add("oculto");
    if (window.trazographRestaurarPaso) window.trazographRestaurarPaso();
    document.body.classList.remove("modal-abierto");
    boletoDesbloqueado = false;
    reiniciarBorrado();
    ocultarConfirmacionPlan();
    var qr = $("boleto-qr");
    if (qr) qr.innerHTML = "";
    var volver = $("btn-cuenta");
    if (volver && volver.offsetParent !== null) volver.focus();
    else if ($("btn-menu")) $("btn-menu").focus();
  }

  function validarActivacion() {
    var c = leerCuenta();
    var falta = [];
    if (validarNombrePersona(c.nombres, "nombres")) falta.push("nombres");
    if (validarNombrePersona(c.apellidos, "apellidos")) falta.push("apellidos");
    if (validarCedula(c.cedula, true)) falta.push("cédula");
    if (validarCorreo(c.correo, true)) falta.push("correo de verificación");
    if (!c.claveHash) falta.push("palabra de seguridad");
    if (falta.length) {
      seleccionarSeccion("datos");
      decir("Completa antes: " + falta.join(", ") + ". Así tu boleto queda listo.", true);
      return null;
    }
    if (!planElegido) {
      decir("Elige un plan: mensual, trimestral o anual.", true);
      return null;
    }
    return planPorId(planElegido);
  }

  // Paso previo a la emisión: solo muestra un resumen. La generación del pase
  // sigue siendo la misma (misma clave, mismo token, mismos datos de config).
  function activarPlan() {
    var plan = validarActivacion();
    if (!plan) return;
    confirmacionPlan = plan;
    var resumen = $("confirmar-plan-resumen");
    if (resumen) {
      resumen.innerHTML = "Vas a activar el plan <b>" + escapar(plan.nombre) + "</b>: " +
        "<b>" + plan.dias + " días</b> de vigencia y <b>" + formatearBs(plan.bs) +
        "</b> (" + formatearUsd(plan.bs / TARIFAS.tasaBsPorUsd) +
        "). Es una simulación: no se realiza ningún cobro.";
    }
    var panel = $("confirmar-plan");
    if (panel) {
      panel.classList.remove("oculto");
      panel.setAttribute("aria-hidden", "false");
    }
    limpiarMensajes();
    var confirmar = $("btn-confirmar-plan");
    if (confirmar) confirmar.focus();
  }

  function ocultarConfirmacionPlan() {
    var panel = $("confirmar-plan");
    if (!panel) return;
    panel.classList.add("oculto");
    panel.setAttribute("aria-hidden", "true");
    confirmacionPlan = null;
  }

  function emitirPlan(plan) {
    if (!plan) return;
    var c = leerCuenta();
    var uid = localStorage.getItem("trazograph_usuario_id");
    if (!uid) {
      uid = String(Math.floor(100000 + Math.random() * 900000));
      localStorage.setItem("trazograph_usuario_id", uid);
    }
    var abc = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    function grupo() {
      var s = "";
      for (var i = 0; i < 4; i++) s += abc.charAt(Math.floor(Math.random() * abc.length));
      return s;
    }
    var emitido = Date.now();
    var pase = {
      code: "TG-" + grupo() + "-" + grupo() + "-" + grupo(),
      emitido: emitido,
      expira: emitido + plan.dias * 24 * 60 * 60 * 1000,
      uid: uid,
      plan: plan.id,
      metodo: "demo",
      token: btoa(JSON.stringify({
        c: "TG-" + grupo(), e: emitido + plan.dias * 24 * 60 * 60 * 1000,
        u: uid, p: plan.id,
      })),
    };
    guardarJSON(CLAVE_PASE, pase);
    c.plan = plan.id;
    guardarCuenta(c);
    // El menú/encabezado deben reflejar el pase recién emitido sin recargar.
    if (window.trazographUsuario && window.trazographUsuario.aplicarMenu) {
      window.trazographUsuario.aplicarMenu();
    }
    ocultarConfirmacionPlan();
    pintarTodo();
    seleccionarSeccion("boleto");
    decir("Boleto activo: " + pase.code + " · " + plan.nombre + " · " + formatearBs(plan.bs) + " (demo, sin cobro real).");
    if (rutaActual) pintarBoletoViaje(rutaActual);
  }

  /** Importes del viaje. Un total 0 con abordajes no es un obsequio: se calcula
   *  con la tarifa legal de config.js para no mostrar nunca "Bs 0" falsos. */
  function importesViaje(r) {
    var datos = r || {};
    var abordajes = Math.max(0, Number(datos.abordajes || 0));
    var totalBs = Number(datos.totalBs);
    if (!isFinite(totalBs) || totalBs <= 0) totalBs = abordajes * TARIFAS.pasajeBs;
    var totalUsd = Number(datos.totalUsd);
    if (!isFinite(totalUsd) || totalUsd <= 0) {
      totalUsd = totalBs / (TARIFAS.tasaBsPorUsd || 400);
    }
    return { abordajes: abordajes, totalBs: totalBs, totalUsd: totalUsd };
  }

  function nombrePlanPase() {
    var pase = leerPase();
    var plan = pase ? planPorId(pase.plan) : null;
    return plan ? plan.nombre : "tu pase";
  }

  /** Texto único para toast y avisos: explica el efectivo y lo cubierto. */
  function resumenGasto(datos, conPase) {
    var i = importesViaje(datos);
    var n = i.abordajes;
    if (conPase && leerPase()) {
      return "Viaje guardado · Bs 0 en efectivo · " + formatearBs(i.totalBs) +
        " cubiertos por " + nombrePlanPase() + " (" + n + " abordaje(s)).";
    }
    return "Viaje guardado · " + formatearBs(i.totalBs) + " (" +
      formatearUsd(i.totalUsd) + ") pagados al subir (" + n + " abordaje(s)).";
  }

  function registrarViaje(conPase) {
    var pase = leerPase();
    if (conPase && !pase) {
      decir("Necesitas un pase activo para registrar un abordaje con QR.", true);
      return false;
    }
    var r = rutaActual || {};
    var importes = importesViaje(r);
    var plan = pase ? planPorId(pase.plan) : null;
    var viaje = {
      fecha: new Date().toISOString(),
      origen: r.origen || "Origen",
      destino: r.destino || "Destino",
      abordajes: importes.abordajes,
      totalBs: importes.totalBs,
      totalUsd: importes.totalUsd,
      forma: conPase ? "Pase Libre" : "Efectivo",
      montoBs: conPase ? 0 : importes.totalBs,
      montoUsd: conPase ? 0 : importes.totalUsd,
      cubiertoBs: conPase ? importes.totalBs : 0,
      montoTxt: conPase ? "Bs 0 en efectivo" :
        formatearBs(importes.totalBs) + " (" + formatearUsd(importes.totalUsd) + ")",
      detalleTxt: conPase
        ? formatearBs(importes.totalBs) + " cubiertos por " + (plan ? plan.nombre : "tu pase")
        : importes.abordajes + " × " + formatearBs(TARIFAS.pasajeBs),
      plan: conPase && plan ? plan.id : null,
    };
    var viajes = leerJSON(CLAVE_VIAJES, []);
    if (!Array.isArray(viajes)) viajes = [];
    // Evita duplicar si el mismo viaje se registra desde la tarjeta de ruta y
    // al pulsar "Finalizar" en la navegación.
    var ultimo = viajes[0];
    if (ultimo && ultimo.origen === viaje.origen && ultimo.destino === viaje.destino &&
        ultimo.forma === viaje.forma &&
        new Date(viaje.fecha) - new Date(ultimo.fecha) < 60000) {
      return true;
    }
    viajes.unshift(viaje);
    guardarJSON(CLAVE_VIAJES, viajes.slice(0, 50));
    pintarViajes();
    decir(resumenGasto(viaje, conPase));
    return true;
  }

  /** Pinta el coste dentro del panel de la ruta. `usarPase` es la elección
   *  explícita del usuario; si no se da, se mantiene el comportamiento previo. */
  function pintarBoletoViaje(datos, usarPase) {
    rutaActual = datos || null;
    var cont = $("boleto-viaje");
    if (!cont) return;
    var pase = leerPase();
    var importes = importesViaje(rutaActual);
    rutaActual.abordajes = importes.abordajes;
    rutaActual.totalBs = importes.totalBs;
    rutaActual.totalUsd = importes.totalUsd;
    var conPase = Boolean(usarPase) && Boolean(pase);

    if (conPase) {
      var plan = planPorId(pase.plan);
      cont.innerHTML =
        '<div class="bv-titulo">🎫 Pase Libre activo' +
        (plan ? " · " + escapar(plan.nombre) : "") + "</div>" +
        "<div>Efectivo al subir: <span class=\"bv-precio\">Bs 0</span>. " +
        "<span class=\"bv-precio\">" + formatearBs(importes.totalBs) + "</span> (" +
        formatearUsd(importes.totalUsd) + ") cubiertos por tu pase en " +
        importes.abordajes + " abordaje(s).</div>" +
        '<span class="bv-nota">Tu pase cubre este gasto. Muestra el QR al chofer ' +
        "y luego registra el abordaje desde 🎫 Mi cuenta → Boleto y viajes.</span>" +
        '<button id="bv-qr" class="btn secundario bv-accion" type="button">🎫 Ver mi QR listo para mostrar</button>';
      var botonQR = $("bv-qr");
      if (botonQR) botonQR.addEventListener("click", function () { abrir("boleto"); });
    } else {
      cont.innerHTML =
        '<div class="bv-titulo">💵 Pasaje de contado · ' + formatearBs(TARIFAS.pasajeBs) +
        " (" + formatearUsd(TARIFAS.pasajeUsd) + ") por persona y abordaje</div>" +
        "<div>" + importes.abordajes + " abordaje(s): <span class=\"bv-precio\">" +
        formatearBs(importes.totalBs) + " (" + formatearUsd(importes.totalUsd) + ")</span> a pagar al subir.</div>" +
        '<span class="bv-nota">' + (pase
          ? "Tienes un pase activo, pero elegiste pagar de contado. Cambia a “🎫 Usar mi pase” si quieres cubrir este gasto."
          : "Sin plan no hay descuento, pero el abordaje NO se prohíbe: pagas al subir y sigues usando el transporte público.") +
        "</span>" +
        '<button id="bv-contado" class="btn secundario bv-accion" type="button">🧾 Guardar comprobante de este pasaje</button>';
      var botonContado = $("bv-contado");
      if (botonContado) botonContado.addEventListener("click", function () {
        if (registrarViaje(false)) {
          cont.innerHTML += '<div class="bv-nota">✅ Comprobante guardado en 🎫 Mi cuenta y boleto → 🧾 Viajes.</div>';
        }
      });
    }
  }

  function limpiarBoletoViaje() {
    rutaActual = null;
    var cont = $("boleto-viaje");
    if (cont) cont.innerHTML = "";
  }

  function configurarCampos() {
    function bindNombre(id) {
      var el = $(id);
      if (!el) return;
      el.addEventListener("input", function () { el.value = limpiarNombre(el.value); });
    }
    bindNombre("cuenta-nombres");
    bindNombre("cuenta-apellidos");

    var cedula = $("cuenta-cedula");
    var cedulaPref = $("cuenta-cedula-prefijo");
    function syncPrefijoCedulaUI(prefijo) {
      var p = prefijo === "E" ? "E" : "V";
      if (cedulaPref) cedulaPref.value = p;
      document.querySelectorAll('.cedula-prefijo-btn[data-target="cuenta-cedula"]').forEach(function (btn) {
        var activo = btn.getAttribute("data-prefijo") === p;
        btn.classList.toggle("activo", activo);
        btn.setAttribute("aria-pressed", activo ? "true" : "false");
      });
    }
    if (cedula) {
      var aplicarCedula = function () {
        cedula.value = String(cedula.value || "").replace(/[^0-9]/g, "").slice(0, 8);
      };
      cedula.addEventListener("input", aplicarCedula);
      syncPrefijoCedulaUI(cedulaPref ? cedulaPref.value : "V");
    }
    document.querySelectorAll('.cedula-prefijo-btn[data-target="cuenta-cedula"]').forEach(function (btn) {
      btn.addEventListener("click", function () { syncPrefijoCedulaUI(btn.getAttribute("data-prefijo")); if (cedula) cedula.focus(); });
    });

    var tipoTel = $("cuenta-tipo-telefono");
    var tel = $("cuenta-telefono");
    function syncTelPrefijoUI(tipo) {
      var p = tipo === "extranjero" ? "extranjero" : "ve";
      if (tipoTel) tipoTel.value = p;
      document.querySelectorAll('.telefono-prefijo-btn[data-target="cuenta-telefono"]').forEach(function (btn) {
        var activo = btn.getAttribute("data-prefijo") === p;
        btn.classList.toggle("activo", activo);
        btn.setAttribute("aria-pressed", activo ? "true" : "false");
      });
    }
    function aplicarTel() {
      if (!tel) return;
      var tipo = tipoTel ? tipoTel.value : "ve";
      if (tipo === "extranjero") {
        var ext = String(tel.value || "").replace(/[^\d+]/g, "");
        ext = "+" + ext.replace(/\+/g, "").replace(/\D/g, "").slice(0, 15);
        tel.value = ext === "+" ? "+" : ext;
        tel.maxLength = 16; tel.minLength = 9;
        tel.pattern = "\\+\\d{8,15}";
        tel.placeholder = "+573001234567";
        tel.title = "Teléfono extranjero: + y 8 a 15 dígitos.";
        tel.inputMode = "tel";
      } else {
        var d = String(tel.value || "").replace(/\D/g, "");
        if (d.length === 12 && d.slice(0, 2) === "58") d = d.slice(2);
        if (d.length === 11 && d.charAt(0) === "0") d = d.slice(1);
        d = d.slice(0, 10);
        tel.value = d.length > 3 ? d.slice(0, 3) + "-" + d.slice(3) : d;
        tel.maxLength = 11; tel.minLength = 10;
        tel.pattern = "(?:412|414|424|416|426|2\\d\\d)-?\\d{7}";
        tel.placeholder = "412-1234567";
        tel.title = "Teléfono venezolano: +58 y 10 dígitos (ej. 412-1234567).";
        tel.inputMode = "tel";
      }
    }
    window.__cuentaAplicarTel = aplicarTel;
    document.querySelectorAll('.telefono-prefijo-btn[data-target="cuenta-telefono"]').forEach(function (btn) {
      btn.addEventListener("click", function () {
        var tipo = btn.getAttribute("data-prefijo") === "extranjero" ? "extranjero" : "ve";
        syncTelPrefijoUI(tipo);
        if (tel) tel.value = "";
        aplicarTel();
        if (tel) tel.focus();
      });
    });
    if (tel) {
      tel.addEventListener("input", aplicarTel);
      tel.addEventListener("focus", function () { if (tipoTel && tipoTel.value === "extranjero" && !tel.value) tel.value = "+"; });
    }
    syncTelPrefijoUI(tipoTel ? tipoTel.value : "ve");
    aplicarTel();

    var correo = $("cuenta-correo");
    if (correo) {
      var limpiarCorreo = function(){ correo.value = normalizarCorreo(correo.value); };
      correo.addEventListener("input", limpiarCorreo);
      correo.addEventListener("paste", function(){ setTimeout(limpiarCorreo, 0); });
    }
  }

  // ------------------------------------------------------------------ eventos
  function instalar() {
    configurarCampos();
    var btnCuenta = $("btn-cuenta");
    if (btnCuenta) btnCuenta.addEventListener("click", function () {
      if (window.trazographCerrarMenu) window.trazographCerrarMenu();
      abrir("datos");
    });
    var btnCerrar = $("btn-cerrar-cuenta");
    if (btnCerrar) btnCerrar.addEventListener("click", cerrar);
    if (modal) {
      modal.addEventListener("click", function (e) { if (e.target === modal) cerrar(); });
    }
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && modal && !modal.classList.contains("oculto")) cerrar();
    });

    var pestanas = Array.prototype.slice.call(document.querySelectorAll(".cuenta-tab"));
    pestanas.forEach(function (b, indice) {
      b.addEventListener("click", function () { seleccionarSeccion(b.getAttribute("data-seccion")); });
      b.addEventListener("keydown", function (e) {
        var destino = null;
        if (e.key === "ArrowRight") destino = (indice + 1) % pestanas.length;
        if (e.key === "ArrowLeft") destino = (indice - 1 + pestanas.length) % pestanas.length;
        if (e.key === "Home") destino = 0;
        if (e.key === "End") destino = pestanas.length - 1;
        if (destino == null) return;
        e.preventDefault();
        var siguiente = pestanas[destino];
        seleccionarSeccion(siguiente.getAttribute("data-seccion"));
        siguiente.focus();
      });
    });

    var confirmarPlan = $("btn-confirmar-plan");
    if (confirmarPlan) confirmarPlan.addEventListener("click", function () {
      var plan = confirmacionPlan;
      ocultarConfirmacionPlan();
      emitirPlan(plan);
    });
    var cancelarPlan = $("btn-cancelar-plan");
    if (cancelarPlan) cancelarPlan.addEventListener("click", function () {
      ocultarConfirmacionPlan();
      decir("Te mostramos el resumen antes de activar. Elige el plan que prefieras.");
      var botonPlan = $("btn-activar-plan");
      if (botonPlan) botonPlan.focus();
    });

    // Foto opcional de la cédula: se comprime antes de guardarse en este equipo.
    var inputFoto = $("cuenta-cedula-foto");
    if (inputFoto) inputFoto.addEventListener("change", function () {
      var archivo = inputFoto.files && inputFoto.files[0];
      if (!archivo) return;
      prepararFotoCedula(archivo).then(function (datos) {
        if (guardarFotoCedula(datos, archivo.name)) {
          decir("Foto de cédula adjuntada. Puedes quitarla cuando quieras.");
        }
      }).catch(function (e) {
        inputFoto.value = "";
        decir(e && e.message ? e.message : "No se pudo adjuntar la foto.", true);
      });
      inputFoto.value = "";
    });

    var formDatos = $("form-datos");
    if (formDatos) formDatos.addEventListener("submit", function (e) {
      e.preventDefault();
      var c = leerCuenta();
      var nombres = limpiarNombre($("cuenta-nombres").value).trim().replace(/\s+/g, " ");
      var apellidos = limpiarNombre($("cuenta-apellidos").value).trim().replace(/\s+/g, " ");
      var cedulaPrefijo = ($("cuenta-cedula-prefijo") && $("cuenta-cedula-prefijo").value) || "V";
      var cedula = normalizarCedula($("cuenta-cedula").value, cedulaPrefijo);
      var tipoTelefono = ($("cuenta-tipo-telefono") && $("cuenta-tipo-telefono").value) || c.tipoTelefono || "ve";
      var telefono = normalizarTelefono($("cuenta-telefono").value, tipoTelefono);
      var correo = normalizarCorreo($("cuenta-correo").value);
      var err = validarNombrePersona(nombres, "nombres") ||
        validarNombrePersona(apellidos, "apellidos") ||
        validarCedula(cedula, false, cedulaPrefijo) ||
        validarTelefono(telefono, false, tipoTelefono) ||
        validarCorreo(correo, false);
      if (err) { decir(err, true); return; }
      if (tipoTelefono !== "extranjero" && telefono) telefono = normalizarTelefono(telefono, "ve");
      if (tipoTelefono === "extranjero" && telefono === "+") telefono = "";
      c.nombres = nombres;
      c.apellidos = apellidos;
      c.cedula = (cedula === "V-" || cedula === "E-") ? "" : cedula;
      c.telefono = telefono;
      c.tipoTelefono = tipoTelefono;
      c.correo = correo;
      guardarCuenta(c);
      // Si cambian los datos personales, la palabra anterior puede dejar de ser válida.
      if (c.claveHash) {
        delete c.claveHash;
        guardarCuenta(c);
        $("cuenta-palabra").value = "";
        decir("Datos guardados. Vuelve a elegir tu palabra de seguridad porque tus datos cambiaron.");
      } else {
        decir("Datos personales guardados en este navegador.");
      }
      pintarDatos();
    });

    var formClave = $("form-clave");
    if (formClave) formClave.addEventListener("submit", function (e) {
      e.preventDefault();
      var c = leerCuenta();
      var palabra = $("cuenta-palabra").value;
      var error = validarPalabra(palabra, c);
      if (error) { decir(error, true); return; }
      c.claveHash = hashPalabra(palabra);
      guardarCuenta(c);
      $("cuenta-palabra").value = "";
      decir("Palabra de seguridad guardada. No se muestra en claro: se guarda una huella (demo).");
      pintarResumen();
    });

    var btnAbordaje = $("btn-registrar-abordaje");
    if (btnAbordaje) btnAbordaje.addEventListener("click", function () {
      if (!boletoDesbloqueado) { decir("Tu QR está listo: elige un plan para registrarlo.", true); return; }
      registrarViaje(true);
    });

    var btnBorrar = $("btn-borrar-viajes");
    if (btnBorrar) btnBorrar.addEventListener("click", function () {
      if (!confirmandoBorrar) {
        confirmandoBorrar = true;
        btnBorrar.textContent = "¿Seguro? Confirmar borrado";
        btnBorrar.classList.add("btn-peligro");
        decir("Esto borra solo tus comprobantes. Tu boleto sigue activo. Toca otra vez para confirmar.", true);
        return;
      }
      guardarJSON(CLAVE_VIAJES, []);
      reiniciarBorrado();
      pintarViajes();
      decir("Historial borrado. Tu boleto sigue activo.");
    });

    planElegido = (leerPase() || {}).plan || (TARIFAS.planes[0] || {}).id || null;
    pintarTodo();
  }

  window.trazographCuenta = {
    abrir: abrir,
    pintarBoletoViaje: pintarBoletoViaje,
    limpiarBoletoViaje: limpiarBoletoViaje,
    registrarViaje: registrarViaje,
    resumenGasto: resumenGasto,
    prepararFotoCedula: prepararFotoCedula,
    normalizarCedula: normalizarCedula,
    normalizarTelefono: normalizarTelefono,
    normalizarCorreo: normalizarCorreo,
    validarNombrePersona: validarNombrePersona,
    validarCedula: validarCedula,
    validarTelefono: validarTelefono,
    validarCorreo: validarCorreo,
    limpiarNombre: limpiarNombre,
    guardarFotoCedula: guardarFotoCedula,
    hayPase: function () { return Boolean(leerPase()); },
  };

  instalar();
})();
