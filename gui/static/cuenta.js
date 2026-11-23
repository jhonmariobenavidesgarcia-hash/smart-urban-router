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

  function guardarCuenta(c) {
    c.actualizado = new Date().toISOString();
    guardarJSON(CLAVE_CUENTA, c);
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
        escapar([c.nombres, c.apellidos].filter(Boolean).join(" ")) + "</span>");
    }
    if (c.cedula) partes.push('<span class="cuenta-pill">🪪 ' + escapar(c.cedula) + "</span>");
    if (c.telefono) partes.push('<span class="cuenta-pill">📞 ' + escapar(c.telefono) + "</span>");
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
      if (input) input.value = c[campo] || "";
    });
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
  /** Reduce la foto en el navegador antes de guardarla en localStorage. */
  function prepararFotoCedula(file) {
    return new Promise(function (resolve, reject) {
      if (!file) { resolve(null); return; }
      if (!/^image\//.test(file.type)) {
        reject(new Error("Selecciona una imagen (JPG, PNG o foto de la cédula)."));
        return;
      }
      var lector = new FileReader();
      lector.onerror = function () { reject(new Error("No pudimos leer la imagen.")); };
      lector.onload = function () {
        var img = new Image();
        img.onerror = function () { reject(new Error("No pudimos abrir la imagen.")); };
        img.onload = function () {
          var max = 1000;
          var escala = Math.min(1, max / Math.max(img.width || 1, img.height || 1));
          var canvas = document.createElement("canvas");
          canvas.width = Math.max(1, Math.round((img.width || 1) * escala));
          canvas.height = Math.max(1, Math.round((img.height || 1) * escala));
          var ctx = canvas.getContext && canvas.getContext("2d");
          if (!ctx) { resolve(lector.result); return; }
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          var datos;
          try { datos = canvas.toDataURL("image/jpeg", 0.72); }
          catch (e) { datos =lector.result; }
          resolve(datos);
        };
        img.src = lector.result;
      };
      lector.readAsDataURL(file);
    });
  }

  function guardarFotoCedula(datos, nombre) {
    if (typeof datos !== "string" || datos.indexOf("data:image/") !== 0) return false;
    var c = leerCuenta();
    c.cedulaFoto = datos;
    c.cedulaFotoNombre = String(nombre || "foto-cedula");
    guardarCuenta(c);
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
    if (!c.nombres) falta.push("nombres");
    if (!c.apellidos) falta.push("apellidos");
    if (!c.cedula) falta.push("cédula");
    if (!c.correo) falta.push("correo de verificación");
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

  // ------------------------------------------------------------------ eventos
  function instalar() {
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
        decir(e && e.message ? e.message : "No se pudo adjuntar la foto.", true);
      });
      inputFoto.value = "";
    });

    var formDatos = $("form-datos");
    if (formDatos) formDatos.addEventListener("submit", function (e) {
      e.preventDefault();
      var c = leerCuenta();
      var nombres = $("cuenta-nombres").value.trim().replace(/\s+/g, " ");
      var apellidos = $("cuenta-apellidos").value.trim().replace(/\s+/g, " ");
      var cedula = $("cuenta-cedula").value.trim();
      var telefono = $("cuenta-telefono").value.trim();
      var correo = $("cuenta-correo").value.trim();
      var err = validarNombrePersona(nombres, "nombres") ||
        validarNombrePersona(apellidos, "apellidos") ||
        validarCedula(cedula, false) ||
        validarTelefono(telefono, false);
      if (err) { decir(err, true); return; }
      if (correo && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(correo)) { decir("Correo inválido.", true); return; }
      c.nombres = nombres;
      c.apellidos = apellidos;
      c.cedula = cedula ? normalizarCedula(cedula) : "";
      c.telefono = telefono ? normalizarTelefono(telefono) : "";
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
    guardarFotoCedula: guardarFotoCedula,
    hayPase: function () { return Boolean(leerPase()); },
  };

  instalar();
})();
