/*
 * gui/static/app.js — Cliente web de TrazoGraph (prototipo).
 * Código 100% original. Leaflet + OpenStreetMap (libres, sin Google).
 * Habla únicamente con la API REST propia. Incluye capa participativa:
 * reportes comunitarios, zonas de cuidado, feed geolocalizado y perfil
 * de ruta Rápida / Segura.
 */
"use strict";

// Base de la API: mismo origen por defecto; en producción (Netlify) se define
// window.TRAZAGRAPH_API_BASE desde config.js para apuntar al backend en Railway.
const API = (window.TRAZAGRAPH_API_BASE || "").replace(/\/+$/, "");
const RADIO_BUSQUEDA_METROS = 1500;
const RADIO_FEED_KM = 3;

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

const estado = {
  nodos: [], tramos: [], lineas: [], flexibles: [], zonas: [],
  origen: null, destino: null, waypoints: [], ultimoClic: null, miUbicacion: null,
  modoSeleccion: null, // null = alterna origen/destino · "waypoint" = próximo clic es intermedio
  perfil: "rapida", ruta: null,
  usuarioId: obtenerUsuarioId(),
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

function minutos(min) {
  if (min == null) return "—";
  if (min < 60) return `${min.toFixed(1)} min`;
  const h = Math.floor(min / 60);
  return `${h}h ${Math.round(min % 60)}min`;
}

function escapar(texto) {
  return String(texto ?? "").replace(/[&<>"]/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
}

async function pedirJson(uri, opciones) {
  const respuesta = await fetch(API + uri, opciones);
  if (!respuesta.ok) {
    let detalle = `${respuesta.status} ${respuesta.statusText}`;
    try { detalle = (await respuesta.json()).detail || detalle; } catch (_) {}
    throw new Error(detalle);
  }
  return respuesta.status === 204 ? null : respuesta.json();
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
    dibujarRed();
    actualizarChips(estadoRed);
    pintarZonas();
    if (!$("lista-busqueda").classList.contains("oculto")) renderBusqueda();
  } catch (error) {
    toast("No se pudo cargar el mapa: " + error.message, 6000, "error");
  }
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
      `<b>Tramo ${t.id}</b><br>${t.modo === "AUTOBUS" ? "Bus · " + (t.linea_nombre || "—") : "A pie"}<br>` +
      `Tiempo: ${t.tiempo_base_min} min · Factor ${t.peso_dinamico}` +
      (t.nivel_riesgo_peatonal >= 3 ? `<br>⚠️ Riesgo peatonal ${t.nivel_riesgo_peatonal}/5` : "") +
      (t.pavimentado ? "" : "<br>🚧 Sin pavimento")
    );
    if (t.nivel_riesgo_peatonal >= 4) {
      L.polyline(t.coords, { color: "#FF5252", weight: 7, opacity: 0.22 }).addTo(capaRiesgo);
    }
  }

  const iconos = { PARADA_AUTOBUS: "🚏", ESQUINA: "🟦", PUNTO_INTERES: "⭐" };
  for (const n of estado.nodos) {
    L.marker([n.lat, n.lon], {
      title: n.nombre,
      icon: L.divIcon({ className: "pin", html: iconos[n.tipo] || "📍", iconSize: [20, 20] }),
    }).addTo(capaNodos).bindPopup(
      `<b>${escapar(n.nombre)}</b><br><small>${n.tipo}</small><br>` +
      `<button onclick="usarNodo(${n.id})">Seleccionar</button>`
    );
  }

  for (const f of estado.flexibles) {
    L.circleMarker([f.lat, f.lon], {
      radius: 7, color: "#B388FF", fillColor: "#B388FF", fillOpacity: 0.75,
    }).addTo(capaFlexibles).bindPopup(`<b>${escapar(f.nombre)}</b><br><small>Parada “a la voz”</small>`);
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
      `<b>${escapar(z.nombre)}</b><br><small>${z.tipo_riesgo} · riesgo ${z.nivel_peligro}/5</small>`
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

window.usarNodo = function (id) {
  const n = estado.nodos.find((x) => x.id === id);
  if (n) elegirPunto(n);
};

// ----------------------------------------------------------------- selección
function elegirPunto(nodo) {
  if (estado.modoSeleccion === "waypoint") {
    agregarWaypoint(nodo);
    return;
  }
  if (estado.origen && !estado.destino) estado.destino = nodo;
  else { estado.origen = nodo; estado.destino = null; }
  pintarMarcadores();
  pintaSeleccion();
  if (estado.origen && estado.destino) {
    calcularRuta();
  } else {
    $("btn-calcular").disabled = true;
    ocultarTarjetaRuta();
  }
}

// -------------------------------------------------- paradas intermedias
function activarModoWaypoint() {
  estado.modoSeleccion = estado.modoSeleccion === "waypoint" ? null : "waypoint";
  $("btn-add-waypoint").classList.toggle("activo", estado.modoSeleccion === "waypoint");
  if (estado.modoSeleccion === "waypoint") {
    toast("Toca el mapa para añadir una parada intermedia.");
  }
}

function agregarWaypoint(nodo) {
  if (estado.origen && estado.origen.id === nodo.id) return toast("Ese ya es el origen.");
  if (estado.destino && estado.destino.id === nodo.id) return toast("Ese ya es el destino.");
  if (estado.origen && estado.destino && estado.waypoints.length >= 5) {
    return toast("Máximo 5 paradas intermedias.");
  }
  if (estado.waypoints.some((w) => w.id === nodo.id)) return toast("Esa parada ya es intermedia.");
  estado.waypoints.push(nodo);
  estado.modoSeleccion = null;
  $("btn-add-waypoint").classList.remove("activo");
  pintarMarcadores();
  pintarWaypoints();
  if (estado.origen && estado.destino) calcularRuta();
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
      ${i + 1}. ${escapar(w.nombre)}
      <button type="button" onclick="quitarWaypoint(${w.id})" title="Quitar" aria-label="Quitar intermedio">✕</button>
    </span>`).join("");
  cont.classList.toggle("oculto", estado.waypoints.length === 0);
}

function pintaSeleccion() {
  $("sel-origen").textContent = estado.origen ? `${estado.origen.nombre} (${estado.origen.id})` : "Toca el mapa para elegir origen";
  $("sel-destino").textContent = estado.destino ? `${estado.destino.nombre} (${estado.destino.id})` : "Toca de nuevo para elegir destino";
}

function pintarMarcadores() {
  if (marcadorOrigen) { mapa.removeLayer(marcadorOrigen); marcadorOrigen = null; }
  if (marcadorDestino) { mapa.removeLayer(marcadorDestino); marcadorDestino = null; }
  marcadoresWaypoints.forEach((m) => mapa.removeLayer(m));
  marcadoresWaypoints = [];
  if (estado.origen) marcadorOrigen = L.marker([estado.origen.lat, estado.origen.lon], { icon: iconoOrigen, zIndexOffset: 600 }).addTo(mapa).bindPopup("Origen");
  if (estado.destino) marcadorDestino = L.marker([estado.destino.lat, estado.destino.lon], { icon: iconoDestino, zIndexOffset: 600 }).addTo(mapa).bindPopup("Destino");
  estado.waypoints.forEach((w, i) => {
    marcadoresWaypoints.push(
      L.marker([w.lat, w.lon], { icon: iconoWaypoint, zIndexOffset: 580 })
        .addTo(mapa).bindPopup(`Intermedio ${i + 1}: ${escapar(w.nombre)}`)
    );
  });
}

function pintarMiUbicacion(lat, lon) {
  if (marcadorYo) mapa.removeLayer(marcadorYo);
  marcadorYo = L.marker([lat, lon], { icon: iconoYo, zIndexOffset: 500 }).addTo(mapa).bindPopup("Estás aquí");
}

mapa.on("click", async (evento) => {
  estado.ultimoClic = { lat: evento.latlng.lat, lon: evento.latlng.lng };
  try {
    const nodo = await pedirJson(
      `/nodo-cercano?lat=${evento.latlng.lat}&lon=${evento.latlng.lng}&radio_metros=${RADIO_BUSQUEDA_METROS}`
    );
    elegirPunto(nodo);
  } catch {
    toast("No hay parada cerca de ese punto.", 4000);
  }
});

// ------------------------------------------------------------ rutas y tarifa
async function calcularRuta() {
  if (!estado.origen || !estado.destino) {
    toast("Elige origen y destino en el mapa.");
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
    dibujarRuta(datos);
    pintaRuta(datos);
    seleccionarPanel("rutas");
    $("hoja").classList.add("compacta");
    mostrarTarjetaRuta(datos);
  } catch (error) {
    toast("Sin ruta: " + error.message, 6000, "error");
  }
}

function dibujarRuta(datos) {
  capaRuta.clearLayers();
  datos.tramos_ruta.forEach((t) => {
    if (t.coords.length < 2) return;
    const color = t.modo === "AUTOBUS" ? colorLinea(t.linea_id) : COLOR_PIE;
    L.polyline(t.coords, { color, weight: 6, opacity: 0.92 }).addTo(capaRuta);
    if ((t.nivel_peligro_zona || 0) >= 4) {
      L.polyline(t.coords, { color: "#FF5252", weight: 9, opacity: 0.4, dashArray: "2 8" }).addTo(capaRuta);
    }
  });
  const capas = capaRuta.getLayers();
  if (capas.length) {
    try { mapa.fitBounds(capaRuta.getBounds(), { padding: [40, 40] }); } catch (_) {}
  }
}

function pintaRuta(datos) {
  const avisos = (datos.advertencias || []).map((a) => `<div class="aviso">⚠️ ${escapar(a)}</div>`);
  if (datos.perfil === "segura" && avisos.length === 0) {
    avisos.push(`<div class="nota-segura">🛡️ Ruta sin zonas de cuidado (riesgo máximo ${datos.nivel_riesgo_max}/5).</div>`);
  }
  $("advertencias").innerHTML = avisos.join("");

  const pasos = datos.tramos_ruta.map((t) => {
    if (t.modo === "AUTOBUS") {
      const tarifa = t.tarifa_bolivares != null ? ` · ${t.tarifa_bolivares.toFixed(2)} Bs` : "";
      return `<li>🚌 Sube a la línea <b>${escapar(t.linea_nombre || "—")}</b>${tarifa}</li>`;
    }
    return `<li>🚶 Camina hasta la próxima parada</li>`;
  });
  $("ruta-resumen").innerHTML =
    `<b>${escapar(estado.origen.nombre)}</b> → <b>${escapar(estado.destino.nombre)}</b><br>` +
    `⏱️ Tiempo: <b>${minutos(datos.distancia_total_min)}</b>` +
    (datos.tarifa_total_bolivares != null ? ` · 💵 Tarifa: <b>${datos.tarifa_total_bolivares.toFixed(2)} Bs</b>` : "") +
    `<br><small>Perfil: ${datos.perfil === "segura" ? "🛡️ Más Segura" : "⚡ Más Rápida"} · riesgo máx ${datos.nivel_riesgo_max}/5</small>`;
  $("ruta-pasos").innerHTML = pasos.length ? pasos.join("") : "<li>Partida y llegada en el mismo punto</li>";
}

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
      }).addTo(capaFeed).bindPopup(`<b>${info.texto}</b><br>${escapar(r.descripcion || "")}<br><small>${Math.round(r.distancia_metros)} m</small>`);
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
          <span class="tipo">${info.icono} ${info.texto}</span>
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
  if (nombre === "feed") cargarFeed();
  if (nombre === "alertas") {
    $("zonas-lista").scrollTop = 0;
    cargarSolicitudes();
  }
}

function mostrarTarjetaRuta(datos) {
  $("tr-titulo").textContent = `${estado.origen.nombre} → ${estado.destino.nombre}`;
  const partes = [`⏱️ ${minutos(datos.distancia_total_min)}`];
  if (datos.tarifa_total_bolivares != null) partes.push(`💵 ${datos.tarifa_total_bolivares.toFixed(2)} Bs`);
  partes.push(`📍 ${datos.tramos_ruta.length} tramos`);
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

// ----------------------------------------------------- buscador de paradas
const MIN_POR_KM_CAMINATA = 12; // ~5 km/h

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
  return metros < 1000 ? `${Math.round(metros)} m` : `${(metros / 1000).toFixed(1)} km`;
}

function minutosCaminata(metros) {
  return Math.max(1, Math.round((metros / 1000) * MIN_POR_KM_CAMINATA));
}

function centroReferencia() {
  return estado.miUbicacion || estado.ultimoClic || { lat: mapa.getCenter().lat, lon: mapa.getCenter().lng };
}

function abrirBusqueda() {
  $("lista-busqueda").classList.remove("oculto");
  $("txt-buscar").focus();
  renderBusqueda();
}

function cerrarBusqueda() {
  $("lista-busqueda").classList.add("oculto");
}

function renderBusqueda() {
  const centro = centroReferencia();
  const termino = $("txt-buscar").value.trim().toLowerCase();
  let lista = estado.nodos;
  if (termino) lista = lista.filter((n) => n.nombre.toLowerCase().includes(termino));
  const items = lista
    .map((n) => ({ n, d: distanciaMetros(centro.lat, centro.lon, n.lat, n.lon) }))
    .sort((a, b) => a.d - b.d)
    .slice(0, 40);

  $("lb-titulo").textContent = termino
    ? `Resultados (${items.length})`
    : "Paradas cercanas";
  const cont = $("resultados-busqueda");
  if (!items.length) {
    cont.innerHTML = `<p class="pista">Sin resultados para “${escapar(termino)}”.</p>`;
    return;
  }
  cont.innerHTML = items
    .map(({ n, d }) => `
      <button class="fila-parada" onclick="elegirParadaBuscador(${n.id})">
        <span class="fp-nombre">${escapar(n.nombre)}</span>
        <span class="fp-dist">${formatearDistancia(d)} · 🚶 ${minutosCaminata(d)} min</span>
      </button>`)
    .join("");
}

window.elegirParadaBuscador = function (id) {
  const nodo = estado.nodos.find((n) => n.id === id);
  if (nodo) {
    elegirPunto(nodo);
    cerrarBusqueda();
    $("txt-buscar").value = "";
    $("txt-buscar").blur();
  }
};

// ------------------------------------------------ solicitudes de parada
async function cargarSolicitudes() {
  try {
    const items = await pedirJson("/solicitudes-parada");
    renderSolicitudes(items);
  } catch (error) {
    $("solicitudes-lista").innerHTML =
      `<p class="pista">No se pudieron cargar las solicitudes: ${escapar(error.message)}</p>`;
  }
}

function renderSolicitudes(items) {
  const cont = $("solicitudes-lista");
  if (!items.length) {
    cont.innerHTML = `<p class="pista">Aún no hay solicitudes. ¡Propón una parada o línea!</p>`;
    return;
  }
  cont.innerHTML = items
    .map((s) => `
      <div class="tarjeta-feed">
        <div class="cabecera">
          <span class="tipo">${s.linea_deseada ? "🚌 " + escapar(s.linea_deseada) : "📝 Solicitud"}</span>
          <span class="meta">${escapar(s.estado)}</span>
        </div>
        <p>${escapar(s.texto)}</p>
        ${s.referencia ? `<div class="meta">📍 ${escapar(s.referencia)}</div>` : ""}
        <div class="votos">
          <button class="voto si" onclick="apoyarSolicitud(${s.id})">👍 Apoyar (${s.apoyos})</button>
        </div>
      </div>`)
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

function alternarChat(abrir) {
  const panel = $("chat");
  const visible = abrir ?? panel.classList.contains("oculto");
  panel.classList.toggle("oculto", !visible);
  if (visible) {
    if (!chatIniciado) {
      chatIniciado = true;
      agregarMensajeChat("¡Hola! Soy el asistente de TrazoGraph. ¿En qué te ayudo?", "bot");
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
    pintarSugerenciasChat(faq.slice(0, 4).map((f) => f.pregunta));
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
  try {
    const d = await pedirJson("/asistente", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    agregarMensajeChat(d.respuesta, "bot");
    if (d.sugerencias && d.sugerencias.length) pintarSugerenciasChat(d.sugerencias);
  } catch (error) {
    agregarMensajeChat("Ups, no pude responder ahora (" + error.message + ").", "bot");
  }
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
$("btn-reportar").addEventListener("click", () => { cerrarMenu(); abrirModalReporte(); });
$("btn-add-waypoint").addEventListener("click", activarModoWaypoint);
$("btn-asistente").addEventListener("click", () => { cerrarMenu(); alternarChat(true); });
$("btn-cerrar-chat").addEventListener("click", () => alternarChat(false));
$("chat-form").addEventListener("submit", (e) => { e.preventDefault(); enviarChat(); });
$("perfil-rapida").addEventListener("click", () => cambiarPerfil("rapida"));
$("perfil-segura").addEventListener("click", () => cambiarPerfil("segura"));
$("btn-perfil").addEventListener("click", () => { cerrarMenu(); verPerfil(); });

$("btn-limpiar").addEventListener("click", () => {
  estado.origen = estado.destino = null;
  estado.waypoints = [];
  estado.modoSeleccion = null;
  estado.ruta = null;
  $("btn-add-waypoint").classList.remove("activo");
  capaRuta.clearLayers();
  $("ruta-contenido").classList.add("oculto");
  $("ruta-vacio").classList.remove("oculto");
  $("btn-calcular").disabled = true;
  pintarMarcadores();
  pintarWaypoints();
  pintaSeleccion();
  ocultarTarjetaRuta();
});

$("btn-mi-ubicacion").addEventListener("click", () => {
  if (!navigator.geolocation) return toast("Tu navegador no soporta geolocalización.");
  toast("Buscando tu ubicación…");
  navigator.geolocation.getCurrentPosition(
    async (pos) => {
      const { latitude: lat, longitude: lon } = pos.coords;
      estado.miUbicacion = { lat, lon };
      pintarMiUbicacion(lat, lon);
      mapa.setView([lat, lon], 15);
      try {
        const nodo = await pedirJson(`/nodo-cercano?lat=${lat}&lon=${lon}&radio_metros=${RADIO_BUSQUEDA_METROS}`);
        elegirPunto(nodo);
      } catch {
        toast("No hay una parada cerca de tu ubicación.", 5000);
      }
    },
    () => toast("No se pudo obtener tu ubicación."),
    { enableHighAccuracy: false, timeout: 9000 }
  );
});

$("btn-tema").addEventListener("click", () => {
  const nuevo = document.body.dataset.tema === "oscuro" ? "claro" : "oscuro";
  document.body.dataset.tema = nuevo;
  localStorage.setItem("trazograph_tema", nuevo);
  cerrarMenu();
});

$("btn-buscar").addEventListener("click", abrirBusqueda);
$("txt-buscar").addEventListener("focus", abrirBusqueda);
$("txt-buscar").addEventListener("input", renderBusqueda);
$("btn-cerrar-busqueda").addEventListener("click", cerrarBusqueda);

$("btn-menu").addEventListener("click", (e) => { e.stopPropagation(); alternarMenu(); });
$("menu").addEventListener("click", (e) => e.stopPropagation());
document.addEventListener("click", (e) => {
  if (!e.target.closest("#menu") && !e.target.closest("#btn-menu")) cerrarMenu();
  if (!e.target.closest("#lista-busqueda") && !e.target.closest("#btn-buscar")) cerrarBusqueda();
});

$("asa-hoja").addEventListener("click", () => $("hoja").classList.toggle("compacta"));

// ------------------------------------------------------------- arranque
document.body.dataset.tema = localStorage.getItem("trazograph_tema") || "oscuro";
cambiarTab("mapa");
cargarDatos();
