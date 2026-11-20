"""
api/osm_pois.py

Puntos de referencia recientes de OpenStreetMap para la zona focal de
TrazoGraph (Sabaneta / El Guayabal / Villa Metro / Calle 100a / Av. 19B-20).

Responsabilidad ÚNICA: consultar OSM, deduplicar y devolver POIs en el mismo
formato que `/lugares-catalogo`. No toca PostGIS, no decide rutas y no se
mete en el solver: es una ayuda para el BUSCADOR. El mapa sigue dibujando solo
el catálogo curado para no volver a saturar las calles de íconos.

Estrategia (Overpass ha devuelto 406/502/timeouts en este proyecto):
    1. Overpass con timeout corto y `out center`.
    2. Si falla o viene vacío, Nominatim por categoría dentro del viewbox.
    3. Caché en memoria de 6 h. Si todo falla, se devuelve [] sin ruido:
       el catálogo curado ya verificado cubre la zona crítica.
"""

from __future__ import annotations

import asyncio
import time
from typing import Any, Optional

import httpx

OVERPASS_URL = "https://overpass-api.de/api/interpreter"
NOMINATIM_URL = "https://nominatim.openstreetmap.org/search"

# south, west, north, east. Cubre Sabaneta, El Guayabal, Villa Metro,
# Calle 100a y los tramos de Av. 19B / Av. 20 usados por la GUI.
BBOX_FOCAL: tuple[float, float, float, float] = (10.605, -71.665, 10.648, -71.618)
CACHE_TTL_SEGUNDOS = 6 * 3600
USER_AGENT = "TrazoGraph/0.3 (MVP universitario - mapa de Maracaibo)"

# Consultas de Nominatim usadas solo si Overpass no responde.
# Cada tupla: (q, tipo, categoria, pares (class, type) de OSM aceptados).
# Nominatim busca texto libre: devolvió una AVENIDA para la consulta "school"
# solo porque el barrio se llama "Cañada Honda". Filtrar por class/type es la
# única forma de garantizar que el POI realmente pertenezca a la categoría.
_CONSULTAS_NOMINATIM = (
    ("school", "COLEGIO", "COLEGIOS", {
        ("amenity", "school"), ("amenity", "college"), ("amenity", "kindergarten"),
    }),
    ("clinic", "CLINICA", "SALUD", {
        ("amenity", "clinic"), ("amenity", "hospital"), ("amenity", "doctors"),
    }),
    ("bus stop", "TERMINAL", "TERMINALES", {
        ("highway", "bus_stop"), ("amenity", "bus_station"),
    }),
    ("supermarket", "MERCADO", "COMPRAS", {
        ("shop", "supermarket"), ("shop", "convenience"), ("shop", "mall"),
    }),
)

# Nominatim pide máximo una petición por segundo; configurable en pruebas.
NOMINATIM_PAUSA_SEGUNDOS = 1.1

# Palabras que delatan un `display_name` (dirección) en lugar de un nombre real.
_MARCADORES_DIRECCION = (
    "avenida", "avenido", "calle", "barrio", "parroquia", "municipio",
    "estado zulia", "venezuela", "urbanizacion", "sector", "casa", "no.",
)

_MAPA_AMENITY = {
    "school": ("COLEGIO", "COLEGIOS"),
    "college": ("COLEGIO", "COLEGIOS"),
    "kindergarten": ("COLEGIO", "COLEGIOS"),
    "university": ("UNIVERSIDAD", "UNIVERSIDADES"),
    "hospital": ("HOSPITAL", "SALUD"),
    "clinic": ("CLINICA", "SALUD"),
    "pharmacy": ("CLINICA", "SALUD"),
    "marketplace": ("MERCADO", "COMPRAS"),
    "bus_station": ("TERMINAL", "TERMINALES"),
}
_MAPA_SHOP = {
    "supermarket": ("MERCADO", "COMPRAS"),
    "convenience": ("MERCADO", "COMPRAS"),
    "mall": ("MERCADO", "COMPRAS"),
}

_cache: Optional[tuple[float, list[dict[str, Any]]]] = None
_lock = asyncio.Lock()


def _normalizar(texto: object) -> str:
    import unicodedata

    return (
        unicodedata.normalize("NFD", str(texto or ""))
        .encode("ascii", "ignore")
        .decode("ascii")
        .lower()
        .strip()
    )


def _clasificar(tags: dict[str, Any]) -> tuple[str, str, str]:
    """Devuelve (tipo, categoria, detalle legible) a partir de los tags OSM."""
    amenity = str(tags.get("amenity") or "").lower()
    if amenity in _MAPA_AMENITY:
        tipo, categoria = _MAPA_AMENITY[amenity]
        return tipo, categoria, amenity
    if str(tags.get("highway") or "").lower() == "bus_stop":
        return "TERMINAL", "TERMINALES", "parada de bus"
    if str(tags.get("railway") or "").lower() in {"station", "halt", "stop"}:
        return "ESTACION", "TERMINALES", "estacion"
    shop = str(tags.get("shop") or "").lower()
    if shop in _MAPA_SHOP:
        tipo, categoria = _MAPA_SHOP[shop]
        return tipo, categoria, shop
    return "ZONA", "ZONAS", "punto de interes"


def _fila_nominatim_es_valida(
    fila: dict[str, Any], clases_aceptadas: set[tuple[str, str]]
) -> bool:
    """Descarta direcciones y resultados fuera de la categoría consultada.

    Nominatim devuelve `class`/`type` (p. ej. class=highway, type=residential).
    Sin este filtro, buscar "school" puede traer una avenida cuyo barrio se
    llama de forma similar, con `name` vacío y un `display_name` enorme.
    """
    pareja = (
        str(fila.get("class") or fila.get("category") or "").lower(),
        str(fila.get("type") or "").lower(),
    )
    if pareja not in clases_aceptadas:
        return False
    # Sin `name` propio no hay POI: solo sabemos la dirección, que no es un
    # punto de referencia navegable.
    nombre = str(fila.get("name") or "").strip()
    if not nombre:
        return False
    nombre_norm = _normalizar(nombre)
    if not nombre_norm or "," in nombre:
        return False
    if any(marcador in nombre_norm for marcador in _MARCADORES_DIRECCION):
        return False
    return True


def _poi(
    osm_type: str, osm_id: object, nombre: object, lat: object, lon: object,
    tags: Optional[dict[str, Any]] = None,
    tipo: Optional[str] = None, categoria: Optional[str] = None,
    detalle: str = "OpenStreetMap",
) -> Optional[dict[str, Any]]:
    nombre_txt = str(nombre or "").strip()
    try:
        lat_f, lon_f = float(lat), float(lon)
    except (TypeError, ValueError):
        return None
    if not nombre_txt or not (-90 <= lat_f <= 90) or not (-180 <= lon_f <= 180):
        return None
    if tags is not None:
        tipo, categoria, detalle = _clasificar(tags)
    return {
        "id": f"osm:{osm_type}/{osm_id}",
        "nombre": nombre_txt,
        "tipo": tipo or "ZONA",
        "categoria": categoria or "ZONAS",
        "lat": lat_f,
        "lon": lon_f,
        "alias": [nombre_txt],
        "referencia": f"{detalle} · datos abiertos OpenStreetMap",
    }


def _dedupe(pois: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Un mismo lugar suele aparecer como nodo y como parada: se queda uno."""
    vistos: set[str] = set()
    resultado: list[dict[str, Any]] = []
    for poi in pois:
        clave = _normalizar(poi["nombre"])
        if not clave or clave in vistos:
            continue
        vistos.add(clave)
        resultado.append(poi)
    return resultado


def _query_overpass() -> str:
    s, w, n, e = BBOX_FOCAL
    return f"""[out:json][timeout:8];
(
  nwr["name"]["amenity"~"^(school|college|kindergarten|university|hospital|clinic|pharmacy|marketplace|bus_station)$"]({s},{w},{n},{e});
  nwr["name"]["highway"="bus_stop"]({s},{w},{n},{e});
  nwr["name"]["railway"~"^(station|halt|stop)$"]({s},{w},{n},{e});
  nwr["name"]["shop"~"^(supermarket|convenience|mall)$"]({s},{w},{n},{e});
);
out center 80;"""


async def _desde_overpass(client: httpx.AsyncClient) -> list[dict[str, Any]]:
    try:
        respuesta = await client.post(
            OVERPASS_URL,
            data={"data": _query_overpass()},
            headers={"User-Agent": USER_AGENT},
        )
        respuesta.raise_for_status()
        elementos = (respuesta.json().get("elements") or [])[:80]
    except Exception:
        return []

    pois: list[dict[str, Any]] = []
    for elemento in elementos:
        etiquetas = elemento.get("tags") or {}
        centro = elemento.get("center") or {}
        lat = elemento.get("lat", centro.get("lat"))
        lon = elemento.get("lon", centro.get("lon"))
        poi = _poi(
            elemento.get("type", "node"),
            elemento.get("id"),
            etiquetas.get("name"),
            lat,
            lon,
            tags=etiquetas,
        )
        if poi:
            pois.append(poi)
    return _dedupe(pois)


async def _desde_nominatim(client: httpx.AsyncClient) -> list[dict[str, Any]]:
    s, w, n, e = BBOX_FOCAL
    pois: list[dict[str, Any]] = []
    for consulta, tipo, categoria, clases in _CONSULTAS_NOMINATIM:
        try:
            respuesta = await client.get(
                NOMINATIM_URL,
                params={
                    "q": consulta,
                    "viewbox": f"{w},{n},{e},{s}",
                    "bounded": 1,
                    # `json` expone `class`/`type`; `jsonv2` los renombra a
                    # `category`/`type` y rompe el filtro de categoría.
                    "format": "json",
                    "limit": 10,
                    "accept-language": "es",
                },
                headers={"User-Agent": USER_AGENT},
            )
            respuesta.raise_for_status()
            resultados = respuesta.json() or []
        except Exception:
            resultados = []
        for fila in resultados:
            # Un mismo proveedor puede mezclar vías en el texto libre: se
            # aceptan solo filas con class/type coherentes y nombre propio.
            if not _fila_nominatim_es_valida(fila, clases):
                continue
            poi = _poi(
                fila.get("osm_type", "node"),
                fila.get("osm_id"),
                fila.get("name"),
                fila.get("lat"),
                fila.get("lon"),
                tipo=tipo,
                categoria=categoria,
                detalle=consulta,
            )
            if poi:
                pois.append(poi)
        # Nominatim pide máximo una petición por segundo.
        await asyncio.sleep(NOMINATIM_PAUSA_SEGUNDOS)
    return _dedupe(pois)


async def _consultar() -> list[dict[str, Any]]:
    async with httpx.AsyncClient(timeout=httpx.Timeout(9.0)) as client:
        pois = await _desde_overpass(client)
        if not pois:
            pois = await _desde_nominatim(client)
        return pois[:60]


async def cargar_pois() -> list[dict[str, Any]]:
    """Devuelve POIs recientes con caché; nunca lanza una excepción al llamador."""
    global _cache
    ahora = time.monotonic()
    if _cache and ahora - _cache[0] < CACHE_TTL_SEGUNDOS:
        return _cache[1]
    async with _lock:
        ahora = time.monotonic()
        if _cache and ahora - _cache[0] < CACHE_TTL_SEGUNDOS:
            return _cache[1]
        try:
            pois = await _consultar()
        except Exception:
            pois = []
        _cache = (time.monotonic(), pois)
        return pois


def limpiar_cache() -> None:
    """Solo para pruebas: fuerza una nueva consulta."""
    global _cache
    _cache = None
