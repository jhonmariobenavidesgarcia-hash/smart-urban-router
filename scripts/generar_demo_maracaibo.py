"""
scripts/generar_demo_maracaibo.py

Genera un seed SQL de DEMOSTRACIÓN grande para Maracaibo: varias zonas
conocidas, cada una con una parada central y esquinas alrededor (a pie), más
líneas de bus por puesto que conectan las zonas. NO son datos reales de las
líneas: es un trazado ilustrativo para probar el sistema y que el mapa se vea
completo, sin trabajo de campo.

La generación es determinista (semilla fija) para que el resultado sea
reproducible.

Uso:
    python scripts/generar_demo_maracaibo.py
    # escribe database/sql/004_maracaibo_demo_grande.sql
    # y luego:  psql "$DATABASE_URL" -f database/sql/004_maracaibo_demo_grande.sql
"""

from __future__ import annotations

import math
from pathlib import Path

# (nombre, lat, lon) — coordenadas APROXIMADAS de zonas conocidas de Maracaibo.
ZONAS: list[tuple[str, float, float]] = [
    ("Centro (Plaza Bolívar)", 10.6410, -71.6065),
    ("Paseo Ciencias", 10.6419, -71.6091),
    ("Vereda del Lago", 10.6556, -71.5939),
    ("Mercado Las Pulgas", 10.6252, -71.6145),
    ("Zona Industrial (El Milagro)", 10.6254, -71.6124),
    ("La Cañada", 10.6100, -71.6300),
    ("La Limpia", 10.6280, -71.6480),
    ("Santa Rita", 10.6520, -71.6640),
    ("Bella Vista", 10.6650, -71.6730),
    ("Sambil Maracaibo", 10.6710, -71.6720),
    ("Curva de Molina", 10.6580, -71.6230),
    ("Terminal de Pasajeros", 10.6840, -71.6830),
    ("Hospital Universitario", 10.7040, -71.6240),
    ("Universidad del Zulia (LUZ)", 10.7180, -71.6200),
    ("San Francisco", 10.5700, -71.6600),
    ("Aeropuerto La Chinita", 10.5588, -71.7280),
]

# Líneas de bus por puesto (nombre, secuencia de índices de zona 1-based, tarifa Bs).
LINEAS: list[tuple[str, list[int], float]] = [
    ("MAÑONGO", [1, 13, 14], 0.60),
    ("LA COROMOTO", [14, 12, 10, 9], 0.60),
    ("CHINITA", [10, 16], 0.80),
    ("SABANETA", [12, 16, 15], 0.75),
    ("BELLA VISTA", [1, 8, 9], 0.60),
    ("LA LIMPIA", [1, 6, 7, 11], 0.60),
    ("ZULIA", [11, 13, 14], 0.65),
    ("LAS PULGAS", [1, 3, 4, 2], 0.55),
    ("VIRGEN", [4, 5, 2], 0.55),
    ("SAN FRANCISCO", [16, 15, 6, 4], 0.70),
]

# Desplazamientos (dLat, dLon) de las esquinas alrededor de cada parada central.
SATELITES = [(0.0030, 0.0020), (-0.0025, 0.0032), (0.0018, -0.0034)]

# La Vereda del Lago es un parque alargado junto al lago: sus esquinas deben
# quedar dentro del parque para no caer sobre el agua. Se usan desplazamientos
# más cortos (~275 m) que los del resto de zonas.
SATELITES_ESPECIALES: dict[str, list[tuple[float, float]]] = {
    "Vereda del Lago": [(0.0015, 0.0020), (-0.0020, 0.0015), (-0.0015, -0.0020)],
    # Las Pulgas y El Milagro están junto a la costa: sus esquinas se desplazan
    # hacia el oeste (tierra adentro) para no caer sobre el Lago de Maracaibo.
    "Mercado Las Pulgas": [(0.0030, -0.0030), (-0.0025, -0.0018), (0.0018, -0.0034)],
    "Zona Industrial (El Milagro)": [(0.0030, -0.0030), (-0.0025, -0.0018), (0.0018, -0.0034)],
}

VELOCIDAD_PIE_KMH = 4.5
VELOCIDAD_BUS_KMH = 22.0

RUTA_SALIDA = Path(__file__).resolve().parent.parent / "database" / "sql" / "004_maracaibo_demo_grande.sql"


def haversine_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    radio = 6371.0
    dlat = math.radians(lat2 - lat1)
    dlon = math.radians(lon2 - lon1)
    a = (
        math.sin(dlat / 2) ** 2
        + math.cos(math.radians(lat1)) * math.cos(math.radians(lat2)) * math.sin(dlon / 2) ** 2
    )
    return 2 * radio * math.asin(math.sqrt(a))


def tiempo_min(distancia_km: float, velocidad_kmh: float) -> float:
    return round(distancia_km / velocidad_kmh * 60, 1)


def construir_nodos() -> tuple[list[tuple[int, str, str, float, float]], dict[int, int]]:
    """Devuelve (nodos, centro_de_zona) — ids secuenciales desde 1."""
    nodos: list[tuple[int, str, str, float, float]] = []
    centro_de_zona: dict[int, int] = {}
    siguiente_id = 1

    for indice, (nombre, lat, lon) in enumerate(ZONAS, start=1):
        centro_de_zona[indice] = siguiente_id
        nodos.append((siguiente_id, f"{nombre} (parada)", "PARADA_AUTOBUS", lat, lon))
        siguiente_id += 1
        satelites = SATELITES_ESPECIALES.get(nombre, SATELITES)
        for sat, (dlat, dlon) in enumerate(satelites, start=1):
            nodos.append(
                (siguiente_id, f"{nombre} (esquina {sat})", "ESQUINA", lat + dlat, lon + dlon)
            )
            siguiente_id += 1

    return nodos, centro_de_zona


def mst_zonas(centro_de_zona: dict[int, int], coords: dict[int, tuple[float, float]]) -> list[tuple[int, int]]:
    """Árbol de expansión mínima entre zonas (garantiza conectividad a pie)."""
    indices = list(centro_de_zona.keys())
    visitados = {indices[0]}
    aristas: list[tuple[int, int]] = []
    while len(visitados) < len(indices):
        mejor = None
        for a in visitados:
            for b in indices:
                if b in visitados:
                    continue
                la, lo = coords[a]
                lb, lob = coords[b]
                distancia = haversine_km(la, lo, lb, lob)
                if mejor is None or distancia < mejor[0]:
                    mejor = (distancia, a, b)
        assert mejor is not None
        _, a, b = mejor
        aristas.append((a, b))
        visitados.add(b)
    return aristas


def generar_sql() -> str:
    nodos, centro_de_zona = construir_nodos()
    coords = {zona: (lat, lon) for zona, (_, lat, lon) in zip(centro_de_zona, ZONAS)}

    lineas_sql = ",\n".join(
        f"    ({i}, '{nombre}', 'BUS_POR_PUESTO', {tarifa})"
        for i, (nombre, _, tarifa) in enumerate(LINEAS, start=1)
    )
    nodos_sql = ",\n".join(
        f"    ({id_}, '{nombre}', '{tipo}', ST_SetSRID(ST_MakePoint({lon}, {lat}), 4326))"
        for id_, nombre, tipo, lat, lon in nodos
    )

    tramos: list[tuple[int, int, str, int, float, int | None]] = []

    # A pie: parada central <-> cada esquina (ida y vuelta).
    for zona, id_centro in centro_de_zona.items():
        lat_c, lon_c = ZONAS[zona - 1][1], ZONAS[zona - 1][2]
        for id_nodo, _, _, lat, lon in nodos:
            if id_nodo == id_centro:
                continue
            if not (abs(lat - lat_c) <= 0.004 and abs(lon - lon_c) <= 0.004):
                continue
            distancia_m = round(haversine_km(lat_c, lon_c, lat, lon) * 1000)
            tiempo = tiempo_min(distancia_m / 1000, VELOCIDAD_PIE_KMH)
            tramos.append((id_centro, id_nodo, "PIE", distancia_m, tiempo, None))
            tramos.append((id_nodo, id_centro, "PIE", distancia_m, tiempo, None))

    # A pie: conexiones del árbol entre zonas (conectividad garantizada).
    for a, b in mst_zonas(centro_de_zona, coords):
        ida, idb = centro_de_zona[a], centro_de_zona[b]
        lat_a, lon_a = coords[a]
        lat_b, lon_b = coords[b]
        distancia_m = round(haversine_km(lat_a, lon_a, lat_b, lon_b) * 1000)
        tiempo = tiempo_min(distancia_m / 1000, VELOCIDAD_PIE_KMH)
        tramos.append((ida, idb, "PIE", distancia_m, tiempo, None))
        tramos.append((idb, ida, "PIE", distancia_m, tiempo, None))

    # Bus: tramos consecutivos de cada línea (ida y vuelta) con su tarifa.
    for id_linea, (_, secuencia, _) in enumerate(LINEAS, start=1):
        for a, b in zip(secuencia, secuencia[1:]):
            ida, idb = centro_de_zona[a], centro_de_zona[b]
            lat_a, lon_a = coords[a]
            lat_b, lon_b = coords[b]
            distancia_m = round(haversine_km(lat_a, lon_a, lat_b, lon_b) * 1000)
            tiempo = tiempo_min(distancia_m / 1000, VELOCIDAD_BUS_KMH)
            tramos.append((ida, idb, "AUTOBUS", distancia_m, tiempo, id_linea))
            tramos.append((idb, ida, "AUTOBUS", distancia_m, tiempo, id_linea))

    tramos_sql = ",\n".join(
        f"    ({origen}, {destino}, '{modo}', {dist}, {tiempo}, "
        f"{'NULL' if linea is None else linea})"
        for origen, destino, modo, dist, tiempo, linea in tramos
    )

    total_nodos = len(nodos)
    return f"""-- =============================================================================
-- database/sql/004_maracaibo_demo_grande.sql
--
-- GENERADO AUTOMÁTICAMENTE por scripts/generar_demo_maracaibo.py
-- NO EDITAR A MANO. Datos de DEMOSTRACIÓN de Maracaibo (coordenadas
-- aproximadas de zonas conocidas). NO representan las líneas reales.
--
-- Contenido: {total_nodos} nodos, {len(LINEAS)} líneas, {len(tramos)} tramos.
-- =============================================================================

BEGIN;

TRUNCATE TABLE reportes_trafico RESTART IDENTITY CASCADE;
TRUNCATE TABLE historial_consultas RESTART IDENTITY CASCADE;
TRUNCATE TABLE tramos RESTART IDENTITY CASCADE;
TRUNCATE TABLE nodos RESTART IDENTITY CASCADE;
TRUNCATE TABLE lineas RESTART IDENTITY CASCADE;
TRUNCATE TABLE nodos_flexibles RESTART IDENTITY CASCADE;

INSERT INTO lineas (id, nombre, tipo, tarifa_bolivares) VALUES
{lineas_sql};

INSERT INTO nodos (id, nombre, tipo, geom) VALUES
{nodos_sql};

INSERT INTO tramos (origen_id, destino_id, modo, distancia_metros, tiempo_base_min, linea_id, peso_dinamico, geom)
SELECT o.id, d.id, v.modo, v.dist, v.tiempo, v.linea, 1.0,
       ST_SetSRID(ST_MakeLine(o.geom, d.geom), 4326)
FROM (VALUES
{tramos_sql}
) AS v(origen, destino, modo, dist, tiempo, linea)
JOIN nodos o ON o.id = v.origen
JOIN nodos d ON d.id = v.destino;

-- Paradas "a la voz" de demostración
INSERT INTO nodos_flexibles (nombre, geom, reportado_por) VALUES
    ('Parada a la voz (Zona Industrial - El Milagro)', ST_SetSRID(ST_MakePoint(-71.6120, 10.6225), 4326), 'demo'),
    ('Parada a la voz (frente a la bodega)', ST_SetSRID(ST_MakePoint(-71.6100, 10.6380), 4326), 'comunidad'),
    ('Parada a la voz (La Limpia)', ST_SetSRID(ST_MakePoint(-71.6450, 10.6290), 4326), 'comunidad');

SELECT setval('nodos_id_seq', (SELECT MAX(id) FROM nodos));
SELECT setval('lineas_id_seq', (SELECT MAX(id) FROM lineas));
SELECT setval('tramos_id_seq', (SELECT MAX(id) FROM tramos));

COMMIT;
"""


def main() -> None:
    sql = generar_sql()
    RUTA_SALIDA.write_text(sql, encoding="utf-8")
    print(f"Escrito: {RUTA_SALIDA}")
    print(f"Nodos generados: {len(construir_nodos()[0])}")
    print(f"Líneas: {len(LINEAS)}")


if __name__ == "__main__":
    main()