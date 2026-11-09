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

// Base de la API: mismo origen por defecto; en producción (Netlify) se define
// window.TRAZAGRAPH_API_BASE desde config.js para apuntar al backend en Railway.
const API = (window.TRAZAGRAPH_API_BASE || "").replace(/\/+$/, "");
const RADIO_PARADAS_CERCANAS = 1200;
const RADIO_LUGARES = 4000;
const RADIO_FEED_KM = 3;
const MIN_POR_KM_CAMINATA = 12; // ~5 km/h
const TIPOS_RUTABLES = new Set(["PARADA_AUTOBUS", "ESQUINA"]);

const PALETA_LINEAS = [
  "#00E676", "#29B6F6", "#FFB300", "#FF5252",
  "#B388FF", "#18FFFF", "#FF80AB", "#69F0AE",
];
const COLOR_PIE = "#94A3B8";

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
  AEROPUERTO: "✈️",
  HOSPITAL: "🏥",
  AVENIDA: "🛣️",
  MUNICIPIO: "🗺️",
  ZONA: "🏭",
};

const estado = {
  nodos: [], tramos: [], lineas: [], flexibles: [], zonas: [], lineasPorNodo: new Map(),
  focosCalor: [], calorVisible: false,
  origen: null, destino: null, waypoints: [],
  destinoLugar: null, cercanos: [], lugares: new Map(), lugaresCargados: false,
  ultimoClic: null, miUbicacion: null, precisionUbicacion: null,
  modoSeleccion: null,
  perfil: "rapida", ruta: null,
  usuarioId: obtenerUsuarioId(),
  selector: {
    para: "origen", punto: null, items: null, filtro: "todas", desdeMapa: false,
    lugares: [], lugarActivo: null, buscarTimer: null, consulta: "",
  },
  guia: { pasos: [], indice: 0 },
  caminata: {
    activa: false, destino: null, tipo: "parada", nombre: "",
    watchId: null, heading: null, sensor: false, llegada: false,
    alLlegar: null, temporizadorSensor: null,
  },
  capaGuiaActual: null,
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
function toast(mensaje, ms = 3200, clase = "") {
  const el = $("toast");
  el.textContent = mensaje;
  el.className = "toast " + clase;
  clearTimeout(el._t);
  el._t = setTimeout(() => (el.className = "toast oculto"), ms);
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

function pedirJson(uri, opciones) {
  return fetch(API + uri, opciones).then(async (respuesta) => {
    if (!respuesta.ok) {
      let detalle = `${respuesta.status} ${respuesta.statusText}`;
      try { detalle = (await respuesta.json()).detail || detalle; } catch (_) {}
      const id = respuesta.headers.get("X-Request-ID");
      const error = new Error(id ? `${detalle} [id: ${id}]` : detalle);
      error.requestId = id || null;
      error.status = respuesta.status;
      throw error;
    }
    return respuesta.status === 204 ? null : respuesta.json();
  });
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

function esRutable(nodo) {
  return Boolean(nodo && TIPOS_RUTABLES.has(nodo.tipo));
}

function rumbo(lat1, lon1, lat2, lon2) {
  const rad = (g) => (g * Math.PI) / 180;
  const y = Math.sin(rad(lon2 - lon1)) * Math.cos(rad(lat2));
  const x =
    Math.cos(rad(lat1)) * Math.sin(rad(lat2)) -
    Math.sin(rad(lat1)) * Math.cos(rad(lat2)) * Math.cos(rad(lon2 - lon1));
  return (Math.atan2(y, x) * 180) / Math.PI;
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
  return Math.max(1, Math.round((Number(metros) / 1000) * MIN_POR_KM_CAMINATA));
}

function centroReferencia() {
  return estado.miUbicacion || estado.ultimoClic
    || { lat: mapa.getCenter().lat, lon: mapa.getCenter().lng };
}

// --------------------------------------------------------------------- mapa
const mapa = L.map("mapa", { zoomControl: false }).setView([10.64, -71.60], 12);
L.control.zoom({ position: "topright" }).addTo(mapa);

L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
  maxZoom: 19,
  attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
}).addTo(mapa);

const capaTramos = L.layerGroup().addTo(mapa);
const capaRiesgo = L.layerGroup().addTo(mapa);
// El calor ciudadano va por debajo de las zonas de precaución: la seguridad
// siempre se dibuja encima de la demanda de paradas.
mapa.createPane("calor");
mapa.getPane("calor").style.zIndex = 350;
const capaCalor = L.layerGroup();
const capaZonas = L.layerGroup().addTo(mapa);
const capaNodos = L.markerClusterGroup({
  maxClusterRadius: 55,
  showCoverageOnHover: false,
  spiderfyOnMaxZoom: true,
  disableClusteringAtZoom: 16,
  removeOutsideVisibleBounds: true,
}).addTo(mapa);
const capaFlexibles = L.layerGroup().addTo(mapa);
const capaFeed = L.layerGroup().addTo(mapa);
const capaRuta = L.layerGroup().addTo(mapa);
const capaGuia = L.layerGroup().addTo(mapa);
const capaYo = L.layerGroup().addTo(mapa);

let marcadorOrigen = null, marcadorDestino = null, marcadorYo = null;
let marcadoresWaypoints = [];

const iconoOrigen = L.divIcon({ className: "pin", html: "🟢", iconSize: [22, 22] });
const iconoDestino = L.divIcon({ className: "pin", html: "🔴", iconSize: [22, 22] });
const iconoYo = L.divIcon({ className: "pin", html: "🔵", iconSize: [22, 22] });
const iconoWaypoint = L.divIcon({ className: "pin", html: "🟡", iconSize: [20, 20] });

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
    indexarLineasPorNodo();
    dibujarRed();
    actualizarChips(estadoRed);
    pintarZonas();
    if (!$("lista-busqueda").classList.contains("oculto")) renderBusqueda();
  } catch (error) {
    toast("No se pudo cargar el mapa: " + error.message, 6000, "error");
  }
}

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
    const color = t.modo === "AUTOBUS" ? colorLinea(t.linea_id) : COLOR_PIE;
    L.polyline(t.coords, {
      color, weight: t.modo === "AUTOBUS" ? 3 : 1.5,
      opacity: t.modo === "AUTOBUS" ? 0.8 : 0.4,
      dashArray: t.modo === "AUTOBUS" ? null : "4 6",
    }).addTo(capaTramos).bindPopup(
      `<b>Tramo ${t.id}</b><br>${t.modo === "AUTOBUS" ? "Bus · " + escapar(t.linea_nombre || "—") : "A pie"}<br>` +
      `Tiempo: ${minutos(t.tiempo_base_min)} · Factor ${t.peso_dinamico}` +
      (t.nivel_riesgo_peatonal >= 3 ? `<br>⚠️ Riesgo peatonal ${t.nivel_riesgo_peatonal}/5` : "") +
      (t.pavimentado ? "" : "<br>🚧 Sin pavimento")
    );
    if (t.nivel_riesgo_peatonal >= 4) {
      L.polyline(t.coords, { color: "#FF5252", weight: 7, opacity: 0.22 }).addTo(capaRiesgo);
    }
  }

  for (const n of estado.nodos) {
    const info = tipoInfo(n.tipo);
    const lineas = lineasDeNodo(n.id);
    const chips = lineas.length
      ? `<div class="popup-lineas">${lineas.slice(0, 4).map((l) =>
          `<span class="chip-linea" style="--linea:${colorLinea(l.id)}">${escapar(l.nombre)}</span>`).join("")}</div>`
      : "";
    L.marker([n.lat, n.lon], {
      title: nombreBase(n),
      icon: L.divIcon({ className: "pin", html: info.icono, iconSize: [20, 20] }),
    }).addTo(capaNodos).bindPopup(
      `<div class="popup-parada">` +
      `<b>${escapar(nombreBase(n))}</b><br><small>${escapar(info.etiqueta)}</small>` +
      chips +
      `<div class="popup-acciones">` +
      `<button type="button" onclick="usarNodo(${n.id}, 'origen')">Salir de aquí</button>` +
      `<button type="button" onclick="usarNodo(${n.id}, 'destino')">Ir aquí</button>` +
      `</div></div>`
    );
  }

  for (const f of estado.flexibles) {
    L.circleMarker([f.lat, f.lon], {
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
    capa.setStyle({ color: "#FF5252", weight: 1.5, fillColor: "#FF5252", fillOpacity: intensidad });
    capa.addTo(capaZonas).bindPopup(
      `<b>${escapar(z.nombre)}</b><br><small>${escapar(z.tipo_riesgo)} · riesgo ${z.nivel_peligro}/5</small>`
    );
  }
  const lista = $("zonas-lista");
  lista.innerHTML = estado.zonas.length
    ? estado.zonas.map((z) => `
        <div class="tarjeta-feed">
          <div class="cabecera">
            <span class="tipo">${escapar(z.nombre)}</span>
            <span class="riesgo-badge n${z.nivel_peligro}">${z.nivel_peligro}/5</span>
          </div>
          <div class="meta">${escapar(z.tipo_riesgo)}</div>
        </div>`).join("")
    : `<p class="pista">No hay zonas de cuidado registradas.</p>`;
}

// ----------------------------------------------------------------- selección
window.usarNodo = function (id, para) {
  const n = estado.nodos.find((x) => x.id === id);
  if (!n) return;
  mapa.closePopup();
  asignarPunto(para || (estado.origen ? "destino" : "origen"), n);
};

function asignarPunto(para, nodo, opciones = {}) {
  if (para === "waypoint") return agregarWaypoint(nodo);

  if (para === "origen") {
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
  const paradas = (lugar.paradas || []).filter(esRutable);
  if (!paradas.length) {
    toast(
      `No encontramos una parada registrada cerca de ${lugar.nombre}. Toca el mapa para buscar otra zona.`,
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
    estado.selector.filtro = "todas";
    document.querySelectorAll(".chip-filtro").forEach((b) =>
      b.classList.toggle("activo", b.dataset.filtro === "todas")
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
  asignarPunto("destino", sugerida, { lugar });
  cerrarBuscador();
  const faltanMetros = Number(sugerida.distancia_metros) ||
    distanciaMetros(sugerida.lat, sugerida.lon, lugar.lat, lugar.lon);
  if (!estado.origen) {
    toast(
      `Destino: ${lugar.nombre}. Bájate en ${nombreBase(sugerida)} y camina ${formatearDistancia(faltanMetros)}. Ahora elige de dónde sales.`,
      7000,
      "exito"
    );
  } else {
    toast(
      `Destino: ${lugar.nombre}. Bájate en ${nombreBase(sugerida)} y camina ${formatearDistancia(faltanMetros)}.`,
      6500,
      "exito"
    );
  }
}
window.elegirLugar = elegirLugar;


// Compatibilidad con código previo: asigna al primer hueco libre.
function elegirPunto(nodo) {
  asignarPunto(!estado.origen ? "origen" : "destino", nodo);
}

function intercambiarPuntos() {
  if (!estado.origen && !estado.destino) return toast("Todavía no elegiste paradas.");
  [estado.origen, estado.destino] = [estado.destino, estado.origen];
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
  const distancia = Number(estado.destino.distancia_metros) ||
    distanciaMetros(estado.destino.lat, estado.destino.lon, lugar.lat, lugar.lon);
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
      const extra = parada
        ? `Bájate en ${escapar(nombreBase(parada))} · ${formatearDistancia(parada.distancia_metros)} a pie`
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
  const conDistancia = rutables.map((n) => ({
    nodo: n,
    distancia: centro
      ? distanciaMetros(centro.lat, centro.lon, n.lat, n.lon)
      : Number(n.distancia_metros) || Infinity,
  })).sort((a, b) => a.distancia - b.distancia);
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
      `<button class="btn secundario" type="button" onclick="caminarAParada(${principal.nodo.id})">🧭 Guíame</button>` +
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
  iniciarCaminata({
    lat: nodo.lat,
    lon: nodo.lon,
    nombre: nombreBase(nodo),
    tipo: "parada",
    alLlegar: () => {
      asignarPunto("origen", nodo);
      toast(`Origen: ${nombreBase(nodo)}. Ahora elige a dónde vas.`, 4500, "exito");
      if (!estado.destino) abrirSelector({ para: "destino" });
    },
  });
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
  $("btn-calcular").disabled = !(tieneOrigen && tieneDestino);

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
    marcadorOrigen = L.marker([estado.origen.lat, estado.origen.lon], { icon: iconoOrigen, zIndexOffset: 600 })
      .addTo(mapa).bindPopup(`<b>Origen</b><br>${escapar(nombreBase(estado.origen))}`);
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
}

function pintarMiUbicacion(lat, lon, precision) {
  capaYo.clearLayers();
  marcadorYo = L.marker([lat, lon], { icon: iconoYo, zIndexOffset: 500 })
    .addTo(capaYo).bindPopup(`Estás aquí${precision ? ` (±${Math.round(precision)} m)` : ""}`);
  if (precision && precision > 0) {
    L.circle([lat, lon], {
      radius: Math.min(precision, 250),
      color: "#29B6F6", weight: 1, fillColor: "#29B6F6", fillOpacity: 0.12,
    }).addTo(capaYo);
  }
}

// ------------------------------------------- tocar el mapa = paradas cerca
mapa.on("click", async (evento) => {
  estado.ultimoClic = { lat: evento.latlng.lat, lon: evento.latlng.lng };
  const para = !estado.origen ? "origen" : (!estado.destino ? "destino" : "destino");
  abrirSelector({
    para,
    punto: estado.ultimoClic,
    desdeMapa: true,
    items: [],
    cargando: true,
  });
  try {
    const { nodos, radio } = await buscarParadasCerca(
      evento.latlng.lat,
      evento.latlng.lng,
      10
    );
    logAccion("mapa.paradas_cercanas", { total: nodos.length, radio_metros: radio });
    if (nodos.length) {
      estado.selector.items = nodos;
      $("lb-subtitulo").textContent = `Paradas cerca de este punto (${nodos.length})`;
      renderBusqueda();
    } else {
      estado.selector.items = [];
      $("lb-subtitulo").textContent = "Sin paradas cerca de este punto";
      renderBusqueda();
    }
  } catch (error) {
    logAccion("mapa.error_paradas", { mensaje: error && error.message }, "error");
    estado.selector.items = null;
    toast("No se pudieron cargar las paradas cercanas: " + error.message, 5000, "error");
    renderBusqueda();
  }
});

// ------------------------------------------------------------ rutas y tarifa
async function calcularRuta() {
  if (!estado.origen || !estado.destino) {
    toast("Elige primero tu origen y tu destino.");
    actualizarEstadoPlan();
    return;
  }
  capaRuta.clearLayers();
  $("ruta-vacio").classList.add("oculto");
  $("ruta-contenido").classList.remove("oculto");

  try {
    const datos = await pedirJson("/calcular-ruta", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        origen_id: estado.origen.id,
        destino_id: estado.destino.id,
        waypoints: estado.waypoints.map((w) => w.id),
        preferencia_seguridad: estado.perfil === "segura",
      }),
    });
    estado.ruta = datos;
    estado.guia = { pasos: construirPasos(datos), indice: 0 };
    dibujarRuta(datos);
    pintaRuta(datos);
    seleccionarPanel("rutas");
    $("hoja").classList.remove("compacta");
    ocultarTarjetaRuta();
    actualizarEstadoPlan();
  } catch (error) {
    toast("Sin ruta: " + error.message, 6000, "error");
  }
}

function dibujarRuta(datos) {
  capaRuta.clearLayers();
  (datos.tramos_ruta || []).forEach((t) => {
    if (!t.coords || t.coords.length < 2) return;
    const color = t.modo === "AUTOBUS" ? colorLinea(t.linea_id) : COLOR_PIE;
    L.polyline(t.coords, { color, weight: 6, opacity: 0.92 }).addTo(capaRuta);
    if ((t.nivel_peligro_zona || 0) >= 4) {
      L.polyline(t.coords, { color: "#FF5252", weight: 9, opacity: 0.4, dashArray: "2 8" }).addTo(capaRuta);
    }
  });
  const capas = capaRuta.getLayers();
  if (estado.destinoLugar && estado.destino) {
    const lugar = estado.destinoLugar;
    L.polyline(
      [[estado.destino.lat, estado.destino.lon], [lugar.lat, lugar.lon]],
      { color: "#00E676", weight: 4, opacity: 0.85, dashArray: "2 8" }
    ).addTo(capaRuta);
    L.marker([lugar.lat, lugar.lon], {
      icon: L.divIcon({ className: "pin lugar", html: "🏁", iconSize: [24, 24] }),
      zIndexOffset: 700,
    }).addTo(capaRuta).bindPopup(
      `<b>${escapar(lugar.nombre)}</b><br>` +
      `<small>Bájate en ${escapar(nombreBase(estado.destino))} y camina ` +
      `${formatearDistancia(estado.destino.distancia_metros || 0)}.</small>`
    );
  }
  if (capas.length) {
    try { mapa.fitBounds(capaRuta.getBounds(), { padding: [40, 40] }); } catch (_) {}
  }
}

// Agrupa tramos consecutivos del mismo modo/línea en "tramos del viaje".
function construirPasos(datos) {
  const tramos = (datos.tramos_ruta || []).filter((t) => t.coords && t.coords.length >= 2);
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
      ultimo.coords.push(...t.coords.slice(1));
    } else {
      grupos.push({ modo: t.modo, linea_id: t.linea_id, linea_nombre: t.linea_nombre, tramos: [t], coords: [...t.coords] });
    }
  }

  const pasos = grupos.map((g) => {
    const inicioId = g.tramos[0].origen_id ?? null;
    const finId = g.tramos[g.tramos.length - 1].destino_id ?? null;
    const finNombre = finId != null
      ? nombreNodo(finId)
      : (g.modo === "PIE" ? "tu destino" : "la próxima parada");
    const inicioNombre = inicioId != null
      ? nombreNodo(inicioId)
      : (g.modo === "AUTOBUS" ? "la parada de origen" : "tu ubicación");
    let distancia = g.tramos.reduce((s, t) => s + (Number(t.distancia_metros) || 0), 0);
    if (!distancia) distancia = distanciaPolilinea(g.coords);
    const tiempo = g.tramos.reduce((s, t) => s + (Number(t.tiempo_base_min) || 0), 0);
    // Un solo pasaje por abordaje: los tramos consecutivos de la misma línea
    // comparten tarifa (el backend ya no la suma por tramo). Si el grupo
    // empieza con un tramo sin tarifa, buscamos la primera conocida.
    const tarifa = g.modo === "AUTOBUS"
      ? Number((g.tramos.find((t) => Number(t.tarifa_bolivares) > 0) || {}).tarifa_bolivares || 0)
      : 0;

    if (g.modo === "AUTOBUS") {
      return {
        icono: "🚌",
        titulo: `Toma la línea ${g.linea_nombre || "de bus"}`,
        detalle: `Sube en ${inicioNombre}. Bájate en ${finNombre}.`,
        meta: [tiempo ? `≈ ${minutos(tiempo)}` : null, tarifa ? formatearBs(tarifa) : null]
          .filter(Boolean).join(" · "),
        coords: g.coords,
        modo: g.modo,
        linea_id: g.linea_id,
        bajada: finNombre,
        bajadaId: finId,
        destinoNombre: finNombre,
      };
    }
    return {
      icono: "🚶",
      titulo: distancia ? `Camina ${formatearDistancia(distancia)}` : "Camina",
      detalle: `Hacia ${finNombre}.`,
      meta: [tiempo ? `≈ ${minutos(tiempo)}` : null, "a pie"].filter(Boolean).join(" · "),
      coords: g.coords,
      modo: g.modo,
      destinoNombre: finNombre,
    };
  });

  // El backend enruta hasta una parada. Si el usuario eligió un LUGAR
  // (URU, Sabaneta…), añadimos el tramo final a pie y decimos exactamente
  // dónde bajarse. Así la guía no termina en una parada sin contexto.
  const lugar = estado.destinoLugar;
  if (lugar && estado.destino) {
    const parada = estado.destino;
    const caminata = Number(parada.distancia_metros) ||
      distanciaMetros(parada.lat, parada.lon, lugar.lat, lugar.lon);
    const ultimoPaso = pasos[pasos.length - 1];
    if (ultimoPaso && ultimoPaso.modo === "AUTOBUS") {
      ultimoPaso.bajada = nombreBase(parada);
      ultimoPaso.caminataFinal = caminata;
      ultimoPaso.lugarNombre = lugar.nombre;
    }
    pasos.push({
      icono: "🚶",
      titulo: `Camina ${formatearDistancia(caminata)} hacia ${lugar.nombre}`,
      detalle: `Bájate en ${nombreBase(parada)} y camina ${formatearDistancia(caminata)} hacia ${lugar.nombre}.`,
      meta: `≈ ${minutosCaminata(caminata)} min · a pie`,
      coords: [[parada.lat, parada.lon], [lugar.lat, lugar.lon]],
      modo: "PIE",
      destinoNombre: lugar.nombre,
      esCaminataFinal: true,
    });
    pasos.push({
      icono: "🏁",
      titulo: `Llegaste a ${lugar.nombre}`,
      detalle: `Bájate en ${nombreBase(parada)}. Fin del recorrido.`,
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

function pintaRuta(datos) {
  // Los avisos son importantes, pero no deben tapar la indicación principal.
  // En móvil se muestran como un resumen plegable de una sola línea.
  const listaAvisos = datos.advertencias || [];
  if (listaAvisos.length) {
    const avisos = listaAvisos.map((a) => `<div class="aviso">⚠️ ${escapar(a)}</div>`);
    $("advertencias").innerHTML =
      `<details class="avisos-ruta">` +
      `<summary>⚠️ ${listaAvisos.length} aviso${listaAvisos.length === 1 ? "" : "s"} de seguridad</summary>` +
      `<div class="avisos-cuerpo">${avisos.join("")}</div>` +
      `</details>`;
  } else if (datos.perfil === "segura") {
    $("advertencias").innerHTML =
      `<div class="nota-segura">🛡️ Ruta sin zonas de cuidado (riesgo máximo ${datos.nivel_riesgo_max}/5).</div>`;
  } else {
    $("advertencias").innerHTML = "";
  }

  const pie = (datos.tramos_ruta || [])
    .filter((t) => t.modo === "PIE")
    .reduce((s, t) => s + (Number(t.distancia_metros) || 0), 0);
  const bus = (datos.tramos_ruta || [])
    .filter((t) => t.modo === "AUTOBUS")
    .reduce((s, t) => s + (Number(t.distancia_metros) || 0), 0);
  const recorrido = [
    pie ? `🚶 ${formatearDistancia(pie)} a pie` : null,
    bus ? `🚌 ${formatearDistancia(bus)} en bus` : null,
  ].filter(Boolean).join(" · ");

  const nombreDestino = estado.destinoLugar
    ? estado.destinoLugar.nombre
    : nombreBase(estado.destino);
  $("ruta-resumen").innerHTML =
    `<b>${escapar(nombreBase(estado.origen))}</b> → <b>${escapar(nombreDestino)}</b><br>` +
    `⏱️ Tiempo total: <b>${minutos(datos.distancia_total_min)}</b>` +
    (datos.tarifa_total_bolivares != null ? ` · 💵 ${formatearBs(datos.tarifa_total_bolivares)}` : "") +
    (recorrido ? `<br><small>${recorrido}</small>` : "") +
    `<br><small>Perfil: ${datos.perfil === "segura" ? "🛡️ Más segura" : "⚡ Más rápida"} · riesgo máx ${datos.nivel_riesgo_max}/5</small>`;

  const pasos = construirPasos(datos);
  const ultimoBus = [...pasos].reverse().find((p) => p.modo === "AUTOBUS" && p.bajada);
  const caminataFinal = pasos.find((p) => p.esCaminataFinal);
  const contBajada = $("ruta-bajada");
  if (estado.destinoLugar && (ultimoBus || caminataFinal)) {
    const distancia = caminataFinal
      ? (Number(estado.destino?.distancia_metros) ||
        distanciaMetros(estado.destino.lat, estado.destino.lon, estado.destinoLugar.lat, estado.destinoLugar.lon))
      : 0;
    contBajada.innerHTML =
      `<div class="rb-eyebrow">${ultimoBus ? "🚌 Bájate en esta parada" : "🚶 Todo el trayecto es a pie"}</div>` +
      (ultimoBus ? `<div class="rb-parada">${escapar(ultimoBus.bajada)}</div>` : "") +
      `<div class="rb-caminata">🚶 Camina <b>${formatearDistancia(distancia)}</b> hacia <b>${escapar(estado.destinoLugar.nombre)}</b></div>`;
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
        ${p.modo === "PIE" && p.coords && p.coords.length >= 2
          ? `<button class="paso-accion" type="button" onclick="guiarPasoRuta(${i})">🧭 Guíame caminando</button>`
          : ""}
      </span>
    </li>`).join("");
}

window.guiarPasoRuta = function (indice) {
  if (!estado.ruta) return;
  const pasos = construirPasos(estado.ruta);
  const paso = pasos[indice];
  if (!paso || !paso.coords || paso.coords.length < 2) return;
  const [lat, lon] = paso.coords[paso.coords.length - 1];
  iniciarCaminata({
    lat, lon,
    nombre: paso.destinoNombre || paso.titulo,
    tipo: paso.esCaminataFinal ? "lugar" : "parada",
    alLlegar: () => {
      if (estado.guia.pasos[indice + 1]) {
        estado.guia.indice = Math.min(indice + 1, estado.guia.pasos.length - 1);
        pintarGuia();
      }
    },
  });
};

window.guiarTramoFinal = function () {
  const pasos = construirPasos(estado.ruta || {});
  const paso = [...pasos].reverse().find((p) => p.esCaminataFinal);
  if (!paso) {
    if (estado.destino) caminarAParada(estado.destino.id);
    return;
  }
  const [lat, lon] = paso.coords[paso.coords.length - 1];
  iniciarCaminata({
    lat, lon,
    nombre: estado.destinoLugar?.nombre || paso.destinoNombre,
    tipo: "lugar",
    alLlegar: () => {
      if (estado.guia.pasos.length) {
        estado.guia.indice = estado.guia.pasos.length - 1;
        abrirGuia();
        pintarGuia();
      }
    },
  });
};

async function estimarEta() {
  if (!estado.origen || !estado.destino) return toast("Elige origen y destino primero.");
  try {
    const d = await pedirJson("/estimar-tiempo", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ origen_id: estado.origen.id, destino_id: estado.destino.id }),
    });
    toast(`IA local: base ${minutos(d.tiempo_base_min)} × ${d.factor_estimado} → ${minutos(d.eta_estimada_min)}`, 6000);
  } catch (error) {
    toast("Error estimando: " + error.message, 5000, "error");
  }
}

// ---------------------------------------------------------- guía paso a paso
function abrirGuia() {
  if (!estado.ruta) return toast("Primero calcula una ruta.");
  estado.guia = { pasos: construirPasos(estado.ruta), indice: 0 };
  $("guia").classList.remove("oculto");
  document.body.classList.add("guia-abierta");
  $("guia-lista").scrollTop = 0;
  pintarGuia();
}

function cerrarGuia() {
  $("guia").classList.add("oculto");
  document.body.classList.remove("guia-abierta");
  capaGuia.clearLayers();
  estado.capaGuiaActual = null;
}

function moverPaso(delta) {
  const total = estado.guia.pasos.length;
  const nuevo = estado.guia.indice + delta;
  if (nuevo < 0 || nuevo >= total) return;
  estado.guia.indice = nuevo;
  pintarGuia();
}

function irAPaso(indice) {
  estado.guia.indice = indice;
  pintarGuia();
}

function pintarGuia() {
  const pasos = estado.guia.pasos;
  if (!pasos.length) return;
  const indice = Math.min(estado.guia.indice, pasos.length - 1);
  const paso = pasos[indice];
  const esBus = paso.modo === "AUTOBUS";
  const esPie = paso.modo === "PIE" && Array.isArray(paso.coords) && paso.coords.length >= 2;

  $("guia-progreso").textContent = `Paso ${indice + 1} de ${pasos.length}`;
  $("guia-barra-fill").style.width = `${((indice + 1) / pasos.length) * 100}%`;
  $("guia-icono").textContent = paso.icono;
  $("guia-instruccion").textContent = paso.titulo;
  $("guia-detalle").textContent = paso.detalle;
  $("guia-meta").textContent = paso.meta || "";

  const restanteTexto = estimarRestante(pasos, indice);
  $("guia-cercania").textContent = restanteTexto;

  $("btn-paso-anterior").disabled = indice === 0;
  $("btn-paso-siguiente").textContent = indice === pasos.length - 1 ? "Finalizar" : "Siguiente →";

  // En el bus, la indicación clave es dónde bajarse. En un tramo a pie, el
  // botón grande lleva al modo brújula.
  const contBajada = $("guia-bajada");
  if (esBus && paso.bajada) {
    contBajada.innerHTML =
      `<div class="gb-eyebrow">🚌 Bájate en esta parada</div>` +
      `<div class="gb-parada">${escapar(paso.bajada)}</div>` +
      (paso.caminataFinal
        ? `<div class="gb-caminata">Luego camina <b>${formatearDistancia(paso.caminataFinal)}</b> hacia <b>${escapar(paso.lugarNombre)}</b>.</div>`
        : "");
    contBajada.classList.remove("oculto");
  } else {
    contBajada.classList.add("oculto");
    contBajada.innerHTML = "";
  }

  const btnCaminar = $("btn-guiar-caminando");
  btnCaminar.classList.toggle("oculto", !esPie);
  if (esPie) {
    btnCaminar.textContent = paso.esCaminataFinal
      ? "🧭 Guíame al destino"
      : "🧭 Guíame caminando";
  }

  $("guia-lista").innerHTML = pasos.map((p, i) => `
    <li class="guia-item ${i === indice ? "actual" : ""} ${i < indice ? "hecho" : ""}">
      <button type="button" onclick="irAPaso(${i})">
        <span class="guia-item-icono">${i < indice ? "✓" : p.icono}</span>
        <span class="guia-item-texto"><b>${escapar(p.titulo)}</b><small>${escapar(p.detalle)}</small></span>
      </button>
    </li>`).join("");

  // Resalta en el mapa el tramo del paso actual y acerca la vista.
  capaGuia.clearLayers();
  if (paso.coords && paso.coords.length >= 2) {
    const color = paso.modo === "AUTOBUS" ? colorLinea(paso.linea_id) : "#00E676";
    L.polyline(paso.coords, { color, weight: 8, opacity: 0.95 }).addTo(capaGuia);
    L.polyline(paso.coords, { color: "#FFFFFF", weight: 2, opacity: 0.55, dashArray: "1 10" }).addTo(capaGuia);
    try { mapa.fitBounds(L.polyline(paso.coords).getBounds(), { padding: [50, 50], maxZoom: 16 }); } catch (_) {}
  }

  const itemActivo = $("guia-lista").querySelector(".guia-item.actual");
  if (itemActivo) itemActivo.scrollIntoView({ block: "nearest", behavior: "smooth" });
}

function estimarRestante(pasos, indice) {
  let total = 0;
  for (let i = indice; i < pasos.length; i++) {
    const m = /([\d.,]+)\s*min/.exec(pasos[i].meta || "");
    if (m) total += Number(m[1].replace(",", "."));
  }
  const partes = [];
  if (total) partes.push(`Te faltan ≈ ${minutos(total)}`);
  if (estado.miUbicacion && pasos[indice].coords && pasos[indice].coords.length) {
    const [lat, lon] = pasos[indice].coords[0];
    const d = distanciaMetros(estado.miUbicacion.lat, estado.miUbicacion.lon, lat, lon);
    partes.push(`estás a ${formatearDistancia(d)} del inicio de este paso`);
  }
  return partes.join(" · ");
}

function guiarPasoActual() {
  const paso = estado.guia.pasos[estado.guia.indice];
  if (!paso || !Array.isArray(paso.coords) || paso.coords.length < 2) {
    return toast("Este paso no tiene un recorrido caminable.");
  }
  const [lat, lon] = paso.coords[paso.coords.length - 1];
  iniciarCaminata({
    lat,
    lon,
    nombre: paso.destinoNombre || paso.titulo,
    tipo: paso.esCaminataFinal ? "lugar" : "parada",
    alLlegar: () => {
      if (estado.guia.indice < estado.guia.pasos.length - 1) {
        estado.guia.indice += 1;
        pintarGuia();
      }
    },
  });
}

// ------------------------------------------------ modo caminata / brújula
function iniciarCaminata(opciones = {}) {
  const lat = Number(opciones.lat);
  const lon = Number(opciones.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    toast("No sabemos dónde está ese punto.", 4000, "error");
    return;
  }

  cerrarCaminata(true);
  const c = estado.caminata;
  c.activa = true;
  c.destino = { lat, lon };
  c.nombre = opciones.nombre || "tu destino";
  c.tipo = opciones.tipo || "parada";
  c.alLlegar = typeof opciones.alLlegar === "function" ? opciones.alLlegar : null;
  c.llegada = false;
  c.heading = null;
  c.sensor = false;

  $("cam-titulo").textContent = c.tipo === "parada" ? "Caminando a la parada" : "Caminando a tu destino";
  $("cam-destino").textContent = `Hacia ${c.nombre}`;
  $("cam-distancia").textContent = estado.miUbicacion ? "— m" : "Buscando…";
  $("cam-instruccion").textContent = estado.miUbicacion
    ? "Leyendo tu posición…"
    : "Buscando tu ubicación…";
  $("cam-eta").textContent = "";
  $("cam-grados").textContent = "—";
  $("cam-flecha").style.transform = "rotate(0deg)";
  $("btn-cam-llegue").textContent = "✅ Ya estoy aquí";
  $("cam-nota").textContent = "Sostén el teléfono plano y gira sobre ti para orientar la flecha.";
  $("caminata").classList.remove("oculto");
  document.body.classList.add("modo-caminata");

  activarSensores();
  iniciarSeguimientoGPS();
  pintarCaminata();
}

function cerrarCaminata(silencioso = false) {
  const c = estado.caminata;
  if (c.watchId != null && navigator.geolocation) {
    navigator.geolocation.clearWatch(c.watchId);
  }
  if (c.temporizadorSensor) {
    clearTimeout(c.temporizadorSensor);
  }
  window.removeEventListener("deviceorientation", manejarOrientacion, true);
  window.removeEventListener("deviceorientationabsolute", manejarOrientacion, true);

  c.activa = false;
  c.destino = null;
  c.watchId = null;
  c.heading = null;
  c.sensor = false;
  c.llegada = false;
  c.temporizadorSensor = null;
  if (silencioso) c.alLlegar = null;

  const capa = $("caminata");
  if (capa) capa.classList.add("oculto");
  document.body.classList.remove("modo-caminata");
}

function iniciarSeguimientoGPS() {
  const c = estado.caminata;
  if (!navigator.geolocation || !window.isSecureContext) {
    const soportado = Boolean(navigator.geolocation);
    logAccion(
      "geo.seguimiento.no_disponible",
      { soportado, contexto_seguro: window.isSecureContext },
      "warn"
    );
    $("cam-instruccion").textContent = soportado
      ? "GPS bloqueado en conexión no segura."
      : "Tu navegador no permite ubicación.";
    $("cam-nota").textContent = soportado
      ? mensajeUbicacionInsegura()
      : "Sin GPS no se puede medir la distancia. Usa el mapa para orientarte.";
    return;
  }

  c.watchId = navigator.geolocation.watchPosition(
    (pos) => {
      const { latitude, longitude, accuracy } = pos.coords;
      estado.miUbicacion = { lat: latitude, lon: longitude };
      estado.precisionUbicacion = accuracy;
      pintarMiUbicacion(latitude, longitude, accuracy);
      actualizarChipUbicacion();
      pintaSeleccion();
      pintarCaminata();
    },
    (error) => {
      logAccion(
        "geo.seguimiento.error",
        { codigo: error && error.code, mensaje: error && error.message },
        "error"
      );
      if (!estado.miUbicacion) {
        $("cam-instruccion").textContent =
          error.code === 1
            ? "Permiso de ubicación denegado."
            : "No pudimos leer tu ubicación.";
        $("cam-nota").textContent =
          "Activa la ubicación del navegador o usa “Ver en el mapa” para orientarte.";
      }
    },
    { enableHighAccuracy: true, maximumAge: 4000, timeout: 20000 }
  );
}

function activarSensores() {
  const c = estado.caminata;
  const nota = $("cam-nota");

  if (typeof window.DeviceOrientationEvent === "undefined") {
    nota.textContent =
      "Este dispositivo no tiene brújula. La flecha apunta al norte del mapa: camina en esa dirección.";
    return;
  }

  const conectar = () => {
    window.addEventListener("deviceorientationabsolute", manejarOrientacion, true);
    window.addEventListener("deviceorientation", manejarOrientacion, true);
  };

  // iOS exige pedir permiso dentro de un gesto del usuario. `iniciarCaminata`
  // siempre se llama desde un clic, así que este es el momento correcto.
  if (typeof DeviceOrientationEvent.requestPermission === "function") {
    DeviceOrientationEvent.requestPermission()
      .then((permiso) => {
        if (permiso === "granted") {
          conectar();
        } else {
          nota.textContent =
            "Brújula bloqueada. Puedes activarla en los permisos del navegador o usar “Ver en el mapa”.";
        }
      })
      .catch(() => {
        nota.textContent =
          "No pudimos activar la brújula. La flecha apunta al norte del mapa.";
      });
  } else {
    conectar();
  }

  c.temporizadorSensor = setTimeout(() => {
    if (!estado.caminata.sensor) {
      nota.textContent =
        "No detectamos brújula. La flecha apunta al norte del mapa; usa la dirección cardinal como guía.";
    }
  }, 3500);
}

function manejarOrientacion(evento) {
  const c = estado.caminata;
  if (!c.activa) return;

  let heading = null;
  if (typeof evento.webkitCompassHeading === "number" && !Number.isNaN(evento.webkitCompassHeading)) {
    heading = evento.webkitCompassHeading;
  } else if (evento.absolute && typeof evento.alpha === "number") {
    heading = 360 - evento.alpha;
  }
  if (heading == null) return;

  c.heading = ((heading % 360) + 360) % 360;
  c.sensor = true;
  if (c.temporizadorSensor) {
    clearTimeout(c.temporizadorSensor);
    c.temporizadorSensor = null;
  }
  $("cam-nota").textContent = "Brújula activa. Sostén el teléfono plano y gira sobre ti.";
  pintarCaminata();
}

function pintarCaminata() {
  const c = estado.caminata;
  if (!c.activa || !c.destino) return;
  const ref = estado.miUbicacion;
  if (!ref) {
    $("cam-distancia").textContent = "Buscando…";
    return;
  }

  const distancia = distanciaMetros(ref.lat, ref.lon, c.destino.lat, c.destino.lon);
  const bearing = ((rumbo(ref.lat, ref.lon, c.destino.lat, c.destino.lon) % 360) + 360) % 360;
  const heading = c.heading;
  const delta = heading == null ? bearing : deltaAngulo(bearing, heading);

  $("cam-distancia").textContent = formatearDistancia(distancia);
  $("cam-flecha").style.transform = `rotate(${delta}deg)`;
  $("cam-grados").textContent = heading == null
    ? `${direccionCardinal(bearing)}`
    : `${Math.round(heading)}°`;

  const llegada = distancia <= 25;
  if (llegada) {
    marcarLlegadaCaminata();
    return;
  }
  if (c.llegada && distancia > 60) c.llegada = false;

  if (!c.llegada) {
    $("cam-instruccion").textContent = heading == null
      ? `Camina hacia el ${direccionCardinal(bearing)}`
      : `${instruccionGiro(bearing, heading)} · el destino está al ${direccionCardinal(bearing)}`;
    $("cam-eta").textContent = `≈ ${minutosCaminata(distancia)} min a pie`;
  }
}

function marcarLlegadaCaminata() {
  const c = estado.caminata;
  if (!c.activa || c.llegada) return;
  c.llegada = true;
  $("cam-titulo").textContent = "¡Llegaste!";
  $("cam-distancia").textContent = "0 m";
  $("cam-instruccion").textContent = c.tipo === "parada"
    ? "Ya estás en la parada."
    : `Ya llegaste a ${c.nombre}.`;
  $("cam-eta").textContent = "";
  $("btn-cam-llegue").textContent = c.tipo === "parada" ? "✅ Usar esta parada" : "🏁 Terminar";
  if (typeof navigator.vibrate === "function") navigator.vibrate([120, 60, 120]);
}

function confirmarCaminata() {
  const c = estado.caminata;
  const alLlegar = c.alLlegar;
  cerrarCaminata(true);
  // Algunos destinos abren el selector de destino al llegar. Lo hacemos en el
  // siguiente tick para que el clic actual no lo cierre al burbujear.
  if (alLlegar) setTimeout(alLlegar, 0);
}

window.verCaminataMapa = function () {
  const c = estado.caminata;
  if (!c.destino) return;
  mapa.setView([c.destino.lat, c.destino.lon], 16);
  cerrarCaminata();
};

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
    $("modal-reporte").classList.add("oculto");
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

function actualizarChipUbicacion() {
  const chip = $("chip-ubicacion");
  if (!estado.miUbicacion) return chip.classList.add("oculto");
  chip.classList.remove("oculto");
  const p = estado.precisionUbicacion;
  chip.textContent = p ? `📍 GPS ±${Math.round(p)} m` : "📍 Ubicación lista";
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
function seleccionarPanel(nombre) {
  document.querySelectorAll(".tab").forEach((b) => b.classList.toggle("activo", b.dataset.tab === nombre));
  ["mapa", "rutas", "feed", "alertas"].forEach((p) => {
    $("panel-" + p).classList.toggle("oculto", p !== nombre);
  });
}

function cambiarTab(nombre) {
  seleccionarPanel(nombre);
  $("hoja").classList.toggle("compacta", nombre === "mapa");
  if (nombre === "mapa" && estado.ruta) mostrarTarjetaRuta(estado.ruta);
  else if (nombre !== "mapa") ocultarTarjetaRuta();
  if (nombre === "feed") cargarFeed();
  if (nombre === "alertas") {
    $("zonas-lista").scrollTop = 0;
    cargarSolicitudes();
  }
}

function mostrarTarjetaRuta(datos) {
  const destino = estado.destinoLugar ? estado.destinoLugar.nombre : nombreBase(estado.destino);
  $("tr-titulo").textContent = `${nombreBase(estado.origen)} → ${destino}`;
  const partes = [`⏱️ ${minutos(datos.distancia_total_min)}`];
  if (datos.tarifa_total_bolivares != null) partes.push(`💵 ${formatearBs(datos.tarifa_total_bolivares)}`);
  partes.push(`🧭 ${construirPasos(datos).length} pasos`);
  $("tr-detalle").textContent = partes.join(" · ");
  $("tarjeta-ruta").classList.remove("oculto");
}

function ocultarTarjetaRuta() {
  $("tarjeta-ruta").classList.add("oculto");
}

// ------------------------------------------------------ menú desplegable
function alternarMenu() {
  const abrir = $("menu").classList.contains("oculto");
  $("menu").classList.toggle("oculto", !abrir);
  $("btn-menu").setAttribute("aria-expanded", String(abrir));
}

function cerrarMenu() {
  $("menu").classList.add("oculto");
  $("btn-menu").setAttribute("aria-expanded", "false");
}

function cambiarPerfil(perfil) {
  estado.perfil = perfil;
  $("perfil-rapida").classList.toggle("activo", perfil === "rapida");
  $("perfil-segura").classList.toggle("activo", perfil === "segura");
  $("perfil-segura").classList.toggle("peligroso", false);
  if (estado.origen && estado.destino) calcularRuta();
}

// --------------------------------------------------- selector de paradas
function abrirSelector(opciones = {}) {
  const sel = estado.selector;
  sel.para = opciones.para || (!estado.origen ? "origen" : "destino");
  sel.punto = opciones.punto || null;
  sel.items = Object.prototype.hasOwnProperty.call(opciones, "items") ? opciones.items : null;
  sel.desdeMapa = Boolean(opciones.desdeMapa);
  sel.lugarActivo = opciones.lugar || null;
  sel.consulta = "";
  sel.lugares = [];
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
  $("txt-buscar").value = "";
  $("txt-buscar").placeholder = sel.para === "destino"
    ? "Lugar (URU, Sabaneta…), parada o línea"
    : "Zona, parada o línea";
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

  if (hayPuntosCercanos) {
    $("lb-subtitulo").textContent = `Paradas cerca de este punto (${sel.items.length})`;
  }

  const nota = sel.punto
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
  clearTimeout(estado.selector.buscarTimer);
  estado.selector.consulta = "";
  $("lista-busqueda").classList.add("oculto");
}

function lugaresDelSelector(termino) {
  const sel = estado.selector;
  if (termino) return sel.lugares || [];
  return [...estado.lugares.values()].slice(0, 8);
}

function filaLugarHtml(lugar, para) {
  const parada = (lugar.paradas || []).find(esRutable);
  const distanciaUsuario = lugar.distancia_metros != null
    ? ` · a ${formatearDistancia(lugar.distancia_metros)} de ti`
    : "";
  const bajada = parada
    ? `🚏 ${escapar(nombreBase(parada))} · 🚶 ${formatearDistancia(parada.distancia_metros)}`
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
  const mostrar = Boolean(termino) ||
    (sel.para === "destino" && !sel.punto && !sel.lugarActivo);
  const lugares = mostrar ? lugaresDelSelector(termino) : [];

  if (!lugares.length || sel.para === "waypoint") {
    bloque.classList.add("oculto");
    lista.innerHTML = "";
    return;
  }

  const etiqueta = bloque.querySelector(".lb-sub");
  if (etiqueta) {
    etiqueta.textContent = termino
      ? `🏛️ Lugares encontrados (${lugares.length})`
      : "🏛️ Destinos frecuentes";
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
      `<button class="btn secundario" type="button" onclick="caminarAParada(${n.id})">🧭 Guíame</button>` +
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

  if (sel.filtro !== "todas") {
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

  if (recomendado) {
    $("lb-subtitulo").textContent = visibles.length
      ? `Otras paradas cerca (${visibles.length})`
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
    const mensaje = tokens.length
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
let chatIniciado = false;
let reconocimientoVoz = null;

function alternarChat(abrir) {
  const panel = $("chat");
  const visible = abrir ?? panel.classList.contains("oculto");
  panel.classList.toggle("oculto", !visible);
  if (visible) {
    if (!chatIniciado) {
      chatIniciado = true;
      agregarMensajeChat("¡Hola! Soy el asistente de TrazoGraph. ¿Dónde estás y a dónde quieres ir?", "bot");
      cargarFaq();
    }
    $("chat-texto").focus();
  }
}

function agregarMensajeChat(texto, quien) {
  const cont = $("chat-mensajes");
  const div = document.createElement("div");
  div.className = "chat-burbuja " + (quien === "user" ? "usuario" : "bot");
  div.innerHTML = escapar(texto).replace(/\n/g, "<br>");
  cont.appendChild(div);
  cont.scrollTop = cont.scrollHeight;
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

async function enviarChat(texto) {
  const pregunta = (texto ?? $("chat-texto").value).trim();
  if (!pregunta) return;
  agregarMensajeChat(pregunta, "user");
  $("chat-texto").value = "";
  pintarSugerenciasChat([]);
  const payload = { texto: pregunta, usuario_id: estado.usuarioId };
  if (estado.origen && estado.destino) {
    payload.origen_id = estado.origen.id;
    payload.destino_id = estado.destino.id;
    payload.waypoints = estado.waypoints.map((w) => w.id);
    payload.preferencia_seguridad = estado.perfil === "segura";
  }
  if (estado.miUbicacion) {
    payload.lat = estado.miUbicacion.lat;
    payload.lon = estado.miUbicacion.lon;
  }
  try {
    const d = await pedirJson("/asistente", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    agregarMensajeChat(d.respuesta, "bot");
    if (d.sugerencias && d.sugerencias.length) pintarSugerenciasChat(d.sugerencias);
    if (d.datos) {
      if (d.datos.origen_sugerido && !estado.origen) {
        const n = d.datos.origen_sugerido;
        if (n.id) {
          toast(`Parada más cercana sugerida: ${n.nombre}`, 4000);
        }
      }
      if ((d.datos.necesita_ubicacion || d.datos.auto_ubicar) && !estado.miUbicacion) {
        agregarMensajeChat("Voy a pedirte acceso a tu ubicación GPS para guiarte más rápido.", "bot");
        setTimeout(() => solicitarUbicacionParaAsistente(pregunta), 600);
      }
    }
  } catch (error) {
    agregarMensajeChat("Ups, no pude responder ahora (" + error.message + ").", "bot");
  }
}

// --------------------------------------------------------- mi ubicación
// Radios que se prueban en orden si no hay paradas cerca del usuario. Antes
// la app se rendía a 1,2 km y parecía que "la ubicación no funcionaba".
const RADIOS_BUSQUEDA_PARADAS = [RADIO_PARADAS_CERCANAS, 5000, 20000];

function logAccion(accion, datos, nivel) {
  if (typeof window.trazographLog === "function") {
    try {
      window.trazographLog(accion, datos, nivel);
    } catch (_) { /* el log nunca debe romper la app */ }
  }
}

function contextoUbicacion() {
  if (!navigator.geolocation) return "no-soportado";
  // Los navegadores solo permiten GPS en HTTPS o en localhost/127.0.0.1.
  // Abrir la app desde el teléfono como http://192.168.x.x:8000 la bloquea.
  if (!window.isSecureContext) return "inseguro";
  return "ok";
}

function mensajeUbicacionInsegura() {
  return (
    "El navegador bloquea el GPS en direcciones http:// de la red local. " +
    "Abre https://trazograph.netlify.app o http://localhost:8000 para usar tu ubicación."
  );
}

function consultarPermisoUbicacion() {
  if (!navigator.permissions || !navigator.permissions.query) {
    return Promise.resolve("desconocido");
  }
  return navigator.permissions
    .query({ name: "geolocation" })
    .then((estado) => estado.state)
    .catch(() => "desconocido");
}

function obtenerPosicion(opciones) {
  return new Promise((resolve, reject) => {
    navigator.geolocation.getCurrentPosition(resolve, reject, opciones);
  });
}

async function pedirUbicacion() {
  const contexto = contextoUbicacion();
  if (contexto === "no-soportado") {
    const error = new Error("geolocalizacion-no-soportada");
    error.motivo = "no-soportado";
    throw error;
  }
  if (contexto === "inseguro") {
    const error = new Error("contexto-inseguro");
    error.motivo = "inseguro";
    throw error;
  }

  const permiso = await consultarPermisoUbicacion();
  logAccion("geo.permiso", { estado: permiso });
  if (permiso === "denied") {
    const error = new Error("permiso-denegado");
    error.code = 1;
    throw error;
  }

  try {
    return await obtenerPosicion({
      enableHighAccuracy: true,
      timeout: 12000,
      maximumAge: 30000,
    });
  } catch (error) {
    // Un portátil sin GPS suele agotar el tiempo con alta precisión.
    // Reintentamos en modo aproximado (WiFi/IP) antes de rendirnos.
    if (error && (error.code === 2 || error.code === 3)) {
      logAccion(
        "geo.reintento_sin_alta_precision",
        { codigo: error.code, mensaje: error.message },
        "warn"
      );
      return await obtenerPosicion({
        enableHighAccuracy: false,
        timeout: 20000,
        maximumAge: 60000,
      });
    }
    throw error;
  }
}

function mensajeErrorUbicacion(error) {
  if (error && error.motivo === "inseguro") return mensajeUbicacionInsegura();
  if (error && error.motivo === "no-soportado") {
    return "Tu navegador no soporta geolocalización. Toca el mapa o escribe el nombre de tu parada.";
  }
  const codigo = error && error.code;
  if (codigo === 1) {
    return (
      "Permiso de ubicación denegado. Toca el candado de la barra de direcciones, " +
      "permite la ubicación y recarga la página."
    );
  }
  if (codigo === 2) {
    return "No se pudo determinar tu ubicación (GPS no disponible). Toca el mapa o escribe el nombre de tu parada.";
  }
  if (codigo === 3) {
    return "La ubicación tardó demasiado. Intenta otra vez o toca el mapa para elegir tu parada.";
  }
  return "No se pudo obtener tu ubicación. Revisa los permisos del navegador.";
}

async function buscarParadasCerca(lat, lon, limite = 12) {
  for (const radio of RADIOS_BUSQUEDA_PARADAS) {
    const nodos = await pedirJson(
      `/nodos-cercanos?lat=${lat}&lon=${lon}&radio_metros=${radio}&limite=${limite}`
    );
    if (Array.isArray(nodos) && nodos.length) return { nodos, radio };
  }
  return { nodos: [], radio: RADIOS_BUSQUEDA_PARADAS[RADIOS_BUSQUEDA_PARADAS.length - 1] };
}

async function solicitarUbicacionParaAsistente(pregunta) {
  toast("Solicitando acceso a tu ubicación...", 2000);
  let pos;
  try {
    pos = await pedirUbicacion();
  } catch (error) {
    logAccion(
      "ubicacion.error",
      { origen: "asistente", codigo: error && error.code, motivo: error && error.motivo },
      "error"
    );
    toast(mensajeErrorUbicacion(error), 8000, "error");
    agregarMensajeChat(
      "Para guiarte necesito tu GPS. Puedes activar 'Usar mi ubicación' en el mapa o desde el chat otra vez.",
      "bot"
    );
    return;
  }

  const lat = pos.coords.latitude;
  const lon = pos.coords.longitude;
  estado.miUbicacion = { lat, lon };
  estado.precisionUbicacion = pos.coords.accuracy;
  pintarMiUbicacion(lat, lon, pos.coords.accuracy);
  actualizarChipUbicacion();
  mapa.setView([lat, lon], 16);
  logAccion("ubicacion.obtenida", {
    origen: "asistente",
    lat,
    lon,
    precision_m: pos.coords.accuracy,
  });
  toast("Ubicación obtenida. Calculando parada más cercana...", 2500);
  try {
    const payload = { texto: pregunta, usuario_id: estado.usuarioId, lat, lon };
    const d = await pedirJson("/asistente", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    agregarMensajeChat(d.respuesta, "bot");
    if (d.sugerencias && d.sugerencias.length) pintarSugerenciasChat(d.sugerencias);
  } catch (e) {
    logAccion("asistente.error_con_ubicacion", { mensaje: e && e.message }, "error");
    toast("No se pudo calcular la ruta con tu ubicación", 4000, "error");
  }
}

// --------------------------------------------------------- mi ubicación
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
  logAccion("ubicacion.obtenida", { lat, lon, precision_m: accuracy });
  estado.miUbicacion = { lat, lon };
  estado.precisionUbicacion = accuracy;
  pintarMiUbicacion(lat, lon, accuracy);
  actualizarChipUbicacion();
  mapa.setView([lat, lon], 15);
  pintaSeleccion();

  // Una sola pantalla: mostramos la parada recomendada y las alternativas
  // sin abrir el buscador ni asignar el origen a ciegas.
  $("hoja").classList.remove("compacta");
  seleccionarPanel("mapa");

  try {
    const { nodos, radio } = await buscarParadasCerca(lat, lon, 12);
    logAccion("paradas.cercanas", { total: nodos.length, radio_metros: radio });
    mostrarCercaCard(nodos, { lat, lon });
    actualizarInicio();

    if (!estado.cercanos.length) {
      toast(
        "No hay paradas utilizables en 20 km a la redonda. Toca el mapa o escribe el nombre de una parada.",
        8000,
        "error"
      );
    } else {
      const principal = estado.cercanos[0];
      const distancia = distanciaMetros(lat, lon, principal.lat, principal.lon);
      const avisoRadio =
        radio > RADIO_PARADAS_CERCANAS
          ? ` (no había paradas a ${formatearDistancia(RADIO_PARADAS_CERCANAS)}; amplié la búsqueda)`
          : "";
      toast(
        `Parada más cercana: ${nombreBase(principal)}, a ${formatearDistancia(distancia)}.` +
          `${avisoRadio} Toca “Estoy en esta parada” para usarla.`,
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
document.querySelectorAll(".tab").forEach((b) => b.addEventListener("click", () => { cambiarTab(b.dataset.tab); cerrarMenu(); }));

$("btn-cerrar-modal").addEventListener("click", () => $("modal-reporte").classList.add("oculto"));
$("modal-reporte").addEventListener("click", (e) => { if (e.target.id === "modal-reporte") $("modal-reporte").classList.add("oculto"); });
document.querySelectorAll(".btn-reporte").forEach((b) => b.addEventListener("click", () => enviarReporte(b.dataset.tipo)));

$("btn-calcular").addEventListener("click", calcularRuta);
$("btn-ver-detalle").addEventListener("click", () => { ocultarTarjetaRuta(); $("hoja").classList.remove("compacta"); seleccionarPanel("rutas"); });
$("btn-cerrar-tarjeta").addEventListener("click", ocultarTarjetaRuta);
$("btn-estimar").addEventListener("click", estimarEta);
$("btn-iniciar-guia").addEventListener("click", abrirGuia);
$("btn-cerrar-guia").addEventListener("click", cerrarGuia);
$("btn-paso-anterior").addEventListener("click", () => moverPaso(-1));
$("btn-paso-siguiente").addEventListener("click", () => {
  if (estado.guia.indice >= estado.guia.pasos.length - 1) return cerrarGuia();
  moverPaso(1);
});
window.irAPaso = irAPaso;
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
$("btn-reportar").addEventListener("click", () => { cerrarMenu(); abrirModalReporte(); });
$("btn-add-waypoint").addEventListener("click", activarModoWaypoint);
$("btn-asistente").addEventListener("click", () => { cerrarMenu(); alternarChat(true); });
$("btn-cerrar-chat").addEventListener("click", () => alternarChat(false));
$("chat-form").addEventListener("submit", (e) => { e.preventDefault(); enviarChat(); });
const btnChatVoz = document.getElementById("btn-chat-voz");
if (btnChatVoz) btnChatVoz.addEventListener("click", iniciarVozChat);
$("perfil-rapida").addEventListener("click", () => cambiarPerfil("rapida"));
$("perfil-segura").addEventListener("click", () => cambiarPerfil("segura"));
$("btn-perfil").addEventListener("click", () => { cerrarMenu(); verPerfil(); });

$("btn-hero-ubicacion").addEventListener("click", activarMiUbicacion);
$("btn-hero-parada").addEventListener("click", () => {
  $("hoja").classList.remove("compacta");
  seleccionarPanel("mapa");
  abrirSelector({ para: "origen" });
});
$("btn-guiar-caminando").addEventListener("click", guiarPasoActual);
$("btn-cerrar-caminata").addEventListener("click", () => cerrarCaminata());
$("btn-cam-llegue").addEventListener("click", confirmarCaminata);
$("btn-cam-centrar").addEventListener("click", verCaminataMapa);

$("btn-origen").addEventListener("click", () => abrirSelector({ para: "origen" }));
$("btn-destino").addEventListener("click", () => abrirSelector({ para: "destino" }));
$("btn-buscar-destino").addEventListener("click", () => abrirSelector({ para: "destino" }));
$("btn-intercambiar").addEventListener("click", intercambiarPuntos);
$("btn-volver-plan").addEventListener("click", () => {
  cerrarGuia();
  $("panel-rutas").classList.add("oculto");
  $("panel-mapa").classList.remove("oculto");
  $("hoja").classList.remove("compacta");
  seleccionarPanel("mapa");
});

const btnCerrarRutas = document.getElementById("btn-cerrar-rutas");
if (btnCerrarRutas) {
  btnCerrarRutas.addEventListener("click", () => {
    cerrarGuia();
    $("panel-rutas").classList.add("oculto");
    $("panel-mapa").classList.remove("oculto");
    $("hoja").classList.remove("compacta");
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
    if (hoja) hoja.classList.add("oculto");
    const panelMapa = document.getElementById("panel-mapa");
    if (panelMapa) panelMapa.classList.add("oculto");
    $("panel-rutas").classList.add("oculto");
    seleccionarPanel("mapa");
    toast("Panel ocultado. Pulsa 'Planear viaje' para mostrarlo", 1500);
  });
}

// Mostrar panel al volver a "Planear viaje"
document.querySelectorAll(".menu-item.tab[data-tab='mapa']").forEach((b) => {
  b.addEventListener("click", () => {
    const hoja = $("hoja");
    if (hoja) hoja.classList.remove("oculto");
    $("panel-mapa").classList.remove("oculto");
    $("panel-rutas").classList.add("oculto");
    $("hoja").classList.remove("compacta");
    seleccionarPanel("mapa");
  });
});

$("btn-limpiar").addEventListener("click", () => {
  estado.origen = estado.destino = null;
  estado.destinoLugar = null;
  estado.cercanos = [];
  estado.waypoints = [];
  estado.modoSeleccion = null;
  estado.ruta = null;
  estado.guia = { pasos: [], indice: 0 };
  $("btn-add-waypoint").classList.remove("activo");
  capaRuta.clearLayers();
  capaGuia.clearLayers();
  $("ruta-contenido").classList.add("oculto");
  $("ruta-vacio").classList.remove("oculto");
  $("cerca-card").classList.add("oculto");
  $("cerca-card").innerHTML = "";
  $("destino-lugar").classList.add("oculto");
  $("destino-lugar").innerHTML = "";
  cerrarGuia();
  cerrarCaminata(true);
  cerrarBuscador();
  cerrarMenu();
  seleccionarPanel("mapa");
  $("hoja").classList.remove("compacta");
  pintarMarcadores();
  pintarWaypoints();
  pintaSeleccion();
  pintarDestinoLugar();
  actualizarInicio();
  actualizarEstadoPlan();
  ocultarTarjetaRuta();
  $("sel-destino").textContent = "Elige tu parada de llegada";
});

const btnLimpiarDestino = document.getElementById("btn-limpiar-destino");
if (btnLimpiarDestino) {
  btnLimpiarDestino.addEventListener("click", (e) => {
    e.stopPropagation();
    if (!estado.destino && !estado.destinoLugar) return;
    estado.destino = null;
    estado.destinoLugar = null;
    capaRuta.clearLayers();
    capaGuia.clearLayers();
    $("ruta-contenido").classList.add("oculto");
    $("ruta-vacio").classList.remove("oculto");
    $("destino-lugar").classList.add("oculto");
    $("destino-lugar").innerHTML = "";
    $("sel-destino").textContent = "Elige tu parada de llegada";
    pintarMarcadores();
    pintaSeleccion();
    pintarDestinoLugar();
    actualizarEstadoPlan();
    ocultarTarjetaRuta();
    toast("Destino quitado", 1500);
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

$("btn-buscar").addEventListener("click", () => abrirSelector({ para: !estado.origen ? "origen" : "destino" }));
$("txt-buscar").addEventListener("input", programarBusquedaLugares);
$("btn-cerrar-busqueda").addEventListener("click", cerrarBuscador);
document.querySelectorAll(".chip-filtro").forEach((b) =>
  b.addEventListener("click", () => cambiarFiltro(b.dataset.filtro))
);

$("btn-menu").addEventListener("click", (e) => { e.stopPropagation(); alternarMenu(); });
$("menu").addEventListener("click", (e) => e.stopPropagation());
document.addEventListener("click", (e) => {
  if (!e.target.closest("#menu") && !e.target.closest("#btn-menu")) cerrarMenu();
  // Un clic en el mapa abre el selector de paradas cercanas: no lo cerramos aquí.
  if (e.target.closest("#mapa")) return;

  // Al tocar un lugar, el propio manejador vuelve a pintar la lista y el
  // elemento pulsado queda desconectado del DOM. `composedPath()` conserva
  // los ancestros originales y evita cerrar el selector por error.
  const ruta = typeof e.composedPath === "function" ? e.composedPath() : [e.target];
  const dentroSelector = ruta.some((el) =>
    el && el.nodeType === 1 && (el.id === "lista-busqueda" || el.closest?.("#lista-busqueda")));
  const enDisparador = ["#btn-buscar", "#btn-origen", "#btn-destino",
    "#btn-buscar-destino", "#btn-add-waypoint"]
    .some((sel) => e.target.closest(sel));
  if (!dentroSelector && !enDisparador) cerrarBuscador();
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    cerrarBuscador();
    cerrarMenu();
  }
});

$("asa-hoja").addEventListener("click", () => {
  const contraida = $("hoja").classList.toggle("compacta");
  // Al contraer el panel, dejamos accesible el resumen de la ruta.
  if (contraida && estado.ruta) mostrarTarjetaRuta(estado.ruta);
  else ocultarTarjetaRuta();
});

// ------------------------------------------------------------- arranque
document.body.dataset.tema = localStorage.getItem("trazograph_tema") || "oscuro";
cambiarTab("mapa");
actualizarEstadoPlan();
cargarDatos();
