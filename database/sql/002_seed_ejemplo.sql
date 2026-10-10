-- =============================================================================
-- database/sql/002_seed_ejemplo.sql
--
-- Responsabilidad ÚNICA: insertar datos de ejemplo mínimos para poder probar
-- los 3 endpoints de la API (/calcular-ruta, /actualizar-trafico,
-- /nodo-cercano) de punta a punta en un entorno local recién creado.
--
-- Versión "Valencia VE": nodos concentrados alrededor del punto
-- (10.1646, -68.0063) en El Palotal / Barrio 19 de Abril, Valencia
-- (Venezuela). Así el botón de ubicación real de Telegram encuentra un nodo
-- si el usuario está en esa zona, o se pueden escribir las coordenadas como
-- texto en el formato "latitud, longitud".
--
-- Uso:
--   psql "$DATABASE_URL" -f database/sql/002_seed_ejemplo.sql
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- Nodos: 4 esquinas peatonales + 2 paradas de autobús (El Palotal, Valencia)
-- -----------------------------------------------------------------------------
INSERT INTO nodos (id, nombre, tipo, geom) VALUES
    (1, 'Punto Central',            'ESQUINA',        ST_SetSRID(ST_MakePoint(-68.0063, 10.1646), 4326)),
    (2, 'Esquina Sur',              'ESQUINA',        ST_SetSRID(ST_MakePoint(-68.0080, 10.1628), 4326)),
    (3, 'Parada Norte',             'PARADA_AUTOBUS', ST_SetSRID(ST_MakePoint(-68.0060, 10.1660), 4326)),
    (4, 'Parada Oriente',           'PARADA_AUTOBUS', ST_SetSRID(ST_MakePoint(-68.0046, 10.1658), 4326)),
    (5, 'Esquina Oeste',            'ESQUINA',        ST_SetSRID(ST_MakePoint(-68.0080, 10.1649), 4326)),
    (6, 'Esquina Noroeste',         'ESQUINA',        ST_SetSRID(ST_MakePoint(-68.0072, 10.1665), 4326))
ON CONFLICT (id) DO NOTHING;

-- Reinicia el contador de SERIAL para que los próximos INSERT sin id
-- explícito no choquen con los ids fijos de arriba.
SELECT setval('nodos_id_seq', (SELECT MAX(id) FROM nodos));

-- -----------------------------------------------------------------------------
-- Tramos: caminatas cortas (PIE) + una línea de autobús (AUTOBUS)
-- -----------------------------------------------------------------------------
INSERT INTO tramos (id, origen_id, destino_id, modo, distancia_metros, tiempo_base_min, peso_dinamico, geom) VALUES
    -- Ida a pie: Punto Central -> Esquina Sur (tramo directo)
    (1, 1, 2, 'PIE', 220, 3.5, 1.0,
        ST_SetSRID(ST_MakeLine(ST_MakePoint(-68.0063, 10.1646), ST_MakePoint(-68.0080, 10.1628)), 4326)),

    -- Ida a pie: Punto Central -> Parada Norte (para tomar el bus)
    (2, 1, 3, 'PIE', 90, 1.2,  1.0,
        ST_SetSRID(ST_MakeLine(ST_MakePoint(-68.0063, 10.1646), ST_MakePoint(-68.0060, 10.1660)), 4326)),

    -- Bus: Parada Norte -> Parada Oriente (línea de transporte)
    (3, 3, 4, 'AUTOBUS', 2500, 4.0, 1.0,
        ST_SetSRID(ST_MakeLine(ST_MakePoint(-68.0060, 10.1660), ST_MakePoint(-68.0046, 10.1658)), 4326)),

    -- A pie desde Parada Oriente hasta Esquina Sur (último tramo)
    (4, 4, 2, 'PIE', 90, 1.2, 1.0,
        ST_SetSRID(ST_MakeLine(ST_MakePoint(-68.0046, 10.1658), ST_MakePoint(-68.0080, 10.1628)), 4326)),

    -- Tramos peatonales adicionales para la zona oeste/noroeste
    (5, 1, 5, 'PIE', 260, 4.0, 1.0,
        ST_SetSRID(ST_MakeLine(ST_MakePoint(-68.0063, 10.1646), ST_MakePoint(-68.0080, 10.1649)), 4326)),
    (6, 2, 6, 'PIE', 300, 4.5, 1.0,
        ST_SetSRID(ST_MakeLine(ST_MakePoint(-68.0080, 10.1628), ST_MakePoint(-68.0072, 10.1665)), 4326))
ON CONFLICT (id) DO NOTHING;

SELECT setval('tramos_id_seq', (SELECT MAX(id) FROM tramos));

COMMIT;

-- -----------------------------------------------------------------------------
-- Verificación rápida esperada tras correr este seed:
--   GET /nodo-cercano?lat=10.1646&lon=-68.0063
--   -> debe devolver el nodo 1 (Punto Central) como el más cercano.
--
--   POST /calcular-ruta {"origen_id": 1, "destino_id": 2}
--   -> la ruta directa 1 -> 2 a pie es 3.5 min (más corta que por bus).
--   Para ver cambiar la ruta: congestiona el tramo 1 con
--   POST /actualizar-trafico {"tramo_id": 1, "nivel_congestion": 1.0, "clima": "tormenta"}
--   => factor 1.85 -> el camino directo pasa a ~6.5 min y la ruta por bus
--      (1->3->4->2, ~6.4 min) gana.
-- -----------------------------------------------------------------------------