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
        "referencia": "Ciudad Universitaria, Maracaibo",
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
        "lat": 10.6300279,
        "lon": -71.6398429,
        "alias": ["sabaneta", "barrio sabaneta", "sector sabaneta"],
        "referencia": "Estación Sabaneta, Av. Sabaneta, Pomona · OSM node 12253821051",
        "prioridad": 4,
    },
    {
        "id": "centro",
        "nombre": "Centro / Plaza Bolívar",
        "tipo": "CENTRO",
        "lat": 10.6410,
        "lon": -71.6065,
        "alias": [
            "centro", "plaza bolivar", "casco central", "centro de maracaibo",
            "libertador", "parroquia libertador", "casco central libertador",
        ],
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
        "nombre": "Hospital Universitario de Maracaibo (SAHUM)",
        "tipo": "HOSPITAL",
        "lat": 10.7040,
        "lon": -71.6240,
        "alias": [
            "hospital", "hospital universitario", "hosp universitario",
            "sahum", "hospital universitario de maracaibo",
            "hospital de maracaibo",
        ],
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
    # ---------------------------------------------------------------------
    # Puntos de interés ampliados (MVP). Coordenadas de referencia
    # aproximadas: sirven para sugerir la parada de bajada más cercana, no
    # para navegar puerta a puerta. Se marcan como "referencia aproximada"
    # en el campo `referencia` para no dar una precisión que no tenemos.
    # ---------------------------------------------------------------------
    # Universidades
    {
        "id": "luz-nucleo-tecnico",
        "nombre": "LUZ · Núcleo Técnico",
        "tipo": "UNIVERSIDAD",
        "lat": 10.7150,
        "lon": -71.6225,
        "alias": ["nucleo tecnico", "núcleo técnico", "luz tecnico", "luz nucleo tecnico"],
        "referencia": "Núcleo Técnico de LUZ · referencia aproximada",
        "prioridad": 20,
    },
    {
        "id": "luz-nucleo-medicina",
        "nombre": "LUZ · Núcleo de Medicina",
        "tipo": "UNIVERSIDAD",
        "lat": 10.7170,
        "lon": -71.6175,
        "alias": ["medicina", "nucleo medicina", "núcleo de medicina", "facultad de medicina"],
        "referencia": "Núcleo de Medicina de LUZ · referencia aproximada",
        "prioridad": 21,
    },
    {
        "id": "ujgh",
        "nombre": "Universidad Dr. José Gregorio Hernández (UJGH)",
        "tipo": "UNIVERSIDAD",
        "lat": 10.6513,
        "lon": -71.6195,
        "alias": ["ujgh", "universidad ujgh", "jose gregorio hernandez", "josé gregorio hernández", "universidad dr jose gregorio hernandez"],
        "referencia": "Av. 15 Delicias con calle 89B, Maracaibo",
        "prioridad": 22,
    },
    {
        "id": "urbe",
        "nombre": "Universidad Rafael Belloso Chacín (URBE)",
        "tipo": "UNIVERSIDAD",
        "lat": 10.6720,
        "lon": -71.6480,
        "alias": ["urbe", "universidad urbe", "belloso chacín", "belloso chacIn"],
        "referencia": "Sede Maracaibo · referencia aproximada",
        "prioridad": 23,
    },
    {
        "id": "unica",
        "nombre": "Universidad Católica Cecilio Acosta (UNICA)",
        "tipo": "UNIVERSIDAD",
        "lat": 10.6690,
        "lon": -71.6300,
        "alias": ["unica", "cecilio acosta", "universidad catolica cecilio acosta"],
        "referencia": "Sede Maracaibo · referencia aproximada",
        "prioridad": 24,
    },
    {
        "id": "iutm",
        "nombre": "Instituto Universitario de Tecnología de Maracaibo (IUTM)",
        "tipo": "UNIVERSIDAD",
        "lat": 10.6540,
        "lon": -71.6270,
        "alias": ["iutm", "instituto de tecnologia", "tecnologia maracaibo"],
        "referencia": "Maracaibo · referencia aproximada",
        "prioridad": 25,
    },
    # Salud
    {
        "id": "hospital-coromoto",
        "nombre": "Hospital Coromoto",
        "tipo": "HOSPITAL",
        "lat": 10.6760,
        "lon": -71.6320,
        "alias": ["coromoto", "hospital coromoto"],
        "referencia": "Sector Coromoto · referencia aproximada",
        "prioridad": 26,
    },
    {
        "id": "hospital-chiquinquirá",
        "nombre": "Hospital Chiquinquirá",
        "tipo": "HOSPITAL",
        "lat": 10.6480,
        "lon": -71.6130,
        "alias": ["chiquinquirá", "chiquinquira", "hospital chiquinquira"],
        "referencia": "Casco central · referencia aproximada",
        "prioridad": 27,
    },
    {
        "id": "hospital-madre-rafols",
        "nombre": "Hospital Madre Rafols",
        "tipo": "HOSPITAL",
        "lat": 10.6430,
        "lon": -71.6160,
        "alias": ["madre rafols", "hospital madre rafols"],
        "referencia": "Sector El Saladillo · referencia aproximada",
        "prioridad": 28,
    },
    {
        "id": "hospital-general-sur",
        "nombre": "Hospital General del Sur",
        "tipo": "HOSPITAL",
        "lat": 10.5930,
        "lon": -71.6420,
        "alias": ["general del sur", "hospital general del sur", "hospital del sur"],
        "referencia": "Zona sur de Maracaibo · referencia aproximada",
        "prioridad": 29,
    },
    {
        "id": "clinica-bella-vista",
        "nombre": "Clínica Bella Vista",
        "tipo": "CLINICA",
        "lat": 10.6640,
        "lon": -71.6690,
        "alias": ["clinica bella vista", "clínica bella vista"],
        "referencia": "Av. Bella Vista · referencia aproximada",
        "prioridad": 30,
    },
    # Colegios e institutos
    {
        "id": "colegio-la-salle",
        "nombre": "Colegio La Salle",
        "tipo": "COLEGIO",
        "lat": 10.6450,
        "lon": -71.6170,
        "alias": ["la salle", "colegio la salle"],
        "referencia": "Parroquia Libertador · referencia aproximada",
        "prioridad": 31,
    },
    {
        "id": "colegio-san-jose",
        "nombre": "Colegio San José",
        "tipo": "COLEGIO",
        "lat": 10.6500,
        "lon": -71.6200,
        "alias": ["san jose", "san José", "colegio san jose"],
        "referencia": "Centro de Maracaibo · referencia aproximada",
        "prioridad": 32,
    },
    {
        "id": "colegio-chiquinquira",
        "nombre": "Colegio Nuestra Señora de Chiquinquirá",
        "tipo": "COLEGIO",
        "lat": 10.6420,
        "lon": -71.6100,
        "alias": ["chiquinquira", "chiquinquirá", "colegio chiquinquira"],
        "referencia": "Casco central · referencia aproximada",
        "prioridad": 33,
    },
    {
        "id": "instituto-mercedes-chacin",
        "nombre": "Instituto Mercedes Chacín",
        "tipo": "COLEGIO",
        "lat": 10.6560,
        "lon": -71.6220,
        "alias": ["mercedes chacín", "mercedes chacIn", "instituto mercedes chacin"],
        "referencia": "Maracaibo · referencia aproximada",
        "prioridad": 34,
    },
    {
        "id": "unidad-educativa-bellas-artes",
        "nombre": "Unidad Educativa Bellas Artes",
        "tipo": "COLEGIO",
        "lat": 10.6440,
        "lon": -71.6120,
        "alias": ["bellas artes", "unidad educativa bellas artes"],
        "referencia": "Parroquia Libertador · referencia aproximada",
        "prioridad": 35,
    },
    # Compras y mercados
    {
        "id": "galerias-mall",
        "nombre": "Galerías Mall",
        "tipo": "CENTRO_COMERCIAL",
        "lat": 10.6680,
        "lon": -71.6420,
        "alias": ["galerias", "galerías", "galerias mall", "galerías mall"],
        "referencia": "Zona comercial de Bella Vista · referencia aproximada",
        "prioridad": 36,
    },
    {
        "id": "lago-mall",
        "nombre": "Lago Mall",
        "tipo": "CENTRO_COMERCIAL",
        "lat": 10.6650,
        "lon": -71.6520,
        "alias": ["lago mall", "mall del lago"],
        "referencia": "Av. Bella Vista · referencia aproximada",
        "prioridad": 37,
    },
    {
        "id": "mercado-central",
        "nombre": "Mercado Central",
        "tipo": "MERCADO",
        "lat": 10.6400,
        "lon": -71.6120,
        "alias": ["mercado central", "mercado de maracaibo"],
        "referencia": "Casco central · referencia aproximada",
        "prioridad": 38,
    },
    # Terminales
    {
        "id": "terminal-san-francisco",
        "nombre": "Terminal de San Francisco",
        "tipo": "TERMINAL",
        "lat": 10.5720,
        "lon": -71.6580,
        "alias": ["terminal san francisco", "terminal de san francisco"],
        "referencia": "Municipio San Francisco · referencia aproximada",
        "prioridad": 39,
    },
    # Avenidas y vías
    {
        "id": "av-bella-vista",
        "nombre": "Avenida Bella Vista",
        "tipo": "AVENIDA",
        "lat": 10.6650,
        "lon": -71.6730,
        "alias": ["av bella vista", "avenida bella vista", "av. bella vista"],
        "referencia": "Eje comercial Bella Vista · referencia aproximada",
        "prioridad": 40,
    },
    {
        "id": "av-5-de-julio",
        "nombre": "Avenida 5 de Julio",
        "tipo": "AVENIDA",
        "lat": 10.6465,
        "lon": -71.6190,
        "alias": ["5 de julio", "avenida 5 de julio", "av 5 de julio"],
        "referencia": "Eje centro-oeste · referencia aproximada",
        "prioridad": 41,
    },
    {
        "id": "av-la-limpia",
        "nombre": "Avenida La Limpia",
        "tipo": "AVENIDA",
        "lat": 10.6285,
        "lon": -71.6475,
        "alias": ["av la limpia", "avenida la limpia"],
        "referencia": "Sector La Limpia · referencia aproximada",
        "prioridad": 42,
    },
    {
        "id": "av-delicias",
        "nombre": "Avenida Delicias",
        "tipo": "AVENIDA",
        "lat": 10.6370,
        "lon": -71.6250,
        "alias": ["delicias", "avenida delicias", "av delicias"],
        "referencia": "Sector Delicias · referencia aproximada",
        "prioridad": 43,
    },
    {
        "id": "circunvalacion-1",
        "nombre": "Circunvalación 1",
        "tipo": "AVENIDA",
        "lat": 10.6510,
        "lon": -71.6340,
        "alias": ["circunvalacion 1", "circunvalación 1", "circunvalacion uno"],
        "referencia": "Anillo vial interior · referencia aproximada",
        "prioridad": 44,
    },
    {
        "id": "circunvalacion-2",
        "nombre": "Circunvalación 2",
        "tipo": "AVENIDA",
        "lat": 10.6390,
        "lon": -71.6410,
        "alias": ["circunvalacion 2", "circunvalación 2", "circunvalacion dos"],
        "referencia": "Anillo vial exterior · referencia aproximada",
        "prioridad": 45,
    },
    # Zonas y puntos neurálgicos
    {
        "id": "malecon-lago",
        "nombre": "Malecón del Lago",
        "tipo": "PASEO",
        "lat": 10.6485,
        "lon": -71.6020,
        "alias": ["malecon", "malecón", "malecon del lago", "paseo del lago"],
        "referencia": "Orilla del Lago de Maracaibo · referencia aproximada",
        "prioridad": 46,
    },
    {
        "id": "plaza-bolivar",
        "nombre": "Plaza Bolívar",
        "tipo": "CENTRO",
        "lat": 10.6410,
        "lon": -71.6065,
        "alias": ["plaza bolivar", "plaza bolívar"],
        "referencia": "Casco central de Maracaibo",
        "prioridad": 47,
    },
    {
        "id": "parque-del-lago",
        "nombre": "Parque del Lago (Ejido)",
        "tipo": "PARQUE",
        "lat": 10.6600,
        "lon": -71.5920,
        "alias": ["parque del lago", "parque ejido"],
        "referencia": "Zona este de Maracaibo · referencia aproximada",
        "prioridad": 48,
    },
    {
        "id": "luz-nucleo-humanistico",
        "nombre": "LUZ · Núcleo Humanístico",
        "tipo": "UNIVERSIDAD",
        "lat": 10.7169,
        "lon": -71.6214,
        "alias": [
            "nucleo humanistico", "núcleo humanístico", "luz humanistico",
            "luz nucleo humanistico", "humanidades luz",
        ],
        "referencia": "Ciudad Universitaria, LUZ · referencia aproximada",
        "prioridad": 49,
    },
    {
        "id": "av-sabaneta",
        "nombre": "Avenida Sabaneta",
        "tipo": "AVENIDA",
        # Antes apuntaba a 10.667/-71.632 (Bella Vista): una vía distinta.
        # Coordenada verificada en OSM way 1209552187 (Barrio San Fernando).
        "lat": 10.6389278,
        "lon": -71.6230300,
        "alias": ["sabaneta avenida", "av sabaneta", "avenida sabaneta"],
        "referencia": "Barrio San Fernando, Parroquia Cacique Mara · OSM way 1209552187",
        "prioridad": 50,
    },
    {
        "id": "clinica-santa-maria",
        "nombre": "Clínica Santa María",
        "tipo": "CLINICA",
        "lat": 10.6680,
        "lon": -71.6130,
        "alias": ["clinica santa maria", "santa maria clinica", "clinica maracaibo"],
        "referencia": "Av. Bella Vista · referencia aproximada",
        "prioridad": 51,
    },
    {
        "id": "clinica-del-norte",
        "nombre": "Clínica del Norte",
        "tipo": "CLINICA",
        "lat": 10.6900,
        "lon": -71.6270,
        "alias": ["clinica del norte", "clinica norte", "centro medico del norte"],
        "referencia": "Zona norte de Maracaibo · referencia aproximada",
        "prioridad": 52,
    },
    {
        "id": "clinica-la-fe",
        "nombre": "Clínica La Fe",
        "tipo": "CLINICA",
        "lat": 10.6435,
        "lon": -71.6098,
        "alias": ["clinica la fe", "la fe clinica"],
        "referencia": "Casco central / Libertador · referencia aproximada",
        "prioridad": 53,
    },
    {
        "id": "colegio-san-francisco-de-asis",
        "nombre": "Colegio San Francisco de Asís",
        "tipo": "COLEGIO",
        "lat": 10.6970,
        "lon": -71.7040,
        "alias": ["san francisco de asis", "colegio san francisco", "colegio asis"],
        "referencia": "Municipio San Francisco · referencia aproximada",
        "prioridad": 54,
    },
    {
        "id": "ue-nuestra-senora-del-rosario",
        "nombre": "U.E. Nuestra Señora del Rosario",
        "tipo": "COLEGIO",
        "lat": 10.6665,
        "lon": -71.6160,
        "alias": ["nuestra senora del rosario", "del rosario colegio", "rosario escuela"],
        "referencia": "Bella Vista · referencia aproximada",
        "prioridad": 55,
    },
    {
        "id": "colegio-zona-industrial",
        "nombre": "Colegio Zona Industrial",
        "tipo": "COLEGIO",
        "lat": 10.6780,
        "lon": -71.6520,
        "alias": ["colegio zona industrial", "el milagro colegio", "escuela milagro"],
        "referencia": "El Milagro, Zona Industrial · referencia aproximada",
        "prioridad": 56,
    },
    # ------------------------------------------------------------------
    # Zona focal Sabaneta / El Guayabal / Villa Metro / Av. 19B-20.
    # Coordenadas verificadas contra Nominatim/OSM (noviembre 2026) para
    # corregir etiquetas antiguas y permitir elegir un punto exacto como
    # origen, sin depender del GPS aproximado de un escritorio.
    {
        "id": "calle-100a-villa-metro",
        "nombre": "Calle 100a (Villa Metro)",
        "tipo": "AVENIDA",
        "lat": 10.6265984,
        "lon": -71.6446277,
        "alias": [
            "calle 100", "calle 100a", "calle cien", "calle 100 villa metro",
            "calle 100 guayabal", "calle 100a guayabal",
        ],
        "referencia": "Villa Metro / El Guayabal, Parroquia Manuel Dagnino · OSM way 109676556",
        "prioridad": 57,
    },
    {
        "id": "villa-metro",
        "nombre": "Villa Metro (Conjunto residencial)",
        "tipo": "SECTOR",
        "lat": 10.6256704,
        "lon": -71.6461609,
        "alias": [
            "villa metro", "conjunto residencial villa metro", "villa metro guayabal",
            "residencias villa metro", "urbanizacion villa metro",
        ],
        "referencia": "Calle 100a, Parroquia Manuel Dagnino · OSM node 7503381285",
        "prioridad": 58,
    },
    {
        "id": "el-guayabal",
        "nombre": "El Guayabal (estación)",
        "tipo": "ESTACION",
        "lat": 10.6263990,
        "lon": -71.6493196,
        "alias": [
            "guayabal", "el guayabal", "estacion el guayabal",
            "parada el guayabal", "estacion guayabal",
        ],
        "referencia": "Av. Don Manuel Belloso, Barrio Santa Clara Norte · OSM node 12253821052",
        "prioridad": 59,
    },
    {
        "id": "av-19b",
        "nombre": "Avenida 19B",
        "tipo": "AVENIDA",
        "lat": 10.6344501,
        "lon": -71.6275825,
        "alias": ["19b", "av 19b", "ave 19b", "avenida diecinueve b"],
        "referencia": "San Trinio / Pomona, Parroquia Cristo de Aranza · OSM way 109677987",
        "prioridad": 60,
    },
    {
        "id": "av-20",
        "nombre": "Avenida 20",
        "tipo": "AVENIDA",
        "lat": 10.6156537,
        "lon": -71.6395737,
        "alias": ["av 20", "ave 20", "avenida veinte"],
        "referencia": "Parroquia Manuel Dagnino, cerca de Villa Metro · OSM way 190015738",
        "prioridad": 61,
    },
)


# Categorías visibles en el buscador. El backend sigue exponiendo `tipo` para
# no romper a los clientes actuales; `categoria` es un agrupador de UI.
CATEGORIAS: dict[str, str] = {
    "UNIVERSIDADES": "Universidades",
    "SALUD": "Hospitales y clínicas",
    "COLEGIOS": "Colegios e institutos",
    "COMPRAS": "Compras y mercados",
    "TERMINALES": "Terminales y aeropuertos",
    "VIAS": "Avenidas y vías",
    "ZONAS": "Zonas y paseos",
}

TIPO_CATEGORIA: dict[str, str] = {
    "UNIVERSIDAD": "UNIVERSIDADES",
    "HOSPITAL": "SALUD",
    "CLINICA": "SALUD",
    "COLEGIO": "COLEGIOS",
    "CENTRO_COMERCIAL": "COMPRAS",
    "MERCADO": "COMPRAS",
    "TERMINAL": "TERMINALES",
    "ESTACION": "TERMINALES",
    "AEROPUERTO": "TERMINALES",
    "AVENIDA": "VIAS",
}


def categoria_de(lugar: LugarRow) -> str:
    """Categoría agrupada de un lugar (los tipos no categorizados son zonas)."""
    return TIPO_CATEGORIA.get(lugar["tipo"], "ZONAS")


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


_STOPWORDS_LUGAR = {
    "a", "al", "de", "del", "el", "la", "las", "los", "un", "una", "unos", "unas",
    "en", "hacia", "para", "por", "ir", "voy", "llegar", "llego", "llega", "llegue",
    "como", "quiero", "vamos", "vaya", "desde", "hasta",
}


def buscar_lugares(
    texto: str,
    limite: int = 6,
    categoria: Optional[str] = None,
) -> List[LugarRow]:
    """
    Busca lugares conocidos por nombre o alias.

    Reglas (de más a menos específica):
      1. Coincidencia exacta con el nombre o un alias.
      2. El nombre/alias empieza por lo escrito.
      3. El nombre/alias contiene lo escrito.
      4. Todas las palabras significativas aparecen en el nombre/alias.
      5. Algún token significativo coincide exactamente con un alias/campo.

    Sin texto devuelve los lugares "destacados" (prioridad más baja) para que
    la interfaz pueda sugerir destinos sin obligar a escribir. Si se indica
    `categoria`, solo se consideran los lugares de ese grupo de la UI.
    """
    consulta = normalizar(texto)
    limite = max(1, min(int(limite), 100))
    categoria_normalizada = normalizar(categoria).upper() if categoria else None
    catalogo = (
        [l for l in LUGARES if categoria_de(l) == categoria_normalizada]
        if categoria_normalizada
        else list(LUGARES)
    )

    if not consulta:
        return sorted(catalogo, key=lambda l: (l["prioridad"], l["nombre"]))[:limite]

    tokens = [t for t in consulta.split() if t]
    tokens_sig = [t for t in tokens if t not in _STOPWORDS_LUGAR]
    if not tokens_sig:
        tokens_sig = tokens
    puntuados: list[tuple[int, int, str, LugarRow]] = []

    for lugar in catalogo:
        campos = _campos_busqueda(lugar)

        if consulta in campos:
            puntaje = 100
        elif any(campo.startswith(consulta) for campo in campos):
            puntaje = 80
        elif any(consulta in campo for campo in campos):
            puntaje = 60
        elif tokens_sig and all(any(token in campo for campo in campos) for token in tokens_sig):
            puntaje = 45
        elif any(token in campos for token in tokens_sig):
            puntaje = 35
        else:
            continue

        # A igual puntaje, primero los lugares más conocidos.
        puntuados.append((puntaje, lugar["prioridad"], lugar["nombre"], lugar))

    puntuados.sort(key=lambda fila: (-fila[0], fila[1], fila[2]))
    return [fila[3] for fila in puntuados[:limite]]


def listar_lugares(
    categoria: Optional[str] = None,
    texto: str = "",
    limite: int = 100,
) -> List[LugarRow]:
    """Devuelve el catálogo agrupado, sin consultar la base de datos."""
    return buscar_lugares(texto, limite=limite, categoria=categoria)


def obtener_lugar(lugar_id: str) -> Optional[LugarRow]:
    """Devuelve un lugar por su id estable (útil para enlaces o depuración)."""
    buscado = normalizar(lugar_id)
    for lugar in LUGARES:
        if normalizar(lugar["id"]) == buscado:
            return lugar
    return None
