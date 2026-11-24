/*
 * gui/static/app.js — Cliente web de TrazoGraph.
 * Código 100% original. Leaflet + OpenStreetMap (libres, sin Google).
 * Habla únicamente con la API REST propia.
 *
 * Enfoque de usabilidad (iteración "guía clara"):
 *   - El usuario elige paradas con nombre, tipo, distancia y líneas.
 *   - Tocar el mapa NO elige una parada a ciegas: abre las paradas cercanas.
 *   - "Mi ubicación" muestra precisión y la parada más próxima.
 *   - La ruta se explica con una guía paso a paso (origen → destino).
 */
"use strict";

if (window.__TRAZOGRAPH_APP_CARGADA__) {
  console.warn("TrazoGraph: app.js ya estaba cargada; se omite segunda ejecución.");
} else {
window.__TRAZOGRAPH_APP_CARGADA__ = true;

// Base de la API: mismo origen por defecto; en producción (Netlify) se define
// window.TRAZAGRAPH_API_BASE desde config.js para apuntar al backend en Railway.
const API = (window.TRAZAGRAPH_API_BASE || "").replace(/\/+$/, "");
// Tarifa pública de Maracaibo: US$ 0,50 por persona y abordaje. Una sola
// fuente de verdad en config.js, compartida con la cuenta y el boleto.
const TARIFAS = window.TRAZAGRAPH_TARIFAS || {
  pasajeUsd: 0.5, tasaBsPorUsd: 400, pasajeBs: 200, planes: [],
};
const PASAJE_BS = TARIFAS.pasajeBs;
const PASAJE_USD = TARIFAS.pasajeUsd;
// Regla de negocio del MVP: NUNCA se ofrece caminar más de 600 m hasta una
// parada, ni una ruta peatonal alternativa más larga que eso. Por encima se
// pide otro punto: no se propone "6,1 km / 1 h 21 min a pie" como si nada.
const LIMITE_CAMINATA_PARADA = 600;
const RADIO_PARADAS_CERCANAS = 1200;
const RADIO_LUGARES = 4000;
const RADIO_FEED_KM = 3;
const TIPOS_RUTABLES = new Set(["PARADA_AUTOBUS", "ESQUINA"]);

const PALETA_LINEAS = [
  "#00E676", "#29B6F6", "#FFB300", "#FF5252",
  "#B388FF", "#18FFFF", "#FF80AB", "#69F0AE",
];
const COLOR_PIE = "#1A73E8"; // azul exigido para los tramos a pie

// Enrutamiento vial real. El grafo del backend guarda LINESTRING de 2 vértices
// (rectas entre nodos) que NUNCA se dibujan: primero usamos el grafo real de
// OSM y, si falla, OSRM. Si ambos fallan, se omite la línea y se avisa.
const OSRM_BASE = "https://router.project-osrm.org/route/v1";
// Perfil peatonal real: el servidor "routed-foot" calcula velocidades de
// caminata (no las de un carro, como el perfil "foot" de OSRM público, que
// devolvió 48 km/h y metió al usuario por el Elevado de Las Delicias).
const OSRM_PIE_BASE = "https://routing.openstreetmap.de/routed-foot/route/v1/driving";
const OSM_MAPA_BASE = "https://api.openstreetmap.org/api/0.6/map?bbox=";
const OSM_TIMEOUT_MS = 12000;
const OSRM_TIMEOUT_MS = 9000;
const GEO_CACHE = new Map();
const GEO_PENDIENTES = new Map();
const RED_PIE_CACHE = new Map();
const RED_PIE_PENDIENTES = new Map();
const RED_BUS_CACHE = new Map();
const RED_BUS_PENDIENTES = new Map();
const VELOCIDAD_CAMINATA = 75; // m/min (~4,5 km/h)
const VELOCIDAD_BUS = 380;     // m/min (~23 km/h)
const UMBRAL_DESVIO = 30;      // metros fuera de la ruta antes de avisar
// Un GPS de escritorio sin chip suele devolver precisiones de cientos de metros
// (o el centro de la ciudad). A partir de aquí avisamos y ofrecemos fijar el origen.
const UMBRAL_PRECISION_APROXIMADA = 150;

const TIPOS_REPORTE = {
  PALO_DE_AGUA: { icono: "🌧️", texto: "Palo de agua" },
  TRANCA: { icono: "🚧", texto: "Tranca / cierre" },
  INUNDACION_C1: { icono: "🌊", texto: "Calle inundada" },
  RIESGO: { icono: "⚠️", texto: "Riesgo / zona" },
  PARADA_SATURADA: { icono: "🚏", texto: "Parada saturada" },
  UNIDAD_EN_CAMINO: { icono: "🚌", texto: "Pasa carrito" },
};

const TIPOS_NODO = {
  PARADA_AUTOBUS: { icono: "🚏", etiqueta: "Parada de bus", filtro: "parada" },
  ESQUINA: { icono: "🟦", etiqueta: "Esquina", filtro: "esquina" },
  ESTACION_METRO: { icono: "🚇", etiqueta: "Estación", filtro: "otra" },
  PUNTO_INTERES: { icono: "⭐", etiqueta: "Punto de interés", filtro: "otra" },
};

// Iconos del catálogo de lugares (URU, Sabaneta, mercados…). No son nodos del
// grafo: se muestran como destinos "reales" y se relacionan con una parada.
const ICONOS_LUGAR = {
  UNIVERSIDAD: "🎓",
  PASEO: "🌳",
  SECTOR: "🏘️",
  CENTRO: "🏛️",
  PARQUE: "🌳",
  CENTRO_COMERCIAL: "🛍️",
  MERCADO: "🛒",
  TERMINAL: "🚌",
  ESTACION: "🚉",
  AEROPUERTO: "✈️",
  HOSPITAL: "🏥",
  CLINICA: "🏥",
  COLEGIO: "🏫",
  AVENIDA: "🛣️",
  MUNICIPIO: "🗺️",
  ZONA: "🏭",
};

const estado = {
  nodos: [], tramos: [], lineas: [], flexibles: [], zonas: [], lineasPorNodo: new Map(),
  focosCalor: [], calorVisible: false,
  // Las zonas de precaución son informativas por defecto; solo se dibujan en
  // el mapa si el usuario lo pide o elige el perfil "Más segura".
  zonasVisibles: false,
  origen: null, destino: null, waypoints: [],
  // Punto real elegido en el mapa o en el buscador. La parada del solver es
  // `origen`; desde aquí se traza la caminata inicial por calles reales.
  origenPunto: null,
  destinoLugar: null, cercanos: [], lugares: new Map(), lugaresCargados: false,
  catalogo: [], catalogoOSM: [], catalogoCargado: false,
  ultimoClic: null, miUbicacion: null, precisionUbicacion: null,
  // Rumbo de la brújula del dispositivo (cuando llega). Se guarda fuera de
  // `nav` para que el cono del marcador también oriente antes de iniciar ruta.
  brujula: null,
  ubicacionFijadaManual: false, modoSeleccion: null, modoColocarOrigen: false,
  // Mira central: selección manual sin GPS. El punto se calcula bajo la
  // retícula fija, no donde se tocó la pantalla.
  mira: {
    activa: false, para: "origen", punto: null, zona: "", direccion: "", parada: null,
    metros: null, seq: 0, timer: null,
  },
  perfil: "rapida", ruta: null, modoViaje: "bus", rutaBus: null, rutaPie: null,
  // El usuario elige cómo paga CADA viaje. Por defecto se prueba el cobro de
  // contado: tener un pase no debe convertir silenciosamente el gasto en Bs 0.
  formaPago: "contado",
  reintentandoPie: false,
  // Texto del aviso peatonal: se guarda en el estado para que sobreviva a
  // pintaRuta(), que reemplaza el innerHTML de #advertencias.
  avisoPie: null,
  geometriasViales: { activa: false, final: null },
  // Avisos de enrutamiento de la ÚLTIMA ruta calculada (no se arrastran).
  avisosEnrutamiento: [],
  // Estado real de la conexión con el backend. Nunca hay rutas "mock": si la
  // API no responde se avisa y no se dibuja nada. `origenDatos` deja constancia
  // de que el itinerario vino del servidor, no de un respaldo local.
  backend: {
    conectado: null, ultimoOk: null, ultimoError: null,
    requestId: null, origenDatos: "backend-rest",
  },
  usuarioId: obtenerUsuarioId(),
  selector: {
    para: "origen", punto: null, items: null, filtro: "todas", categoria: "",
    desdeMapa: false, desdeMira: false,
    lugares: [], lugarActivo: null, buscarTimer: null, consulta: "",
  },
  // Navegación sobre el mapa: sin modal, sin brújula y sin permisos de sensor.
  nav: {
    activa: false, pasos: [], indice: 0, watchId: null, ultimaPosicion: null,
    pausada: false, siguiendo: true, velocidadKmh: 0, heading: null,
    headingGps: null, rumboDesplazamiento: null,
    desvio: false, avisoDesvio: false, secuencia: 0,
    restandoMetros: null, restandoPasoMetros: null, fraccionPaso: 0,
    indiceCandidato: null, llegadaRegistrada: false,
  },
};

const $ = (id) => document.getElementById(id);

function obtenerUsuarioId() {
  let id = Number(localStorage.getItem("trazograph_usuario_id"));
  if (!id) {
    id = Math.floor(100000 + Math.random() * 900000);
    localStorage.setItem("trazograph_usuario_id", String(id));
  }
  return id;
}

// ---------------------------------------------------------------- utilidades
function resumirToast(mensaje, max = 110) {
  const texto = String(mensaje == null ? "" : mensaje).replace(/\s+/g, " ").trim();
  if (texto.length <= max) return texto;
  return texto.slice(0, max - 1).trimEnd() + "…";
}

function toast(mensaje, ms = 2800, clase = "") {
  const el = $("toast");
  if (!el) return;
  el.textContent = resumirToast(mensaje);
  el.className = "toast " + clase;
  clearTimeout(el._t);
  el._t = setTimeout(() => (el.className = "toast oculto"), ms);
}

function logAccion(evento, datos = {}, nivel = "info") {
  try {
    const entrada = {
      ts: new Date().toISOString(),
      evento: String(evento || ""),
      datos: datos && typeof datos === "object" ? datos : { valor: datos },
      nivel: String(nivel || "info"),
    };
    const cola = (window.__tgLogAccion = Array.isArray(window.__tgLogAccion) ? window.__tgLogAccion : []);
    cola.push(entrada);
    if (cola.length > 200) cola.splice(0, cola.length - 200);
    if (typeof window.trazographLogAccion === "function") window.trazographLogAccion(entrada);
    if (entrada.nivel === "error" || entrada.nivel === "warn") {
      console.warn("[TrazoGraph]", entrada.evento, entrada.datos);
    }
  } catch (_) {
    // La telemetría nunca debe romper la carga del mapa ni la UI.
  }
}

function avisoSuperior(mensaje, tipo = "info", ms = 3200) {
  const cont = $("avisos-superiores");
  if (!cont) { toast(mensaje, ms, tipo === "error" ? "error" : tipo === "exito" ? "exito" : ""); return; }
  const div = document.createElement("div");
  div.className = "aviso-top " + (tipo || "info");
  div.textContent = resumirToast(mensaje, 140);
  cont.appendChild(div);
  setTimeout(() => {
    div.style.opacity = "0";
    div.style.transition = "opacity .2s";
    setTimeout(() => div.remove(), 220);
  }, Math.max(1200, Number(ms) || 3200));
}

function colorLinea(id) { return PALETA_LINEAS[Number(id || 0) % PALETA_LINEAS.length]; }

function normalizar(texto) {
  return String(texto ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

function minutos(min) {
  if (min == null) return "—";
  const n = Number(min);
  if (n < 60) return `${n.toFixed(1).replace(".", ",")} min`;
  const h = Math.floor(n / 60);
  return `${h} h ${Math.round(n % 60)} min`;
}

function formatearBs(valor) {
  if (valor == null) return "";
  return `${Number(valor).toFixed(2).replace(".", ",")} Bs`;
}

function formatearUsd(valor) {
  return `US$ ${Number(valor || 0).toFixed(2)}`;
}

/** Importe en las dos monedas: el pasaje de la ley y su equivalente en Bs. */
function formatearTarifa(bs, usd) {
  return `${formatearBs(bs)} (${formatearUsd(usd)})`;
}

/** Datos del viaje que cuenta.js usa para el boleto y el respaldo. */
function datosBoletoRuta(datos) {
  const tramos = datos.tramos_ruta || [];
  let abordajes = Number(datos.abordajes);
  if (!Number.isFinite(abordajes)) {
    // El backend ya devuelve `abordajes`; este cálculo es el respaldo para
    // versiones anteriores de la API. Cuenta cambios de línea con PIE en medio.
    let anterior = null;
    abordajes = 0;
    tramos.forEach((t) => {
      if (t.modo !== "AUTOBUS") { anterior = null; return; }
      if (t.linea_id !== anterior) abordajes += 1;
      anterior = t.linea_id;
    });
  }
  const destino = estado.destinoLugar
    ? estado.destinoLugar.nombre : nombreBase(estado.destino);
  // Un total 0/null con abordajes > 0 es dato incompleto, no viaje gratis:
  // la tarifa legal se calcula con la fuente central (config.js).
  const totalBsCalculado = Number(datos.tarifa_total_bolivares);
  const totalUsdCalculado = Number(datos.tarifa_total_usd);
  const totalBs = Number.isFinite(totalBsCalculado) && totalBsCalculado > 0
    ? totalBsCalculado : abordajes * PASAJE_BS;
  const totalUsd = Number.isFinite(totalUsdCalculado) && totalUsdCalculado > 0
    ? totalUsdCalculado : totalBs / TARIFAS.tasaBsPorUsd;
  return {
    origen: estado.origenPunto
      ? estado.origenPunto.nombre : nombreBase(estado.origen),
    destino,
    abordajes,
    totalBs,
    totalUsd,
  };
}

function escapar(texto) {
  return String(texto ?? "").replace(/[&<>"]/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
}

function nombreBase(nodo) {
  if (!nodo) return "";
  const bruto = String(nodo.nombre || "").trim();
  // "Centro (Plaza Bolívar) (esquina 1)" -> "Centro (Plaza Bolívar), esq. 1"
  // (sin el número, tres esquinas del mismo sector se ven idénticas).
  const esquina = bruto.match(/^(.*?)\s*\(esquina\s*(\d+)\)\s*$/i);
  if (esquina) return `${esquina[1]}, esq. ${esquina[2]}`;
  return bruto.replace(/\s*\(parada\)\s*$/i, "").trim();
}

/** Los nombres sintéticos del grafo ("conexión peatonal") no son una vía real
 *  para el usuario: los descartamos y dejamos que se hable de calles del sector. */
function nombreViaLegible(via) {
  const texto = String(via || "").trim();
  if (!texto) return "";
  if (/^(conexión|conexion)\s+peatonal(?:-\d+)?$/i.test(texto)) return "";
  if (/^(calles locales|sin nombre|unspecified|road|path|footway|service)$/i.test(texto)) return "";
  return texto;
}

function tipoInfo(tipo) {
  return TIPOS_NODO[tipo] || { icono: "📍", etiqueta: tipo || "Punto", filtro: "otra" };
}

function iconoLugar(tipo) {
  return ICONOS_LUGAR[tipo] || "🏛️";
}

function nombreNodo(id) {
  const n = estado.nodos.find((x) => x.id === id);
  return n ? nombreBase(n) : `Parada ${id}`;
}

function lineaInfo(id) {
  return estado.lineas.find((l) => l.id === id)
    || (estado.lineasPorNodo.get(id) || new Map()).values().next().value
    || null;
}

function lineasDeNodo(id) {
  const mapa = estado.lineasPorNodo.get(id);
  return mapa ? [...mapa.values()].sort((a, b) => a.nombre.localeCompare(b.nombre)) : [];
}

/** Actualiza el estado visible del backend y deja constancia en el registro.
 *  El chip solo aparece cuando hay un fallo: en condiciones normales el mapa
 *  no se llena de indicadores; el éxito queda documentado en los logs. */
function registrarBackend(ok, datos = {}) {
  const b = estado.backend;
  const ahora = new Date().toISOString();
  if (ok) {
    b.conectado = true;
    b.ultimoOk = ahora;
    b.ultimoError = null;
    if (datos.requestId) b.requestId = datos.requestId;
  } else {
    b.conectado = false;
    b.ultimoError = ahora;
  }
  const chip = $("chip-backend");
  if (chip) {
    chip.classList.toggle("oculto", b.conectado !== false);
    chip.textContent = b.conectado === false
      ? "🔌 Backend sin conexión"
      : "🟢 Backend conectado";
  }
  logAccion(ok ? "backend.conectado" : "backend.desconectado", {
    uri: datos.uri || null,
    estado_http: datos.status || null,
    id_peticion: datos.requestId || b.requestId || null,
    mensaje: datos.mensaje || null,
  }, ok ? undefined : "error");
}

function pedirJson(uri, opciones) {
  opciones = opciones || {};
  const cabeceras = Object.assign({}, opciones.headers || {});
  const tokenSesion = sessionStorage.getItem("trazograph_sesion_v1");
  if (tokenSesion) cabeceras["Authorization"] = "Bearer " + tokenSesion;
  const opcionesConSesion = Object.assign({}, opciones, { headers: cabeceras });

  const timeoutMs = Number(opciones.timeoutMs || 20000);
  const externo = opcionesConSesion.signal;
  const controlador = typeof AbortController !== "undefined" ? new AbortController() : null;
  let timer = null;
  let abortarPorTimeout = false;
  const onAbort = () => { if (controlador) controlador.abort(); };
  if (externo && controlador) {
    if (externo.aborted) controlador.abort();
    else externo.addEventListener("abort", onAbort, { once: true });
  }
  if (controlador && timeoutMs > 0) {
    timer = setTimeout(() => { abortarPorTimeout = true; controlador.abort(); }, timeoutMs);
  }
  if (controlador) opcionesConSesion.signal = controlador.signal;

  return fetch(API + uri, opcionesConSesion).then(async (respuesta) => {
    const id = respuesta.headers.get("X-Request-ID");
    if (!respuesta.ok) {
      let detalle = `${respuesta.status} ${respuesta.statusText}`;
      try { detalle = (await respuesta.json()).detail || detalle; } catch (_) {}
      const error = new Error(id ? `${detalle} [id: ${id}]` : detalle);
      error.requestId = id || null;
      error.status = respuesta.status;
      registrarBackend(false, { uri, status: respuesta.status, requestId: id, mensaje: detalle });
      throw error;
    }
    registrarBackend(true, { uri, requestId: id });
    return respuesta.status === 204 ? null : respuesta.json();
  }).catch((error) => {
    if (abortarPorTimeout) {
      const e = new Error("El servidor tardó en responder. Puede estar despertando; intenta de nuevo.");
      e.timeout = true;
      e.cause = error;
      registrarBackend(false, { uri, mensaje: e.message });
      throw e;
    }
    // Los errores HTTP ya se registraron arriba; aquí solo los de red/abort.
    if (!error || !error.status) {
      const msg = (error && error.name === "AbortError")
        ? "Solicitud cancelada."
        : (error && /Failed to fetch|NetworkError|Load failed/i.test(error.message)
          ? "No se pudo conectar con el servidor."
          : (error && error.message) || "Error de red.");
      registrarBackend(false, { uri, mensaje: msg });
      if (error && !error.status) error.message = msg;
    }
    throw error;
  }).finally(() => {
    if (timer) clearTimeout(timer);
    if (externo) externo.removeEventListener("abort", onAbort);
  });
}

// -------------------------------------------------- enrutamiento vial (OSRM)
function claveGeometria(coords, perfil) {
  return perfil + "|" + coords
    .map((c) => `${Number(c[0]).toFixed(5)},${Number(c[1]).toFixed(5)}`)
    .join(";");
}

/**
 * Geometría real sobre calles. `coords` llega en [lat, lon] (formato Leaflet);
 * OSRM espera [lon, lat] y devuelve GeoJSON [lon, lat], así que convertimos en
 * ambos sentidos. Los nombres de vía salen de `steps[].name`.
 * Devuelve { coords, vias } o null; NUNCA lanza: degrada a la recta del backend.
 */
async function rutaVial(coords, perfil) {
  const puntos = (coords || []).filter(
    (c) => Array.isArray(c) && Number.isFinite(c[0]) && Number.isFinite(c[1])
  );
  if (puntos.length < 2) return null;

  const clave = claveGeometria(puntos, perfil);
  if (GEO_CACHE.has(clave)) return GEO_CACHE.get(clave);
  if (GEO_PENDIENTES.has(clave)) return GEO_PENDIENTES.get(clave);

  const promesa = (async () => {
    let control = null;
    let temporizador = null;
    try {
      control = typeof AbortController !== "undefined" ? new AbortController() : null;
      if (control) temporizador = setTimeout(() => control.abort(), OSRM_TIMEOUT_MS);
      const puntosStr = puntos.map((c) => `${c[1]},${c[0]}`).join(";");
      const base = (perfil === "pie" || perfil === "foot")
        ? OSRM_PIE_BASE
        : `${OSRM_BASE}/${perfil}`;
      const url = `${base}/${puntosStr}?overview=full&geometries=geojson&steps=true`;
      const respuesta = await fetch(url, control ? { signal: control.signal } : undefined);
      if (!respuesta.ok) throw new Error(`OSRM ${respuesta.status}`);
      const datos = await respuesta.json();
      if (datos.code !== "Ok" || !Array.isArray(datos.routes) || !datos.routes.length) return null;
      const ruta = datos.routes[0];
      const crudos = ruta.geometry && ruta.geometry.coordinates;
      if (!Array.isArray(crudos) || crudos.length < 2) return null;

      const vias = [];
      for (const pierna of ruta.legs || []) {
        for (const paso of pierna.steps || []) {
          const nombre = String(paso.name || "").trim();
          if (nombre && !vias.includes(nombre)) vias.push(nombre);
        }
      }
      return {
        coords: crudos.map((c) => [Number(c[1]), Number(c[0])]),
        vias,
      };
    } catch (_) {
      return null;
    } finally {
      if (temporizador) clearTimeout(temporizador);
    }
  })();

  GEO_PENDIENTES.set(clave, promesa);
  const resultado = await promesa;
  GEO_PENDIENTES.delete(clave);
  GEO_CACHE.set(clave, resultado);
  return resultado;
}

// -------------------------------------------------- enrutamiento peatonal
// Un enrutador vial (incluso con perfil "foot" de OSRM) snaptea al distribuidor
// más cercano: para una parada a 170 m devuelve 1,6 km por Circunvalación 1.
// Por eso toda caminata se valida contra la distancia en línea recta y, si el
// rodeo es absurdo, se sustituye por una conexión local corta y snappeada.
const VIAS_VEHICULARES = /distribuidor|elevado|puente|rampa|autopista|acceso|circunvalaci[oó]n/i;

function esRutaPeatonalValida(distancia, recta, vias = []) {
  if (!Number.isFinite(distancia) || distancia <= 0) return false;
  // Ninguna caminata corta puede convertirse en kilómetros: 300 m de tope
  // absoluto y, para trayectos más largos, como máximo 1,6× la recta.
  if (distancia > Math.max(300, recta * 1.6)) return false;
  // Si además mete distribuidores/puentes, exigimos que sea casi directa.
  if (VIAS_VEHICULARES.test((vias || []).join(" ")) && distancia > recta * 1.25) {
    return false;
  }
  return true;
}

function puntoEnSegmento(punto, a, b) {
  if (!Array.isArray(punto) || !Array.isArray(a) || !Array.isArray(b)) return null;
  const ax = a[1], ay = a[0], bx = b[1], by = b[0];
  const dx = bx - ax, dy = by - ay;
  const norma = dx * dx + dy * dy;
  if (!norma) {
    return {
      punto: a, t: 0,
      distancia: distanciaMetros(punto[0], punto[1], a[0], a[1]),
    };
  }
  const t = Math.max(0, Math.min(1,
    ((punto[1] - ax) * dx + (punto[0] - ay) * dy) / norma
  ));
  const candidato = [ay + t * dy, ax + t * dx];
  return {
    punto: candidato, t,
    distancia: distanciaMetros(punto[0], punto[1], candidato[0], candidato[1]),
  };
}

/** Quita vértices repetidos y segmentos casi nulos. Los empalmes sintéticos
 *  del grafo y las geometrías de respaldo pueden dejar colas de un solo vértice
 *  que en el mapa se ven como ramales colgando de la ruta. */
function limpiarPolilinea(coords, toleranciaMetros = 0.6) {
  if (!Array.isArray(coords)) return [];
  const salida = [];
  for (const c of coords) {
    if (!Array.isArray(c) || !Number.isFinite(c[0]) || !Number.isFinite(c[1])) continue;
    const ultimo = salida[salida.length - 1];
    if (ultimo && distanciaMetros(ultimo[0], ultimo[1], c[0], c[1]) <= toleranciaMetros) continue;
    salida.push([c[0], c[1]]);
  }
  while (salida.length > 2 &&
         distanciaMetros(salida[0][0], salida[0][1], salida[1][0], salida[1][1]) < 2) salida.shift();
  while (salida.length > 2 &&
         distanciaMetros(
           salida[salida.length - 1][0], salida[salida.length - 1][1],
           salida[salida.length - 2][0], salida[salida.length - 2][1]
         ) < 2) salida.pop();
  return salida;
}

// ------------------------------------------- grafo peatonal real desde OSM
// La red del solver es esquemática (LINESTRING de 2 vértices): dibujarla a pie
// produce diagonales por encima de las cuadras. Descargamos las vías reales de
// OpenStreetMap en una caja pequeña around del tramo y resolvemos Dijkstra con
// costes peatonales: calles locales y escaleras baratas, avenidas caras,
// distribuidores/rampas prohibidos.
// A pie preferimos calles locales, pero una avenida con acera NO es un
// distribuidor: penalizarla 3,5× obligaba a dar rodeos de 2,5 km para cruzar
// 450 m. Los corredores vehiculares se penalizan por NOMBRE (no por clase),
// para no confundir "Avenida Don Manuel Belloso" con "Distribuidor Sabaneta".
const FACTORES_VIA_PIE = {
  footway: 1, path: 1, pedestrian: 1, living_street: 1.05,
  steps: 1.25, residential: 1.05, service: 1.1, unclassified: 1.05,
  track: 1.3, tertiary: 1.1, tertiary_link: 1.1,
  secondary: 1.2, secondary_link: 1.2, primary: 1.4, primary_link: 1.4,
};
// En bus buscamos avenidas y evitamos calles residenciales, pero jamás un
// distribuidor/elevado: era la causa del gancho antes de El Guayabal.
const FACTORES_VIA_BUS = {
  primary: 1, primary_link: 1.2, secondary: 1.2, secondary_link: 1.4,
  tertiary: 1.8, tertiary_link: 1.8, unclassified: 2.5, residential: 3,
  living_street: 4, service: 4, track: 7,
  footway: 8, path: 8, pedestrian: 8, steps: 10,
};
const VIAS_VEHICULARES_OSM = /^(motorway|trunk)(_link)?$/;
const VIAS_VEHICULARES_NOMBRE = /distribuidor|elevado|puente|rampa|autopista|acceso|circunvalaci[oó]n/i;

/** OSM guarda cada calle como un way distinto. En cruces y pasos peatonales
 *  dos ways pueden tocarse sin compartir nodo: sin esta unión el grafo queda
 *  partido en cientos de islas y el único "atajo" pasa por un distribuidor.
 *  Unimos nodos a menos de 25 m (una acera/ancho de calle), nunca distancias
 *  de cuadra, para no dibujar diagonales falsas. */
function conectarNodosCercanos(nodos, aristas, maxMetros = 25, factor = 1.1) {
  const paso = 0.0003; // ~33 m: cualquier par a <=25 m cae en celdas vecinas
  const celdas = new Map();
  const clave = (lat, lon) => `${Math.floor(lat / paso)}|${Math.floor(lon / paso)}`;
  for (const [id, p] of nodos) {
    const k = clave(p[0], p[1]);
    if (!celdas.has(k)) celdas.set(k, []);
    celdas.get(k).push([id, p]);
  }
  const vistos = new Set();
  for (const [k, lista] of celdas) {
    const [fy, fx] = k.split("|").map(Number);
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const otra = celdas.get(`${fy + dy}|${fx + dx}`);
        if (!otra) continue;
        for (const [i, a] of lista) {
          for (const [j, b] of otra) {
            if (i >= j) continue;
            const par = `${i}|${j}`;
            if (vistos.has(par)) continue;
            vistos.add(par);
            const distancia = distanciaMetros(a[0], a[1], b[0], b[1]);
            if (distancia > 0.5 && distancia <= maxMetros) {
              aristas.push({
                a: i, b: j, longitud: distancia, factor,
                nombre: "conexión peatonal", conexion: true,
              });
            }
          }
        }
      }
    }
  }
  return aristas;
}

function construirGrafoOSM(textoXml, perfil = "pie") {
  let documento;
  try { documento = new DOMParser().parseFromString(textoXml, "text/xml"); } catch (_) { return null; }
  if (!documento || documento.getElementsByTagName("parsererror").length) return null;

  const factores = perfil === "bus" ? FACTORES_VIA_BUS : FACTORES_VIA_PIE;
  const penalizacion = perfil === "bus" ? 60 : 20;
  const nodos = new Map();
  for (const n of documento.getElementsByTagName("node")) {
    const lat = Number(n.getAttribute("lat"));
    const lon = Number(n.getAttribute("lon"));
    const id = n.getAttribute("id");
    if (id && Number.isFinite(lat) && Number.isFinite(lon)) nodos.set(id, [lat, lon]);
  }

  const aristas = [];
  for (const w of documento.getElementsByTagName("way")) {
    const etiquetas = {};
    for (const t of w.getElementsByTagName("tag")) {
      etiquetas[t.getAttribute("k")] = t.getAttribute("v");
    }
    const tipo = etiquetas.highway;
    if (!tipo || VIAS_VEHICULARES_OSM.test(tipo)) continue;
    if (etiquetas.foot === "no" || etiquetas.access === "no") continue;
    const corredor = VIAS_VEHICULARES_NOMBRE.test(etiquetas.name || "");
    const factor = corredor ? penalizacion : factores[tipo];
    if (!factor) continue;

    const refs = [];
    for (const nd of w.getElementsByTagName("nd")) {
      const id = nd.getAttribute("ref");
      if (nodos.has(id)) refs.push(id);
    }
    for (let i = 1; i < refs.length; i++) {
      const a = nodos.get(refs[i - 1]);
      const b = nodos.get(refs[i]);
      const longitud = distanciaMetros(a[0], a[1], b[0], b[1]);
      if (longitud > 0.5) {
        aristas.push({
          a: refs[i - 1], b: refs[i], longitud, factor,
          nombre: etiquetas.name || "",
        });
      }
    }
  }
  // A pie las conexiones sintéticas cuestan más que una calle real: si son
  // casi gratis, Dijkstra las encadena y dibuja "dientes" que parecen lazos.
  // En bus se mantiene el valor bajo para no partir la red de avenidas.
  conectarNodosCercanos(nodos, aristas, 25, perfil === "pie" ? 3 : 1.1);
  return aristas.length ? { nodos, aristas } : null;
}

function construirGrafoPeatonal(textoXml) {
  return construirGrafoOSM(textoXml, "pie");
}

function claveCajaPeatonal(a, b) {
  const lat = (a[0] + b[0]) / 2;
  const lon = (a[1] + b[1]) / 2;
  // Antes 800/1300 m dejaban el grafo partido en Sabaneta: la única unión
  // entre islas estaba en un distribuidor. Más caja + unión de nodos cercanos
  // permite usar calles reales sin dibujar diagonales.
  // Más relleno que en el bus: el snapping peatonal se amplía hasta 500 m
  // cuando la parada cae lejos de una vía y la red debe seguir cubriendo el punto.
  const radio = Math.min(2200, Math.max(1200, distanciaMetros(a[0], a[1], b[0], b[1]) / 2 + 650));
  const dLat = radio / 111320;
  const dLon = radio / (111320 * Math.max(0.25, Math.cos((lat * Math.PI) / 180)));
  return [lon - dLon, lat - dLat, lon + dLon, lat + dLat]
    .map((v) => v.toFixed(4)).join(",");
}

async function cargarGrafoPeatonal(a, b) {
  const bbox = claveCajaPeatonal(a, b);
  const clave = "pie|" + bbox;
  if (RED_PIE_CACHE.has(clave)) return RED_PIE_CACHE.get(clave);
  if (RED_PIE_PENDIENTES.has(clave)) return RED_PIE_PENDIENTES.get(clave);

  const promesa = (async () => {
    let control = null, temporizador = null;
    try {
      control = typeof AbortController !== "undefined" ? new AbortController() : null;
      if (control) temporizador = setTimeout(() => control.abort(), OSM_TIMEOUT_MS);
      const respuesta = await fetch(OSM_MAPA_BASE + bbox, control ? { signal: control.signal } : undefined);
      if (!respuesta.ok) return null;
      return construirGrafoOSM(await respuesta.text(), "pie");
    } catch (_) {
      return null;
    } finally {
      if (temporizador) clearTimeout(temporizador);
    }
  })();

  RED_PIE_PENDIENTES.set(clave, promesa);
  const grafo = await promesa;
  RED_PIE_PENDIENTES.delete(clave);
  RED_PIE_CACHE.set(clave, grafo);
  // La red de una zona no cambia en una sesión: limitamos la memoria.
  if (RED_PIE_CACHE.size > 12) RED_PIE_CACHE.delete(RED_PIE_CACHE.keys().next().value);
  return grafo;
}

/** Caja que cubre TODO el tramo de bus (las rutas pueden medir varios km),
 *  con relleno para que el snapping inicial/final caiga sobre calles reales. */
function claveCajaBus(a, b) {
  const relleno = 0.005;
  return [
    Math.min(a[1], b[1]) - relleno,
    Math.min(a[0], b[0]) - relleno,
    Math.max(a[1], b[1]) + relleno,
    Math.max(a[0], b[0]) + relleno,
  ].map((v) => v.toFixed(4)).join(",");
}

async function cargarGrafoBus(a, b) {
  const bbox = claveCajaBus(a, b);
  const clave = "bus|" + bbox;
  if (RED_BUS_CACHE.has(clave)) return RED_BUS_CACHE.get(clave);
  if (RED_BUS_PENDIENTES.has(clave)) return RED_BUS_PENDIENTES.get(clave);

  const promesa = (async () => {
    let control = null, temporizador = null;
    try {
      control = typeof AbortController !== "undefined" ? new AbortController() : null;
      if (control) temporizador = setTimeout(() => control.abort(), OSM_TIMEOUT_MS);
      const respuesta = await fetch(OSM_MAPA_BASE + bbox, control ? { signal: control.signal } : undefined);
      if (!respuesta.ok) return null;
      return construirGrafoOSM(await respuesta.text(), "bus");
    } catch (_) {
      return null;
    } finally {
      if (temporizador) clearTimeout(temporizador);
    }
  })();

  RED_BUS_PENDIENTES.set(clave, promesa);
  const grafo = await promesa;
  RED_BUS_PENDIENTES.delete(clave);
  RED_BUS_CACHE.set(clave, grafo);
  if (RED_BUS_CACHE.size > 8) RED_BUS_CACHE.delete(RED_BUS_CACHE.keys().next().value);
  return grafo;
}

function snapEnGrafo(grafo, punto, maxMetros = 180) {
  let mejor = null;
  for (const arista of grafo.aristas) {
    const a = grafo.nodos.get(arista.a);
    const b = grafo.nodos.get(arista.b);
    if (!a || !b) continue;
    const candidato = puntoEnSegmento(punto, a, b);
    if (!candidato) continue;
    // Penalizar vías grandes también al hacer snap evita que el trazo "salte"
    // hacia un distribuidor cuando hay una calle local más cercana al usuario.
    const score = candidato.distancia * (arista.factor <= 1.5 ? 1 : arista.factor);
    if (!mejor || score < mejor.score) mejor = { ...candidato, arista, score };
  }
  return mejor && mejor.distancia <= maxMetros ? mejor : null;
}

function heapPush(heap, item) {
  heap.push(item);
  let i = heap.length - 1;
  while (i > 0) {
    const p = (i - 1) >> 1;
    if (heap[p][0] <= heap[i][0]) break;
    [heap[p], heap[i]] = [heap[i], heap[p]];
    i = p;
  }
}

function heapPop(heap) {
  const primero = heap[0];
  const ultimo = heap.pop();
  if (heap.length) {
    heap[0] = ultimo;
    let i = 0;
    for (;;) {
      const l = 2 * i + 1, r = l + 1;
      let m = i;
      if (l < heap.length && heap[l][0] < heap[m][0]) m = l;
      if (r < heap.length && heap[r][0] < heap[m][0]) m = r;
      if (m === i) break;
      [heap[m], heap[i]] = [heap[i], heap[m]];
      i = m;
    }
  }
  return primero;
}

function caminoMinimoEnGrafo(grafo, inicio, fin, radioSnap = 180, penalizarGiros = false) {
  const snapInicio = snapEnGrafo(grafo, inicio, radioSnap);
  const snapFin = snapEnGrafo(grafo, fin, radioSnap);
  if (!snapInicio || !snapFin) return null;

  const nodos = new Map(grafo.nodos);
  const aristas = grafo.aristas.map((e) => ({ ...e }));
  const idInicio = "__origen";
  const idFin = "__destino";
  nodos.set(idInicio, snapInicio.punto);
  nodos.set(idFin, snapFin.punto);
  const conectar = (snap, id) => {
    const longitud = snap.arista.longitud || 1;
    const t = Number.isFinite(snap.t) ? snap.t : 0.5;
    // Cada extremo se alcanza recorriendo SOLO la fracción real de la vía
    // (t · longitud y (1-t) · longitud). Medir la recta al vértice hacía que
    // Dijkstra eligiera el extremo lejano y dibujara una cola sobre la calle.
    for (const [extremo, fraccion] of [[snap.arista.a, t], [snap.arista.b, 1 - t]]) {
      if (!nodos.has(extremo)) continue;
      aristas.push({
        a: id, b: extremo,
        longitud: Math.max(0.5, fraccion * longitud),
        factor: snap.arista.factor,
        nombre: snap.arista.nombre,
        sintetica: true,
      });
    }
  };
  conectar(snapInicio, idInicio);
  conectar(snapFin, idFin);

  // ---------------------------------------------------------------------
  // Caminata: Dijkstra con estado de rumbo. Un Dijkstra por nodos permite
  // "dientes de sierra" (girar 90-120°, avanzar una cuadra y volver), que en
  // el mapa se ven como un lazo antes de la avenida. Aquí el estado es
  // (nodo, sector de llegada) y cada cambio brusco de dirección cuesta metros
  // virtuales: seguir recto por la misma calle siempre sale más barato.
  // ---------------------------------------------------------------------
  if (penalizarGiros) {
    const SECTORES = 8; // 45° por sector
    const sectorDe = (dx, dy) =>
      ((Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) + SECTORES) % SECTORES);
    const costeGiro = (llegada, salida) => {
      if (llegada < 0 || salida < 0) return 0;
      const d = Math.abs(llegada - salida);
      const vuelta = Math.min(d, SECTORES - d);
      if (vuelta >= 4) return 240; // dar media vuelta
      if (vuelta === 3) return 85; // giro muy cerrado (~135°)
      if (vuelta === 2) return 22; // giro de 90°
      return 0;
    };
    const salidas = new Map();
    aristas.forEach((e) => {
      const A = nodos.get(e.a), B = nodos.get(e.b);
      if (!A || !B) return;
      if (!salidas.has(e.a)) salidas.set(e.a, []);
      if (!salidas.has(e.b)) salidas.set(e.b, []);
      salidas.get(e.a).push({
        id: e.b,
        sector: sectorDe(B[1] - A[1], B[0] - A[0]),
        coste: e.longitud * e.factor,
        nombre: e.nombre,
      });
      salidas.get(e.b).push({
        id: e.a,
        sector: sectorDe(A[1] - B[1], A[0] - B[0]),
        coste: e.longitud * e.factor,
        nombre: e.nombre,
      });
    });
    const claveEstado = (nodo, sector) => nodo + "|" + sector;
    const mejor = new Map([[claveEstado(idInicio, -1), 0]]);
    const previo = new Map();
    const mont = [[0, idInicio, -1, null, ""]];
    let claveFin = null;
    while (mont.length) {
      const [coste, actual, llegada, claveAnterior, nombre] = heapPop(mont);
      const clave = claveEstado(actual, llegada);
      if (coste !== mejor.get(clave)) continue;
      if (actual === idFin) { claveFin = clave; break; }
      for (const salida of salidas.get(actual) || []) {
        const nuevo = coste + salida.coste + costeGiro(llegada, salida.sector);
        const nuevaClave = claveEstado(salida.id, salida.sector);
        if (nuevo < (mejor.get(nuevaClave) ?? Infinity)) {
          mejor.set(nuevaClave, nuevo);
          previo.set(nuevaClave, { clave, nombre: salida.nombre });
          heapPush(mont, [nuevo, salida.id, salida.sector, clave, salida.nombre]);
        }
      }
    }
    if (!claveFin) return null;

    const camino = [];
    for (let k = claveFin; k;) {
      const p = previo.get(k);
      camino.push({ nodo: String(k).split("|")[0], nombre: p ? p.nombre : "" });
      if (!p) break;
      k = p.clave;
    }
    camino.reverse();
    const coordsConGiro = snapInicio.distancia <= 30 ? [inicio] : [];
    for (const paso of camino) {
      const xy = nodos.get(paso.nodo);
      if (!xy) continue;
      const ultimo = coordsConGiro[coordsConGiro.length - 1];
      if (!ultimo || ultimo[0] !== xy[0] || ultimo[1] !== xy[1]) coordsConGiro.push(xy);
    }
    // Solo dibujamos el empalme desde la coordenada exacta cuando mide unos
    // metros. Con snaps amplios (340/500 m) esa recta era el ramal que se veía
    // en el mapa; en ese caso arrancamos directamente en la calle real.
    if (snapFin.distancia <= 30) coordsConGiro.push(fin);
    const polilineaGiro = limpiarPolilinea(coordsConGiro);
    if (polilineaGiro.length < 2) return null;
    const viasGiro = [];
    for (const paso of camino) {
      if (paso.nombre && !viasGiro.includes(paso.nombre)) viasGiro.push(paso.nombre);
    }
    const distanciaGiro = distanciaPolilinea(polilineaGiro);
    return {
      coords: polilineaGiro,
      vias: viasGiro.length ? viasGiro : ["calles locales"],
      distanciaMetros: distanciaGiro,
      tiempoMin: Math.max(1, distanciaGiro / VELOCIDAD_CAMINATA),
      fuente: "red",
    };
  }

  const adj = new Map();
  for (const e of aristas) {
    const coste = e.longitud * e.factor;
    if (!adj.has(e.a)) adj.set(e.a, []);
    if (!adj.has(e.b)) adj.set(e.b, []);
    adj.get(e.a).push({ id: e.b, coste, nombre: e.nombre });
    adj.get(e.b).push({ id: e.a, coste, nombre: e.nombre });
  }

  const dist = new Map([[idInicio, 0]]);
  const previo = new Map();
  const nombrePrevio = new Map();
  const heap = [[0, idInicio]];
  while (heap.length) {
    const [costo, actual] = heapPop(heap);
    if (costo !== dist.get(actual)) continue;
    if (actual === idFin) break;
    for (const vecino of adj.get(actual) || []) {
      const nuevo = costo + vecino.coste;
      if (nuevo < (dist.get(vecino.id) ?? Infinity)) {
        dist.set(vecino.id, nuevo);
        previo.set(vecino.id, actual);
        nombrePrevio.set(vecino.id, vecino.nombre);
        heapPush(heap, [nuevo, vecino.id]);
      }
    }
  }
  if (!dist.has(idFin)) return null;

  const ids = [];
  for (let actual = idFin; actual != null; actual = previo.get(actual)) {
    ids.push(actual);
    if (actual === idInicio) break;
  }
  ids.reverse();
  const coords = snapInicio.distancia <= 30 ? [inicio] : [];
  for (const id of ids) {
    const xy = nodos.get(id);
    if (!xy) continue;
    const ultimo = coords[coords.length - 1];
    if (!ultimo || ultimo[0] !== xy[0] || ultimo[1] !== xy[1]) coords.push(xy);
  }
  if (snapFin.distancia <= 30) coords.push(fin);
  const polilinea = limpiarPolilinea(coords);
  if (polilinea.length < 2) return null;

  const vias = [];
  for (const id of ids.slice(1)) {
    const nombre = nombrePrevio.get(id);
    if (nombre && !vias.includes(nombre)) vias.push(nombre);
  }
  const distancia = distanciaPolilinea(polilinea);
  return {
    coords: polilinea,
    vias: vias.length ? vias : ["calles locales"],
    distanciaMetros: distancia,
    tiempoMin: Math.max(1, distancia / VELOCIDAD_CAMINATA),
    fuente: "red",
  };
}

async function caminoPeatonalRed(a, b) {
  try {
    const grafo = await cargarGrafoPeatonal(a, b);
    if (!grafo) return null;
    const recta = distanciaMetros(a[0], a[1], b[0], b[1]);
    // Snapping progresivo: en Maracaibo muchas paradas caen a 200-400 m de la
    // vía nombrada por el solver. Probamos radios cada vez más amplios, siempre
    // sobre aristas reales de OSM, con un tope de rodeo para no inventar saltos.
    const intentos = [
      { radio: 130, tope: 3 },
      { radio: 220, tope: 3.2 },
      { radio: 340, tope: 3.5 },
      { radio: 500, tope: 3.8 },
    ];
    for (let i = 0; i < intentos.length; i++) {
      const { radio, tope } = intentos[i];
      const ruta = caminoMinimoEnGrafo(grafo, a, b, radio, true);
      if (!ruta) continue;
      if (ruta.distanciaMetros > Math.max(3000, recta * tope)) continue;
      if (VIAS_VEHICULARES_NOMBRE.test(ruta.vias.join(" "))) continue;
      if (i > 0) {
        logAccion("peatonal.snap_amplio", {
          radio_metros: radio,
          distancia_metros: Math.round(ruta.distanciaMetros),
        });
      }
      return ruta;
    }
    return null;
  } catch (_) {
    return null;
  }
}

/** Geometría de bus sobre las calles reales de OSM: favorece avenidas, une
 *  cruces y penaliza fuertemente distribuidores/elevados. Sustituye al trazo
 *  de OSRM cuando este hace giros de vuelta o pasa por autopistas. */
async function rutaBusRed(a, b) {
  try {
    const grafo = await cargarGrafoBus(a, b);
    if (!grafo) return null;
    const ruta = caminoMinimoEnGrafo(grafo, a, b, 180);
    if (!ruta) return null;
    const recta = distanciaMetros(a[0], a[1], b[0], b[1]);
    if (ruta.distanciaMetros > Math.max(3000, recta * 2.8)) return null;
    if (VIAS_VEHICULARES_NOMBRE.test(ruta.vias.join(" "))) return null;
    return { ...ruta, fuente: "red-bus" };
  } catch (_) {
    return null;
  }
}

/**
 * Solo se considera dibujable una caminata con geometría calle por calle.
 * Una polilínea de 2 puntos es la recta del solver (o un fallback), nunca
 * una ruta real: se marca como "sin geometría" y el llamador la omite.
 */
function esGeometriaReal(geo) {
  return Boolean(
    geo && !geo.sinGeometria &&
    Array.isArray(geo.coords) && geo.coords.length >= 3
  );
}

/** Recorta una polilínea ya verificada a los extremos pedidos. Se usa como
 *  respaldo cuando la red peatonal y el servicio fallan: la geometría de bus
 *  enriquecida son calles reales, nunca la diagonal del solver. */
function recortarGeometria(coords, inicio, fin) {
  const puntos = (coords || []).filter(
    (c) => Array.isArray(c) && Number.isFinite(c[0]) && Number.isFinite(c[1])
  );
  if (puntos.length < 2) return [];
  let iInicio = 0, iFin = puntos.length - 1;
  let mejorInicio = Infinity, mejorFin = Infinity;
  puntos.forEach((c, i) => {
    const di = distanciaMetros(inicio[0], inicio[1], c[0], c[1]);
    const df = distanciaMetros(fin[0], fin[1], c[0], c[1]);
    if (di < mejorInicio) { mejorInicio = di; iInicio = i; }
    if (df < mejorFin) { mejorFin = df; iFin = i; }
  });
  // Si la geometría de respaldo viene en sentido inverso hay que recorrer el
  // trozo al revés. Intercambiar los índices dibujaba un lazo de ida y vuelta
  // (la "cola" que aparecía colgando de la línea azul).
  const trozo = iInicio > iFin
    ? puntos.slice(iFin, iInicio + 1).reverse()
    : puntos.slice(iInicio, iFin + 1);
  const recorte = [inicio, ...trozo, fin];
  const salida = [];
  for (const c of recorte) {
    const ultimo = salida[salida.length - 1];
    if (!ultimo || ultimo[0] !== c[0] || ultimo[1] !== c[1]) salida.push(c);
  }
  return limpiarPolilinea(salida);
}

/**
 * Devuelve { coords, vias, distanciaMetros, tiempoMin, fuente } para cualquier
 * tramo a pie. NUNCA lanza y NUNCA devuelve una recta de 2 puntos: primero usa
 * la red real de calles de OSM, luego el servicio peatonal validado y, como
 * último respaldo, una geometría calle por calle ya verificada (`opciones.respaldo`).
 * Solo si no existe ninguna de esas fuentes devuelve `sinGeometria: true`.
 */
async function rutaPeatonal(coords, opciones = {}) {
  const puntos = (coords || []).filter(
    (c) => Array.isArray(c) && Number.isFinite(c[0]) && Number.isFinite(c[1])
  );
  if (puntos.length < 2) return null;
  const a = puntos[0], b = puntos[puntos.length - 1];
  const recta = distanciaMetros(a[0], a[1], b[0], b[1]);
  const sinGeometria = (fuente) => ({
    coords: [], vias: [], distanciaMetros: recta,
    tiempoMin: Math.max(1, recta / VELOCIDAD_CAMINATA),
    fuente, sinGeometria: true,
  });
  if (recta < 25) return sinGeometria("corta");

  // 1) Camino mínimo sobre las calles/pasos reales de OpenStreetMap.
  const enRed = await caminoPeatonalRed(a, b);
  if (esGeometriaReal(enRed)) {
    return { ...enRed, vias: (enRed.vias || []).map(nombreViaLegible) };
  }

  // 2) Servicio peatonal, solo si no genera un rodeo absurdo.
  const geo = await rutaVial([a, b], "pie");
  const distanciaServicio = geo ? distanciaPolilinea(geo.coords) : 0;
  if (geo && esGeometriaReal(geo) &&
      esRutaPeatonalValida(distanciaServicio, recta, geo.vias)) {
    return {
      coords: geo.coords,
      vias: geo.vias.map(nombreViaLegible),
      distanciaMetros: distanciaServicio,
      tiempoMin: Math.max(1, distanciaServicio / VELOCIDAD_CAMINATA),
      fuente: "servicio",
    };
  }

  // 3) Respaldo automático: reutilizamos la geometría calle por calle que ya
  //    tenemos de la ruta de bus (o del tramo en navegación). Es una calle real
  //    verificada, así que sigue sin dibujarse ninguna diagonal de 2 puntos.
  const respaldo = opciones.respaldo;
  if (respaldo && esGeometriaReal({ coords: respaldo.coords })) {
    const coordsRespaldo = recortarGeometria(respaldo.coords, a, b);
    if (esGeometriaReal({ coords: coordsRespaldo })) {
      const distanciaRespaldo = distanciaPolilinea(coordsRespaldo);
      const viasRespaldo = (respaldo.vias || []).map(nombreViaLegible).filter(Boolean);
      logAccion("peatonal.respaldo_geometria", {
        distancia_metros: Math.round(distanciaRespaldo),
        puntos: coordsRespaldo.length,
      });
      return {
        coords: coordsRespaldo,
        vias: viasRespaldo,
        distanciaMetros: distanciaRespaldo,
        tiempoMin: Math.max(1, distanciaRespaldo / VELOCIDAD_CAMINATA),
        fuente: "respaldo-real",
      };
    }
  }

  // 4) Sin ninguna geometría verificada: aviso, nunca una diagonal dibujada.
  return sinGeometria("sin-geometria");
}

/** Coordenadas que pueden dibujarse. Los tramos PIE del backend son
 *  LINESTRING de 2 vértices (esquemáticos): jamás se pintan como caminata. */
function coordsTramoDibujables(tramo) {
  if (!tramo) return [];
  // Tanto a pie como en bus: solo geometría verificada calle por calle. La
  // LINESTRING de 2 puntos del solver es esquemática y atravesaría cuadras.
  if (!esGeometriaReal({ coords: tramo.coordsViales })) return [];
  return limpiarPolilinea(tramo.coordsViales);
}

function coordsTramo(tramo) {
  return Array.isArray(tramo?.coordsViales) && tramo.coordsViales.length >= 2
    ? tramo.coordsViales
    : (Array.isArray(tramo?.coords) ? tramo.coords : []);
}

function viaTramo(tramo) {
  return tramo?.viaPrincipalVial || "";
}

/** Sustituye las rectas del solver por geometría vial, con poco paralelismo
 *  para no abusar del servicio público. Cada fallo se deja como estaba. */
async function enriquecerRutaConCalles(datos) {
  estado.geometriasViales = { activa: false, inicial: null, final: null };
  estado.avisosEnrutamiento = [];
  const avisar = (texto) => {
    if (!estado.avisosEnrutamiento.includes(texto)) estado.avisosEnrutamiento.push(texto);
  };
  const tramos = Array.isArray(datos?.tramos_ruta) ? datos.tramos_ruta : [];
  let cursor = 0;

  async function enriquecerUno(tramo) {
    const coords = coordsTramo(tramo);
    if (coords.length < 2) return false;
    const a = coords[0], b = coords[coords.length - 1];
    // En menos de 25 m la recta es indistinguible de la esquina: no gastamos
    // una petición (y evitamos que OSRM snappee a una vía equivocada).
    if (distanciaMetros(a[0], a[1], b[0], b[1]) < 25) return false;
    if (tramo.modo === "PIE") {
      // Aquí estaba el error: el perfil vial "foot" mandaba al usuario por el
      // Distribuidor Sabaneta / Elevado de Las Delicias aunque la parada estuviera
      // a 170 m. El enrutador peatonal valida el rodeo y usa calles locales.
      const geo = await rutaPeatonal([a, b]);
      if (!geo) return false;
      tramo.distanciaPeatonalMetros = geo.distanciaMetros;
      tramo.tiempoPeatonalMin = geo.tiempoMin;
      if (esGeometriaReal(geo)) {
        tramo.coordsViales = geo.coords;
        tramo.viaPrincipalVial = (geo.vias || []).map(nombreViaLegible).find(Boolean) || "";
        tramo.sinGeometriaPeatonal = false;
        return true;
      }
      // Sin red: conservamos la distancia estimada, pero NO dibujamos nada.
      tramo.sinGeometriaPeatonal = true;
      tramo.viaPrincipalVial = "";
      avisar("No se pudo trazar un tramo a pie por calles reales; se omite su línea en el mapa.");
      return false;
    }
    // 1) Grafo OSM de bus: avenidas reales, sin retornos ni distribuidores.
    // 2) OSRM como respaldo si el grafo tarda o el servidor rechaza la caja.
    const geo = await rutaBusRed(a, b) || await rutaVial([a, b], "driving");
    if (!geo || !esGeometriaReal(geo)) {
      tramo.sinGeometriaVial = true;
      tramo.coordsViales = [];
      tramo.viaPrincipalVial = "";
      avisar("No se pudo trazar un tramo en bus por calles reales; se omite su línea en el mapa.");
      return false;
    }
    tramo.coordsViales = geo.coords;
    tramo.viaPrincipalVial = (geo.vias || []).map(nombreViaLegible).find(Boolean) || "";
    tramo.distanciaVialMetros = distanciaPolilinea(geo.coords);
    tramo.fuenteGeometria = geo.fuente === "red-bus" ? "red-bus" : "servicio";
    return true;
  }

  const trabajadores = Array.from({ length: Math.min(3, tramos.length) }, async () => {
    let exito = false;
    while (cursor < tramos.length) {
      const tramo = tramos[cursor++];
      if (await enriquecerUno(tramo)) exito = true;
    }
    return exito;
  });
  const resultados = await Promise.all(trabajadores);

  if (estado.origenPunto && estado.origen) {
    const desde = [estado.origenPunto.lat, estado.origenPunto.lon];
    const hacia = [estado.origen.lat, estado.origen.lon];
    const separacion = distanciaMetros(desde[0], desde[1], hacia[0], hacia[1]);
    if (separacion >= 25) {
      const geo = await rutaPeatonal([desde, hacia]);
      if (esGeometriaReal(geo)) {
        estado.geometriasViales.inicial = { ...geo, desde, hacia };
      } else {
        avisar("No se pudo trazar la caminata desde tu punto de partida; se omite su línea en el mapa.");
      }
    }
  }

  if (estado.destinoLugar && estado.destino) {
    const desde = [estado.destino.lat, estado.destino.lon];
    const hacia = [estado.destinoLugar.lat, estado.destinoLugar.lon];
    const separacion = distanciaMetros(desde[0], desde[1], hacia[0], hacia[1]);
    if (separacion >= 25) {
      const geo = await rutaPeatonal([desde, hacia]);
      if (esGeometriaReal(geo)) {
        // Guardamos también los extremos: una geometría vieja nunca debe
        // colarse en la tarjeta si el usuario cambió origen/destino.
        estado.geometriasViales.final = { ...geo, desde, hacia };
      } else {
        avisar(
          `No se pudo trazar el acceso por calles hasta ${estado.destinoLugar.nombre}; el destino queda marcado en el mapa.`
        );
      }
    }
  }
  estado.geometriasViales.activa =
    resultados.some(Boolean)
    || Boolean(estado.geometriasViales.inicial)
    || Boolean(estado.geometriasViales.final);
  return estado.geometriasViales.activa;
}

function distanciaMetros(lat1, lon1, lat2, lon2) {
  const R = 6371000;
  const rad = (g) => (g * Math.PI) / 180;
  const dLat = rad(lat2 - lat1);
  const dLon = rad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

function formatearDistancia(metros) {
  const m = Number(metros);
  if (!Number.isFinite(m)) return "—";
  return m < 1000
    ? `${Math.round(m)} m`
    : `${(m / 1000).toFixed(1).replace(".", ",")} km`;
}

// -------------------------------------------------- fuente única de verdad
// Todos los textos (selector, pasos, banner y barra inferior) leen estas
// funciones. Antes convivían distancia_metros (recta), distanciaVialMetros
// (OSRM) y dos velocidades de caminata distintas: de ahí los "24,1 km / 127 min".
function distanciaTramo(tramo) {
  if (!tramo) return 0;
  const preferida = tramo.modo === "PIE"
    ? tramo.distanciaPeatonalMetros
    : tramo.distanciaVialMetros;
  const numero = Number(preferida);
  if (Number.isFinite(numero) && numero > 0) return numero;
  const base = Number(tramo.distancia_metros);
  if (Number.isFinite(base) && base > 0) return base;
  return distanciaPolilinea(coordsTramo(tramo));
}

function tiempoTramo(tramo) {
  if (!tramo) return 0;
  if (tramo.modo === "PIE") return distanciaTramo(tramo) / VELOCIDAD_CAMINATA;
  const base = Number(tramo.tiempo_base_min);
  if (Number.isFinite(base) && base > 0) return base;
  return distanciaTramo(tramo) / VELOCIDAD_BUS;
}

/** Distancia real entre un lugar y su parada de bajada. El campo
 *  `distancia_metros` del catálogo puede ser 0 o corresponder a otra consulta:
 *  aquí siempre se calcula con las coordenadas actuales. */
function distanciaLugarParada(lugar, parada) {
  if (!lugar || !parada) return 0;
  return distanciaMetros(lugar.lat, lugar.lon, parada.lat, parada.lon);
}

/** Regla de acceso a la parada: solo se ofrece caminar distancias razonables. */
function caminataEsRazonable(metros) {
  const m = Number(metros);
  return Number.isFinite(m) && m >= 0 && m <= LIMITE_CAMINATA_PARADA;
}

/** Distancia del punto real del usuario a una parada (Infinity si falta algo). */
function distanciaHastaParada(parada, ref) {
  if (!parada || !ref) return Infinity;
  return distanciaMetros(ref.lat, ref.lon, parada.lat, parada.lon);
}

function paradaEsCaminable(parada, ref) {
  return caminataEsRazonable(distanciaHastaParada(parada, ref));
}

/** Distancia de la alternativa "A pie" de la ruta ya calculada. */
function distanciaPeatonalPropuesta() {
  const tramoPie = estado.rutaPie?.tramos_ruta?.[0];
  if (tramoPie) return distanciaTramo(tramoPie);
  if (!estado.origen || !estado.destino) return Infinity;
  const inicio = estado.origenPunto
    ? [estado.origenPunto.lat, estado.origenPunto.lon]
    : [estado.origen.lat, estado.origen.lon];
  return distanciaMetros(inicio[0], inicio[1], estado.destino.lat, estado.destino.lon);
}

function rutaPieDisponible() {
  return caminataEsRazonable(distanciaPeatonalPropuesta());
}

function avisoDistanciaPie() {
  return `La caminata supera ${formatearDistancia(LIMITE_CAMINATA_PARADA)}: ` +
    "no ofrecemos el modo a pie. Elige otra parada u otro punto de subida.";
}

function distanciaInicialEsActual(geo) {
  const origen = estado.origen;
  const punto = estado.origenPunto;
  if (!geo || !origen || !punto) return false;
  if (geo.desde && (geo.desde[0] !== punto.lat || geo.desde[1] !== punto.lon)) return false;
  if (geo.hacia && (geo.hacia[0] !== origen.lat || geo.hacia[1] !== origen.lon)) return false;
  return true;
}

function distanciaCaminataInicial() {
  const geo = estado.geometriasViales?.inicial;
  if (distanciaInicialEsActual(geo) && esGeometriaReal(geo) &&
      Number.isFinite(geo.distanciaMetros)) {
    return geo.distanciaMetros;
  }
  if (!estado.origen || !estado.origenPunto) return 0;
  return distanciaMetros(
    estado.origenPunto.lat, estado.origenPunto.lon,
    estado.origen.lat, estado.origen.lon
  );
}

function distanciaFinalEsActual(geo) {
  const destino = estado.destino;
  const lugar = estado.destinoLugar;
  if (!geo || !destino || !lugar) return false;
  if (geo.desde && (geo.desde[0] !== destino.lat || geo.desde[1] !== destino.lon)) return false;
  if (geo.hacia && (geo.hacia[0] !== lugar.lat || geo.hacia[1] !== lugar.lon)) return false;
  return true;
}

function distanciaCaminataFinal() {
  const geo = estado.geometriasViales?.final;
  if (distanciaFinalEsActual(geo) && esGeometriaReal(geo) &&
      Number.isFinite(geo.distanciaMetros)) {
    return geo.distanciaMetros;
  }
  if (!estado.destino || !estado.destinoLugar) return 0;
  return distanciaLugarParada(estado.destinoLugar, estado.destino);
}

function distanciaTotalRuta(datos) {
  const tramos = Array.isArray(datos?.tramos_ruta) ? datos.tramos_ruta : [];
  const total = tramos.reduce((s, t) => s + distanciaTramo(t), 0);
  const inicial = estado.origenPunto && estado.origen ? distanciaCaminataInicial() : 0;
  const final = estado.destinoLugar && estado.destino ? distanciaCaminataFinal() : 0;
  return total + inicial + final;
}

function tiempoTotalRuta(datos) {
  const tramos = Array.isArray(datos?.tramos_ruta) ? datos.tramos_ruta : [];
  const total = tramos.reduce((s, t) => s + tiempoTramo(t), 0);
  const inicial = estado.origenPunto && estado.origen ? distanciaCaminataInicial() : 0;
  const final = estado.destinoLugar && estado.destino ? distanciaCaminataFinal() : 0;
  return total + (inicial + final) / VELOCIDAD_CAMINATA;
}

function esRutable(nodo) {
  return Boolean(nodo && TIPOS_RUTABLES.has(nodo.tipo));
}

function actualizarBotonCalcular() {
  try {
    const btn = $("btn-calcular");
    if (btn) btn.disabled = !(estado.origen && estado.destino);
  } catch (_) {}
}

function pintarSelector() {
  try {
    if (typeof pintarMarcadores === "function") pintarMarcadores();
  } catch (error) {
    console.warn("TrazoGraph pintarSelector fallback:", error);
  }
}

async function buscarParadasCerca(lat, lon, limiteOrRadio = 8, radioMetros = RADIO_PARADAS_CERCANAS) {
  const la = Number(lat), lo = Number(lon);
  let limite = Number(limiteOrRadio);
  let radio = Number(radioMetros);
  if (!Number.isFinite(limite) || limite <= 0) limite = 8;
  // Compat: algunos llamados pasan radio como 3er argumento.
  if (limite > 25) { radio = limite; limite = 12; }
  if (!Number.isFinite(radio) || radio <= 0) radio = RADIO_PARADAS_CERCANAS;
  if (!Number.isFinite(la) || !Number.isFinite(lo)) return { nodos: [], radio };
  try {
    const url = `/nodos-cercanos?lat=${encodeURIComponent(la)}&lon=${encodeURIComponent(lo)}&radio_metros=${encodeURIComponent(radio)}&limite=${encodeURIComponent(Math.min(25, Math.max(1, Math.round(limite))))}`;
    const datos = await pedirJson(url);
    const nodos = Array.isArray(datos) ? datos : (Array.isArray(datos?.nodos) ? datos.nodos : []);
    return { nodos: nodos.filter(Boolean), radio };
  } catch (error) {
    logAccion("mapa.buscar_paradas_cercanas_error", { lat: la, lon: lo, radio, limite, mensaje: error?.message }, "warn");
    throw error;
  }
}

function rumbo(lat1, lon1, lat2, lon2) {
  const rad = (g) => (g * Math.PI) / 180;
  const y = Math.sin(rad(lon2 - lon1)) * Math.cos(rad(lat2));
  const x =
    Math.cos(rad(lat1)) * Math.sin(rad(lat2)) -
    Math.sin(rad(lat1)) * Math.cos(rad(lat2)) * Math.cos(rad(lon2 - lon1));
  return (Math.atan2(y, x) * 180) / Math.PI;
}

/** Rumbo que orienta el cono del marcador, por prioridad:
 *  1) brújula / deviceorientation del dispositivo;
 *  2) `heading` del GPS;
 *  3) rumbo deducido del desplazamiento entre dos lecturas GPS;
 *  4) rumbo de la proyección sobre la polilínea peatonal;
 *  5) rumbo hacia el siguiente vértice del paso actual.
 *  Devuelve null si no hay ninguna fuente fiable (el cono queda al norte). */
function rumboUsuarioActual(lat, lon, proyeccion = null) {
  const nav = estado.nav || {};
  if (Number.isFinite(estado.brujula)) return estado.brujula;
  if (Number.isFinite(nav.heading)) return nav.heading;
  if (Number.isFinite(nav.headingGps)) return nav.headingGps;
  const anterior = nav.ultimaPosicion;
  if (Number.isFinite(nav.rumboDesplazamiento) && anterior &&
      distanciaMetros(anterior.lat, anterior.lon, lat, lon) >= 2) {
    return nav.rumboDesplazamiento;
  }
  if (proyeccion && Number.isFinite(proyeccion.rumbo)) return proyeccion.rumbo;
  const paso = (nav.pasos || [])[nav.indice];
  if (paso && Array.isArray(paso.coords) && paso.coords.length >= 2) {
    const destino = paso.coords[paso.coords.length - 1];
    return rumbo(lat, lon, destino[0], destino[1]);
  }
  return null;
}

function direccionCardinal(grados) {
  const nombres = ["norte", "noreste", "este", "sureste", "sur", "suroeste", "oeste", "noroeste"];
  return nombres[Math.round((((grados % 360) + 360) % 360) / 45) % 8];
}

function deltaAngulo(objetivo, actual) {
  // Diferencia firmada en (-180, 180): positiva = girar a la derecha.
  return ((objetivo - actual + 540) % 360) - 180;
}

function instruccionGiro(objetivo, actual) {
  const delta = deltaAngulo(objetivo, actual);
  const absoluto = Math.abs(delta);
  if (absoluto <= 18) return "Sigue recto";
  if (absoluto >= 155) return "Date la vuelta";
  return delta > 0 ? "Gira a la derecha" : "Gira a la izquierda";
}

function minutosCaminata(metros) {
  return Math.max(1, Math.round(Number(metros) / VELOCIDAD_CAMINATA));
}

function centroReferencia() {
  return estado.miUbicacion || estado.ultimoClic
    || { lat: mapa.getCenter().lat, lon: mapa.getCenter().lng };
}

// --------------------------------------------------------------------- mapa
const MAPA_CONFIG = {
  // Casco urbano Maracaibo / San Francisco, donde se concentran las paradas.
  centro: [10.665, -71.645],
  zoomInicial: 13,
  minZoom: 12,
  maxZoom: 20,
  // Margen de holgura alrededor del bbox real de paradas (grados ~2-3 km).
  margenBounds: 0.03,
  maxBoundsViscosity: 1.0,
};

let limitesMapa = null;

function puntoEnLimitesMapa(lat, lon) {
  if (!limitesMapa) return true;
  const la = Number(lat), lo = Number(lon);
  return Number.isFinite(la) && Number.isFinite(lo) && limitesMapa.contains([la, lo]);
}

function acotarALimitesMapa(lat, lon) {
  const la = Number(lat), lo = Number(lon);
  if (!Number.isFinite(la) || !Number.isFinite(lo)) return null;
  if (!limitesMapa) return { lat: la, lon: lo };
  const sw = limitesMapa.getSouthWest();
  const ne = limitesMapa.getNorthEast();
  return {
    lat: Math.min(ne.lat, Math.max(sw.lat, la)),
    lon: Math.min(ne.lng, Math.max(sw.lng, lo)),
  };
}

function calcularLimitesDesdeParadas() {
  const puntos = [];
  for (const n of estado.nodos || []) {
    const lat = Number(n.lat), lon = Number(n.lon);
    if (Number.isFinite(lat) && Number.isFinite(lon)) puntos.push([lat, lon]);
  }
  for (const f of estado.flexibles || []) {
    const lat = Number(f.lat), lon = Number(f.lon);
    if (Number.isFinite(lat) && Number.isFinite(lon)) puntos.push([lat, lon]);
  }
  if (!puntos.length) return null;
  let minLat = Infinity, maxLat = -Infinity, minLon = Infinity, maxLon = -Infinity;
  for (const [lat, lon] of puntos) {
    if (lat < minLat) minLat = lat;
    if (lat > maxLat) maxLat = lat;
    if (lon < minLon) minLon = lon;
    if (lon > maxLon) maxLon = lon;
  }
  const m = MAPA_CONFIG.margenBounds;
  return L.latLngBounds([minLat - m, minLon - m], [maxLat + m, maxLon + m]);
}

function aplicarLimitesMapa() {
  const bounds = calcularLimitesDesdeParadas();
  if (!bounds || !bounds.isValid()) return;
  limitesMapa = bounds;
  mapa.setMaxBounds(bounds);
  mapa.setMinZoom(MAPA_CONFIG.minZoom);
  mapa.options.maxBoundsViscosity = MAPA_CONFIG.maxBoundsViscosity;
  const centro = mapa.getCenter();
  const zoom = mapa.getZoom();
  // Reencuadre inicial: si carga muy alejado/fuera o con zoom bajo, enfocar
  // el casco urbano manteniendo padding para el panel lateral izquierdo.
  if (!bounds.contains(centro) || zoom < MAPA_CONFIG.zoomInicial) {
    mapa.fitBounds(bounds, {
      animate: false,
      paddingTopLeft: [360, 24],
      paddingBottomRight: [24, 24],
      maxZoom: MAPA_CONFIG.zoomInicial,
    });
  }
}

const mapa = L.map("mapa", {
  zoomControl: false,
  minZoom: MAPA_CONFIG.minZoom,
  maxZoom: MAPA_CONFIG.maxZoom,
  maxBoundsViscosity: MAPA_CONFIG.maxBoundsViscosity,
}).setView(MAPA_CONFIG.centro, MAPA_CONFIG.zoomInicial);
L.control.zoom({ position: "topright" }).addTo(mapa);

// ---------------------------------------------------------------- mapa base
// Proveedores de tiles 100% SIN API KEY, en orden de preferencia.
// CARTO Positron se retiró: empezó a devolver una imagen "API KEY REQUIRED"
// (HTTP 200 con ~2 KB) en vez del raster, sin que Leaflet disparara tileerror.
// OSM estándar es el más estable; HOT y openstreetmap.de son respaldos
// públicos que tampoco piden clave. El navegador envía su User-Agent/Referer
// habitual, que es lo que estos servidores esperan (no se puede cambiar desde
// JS, y el frontend es estático: no hay proxy donde inyectarlo).
const PROVEEDORES_TILES = [
  {
    nombre: "OpenStreetMap",
    url: "https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png",
    subdomains: "abc",
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  },
  {
    nombre: "OpenStreetMap HOT",
    url: "https://{s}.tile.openstreetmap.fr/hot/{z}/{x}/{y}.png",
    subdomains: "abc",
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors · <a href="https://www.hotosm.org/">HOT</a>',
  },
  {
    nombre: "openstreetmap.de",
    url: "https://tile.openstreetmap.de/{z}/{x}/{y}.png",
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors · <a href="https://www.openstreetmap.de/">openstreetmap.de</a>',
  },
];

let capaTiles = null;
let indiceProveedorTiles = 0;
let erroresTilesProveedor = 0;
let cargoTileProveedor = false;
let temporizadorTiles = null;
let avisoAgotadoTiles = false;

function instalarProveedorTiles(indice) {
  if (temporizadorTiles !== null) clearTimeout(temporizadorTiles);
  if (capaTiles) mapa.removeLayer(capaTiles);
  indiceProveedorTiles = indice;
  erroresTilesProveedor = 0;
  cargoTileProveedor = false;
  const proveedor = PROVEEDORES_TILES[indice];

  capaTiles = L.tileLayer(proveedor.url, {
    subdomains: proveedor.subdomains || "",
    maxZoom: 20,
    // OSM solo sirve hasta z19: Leaflet escala ese tile en z20 en vez de
    // pedir una URL que devolvería 404 (cuadros vacíos).
    maxNativeZoom: 19,
    attribution: proveedor.attribution,
  }).addTo(mapa);

  capaTiles.on("tileload", () => { cargoTileProveedor = true; });
  capaTiles.on("tileerror", () => {
    erroresTilesProveedor += 1;
    // Un tile suelto no justifica cambiar de servidor; varios sí.
    if (erroresTilesProveedor >= 3) cambiarProveedorTiles();
  });

  // Si nadie responde en 8 s (servidor caído o colgado), pasamos al siguiente.
  temporizadorTiles = setTimeout(() => {
    if (!cargoTileProveedor) cambiarProveedorTiles();
  }, 8000);
}

function cambiarProveedorTiles() {
  if (temporizadorTiles !== null) clearTimeout(temporizadorTiles);
  if (indiceProveedorTiles + 1 >= PROVEEDORES_TILES.length) {
    if (!avisoAgotadoTiles) {
      avisoAgotadoTiles = true;
      toast("El mapa base no responde. Revisa tu conexión e inténtalo de nuevo.", 7000, "error");
    }
    return;
  }
  const anterior = PROVEEDORES_TILES[indiceProveedorTiles].nombre;
  instalarProveedorTiles(indiceProveedorTiles + 1);
  toast(`Mapa base: ${anterior} sin respuesta; usando ${PROVEEDORES_TILES[indiceProveedorTiles].nombre}.`, 3500);
}

instalarProveedorTiles(0);

// Panes propios para la ruta activa: así podemos atenuar TODO el grafo general
// al 10% durante la navegación sin atenuar la ruta, las flechas ni el cursor.
mapa.createPane("rutaActiva");
mapa.getPane("rutaActiva").style.zIndex = 650;
mapa.createPane("navCursor");
mapa.getPane("navCursor").style.zIndex = 700;

const capaTramos = L.layerGroup().addTo(mapa);
const capaRiesgo = L.layerGroup().addTo(mapa);
// El calor ciudadano va por debajo de las zonas de precaución: la seguridad
// siempre se dibuja encima de la demanda de paradas.
mapa.createPane("calor");
mapa.getPane("calor").style.zIndex = 350;
const capaCalor = L.layerGroup();
// Las zonas de precaución NO se añaden al mapa por defecto: solo se muestran
// cuando el usuario activa el perfil "Más segura" o el interruptor explícito.
// Antes siempre estaban visibles y un polígono rectangular tapaba calles y
// la orilla del lago sin que nadie lo hubiera pedido.
const capaZonas = L.layerGroup();
// Se eliminó markerClusterGroup: sus globos verdes con el número de paradas
// ("2", "2") se confundían con dos nodos duplicados. Con 64 paradas basta con
// marcadores individuales: cada uno muestra su nombre y sus líneas al abrirlo.
const capaNodos = L.layerGroup().addTo(mapa);
const capaFlexibles = L.layerGroup().addTo(mapa);
const capaFeed = L.layerGroup().addTo(mapa);
const capaRuta = L.layerGroup({ pane: "rutaActiva" }).addTo(mapa);
const capaGuia = L.layerGroup({ pane: "rutaActiva" }).addTo(mapa);
const capaFlechas = L.layerGroup({ pane: "rutaActiva" }).addTo(mapa);
const capaPOIs = L.layerGroup().addTo(mapa);
// Punto exacto fijado por el usuario (mapa o buscador). Va en su propia capa
// para poder repintarlo sin tocar los marcadores de paradas ni la ruta.
const capaPuntoOrigen = L.layerGroup().addTo(mapa);
const capaYo = L.layerGroup({ pane: "navCursor" }).addTo(mapa);

let marcadorOrigen = null, marcadorDestino = null, marcadorYo = null;
let circuloPrecisionYo = null;
let marcadoresWaypoints = [];

const iconoOrigen = L.divIcon({ className: "pin", html: "🟢", iconSize: [22, 22] });
const iconoDestino = L.divIcon({ className: "pin", html: "🔴", iconSize: [22, 22] });
const iconoWaypoint = L.divIcon({ className: "pin", html: "🟡", iconSize: [20, 20] });

/** Punto azul del usuario con cono de orientación estilo Google Maps.
 *  El triángulo apunta arriba en 0° y gira con el rumbo (0° = norte). */
function iconoYo(grados = 0) {
  const g = ((Number(grados) || 0) % 360 + 360) % 360;
  return L.divIcon({
    className: "marcador-yo",
    html: `<span class="cono-yo" style="transform:rotate(${g}deg)"></span>` +
          `<span class="punto-yo"></span>`,
    iconSize: [44, 44],
    iconAnchor: [22, 22],
  });
}

// -------------------------------------------------------------- datos a API
async function cargarDatos() {
  try {
    const [nodos, tramos, lineas, flexibles, zonas, estadoRed] = await Promise.all([
      pedirJson("/nodos"), pedirJson("/tramos"), pedirJson("/lineas"),
      pedirJson("/paradas-flexibles"), pedirJson("/zonas-precaucion"),
      pedirJson("/estado-red"),
    ]);
    estado.nodos = nodos; estado.tramos = tramos; estado.lineas = lineas;
    estado.flexibles = flexibles; estado.zonas = zonas;
    aplicarLimitesMapa();
    indexarLineasPorNodo();
    dibujarRed();
    pintarZonas();
    await cargarCatalogo();
    actualizarChips(estadoRed);
    if (!$("lista-busqueda").classList.contains("oculto")) renderBusqueda();
  } catch (error) {
    toast("No se pudo cargar el mapa: " + error.message, 6000, "error");
  }
}

// ------------------------------------------------ catálogo de lugares (POIs)
async function cargarCatalogo() {
  try {
    const items = await pedirJson("/lugares-catalogo?limite=100");
    estado.catalogo = Array.isArray(items) ? items : [];
    estado.catalogoCargado = true;
    pintarPOIs();
    if (!$("lista-busqueda").classList.contains("oculto")) renderBusqueda();
  } catch (_) {
    // El catálogo es una ayuda: si falla, el mapa y las paradas siguen funcionando.
    estado.catalogo = [];
  }
  // POIs recientes de OSM: solo alimentan el buscador. Se cargan aparte para
  // no bloquear el mapa ni llenar las calles de íconos otra vez.
  pedirJson("/pois-osm").then((pois) => {
    estado.catalogoOSM = Array.isArray(pois) ? pois : [];
    estado.catalogo = fusionarCatalogos(estado.catalogo, estado.catalogoOSM);
    if (!$("lista-busqueda").classList.contains("oculto")) renderBusqueda();
  }).catch(() => { /* silencioso: el catálogo curado ya cubre la zona focal */ });
}

function fusionarCatalogos(curados, osm) {
  const existentes = (curados || []).filter(Boolean);
  const resultado = [...existentes];
  for (const poi of osm || []) {
    if (!poi || !poi.nombre) continue;
    const clave = normalizar(poi.nombre);
    const duplicado = resultado.some((l) => normalizar(l.nombre) === clave
      || distanciaMetros(l.lat, l.lon, poi.lat, poi.lon) < 80);
    if (duplicado) continue;
    resultado.push({ ...poi, soloBusqueda: true });
  }
  return resultado;
}

/** Defensivo: ningún POI de estacionamiento se pinta salvo que sea parte
 *  explícita de la ruta. (Los "P" que se veían en el mapa venían del raster
 *  de OSM, no de esta capa, pero así tampoco los añadimos nosotros.) */
function esEstacionamiento(lugar) {
  const texto = normalizar([lugar?.nombre, lugar?.tipo, lugar?.referencia].join(" "));
  return /estacionamiento|parking|parqueadero|aparcamiento/.test(texto);
}

// Calles, avenidas y sectores viven en el BUSCADOR y en las etiquetas de ruta,
// no como íconos sobre el mapa: era la saturación de la zona de Maracaibo.
const CATEGORIAS_POI_MAPA = new Set([
  "UNIVERSIDADES", "SALUD", "TERMINALES", "COMPRAS",
]);

function pintarPOIs() {
  capaPOIs.clearLayers();
  // Sin ruta, los referentes más cercanos al centro; con ruta, solo unos
  // pocos alrededor del destino para no competir con el trazo.
  const ref = estado.ruta
    ? (estado.destinoLugar || estado.destino || estado.origen)
    : { lat: mapa.getCenter().lat, lon: mapa.getCenter().lng };
  const elegibles = estado.catalogo.filter((lugar) => {
    if (lugar.soloBusqueda) return false;
    if (!CATEGORIAS_POI_MAPA.has(lugar.categoria)) return false;
    if (esEstacionamiento(lugar) && !lugar.relevante) return false;
    return Number.isFinite(lugar.lat) && Number.isFinite(lugar.lon) && puntoEnLimitesMapa(lugar.lat, lugar.lon);
  });
  if (!elegibles.length) return;
  const visibles = elegibles
    .map((l) => ({ ...l, _d: ref ? distanciaMetros(ref.lat, ref.lon, l.lat, l.lon) : Infinity }))
    .sort((a, b) => a._d - b._d)
    .slice(0, estado.ruta ? 8 : 18);

  for (const lugar of visibles) {
    const icono = L.divIcon({
      className: "poi-pin categoria-" + (lugar.categoria || "ZONAS"),
      html: iconoLugar(lugar.tipo),
      iconSize: [26, 26],
      iconAnchor: [13, 13],
    });
    const categoria = lugar.categoria || "ZONAS";
    L.marker([lugar.lat, lugar.lon], { icon: icono, title: lugar.nombre })
      .addTo(capaPOIs)
      .bindPopup(
        `<div class="popup-parada"><b>${iconoLugar(lugar.tipo)} ${escapar(lugar.nombre)}</b>` +
        `<br><small>${escapar(lugar.referencia || categoria)}</small>` +
        `<div class="popup-acciones">` +
        `<button type="button" onclick="elegirLugarDelCatalogo('${escapar(lugar.id)}')">🎯 Ir hasta aquí</button>` +
        `</div></div>`
      );
  }
}

window.elegirLugarDelCatalogo = async function (id) {
  const lugar = estado.catalogo.find((l) => l.id === id);
  if (!lugar) return;
  await window.elegirLugarPorId(id, "destino");
  if (!estado.destino) {
    mapa.closePopup();
    toast("No hay paradas cerca de este lugar todavía.", 4500, "error");
  }
};

function indexarLineasPorNodo() {
  const mapaLineas = new Map();
  for (const t of estado.tramos) {
    if (t.modo !== "AUTOBUS" || !t.linea_nombre) continue;
    for (const nodoId of [t.origen_id, t.destino_id]) {
      if (!mapaLineas.has(nodoId)) mapaLineas.set(nodoId, new Map());
      mapaLineas.get(nodoId).set(t.linea_id, { id: t.linea_id, nombre: t.linea_nombre });
    }
  }
  estado.lineasPorNodo = mapaLineas;
}

function dibujarRed() {
  capaTramos.clearLayers();
  capaRiesgo.clearLayers();
  capaNodos.clearLayers();
  capaFlexibles.clearLayers();

  for (const t of estado.tramos) {
    if (!t.coords || t.coords.length < 2) continue;
    // Las aristas del solver son LINESTRING de 2 vértices: rectas entre
    // paradas que atraviesan cuadras y la orilla del lago (p. ej. el salto
    // Vereda del Lago → Centro). No son calles: se excluyen de la red de fondo.
    // Solo se dibuja geometría vial verificada, que es la que usa la ruta
    // calculada; así no se pinta ninguna diagonal falsa sobre el mapa.
    if (!esGeometriaReal({ coords: t.coords })) continue;
    // Las aristas PIE del solver son rectas esquemáticas entre nodos: dibujarlas
    // hace que parezca que la ruta a pie corta cuadras. Solo se pinta la red de
    // buses; la caminata real se dibuja en capaRuta con geometría de OSM.
    if (t.modo !== "AUTOBUS") continue;
    const enBus = true;
    const color = enBus ? colorLinea(t.linea_id) : COLOR_PIE;

    // Transporte público: trazo sólido, vibrante y con borde oscuro para que
    // no se pierda sobre el fondo del mapa. Caminata: punteado y suave.
    if (enBus) {
      L.polyline(t.coords, {
        className: "geo-fondo",
        color: "#0B1024", weight: 7, opacity: 0.55, lineCap: "round",
      }).addTo(capaTramos);
    }
    L.polyline(t.coords, {
      className: "geo-fondo",
      color,
      weight: enBus ? 4 : 2,
      opacity: enBus ? 0.95 : 0.55,
      dashArray: enBus ? null : "2 7",
      lineCap: "round",
    }).addTo(capaTramos).bindPopup(
      `<b>${enBus ? "Bus · " + escapar(t.linea_nombre || "—") : "Tramo a pie"}</b><br>` +
      `Tiempo: ${minutos(t.tiempo_base_min)}` +
      (t.nivel_riesgo_peatonal >= 3 ? `<br>⚠️ Riesgo peatonal ${t.nivel_riesgo_peatonal}/5` : "") +
      (t.pavimentado ? "" : "<br>🚧 Sin pavimento")
    );
    if (t.nivel_riesgo_peatonal >= 4) {
      L.polyline(t.coords, {
        className: "geo-fondo", color: "#FF5252", weight: 7, opacity: 0.22,
      }).addTo(capaRiesgo);
    }
  }

  for (const n of estado.nodos) {
    if (!puntoEnLimitesMapa(n.lat, n.lon)) continue;
    const info = tipoInfo(n.tipo);
    const lineas = lineasDeNodo(n.id);
    const chips = lineas.length
      ? `<small class="popup-lineas-titulo">Líneas que pasan aquí</small>` +
        `<div class="popup-lineas">${lineas.slice(0, 4).map((l) =>
          `<span class="chip-linea" style="--linea:${colorLinea(l.id)}">${escapar(l.nombre)}</span>`).join("")}</div>` +
        (lineas.length > 4 ? `<small class="popup-mas">+${lineas.length - 4} líneas más</small>` : "")
      : `<small class="popup-lineas-titulo">Aún no hay líneas registradas en esta parada.</small>`;
    L.marker([n.lat, n.lon], {
      title: nombreBase(n),
      icon: L.divIcon({ className: "pin geo-fondo", html: info.icono, iconSize: [20, 20] }),
    }).addTo(capaNodos).bindPopup(
      `<div class="popup-parada">` +
      `<b>${escapar(nombreBase(n))}</b><br><small>${escapar(info.etiqueta)}</small>` +
      chips +
      `<div class="popup-acciones">` +
      `<button type="button" onclick="usarNodo(${n.id}, 'origen')">📍 Desde aquí</button>` +
      `<button type="button" onclick="usarNodo(${n.id}, 'destino')">🎯 Hasta aquí</button>` +
      `</div></div>`
    );
  }

  for (const f of estado.flexibles) {
    if (!puntoEnLimitesMapa(f.lat, f.lon)) continue;
    L.circleMarker([f.lat, f.lon], {
      className: "geo-fondo",
      radius: 7, color: "#B388FF", fillColor: "#B388FF", fillOpacity: 0.75,
    }).addTo(capaFlexibles).bindPopup(
      `<b>${escapar(f.nombre)}</b><br><small>Parada “a la voz” reportada por la comunidad</small>`
    );
  }
}

function pintarZonas() {
  capaZonas.clearLayers();
  for (const z of estado.zonas) {
    let capa;
    try { capa = L.geoJSON(JSON.parse(z.geojson)); } catch (_) { continue; }
    const intensidad = Math.min(0.45, 0.12 + z.nivel_peligro * 0.06);
    capa.setStyle({
      className: "geo-fondo",
      color: "#FF5252", weight: 1.5, fillColor: "#FF5252", fillOpacity: intensidad,
    });
    capa.addTo(capaZonas).bindPopup(
      `<b>${escapar(z.nombre)}</b><br><small>${escapar(z.tipo_riesgo)} · riesgo ${z.nivel_peligro}/5</small>`
    );
  }
  // El listado sigue siendo informativo aunque el mapa esté limpio.
  aplicarVisibilidadZonas();
  const lista = $("zonas-lista");
  lista.innerHTML = estado.zonas.length
    ? estado.zonas.map((z) => `
        <div class="tarjeta-feed" data-tipo-riesgo="${escapar(z.tipo_riesgo || "")}">
          <div class="cabecera">
            <span class="tipo">${escapar(z.nombre)}</span>
            <span class="riesgo-badge n${z.nivel_peligro}">${z.nivel_peligro}/5</span>
          </div>
        </div>`).join("")
    : `<p class="pista">No hay zonas de cuidado registradas.</p>`;
}

/** Las zonas de riesgo no se imponen sobre el mapa: solo se añaden a la capa
 *  cuando el perfil es "segura" o el usuario marca el interruptor. Así el
 *  rectángulo rojo sobre Avenida Las Delicias / la orilla no tapa la vía
 *  cuando no se está evaluando seguridad. */
function aplicarVisibilidadZonas() {
  const visible = Boolean(estado.zonasVisibles);
  if (visible && !mapa.hasLayer(capaZonas)) capaZonas.addTo(mapa);
  if (!visible && mapa.hasLayer(capaZonas)) mapa.removeLayer(capaZonas);
  const chk = $("chk-zonas");
  if (chk) chk.checked = visible;
  const aviso = $("zonas-aviso");
  if (aviso) aviso.classList.toggle("oculto", visible);
}

// ----------------------------------------------------------------- selección
window.usarNodo = function (id, para) {
  const n = estado.nodos.find((x) => x.id === id);
  if (!n) return;
  mapa.closePopup();
  const paraFinal = para || (estado.origen ? "destino" : "origen");
  // Si la parada salió de un lugar buscado (Villa Metro, Calle 100a…), el
  // punto real del lugar es el origen: la parada es solo donde se sube.
  const lugar = estado.selector.lugarActivo;
  const puntoExacto = paraFinal === "origen" && lugar
    ? { lat: lugar.lat, lon: lugar.lon, nombre: lugar.nombre }
    : null;
  asignarPunto(paraFinal, n, { puntoExacto });
};

function asignarPunto(para, nodo, opciones = {}) {
  if (para === "waypoint") return agregarWaypoint(nodo);

  // Los puntos cambiaron: cualquier ruta, geometría o texto anterior deja
  // de ser válido. Se limpia ANTES de repintar para que no aparezcan datos
  // pegados del origen/destino previo.
  resetResultadoRuta();

  if (para === "origen") {
    // Toda asignación de origen sustituye el punto anterior. Si no viene de
    // un lugar buscado ni del pin fijado, no hay punto exacto que conservar.
    estado.origenPunto = opciones.puntoExacto || null;
    if (estado.destino && estado.destino.id === nodo.id) {
      estado.destino = null;
      estado.destinoLugar = null;
      toast("Ese punto era tu destino; ahora es el origen.");
    }
    estado.origen = nodo;
  } else {
    if (estado.origen && estado.origen.id === nodo.id) {
      estado.origen = null;
      toast("Ese punto era tu origen; ahora es el destino.");
    }
    estado.destino = nodo;
    estado.destinoLugar = opciones.lugar || null;
  }

  estado.modoSeleccion = null;
  if (estado.mira.activa) activarMira(false);
  $("btn-add-waypoint").classList.remove("activo");
  pintarMarcadores();
  pintaSeleccion();
  pintarDestinoLugar();
  actualizarInicio();
  actualizarEstadoPlan();

  if (estado.origen && estado.destino) calcularRuta();
  else {
    ocultarTarjetaRuta();
    if (!estado.origen || !estado.destino) seleccionarPanel("mapa");
  }
}

/**
 * El usuario eligió un lugar cotidiano (URU, Sabaneta…). No es un nodo del
 * grafo: usamos la parada real más cercana como punto de bajada y recordamos
 * el lugar para añadir el tramo final a pie ("camina N m hacia…").
 */
function elegirLugar(lugar, para) {
  if (!lugar) return;
  // El catálogo devuelve paradas hasta a varios km. Solo son utilizables las
  // que quedan dentro del umbral de caminata del MVP (600 m desde el lugar).
  const paradas = (lugar.paradas || [])
    .filter(esRutable)
    .filter((p) => paradaEsCaminable(p, lugar))
    .sort((a, b) => distanciaLugarParada(lugar, a) - distanciaLugarParada(lugar, b));
  if (!paradas.length) {
    toast(
      `No hay paradas a ${formatearDistancia(LIMITE_CAMINATA_PARADA)} de ${lugar.nombre}. ` +
      "Elige otro lugar o toca el mapa para fijar un punto de subida.",
      6500,
      "error"
    );
    return;
  }

  if (para === "origen") {
    // Jerarquía: primero el lugar, luego la parada donde realmente estás.
    estado.selector.para = "origen";
    estado.selector.lugarActivo = lugar;
    estado.selector.items = paradas;
    estado.selector.punto = { lat: lugar.lat, lon: lugar.lon };
    estado.selector.lugares = [];
    // Las paradas de un lugar pueden ser esquinas o paradas: mostramos todas.
    // La categoría ya cumplió su función; si sigue activa, renderBusqueda()
    // ocultaría estas paradas y el usuario se quedaría sin poder elegir.
    estado.selector.categoria = "";
    estado.selector.filtro = "todas";
    document.querySelectorAll(".chip-filtro").forEach((b) =>
      b.classList.toggle("activo", b.dataset.filtro === "todas")
    );
    document.querySelectorAll(".cat-chip").forEach((b) =>
      b.classList.toggle("activo", (b.dataset.categoria || "") === "")
    );
    $("lb-titulo").textContent = `¿En qué parada de ${lugar.nombre} estás?`;
    $("lb-contexto").textContent = "Elige la parada donde te vas a subir";
    $("lb-subtitulo").textContent = `${paradas.length} parada(s) cerca de ${lugar.nombre}`;
    $("lb-nota").textContent =
      `Las distancias son desde ${lugar.nombre} hasta cada parada. ` +
      "La primera es la más cercana.";
    $("txt-buscar").value = "";
    renderBusqueda();
    return;
  }

  const sugerida = paradas[0];
  const faltanMetros = distanciaLugarParada(lugar, sugerida);
  // Si la "parada sugerida" es el propio lugar (distancia real < 25 m),
  // guardar el lugar como destino producía la tarjeta incoherente
  // "Bájate en Universidad del Zulia (LUZ) · camina 0 m (1 min)".
  const usarLugar = faltanMetros >= 25;
  asignarPunto("destino", sugerida, { lugar: usarLugar ? lugar : null });
  cerrarBuscador();
  const quien = usarLugar
    ? `Bájate en ${nombreBase(sugerida)} y camina ${formatearDistancia(faltanMetros)}`
    : `Bájate directamente en ${nombreBase(sugerida)}`;
  toast(
    `Destino: ${lugar.nombre}. ${quien}.${estado.origen ? "" : " Ahora elige de dónde sales."}`,
    6500,
    "exito"
  );
}
window.elegirLugar = elegirLugar;


// Compatibilidad con código previo: asigna al primer hueco libre.
function elegirPunto(nodo) {
  asignarPunto(!estado.origen ? "origen" : "destino", nodo);
}

function intercambiarPuntos() {
  if (!estado.origen && !estado.destino) return toast("Todavía no elegiste paradas.");
  resetResultadoRuta();
  [estado.origen, estado.destino] = [estado.destino, estado.origen];
  // El punto exacto pertenecía al origen anterior: no lo arrastramos.
  estado.origenPunto = null;
  // Un lugar no se puede convertir en origen: al intercambiar, el destino pasa
  // a ser la parada real (y se avisa para que no parezca que se perdió).
  if (estado.destinoLugar) {
    estado.destinoLugar = null;
    toast("Intercambiado. El lugar de destino ahora se usa como parada.");
  }
  pintarMarcadores();
  pintaSeleccion();
  pintarDestinoLugar();
  actualizarInicio();
  actualizarEstadoPlan();
  if (estado.origen && estado.destino) calcularRuta();
  else ocultarTarjetaRuta();
}

// -------------------------------------------------- paradas intermedias
function activarModoWaypoint() {
  estado.modoSeleccion = estado.modoSeleccion === "waypoint" ? null : "waypoint";
  $("btn-add-waypoint").classList.toggle("activo", estado.modoSeleccion === "waypoint");
  if (estado.modoSeleccion === "waypoint") abrirSelector({ para: "waypoint" });
}

function agregarWaypoint(nodo) {
  if (estado.origen && estado.origen.id === nodo.id) return toast("Ese ya es el origen.");
  if (estado.destino && estado.destino.id === nodo.id) return toast("Ese ya es el destino.");
  if (estado.waypoints.some((w) => w.id === nodo.id)) return toast("Esa parada ya es intermedia.");
  if (estado.waypoints.length >= 5) return toast("Máximo 5 paradas intermedias.");
  estado.waypoints.push(nodo);
  estado.modoSeleccion = null;
  $("btn-add-waypoint").classList.remove("activo");
  pintarMarcadores();
  pintarWaypoints();
  if (estado.origen && estado.destino) calcularRuta();
  else toast("Parada intermedia añadida.");
}

function quitarWaypoint(id) {
  estado.waypoints = estado.waypoints.filter((w) => w.id !== id);
  pintarMarcadores();
  pintarWaypoints();
  if (estado.origen && estado.destino) calcularRuta();
}
window.quitarWaypoint = quitarWaypoint;

function pintarWaypoints() {
  const cont = $("waypoints-lista");
  cont.innerHTML = estado.waypoints.map((w, i) => `
    <span class="chip-waypoint">
      ${i + 1}. ${escapar(nombreBase(w))}
      <button type="button" onclick="quitarWaypoint(${w.id})" title="Quitar" aria-label="Quitar intermedio">✕</button>
    </span>`).join("");
  cont.classList.toggle("oculto", estado.waypoints.length === 0);
}

function pintaSeleccion() {
  const ref = estado.miUbicacion || estado.ultimoClic;
  const describir = (nodo, vacio) => {
    if (!nodo) return vacio;
    const info = tipoInfo(nodo.tipo);
    let texto = nombreBase(nodo);
    if (ref) texto += ` · a ${formatearDistancia(distanciaMetros(ref.lat, ref.lon, nodo.lat, nodo.lon))}`;
    const lineas = lineasDeNodo(nodo.id);
    if (lineas.length) texto += ` · ${lineas.slice(0, 2).map((l) => l.nombre).join(", ")}`;
    return texto;
  };
  $("sel-origen").textContent = describir(estado.origen, "Elige tu parada de salida");
  $("sel-destino").textContent = estado.destinoLugar
    ? `${estado.destinoLugar.nombre} · bajada en ${nombreBase(estado.destino)}`
    : describir(estado.destino, "Elige tu parada o lugar de llegada");
  $("sel-origen").title = estado.origen ? `${nombreBase(estado.origen)} (${tipoInfo(estado.origen.tipo).etiqueta})` : "";
  $("sel-destino").title = estado.destino ? `${nombreBase(estado.destino)} (${tipoInfo(estado.destino.tipo).etiqueta})` : "";
}

/**
 * Refresca la jerarquía visual del panel de inicio:
 *   - sin origen: botón grande "Usar mi ubicación";
 *   - con origen: sugerencias de destinos y campos listos.
 * Mantiene una sola acción principal por pantalla.
 */
function actualizarInicio() {
  const hero = $("inicio-hero");
  if (!hero) return;
  // La tarjeta de paradas cercanas sustituye al hero: una sola acción principal.
  hero.classList.toggle("oculto", Boolean(estado.origen) || estado.cercanos.length > 0);
  $("cerca-card").classList.toggle("oculto", Boolean(estado.origen) || estado.cercanos.length === 0);
  $("destino-sugerencias").classList.toggle("oculto", !estado.origen || Boolean(estado.destino));
  if (estado.origen && !estado.destino) cargarLugaresDestacados();
}

function pintarDestinoLugar() {
  const cont = $("destino-lugar");
  if (!cont) return;
  const lugar = estado.destinoLugar;
  if (!lugar || !estado.destino) {
    cont.classList.add("oculto");
    cont.innerHTML = "";
    return;
  }
  const distancia = distanciaCaminataFinal();
  // Si el "lugar" es la propia parada, la tarjeta duplicaba el destino y
  // añadía un "camina 0 m (1 min)" falso. En ese caso no hay caminata que
  // explicar: el selector ya muestra el destino correcto.
  if (distancia < 25) {
    cont.classList.add("oculto");
    cont.innerHTML = "";
    return;
  }
  cont.innerHTML =
    `<span class="dl-icono" aria-hidden="true">${iconoLugar(lugar.tipo)}</span>` +
    `<span class="dl-texto"><b>${escapar(lugar.nombre)}</b>` +
    `<small>Bájate en ${escapar(nombreBase(estado.destino))} · camina ${formatearDistancia(distancia)} (${minutosCaminata(distancia)} min)</small></span>`;
  cont.classList.remove("oculto");
}

function guardarLugares(lugares) {
  for (const lugar of lugares || []) {
    if (lugar && lugar.id) estado.lugares.set(lugar.id, lugar);
  }
}

async function cargarLugaresDestacados(forzar = false) {
  if (estado.lugaresCargados && !forzar) {
    pintarSugerenciasDestino();
    if (!$("lista-busqueda").classList.contains("oculto")) renderBusqueda();
    return;
  }
  try {
    const ref = estado.miUbicacion || estado.ultimoClic;
    let uri = `/lugares?limite=8&radio_paradas=${RADIO_LUGARES}`;
    if (ref) uri += `&lat=${ref.lat}&lon=${ref.lon}`;
    const lugares = await pedirJson(uri);
    guardarLugares(lugares);
    estado.lugaresCargados = true;
    pintarSugerenciasDestino();
    if (!$("lista-busqueda").classList.contains("oculto")) renderBusqueda();
  } catch (_) {
    // Las sugerencias son una ayuda, no bloquean el flujo principal.
    $("destino-sugerencias").classList.add("oculto");
  }
}

function pintarSugerenciasDestino() {
  const cont = $("destino-sugerencias");
  if (!cont) return;
  const lugares = [...estado.lugares.values()]
    .filter((l) => l.id !== estado.destinoLugar?.id)
    .filter((l) => {
      // No sugerimos un lugar cuya parada de bajada sea la misma de salida:
      // sería un viaje en círculo y confunde más que ayuda.
      const parada = (l.paradas || [])[0];
      return !(estado.origen && parada && parada.id === estado.origen.id);
    })
    .slice(0, 4);
  if (!lugares.length || !estado.origen || estado.destino) {
    cont.classList.add("oculto");
    cont.innerHTML = "";
    return;
  }
  cont.innerHTML =
    `<span class="ds-titulo">Destinos frecuentes</span>` +
    lugares.map((l) => {
      const parada = (l.paradas || [])[0];
      const metros = distanciaLugarParada(l, parada);
      const extra = parada
        ? metros < 25
          ? `La parada ${escapar(nombreBase(parada))} está en el destino`
          : `Bájate en ${escapar(nombreBase(parada))} · ${formatearDistancia(metros)} a pie`
        : "Sin parada registrada cerca";
      return `<button class="chip-lugar" type="button" onclick="elegirLugarPorId('${escapar(l.id)}','destino')">` +
        `<span class="cl-ico" aria-hidden="true">${iconoLugar(l.tipo)}</span>` +
        `<span class="cl-texto"><b>${escapar(l.nombre)}</b><small>${extra}</small></span>` +
        `</button>`;
    }).join("");
  cont.classList.remove("oculto");
}

window.elegirLugarPorId = async function (id, para) {
  const destino = para || estado.selector.para || "destino";
  let lugar = estado.lugares.get(id);
  if (!lugar && String(id).startsWith("osm:")) {
    // Los POIs recientes no existen en /lugares: buscamos sus paradas con la
    // misma consulta espacial que usa el catálogo curado.
    const poi = estado.catalogo.find((l) => l.id === id);
    if (!poi) return;
    try {
      const { nodos } = await buscarParadasCerca(poi.lat, poi.lon, RADIO_LUGARES);
      lugar = { ...poi, paradas: nodos.filter(esRutable) };
      guardarLugares([lugar]);
    } catch (error) {
      toast("No se pudieron cargar paradas cerca de este punto de OSM: " + error.message, 4500, "error");
      return;
    }
  }
  if (!lugar) {
    try {
      // El id suele llevar guiones ("paseo-ciencias"), pero el buscador
      // compara palabras. Lo convertimos a texto antes de consultar.
      const consulta = String(id).replace(/[-_]+/g, " ");
      const encontrados = await pedirJson(
        `/lugares?texto=${encodeURIComponent(consulta)}&limite=8`
      );
      guardarLugares(encontrados);
      lugar = encontrados.find((l) => l.id === id) || encontrados[0];
    } catch (error) {
      toast("No se pudo cargar el lugar: " + error.message, 4000, "error");
      return;
    }
  }
  if (!lugar) return;
  elegirLugar(lugar, destino);
};

/**
 * Tarjeta jerárquica de paradas cercanas. La más próxima va grande y con dos
 * acciones; las demás quedan en un botón compacto ("ver otras").
 */
function mostrarCercaCard(nodos, ref) {
  const cont = $("cerca-card");
  if (!cont) return;
  const rutables = (nodos || []).filter(esRutable);
  if (!rutables.length) {
    cont.classList.add("oculto");
    cont.innerHTML = "";
    estado.cercanos = [];
    return;
  }
  const centro = ref || estado.miUbicacion || estado.ultimoClic;
  const conDistancia = rutables
    .map((n) => ({
      nodo: n,
      distancia: centro
        ? distanciaMetros(centro.lat, centro.lon, n.lat, n.lon)
        : Number(n.distancia_metros) || Infinity,
    }))
    // Doble barrera: aunque la búsqueda trajera paradas lejanas, la tarjeta
    // nunca invita a caminar más allá del umbral.
    .filter(({ distancia }) => caminataEsRazonable(distancia))
    .sort((a, b) => a.distancia - b.distancia);
  if (!conDistancia.length) {
    cont.classList.add("oculto");
    cont.innerHTML = "";
    estado.cercanos = [];
    return;
  }
  estado.cercanos = conDistancia.map(({ nodo }) => nodo);
  const principal = conDistancia[0];
  const lejos = principal.distancia > 250;
  const lineas = lineasDeNodo(principal.nodo.id);
  const chips = lineas.slice(0, 3).map((l) =>
    `<span class="chip-linea" style="--linea:${colorLinea(l.id)}">${escapar(l.nombre)}</span>`).join("");
  const precision = estado.precisionUbicacion
    ? ` · ±${Math.round(estado.precisionUbicacion)} m`
    : "";

  cont.innerHTML =
    `<div class="cc-cab">` +
      `<span class="cc-eyebrow">${lejos ? "Estás lejos de la parada" : "Estás cerca de la parada"}</span>` +
      `<span class="cc-dist">${formatearDistancia(principal.distancia)}${precision} · 🚶 ${minutosCaminata(principal.distancia)} min</span>` +
    `</div>` +
    `<div class="cc-parada">` +
      `<span class="cc-ico" aria-hidden="true">🚏</span>` +
      `<span class="cc-info"><b>${escapar(nombreBase(principal.nodo))}</b>` +
      `${chips ? `<span class="cc-lineas">${chips}</span>` : ""}</span>` +
    `</div>` +
    `<div class="cc-acciones">` +
      `<button class="btn primario" type="button" onclick="elegirParadaBuscador(${principal.nodo.id}, 'origen')">` +
        `${lejos ? "🚏 Salgo desde esta parada" : "✅ Estoy en esta parada"}</button>` +
      `<button class="btn secundario" type="button" onclick="caminarAParada(${principal.nodo.id})">Ir hasta aquí</button>` +
    `</div>` +
    (conDistancia.length > 1
      ? `<button class="cc-otras" type="button" onclick="verParadasCercanas()">Ver otras ${conDistancia.length - 1} parada(s) cerca ›</button>`
      : "");
  cont.classList.remove("oculto");
}

window.verParadasCercanas = function () {
  const ref = estado.miUbicacion || estado.ultimoClic;
  abrirSelector({
    para: "origen",
    punto: ref,
    items: estado.cercanos,
    desdeMapa: true,
  });
};

window.caminarAParada = function (id) {
  const nodo = estado.nodos.find((n) => n.id === id) ||
    estado.cercanos.find((n) => n.id === id) ||
    (estado.selector.items || []).find((n) => n.id === id);
  if (!nodo) return;
  cerrarBuscador();
  asignarPunto(estado.origen ? "destino" : "origen", nodo);
  if (estado.origen && estado.destino) {
    calcularRuta();
  } else {
    toast(`Parada elegida: ${nombreBase(nodo)}. Ahora indica el otro punto.`, 4500, "exito");
    abrirSelector({ para: "destino" });
  }
};

function actualizarEstadoPlan() {
  const tieneOrigen = Boolean(estado.origen);
  const tieneDestino = Boolean(estado.destino);
  $("pp-1").classList.toggle("activo", !tieneOrigen);
  $("pp-1").classList.toggle("hecho", tieneOrigen);
  $("pp-2").classList.toggle("activo", tieneOrigen && !tieneDestino);
  $("pp-2").classList.toggle("hecho", tieneDestino);
  $("pp-3").classList.toggle("activo", tieneOrigen && tieneDestino);
  $("pp-3").classList.toggle("hecho", Boolean(estado.ruta));
  const btnCalcular = $("btn-calcular");
  if (btnCalcular) btnCalcular.disabled = !(tieneOrigen && tieneDestino);

  const pista = $("pista-plan");
  if (!tieneOrigen) {
    pista.innerHTML = estado.cercanos.length
      ? "Toca <b>Salgo desde esta parada</b> o elige otra parada cercana."
      : "Toca <b>Usar mi ubicación</b> y te mostraremos la parada más cercana.";
  } else if (!tieneDestino) {
    pista.innerHTML = "Elige a dónde vas. Si es un lugar (URU, Sabaneta…), te diremos en qué parada bajarte y cuánto caminar.";
  } else {
    pista.innerHTML = `Listo: <b>${escapar(nombreBase(estado.origen))}</b> → <b>${escapar(estado.destinoLugar ? estado.destinoLugar.nombre : nombreBase(estado.destino))}</b>.`;
  }
}

function pintarMarcadores() {
  if (marcadorOrigen) { mapa.removeLayer(marcadorOrigen); marcadorOrigen = null; }
  if (marcadorDestino) { mapa.removeLayer(marcadorDestino); marcadorDestino = null; }
  marcadoresWaypoints.forEach((m) => mapa.removeLayer(m));
  marcadoresWaypoints = [];
  if (estado.origen) {
    marcadorOrigen = L.marker([estado.origen.lat, estado.origen.lon], {
      icon: iconoOrigen, zIndexOffset: 600, draggable: true,
      title: "Arrastra para corregir tu punto de partida",
    })
      .addTo(mapa)
      .bindPopup(`<b>Origen</b><br>${escapar(nombreBase(estado.origen))}<br><small>Arrastra este pin para corregirlo.</small>`);
    marcadorOrigen.on("dragend", (evento) => {
      const punto = evento.target.getLatLng();
      colocarOrigenEnMapa(punto.lat, punto.lng, { nombre: "Origen ajustado en el mapa" });
    });
  }
  if (estado.destino) {
    marcadorDestino = L.marker([estado.destino.lat, estado.destino.lon], { icon: iconoDestino, zIndexOffset: 600 })
      .addTo(mapa).bindPopup(`<b>Destino</b><br>${escapar(nombreBase(estado.destino))}`);
  }
  estado.waypoints.forEach((w, i) => {
    marcadoresWaypoints.push(
      L.marker([w.lat, w.lon], { icon: iconoWaypoint, zIndexOffset: 580 })
        .addTo(mapa).bindPopup(`Intermedio ${i + 1}: ${escapar(nombreBase(w))}`)
    );
  });
  pintarPuntoOrigen();
}

function pintarPuntoOrigen() {
  capaPuntoOrigen.clearLayers();
  const punto = estado.origenPunto;
  if (!punto || !estado.origen) return;
  L.marker([punto.lat, punto.lon], {
    icon: L.divIcon({ className: "pin pin-origen-exacto", html: "📌", iconSize: [22, 22] }),
    zIndexOffset: 590,
  }).addTo(capaPuntoOrigen).bindPopup(
    `<b>Tu punto de partida</b><br><small>${escapar(punto.nombre || "Punto elegido en el mapa")}. ` +
    `Subes en ${escapar(nombreBase(estado.origen))}.</small>`
  );
}

/** Fija el origen en una coordenada real (pin arrastrado o toque del mapa).
 *  Busca la parada de subida y recalcula todo: marcadores, caminata inicial
 *  por calles reales y ruta. No deja líneas ni pines del punto anterior. */
async function colocarOrigenEnMapa(lat, lon, opciones = {}) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return;
  if (!puntoEnLimitesMapa(lat, lon)) {
    toast("Ese punto está fuera del área de Maracaibo disponible en el mapa.", 3500);
    return;
  }
  activarModoColocarOrigen(false);
  estado.ultimoClic = { lat, lon };
  estado.miUbicacion = { lat, lon };
  estado.precisionUbicacion = 0;
  estado.ubicacionFijadaManual = true;
  pintarMiUbicacion(lat, lon, 0);
  actualizarChipUbicacion();
  try {
    const { nodos } = await buscarParadasCerca(lat, lon, 12);
    const paradas = nodos.filter((n) => esRutable(n) && paradaEsCaminable(n, { lat, lon }));
    if (!paradas.length) {
      toast(
        `No hay paradas a ${formatearDistancia(LIMITE_CAMINATA_PARADA)} de ese punto. ` +
        "Prueba en otra cuadra o escribe el nombre de la avenida.",
        6000,
        "error"
      );
      return;
    }
    const punto = { lat, lon, nombre: opciones.nombre || "Punto elegido en el mapa" };
    asignarPunto("origen", paradas[0], { puntoExacto: punto });
    const metros = distanciaMetros(lat, lon, paradas[0].lat, paradas[0].lon);
    toast(
      `Origen fijado en el mapa. Subes en ${nombreBase(paradas[0])}` +
      (metros >= 25 ? ` y caminas ${formatearDistancia(metros)} por calles reales.` : "."),
      5500, "exito"
    );
  } catch (error) {
    toast("No se pudo fijar el origen: " + error.message, 5000, "error");
  }
}

function activarModoColocarOrigen(activar) {
  estado.modoColocarOrigen = Boolean(activar);
  const boton = $("btn-colocar-origen");
  if (boton) boton.classList.toggle("activo", estado.modoColocarOrigen);
  $("mapa").classList.toggle("modo-colocar-origen", estado.modoColocarOrigen);
  if (estado.modoColocarOrigen) {
    if (estado.mira.activa) activarMira(false);   // un solo modo de selección
    toast("Toca el mapa para fijar tu origen exacto. También puedes arrastrar el pin 🟢.", 5000);
  }
}

/* --------------------------------------------------------------------------
   Mira central: elegir zona/parada moviendo el mapa, sin GPS y sin tocar la
   pantalla en un punto concreto. La retícula queda fija en el área visible
   (por encima del panel), y el punto geográfico se lee bajo esa retícula.
   -------------------------------------------------------------------------- */

/** Coloca la retícula en el centro del mapa que realmente se ve (sin tapar
 *  el panel inferior ni el header) y devuelve su posición en el contenedor. */
function posicionMira() {
  const reticula = $("mira-reticula");
  const mapaEl = $("mapa");
  if (!reticula || !mapaEl) return null;
  const mr = mapaEl.getBoundingClientRect();
  const cab = $("topbar") ? $("topbar").getBoundingClientRect() : null;
  const hoja = $("hoja");
  const hr = hoja ? hoja.getBoundingClientRect() : null;
  let arriba = mr.top + 10;
  if (cab) arriba = Math.max(arriba, cab.bottom + 10);
  let abajo = mr.bottom - 10;
  // El panel (bottom sheet) tapa parte del mapa: la mira se ubica sobre él.
  if (hr && hr.height > 20 && hr.top > mr.top && hr.top < mr.bottom) {
    abajo = Math.min(abajo, hr.top - 12);
  }
  if (abajo - arriba < 150) abajo = Math.min(mr.bottom - 10, arriba + 150);
  const x = mr.width / 2;
  const y = Math.min(Math.max((arriba + abajo) / 2 - mr.top, arriba - mr.top), abajo - mr.top);
  reticula.style.left = `${x}px`;
  reticula.style.top = `${y}px`;
  return { x, y };
}

function puntoBajoMira() {
  const pos = posicionMira();
  if (!pos) return null;
  const latlng = mapa.containerPointToLatLng([pos.x, pos.y]);
  return { lat: latlng.lat, lon: latlng.lng };
}

/** Zona conocida más cercana al punto (Sabaneta, La Limpia…). Si el catálogo
 *  no tiene una zona, se usa el lugar reconocido más próximo como referencia. */
function zonaBajoMira(punto) {
  const lugares = (estado.catalogo || []).filter(
    (l) => l && Number.isFinite(l.lat) && Number.isFinite(l.lon) && l.nombre
  );
  if (!lugares.length) return null;
  const masCercano = (lista, penalizacion = 0) => {
    let mejor = null;
    for (const l of lista) {
      const metros = distanciaMetros(punto.lat, punto.lon, l.lat, l.lon) + penalizacion;
      if (!mejor || metros < mejor.metros) mejor = { nombre: l.nombre, metros };
    }
    return mejor && mejor.metros <= 1800 ? mejor : null;
  };
  const zonas = lugares.filter((l) => l.categoria === "ZONAS" ||
    ["ZONA", "SECTOR", "BARRIO", "PASEO"].includes(String(l.tipo || "").toUpperCase()));
  return masCercano(zonas) || masCercano(lugares, 400);
}

/** Referencia de calle/avenida/sector legible, sin coordenadas ni ruido de OSM. */
function textoDireccionMira(referencia) {
  return String(referencia || "")
    .replace(/\s*·\s*OSM\s+\w+\s+\d+.*$/i, "")
    .replace(/\s*·\s*datos abiertos OpenStreetMap.*$/i, "")
    .replace(/\s*·\s*referencia aproximada\s*$/i, "")
    .trim();
}

/** Dirección aproximada bajo la mira. Usa el catálogo local (calles, avenidas
 *  y sectores); si no hay nada cerca, devuelve un texto amigable en vez de
 *  coordenadas. */
function direccionBajoMira(punto, zona) {
  const sinDireccion = /datos abiertos OpenStreetMap|punto de inter[eé]s/i;
  let mejor = null;
  for (const lugar of estado.catalogo || []) {
    if (!lugar || !Number.isFinite(lugar.lat) || !Number.isFinite(lugar.lon)) continue;
    const referencia = textoDireccionMira(lugar.referencia);
    if (!referencia || sinDireccion.test(referencia)) continue;
    const metros = distanciaMetros(punto.lat, punto.lon, lugar.lat, lugar.lon);
    if (!mejor || metros < mejor.metros) {
      mejor = { referencia, nombre: lugar.nombre, metros };
    }
  }
  if (!mejor || mejor.metros > 1800) {
    return zona && zona.nombre
      ? `Dirección: ${zona.nombre}, Maracaibo (referencia aproximada)`
      : "Dirección: sin referencia de calle en este punto";
  }
  const cerca = mejor.nombre ? ` · cerca de ${mejor.nombre}` : "";
  return `Dirección: ${mejor.referencia}${cerca} (referencia aproximada)`;
}

function pintarMira() {
  const m = estado.mira;
  const zonaEl = $("mira-zona");
  const direccionEl = $("mira-direccion");
  const paradaEl = $("mira-parada");
  const confirmar = $("btn-mira-confirmar");
  if (!zonaEl) return;
  if (!m.punto) {
    zonaEl.textContent = "Mueve el mapa bajo la mira…";
    if (direccionEl) direccionEl.textContent = "Dirección: —";
    if (paradaEl) paradaEl.textContent = "Buscando la parada más cercana…";
    if (confirmar) confirmar.disabled = true;
    return;
  }
  zonaEl.textContent = m.zona
    ? `Zona: ${m.zona.nombre}` +
      (m.zona.metros >= 50 ? ` (a ${formatearDistancia(m.zona.metros)})` : "")
    : "Zona: sin nombre catalogado";
  if (direccionEl) {
    direccionEl.textContent = m.direccion || "Dirección: sin referencia de calle en este punto";
  }
  if (paradaEl) {
    if (m.cargando) paradaEl.textContent = "Buscando la parada más cercana…";
    else if (m.parada) {
      paradaEl.innerHTML = `Parada más cercana: <b>${escapar(nombreBase(m.parada))}</b>` +
        ` · ${formatearDistancia(m.metros)} a pie`;
    } else {
      paradaEl.textContent = "Sin parada caminable aquí. Mueve un poco el mapa.";
    }
  }
  if (confirmar) {
    confirmar.disabled = !m.parada;
    confirmar.textContent = m.para === "destino" ? "✅ Confirmar destino" : "✅ Confirmar origen";
  }
  const botones = [
    ["btn-mira-origen", "origen"], ["btn-mira-destino", "destino"],
  ];
  for (const [id, para] of botones) {
    const b = $(id);
    if (!b) continue;
    const activo = m.para === para;
    b.classList.toggle("activo", activo);
    b.setAttribute("aria-pressed", String(activo));
  }
}

async function cargarParadaMira(punto, seq) {
  const m = estado.mira;
  try {
    const { nodos } = await buscarParadasCerca(punto.lat, punto.lon, 1);
    if (!m.activa || seq !== m.seq) return;
    m.parada = nodos[0] || null;
    m.metros = m.parada ? distanciaMetros(punto.lat, punto.lon, m.parada.lat, m.parada.lon) : null;
  } catch (_) {
    if (!m.activa || seq !== m.seq) return;
    m.parada = null;
    m.metros = null;
  }
  m.cargando = false;
  pintarMira();
}

/** Se llama al mover el mapa. La zona y la dirección se actualizan ya;
 *  la consulta de paradas se agrupa para no saturar la API mientras arrastra. */
function actualizarMira(inmediato = false) {
  const m = estado.mira;
  if (!m.activa) return;
  const punto = puntoBajoMira();
  if (!punto) return;
  m.punto = punto;
  m.zona = zonaBajoMira(punto);
  m.direccion = direccionBajoMira(punto, m.zona);
  m.parada = null;
  m.metros = null;
  m.cargando = true;
  m.seq += 1;
  const seq = m.seq;
  pintarMira();
  clearTimeout(m.timer);
  m.timer = setTimeout(() => cargarParadaMira(punto, seq), inmediato ? 0 : 220);
}

function activarMira(activar, para) {
  const m = estado.mira;
  activar = Boolean(activar);
  clearTimeout(m.timer);
  m.activa = activar;
  m.punto = null;
  m.parada = null;
  m.metros = null;
  m.zona = null;
  m.direccion = "";
  m.seq += 1;
  if (activar) {
    activarModoColocarOrigen(false);
    m.para = para || (estado.origen && !estado.destino ? "destino" : "origen");
  }
  document.body.classList.toggle("mira-activa", activar);
  ["mira-reticula", "mira-panel"].forEach((id) => {
    const el = $(id);
    if (el) el.classList.toggle("oculto", !activar);
    if (el) el.setAttribute("aria-hidden", String(!activar));
  });
  ["btn-mira-top", "btn-mira-centro"].forEach((id) => {
    const b = $(id);
    if (!b) return;
    b.classList.toggle("activo", activar);
    b.setAttribute("aria-pressed", String(activar));
  });
  if (activar) {
    posicionMira();
    actualizarMira(true);
    toast("Arrastra el mapa bajo la mira: verás la zona, la dirección y la parada más cercana.", 4200);
  } else {
    pintarMira();
  }
}

async function confirmarMira() {
  const m = estado.mira;
  if (!m.activa || !m.punto) return;
  if (!m.parada) {
    toast("Aún no hay una parada caminable bajo la mira. Mueve el mapa un poco.", 4200, "error");
    return;
  }
  const parada = m.parada;
  const punto = {
    lat: m.punto.lat, lon: m.punto.lon,
    nombre: m.zona ? `Punto bajo la mira · ${m.zona.nombre}` : "Punto elegido con la mira",
  };
  const para = m.para;
  activarMira(false);
  if (para === "destino") {
    const lugar = {
      id: "mira-" + Date.now(), nombre: punto.nombre, tipo: "ZONA",
      categoria: "ZONAS", lat: punto.lat, lon: punto.lon,
      alias: [], referencia: "Elegido con la mira central", paradas: [parada],
    };
    asignarPunto("destino", parada, { lugar });
    toast(`Destino: ${punto.nombre}. Bajas en ${nombreBase(parada)}.`, 5200, "exito");
  } else {
    await colocarOrigenEnMapa(punto.lat, punto.lon, { nombre: punto.nombre });
  }
}

/** Abre el buscador con las paradas reales cercanas al punto de la mira. */
async function abrirParadasCerca(punto, para, desdeMira = false) {
  abrirSelector({
    para, punto, desdeMapa: true, desdeMira, items: [], cargando: true,
  });
  try {
    const { nodos } = await buscarParadasCerca(punto.lat, punto.lon, 10);
    logAccion("mapa.paradas_cercanas", { total: nodos.length, origen: "mira" });
    estado.selector.items = nodos;
    $("lb-subtitulo").textContent = nodos.length
      ? `Paradas cerca de la mira (${nodos.length})` : "Sin paradas cerca de este punto";
    renderBusqueda();
  } catch (error) {
    logAccion("mapa.error_paradas", { mensaje: error && error.message }, "error");
    estado.selector.items = null;
    toast("No se pudieron cargar las paradas cercanas: " + error.message, 5000, "error");
    renderBusqueda();
  }
}

function verParadasMira() {
  const m = estado.mira;
  if (!m.activa || !m.punto) return;
  const punto = { ...m.punto }, para = m.para;
  activarMira(false);
  abrirParadasCerca(punto, para, true);
}

mapa.on("move", () => { if (estado.mira.activa) actualizarMira(false); });
mapa.on("moveend", () => { if (estado.mira.activa) actualizarMira(true); });
window.addEventListener("resize", () => { if (estado.mira.activa) actualizarMira(true); });
if (window.ResizeObserver && $("hoja")) {
  new ResizeObserver(() => { if (estado.mira.activa) actualizarMira(true); }).observe($("hoja"));
}

function pintarMiUbicacion(lat, lon, precision, grados = null) {
  const punto = acotarALimitesMapa(lat, lon);
  if (!punto) return marcadorYo;
  const latP = punto.lat, lonP = punto.lon;
  const rumbo = Number.isFinite(grados) ? grados : rumboUsuarioActual(latP, lonP);
  const detalle = precision && precision > 0
    ? ` (±${Math.round(precision)} m${precision > UMBRAL_PRECISION_APROXIMADA ? ", aproximada" : ""})`
    : " (estimada)";
  const fuera = !puntoEnLimitesMapa(lat, lon);
  const contenido = fuera ? `Ubicación fuera del área operativa${detalle}` : `Estás aquí${detalle}`;

  // Reutilizamos el marker: `clearLayers()` en cada lectura GPS hacía parpadear
  // el punto y borraba cualquier otro indicador de la misma capa.
  if (marcadorYo && capaYo.hasLayer(marcadorYo)) {
    marcadorYo.setLatLng([latP, lonP]);
    marcadorYo.setIcon(iconoYo(rumbo));
    marcadorYo.setPopupContent(contenido);
  } else {
    marcadorYo = L.marker([latP, lonP], {
      icon: iconoYo(rumbo), zIndexOffset: 1000, pane: "navCursor", interactive: false,
    }).addTo(capaYo).bindPopup(contenido);
  }

  if (circuloPrecisionYo && capaYo.hasLayer(circuloPrecisionYo)) {
    circuloPrecisionYo.setLatLng([latP, lonP]);
    circuloPrecisionYo.setRadius(Math.min(precision || 0, 250));
  } else {
    circuloPrecisionYo = L.circle([latP, lonP], {
      pane: "navCursor", interactive: false,
      radius: Math.min(precision || 0, 250),
      color: "#29B6F6", weight: 1, fillColor: "#29B6F6", fillOpacity: 0.12,
    }).addTo(capaYo);
  }
  return marcadorYo;
}

// ------------------------------------------- tocar el mapa = paradas cerca
mapa.on("click", (evento) => {
  // En modo mira el toque no elige nada: manda la retícula, no el dedo.
  if (estado.mira.activa) return;
  const lat = evento.latlng.lat, lon = evento.latlng.lng;
  if (!puntoEnLimitesMapa(lat, lon)) {
    toast("Ese punto está fuera del área de Maracaibo disponible en el mapa.", 3500);
    return;
  }
  estado.ultimoClic = { lat, lon };
  if (estado.modoColocarOrigen) {
    colocarOrigenEnMapa(lat, lon, { nombre: "Origen tocado en el mapa" });
    return;
  }
  const para = !estado.origen ? "origen" : (!estado.destino ? "destino" : "destino");
  abrirParadasCerca(estado.ultimoClic, para);
});

// ------------------------------------------------------------ rutas y tarifa
async function calcularRuta() {
  if (!estado.origen || !estado.destino) {
    toast("Elige primero tu origen y tu destino.");
    actualizarEstadoPlan();
    return;
  }
  if (estado.nav.activa) cerrarNavegacion();
  capaRuta.clearLayers();
  $("ruta-vacio").classList.add("oculto");
  $("ruta-contenido").classList.remove("oculto");

  const origenId = estado.origen.id, destinoId = estado.destino.id;
  try {
    const t0 = Date.now();
    const datos = await pedirJson("/calcular-ruta", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        origen_id: origenId,
        destino_id: destinoId,
        waypoints: estado.waypoints.map((w) => w.id),
        preferencia_seguridad: estado.perfil === "segura",
      }),
    });
    logAccion("backend.ruta_recibida", {
      origen_id: origenId, destino_id: destinoId,
      duracion_ms: Date.now() - t0,
      id_peticion: estado.backend.requestId,
      fuente_datos: estado.backend.origenDatos,
      encontrada: datos.encontrada,
      nodos_ruta: datos.nodos_ruta || [],
      tramos: (datos.tramos_ruta || []).map((t) => ({
        id: t.tramo_id, modo: t.modo, linea: t.linea_nombre,
        origen: t.origen_id, destino: t.destino_id, vertices: (t.coords || []).length,
      })),
      tiempo_min: datos.distancia_total_min,
      tarifa_bs: datos.tarifa_total_bolivares,
    });
    const tieneCalles = await enriquecerRutaConCalles(datos);
    logAccion("ruta.geometria", {
      con_geometria: tieneCalles,
      tramos: (datos.tramos_ruta || []).map((t) => ({
        id: t.tramo_id, modo: t.modo,
        vertices: (t.coordsViales || []).length,
        fuente: t.fuenteGeometria || "pie-red",
        sin_geometria: Boolean(t.sinGeometriaVial || t.sinGeometriaPeatonal),
      })),
      avisos: estado.avisosEnrutamiento.slice(),
    });
    estado.rutaBus = datos;
    estado.rutaPie = null;
    estado.modoViaje = "bus";
    estado.ruta = datos;
    actualizarFocoRuta();
    if (!tieneCalles) {
      toast("Ruta lista. Faltó geometría vial: revisa el aviso en el panel; no se dibujaron líneas falsas.", 5000, "error");
    }
    dibujarRuta(datos);
    pintaRuta(datos);
    // La tarjeta verde se recalcula con la geometría ya enriquecida: nunca
    // debe conservar la distancia en recta del punto anterior.
    pintarDestinoLugar();
    actualizarEstadoPlan();
    if (window.matchMedia("(min-width: 900px)").matches) {
      // En escritorio el panel lateral no debe tapar el mapa una vez calculada
      // la ruta: se guarda la vista limpia y se ofrece la tarjeta para volver.
      $("hoja").classList.add("oculto");
      $("hoja").classList.remove("compacta");
      mostrarTarjetaRuta(datos);
    } else {
      $("hoja").classList.remove("oculto", "compacta");
      seleccionarPanel("rutas");
      ocultarTarjetaRuta();
    }
  } catch (error) {
    logAccion("backend.ruta_error", {
      origen_id: origenId, destino_id: destinoId,
      mensaje: error && error.message,
      estado_http: error && error.status,
      id_peticion: error && error.requestId,
      conectado: estado.backend.conectado,
    }, "error");
    const avisos = $("advertencias");
    if (avisos) {
      avisos.innerHTML =
        `<div class="aviso aviso-enrutamiento">🔌 No se pudo obtener la ruta del backend. ` +
        `No se muestran datos locales de respaldo. ` +
        `${error && error.status ? `HTTP ${escapar(String(error.status))}. ` : ""}` +
        `${error && error.requestId ? `ID ${escapar(String(error.requestId))}. ` : ""}` +
        `Revisa la conexión e inténtalo de nuevo.</div>`;
    }
    toast("Sin ruta: " + error.message, 6000, "error");
  }
}

/** Ancla visualmente el trazo de bus: sin estos pines el extremo de la línea
 *  parece flotar en el aire (era el reporte: "empieza desconectado cerca de
 *  Av. 45" y "se corta sin llegar a LUZ"). Los extremos se toman de la misma
 *  geometría que se dibuja, así que siempre coinciden con la polilínea. */
function pintarMarcadoresDeParadas(datos) {
  const tramos = (datos.tramos_ruta || []).filter(
    (t) => t.modo === "AUTOBUS" && coordsTramoDibujables(t).length >= 2
  );
  if (!tramos.length) return;

  const marcar = (coord, html, clase, texto) => {
    if (!Array.isArray(coord) || coord.length < 2) return;
    L.marker([coord[0], coord[1]], {
      pane: "rutaActiva", zIndexOffset: 780,
      icon: L.divIcon({
        className: "pin pin-parada " + clase,
        html, iconSize: [24, 24], iconAnchor: [12, 12],
      }),
    }).addTo(capaRuta).bindPopup(texto);
  };

  const primero = tramos[0];
  const ultimo = tramos[tramos.length - 1];
  const linea = primero.linea_nombre
    || (primero.linea_id != null ? (lineaInfo(primero.linea_id)?.nombre || "") : "");
  marcar(
    coordsTramoDibujables(primero)[0], "🚏", "clave-embarque",
    `<b>Sube aquí</b><br>${escapar(nombreNodo(primero.origen_id))}` +
    (linea ? `<br><small>Ruta ${escapar(linea)}</small>` : "")
  );
  marcar(
    coordsTramoDibujables(ultimo).slice(-1)[0], "⬇️", "clave-bajada",
    `<b>Bájate aquí</b><br>${escapar(nombreNodo(ultimo.destino_id))}`
  );

  // Transbordos: solo cuando cambia la línea (los tramos consecutivos de una
  // misma línea son un solo viaje y no deben parecer dos bajadas).
  for (let i = 1; i < tramos.length; i++) {
    const anterior = tramos[i - 1], siguiente = tramos[i];
    if (anterior.linea_id === siguiente.linea_id) continue;
    if (anterior.destino_id !== siguiente.origen_id) continue;
    marcar(
      coordsTramoDibujables(siguiente)[0], "🔄", "clave-transbordo",
      `<b>Cambia de bus aquí</b><br>${escapar(nombreNodo(anterior.destino_id))}`
    );
  }
}

function puntoCercaDePolilinea(punto, coords, metros = 25) {
  if (!Array.isArray(punto) || !Array.isArray(coords)) return false;
  return coords.some((c) => Array.isArray(c) &&
    distanciaMetros(punto[0], punto[1], c[0], c[1]) <= metros);
}

function dibujarRuta(datos) {
  capaRuta.clearLayers();
  const trazosPie = [];
  (datos.tramos_ruta || []).forEach((t) => {
    // Nunca dibujar la LINESTRING esquemática de 2 puntos de un tramo PIE.
    const coords = coordsTramoDibujables(t);
    if (coords.length < 2) return;
    const enBus = t.modo === "AUTOBUS";
    if (!enBus) trazosPie.push(coords);
    const color = enBus ? colorLinea(t.linea_id) : COLOR_PIE;
    // `interactive: false` es clave: el pane rutaActiva está por encima del
    // marker pane (650 vs 600). Sin esto, la línea del tramo a pie tapa el pin
    // 🟢 del origen y el usuario no puede arrastrarlo para corregirlo.
    if (enBus) {
      L.polyline(coords, {
        pane: "rutaActiva", className: "ruta-base", interactive: false,
        color: "#0B1024", weight: 10, opacity: 0.8, lineCap: "round",
      }).addTo(capaRuta);
    }
    L.polyline(coords, {
      pane: "rutaActiva", className: enBus ? "ruta-bus" : "ruta-pie",
      interactive: false,
      color, weight: enBus ? 6 : 4, opacity: enBus ? 1 : 0.9,
      dashArray: enBus ? null : "2 9", lineCap: "round",
    }).addTo(capaRuta);
    if ((t.nivel_peligro_zona || 0) >= 4) {
      L.polyline(coords, {
        pane: "rutaActiva", interactive: false,
        color: "#FF5252", weight: 10, opacity: 0.4, dashArray: "2 8",
      }).addTo(capaRuta);
    }
  });
  pintarMarcadoresDeParadas(datos);
  if (estado.origenPunto && estado.origen) {
    const geo = estado.geometriasViales.inicial;
    // En modo "solo a pie" el tramo PIE ya cubre toda la caminata: volver a
    // dibujar este acceso superpuesto era una de las colas azules del mapa.
    const solapado = esGeometriaReal(geo) && trazosPie.some((cs) =>
      puntoCercaDePolilinea(geo.desde, cs) && puntoCercaDePolilinea(geo.hacia, cs));
    if (esGeometriaReal(geo) && distanciaInicialEsActual(geo) && !solapado) {
      L.polyline(limpiarPolilinea(geo.coords), {
        pane: "rutaActiva", className: "ruta-pie", interactive: false,
        color: COLOR_PIE, weight: 4, opacity: 0.9, dashArray: "2 9",
      }).addTo(capaRuta);
    }
  }
  if (estado.destinoLugar && estado.destino) {
    const lugar = estado.destinoLugar;
    const geo = estado.geometriasViales.final;
    const solapado = esGeometriaReal(geo) && trazosPie.some((cs) =>
      puntoCercaDePolilinea(geo.desde, cs) && puntoCercaDePolilinea(geo.hacia, cs));
    // Sin geometría verificada no se traza nada: solo el marcador del destino
    // y el aviso correspondiente en el panel.
    if (esGeometriaReal(geo) && distanciaFinalEsActual(geo) && !solapado) {
      L.polyline(limpiarPolilinea(geo.coords), {
        pane: "rutaActiva", className: "ruta-pie", interactive: false,
        color: COLOR_PIE, weight: 4, opacity: 0.9, dashArray: "2 9",
      }).addTo(capaRuta);
    }
    const distancia = distanciaCaminataFinal();
    L.marker([lugar.lat, lugar.lon], {
      pane: "rutaActiva",
      icon: L.divIcon({ className: "pin lugar", html: "🏁", iconSize: [24, 24] }),
      zIndexOffset: 700,
    }).addTo(capaRuta).bindPopup(
      `<b>${escapar(lugar.nombre)}</b><br>` +
      `<small>${distancia >= 25
        ? `Bájate en ${escapar(nombreBase(estado.destino))} y camina ${formatearDistancia(distancia)}.`
        : "La parada está en el destino."}</small>`
    );
  }
  if (capaRuta.getLayers().length) {
    try { mapa.fitBounds(capaRuta.getBounds(), { padding: [40, 40] }); } catch (_) {}
  }
  // Con ruta calculada mostramos menos referentes: el mapa queda limpio y
  // las calles/sectores siguen disponibles en el buscador y en los pasos.
  pintarPOIs();
}

// Agrupa tramos consecutivos del mismo modo/línea en "tramos del viaje".
function construirPasos(datos) {
  // Los tramos PIE sin geometría real se conservan como paso informativo,
  // pero con `coords: []`: la navegación no debe dibujar una recta falsa.
  const tramos = (datos.tramos_ruta || [])
    .filter((t) => coordsTramoDibujables(t).length >= 2 || t.modo === "PIE");
  if (!tramos.length) {
    return [{
      icono: "📍",
      titulo: "Partida y llegada en el mismo punto",
      detalle: "No hay tramos que recorrer.",
      meta: "",
      coords: [],
      modo: "PIE",
    }];
  }

  const grupos = [];
  for (const t of tramos) {
    const ultimo = grupos[grupos.length - 1];
    const mismoGrupo = ultimo
      && ultimo.modo === t.modo
      && (t.modo === "PIE" || ultimo.linea_id === t.linea_id);
    if (mismoGrupo) {
      ultimo.tramos.push(t);
      ultimo.coords.push(...coordsTramoDibujables(t).slice(1));
    } else {
      grupos.push({
        modo: t.modo, linea_id: t.linea_id, linea_nombre: t.linea_nombre,
        tramos: [t], coords: [...coordsTramoDibujables(t)],
      });
    }
  }

  const pasos = grupos.map((g, iGrupo) => {
    const inicioId = g.tramos[0].origen_id ?? null;
    const finId = g.tramos[g.tramos.length - 1].destino_id ?? null;
    const finNombre = finId != null
      ? nombreNodo(finId)
      : (g.modo === "PIE" ? "tu destino" : "la próxima parada");
    const inicioNombre = inicioId != null
      ? nombreNodo(inicioId)
      : (g.modo === "AUTOBUS" ? "la parada de origen" : "tu ubicación");
    // Una sola fuente de verdad: distanciaTramo/tiempoTramo para cada modo.
    // El tiempo a pie se recalcula siempre con VELOCIDAD_CAMINATA (4,5 km/h).
    let distancia = g.tramos.reduce((s, t) => s + distanciaTramo(t), 0);
    if (!distancia) distancia = distanciaPolilinea(g.coords);
    const tiempo = g.tramos.reduce((s, t) => s + tiempoTramo(t), 0);
    const vias = g.tramos.map(viaTramo).filter(Boolean);
    const viaPrincipal = vias.map(nombreViaLegible).find(Boolean) || "";
    const nombreRuta = g.linea_nombre || (g.linea_id != null ? (lineaInfo(g.linea_id)?.nombre || "") : "");
    // El primer tramo a pie no es "conexión peatonal": es la caminata hacia la
    // parada donde se aborda la primera ruta. Guardamos ese contexto para que
    // el banner y el panel digan exactamente a dónde caminar.
    const grupoBus = grupos[iGrupo + 1];
    const esCaminataInicial = iGrupo === 0 && g.modo === "PIE" && grupoBus?.modo === "AUTOBUS";
    const lineaSiguiente = grupoBus?.linea_nombre
      || (grupoBus?.linea_id != null ? (lineaInfo(grupoBus.linea_id)?.nombre || "") : "");
    // Un solo pasaje por ABORDAJE: US$ 0,50 (tarifa legal de Maracaibo),
    // independientemente de la línea. Con Pase Libre el coste es Bs 0.
    const tarifaBs = g.modo === "AUTOBUS" ? PASAJE_BS : 0;
    const tarifaUsd = g.modo === "AUTOBUS" ? PASAJE_USD : 0;

    if (g.modo === "AUTOBUS") {
      // "Hacia" es el destino de la línea (la parada de bajada), no el nombre
      // de la ruta: ese ya se muestra en el título y en la pastilla del bus.
      const hacia = finNombre;
      return {
        icono: "🚌",
        titulo: `En bus · Ruta ${nombreRuta || "verificada"}`,
        detalle: `Sube en ${inicioNombre}. Bájate en ${finNombre}.`,
        meta: [tiempo ? `≈ ${minutos(tiempo)}` : null,
          tarifaBs ? formatearTarifa(tarifaBs, tarifaUsd) : null]
          .filter(Boolean).join(" · "),
        coords: g.coords,
        modo: g.modo,
        linea_id: g.linea_id,
        linea_nombre: nombreRuta,
        hacia,
        viaPrincipal: viaPrincipal || hacia,
        distanciaMetros: distancia,
        paradasTotales: g.tramos.length,
        bajada: finNombre,
        bajadaId: finId,
        destinoNombre: finNombre,
      };
    }
    const sinGeometria = !g.coords.length;
    const destinoTxt = esCaminataInicial ? `la parada ${finNombre}` : finNombre;
    return {
      icono: "🚶",
      titulo: sinGeometria
        ? `Camina ${formatearDistancia(distancia)} hacia ${destinoTxt} · calles no disponibles`
        : `Camina ${formatearDistancia(distancia)} hacia ${destinoTxt}${viaPrincipal ? ` por ${viaPrincipal}` : ""}`,
      detalle: sinGeometria
        ? `No se pudo trazar el acceso por calles reales hacia ${finNombre}.`
        : esCaminataInicial
          ? (lineaSiguiente
            ? `Subes a la Ruta ${lineaSiguiente} en ${finNombre}.`
            : `Ahí está la parada donde subes.`)
          : `Hacia ${finNombre}.`,
      meta: [tiempo ? `≈ ${minutos(tiempo)}` : null, "a pie"].filter(Boolean).join(" · "),
      coords: g.coords,
      modo: g.modo,
      viaPrincipal,
      distanciaMetros: distancia,
      destinoNombre: finNombre,
      sinGeometria,
      esCaminataInicial,
      paradaNombre: esCaminataInicial ? finNombre : null,
      lineaNombre: esCaminataInicial ? lineaSiguiente : "",
    };
  });

  // El backend enruta hasta una parada. Si el usuario eligió un LUGAR
  // (URU, Sabaneta…), añadimos el tramo final a pie y decimos exactamente
  // dónde bajarse. Así la guía no termina en una parada sin contexto.
  const lugar = estado.destinoLugar;
  if (lugar && estado.destino) {
    const parada = estado.destino;
    const caminata = distanciaCaminataFinal();
    const ultimoPaso = pasos[pasos.length - 1];
    if (ultimoPaso && ultimoPaso.modo === "AUTOBUS") {
      ultimoPaso.bajada = nombreBase(parada);
      ultimoPaso.caminataFinal = caminata;
      ultimoPaso.lugarNombre = lugar.nombre;
    }
    const geoFinal = estado.geometriasViales.final;
    const conCalles = esGeometriaReal(geoFinal) && distanciaFinalEsActual(geoFinal);
    const coordsFinal = conCalles ? geoFinal.coords : [];
    const caminataVial = caminata;
    const viaFinal = conCalles ? (geoFinal.vias?.[0] || "calles locales") : "";
    const hayBus = pasos.some((p) => p.modo === "AUTOBUS");
    if (caminataVial >= 25) {
      pasos.push({
        icono: "🚶",
        titulo: conCalles
          ? `Camina ${formatearDistancia(caminataVial)} hacia ${lugar.nombre}`
          : `Camina ${formatearDistancia(caminataVial)} · calles no disponibles`,
        detalle: conCalles
          ? (hayBus
            ? `Bájate en ${nombreBase(parada)} y camina ${formatearDistancia(caminataVial)} hacia ${lugar.nombre}.`
            : `Desde ${nombreBase(parada)} camina ${formatearDistancia(caminataVial)} por calles locales hacia ${lugar.nombre}.`)
          : `El destino está marcado en el mapa. No se pudo trazar el acceso por calles reales.`,
        meta: `≈ ${minutosCaminata(caminataVial)} min · a pie`,
        coords: coordsFinal,
        modo: "PIE",
        viaPrincipal: viaFinal,
        distanciaMetros: caminataVial,
        destinoNombre: lugar.nombre,
        esCaminataFinal: true,
        sinGeometria: !conCalles,
      });
    }
    pasos.push({
      icono: "🏁",
      titulo: `Llegaste a ${lugar.nombre}`,
      detalle: `${hayBus ? `Bájate en ${nombreBase(parada)}.` : "Llegaste caminando."} Fin del recorrido.`,
      meta: lugar.referencia || "",
      coords: [],
      modo: "FIN",
      destinoNombre: lugar.nombre,
    });
    return pasos;
  }

  if (estado.destino) {
    pasos.push({
      icono: "🏁",
      titulo: `Llegaste a ${nombreBase(estado.destino)}`,
      detalle: "Fin del recorrido. Revisa que sea la parada correcta.",
      meta: "",
      coords: [],
      modo: "FIN",
      destinoNombre: nombreBase(estado.destino),
    });
  }
  return pasos;
}

function distanciaPolilinea(coords) {
  let total = 0;
  for (let i = 1; i < coords.length; i++) {
    total += distanciaMetros(coords[i - 1][0], coords[i - 1][1], coords[i][0], coords[i][1]);
  }
  return total;
}

/**
 * Proyección equirectangular de un punto sobre una polilínea [lat, lon].
 * Devuelve el punto más cercano, el índice de tramo, la distancia perpendicular
 * (para detectar desvíos), la fracción recorrida y los metros que faltan.
 */
function proyectarEnPolilinea(lat, lon, coords) {
  if (!Array.isArray(coords) || coords.length < 2) return null;
  const R = 6371000;
  const rad = (g) => (g * Math.PI) / 180;
  const k = R * Math.cos(rad(lat));
  const px = lon * k;
  const py = lat * R;
  const longitudes = [];
  let total = 0;
  for (let i = 0; i < coords.length; i++) {
    if (i > 0) {
      total += distanciaMetros(coords[i - 1][0], coords[i - 1][1], coords[i][0], coords[i][1]);
    }
    longitudes.push(total);
  }
  if (!total) return null;

  let mejor = null;
  for (let i = 0; i < coords.length - 1; i++) {
    const ax = coords[i][1] * k, ay = coords[i][0] * R;
    const bx = coords[i + 1][1] * k, by = coords[i + 1][0] * R;
    const dx = bx - ax, dy = by - ay;
    const norma = dx * dx + dy * dy;
    if (!norma) continue;
    const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / norma));
    const punto = [
      coords[i][0] + t * (coords[i + 1][0] - coords[i][0]),
      coords[i][1] + t * (coords[i + 1][1] - coords[i][1]),
    ];
    const fuera = distanciaMetros(lat, lon, punto[0], punto[1]);
    const acumulado = longitudes[i] + t * (longitudes[i + 1] - longitudes[i]);
    if (!mejor || fuera < mejor.distanciaFuera) {
      mejor = {
        punto,
        indice: i,
        fraccion: total ? acumulado / total : 0,
        distanciaFuera: fuera,
        restante: Math.max(0, total - acumulado),
        rumbo: rumbo(punto[0], punto[1], coords[i + 1][0], coords[i + 1][1]),
      };
    }
  }
  return mejor;
}

function pintaRuta(datos) {
  // Los avisos son importantes, pero no deben tapar la indicación principal.
  // En móvil se muestran como un resumen plegable de una sola línea.
  const listaAvisos = datos.advertencias || [];
  const avisosGeo = estado.avisosEnrutamiento || [];
  const bloques = [];
  if (avisosGeo.length) {
    // Los fallos de enrutamiento van siempre visibles: explican por qué no
    // hay línea punteada y evitan que se interprete como ruta incompleta.
    bloques.push(
      `<div class="aviso aviso-enrutamiento">⚠️ Error de enrutamiento: ` +
      `${avisosGeo.map((a) => escapar(a)).join("<br>⚠️ ")}</div>`
    );
  }
  if (listaAvisos.length) {
    const avisos = listaAvisos.map((a) => `<div class="aviso">⚠️ ${escapar(a)}</div>`);
    bloques.push(
      `<details class="avisos-ruta">` +
      `<summary>⚠️ ${listaAvisos.length} aviso${listaAvisos.length === 1 ? "" : "s"} de seguridad</summary>` +
      `<div class="avisos-cuerpo">${avisos.join("")}</div>` +
      `</details>`
    );
  } else if (datos.perfil === "segura" && !avisosGeo.length) {
    bloques.push(
      `<div class="nota-segura">🛡️ Ruta sin zonas de cuidado (riesgo máximo ${datos.nivel_riesgo_max}/5).</div>`
    );
  }
  $("advertencias").innerHTML = bloques.join("");
  renderAvisoPie();

  const pie = (datos.tramos_ruta || [])
    .filter((t) => t.modo === "PIE")
    .reduce((s, t) => s + distanciaTramo(t), 0)
    + (estado.origenPunto && estado.origen ? distanciaCaminataInicial() : 0)
    + (estado.destinoLugar && estado.destino ? distanciaCaminataFinal() : 0);
  const bus = (datos.tramos_ruta || [])
    .filter((t) => t.modo === "AUTOBUS")
    .reduce((s, t) => s + distanciaTramo(t), 0);
  const recorrido = [
    pie ? `🚶 ${formatearDistancia(pie)} a pie` : null,
    bus ? `🚌 ${formatearDistancia(bus)} en bus` : null,
  ].filter(Boolean).join(" · ");

  const nombreDestino = estado.destinoLugar
    ? estado.destinoLugar.nombre
    : nombreBase(estado.destino);
  const nombreOrigen = estado.origenPunto
    ? estado.origenPunto.nombre : nombreBase(estado.origen);
  const tiempoMin = tiempoTotalRuta(datos);
  const llegada = new Date(Date.now() + (Number(tiempoMin) || 0) * 60000);
  const etaTxt = Number(tiempoMin) > 0
    ? ` · Llegas a las <b>${escapar(llegada.toLocaleTimeString("es-VE", { hour: "2-digit", minute: "2-digit" }))}</b>`
    : "";
  const boletoRuta = datosBoletoRuta(datos);
  $("ruta-resumen").innerHTML =
    `<b>${escapar(nombreOrigen)}</b> → <b>${escapar(nombreDestino)}</b><br>` +
    `⏱️ Tiempo total: <b>${minutos(tiempoMin)}</b>${etaTxt}` +
    ` · 💵 ${formatearTarifa(boletoRuta.totalBs, boletoRuta.totalUsd)}` +
    ` · 🚌 ${boletoRuta.abordajes} abordaje(s)` +
    (recorrido ? `<br><small>${recorrido}</small>` : "") +
    `<br><small>Perfil: ${datos.perfil === "segura" ? "🛡️ Más segura" : "⚡ Más rápida"} · riesgo máx ${datos.nivel_riesgo_max}/5</small>` +
    `<br><small>${estado.geometriasViales.activa
      ? "🛣️ Trazado sobre calles reales de Maracaibo"
      : "⚠️ Sin geometría vial verificada: no se dibujaron líneas directas"}</small>`;

  // Pintamos el coste respetando la forma de pago elegida (contado por defecto).
  actualizarFormaPago();
  pintarSelectorModos();
  const pasos = construirPasos(datos);
  // Priorizamos el paso que el usuario ejecuta ahora: caminar a la parada,
  // tomar el bus o bajarse. La lista completa queda en un <details> cerrado.
  const pasoActual = pasos.find((p) => p.esCaminataInicial)
    || pasos.find((p) => Array.isArray(p.coords) && p.coords.length)
    || pasos[0];
  const contPasoActual = $("paso-actual");
  if (contPasoActual) {
    contPasoActual.innerHTML = pasoActual
      ? `<span class="pa-icono" aria-hidden="true">${escapar(pasoActual.icono || "🚶")}</span>` +
        `<span class="pa-cuerpo">` +
        `<span class="pa-eyebrow">Ahora · paso 1 de ${pasos.length}</span>` +
        `<span class="pa-titulo">${escapar(pasoActual.titulo)}</span>` +
        `<span class="pa-detalle">${escapar(pasoActual.detalle)}</span>` +
        `</span>`
      : "";
  }
  const ultimoBus = [...pasos].reverse().find((p) => p.modo === "AUTOBUS" && p.bajada);
  const caminataFinal = pasos.find((p) => p.esCaminataFinal);
  const contBajada = $("ruta-bajada");
  if (estado.destinoLugar && (ultimoBus || caminataFinal)) {
    const distancia = distanciaCaminataFinal();
    contBajada.innerHTML =
      `<div class="rb-eyebrow">${ultimoBus ? "🚌 Bájate en esta parada" : "🚶 Todo el trayecto es a pie"}</div>` +
      (ultimoBus ? `<div class="rb-parada">${escapar(ultimoBus.bajada)}</div>` : "") +
      (distancia >= 25
        ? `<div class="rb-caminata">🚶 Camina <b>${formatearDistancia(distancia)}</b> hacia <b>${escapar(estado.destinoLugar.nombre)}</b></div>`
        : `<div class="rb-caminata">La parada está en <b>${escapar(estado.destinoLugar.nombre)}</b>. Llegaste.</div>`);
    contBajada.classList.remove("oculto");
  } else if (ultimoBus) {
    contBajada.innerHTML =
      `<div class="rb-eyebrow">🚌 Bájate en esta parada</div>` +
      `<div class="rb-parada">${escapar(ultimoBus.bajada)}</div>` +
      `<div class="rb-caminata">Ahí termina tu viaje en bus.</div>`;
    contBajada.classList.remove("oculto");
  } else {
    contBajada.classList.add("oculto");
    contBajada.innerHTML = "";
  }

  const detalle = $("detalle-pasos");
  if (detalle) {
    detalle.open = false;
    const resumen = detalle.querySelector("summary");
    if (resumen) resumen.textContent = `Ver los ${pasos.length} pasos del viaje`;
  }

  $("ruta-pasos").innerHTML = pasos.map((p, i) => `
    <li class="paso-ruta ${p.modo === "AUTOBUS" ? "en-bus" : ""}">
      <span class="paso-ruta-icono" aria-hidden="true">${p.icono}</span>
      <span class="paso-ruta-texto">
        <b>${i + 1}. ${escapar(p.titulo)}</b>
        <span>${escapar(p.detalle)}</span>
        ${p.meta ? `<small>${escapar(p.meta)}</small>` : ""}
      </span>
    </li>`).join("");
}

// ---------------------------- selector de modo / estimación rápida --------
function pintarSelectorModos() {
  if (!estado.origen || !estado.destino) return;
  // Las estimaciones de cada modo se leen SIEMPRE de su propia ruta: al
  // cambiar de modo durante la navegación `estado.ruta` apunta a la otra.
  const datos = estado.rutaBus || estado.ruta;
  if (!datos) return;
  const tramos = datos.tramos_ruta || [];
  const pie = tramos.filter((t) => t.modo === "PIE").reduce((s, t) => s + distanciaTramo(t), 0);
  const bus = tramos.filter((t) => t.modo === "AUTOBUS").reduce((s, t) => s + distanciaTramo(t), 0);
  // La vía principal es la calle que devolvió el enrutador; si no hay geometría
  // vial, mostramos el nombre de la línea como referencia.
  const calle = tramos.map((t) => nombreViaLegible(viaTramo(t))).find(Boolean);
  const linea = tramos.find((t) => t.modo === "AUTOBUS" && t.linea_nombre)?.linea_nombre;
  const via = calle || linea || "calles de Maracaibo";

  $("modo-bus-tiempo").textContent = minutos(tiempoTotalRuta(datos));
  $("modo-bus-detalle").textContent =
    `${formatearDistancia(distanciaTotalRuta(datos))} · vía ${via}`;

  // Si ya calculamos la ruta peatonal, mostramos su distancia y calle reales.
  // Mientras tanto usamos la recta sin el invento del 30% de más.
  const tramoPie = estado.rutaPie?.tramos_ruta?.[0];
  const inicioPie = estado.origenPunto
    ? [estado.origenPunto.lat, estado.origenPunto.lon]
    : [estado.origen.lat, estado.origen.lon];
  const distPie = tramoPie
    ? distanciaTramo(tramoPie)
    : distanciaMetros(inicioPie[0], inicioPie[1], estado.destino.lat, estado.destino.lon);
  const minPie = tramoPie
    ? tiempoTotalRuta(estado.rutaPie)
    : distPie / VELOCIDAD_CAMINATA;
  // Nunca mostramos una alternativa peatonal larga como "6,1 km / 1 h 21 min":
  // por encima del umbral el botón queda deshabilitado y se explica el motivo.
  const piePermitida = rutaPieDisponible();
  $("modo-pie-tiempo").textContent = piePermitida ? minutos(minPie) : "—";
  $("modo-pie-detalle").textContent = piePermitida
    ? `${formatearDistancia(distPie)}${tramoPie ? "" : " aprox."} · ${viaTramo(tramoPie || {}) || "por calles"}`
    : `Máximo ${formatearDistancia(LIMITE_CAMINATA_PARADA)} a pie`;

  document.querySelectorAll(".modo-opcion").forEach((boton) => {
    const esPie = boton.dataset.modo === "pie";
    boton.disabled = esPie && !piePermitida;
    if (esPie && !piePermitida) boton.title = avisoDistanciaPie();
    boton.classList.toggle("activo", boton.dataset.modo === estado.modoViaje);
  });
}

/** Geometría calle por calle ya enriquecida de la ruta de bus. Se usa como
 *  respaldo peatonal: nunca es la LINESTRING esquemática de 2 puntos. */
function geometriaRespaldoBus(base) {
  const coords = [];
  const vias = [];
  for (const t of (base?.tramos_ruta || [])) {
    const parte = coordsTramoDibujables(t);
    if (parte.length < 2) continue;
    if (!coords.length) coords.push(...parte);
    else coords.push(...parte.slice(1));
    const nombre = nombreViaLegible(viaTramo(t));
    if (nombre && !vias.includes(nombre)) vias.push(nombre);
  }
  return esGeometriaReal({ coords }) ? { coords, vias } : null;
}

/** Aviso inline (nunca un toast rojo que tape el mapa) y reintento en segundo
 *  plano si en ese momento no había red, servicio o geometría verificada. */
function mostrarAvisoPie(texto) {
  estado.avisoPie = texto;
  renderAvisoPie();
}

/** Vuelve a inyectar el aviso después de que pintaRuta() limpie el contenedor. */
function renderAvisoPie() {
  const cont = $("advertencias");
  if (!cont) return;
  const anterior = $("aviso-pie");
  if (anterior) anterior.remove();
  if (!estado.avisoPie) return;
  const div = document.createElement("div");
  div.id = "aviso-pie";
  div.className = "aviso aviso-suave";
  div.textContent = `🚶 ${estado.avisoPie}`;
  cont.prepend(div);
}

function quitarAvisoPie() {
  estado.avisoPie = null;
  const aviso = $("aviso-pie");
  if (aviso) aviso.remove();
}

function reintentarRutaPie() {
  if (estado.reintentandoPie || !estado.rutaBus || estado.rutaPie) return;
  estado.reintentandoPie = true;
  setTimeout(async () => {
    estado.reintentandoPie = false;
    if (!estado.rutaBus || estado.rutaPie) return;
    logAccion("peatonal.reintento", { motivo: "sin-geometria" });
    const ruta = await prepararRutaPie();
    if (!ruta) return;
    quitarAvisoPie();
    if (estado.modoViaje === "pie") {
      estado.ruta = ruta;
      if (!estado.nav.activa) {
        dibujarRuta(ruta);
        pintaRuta(ruta);
      }
      toast("Ruta a pie lista por calles reales.", 2400, "exito");
    }
  }, 2500);
}

/** Ruta peatonal alternativa: enrutador validado entre origen y destino, con
 *  respaldo de la geometría vial ya calculada para no falsificar la caminata. */
async function prepararRutaPie() {
  if (estado.rutaPie) return estado.rutaPie;
  const base = estado.rutaBus || estado.ruta;
  if (!base || !estado.origen || !estado.destino) return null;

  const inicio = estado.origenPunto
    ? [estado.origenPunto.lat, estado.origenPunto.lon]
    : [estado.origen.lat, estado.origen.lon];
  const recta = [inicio, [estado.destino.lat, estado.destino.lon]];
  const distanciaRecta = distanciaMetros(
    inicio[0], inicio[1], estado.destino.lat, estado.destino.lon
  );
  if (!caminataEsRazonable(distanciaRecta)) {
    logAccion("peatonal.fuera_de_umbral", {
      origen_id: estado.origen.id, destino_id: estado.destino.id,
      metros: Math.round(distanciaRecta), limite_metros: LIMITE_CAMINATA_PARADA,
    }, "error");
    return null;
  }
  const geo = await rutaPeatonal(recta, { respaldo: geometriaRespaldoBus(base) });
  // Si no hay geometría calle por calle no ofrecemos el modo a pie: dibujar
  // la recta del solver sería una ruta falsa sobre casas y cuadras.
  if (!esGeometriaReal(geo)) {
    logAccion("peatonal.sin_geometria", {
      origen_id: estado.origen.id, destino_id: estado.destino.id,
      fuente: geo?.fuente || null,
    }, "error");
    return null;
  }
  const coords = geo.coords;
  const distancia = geo.distanciaMetros;
  const tiempo = geo.tiempoMin;
  // La distancia de la geometría vial puede ser mayor que la recta: tampoco
  // en ese caso ofrecemos una caminata por encima del umbral.
  if (!caminataEsRazonable(distancia)) {
    logAccion("peatonal.fuera_de_umbral", {
      origen_id: estado.origen.id, destino_id: estado.destino.id,
      metros: Math.round(distancia), limite_metros: LIMITE_CAMINATA_PARADA,
      fuente: geo?.fuente || null,
    }, "error");
    return null;
  }

  const ruta = {
    ...base,
    encontrada: true,
    distancia_total_min: Math.max(1, tiempo),
    tramos_ruta: [{
      tramo_id: -1,
      modo: "PIE",
      linea_id: null,
      linea_nombre: null,
      origen_id: estado.origen.id,
      destino_id: estado.destino.id,
      distancia_metros: distancia,
      distanciaPeatonalMetros: distancia,
      tiempo_base_min: tiempo,
      tarifa_bolivares: 0,
      coords,
      coordsViales: coords,
      viaPrincipalVial: (geo.vias || []).map(nombreViaLegible).find(Boolean) || "",
    }],
    tarifa_total_bolivares: 0,
    advertencias: [],
    perfil: "rapida",
    nivel_riesgo_max: 1,
  };
  estado.rutaPie = ruta;
  estado.geometriasViales.activa = true;
  quitarAvisoPie();
  return ruta;
}

async function seleccionarModo(modo, opciones = {}) {
  if (!estado.rutaBus) return null;
  if (!opciones.forzar && modo === estado.modoViaje && estado.ruta) return estado.ruta;

  if (modo === "pie") {
    if (!rutaPieDisponible()) {
      mostrarAvisoPie(avisoDistanciaPie());
      logAccion("peatonal.modo_fuera_de_umbral", {
        origen_id: estado.origen?.id ?? null,
        destino_id: estado.destino?.id ?? null,
        metros: Math.round(distanciaPeatonalPropuesta()),
        limite_metros: LIMITE_CAMINATA_PARADA,
      }, "error");
      return null;
    }
    const ruta = await prepararRutaPie();
    if (!ruta) {
      // Sin geometría verificada conservamos la ruta en bus, avisamos en línea
      // (sin toast rojo) y volvemos a intentarlo automáticamente.
      mostrarAvisoPie("Todavía no pudimos trazar la caminata por calles. Seguimos mostrando tu ruta en bus y lo reintentamos automáticamente.");
      if (estado.nav.activa) {
        toast("Seguimos en bus: no hay ruta a pie por calles ahora.", 2600);
      }
      logAccion("peatonal.modo_sin_geometria", {
        origen_id: estado.origen?.id ?? null,
        destino_id: estado.destino?.id ?? null,
      }, "error");
      reintentarRutaPie();
      return null;
    }
    estado.ruta = ruta;
  } else {
    estado.ruta = estado.rutaBus;
    quitarAvisoPie();
  }
  estado.modoViaje = modo;
  actualizarFocoRuta();
  document.querySelectorAll(".modo-opcion").forEach((boton) => {
    boton.classList.toggle("activo", boton.dataset.modo === modo);
  });
  pintarSelectorModos();

  // En navegación solo cambiamos el estado: los pasos se reconstruyen aparte.
  if (!opciones.soloEstado) {
    dibujarRuta(estado.ruta);
    pintaRuta(estado.ruta);
  }
  if (!opciones.silent) {
    toast(modo === "pie" ? "Ahora verás la ruta a pie por calles." : "Ruta en bus restaurada.", 2600);
  }
  return estado.ruta;
}

// ====================== Navegación sobre el mapa (Waze) ====================
// El mapa permanece siempre visible. No hay modal, brújula ni permisos de
// sensor: solo una maniobra arriba, flechas sobre el trazo y ETA abajo.
function pasosNavVisibles(datos) {
  if (!datos) return [];
  return construirPasos(datos).filter(
    (p) => (Array.isArray(p.coords) && p.coords.length >= 2) || p.modo === "FIN"
  );
}

function iniciarNavegacion() {
  if (!estado.ruta) return toast("Primero calcula una ruta.");
  cerrarNavegacion();

  const pasos = pasosNavVisibles(estado.ruta);
  if (!pasos.length) return toast("Esta ruta no tiene tramos para mostrar.", 4500, "error");

  const nav = estado.nav;
  nav.activa = true;
  nav.pasos = pasos;
  nav.indice = 0;
  nav.ultimaPosicion = null;
  nav.pausada = false;
  nav.siguiendo = true;
  nav.velocidadKmh = 0;
  nav.heading = Number.isFinite(estado.brujula) ? estado.brujula : null;
  nav.headingGps = null;
  nav.rumboDesplazamiento = null;
  nav.desvio = false;
  nav.avisoDesvio = false;
  nav.secuencia += 1;
  nav.restandoMetros = pasos.reduce((s, p) => s + distanciaPolilinea(p.coords || []), 0);
  nav.restandoPasoMetros = distanciaPolilinea(pasos[0].coords || []);
  nav.fraccionPaso = 0;
  nav.indiceCandidato = null;
  nav.llegadaRegistrada = false;

  $("nav-banner").classList.remove("oculto", "pausada", "desvio");
  $("nav-bar").classList.remove("oculto");
  $("btn-nav-pausar").textContent = "⏸";
  $("btn-nav-pausar").classList.remove("activo");
  $("btn-nav-recentrar").classList.add("activo");
  $("btn-nav-recalcular").classList.add("oculto");
  document.body.classList.add("nav-activa");
  $("hoja").classList.add("oculto");
  $("chat").classList.add("oculto");
  cerrarBuscador();
  cerrarMenu();

  // Solo la ruta activa queda en el pane principal; el grafo se atenúa por CSS.
  capaRuta.clearLayers();
  pintarTrazosNavegacion();
  pintarNavegacion();
  pintarPasosNav();
  iniciarSeguimientoNav();
  instalarOrientacion();

  const todas = coordsRutaNav();
  if (todas.length >= 2) {
    try { mapa.fitBounds(L.latLngBounds(todas), { padding: [64, 64], maxZoom: 16 }); } catch (_) {}
  }
  const conGps = Boolean(navigator.geolocation && window.isSecureContext);
  $("nav-gps").textContent = conGps ? "📍 Buscando GPS" : "📍 Sin GPS";
  $("nav-gps").classList.toggle("sin-senal", !conGps);
  if (!conGps) toast("Sin señal GPS: avanza los pasos tocando el banner.", 5000);
  // El banner ya dice qué hacer ahora (caminar a la parada, abordar o bajarse):
  // no necesitamos un toast genérico que tape el mapa al arrancar.
  logAccion("nav.iniciar", {
    pasos: pasos.length, modo: estado.modoViaje, perfil: estado.perfil,
    paso_actual: pasos[0]?.titulo || null,
  });
}

function cerrarNavegacion() {
  const nav = estado.nav;
  if (nav.watchId != null && navigator.geolocation) {
    navigator.geolocation.clearWatch(nav.watchId);
  }
  nav.secuencia += 1;
  nav.activa = false;
  nav.pasos = [];
  nav.indice = 0;
  nav.watchId = null;
  nav.ultimaPosicion = null;
  nav.pausada = false;
  nav.siguiendo = true;
  nav.velocidadKmh = 0;
  nav.heading = null;
  nav.headingGps = null;
  nav.rumboDesplazamiento = null;
  nav.desvio = false;
  nav.avisoDesvio = false;
  nav.restandoMetros = null;
  nav.restandoPasoMetros = null;
  nav.indiceCandidato = null;
  nav.llegadaRegistrada = false;

  capaGuia.clearLayers();
  capaFlechas.clearLayers();
  $("nav-banner").classList.add("oculto");
  $("nav-banner").classList.remove("pausada", "desvio");
  const pasoActualNav = $("nav-paso-actual");
  if (pasoActualNav) pasoActualNav.innerHTML = "";
  $("nav-bar").classList.add("oculto");
  $("btn-nav-recalcular").classList.add("oculto");
  $("btn-nav-recentrar").classList.remove("activo");
  document.body.classList.remove("nav-activa");
  $("hoja").classList.remove("oculto");
  // Restauramos la ruta calculada ahora que el grafo vuelve a estar activo.
  if (estado.ruta) dibujarRuta(estado.ruta);
}

function coordsRutaNav() {
  const coords = [];
  for (const paso of estado.nav.pasos) {
    if (!Array.isArray(paso.coords)) continue;
    for (const c of paso.coords) {
      const ultimo = coords[coords.length - 1];
      if (!ultimo || ultimo[0] !== c[0] || ultimo[1] !== c[1]) coords.push(c);
    }
  }
  return coords;
}

function opacidadPaso(i) {
  if (i < estado.nav.indice) return 0.22;
  return i === estado.nav.indice ? 1 : 0.62;
}

function pintarTrazosNavegacion() {
  capaGuia.clearLayers();
  capaFlechas.clearLayers();

  estado.nav.pasos.forEach((paso, i) => {
    // Una sola fuente geométrica limpia para el trazo, las flechas y la
    // proyección del usuario: evita que un vértice duplicado se vea como ramal.
    const coords = limpiarPolilinea(paso.coords);
    if (coords.length < 2) return;
    const op = opacidadPaso(i);
    const comun = {
      pane: "rutaActiva", lineJoin: "round", lineCap: "round",
      smoothFactor: 1,
      // La guía de navegación no debe capturar el puntero: el pane rutaActiva
      // está encima de los marcadores y bloquearía arrastrar el pin de origen.
      interactive: false,
    };
    if (paso.modo === "AUTOBUS") {
      // Bus: borde oscuro, color vibrante de línea y flechas blancas.
      L.polyline(coords, {
        ...comun, className: "ruta-base ruta-bus", color: "#0B1024",
        weight: 14, opacity: 0.9 * op,
      }).addTo(capaGuia);
      L.polyline(coords, {
        ...comun, className: "ruta-nucleo ruta-bus",
        color: colorLinea(paso.linea_id), weight: 9, opacity: op,
      }).addTo(capaGuia);
      L.polyline(coords, {
        ...comun, className: "ruta-brillo", color: "#FFFFFF",
        weight: 2, opacity: 0.7 * op, dashArray: "1 12",
      }).addTo(capaGuia);
      pintarFlechasNav(coords, i);
    } else {
      // A pie: azul #1A73E8 punteado, sin relleno sólido.
      L.polyline(coords, {
        ...comun, className: "ruta-base", color: "#0B1024",
        weight: 8, opacity: 0.35 * op,
      }).addTo(capaGuia);
      L.polyline(coords, {
        ...comun, className: "ruta-pie", color: COLOR_PIE,
        weight: 5, opacity: op, dashArray: "2 9",
      }).addTo(capaGuia);
    }
  });

  pintarPuntosClaveNav();
}

function pintarFlechasNav(coords, indice = 0) {
  if (!Array.isArray(coords) || coords.length < 2) return;
  const paso = Math.max(2, Math.floor(coords.length / 14));
  const op = opacidadPaso(indice);
  for (let i = 0; i < coords.length - 1; i += paso) {
    const grados = ((rumbo(coords[i][0], coords[i][1], coords[i + 1][0], coords[i + 1][1]) % 360) + 360) % 360;
    L.marker(coords[i], {
      pane: "rutaActiva", interactive: false, keyboard: false,
      icon: L.divIcon({
        className: "flecha-ruta",
        html: `<span style="display:block;opacity:${op};transform:rotate(${grados}deg)">➤</span>`,
        iconSize: [18, 18],
        iconAnchor: [9, 9],
      }),
    }).addTo(capaFlechas);
  }
}

/** Resalta abordaje, bajada y destino por encima del grafo atenuado. */
function pintarPuntosClaveNav() {
  const pasos = estado.nav.pasos;
  if (!pasos.length) return;
  const marcar = (latlon, html, clase) => {
    if (!latlon) return;
    L.marker(latlon, {
      pane: "rutaActiva", interactive: false, keyboard: false, zIndexOffset: 800,
      icon: L.divIcon({
        className: "pin " + clase, html, iconSize: [26, 26], iconAnchor: [13, 13],
      }),
    }).addTo(capaFlechas);
  };
  const primerBus = pasos.find((p) => p.modo === "AUTOBUS" && p.coords?.length);
  if (primerBus) marcar(primerBus.coords[0], "🚏", "clave-embarque");
  const ultimoBus = [...pasos].reverse().find((p) => p.modo === "AUTOBUS" && p.coords?.length);
  if (ultimoBus) marcar(ultimoBus.coords[ultimoBus.coords.length - 1], "⬇️", "clave-bajada");
  const conCoords = [...pasos].reverse().find((p) => p.coords?.length);
  if (conCoords) marcar(conCoords.coords[conCoords.coords.length - 1], "🏁", "lugar");
}

let orientacionInstalada = false;
function instalarOrientacion() {
  if (orientacionInstalada || typeof window.addEventListener !== "function") return;
  orientacionInstalada = true;
  // No pedimos permiso de forma agresiva: en iOS el evento llega solo cuando el
  // usuario ya lo autorizó. `deviceorientationabsolute` es la brújula real de
  // Android; el `alpha` relativo sin `absolute` NO sirve como norte y se ignora.
  const aplicar = (evento, absoluto) => {
    if (!evento) return;
    let grados = null;
    if (Number.isFinite(evento.webkitCompassHeading)) {
      grados = evento.webkitCompassHeading; // 0 = norte, sentido horario (iOS)
    } else if (Number.isFinite(evento.alpha) && (absoluto || evento.absolute === true)) {
      grados = (360 - evento.alpha) % 360;  // W3C: antihorario desde el norte
    }
    if (!Number.isFinite(grados)) return;
    estado.brujula = ((grados % 360) + 360) % 360;
    if (estado.nav.activa) estado.nav.heading = estado.brujula;
    if (estado.miUbicacion) {
      pintarMiUbicacion(
        estado.miUbicacion.lat, estado.miUbicacion.lon,
        estado.precisionUbicacion, estado.brujula
      );
    }
  };
  window.addEventListener("deviceorientationabsolute", (e) => aplicar(e, true), true);
  window.addEventListener("deviceorientation", (e) => aplicar(e, false), true);
}

function iniciarSeguimientoNav() {
  if (!navigator.geolocation || !window.isSecureContext) {
    logAccion("nav.geo.no_disponible", { contexto_seguro: window.isSecureContext }, "warn");
    return;
  }
  const secuencia = estado.nav.secuencia;
  estado.nav.watchId = navigator.geolocation.watchPosition(
    (pos) => {
      if (!estado.nav.activa || secuencia !== estado.nav.secuencia) return;
      const { latitude, longitude, accuracy, heading } = pos.coords;
      estado.miUbicacion = { lat: latitude, lon: longitude };
      estado.precisionUbicacion = accuracy;
      if (Number.isFinite(heading)) estado.nav.headingGps = heading;
      pintarMiUbicacion(latitude, longitude, accuracy);
      actualizarChipUbicacion();
      $("nav-gps").textContent = "📍 GPS activo";
      $("nav-gps").classList.remove("sin-senal");
      actualizarProgresoNav(latitude, longitude);
    },
    (error) => {
      $("nav-gps").textContent = "📍 Sin GPS";
      $("nav-gps").classList.add("sin-senal");
      logAccion("nav.geo.error", { codigo: error && error.code }, "warn");
    },
    { enableHighAccuracy: true, maximumAge: 0, timeout: 5000 }
  );
}

/** Distancia, velocidad, rumbo y proyección en vivo sobre la ruta activa. */
function actualizarProgresoNav(lat, lon) {
  const nav = estado.nav;
  if (!nav.activa || nav.pausada) return;
  const ahora = Date.now();
  const anterior = nav.ultimaPosicion;
  if (anterior) {
    const dt = (ahora - anterior.ts) / 1000;
    const avance = distanciaMetros(anterior.lat, anterior.lon, lat, lon);
    if (dt >= 0.5) {
      const kmh = (avance / dt) * 3.6;
      if (Number.isFinite(kmh) && kmh < 140) {
        nav.velocidadKmh = anterior.velocidadKmh
          ? 0.65 * anterior.velocidadKmh + 0.35 * kmh
          : kmh;
      }
      // Brújula de respaldo cuando el GPS no trae `heading`: dos lecturas
      // separadas por más de 2 m ya definen hacia dónde avanza la persona.
      if (avance >= 2 && dt <= 8) {
        nav.rumboDesplazamiento = rumbo(anterior.lat, anterior.lon, lat, lon);
      }
    }
  }
  nav.ultimaPosicion = { lat, lon, ts: ahora, velocidadKmh: nav.velocidadKmh };

  const paso = nav.pasos[nav.indice];
  if (!paso) return;
  let mejor = proyectarEnPolilinea(lat, lon, paso.coords || []);
  nav.indiceCandidato = null;

  // Si estamos lejos del paso actual, buscamos en los siguientes: permite
  // "pasar la parada" y seguir sin intervención manual.
  if (!mejor || mejor.distanciaFuera > UMBRAL_DESVIO) {
    for (let i = nav.indice + 1; i < nav.pasos.length; i++) {
      const candidato = proyectarEnPolilinea(lat, lon, nav.pasos[i].coords || []);
      if (candidato && candidato.distanciaFuera < (mejor?.distanciaFuera ?? Infinity)) {
        mejor = candidato;
        nav.indiceCandidato = i;
      }
    }
  }

  if (mejor) {
    nav.restandoPasoMetros = mejor.restante;
    nav.fraccionPaso = mejor.fraccion;
    let restante = mejor.restante;
    for (let i = nav.indice + 1; i < nav.pasos.length; i++) {
      restante += distanciaPolilinea(nav.pasos[i].coords || []);
    }
    nav.restandoMetros = restante;

    if (mejor.distanciaFuera > UMBRAL_DESVIO) {
      if (!nav.avisoDesvio) {
        nav.avisoDesvio = true;
        nav.desvio = true;
        $("nav-banner").classList.add("desvio");
        $("btn-nav-recalcular").classList.remove("oculto");
        toast(`Estás a ${formatearDistancia(mejor.distanciaFuera)} de la ruta. ¿Recalculamos?`, 5200, "error");
      }
    } else if (nav.avisoDesvio) {
      nav.avisoDesvio = false;
      nav.desvio = false;
      $("nav-banner").classList.remove("desvio");
      $("btn-nav-recalcular").classList.add("oculto");
    }

    if (nav.indiceCandidato != null && nav.indiceCandidato > nav.indice && mejor.distanciaFuera <= 60) {
      nav.indice = nav.indiceCandidato;
      nav.indiceCandidato = null;
      nav.restandoMetros = null;
      toast("Te ubicamos en el siguiente tramo de la ruta.", 3200);
      pintarTrazosNavegacion();
      pintarPasosNav();
    }

    if (mejor.restante <= 15) avanzarSiLlego(lat, lon);
    pintarCursorNav(lat, lon, mejor);
  } else {
    pintarCursorNav(lat, lon, null);
  }

  if (nav.siguiendo) {
    try { mapa.panTo([lat, lon], { animate: true, duration: 0.4 }); } catch (_) {}
  }
  pintarTextoNav();
}

/** Durante la navegación el propio punto azul lleva el cono: ya no pintamos
 *  una flecha separada que se superponía (y que `clearLayers()` borraba). */
function pintarCursorNav(lat, lon, proyeccion = null) {
  const grados = rumboUsuarioActual(lat, lon, proyeccion);
  pintarMiUbicacion(lat, lon, estado.precisionUbicacion, grados);
}

function avanzarSiLlego(lat, lon) {
  const nav = estado.nav;
  const paso = nav.pasos[nav.indice];
  if (!paso || !Array.isArray(paso.coords) || !paso.coords.length) return;
  const fin = paso.coords[paso.coords.length - 1];
  const cerca = distanciaMetros(lat, lon, fin[0], fin[1]) <= 35
    || (nav.restandoPasoMetros != null && nav.restandoPasoMetros <= 12);
  if (!cerca) return;
  const siguiente = nav.pasos[nav.indice + 1];
  if (paso.modo === "PIE" && siguiente?.modo === "AUTOBUS") {
    toast("Llegaste a la parada. Aborda la ruta.", 3800, "exito");
  } else if (paso.modo === "AUTOBUS" && siguiente?.modo === "PIE") {
    toast("Bájate aquí: continúas a pie hacia tu destino.", 3800, "exito");
  }
  avanzarPasoNav();
}

function avanzarPasoNav() {
  const nav = estado.nav;
  if (!nav.activa || nav.pausada) return;
  if (nav.indice < nav.pasos.length - 1) {
    nav.indice += 1;
    nav.restandoMetros = null;
    nav.restandoPasoMetros = null;
    nav.fraccionPaso = 0;
    nav.avisoDesvio = false;
    nav.desvio = false;
    $("nav-banner").classList.remove("desvio");
    $("btn-nav-recalcular").classList.add("oculto");
    pintarTrazosNavegacion();
    pintarNavegacion();
    pintarPasosNav();
  } else if (navigator.vibrate) {
    navigator.vibrate([120, 60, 120]);
  }
}

function velocidadPaso(paso) {
  return paso?.modo === "AUTOBUS" ? VELOCIDAD_BUS : VELOCIDAD_CAMINATA;
}

function minutosRestantesNav() {
  const nav = estado.nav;
  const { pasos, indice } = nav;
  if (!pasos.length) return 0;
  if (nav.restandoMetros != null && Number.isFinite(nav.restandoMetros)) {
    const actual = pasos[indice];
    const metroActual = nav.restandoPasoMetros != null
      ? nav.restandoPasoMetros
      : distanciaPolilinea(actual.coords || []);
    let min = metroActual / velocidadPaso(actual);
    for (let i = indice + 1; i < pasos.length; i++) {
      min += distanciaPolilinea(pasos[i].coords || []) / velocidadPaso(pasos[i]);
    }
    return Math.max(1, Math.round(min));
  }
  // Sin GPS: estimamos a partir de los minutos declarados en cada paso.
  let total = 0;
  for (let i = indice; i < pasos.length; i++) {
    const m = /([\d.,]+)\s*min/.exec(pasos[i].meta || "");
    if (m) total += Number(m[1].replace(",", "."));
  }
  return total || Number(estado.ruta?.distancia_total_min) || 0;
}

function pintarPasosNav() {
  const ol = $("nav-lista-pasos");
  if (!ol) return;
  const nav = estado.nav;
  ol.innerHTML = nav.pasos.map((paso, i) => {
    const clase = i === nav.indice ? "paso-actual" : (i < nav.indice ? "paso-hecho" : "");
    return `<li class="${clase}">${i + 1}. ${escapar(paso.titulo)}</li>`;
  }).join("");
  // El resumen se colapsa al cambiar de paso para no tapar el mapa.
  const detalles = $("nav-pasos");
  if (detalles) detalles.open = false;
}

function pausarNav() {
  const nav = estado.nav;
  if (!nav.activa) return;
  nav.pausada = !nav.pausada;
  $("nav-banner").classList.toggle("pausada", nav.pausada);
  $("btn-nav-pausar").textContent = nav.pausada ? "▶️" : "⏸";
  $("btn-nav-pausar").classList.toggle("activo", nav.pausada);
  pintarTextoNav();
  toast(nav.pausada ? "Recorrido en pausa." : "Recorrido reanudado.", 2200);
}

async function cambiarModoNav() {
  if (!estado.rutaBus || !estado.nav.activa) return;
  const nuevo = estado.modoViaje === "bus" ? "pie" : "bus";
  if (nuevo === "pie" && !rutaPieDisponible()) {
    toast(avisoDistanciaPie(), 3200);
    return;
  }
  toast(nuevo === "pie" ? "Calculando ruta a pie…" : "Volviendo a la ruta en bus…", 2200);
  const ruta = await seleccionarModo(nuevo, { forzar: true, soloEstado: true, silent: true });
  // Si no hay geometría peatonal, seleccionarModo conserva el bus y avisa en
  // línea: no reconstruimos los pasos ni cambiamos el banner a un modo falso.
  if (!ruta || !estado.nav.activa) return;
  const nav = estado.nav;
  nav.secuencia += 1;
  nav.pasos = pasosNavVisibles(estado.ruta);
  nav.indice = 0;
  nav.restandoMetros = null;
  nav.restandoPasoMetros = null;
  nav.fraccionPaso = 0;
  nav.avisoDesvio = false;
  pintarTrazosNavegacion();
  pintarNavegacion();
  pintarPasosNav();
  toast(nuevo === "pie" ? "Ahora vas a pie por calles." : "Ahora vas en bus.", 3000);
}

async function recalcularDesdeMiUbicacion() {
  const nav = estado.nav;
  const paso = nav.pasos[nav.indice];
  if (!estado.miUbicacion || !paso?.coords?.length) {
    return toast("Necesitamos tu ubicación para recalcular.", 4200, "error");
  }
  const meta = paso.coords[paso.coords.length - 1];
  toast("Recalculando desde tu ubicación…", 2200);
  const origen = [estado.miUbicacion.lat, estado.miUbicacion.lon];
  const geo = paso.modo === "AUTOBUS"
    ? await rutaVial([origen, meta], "driving")
    : await rutaPeatonal([origen, meta], {
      // La geometría actual del paso es una calle verificada: sirve de respaldo
      // si la red y el servicio fallan al recalcular desde el GPS.
      respaldo: { coords: paso.coords, vias: paso.viaPrincipal ? [paso.viaPrincipal] : [] },
    });
  if (!geo || (paso.modo === "PIE" && !esGeometriaReal(geo))) {
    mostrarAvisoPie("No pudimos recalcular por calles desde tu ubicación. Sigue las flechas de la ruta.");
    logAccion("nav.recalcular.sin_geometria", { modo: paso.modo }, "error");
    return;
  }
  paso.coords = geo.coords;
  paso.viaPrincipal = (geo.vias || []).map(nombreViaLegible).find(Boolean) || paso.viaPrincipal;
  paso.distanciaMetros = geo.distanciaMetros || distanciaPolilinea(geo.coords);
  if (paso.modo === "PIE") paso.tiempoMin = geo.tiempoMin;
  nav.restandoMetros = null;
  nav.restandoPasoMetros = null;
  nav.avisoDesvio = false;
  nav.desvio = false;
  $("nav-banner").classList.remove("desvio");
  $("btn-nav-recalcular").classList.add("oculto");
  pintarTrazosNavegacion();
  pintarNavegacion();
  toast("Ruta ajustada a tu ubicación.", 3000, "exito");
}

/** Texto vivo del banner y del panel inferior (se llama en cada lectura GPS). */
function pintarTextoNav() {
  const nav = estado.nav;
  const paso = nav.pasos[nav.indice];
  if (!paso) return;

  const esUltimo = nav.indice === nav.pasos.length - 1;
  const esBus = paso.modo === "AUTOBUS";
  const destino = estado.destinoLugar?.nombre || nombreBase(estado.destino);
  const restanteTotal = nav.restandoMetros != null && Number.isFinite(nav.restandoMetros)
    ? nav.restandoMetros
    : distanciaPolilinea(paso.coords || []);
  const restantePaso = nav.restandoPasoMetros != null && Number.isFinite(nav.restandoPasoMetros)
    ? nav.restandoPasoMetros
    : distanciaPolilinea(paso.coords || []);
  const paradas = paso.paradasTotales
    ? Math.max(0, Math.ceil(paso.paradasTotales * (1 - (nav.fraccionPaso || 0))))
    : 0;
  const tramosTxt = paradas ? `faltan ${paradas} ${paradas === 1 ? "tramo" : "tramos"}` : "";

  const viaReal = nombreViaLegible(paso.viaPrincipal);
  const avance = `${viaReal ? `Por ${viaReal}` : "Avanza por calles del sector"} · ${formatearDistancia(restantePaso)} restantes`;
  const parada = paso.paradaNombre || paso.destinoNombre || "la parada";
  const rutaParada = paso.lineaNombre ? ` (Ruta ${paso.lineaNombre})` : "";
  let instruccion = "Sigue la ruta";
  let distanciaBanner = esUltimo ? "0 m" : formatearDistancia(restanteTotal);

  $("nav-icono").textContent = nav.pausada ? "⏸" : esUltimo ? "🏁" : esBus ? "🚌" : "🚶";
  if (nav.pausada) {
    instruccion = "Recorrido en pausa";
    $("nav-via").textContent = "Pulsa ▶️ para continuar";
  } else if (esUltimo) {
    instruccion = `Llegaste a ${destino}`;
    $("nav-via").textContent = "Fin del recorrido";
  } else if (esBus) {
    instruccion = `En bus · Ruta ${paso.linea_nombre || "verificada"}`;
    $("nav-via").textContent =
      `Hacia ${paso.hacia || paso.destinoNombre}${tramosTxt ? ` · ${tramosTxt}` : ""}`;
  } else if (paso.esCaminataInicial) {
    // Estado real del primer tramo: caminar a la parada, con línea y calle.
    instruccion = `Estoy caminando hacia la parada ${parada}${rutaParada}`;
    $("nav-via").textContent = avance;
    distanciaBanner = formatearDistancia(restantePaso);
  } else {
    instruccion = `Camina hacia ${paso.destinoNombre || destino}`;
    $("nav-via").textContent = avance;
    distanciaBanner = formatearDistancia(restantePaso);
  }
  $("nav-instruccion").textContent = instruccion;
  $("nav-distancia").textContent = distanciaBanner;

  const minutosRestantes = minutosRestantesNav();
  const llegada = new Date(Date.now() + minutosRestantes * 60000);
  $("nav-eta").textContent = llegada.toLocaleTimeString("es-VE", { hour: "2-digit", minute: "2-digit" });
  const duracion = Math.round(minutosRestantes || estado.ruta?.distancia_total_min || 0);
  $("nav-duracion").textContent = duracion ? `${duracion} min` : "— min";
  $("nav-distancia-total").textContent = formatearDistancia(distanciaTotalRuta(estado.ruta));
  $("nav-via-pill").textContent = esUltimo
    ? "Viaje terminado"
    : esBus
      ? `🚌 ${paso.linea_nombre || "Ruta"} → ${paso.hacia || paso.destinoNombre}${paradas ? ` · ${paradas} ${paradas === 1 ? "tramo" : "tramos"}` : ""}`
      : paso.esCaminataInicial
        ? `🚶 Camino a ${parada}${rutaParada} · ${minutosRestantes} min`
        : `🚶 A pie · ${minutosRestantes} min`;
  $("nav-velocidad").textContent = nav.velocidadKmh > 0.5
    ? `${nav.velocidadKmh.toFixed(1).replace(".", ",")} km/h`
    : "— km/h";

  const contPasoNav = $("nav-paso-actual");
  if (contPasoNav) {
    contPasoNav.textContent = `${$("nav-icono").textContent} Ahora · ${instruccion} · ${distanciaBanner}`;
  }

  document.querySelectorAll("#nav-lista-pasos li").forEach((li, i) => {
    li.classList.toggle("paso-actual", i === nav.indice);
    li.classList.toggle("paso-hecho", i < nav.indice);
  });
}

/**
 * Repinta el estado visual de la navegación. Los trazos, las flechas y los
 * puntos clave ya los dibuja `pintarTrazosNavegacion()` con opacidad por paso;
 * aquí solo actualizamos textos, el cursor inicial (sin GPS) y el aviso único
 * de llegada. No debe volver a dibujar el trazo púrpura único de la versión
 * anterior ni a recalcular distancias con la geometría vieja.
 */
function pintarNavegacion() {
  const nav = estado.nav;
  const paso = nav.pasos[nav.indice];
  if (!paso) return;

  pintarTextoNav();

  // Sin GPS mostramos el cursor en el inicio del paso para que el usuario vea
  // dónde "está" y pueda avanzar manualmente tocando el banner.
  if (!estado.miUbicacion && Array.isArray(paso.coords) && paso.coords.length) {
    const [lat, lon] = paso.coords[0];
    pintarCursorNav(lat, lon);
    $("nav-gps").textContent = "📍 Sin GPS";
    $("nav-gps").classList.add("sin-senal");
  }

  if (nav.indice === nav.pasos.length - 1 && !nav.llegadaRegistrada) {
    nav.llegadaRegistrada = true;
    logAccion("nav.llegada", {
      destino: estado.destinoLugar?.nombre || nombreBase(estado.destino),
      modo: estado.modoViaje,
    });
  }
}

// ------------------------------------------------------------- feed social
async function cargarFeed() {
  const centro = estado.miUbicacion || estado.ultimoClic || { lat: mapa.getCenter().lat, lon: mapa.getCenter().lng };
  const sub = estado.miUbicacion ? "Usando tu ubicación actual." : "Usando el centro del mapa (activa “Mi ubicación” para precisar).";
  $("feed-sub").textContent = sub;
  try {
    const items = await pedirJson(`/feed-cerca?lat=${centro.lat}&lon=${centro.lon}&radio_km=${RADIO_FEED_KM}`);
    pintarFeed(items);
    capaFeed.clearLayers();
    for (const r of items) {
      const info = TIPOS_REPORTE[r.tipo_alerta] || { icono: "📣", texto: r.tipo_alerta };
      L.marker([r.lat, r.lon], {
        icon: L.divIcon({ className: "pin", html: info.icono, iconSize: [22, 22] }),
      }).addTo(capaFeed).bindPopup(`<b>${escapar(info.texto)}</b><br>${escapar(r.descripcion || "")}<br><small>${Math.round(r.distancia_metros)} m</small>`);
    }
    $("chip-reportes").textContent = `📣 ${items.length} reportes`;
    $("chip-reportes").classList.toggle("oculto", items.length === 0);
  } catch (error) {
    toast("Feed no disponible: " + error.message, 5000, "error");
  }
}

function pintarFeed(items) {
  const lista = $("feed-lista");
  if (!items.length) {
    lista.innerHTML = `<p class="pista">No hay alertas activas cerca. ¡Sé el primero en reportar!</p>`;
    return;
  }
  lista.innerHTML = items.map((r) => {
    const info = TIPOS_REPORTE[r.tipo_alerta] || { icono: "📣", texto: r.tipo_alerta };
    const min = r.expira_en ? Math.max(0, Math.round((new Date(r.expira_en) - Date.now()) / 60000)) : "?";
    return `
      <div class="tarjeta-feed">
        <div class="cabecera">
          <span class="tipo">${info.icono} ${escapar(info.texto)}</span>
          <span class="meta">${Math.round(r.distancia_metros)} m · ${min} min</span>
        </div>
        ${r.descripcion ? `<p>${escapar(r.descripcion)}</p>` : ""}
        <div class="votos">
          <button class="voto si" onclick="confirmarReporte(${r.id}, true)">👍 ${r.votos_positivos}</button>
          <button class="voto no" onclick="confirmarReporte(${r.id}, false)">👎 ${r.votos_negativos}</button>
        </div>
      </div>`;
  }).join("");
}

window.confirmarReporte = async function (id, valido) {
  try {
    await pedirJson("/confirmar-reporte", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ reporte_id: id, es_valido: valido }),
    });
    toast(valido ? "¡Gracias por confirmar!" : "Reporte desmentido.", 2500, "exito");
    cargarFeed();
  } catch (error) {
    toast("Error: " + error.message, 4000, "error");
  }
};

// -------------------------------------------------------- reportar evento
function abrirModalReporte() {
  const u = estado.ultimoClic || estado.miUbicacion;
  $("reporte-ubicacion").textContent = u
    ? `Ubicación: ${u.lat.toFixed(4)}, ${u.lon.toFixed(4)}`
    : "Ubicación: centro del mapa (toca un punto para precisar).";
  $("modal-reporte").classList.remove("oculto");
  cederPaso();
}

async function enviarReporte(tipo) {
  const u = estado.ultimoClic || estado.miUbicacion || { lat: mapa.getCenter().lat, lon: mapa.getCenter().lng };
  const descripcion = $("txt-reporte").value.trim() || null;
  try {
    const r = await pedirJson("/reportar-evento", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        tipo_alerta: tipo, lat: u.lat, lon: u.lon, descripcion,
        usuario_id: estado.usuarioId, alias: "Vecino TrazoGraph",
      }),
    });
    cerrarModalReporte();
    $("txt-reporte").value = "";
    const info = TIPOS_REPORTE[tipo] || { texto: tipo };
    toast(`Reporte enviado: ${info.texto} ✅`, 4000, "exito");
    if (r.tramos_afectados > 0) {
      await cargarDatos();
      await cargarFeed();
    }
  } catch (error) {
    toast("Error reportando: " + error.message, 5000, "error");
  }
}

// ------------------------------------------------- paradas flexibles (IA)
async function registrarParadaFlexible() {
  if (!estado.ultimoClic) return toast("Toca el mapa en el lugar de la parada.");
  const nombre = prompt("Nombre o referencia de la parada “a la voz”:");
  if (!nombre || nombre.trim().length < 3) return toast("Nombre demasiado corto.");
  try {
    await pedirJson("/nodo-flexible", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ nombre: nombre.trim(), lat: estado.ultimoClic.lat, lon: estado.ultimoClic.lon, reportado_por: "gui" }),
    });
    toast("Parada registrada ✅", 3000, "exito");
    estado.flexibles = await pedirJson("/paradas-flexibles");
    dibujarRed();
  } catch (error) {
    toast("Error: " + error.message, 4000, "error");
  }
}

// -------------------------------------------------------------- estado red
function actualizarChips(estadoRed) {
  const g = estadoRed.grafo;
  $("chip-nodos").textContent = `🚏 ${g.nodos} paradas`;
  $("chip-pico").classList.toggle("oculto", !estadoRed.ahora.hora_pico);
  $("chip-reportes").classList.toggle("oculto", !g.reportes_activos);
  if (g.reportes_activos) $("chip-reportes").textContent = `📣 ${g.reportes_activos} reportes`;
}

function esUbicacionAproximada() {
  if (estado.ubicacionFijadaManual) return false;
  const p = Number(estado.precisionUbicacion);
  return !Number.isFinite(p) || p <= 0 || p > UMBRAL_PRECISION_APROXIMADA;
}

function mensajeUbicacionAproximada() {
  const p = estado.precisionUbicacion;
  const precision = Number.isFinite(p) ? `±${Math.round(p)} m` : "sin precisión";
  return (
    `Ubicación aproximada (${precision}). Si estás en PC o el GPS falla, arrastra ` +
    "el pin 🟢 o toca «Fijar origen en el mapa»; también puedes buscar Villa Metro, " +
    "Calle 100a o Av. 19B-20 como origen exacto."
  );
}

function actualizarChipUbicacion() {
  const chip = $("chip-ubicacion");
  if (!estado.miUbicacion) return chip.classList.add("oculto");
  chip.classList.remove("oculto");
  if (estado.ubicacionFijadaManual) {
    chip.classList.remove("chip-aproximado");
    chip.title = "Origen fijado por ti en el mapa o en el buscador";
    chip.textContent = "📍 Origen fijado en el mapa";
    return;
  }
  const p = estado.precisionUbicacion;
  const aproximada = esUbicacionAproximada();
  chip.classList.toggle("chip-aproximado", aproximada);
  chip.title = aproximada ? mensajeUbicacionAproximada() : "GPS con precisión suficiente";
  chip.textContent = Number.isFinite(p) && p > 0
    ? `📍 ±${Math.round(p)} m${aproximada ? " · aproximada" : ""}`
    : "📍 Ubicación estimada · ajusta el origen";
}

async function verPerfil() {
  try {
    const p = await pedirJson(`/perfil/${estado.usuarioId}`);
    toast(`${p.etiqueta} · reputación ${(p.reputacion * 100).toFixed(0)}% · ${p.reportes_confirmados}/${p.reportes_totales} reportes`, 6000);
  } catch (_) {
    toast(`Tu id de reportero: ${estado.usuarioId}`);
  }
}

// ------------------------------------------------------------------- tabs
// Al abrir, el mapa queda despejado: la hoja solo muestra una acción. Cualquier
// intención real de planear (pestaña, buscador, mapa, ubicación) la despliega.
let arranqueInicial = true;

function salirInicio() {
  const hoja = $("hoja");
  if (arranqueInicial || !hoja || !hoja.classList.contains("inicio")) return;
  hoja.classList.remove("inicio", "oculto");
}

const SECCIONES_TOP = { mapa: "Planear", rutas: "Mi ruta", feed: "Cerca", alertas: "Alertas" };
let seccionTop = "mapa";

/** El chip de usuario dice quién entra y en qué vista está, sin segundo botón. */
function actualizarSeccionTop(nombre) {
  seccionTop = SECCIONES_TOP[nombre] ? nombre : "mapa";
  const el = $("chip-usuario-seccion");
  if (el) el.textContent = SECCIONES_TOP[seccionTop];
  const chip = $("chip-usuario-top");
  if (chip) {
    chip.setAttribute("aria-label",
      `Menú de ${window.trazographUsuario?.nombreCorto?.() || "usuario"} · sección ${SECCIONES_TOP[seccionTop]}`);
  }
}

function seleccionarPanel(nombre) {
  salirInicio();
  document.querySelectorAll(".tab-bar .tab").forEach((b) => {
    const activo = b.dataset.tab === nombre;
    b.classList.toggle("activo", activo);
    b.setAttribute("aria-selected", String(activo));
    if (activo) b.setAttribute("aria-current", "page");
    else b.removeAttribute("aria-current");
  });
  ["mapa", "rutas", "feed", "alertas"].forEach((p) => {
    const panel = $("panel-" + p);
    panel.classList.toggle("oculto", p !== nombre);
    panel.setAttribute("aria-hidden", String(p !== nombre));
  });
  actualizarSeccionTop(nombre);
}

function cambiarTab(nombre) {
  seleccionarPanel(nombre);
  const hoja = $("hoja");
  hoja.classList.remove("oculto");
  if (hoja.classList.contains("oculta-abajo") && window.__mostrarHoja) window.__mostrarHoja(true);
  restaurarPaso();
  hoja.classList.toggle("compacta", nombre === "mapa");
  if (nombre === "mapa" && estado.ruta) mostrarTarjetaRuta(estado.ruta);
  else if (nombre !== "mapa") ocultarTarjetaRuta();
  if (nombre === "feed") cargarFeed();
  if (nombre === "alertas") {
    $("zonas-lista").scrollTop = 0;
    cargarSolicitudes();
  }
}

/** Mantiene visible y coherente la elección de pago de la ruta actual. */
function actualizarFormaPago() {
  const conPase = Boolean(window.trazographCuenta && window.trazographCuenta.hayPase());
  const botonPase = $("pago-pase");
  if (botonPase) {
    botonPase.disabled = !conPase;
    botonPase.title = conPase
      ? "El pase cubre el pasaje: se registra Bs 0 en efectivo y el monto cubierto."
      : "Activa un Pase Libre en Mi cuenta para usar esta opción.";
  }
  if (estado.formaPago === "pase" && !conPase) estado.formaPago = "contado";
  ["contado", "pase"].forEach((forma) => {
    const b = $("pago-" + forma);
    if (!b) return;
    const activo = estado.formaPago === forma;
    b.classList.toggle("activo", activo);
    b.setAttribute("aria-checked", String(activo));
  });
  if (estado.ruta && window.trazographCuenta) {
    window.trazographCuenta.pintarBoletoViaje(
      datosBoletoRuta(estado.ruta), estado.formaPago === "pase"
    );
  }
}

function mostrarTarjetaRuta(datos) {
  const destino = estado.destinoLugar ? estado.destinoLugar.nombre : nombreBase(estado.destino);
  $("tr-titulo").textContent = `${nombreBase(estado.origen)} → ${destino}`;
  const partes = [`⏱️ ${minutos(tiempoTotalRuta(datos))}`];
  const boletoTarjeta = datosBoletoRuta(datos);
  partes.push(`💵 ${formatearTarifa(boletoTarjeta.totalBs, boletoTarjeta.totalUsd)}`);
  partes.push(`🧭 ${construirPasos(datos).length} pasos`);
  $("tr-detalle").textContent = partes.join(" · ");
  $("tarjeta-ruta").classList.remove("oculto");
}

function ocultarTarjetaRuta() {
  $("tarjeta-ruta").classList.add("oculto");
}

// ------------------------------------------------------ menú desplegable
// Una sola fuente de opciones. La hoja cede el paso mientras el menú u otra
// vista superior está abierta: así no hay dobles scrolls ni controles tapados.
function hayPanelSuperior() {
  return [
    "lista-busqueda", "chat", "modal-cuenta", "modal-reporte",
  ].some((id) => {
    const el = $(id);
    return el && !el.classList.contains("oculto");
  });
}

function actualizarCesionVisual() {
  const menu = $("menu");
  const menuAbierto = menu && !menu.classList.contains("oculto");
  document.body.classList.toggle("menu-abierto", Boolean(menuAbierto || hayPanelSuperior()));
}

function cederPaso() {
  const hoja = $("hoja");
  if (hoja) hoja.classList.add("cede-paso");
  ocultarTarjetaRuta();
  actualizarCesionVisual();
}

function restaurarPaso() {
  if (hayPanelSuperior()) return;
  const hoja = $("hoja");
  if (hoja) hoja.classList.remove("cede-paso");
  actualizarCesionVisual();
}

function alternarMenu() {
  const abrir = $("menu").classList.contains("oculto");
  $("menu").classList.toggle("oculto", !abrir);
  ["btn-menu", "chip-usuario-top"].forEach((id) => {
    const disparador = $(id);
    if (disparador) disparador.setAttribute("aria-expanded", String(abrir));
  });
  if (abrir) cederPaso();
  else restaurarPaso();
}

function cerrarMenu() {
  $("menu").classList.add("oculto");
  ["btn-menu", "chip-usuario-top"].forEach((id) => {
    const disparador = $(id);
    if (disparador) disparador.setAttribute("aria-expanded", "false");
  });
  restaurarPaso();
}
// cuenta.js y usuario.js se cargan antes que app.js; los usamos para cerrar el
// menú al abrir la cuenta sin crear una dependencia circular.
window.trazographCerrarMenu = cerrarMenu;
window.trazographCederPaso = cederPaso;
window.trazographRestaurarPaso = restaurarPaso;

// El menú cambia según quién entre: modo usuario (cuenta, boleto, viajes) o
// modo consulta (solo paradas, rutas y alertas).
if (window.trazographUsuario) window.trazographUsuario.aplicarMenu();

// El landing puede enlazar directamente a una pestaña de la cuenta.
const seccionCuenta = new URLSearchParams(location.search).get("cuenta");
if (seccionCuenta && window.trazographCuenta) {
  window.trazographCuenta.abrir(seccionCuenta);
}

function cambiarPerfil(perfil) {
  estado.perfil = perfil;
  $("perfil-rapida").classList.toggle("activo", perfil === "rapida");
  $("perfil-segura").classList.toggle("activo", perfil === "segura");
  $("perfil-segura").classList.toggle("peligroso", false);
  // El perfil "Más segura" es el único que necesita ver las zonas de riesgo.
  estado.zonasVisibles = perfil === "segura";
  aplicarVisibilidadZonas();
  if (estado.origen && estado.destino) calcularRuta();
}

// --------------------------------------------------- selector de paradas
function abrirSelector(opciones = {}) {
  // El buscador es una vista completa: la mira se retira para no taparlo.
  if (estado.mira.activa) activarMira(false);
  const sel = estado.selector;
  sel.para = opciones.para || (!estado.origen ? "origen" : "destino");
  sel.punto = opciones.punto || null;
  sel.items = Object.prototype.hasOwnProperty.call(opciones, "items") ? opciones.items : null;
  sel.desdeMapa = Boolean(opciones.desdeMapa);
  sel.desdeMira = Boolean(opciones.desdeMira);
  sel.lugarActivo = opciones.lugar || null;
  sel.consulta = "";
  sel.lugares = [];
  sel.categoria = "";
  clearTimeout(sel.buscarTimer);

  const titulos = {
    origen: ["¿De dónde sales?", "Se usará como tu origen"],
    destino: ["¿A dónde vas?", "Se usará como tu destino"],
    waypoint: ["Parada intermedia", "La ruta pasará por aquí"],
  };
  const [titulo, contexto] = titulos[sel.para] || titulos.origen;
  $("lb-titulo").textContent = titulo;
  $("lb-contexto").textContent = contexto;
  $("lista-busqueda").classList.remove("oculto");
  cederPaso();
  $("txt-buscar").value = "";
  $("txt-buscar").placeholder = "Universidad, hospital, parada o avenida…";
  $("lb-destacado").classList.add("oculto");
  $("lb-destacado").innerHTML = "";
  $("lb-lugares-bloque").classList.add("oculto");
  $("lb-lugares").innerHTML = "";

  // En móvil no abrimos el teclado automáticamente: primero se ve la lista
  // cercana y el usuario decide si quiere escribir.
  if (window.matchMedia("(min-width: 900px)").matches) $("txt-buscar").focus();

  if (Object.prototype.hasOwnProperty.call(opciones, "cargando")) {
    $("lb-subtitulo").textContent = "Buscando paradas cerca…";
    $("resultados-busqueda").innerHTML = `<p class="pista">Un momento…</p>`;
  }

  // Los filtros se reinician al abrir para no confundir. Si el usuario tocó el
  // mapa, mostramos TODO lo cercano; si busca por su cuenta, priorizamos las
  // paradas de bus (las esquinas quedan a un toque en el filtro).
  const hayPuntosCercanos = Array.isArray(sel.items) && sel.items.length > 0;
  const mostrandoPunto = Boolean(sel.punto) || hayPuntosCercanos;
  sel.filtro = mostrandoPunto ? "todas" : "parada";
  document.querySelectorAll(".chip-filtro").forEach((b) =>
    b.classList.toggle("activo", b.dataset.filtro === sel.filtro)
  );
  document.querySelectorAll(".cat-chip").forEach((b) =>
    b.classList.toggle("activo", b.dataset.categoria === sel.categoria)
  );

  if (hayPuntosCercanos) {
    $("lb-subtitulo").textContent = `Paradas cerca de este punto (${sel.items.length})`;
  }

  const nota = sel.desdeMira
    ? "Estas son las paradas cercanas al punto de la mira. Elige la correcta."
    : sel.punto
      ? "Estas son las paradas cercanas al punto que tocaste. Elige la correcta."
      : "Escribe un lugar (URU, Sabaneta…), una zona o el nombre de una línea. La distancia es aproximada a pie.";
  $("lb-nota").textContent = nota;

  if (opciones.cargando) return;

  if (!estado.nodos.length) {
    // El catálogo aún viaja desde la API: avisamos en vez de mostrar "sin paradas".
    $("lb-subtitulo").textContent = "Cargando paradas…";
    $("resultados-busqueda").innerHTML = `<p class="pista">Cargando el catálogo de paradas…</p>`;
    if (sel.para !== "waypoint") cargarLugaresDestacados();
    return;
  }

  renderBusqueda();
  if (sel.para !== "waypoint") cargarLugaresDestacados();
}

function cerrarBuscador() {
  const selector = $("lista-busqueda");
  if (selector.classList.contains("oculto")) return;
  clearTimeout(estado.selector.buscarTimer);
  estado.selector.consulta = "";
  selector.classList.add("oculto");
  restaurarPaso();
}

const ETIQUETAS_CATEGORIA = {
  UNIVERSIDADES: "Universidades",
  SALUD: "Hospitales y clínicas",
  COLEGIOS: "Colegios e institutos",
  COMPRAS: "Compras y mercados",
  TERMINALES: "Terminales y aeropuertos",
  VIAS: "Avenidas y vías",
  ZONAS: "Zonas y paseos",
};

function lugaresDelSelector(termino) {
  const sel = estado.selector;
  const tokens = normalizar(termino || "").split(/\s+/).filter(Boolean);
  const base = estado.catalogo.length
    ? estado.catalogo
    : [...estado.lugares.values()];
  const enriquecer = (l) => estado.lugares.get(l.id) || l;
  const coincide = (l) => tokens.every((t) =>
    normalizar([l.nombre, ...(l.alias || [])].join(" ")).includes(t));

  if (sel.categoria || !termino) {
    return base
      .filter((l) => !sel.categoria || (l.categoria || "") === sel.categoria)
      .filter(coincide)
      .map(enriquecer)
      .slice(0, sel.categoria ? 40 : 8);
  }

  // Diccionario local de Maracaibo primero: Sabaneta, La Limpia, El Guayabal,
  // Calle 100, Av. Sabaneta… van delante de los resultados remotos y se
  // enriquecen con la parada de bajada si el backend ya la resolvió.
  const locales = base.filter(coincide).map(enriquecer).slice(0, 6);
  const remotas = (sel.lugares || []).filter((l) => !locales.some((x) =>
    normalizar(x.nombre) === normalizar(l.nombre) ||
    distanciaMetros(x.lat, x.lon, l.lat, l.lon) < 80));
  return [...locales, ...remotas].slice(0, 10);
}

function filaLugarHtml(lugar, para) {
  const parada = (lugar.paradas || []).find(esRutable);
  const ref = centroReferencia();
  const distanciaUsuario = ref
    ? ` · a ${formatearDistancia(distanciaMetros(ref.lat, ref.lon, lugar.lat, lugar.lon))} de ti`
    : "";
  const metrosBajada = distanciaLugarParada(lugar, parada);
  const bajada = parada
    ? metrosBajada < 25
      ? `🚏 ${escapar(nombreBase(parada))} · estás en el destino`
      : `🚏 ${escapar(nombreBase(parada))} · 🚶 ${formatearDistancia(metrosBajada)}`
    : "Sin parada registrada cerca";
  return `<button class="fila-lugar" type="button" onclick="elegirLugarPorId('${escapar(lugar.id)}','${para}')">` +
    `<span class="fl-icono" aria-hidden="true">${iconoLugar(lugar.tipo)}</span>` +
    `<span class="fl-info">` +
      `<span class="fl-nombre">${escapar(lugar.nombre)}</span>` +
      `<span class="fl-meta">${escapar(lugar.referencia || lugar.tipo)}${distanciaUsuario}</span>` +
      `<span class="fl-bajada ${parada ? "" : "sin"}">${bajada}</span>` +
    `</span>` +
    `<span class="fl-chevron" aria-hidden="true">›</span>` +
  `</button>`;
}

function renderLugaresSelector(termino) {
  const sel = estado.selector;
  const bloque = $("lb-lugares-bloque");
  const lista = $("lb-lugares");
  // Jerarquía: al elegir ORIGEN primero están las paradas cercanas. Los
  // lugares frecuentes solo aparecen como destino o cuando el usuario busca.
  const mostrar = Boolean(termino) || Boolean(sel.categoria) ||
    (sel.para === "destino" && !sel.punto && !sel.lugarActivo);
  const lugares = mostrar ? lugaresDelSelector(termino) : [];

  if (!lugares.length || sel.para === "waypoint") {
    bloque.classList.add("oculto");
    lista.innerHTML = "";
    return;
  }

  const etiqueta = bloque.querySelector(".lb-sub");
  if (etiqueta) {
    etiqueta.textContent = sel.categoria
      ? `🏛️ ${ETIQUETAS_CATEGORIA[sel.categoria] || "Lugares"} (${lugares.length})`
      : (termino ? `🏛️ Lugares encontrados (${lugares.length})` : "🏛️ Destinos frecuentes");
  }
  lista.innerHTML = lugares.map((l) => filaLugarHtml(l, sel.para)).join("");
  bloque.classList.remove("oculto");
}

function pintarDestacadoSelector(item) {
  const cont = $("lb-destacado");
  if (!item) {
    cont.classList.add("oculto");
    cont.innerHTML = "";
    return;
  }
  const { n, distancia, lineas } = item;
  const info = tipoInfo(n.tipo);
  const accion = estado.selector.para === "origen"
    ? "✅ Estoy en esta parada"
    : (estado.selector.para === "waypoint" ? "➕ Pasar por aquí" : "✅ Usar esta parada");
  const chips = lineas.slice(0, 4).map((l) =>
    `<span class="chip-linea" style="--linea:${colorLinea(l.id)}">${escapar(l.nombre)}</span>`).join("");

  cont.innerHTML =
    `<div class="ld-eyebrow">⭐ ${estado.selector.para === "destino" ? "Parada de bajada sugerida" : "Parada más cercana"}</div>` +
    `<div class="ld-parada">` +
      `<span class="ld-ico" aria-hidden="true">${info.icono}</span>` +
      `<span class="ld-info"><b>${escapar(nombreBase(n))}</b>` +
        `<small>${escapar(info.etiqueta)} · a ${formatearDistancia(distancia)} · 🚶 ${minutosCaminata(distancia)} min</small>` +
        (chips ? `<span class="ld-lineas">${chips}</span>` : "") +
      `</span>` +
    `</div>` +
    `<div class="ld-acciones">` +
      `<button class="btn primario" type="button" onclick="elegirParadaBuscador(${n.id})">${accion}</button>` +
      `<button class="btn secundario" type="button" onclick="caminarAParada(${n.id})">Ir aquí</button>` +
    `</div>`;
  cont.classList.remove("oculto");
}

function renderBusqueda() {
  const sel = estado.selector;
  const ref = sel.punto || estado.miUbicacion || estado.ultimoClic
    || { lat: mapa.getCenter().lat, lon: mapa.getCenter().lng };
  const termino = normalizar($("txt-buscar").value);
  const tokens = termino ? termino.split(/\s+/).filter(Boolean) : [];

  // El buscador por texto siempre consulta el catálogo completo (aunque el
  // usuario haya tocado antes un punto del mapa sin paradas cerca).
  const catalogo = estado.nodos.map((n) => ({
    ...n,
    distancia_metros: distanciaMetros(ref.lat, ref.lon, n.lat, n.lon),
  }));
  let base = (tokens.length || !Array.isArray(sel.items)) ? catalogo : sel.items;

  // Al elegir una categoría de lugar, la lista de paradas se oculta para que
  // el usuario vea solo destinos de ese grupo (sin jerga de "nodos").
  if (sel.categoria) base = [];
  else if (sel.filtro !== "todas") {
    base = base.filter((n) => tipoInfo(n.tipo).filtro === sel.filtro);
  }

  const items = base
    .map((n) => {
      const distancia = n.distancia_metros ?? distanciaMetros(ref.lat, ref.lon, n.lat, n.lon);
      const lineas = lineasDeNodo(n.id);
      return { n, distancia, lineas };
    })
    .filter(({ n, lineas }) => {
      if (!tokens.length) return true;
      const texto = normalizar([
        nombreBase(n),
        n.nombre,
        tipoInfo(n.tipo).etiqueta,
        lineas.map((l) => l.nombre).join(" "),
      ].join(" "));
      return tokens.every((t) => texto.includes(t));
    })
    .sort((a, b) => a.distancia - b.distancia)
    .slice(0, 50);

  // Jerarquía: una sola parada recomendada grande, el resto en una lista.
  const recomendado = (!tokens.length && Array.isArray(sel.items) && sel.items.length && items.length)
    ? items[0]
    : null;
  pintarDestacadoSelector(recomendado);
  renderLugaresSelector(termino);

  const visibles = recomendado
    ? items.filter(({ n }) => n.id !== recomendado.n.id)
    : items;

  if (sel.categoria) {
    $("lb-subtitulo").textContent = "Elige un lugar de la lista";
  } else if (recomendado) {
    const etiqueta = sel.desdeMira ? "Otras paradas cerca de la mira" : "Otras paradas cerca";
    $("lb-subtitulo").textContent = visibles.length
      ? `${etiqueta} (${visibles.length})`
      : "No hay más paradas cerca";
  } else if (tokens.length) {
    $("lb-subtitulo").textContent = `Paradas y esquinas (${visibles.length})`;
  } else if (sel.lugarActivo) {
    $("lb-subtitulo").textContent = `Paradas cerca de ${sel.lugarActivo.nombre}`;
  } else if (!sel.items) {
    $("lb-subtitulo").textContent = sel.punto
      ? "Cerca de este punto"
      : (estado.miUbicacion ? "Cerca de tu ubicación" : "Cerca del centro del mapa");
  }

  const cont = $("resultados-busqueda");
  if (!visibles.length) {
    const mensaje = sel.categoria
      ? `No hay lugares en esta categoría. Prueba con otra categoría o escribe el nombre.`
      : tokens.length
      ? `No encontramos paradas para “${escapar(termino)}”. Prueba con otra zona o línea, o elige un lugar de la lista de arriba.`
      : (Array.isArray(sel.items)
        ? `No hay más paradas a menos de ${formatearDistancia(RADIO_PARADAS_CERCANAS)} de este punto. Toca más cerca de una parada o escribe su nombre o zona.`
        : "No encontramos paradas. Prueba con otra zona o línea, o toca el mapa.");
    cont.innerHTML = `<p class="pista">${mensaje}</p>`;
    return;
  }

  cont.innerHTML = visibles.map(({ n, distancia, lineas }) => {
    const info = tipoInfo(n.tipo);
    const chips = lineas.slice(0, 4).map((l) =>
      `<span class="chip-linea" style="--linea:${colorLinea(l.id)}">${escapar(l.nombre)}</span>`).join("");
    const extra = lineas.length > 4 ? `<span class="chip-linea mas">+${lineas.length - 4}</span>` : "";
    return `
      <button class="fila-parada" type="button" onclick="elegirParadaBuscador(${n.id})">
        <span class="fp-icono" aria-hidden="true">${info.icono}</span>
        <span class="fp-info">
          <span class="fp-nombre">${escapar(nombreBase(n))}</span>
          <span class="fp-meta">${escapar(info.etiqueta)} · a ${formatearDistancia(distancia)} · 🚶 ${minutosCaminata(distancia)} min</span>
          ${chips ? `<span class="fp-lineas">${chips}${extra}</span>` : `<span class="fp-lineas"><span class="chip-linea sin">Sin línea de bus</span></span>`}
        </span>
      </button>`;
  }).join("");
}

function programarBusquedaLugares() {
  const sel = estado.selector;
  const texto = $("txt-buscar").value.trim();
  clearTimeout(sel.buscarTimer);
  sel.consulta = texto;

  if (texto.length < 2) {
    sel.lugares = [];
    renderBusqueda();
    return;
  }

  renderBusqueda();
  const consulta = texto;
  sel.buscarTimer = setTimeout(async () => {
    if (estado.selector.consulta !== consulta) return;
    try {
      const ref = estado.selector.punto || estado.miUbicacion || estado.ultimoClic;
      const params = new URLSearchParams({
        texto: consulta,
        limite: "5",
        radio_paradas: String(RADIO_LUGARES),
      });
      if (sel.categoria) params.set("categoria", sel.categoria);
      if (ref) {
        params.set("lat", ref.lat);
        params.set("lon", ref.lon);
      }
      const lugares = await pedirJson("/lugares?" + params.toString());
      if (estado.selector.consulta !== consulta) return;
      guardarLugares(lugares);
      sel.lugares = lugares;
    } catch (_) {
      if (estado.selector.consulta !== consulta) return;
      sel.lugares = [];
    }
    if (estado.selector.consulta === consulta) renderBusqueda();
  }, 260);
}

window.elegirParadaBuscador = function (id, paraForzado) {
  const nodo = estado.nodos.find((n) => n.id === id)
    || (estado.selector.items || []).find((n) => n.id === id)
    || estado.cercanos.find((n) => n.id === id);
  if (!nodo) return;
  const para = paraForzado || estado.selector.para;
  cerrarBuscador();
  $("txt-buscar").value = "";
  $("txt-buscar").blur();
  asignarPunto(para, nodo);
};

function cambiarFiltro(filtro) {
  estado.selector.filtro = filtro;
  document.querySelectorAll(".chip-filtro").forEach((b) => b.classList.toggle("activo", b.dataset.filtro === filtro));
  renderBusqueda();
}

function cambiarCategoria(categoria) {
  estado.selector.categoria = categoria || "";
  document.querySelectorAll(".cat-chip").forEach((b) =>
    b.classList.toggle("activo", (b.dataset.categoria || "") === estado.selector.categoria)
  );
  $("txt-buscar").value = "";
  programarBusquedaLugares();
  renderBusqueda();
}

// ------------------------------------------------ solicitudes de parada
async function procesarNacimientos() {
  try {
    const res = await pedirJson("/solicitudes-parada/procesar-nacimientos", { method: "POST" });
    if (res.nacidas && res.nacidas.length) {
      const paradas = res.nacidas.filter((n) => n.tipo_nacimiento === "PARADA").length;
      const rutas = res.nacidas.length - paradas;
      const partes = [];
      if (paradas) partes.push(`${paradas} parada(s)`);
      if (rutas) partes.push(`${rutas} ruta(s)`);
      toast(`🌱 Nacieron ${partes.join(" y ")} desde las solicitudes ciudadanas.`, 6000, "exito");
      await cargarDatos();
    }
    return res;
  } catch (_) {
    return null;
  }
}

async function cargarSolicitudes() {
  try {
    await procesarNacimientos();
    const items = await pedirJson("/solicitudes-parada");
    renderSolicitudes(items);
    await cargarMapaCalor();
  } catch (error) {
    $("solicitudes-lista").innerHTML =
      `<p class="pista">No se pudieron cargar las solicitudes: ${escapar(error.message)}</p>`;
  }
}

function barraProgreso(porcentaje, clase = "") {
  const pct = Math.max(0, Math.min(100, Math.round(Number(porcentaje) || 0)));
  return `<div class="barra-progreso ${clase}"><span style="width:${pct}%"></span></div>`;
}

function avisoRiesgoSolicitud(s) {
  if (!s.zona_riesgo) return "";
  const z = s.zona_riesgo;
  return `<div class="aviso-riesgo">⚠️ Cerca de una zona de cuidado: <b>${escapar(z.nombre)}</b> ` +
    `(riesgo ${z.nivel_peligro}/5, a ${Math.round(z.distancia_metros)} m). ` +
    `TrazoGraph revisará la seguridad antes de habilitar la parada.</div>`;
}

function renderSolicitudes(items) {
  const cont = $("solicitudes-lista");
  if (!items.length) {
    cont.innerHTML = `<p class="pista">Aún no hay solicitudes. ¡Propón una parada o línea!</p>`;
    return;
  }
  cont.innerHTML = items
    .map((s) => {
      const aprobada = s.estado === "APROBADA" ? " aprobada" : "";
      return `
      <div class="tarjeta-feed solicitud${aprobada}">
        <div class="cabecera">
          <span class="tipo">${s.linea_deseada ? "🚌 " + escapar(s.linea_deseada) : "📝 Solicitud"}</span>
          <span class="meta">${escapar(s.estado)}</span>
        </div>
        <p>${escapar(s.texto)}</p>
        ${s.referencia ? `<div class="meta">📍 ${escapar(s.referencia)}</div>` : ""}
        <div class="progreso-solicitud">
          <div class="meta">Apoyos ${s.apoyos}/${s.apoyos_objetivo} · faltan ${s.apoyos_faltantes}</div>
          ${barraProgreso((s.progreso_apoyos || 0) * 100)}
          <div class="meta">Tiempo ${s.dias_transcurridos}/${s.dias_objetivo} días · faltan ${s.dias_faltantes}</div>
          ${barraProgreso((s.progreso_tiempo || 0) * 100, "tiempo")}
        </div>
        ${avisoRiesgoSolicitud(s)}
        <div class="votos">
          <button class="voto si" onclick="apoyarSolicitud(${s.id})">👍 Apoyar (${s.apoyos})</button>
          ${s.puede_nacer ? `<button class="voto si btn-nacer" onclick="nacerSolicitud(${s.id})">🌱 Crear ${s.lat != null ? "parada" : "ruta"}</button>` : ""}
        </div>
      </div>`;
    })
    .join("");
}

window.apoyarSolicitud = async function (id) {
  try {
    await pedirJson(`/solicitud-parada/${id}/apoyar`, { method: "POST" });
    toast("¡Apoyo registrado!", 2000, "exito");
    cargarSolicitudes();
  } catch (error) {
    toast("Error: " + error.message, 4000, "error");
  }
};

window.nacerSolicitud = async function (id) {
  try {
    const res = await pedirJson(`/solicitud-parada/${id}/nacer`, { method: "POST" });
    if (res.nacida) {
      toast(
        res.tipo_nacimiento === "PARADA"
          ? `🌱 ¡Nueva parada creada! ${res.nombre || ""}`
          : "🌱 ¡Propuesta de ruta aprobada para planificación!",
        6000,
        "exito"
      );
      await cargarDatos();
    } else if (res.motivo === "UMBRAL_NO_ALCANZADO") {
      toast("Aún no se alcanzan los apoyos ni los días necesarios para que nazca.", 5000);
    } else {
      toast("Esta solicitud ya fue procesada.", 4000);
    }
    await cargarSolicitudes();
  } catch (error) {
    toast("Error: " + error.message, 5000, "error");
  }
};

window.nacerFoco = (id) => window.nacerSolicitud(id);

// ------------------------------------------------------ mapa de calor
async function cargarMapaCalor() {
  try {
    const datos = await pedirJson("/mapa-calor-paradas");
    estado.focosCalor = datos.focos || [];
    pintarCalor();
    renderFocosCalor();
  } catch (error) {
    const cont = $("focos-calor-lista");
    if (cont) {
      cont.innerHTML =
        `<p class="pista">No se pudo cargar el mapa de calor: ${escapar(error.message)}</p>`;
    }
  }
}

function colorCalor(nivel) {
  if (nivel >= 0.75) return "#FF3D00";
  if (nivel >= 0.45) return "#FFB300";
  return "#FFD54F";
}

function pintarCalor() {
  capaCalor.clearLayers();
  if (!estado.calorVisible) return;
  for (const f of estado.focosCalor) {
    const color = colorCalor(f.nivel);
    const radio = Math.max(120, Number(f.radio_metros) || 200);
    for (let i = 3; i >= 1; i--) {
      L.circle([f.lat, f.lon], {
        pane: "calor",
        radius: radio * (i / 3),
        stroke: false,
        fillColor: color,
        fillOpacity: 0.1 + f.nivel * 0.09,
        interactive: false,
      }).addTo(capaCalor);
    }
    const riesgo = f.zona_riesgo
      ? `<br>⚠️ Zona de cuidado: ${escapar(f.zona_riesgo.nombre)} (${f.zona_riesgo.nivel_peligro}/5)`
      : "";
    L.circleMarker([f.lat, f.lon], {
      pane: "calor",
      radius: 7,
      color,
      fillColor: color,
      fillOpacity: 0.95,
    }).addTo(capaCalor).bindPopup(
      `<b>🔥 Foco ciudadano</b><br>` +
      `${f.total_solicitudes} solicitud(es) · ${f.apoyos} apoyo(s)<br>` +
      `Intensidad ${Math.round(f.nivel * 100)}%${riesgo}`
    );
  }
}

function renderFocosCalor() {
  const cont = $("focos-calor-lista");
  if (!cont) return;
  const focos = estado.focosCalor;
  if (!focos.length) {
    cont.innerHTML = `<p class="pista">Aún no hay focos: las solicitudes con ubicación aparecerán aquí.</p>`;
    return;
  }
  cont.innerHTML = focos
    .map((f, i) => {
      const riesgo = f.zona_riesgo
        ? `<span class="riesgo-badge n${f.zona_riesgo.nivel_peligro}">⚠️ ${escapar(f.zona_riesgo.nombre)}</span>`
        : `<span class="riesgo-badge n1">✅ Sin zona crítica cerca</span>`;
      return `
      <div class="tarjeta-feed foco-calor">
        <div class="cabecera">
          <span class="tipo">🔥 Foco ${i + 1} · ${f.total_solicitudes} solicitud(es)</span>
          <span class="meta">${f.apoyos} apoyo(s)</span>
        </div>
        ${barraProgreso(f.nivel * 100)}
        <div class="meta">${riesgo}</div>
        ${f.puede_nacer && f.solicitud_nacible_id
          ? `<button class="voto si btn-nacer" onclick="nacerFoco(${f.solicitud_nacible_id})">🌱 Hacer nacer la parada</button>`
          : ""}
      </div>`;
    })
    .join("");
}

async function toggleCalor(forzar) {
  estado.calorVisible = forzar ?? !estado.calorVisible;
  const btn = $("btn-calor");
  if (estado.calorVisible) {
    if (!mapa.hasLayer(capaCalor)) capaCalor.addTo(mapa);
    await cargarMapaCalor();
  } else if (mapa.hasLayer(capaCalor)) {
    mapa.removeLayer(capaCalor);
  }
  if (btn) {
    btn.classList.toggle("activo", estado.calorVisible);
    btn.textContent = estado.calorVisible ? "🔥 Ocultar mapa de calor" : "🔥 Mapa de calor";
  }
  const leyenda = $("calor-leyenda");
  if (leyenda) leyenda.classList.toggle("oculto", !estado.calorVisible);
}

function abrirSolicitud() {
  pintaSolicitudUbicacion();
  $("modal-solicitud").classList.remove("oculto");
}

function pintaSolicitudUbicacion() {
  const u = estado.ultimoClic || estado.miUbicacion;
  $("solicitud-ubicacion").textContent = u
    ? `Ubicación: ${u.lat.toFixed(4)}, ${u.lon.toFixed(4)}`
    : "Ubicación: sin punto (usa “Usar punto del mapa” para fijarla).";
}

async function enviarSolicitud() {
  const texto = $("txt-solicitud").value.trim();
  if (texto.length < 5) return toast("Describe tu solicitud (mínimo 5 caracteres).");
  const u = estado.ultimoClic || estado.miUbicacion;
  const payload = {
    texto,
    linea_deseada: $("txt-linea-deseada").value.trim() || null,
    referencia: $("txt-referencia").value.trim() || null,
    usuario_id: estado.usuarioId,
    alias: "Vecino TrazoGraph",
  };
  if (u) { payload.lat = u.lat; payload.lon = u.lon; }
  try {
    await pedirJson("/solicitar-parada", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    $("modal-solicitud").classList.add("oculto");
    $("txt-solicitud").value = "";
    $("txt-linea-deseada").value = "";
    $("txt-referencia").value = "";
    toast("¡Solicitud enviada! Gracias por aportar.", 4000, "exito");
    cargarSolicitudes();
  } catch (error) {
    toast("Error enviando solicitud: " + error.message, 5000, "error");
  }
}

// -------------------------------------------------------- asistente (chat)
const AVATAR_ASISTENTE = "asistente_avatar.png?v=20261124e";
let chatIniciado = false;
let reconocimientoVoz = null;

function alternarChat(abrir) {
  const panel = $("chat");
  const visible = abrir ?? panel.classList.contains("oculto");
  panel.classList.toggle("oculto", !visible);
  if (visible) cederPaso();
  else restaurarPaso();
  if (visible) {
    if (!chatIniciado) {
      chatIniciado = true;
      agregarMensajeChat("¡Hola! Soy el asistente de TrazoGraph. ¿Dónde estás y a dónde quieres ir?", "bot");
      cargarFaq();
    }
    $("chat-texto").focus();
  }
}

let chatSecuencia = 0;
let chatDestinoPendiente = null;

function cancelarSecuenciaChat() { chatSecuencia += 1; quitarTypingChat(); return chatSecuencia; }
function esperaChat(ms, token) {
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(token === chatSecuencia), Math.max(0, ms || 0));
    // no stored; token check is enough
  });
}
function agregarMensajeChat(texto, quien, opciones) {
  const cont = $("chat-mensajes");
  const div = document.createElement("div");
  div.className = "chat-burbuja " + (quien === "user" ? "usuario" : "bot");
  if (quien === "user") {
    div.innerHTML = escapar(texto).replace(/\n/g, "<br>");
  } else {
    const avatar = document.createElement("img");
    avatar.className = "chat-burbuja-avatar";
    avatar.src = AVATAR_ASISTENTE;
    avatar.alt = "";
    const cuerpo = document.createElement("span");
    cuerpo.innerHTML = escapar(texto).replace(/\n/g, "<br>");
    div.append(avatar, cuerpo);
  }
  cont.appendChild(div);
  requestAnimationFrame(function(){ cont.scrollTo({ top: cont.scrollHeight, behavior: "smooth" }); });
  return div;
}
function mostrarTypingChat() {
  quitarTypingChat();
  const cont = $("chat-mensajes");
  const div = document.createElement("div");
  div.id = "chat-typing";
  div.className = "chat-burbuja bot typing";
  div.innerHTML = `<img class="chat-burbuja-avatar" src="${AVATAR_ASISTENTE}" alt=""><span class="typing-dots"><span>.</span><span>.</span><span>.</span> Calculando...</span>`;
  cont.appendChild(div);
  requestAnimationFrame(function(){ cont.scrollTo({ top: cont.scrollHeight, behavior: "smooth" }); });
}
function quitarTypingChat() { const t = $("chat-typing"); if (t) t.remove(); }
async function decirPasoChat(texto, token, ms) {
  if (token !== chatSecuencia) return false;
  mostrarTypingChat();
  const ok = await esperaChat(ms == null ? 2800 : ms, token);
  quitarTypingChat();
  if (!ok || token !== chatSecuencia) return false;
  agregarMensajeChat(texto, "bot");
  return true;
}

/** Texto de tarifa/transbordo construido desde la fuente central de precios
 *  (config.js). Si la configuración no estuviera cargada, se conserva la
 *  respuesta del backend, que usa la misma tarifa de api/enrich.py. */
function respuestaTarifaDesdeConfig(intencion) {
  const T = window.TRAZAGRAPH_TARIFAS;
  if (!T || !Number.isFinite(T.pasajeUsd) || !Number.isFinite(T.pasajeBs)) return null;
  const usd = T.usd || ((v) => "US$ " + Number(v).toFixed(2));
  const bs = T.bs || ((v) => "Bs " + Number(v).toLocaleString("es-VE"));
  const intro = intencion === "transbordo"
    ? "En un transbordo no hay recargo especial: se cuenta otro abordaje. "
    : "El pasaje base de transporte público es una tarifa legal por persona y abordaje. ";
  return intro +
    `Un abordaje en bus o carro por puesto cuesta ${usd(T.pasajeUsd)} (${bs(T.pasajeBs)}). ` +
    "Al cambiar a otra línea se suma un nuevo abordaje por cada tramo en bus/carro " +
    "por puesto; caminar entre paradas sigue siendo gratis. " +
    `Ejemplo: 2 abordajes = ${usd(T.pasajeUsd * 2)} (${bs(T.pasajeBs * 2)}). ` +
    "Consulta la ruta exacta en el mapa para ver el total acumulado.";
}

async function cargarFaq() {
  try {
    const faq = await pedirJson("/asistente/faq");
    pintarSugerenciasChat(faq.slice(0, 5).map((f) => f.pregunta));
  } catch (_) {
    pintarSugerenciasChat([]);
  }
}

function pintarSugerenciasChat(preguntas) {
  const cont = $("chat-sugerencias");
  cont.innerHTML = preguntas
    .map((p) => `<button type="button" class="chip-sugerencia">${escapar(p)}</button>`)
    .join("");
  cont.querySelectorAll(".chip-sugerencia").forEach((b) =>
    b.addEventListener("click", () => enviarChat(b.textContent))
  );
}

function iniciarVozChat() {
  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SpeechRecognition) {
    toast("Tu navegador no soporta reconocimiento de voz.", 4000);
    return;
  }
  if (reconocimientoVoz) {
    try { reconocimientoVoz.stop(); } catch (_) {}
    reconocimientoVoz = null;
    const estadoVoz = $("chat-voz-estado");
    estadoVoz.classList.add("oculto");
    estadoVoz.textContent = "";
    const btnVoz = $("btn-chat-voz");
    btnVoz.classList.remove("primario");
    btnVoz.classList.add("secundario");
    return;
  }
  reconocimientoVoz = new SpeechRecognition();
  reconocimientoVoz.lang = "es-VE";
  reconocimientoVoz.interimResults = false;
  reconocimientoVoz.maxAlternatives = 1;
  const estadoVoz = $("chat-voz-estado");
  const btnVoz = $("btn-chat-voz");
  estadoVoz.textContent = "Escuchando... habla ahora";
  estadoVoz.classList.remove("oculto");
  estadoVoz.classList.add("activo");
  btnVoz.classList.remove("secundario");
  btnVoz.classList.add("primario");
  reconocimientoVoz.onresult = (ev) => {
    const transcript = ev.results[0][0].transcript || "";
    if (transcript.trim()) {
      $("chat-texto").value = transcript;
      enviarChat(transcript);
    }
  };
  reconocimientoVoz.onerror = () => {
    estadoVoz.textContent = "No se pudo escuchar. Intenta de nuevo.";
    estadoVoz.classList.remove("activo");
    btnVoz.classList.remove("primario");
    btnVoz.classList.add("secundario");
    setTimeout(() => { estadoVoz.classList.add("oculto"); estadoVoz.textContent = ""; }, 2000);
    reconocimientoVoz = null;
  };
  reconocimientoVoz.onend = () => {
    estadoVoz.classList.add("oculto");
    estadoVoz.classList.remove("activo");
    estadoVoz.textContent = "";
    btnVoz.classList.remove("primario");
    btnVoz.classList.add("secundario");
    reconocimientoVoz = null;
  };
  try { reconocimientoVoz.start(); } catch (_) {}
}

function nodoDesdeDato(n) {
  if (!n || !n.id) return null;
  const base = estado.nodos.find((x) => x.id === n.id) || {};
  return { ...base, ...n };
}
function nombreLineaRuta(ruta) {
  if (!ruta) return "";
  const tramoBus = (ruta.tramos || []).find((t) => t.modo !== "pie" && (t.linea_nombre || t.linea_id));
  if (tramoBus) return tramoBus.linea_nombre || (estado.lineas.find((l) => l.id === tramoBus.linea_id)?.nombre) || "una línea";
  return (ruta.lineas_usadas || [])[0] || "";
}

async function ejecutarFlujoGuiaAsistente(pregunta, token) {
  if (token !== chatSecuencia) return;
  const ctx = { texto: String(pregunta || ""), usuario_id: estado.usuarioId, preferencia_seguridad: estado.perfil === "segura" };
  if (estado.miUbicacion) { ctx.lat = estado.miUbicacion.lat; ctx.lon = estado.miUbicacion.lon; }
  if (estado.origen && estado.origen.id) ctx.origen_id = estado.origen.id;
  if (chatDestinoPendiente && chatDestinoPendiente.id) ctx.destino_id = chatDestinoPendiente.id;
  else if (estado.destino && estado.destino.id) ctx.destino_id = estado.destino.id;

  let d;
  try { mostrarTypingChat(); d = await pedirJson("/asistente", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(ctx) }); }
  finally { quitarTypingChat(); }
  if (token !== chatSecuencia) return;
  const datos = d.datos || {};
  if (datos.destino_lugar) chatDestinoPendiente = { ...(chatDestinoPendiente || {}), ...datos.destino_lugar };
  if (datos.destino_sugerido) chatDestinoPendiente = { ...(chatDestinoPendiente || {}), ...datos.destino_sugerido };
  if (datos.parada_destino) chatDestinoPendiente = { ...(chatDestinoPendiente || {}), parada: datos.parada_destino };
  if (chatDestinoPendiente && chatDestinoPendiente.nombre) avisoSuperior("Destino: " + chatDestinoPendiente.nombre, "info", 3000);

  const necesitaUbicacion = (datos.necesita_ubicacion || datos.auto_ubicar) && !estado.miUbicacion;
  if (necesitaUbicacion) {
    await decirPasoChat("Tengo tu destino" + (chatDestinoPendiente?.nombre ? ` (${chatDestinoPendiente.nombre})` : "") + ". Dame un momento para ubicarte y recalcular la ruta exacta hacia tu destino...", token, 1000);
    if (token !== chatSecuencia) return;
    await solicitarUbicacionParaAsistente(String(pregunta || "Calcular ruta desde mi ubicación"), token, { continuarFlujo: true });
    return;
  }

  const origenSug = nodoDesdeDato(datos.origen_sugerido);
  const paradaDestino = nodoDesdeDato(datos.parada_destino || datos.destino_sugerido);
  if (origenSug) { estado.origen = origenSug; if (typeof pintarSelector==="function") pintarSelector(); avisoSuperior("Origen: " + nombreBase(origenSug), "exito", 3000); }
  const nombreDestino = chatDestinoPendiente?.nombre || datos.destino_lugar?.nombre || paradaDestino?.nombre || estado.destino?.nombre || "tu destino";
  if (!await decirPasoChat(`Paso 1: Te ubico cerca de ${origenSug ? nombreBase(origenSug) : "tu zona actual"}. Tu parada de salida más cercana es ${origenSug ? nombreBase(origenSug) : "la parada sugerida"} y vamos hacia ${nombreDestino}.`, token, 2600)) return;

  if (paradaDestino) { estado.destino = paradaDestino; if (typeof pintarSelector==="function") pintarSelector(); avisoSuperior("Seleccionando destino: " + nombreDestino, "info", 2800); }
  if (typeof actualizarBotonCalcular==="function") actualizarBotonCalcular(); else { const b=$("btn-calcular"); if (b) b.disabled=!(estado.origen&&estado.destino); }
  if (!await decirPasoChat(`Paso 2: Estoy ajustando origen, destino y buscando la mejor ruta/bus hacia ${nombreDestino}...`, token, 2800)) return;

  if (!(estado.origen && estado.destino)) {
    agregarMensajeChat(d.respuesta || "Necesito origen y destino para trazar la ruta.", "bot");
    if (d.sugerencias?.length) pintarSugerenciasChat(d.sugerencias);
    return;
  }

  let ruta;
  try { mostrarTypingChat(); ruta = await buscarRuta(); } catch (e) { quitarTypingChat(); if (token === chatSecuencia) agregarMensajeChat("No pude trazar la ruta: " + (e && e.message ? e.message : "intenta de nuevo"), "bot"); return; }
  quitarTypingChat();
  if (token !== chatSecuencia) return;
  pintarRuta(ruta); mostrarResultados(ruta); mostrarTarjetaRuta(ruta); cambiarTab("rutas");
  const linea = nombreLineaRuta(ruta);
  avisoSuperior("Ruta trazada: " + (linea ? `toma la línea ${linea}` : "ruta lista"), "exito", 3400);
  if (!await decirPasoChat(`Paso 3: ${linea ? `Toma la línea ${linea}` : "Ya tracé la mejor ruta disponible"}. Ya puedes ver el trazado en el mapa.`, token, 2800)) return;

  const guia = Array.isArray(datos.guia) ? datos.guia : [];
  const resumen = guia.length ? guia.map((g, i) => `${i + 1}. ${g}`).join("\n") : resumirViaje(ruta);
  if (!await decirPasoChat(`Paso 4: Esto es lo que tienes que hacer:\n${resumen}`, token, 2900)) return;
  avisoSuperior("Guía lista en el mapa", "exito", 2800);
  setTimeout(() => { if (token === chatSecuencia) alternarChat(false); }, 900);
  if (d.sugerencias?.length) pintarSugerenciasChat(d.sugerencias);
}

async function enviarChat(texto) {
  const pregunta = (texto ?? $("chat-texto").value).trim();
  if (!pregunta) return;
  const token = cancelarSecuenciaChat();
  agregarMensajeChat(pregunta, "user");
  $("chat-texto").value = "";
  pintarSugerenciasChat([]);

  const m = pregunta.match(/(?:ir a|llegar a|llegue a|voy a|vamos a|hacia|destino a|destino)\s+([a-záéíóúñ0-9\s\.\-]{3,60})$/i);
  if (m && !/mi ubicaci[oó]n|mi parada|origen/i.test(m[1])) chatDestinoPendiente = { ...(chatDestinoPendiente || {}), nombre: m[1].trim() };

  const esViaje = /(?:como llego|c[oó]mo llego|ir a|voy a|ruta|llevame|ll[eé]vame|destino|ujgh|universidad|calcular ruta)/i.test(pregunta) || !!chatDestinoPendiente;
  try {
    if (esViaje) { await ejecutarFlujoGuiaAsistente(pregunta, token); return; }
    const payload = { texto: pregunta, usuario_id: estado.usuarioId };
    if (estado.origen && estado.origen.id) payload.origen_id = estado.origen.id;
    if (estado.destino && estado.destino.id) payload.destino_id = estado.destino.id;
    if (estado.miUbicacion) { payload.lat = estado.miUbicacion.lat; payload.lon = estado.miUbicacion.lon; }
    mostrarTypingChat();
    const d = await pedirJson("/asistente", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
    quitarTypingChat();
    if (token !== chatSecuencia) return;
    const esTarifa = d.intencion === "tarifa" || d.intencion === "transbordo";
    agregarMensajeChat(esTarifa ? (respuestaTarifaDesdeConfig(d.intencion) || d.respuesta) : d.respuesta, "bot");
    if (d.sugerencias?.length) pintarSugerenciasChat(d.sugerencias);
  } catch (error) {
    quitarTypingChat();
    const msg = error && error.message ? error.message : "ocurrió un problema temporal";
    console.error("TrazoGraph chat error:", error);
    if (token === chatSecuencia) agregarMensajeChat("Ups, no pude responder ahora (" + msg + "). Puedes intentar de nuevo.", "bot");
  }
}

async function activarMiUbicacion() {
  logAccion("ubicacion.solicitud", {
    contexto_seguro: window.isSecureContext,
    protocolo: location.protocol,
    host: location.host,
  });
  toast("Buscando tu ubicación…");

  let pos;
  try {
    pos = await pedirUbicacion();
  } catch (error) {
    logAccion(
      "ubicacion.error",
      {
        codigo: error && error.code,
        motivo: error && error.motivo,
        mensaje: error && error.message,
        contexto_seguro: window.isSecureContext,
      },
      "error"
    );
    toast(mensajeErrorUbicacion(error), 8000, "error");
    return;
  }

  const { latitude: lat, longitude: lon, accuracy } = pos.coords;
  const dentro = puntoEnLimitesMapa(lat, lon);
  const punto = dentro ? { lat, lon } : acotarALimitesMapa(lat, lon);
  logAccion("ubicacion.obtenida", { lat, lon, precision_m: accuracy, dentro_limites: dentro });
  if (!punto) return;
  estado.miUbicacion = punto;
  estado.precisionUbicacion = accuracy;
  estado.ubicacionFijadaManual = false;
  pintarMiUbicacion(punto.lat, punto.lon, accuracy);
  actualizarChipUbicacion();
  if (!dentro) {
    toast("Tu ubicación está fuera del área de Maracaibo. Se usó el punto más cercano dentro del mapa.", 7000);
  } else if (esUbicacionAproximada()) {
    toast(mensajeUbicacionAproximada(), 9000);
  }
  mapa.setView([punto.lat, punto.lon], 15);
  pintaSeleccion();

  // Una sola pantalla: mostramos la parada recomendada y las alternativas
  // sin abrir el buscador ni asignar el origen a ciegas.
  $("hoja").classList.remove("compacta");
  seleccionarPanel("mapa");

  try {
    const { nodos, radio } = await buscarParadasCerca(punto.lat, punto.lon, 12);
    logAccion("paradas.cercanas", { total: nodos.length, radio_metros: radio, dentro_limites: dentro });
    mostrarCercaCard(nodos, punto);
    actualizarInicio();

    if (!estado.cercanos.length) {
      toast(
        `No hay paradas a ${formatearDistancia(LIMITE_CAMINATA_PARADA)} de tu ubicación. ` +
        "Toca el mapa o escribe el nombre de una parada.",
        8000,
        "error"
      );
    } else {
      const principal = estado.cercanos[0];
      const distancia = distanciaMetros(lat, lon, principal.lat, principal.lon);
      toast(
        `Parada más cercana: ${nombreBase(principal)}, a ${formatearDistancia(distancia)}. ` +
        "Toca “Estoy en esta parada” para usarla.",
        7000,
        "exito"
      );
    }
  } catch (error) {
    logAccion("paradas.error", { mensaje: error && error.message }, "error");
    toast(
      "Ubicación lista, pero no se pudieron cargar paradas: " + (error && error.message),
      7000,
      "error"
    );
  }
}

function centrarEnMiUbicacion() {
  logAccion("ubicacion.centrar", { tiene_ubicacion: Boolean(estado.miUbicacion) });
  if (!estado.miUbicacion) return activarMiUbicacion();
  mapa.setView([estado.miUbicacion.lat, estado.miUbicacion.lon], 15);
}

// --------------------------------------------------------------- eventos
const tabsApp = Array.from(document.querySelectorAll(".tab"));
tabsApp.forEach((b) => b.addEventListener("click", () => { cambiarTab(b.dataset.tab); cerrarMenu(); }));
tabsApp.forEach((b) => b.addEventListener("keydown", (e) => {
  if (!["ArrowRight", "ArrowLeft"].includes(e.key)) return;
  const grupo = Array.from(b.parentElement.querySelectorAll(".tab"));
  const i = grupo.indexOf(b);
  const paso = e.key === "ArrowRight" ? 1 : -1;
  const siguiente = grupo[(i + paso + grupo.length) % grupo.length];
  e.preventDefault();
  cambiarTab(siguiente.dataset.tab);
  siguiente.focus();
}));

["pago-contado", "pago-pase"].forEach((id) => {
  const b = $(id);
  if (!b) return;
  b.addEventListener("click", () => {
    if (b.disabled) return;
    estado.formaPago = b.dataset.forma;
    actualizarFormaPago();
  });
});

const btnIniciarPlan = $("btn-iniciar-plan");
if (btnIniciarPlan) btnIniciarPlan.addEventListener("click", () => {
  salirInicio();
  $("hoja").classList.remove("compacta");
  seleccionarPanel("mapa");
  const origen = $("btn-origen");
  if (origen) origen.focus();
});

function cerrarModalReporte() {
  $("modal-reporte").classList.add("oculto");
  restaurarPaso();
}
$("btn-cerrar-modal").addEventListener("click", cerrarModalReporte);
$("modal-reporte").addEventListener("click", (e) => { if (e.target.id === "modal-reporte") cerrarModalReporte(); });
document.querySelectorAll(".btn-reporte").forEach((b) => b.addEventListener("click", () => enviarReporte(b.dataset.tipo)));

$("btn-calcular").addEventListener("click", calcularRuta);
$("btn-ver-detalle").addEventListener("click", () => {
  logAccion("ruta.ver_paso_actual", {
    origen_id: estado.origen?.id ?? null,
    destino_id: estado.destino?.id ?? null,
  });
  ocultarTarjetaRuta();
  $("hoja").classList.remove("oculto", "compacta");
  $("panel-rutas").classList.remove("oculto");
  $("panel-mapa").classList.add("oculto");
  seleccionarPanel("rutas");
  // Mostramos solo el paso actual (y el botón "Iniciar navegación"). La lista
  // completa sigue plegada para no saturar la vista ni tapar el mapa.
  const paso = $("paso-actual");
  if (paso) {
    requestAnimationFrame(() => {
      try { paso.scrollIntoView({ behavior: "smooth", block: "nearest" }); } catch (_) {}
    });
  }
});
$("btn-cerrar-tarjeta").addEventListener("click", ocultarTarjetaRuta);
$("btn-iniciar-guia").addEventListener("click", iniciarNavegacion);
$("btn-nav-finalizar").addEventListener("click", () => {
  // Se respeta la forma de pago elegida en la ruta: si el usuario va a pagar al
  // subir, se guarda el gasto real; si usa el pase, se dice cuánto cubrió.
  if (window.trazographCuenta && estado.ruta) {
    const cuenta = window.trazographCuenta;
    const datosViaje = datosBoletoRuta(estado.ruta);
    const usarPase = estado.formaPago === "pase" && cuenta.hayPase();
    cuenta.pintarBoletoViaje(datosViaje, usarPase);
    if (cuenta.registrarViaje(usarPase)) {
      toast((usarPase ? "🎫 " : "🧾 ") + cuenta.resumenGasto(datosViaje, usarPase), 4200, "exito");
    }
  }
  cerrarNavegacion();
});
$("btn-nav-cerrar").addEventListener("click", () => cerrarNavegacion());
$("btn-nav-finalizar").title = "Finalizar el recorrido y volver al mapa";

// Avanzar de paso al tocar el banner (sin GPS es la única forma de avanzar).
$("nav-banner").addEventListener("click", avanzarPasoNav);

// Selector de modo / estimación rápida (antes de iniciar).
document.querySelectorAll(".modo-opcion").forEach((boton) => {
  boton.addEventListener("click", () => seleccionarModo(boton.dataset.modo));
});

// Controles de la barra de navegación.
$("btn-nav-recentrar").addEventListener("click", () => {
  estado.nav.siguiendo = true;
  $("btn-nav-recentrar").classList.add("activo");
  if (estado.miUbicacion) {
    mapa.panTo([estado.miUbicacion.lat, estado.miUbicacion.lon], { animate: true, duration: 0.4 });
  } else {
    activarMiUbicacion();
  }
});
$("btn-nav-cambiar-modo").addEventListener("click", cambiarModoNav);
$("btn-nav-pausar").addEventListener("click", pausarNav);
$("btn-nav-recalcular").addEventListener("click", recalcularDesdeMiUbicacion);

// Mover el mapa a mano deja de seguir al usuario; el botón 🎯 lo restaura.
mapa.on("dragstart", () => {
  if (!estado.nav.activa || !estado.nav.siguiendo) return;
  estado.nav.siguiendo = false;
  $("btn-nav-recentrar").classList.remove("activo");
  toast("Seguimiento pausado. Pulsa 🎯 para volver a tu ubicación.", 2400);
});
$("btn-reportar-evento").addEventListener("click", abrirModalReporte);
$("btn-parada-flexible").addEventListener("click", registrarParadaFlexible);
$("btn-solicitar-parada").addEventListener("click", abrirSolicitud);
$("btn-cerrar-solicitud").addEventListener("click", () => $("modal-solicitud").classList.add("oculto"));
$("modal-solicitud").addEventListener("click", (e) => { if (e.target.id === "modal-solicitud") $("modal-solicitud").classList.add("oculto"); });
$("btn-enviar-solicitud").addEventListener("click", enviarSolicitud);
$("btn-usar-centro").addEventListener("click", () => {
  estado.ultimoClic = { lat: mapa.getCenter().lat, lon: mapa.getCenter().lng };
  pintaSolicitudUbicacion();
});
$("btn-refrescar-feed").addEventListener("click", cargarFeed);
const btnCalor = $("btn-calor");
if (btnCalor) btnCalor.addEventListener("click", () => toggleCalor());
const chkZonas = $("chk-zonas");
if (chkZonas) {
  chkZonas.addEventListener("change", () => {
    estado.zonasVisibles = chkZonas.checked;
    aplicarVisibilidadZonas();
  });
}
$("btn-reportar").addEventListener("click", () => { cerrarMenu(); abrirModalReporte(); });
$("btn-add-waypoint").addEventListener("click", activarModoWaypoint);
$("btn-asistente").addEventListener("click", () => { cerrarMenu(); alternarChat(true); });
$("btn-cerrar-chat").addEventListener("click", () => alternarChat(false));
$("chat-form").addEventListener("submit", (e) => { e.preventDefault(); enviarChat(); });
const btnChatVoz = document.getElementById("btn-chat-voz");
if (btnChatVoz) btnChatVoz.addEventListener("click", iniciarVozChat);
$("perfil-rapida").addEventListener("click", () => cambiarPerfil("rapida"));
$("perfil-segura").addEventListener("click", () => cambiarPerfil("segura"));
// Un único acceso a la cuenta; el modal ya incluye boleto y viajes.
$("btn-cuenta").addEventListener("click", () => {
  cerrarMenu();
  if (window.trazographCuenta) window.trazographCuenta.abrir("cuenta");
});
  // En modo consulta estos botones devuelven a la pantalla de acceso para crear
  // usuario o entrar con una cuenta guardada en este equipo.
  const btnCrearCuenta = $("btn-crear-cuenta");
  if (btnCrearCuenta) btnCrearCuenta.addEventListener("click", () => {
    cerrarMenu();
    if (window.trazographUsuario) window.trazographUsuario.cerrarSesion();
    window.location.href = "app.html?crear=1";
  });
  const btnIngresarMenu = $("btn-ingresar");
  if (btnIngresarMenu) btnIngresarMenu.addEventListener("click", () => {
    cerrarMenu();
    if (window.trazographUsuario) window.trazographUsuario.cerrarSesion();
    window.location.href = "app.html";
  });

$("btn-hero-ubicacion").addEventListener("click", activarMiUbicacion);
// Sin GPS (o cuando el mapa abrió en otro punto): ubicar con la mira central.
$("btn-hero-parada").addEventListener("click", () => activarMira(true, "origen"));
/** Abre el selector de puntos desde cualquier campo del panel, incluso
 *  cuando en PC la hoja quedó oculta tras calcular la ruta. */
function abrirSelectorDesdePanel(para) {
  $("hoja").classList.remove("oculto", "compacta");
  $("panel-mapa").classList.remove("oculto");
  $("panel-rutas").classList.add("oculto");
  ocultarTarjetaRuta();
  seleccionarPanel("mapa");
  abrirSelector({ para });
}

$("btn-origen").addEventListener("click", () => abrirSelectorDesdePanel("origen"));
$("btn-destino").addEventListener("click", () => abrirSelectorDesdePanel("destino"));
$("btn-buscar-destino").addEventListener("click", () => abrirSelectorDesdePanel("destino"));
$("btn-intercambiar").addEventListener("click", intercambiarPuntos);
$("btn-colocar-origen").addEventListener("click", (evento) => {
  evento.stopPropagation();
  activarModoColocarOrigen(!estado.modoColocarOrigen);
});

// Mira central: un solo toque para entrar/salir, otro para confirmar.
function alternarMira() { activarMira(!estado.mira.activa); }
["btn-mira-top", "btn-mira-centro"].forEach((id) => {
  const b = $(id);
  if (b) b.addEventListener("click", (evento) => { evento.stopPropagation(); alternarMira(); });
});
["btn-mira-origen", "btn-mira-destino"].forEach((id) => {
  const b = $(id);
  if (!b) return;
  b.addEventListener("click", () => {
    estado.mira.para = id === "btn-mira-destino" ? "destino" : "origen";
    pintarMira();
  });
});
const btnMiraConfirmar = $("btn-mira-confirmar");
if (btnMiraConfirmar) btnMiraConfirmar.addEventListener("click", confirmarMira);
const btnMiraParadas = $("btn-mira-paradas");
if (btnMiraParadas) btnMiraParadas.addEventListener("click", verParadasMira);
const btnMiraLimpiar = $("btn-mira-limpiar");
if (btnMiraLimpiar) btnMiraLimpiar.addEventListener("click", () => activarMira(false));
$("btn-volver-plan").addEventListener("click", () => {
  cerrarNavegacion();
  $("panel-rutas").classList.add("oculto");
  $("panel-mapa").classList.remove("oculto");
  $("hoja").classList.remove("oculto", "compacta");
  seleccionarPanel("mapa");
});

const btnCerrarRutas = document.getElementById("btn-cerrar-rutas");
if (btnCerrarRutas) {
  btnCerrarRutas.addEventListener("click", () => {
    cerrarNavegacion();
    $("panel-rutas").classList.add("oculto");
    $("panel-mapa").classList.remove("oculto");
    $("hoja").classList.remove("oculto", "compacta");
    seleccionarPanel("mapa");
    // Volver al selector de origen/destino sin borrar puntos
    pintarMarcadores();
    pintaSeleccion();
    actualizarEstadoPlan();
  });
}

const btnCerrarPanelMapa = document.getElementById("btn-cerrar-panel-mapa");
if (btnCerrarPanelMapa) {
  btnCerrarPanelMapa.addEventListener("click", () => {
    const hoja = $("hoja");
    if (!hoja) return;
    // No dejamos la hoja invisible sin salida: volvemos a la invitación inicial,
    // que deja el mapa libre y muestra un único botón para retomar.
    hoja.classList.remove("oculto", "compacta", "cede-paso");
    hoja.classList.add("inicio");
    actualizarSeccionTop("mapa");
    ocultarTarjetaRuta();
    $("btn-iniciar-plan").focus();
  });
}

/** Con una ruta calculada/activa el grafo general pasa a segundo plano: el CSS
 *  baja sus capas al 10% sin tocar los panes `rutaActiva` ni `navCursor`. */
function actualizarFocoRuta() {
  document.body.classList.toggle("ruta-activa", Boolean(estado.ruta));
}

/** Invalida todo resultado calculado: rutas, geometrías y textos. Se usa al
 *  cambiar cualquier punto y al limpiar, para que nunca queden datos pegados
 *  de un origen/destino anterior. */
function resetResultadoRuta() {
  estado.ruta = null;
  estado.rutaBus = null;
  estado.rutaPie = null;
  estado.geometriasViales = { activa: false, inicial: null, final: null };
  estado.avisosEnrutamiento = [];
  estado.modoViaje = "bus";
  estado.reintentandoPie = false;
  capaRuta.clearLayers();
  $("advertencias").innerHTML = "";
  quitarAvisoPie();
  $("ruta-resumen").innerHTML = "";
  if (window.trazographCuenta) window.trazographCuenta.limpiarBoletoViaje();
  $("paso-actual").innerHTML = "";
  $("ruta-pasos").innerHTML = "";
  $("ruta-bajada").innerHTML = "";
  $("ruta-bajada").classList.add("oculto");
  $("ruta-contenido").classList.add("oculto");
  $("ruta-vacio").classList.remove("oculto");
  ocultarTarjetaRuta();
  document.querySelectorAll(".modo-opcion").forEach((boton) => {
    boton.classList.toggle("activo", boton.dataset.modo === "bus");
    boton.disabled = false;
    boton.removeAttribute("title");
  });
  actualizarFocoRuta();
  pintarPOIs();
}

/** Reinicio completo pedido por el botón "Limpiar": origen, destino,
 *  navegación, rutas, capas del mapa y todos los paneles de información. */
function limpiarTodo() {
  if (estado.nav.activa) cerrarNavegacion();
  estado.origen = null;
  estado.destino = null;
  estado.origenPunto = null;
  estado.ubicacionFijadaManual = false;
  estado.destinoLugar = null;
  estado.cercanos = [];
  estado.waypoints = [];
  estado.modoSeleccion = null;
  activarModoColocarOrigen(false);
  resetResultadoRuta();
  capaGuia.clearLayers();
  capaFlechas.clearLayers();
  capaYo.clearLayers();
  // Las referencias deben morir con la capa: si no, la siguiente lectura GPS
  // intentaría mover un marker que ya no está en el mapa.
  marcadorYo = null;
  circuloPrecisionYo = null;
  $("btn-add-waypoint").classList.remove("activo");
  $("cerca-card").classList.add("oculto");
  $("cerca-card").innerHTML = "";
  $("destino-sugerencias").classList.add("oculto");
  $("destino-sugerencias").innerHTML = "";
  $("destino-lugar").classList.add("oculto");
  $("destino-lugar").innerHTML = "";
  $("sel-origen").textContent = "Elige tu parada de salida";
  $("sel-destino").textContent = "Elige tu parada de llegada";
  $("sel-origen").title = "";
  $("sel-destino").title = "";
  $("hoja").classList.remove("oculto", "compacta");
  $("panel-mapa").classList.remove("oculto");
  $("panel-rutas").classList.add("oculto");
  cerrarBuscador();
  cerrarMenu();
  seleccionarPanel("mapa");
  pintarMarcadores();
  pintarWaypoints();
  pintaSeleccion();
  pintarDestinoLugar();
  actualizarInicio();
  actualizarEstadoPlan();
  toast("Viaje limpiado. Elige un nuevo origen.", 2000);
}
$("btn-limpiar").addEventListener("click", limpiarTodo);

const btnLimpiarOrigen = document.getElementById("btn-limpiar-origen");
if (btnLimpiarOrigen) {
  btnLimpiarOrigen.addEventListener("click", (e) => {
    e.stopPropagation();
    if (!estado.origen) return;
    estado.origen = null;
    estado.origenPunto = null;
    estado.ubicacionFijadaManual = false;
    activarModoColocarOrigen(false);
    // Sin origen, un "lugar de llegada" con caminata final no tiene sentido.
    estado.destinoLugar = null;
    resetResultadoRuta();
    cerrarBuscador();
    pintarMarcadores();
    pintaSeleccion();
    pintarDestinoLugar();
    actualizarInicio();
    actualizarEstadoPlan();
    toast("Origen quitado. Toca «Estoy en» para elegir otro.", 2200);
  });
}

const btnLimpiarDestino = document.getElementById("btn-limpiar-destino");
if (btnLimpiarDestino) {
  btnLimpiarDestino.addEventListener("click", (e) => {
    e.stopPropagation();
    if (!estado.destino && !estado.destinoLugar) return;
    estado.destino = null;
    estado.destinoLugar = null;
    resetResultadoRuta();
    cerrarBuscador();
    pintarMarcadores();
    pintaSeleccion();
    pintarDestinoLugar();
    actualizarInicio();
    actualizarEstadoPlan();
    toast("Destino quitado. Toca «Quiero llegar a» para elegir otro.", 2200);
  });
}

$("btn-mi-ubicacion").addEventListener("click", activarMiUbicacion);
$("btn-ubicacion-top").addEventListener("click", centrarEnMiUbicacion);

$("btn-tema").addEventListener("click", () => {
  const nuevo = document.body.dataset.tema === "oscuro" ? "claro" : "oscuro";
  document.body.dataset.tema = nuevo;
  localStorage.setItem("trazograph_tema", nuevo);
  cerrarMenu();
});

$("btn-buscar").addEventListener("click", () => {
  salirInicio();
  abrirSelectorDesdePanel(!estado.origen ? "origen" : "destino");
});
$("txt-buscar").addEventListener("input", programarBusquedaLugares);
$("btn-cerrar-busqueda").addEventListener("click", cerrarBuscador);
document.querySelectorAll(".chip-filtro").forEach((b) =>
  b.addEventListener("click", () => cambiarFiltro(b.dataset.filtro))
);
document.querySelectorAll(".cat-chip").forEach((b) =>
  b.addEventListener("click", () => cambiarCategoria(b.dataset.categoria))
);

$("btn-menu").addEventListener("click", (e) => { e.stopPropagation(); alternarMenu(); });
const chipUsuarioTop = $("chip-usuario-top");
if (chipUsuarioTop) chipUsuarioTop.addEventListener("click", (e) => {
  e.stopPropagation();
  alternarMenu();
});
$("menu").addEventListener("click", (e) => e.stopPropagation());
document.addEventListener("click", (e) => {
  if (!e.target.closest("#menu") && !e.target.closest("#btn-menu") &&
      !e.target.closest("#chip-usuario-top")) cerrarMenu();
  // Un clic en el mapa abre el selector de paradas cercanas: no lo cerramos aquí.
  if (e.target.closest("#mapa")) return;

  // Al tocar un lugar, el propio manejador vuelve a pintar la lista y el
  // elemento pulsado queda desconectado del DOM. `composedPath()` conserva
  // los ancestros originales y evita cerrar el selector por error.
  const ruta = typeof e.composedPath === "function" ? e.composedPath() : [e.target];
  const dentroSelector = ruta.some((el) =>
    el && el.nodeType === 1 && (el.id === "lista-busqueda" || el.closest?.("#lista-busqueda")));
  const enDisparador = ["#btn-buscar", "#btn-origen", "#btn-destino",
    "#btn-buscar-destino", "#btn-add-waypoint", "#btn-limpiar-origen",
    "#btn-limpiar-destino", "#btn-colocar-origen", "#btn-mira-top",
    "#btn-mira-centro", "#mira-panel"]
    .some((sel) => e.target.closest(sel));
  if (!dentroSelector && !enDisparador) cerrarBuscador();
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    cerrarBuscador();
    cerrarMenu();
    if (estado.mira.activa) activarMira(false);
    if (!$("modal-reporte").classList.contains("oculto")) cerrarModalReporte();
  }
});

function configurarGestoHoja() {
  const hoja = $("hoja");
  const asa = $("asa-hoja");
  if (!hoja || !asa) return;
  let arrastrando = false;
  let inicioY = 0;
  let inicioTranslate = 0;
  let ultimoY = 0;
  let ultimoT = 0;
  let movio = false;

  function ocultaActual() {
    return hoja.classList.contains("oculta-abajo") ? Math.max(0, hoja.offsetHeight - 34) : 0;
  }
  function aplicarTranslate(y, animar) {
    const maxOculta = Math.max(0, hoja.offsetHeight - 34);
    const val = Math.min(Math.max(0, y), maxOculta);
    hoja.style.transition = animar ? "transform .28s cubic-bezier(.22,.61,.36,1)" : "none";
    hoja.style.transform = "translateY(" + val + "px)";
    hoja.classList.toggle("oculta-abajo", val >= maxOculta - 2);
  }
  let invalidateMapaTimer = 0;
  function programarInvalidateMapa() {
    if (invalidateMapaTimer) clearTimeout(invalidateMapaTimer);
    invalidateMapaTimer = setTimeout(() => {
      invalidateMapaTimer = 0;
      try { mapa.invalidateSize({ animate: false }); } catch (_) {}
    }, 320);
  }
  function mostrarHoja(animar) { aplicarTranslate(0, animar !== false); programarInvalidateMapa(); }
  function ocultarHoja(animar) { aplicarTranslate(Math.max(0, hoja.offsetHeight - 34), animar !== false); programarInvalidateMapa(); }

  asa.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 && e.pointerType !== "touch") return;
    if (hoja.classList.contains("cede-paso")) return;
    arrastrando = true; movio = false;
    inicioY = e.clientY; ultimoY = e.clientY; ultimoT = performance.now();
    inicioTranslate = ocultaActual();
    hoja.classList.add("arrastrando");
    hoja.style.transition = "none";
    try { asa.setPointerCapture(e.pointerId); } catch (_) {}
    e.preventDefault();
  });

  asa.addEventListener("pointermove", (e) => {
    if (!arrastrando) return;
    const dy = e.clientY - inicioY;
    if (Math.abs(dy) > 4) movio = true;
    ultimoY = e.clientY; ultimoT = performance.now();
    aplicarTranslate(inicioTranslate + dy, false);
    e.preventDefault();
  });

  function finalizar(e) {
    if (!arrastrando) return;
    arrastrando = false;
    hoja.classList.remove("arrastrando");
    try { asa.releasePointerCapture(e.pointerId); } catch (_) {}
    const dy = e.clientY - inicioY;
    const dt = Math.max(1, performance.now() - ultimoT);
    const vy = (e.clientY - ultimoY) / dt; // px/ms
    const maxOculta = Math.max(0, hoja.offsetHeight - 34);
    const actual = Math.min(Math.max(0, inicioTranslate + dy), maxOculta);
    const umbral = maxOculta * 0.28;

    if (!movio) {
      // toque rápido: alternar
      if (hoja.classList.contains("oculta-abajo") || actual > umbral) mostrarHoja(true);
      else ocultarHoja(true);
    } else if (vy > 0.45 || actual > umbral) {
      ocultarHoja(true);
    } else if (vy < -0.45 || actual <= umbral) {
      mostrarHoja(true);
    } else {
      mostrarHoja(true);
    }

    if (hoja.classList.contains("oculta-abajo")) {
      if (estado.ruta) mostrarTarjetaRuta(estado.ruta);
    } else {
      ocultarTarjetaRuta();
    }
  }

  asa.addEventListener("pointerup", finalizar);
  asa.addEventListener("pointercancel", (e) => { if (arrastrando) { arrastrando = false; hoja.classList.remove("arrastrando"); mostrarHoja(true); } });
  asa.addEventListener("click", (e) => { e.preventDefault(); }); // click manejado por pointerup tap
  window.__mostrarHoja = mostrarHoja;
  window.__ocultarHoja = ocultarHoja;
}
configurarGestoHoja();

// ------------------------------------------------------------- arranque
document.body.dataset.tema = localStorage.getItem("trazograph_tema") || "oscuro";
cambiarTab("mapa");
arranqueInicial = false;
actualizarEstadoPlan();
actualizarFormaPago();
// Instalamos los sensores una sola vez: la brújula también orienta el punto
// azul antes de iniciar la navegación (y no pide permisos de forma agresiva).
instalarOrientacion();
cargarDatos();

}