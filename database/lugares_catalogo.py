"""
database/lugares_catalogo.py

Catálogo curado de lugares de Maracaibo que NO son paradas del grafo, pero
que el usuario nombra a diario: universidades, centros comerciales, hospitales,
sectores y avenidas.

¿Por qué existe?
    El catálogo de nodos es pequeño y sintético. Si alguien escribe "URU" o
    "Sabaneta", no hay un nodo con ese nombre. Este módulo guarda el lugar con
    sus alias y coordenadas; el router `/lugares` lo relaciona con las paradas
    reales más cercanas (PostGIS) para responder:

        "Ve a esta parada, bájate allí y camina N metros hacia el lugar".

Los datos son un catálogo de referencia (coordenadas aproximadas) y se marcan
como tal en la respuesta. La fuente principal de paradas sigue siendo la base
de datos; este módulo no duplica nodos ni participa en el solver.

Responsabilidad ÚNICA: normalizar/buscar lugares conocidos. Sin FastAPI, sin
SQL y sin lógica de rutas.
"""

from __future__ import annotations

import unicodedata
from typing import List, Optional, TypedDict


class LugarRow(TypedDict):
    """Lugar de referencia listo para serializar en la API."""

    id: str
    nombre: str
    tipo: str
    lat: float
    lon: float
    alias: List[str]
    referencia: str
    prioridad: int


# Coordenadas aproximadas (WGS84). Las de paradas emblemáticas coinciden con
# el nodo del mismo nombre en el catálogo cuando existe; URU y Avenida Padilla
# se tomaron de OpenStreetMap para no inventar ubicaciones.
LUGARES: tuple[LugarRow, ...] = (
    {
        "id": "uru",
        "nombre": "Universidad Rafael Urdaneta (URU)",
        "tipo": "UNIVERSIDAD",
        "lat": 10.6492345,
        "lon": -71.5967882,
        "alias": [
            "uru",
            "la uru",
            "universidad uru",
            "universidad rafael urdaneta",
        ],
        "referencia": "Avenida El Milagro, Sector La Ciega",
        "prioridad": 1,
    },
    {
        "id": "luz",
        "nombre": "Universidad del Zulia (LUZ)",
        "tipo": "UNIVERSIDAD",
        "lat": 10.7180,
        "lon": -71.6200,
        "alias": ["luz", "la luz", "universidad del zulia", "universidad zulia"],
        "referencia": "Núcleo Humanístico, Maracaibo",
        "prioridad": 2,
    },
    {
        "id": "paseo-ciencias",
        "nombre": "Paseo Ciencias",
        "tipo": "PASEO",
        "lat": 10.6419,
        "lon": -71.6091,
        "alias": ["paseo ciencias", "paseo de las ciencias", "ciencias"],
        "referencia": "Paseo Ciencias, casco central",
        "prioridad": 3,
    },
    {
        "id": "sabaneta",
        "nombre": "Sabaneta",
        "tipo": "SECTOR",
        "lat": 10.6300,
        "lon": -71.6398,
        "alias": ["sabaneta", "avenida sabaneta", "barrio sabaneta"],
        "referencia": "Avenida Sabaneta, zona oeste",
        "prioridad": 4,
    },
    {
        "id": "centro",
        "nombre": "Centro / Plaza Bolívar",
        "tipo": "CENTRO",
        "lat": 10.6410,
        "lon": -71.6065,
        "alias": ["centro", "plaza bolivar", "casco central", "centro de maracaibo"],
        "referencia": "Plaza Bolívar, casco central",
        "prioridad": 5,
    },
    {
        "id": "vereda-del-lago",
        "nombre": "Vereda del Lago",
        "tipo": "PARQUE",
        "lat": 10.6556,
        "lon": -71.5939,
        "alias": ["vereda", "vereda del lago", "parque vereda del lago"],
        "referencia": "Parque Vereda del Lago (1ª Etapa), orilla del Lago de Maracaibo",
        "prioridad": 6,
    },
    {
        "id": "sambil",
        "nombre": "Sambil Maracaibo",
        "tipo": "CENTRO_COMERCIAL",
        "lat": 10.6710,
        "lon": -71.6720,
        "alias": ["sambil", "cc sambil", "centro comercial sambil"],
        "referencia": "Avenida Bella Vista",
        "prioridad": 7,
    },
    {
        "id": "las-pulgas",
        "nombre": "Mercado Las Pulgas",
        "tipo": "MERCADO",
        "lat": 10.6252,
        "lon": -71.6145,
        "alias": ["pulgas", "las pulgas", "mercado las pulgas", "mercado"],
        "referencia": "Sector Las Pulgas",
        "prioridad": 8,
    },
    {
        "id": "terminal",
        "nombre": "Terminal de Pasajeros",
        "tipo": "TERMINAL",
        "lat": 10.6840,
        "lon": -71.6830,
        "alias": ["terminal", "terminal de pasajeros", "terminal maracaibo"],
        "referencia": "Avenida 15 con calle 100",
        "prioridad": 9,
    },
    {
        "id": "aeropuerto",
        "nombre": "Aeropuerto La Chinita",
        "tipo": "AEROPUERTO",
        "lat": 10.5588,
        "lon": -71.7280,
        "alias": ["aeropuerto", "la chinita", "aeropuerto la chinita"],
        "referencia": "Municipio San Francisco",
        "prioridad": 10,
    },
    {
        "id": "hospital-universitario",
        "nombre": "Hospital Universitario",
        "tipo": "HOSPITAL",
        "lat": 10.7040,
        "lon": -71.6240,
        "alias": ["hospital", "hospital universitario", "hosp universitario"],
        "referencia": "Avenida 20, norte de Maracaibo",
        "prioridad": 11,
    },
    {
        "id": "padilla",
        "nombre": "Avenida Padilla",
        "tipo": "AVENIDA",
        "lat": 10.6459,
        "lon": -71.6207,
        "alias": ["padilla", "avenida padilla", "av padilla"],
        "referencia": "El Saladillo, cerca del centro",
        "prioridad": 12,
    },
    {
        "id": "curva-de-molina",
        "nombre": "Curva de Molina",
        "tipo": "SECTOR",
        "lat": 10.6580,
        "lon": -71.6230,
        "alias": ["curva de molina", "molina", "la curva"],
        "referencia": "Avenida 65, oeste de Maracaibo",
        "prioridad": 13,
    },
    {
        "id": "la-limpia",
        "nombre": "La Limpia",
        "tipo": "SECTOR",
        "lat": 10.6280,
        "lon": -71.6480,
        "alias": ["la limpia", "limpia"],
        "referencia": "Sector La Limpia, oeste de Maracaibo",
        "prioridad": 14,
    },
    {
        "id": "la-canada",
        "nombre": "La Cañada",
        "tipo": "SECTOR",
        "lat": 10.6100,
        "lon": -71.6300,
        "alias": ["la canada", "canada", "la cañada"],
        "referencia": "Sector La Cañada",
        "prioridad": 15,
    },
    {
        "id": "bella-vista",
        "nombre": "Bella Vista",
        "tipo": "SECTOR",
        "lat": 10.6650,
        "lon": -71.6730,
        "alias": ["bella vista", "bellavista"],
        "referencia": "Avenida Bella Vista",
        "prioridad": 16,
    },
    {
        "id": "santa-rita",
        "nombre": "Santa Rita",
        "tipo": "SECTOR",
        "lat": 10.6520,
        "lon": -71.6640,
        "alias": ["santa rita", "santa rita de maracaibo"],
        "referencia": "Sector Santa Rita",
        "prioridad": 17,
    },
    {
        "id": "san-francisco",
        "nombre": "San Francisco",
        "tipo": "MUNICIPIO",
        "lat": 10.5700,
        "lon": -71.6600,
        "alias": ["san francisco", "municipio san francisco"],
        "referencia": "Municipio San Francisco, sur de Maracaibo",
        "prioridad": 18,
    },
    {
        "id": "zona-industrial",
        "nombre": "Zona Industrial (El Milagro)",
        "tipo": "ZONA",
        "lat": 10.6254,
        "lon": -71.6124,
        "alias": ["zona industrial", "el milagro", "milagro"],
        "referencia": "Zona Industrial (Cervecería Regional), suroeste de Maracaibo",
        "prioridad": 19,
    },
)


def normalizar(texto: object) -> str:
    """Minúsculas y sin tildes, para comparar 'URÚ' con 'uru'."""
    return (
        unicodedata.normalize("NFD", str(texto or ""))
        .encode("ascii", "ignore")
        .decode("ascii")
        .lower()
        .strip()
    )


def _campos_busqueda(lugar: LugarRow) -> list[str]:
    return [normalizar(lugar["nombre"]), *[normalizar(a) for a in lugar["alias"]]]


def buscar_lugares(texto: str, limite: int = 6) -> List[LugarRow]:
    """
    Busca lugares conocidos por nombre o alias.

    Reglas (de más a menos específica):
      1. Coincidencia exacta con el nombre o un alias.
      2. El nombre/alias empieza por lo escrito.
      3. El nombre/alias contiene lo escrito.
      4. Todas las palabras escritas aparecen en el nombre/alias.

    Sin texto devuelve los lugares "destacados" (prioridad más baja) para que
    la interfaz pueda sugerir destinos sin obligar a escribir.
    """
    consulta = normalizar(texto)
    limite = max(1, min(int(limite), 12))

    if not consulta:
        return sorted(LUGARES, key=lambda l: (l["prioridad"], l["nombre"]))[:limite]

    tokens = [t for t in consulta.split() if t]
    puntuados: list[tuple[int, int, str, LugarRow]] = []

    for lugar in LUGARES:
        campos = _campos_busqueda(lugar)
        texto_completo = " ".join(campos)

        if consulta in campos:
            puntaje = 100
        elif any(campo.startswith(consulta) for campo in campos):
            puntaje = 80
        elif any(consulta in campo for campo in campos):
            puntaje = 60
        elif tokens and all(any(token in campo for campo in campos) for token in tokens):
            puntaje = 40
        else:
            continue

        # A igual puntaje, primero los lugares más conocidos.
        puntuados.append((puntaje, lugar["prioridad"], lugar["nombre"], lugar))

    puntuados.sort(key=lambda fila: (-fila[0], fila[1], fila[2]))
    return [fila[3] for fila in puntuados[:limite]]


def obtener_lugar(lugar_id: str) -> Optional[LugarRow]:
    """Devuelve un lugar por su id estable (útil para enlaces o depuración)."""
    buscado = normalizar(lugar_id)
    for lugar in LUGARES:
        if normalizar(lugar["id"]) == buscado:
            return lugar
    return None
