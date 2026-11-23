-- =============================================================================
-- database/sql/003_maracaibo.sql
--
-- Responsabilidad ÚNICA: evolucionar el esquema de la Fase 1 al modelo
-- "Venezuela / Maracaibo" y cargar los datos de demostración:
--   1) Tabla `lineas`  -> rutas de bus por puesto con tarifa (Bs).
--   2) `tramos.linea_id` (NULL = tramo a pie): arista asociada a una línea.
--   3) Tabla `nodos_flexibles` -> paradas "a la voz" creadas por el público.
--   4) Reseed demo con nodos/tramos/líneas de Maracaibo.
--
-- IMPORTANTE: las coordenadas de los nodos son APROXIMADAS (de demostración)
-- sobre lugares conocidos de Maracaibo; no sustituyen el levantamiento real.
--
-- Uso:
--   psql "$DATABASE_URL" -f database/sql/003_maracaibo.sql
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- Limpieza ordenada (FK: primero lo que depende de tramos/nodos)
-- -----------------------------------------------------------------------------
DROP TABLE IF EXISTS nodos_flexibles;
TRUNCATE TABLE reportes_trafico RESTART IDENTITY CASCADE;
TRUNCATE TABLE historial_consultas RESTART IDENTITY CASCADE;
TRUNCATE TABLE tramos RESTART IDENTITY CASCADE;
TRUNCATE TABLE nodos RESTART IDENTITY CASCADE;
DROP TABLE IF EXISTS lineas;

-- -----------------------------------------------------------------------------
-- Tabla: lineas
-- Rutas de transporte (bus por puesto) con su tarifa en bolívares
-- -----------------------------------------------------------------------------
CREATE TABLE lineas (
    id               SERIAL PRIMARY KEY,
    nombre           VARCHAR(255) NOT NULL,
    tipo             VARCHAR(50)  NOT NULL DEFAULT 'BUS_POR_PUESTO'
                     CHECK (tipo IN ('BUS_POR_PUESTO', 'TROLLEY', 'BUS_URBANO')),
    tarifa_bolivares DOUBLE PRECISION NOT NULL DEFAULT 0.0
                     CHECK (tarifa_bolivares >= 0)
);

-- Asociación opcional de cada tramo (arista) con una línea de transporte.
ALTER TABLE tramos
    ADD COLUMN IF NOT EXISTS linea_id INTEGER REFERENCES lineas(id)
    ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_tramos_linea_id ON tramos (linea_id);

-- -----------------------------------------------------------------------------
-- Tabla: nodos_flexibles
-- Paradas informales ("a la voz") reportadas por los usuarios vía GPS.
-- -----------------------------------------------------------------------------
CREATE TABLE nodos_flexibles (
    id            SERIAL PRIMARY KEY,
    nombre        VARCHAR(255) NOT NULL,
    geom          GEOMETRY(Point, 4326) NOT NULL,
    reportado_por VARCHAR(255),
    creado_en     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_nodos_flexibles_geom ON nodos_flexibles USING GIST (geom);

-- -----------------------------------------------------------------------------
-- Datos de demostración: Maracaibo (coordenadas aproximadas de lugares
-- conocidos: Plaza Bolívar, Vereda del Lago, Las Pulgas, Sambil, LUZ,
-- Terminal, Zona Industrial, Hospital, La Chinita, Paseo Ciencias).
-- -----------------------------------------------------------------------------

INSERT INTO nodos (id, nombre, tipo, geom) VALUES
    (1,  'Plaza Bolívar (Centro)',          'PARADA_AUTOBUS', ST_SetSRID(ST_MakePoint(-71.6065,  10.6410), 4326)),
    (2,  'Vereda del Lago',                 'ESQUINA',        ST_SetSRID(ST_MakePoint(-71.5939,  10.6556), 4326)),
    (3,  'Mercado Las Pulgas',              'PARADA_AUTOBUS', ST_SetSRID(ST_MakePoint(-71.6145,  10.6252), 4326)),
    (4,  'Sambil Maracaibo',                'PUNTO_INTERES',  ST_SetSRID(ST_MakePoint(-71.6720,  10.6710), 4326)),
    (5,  'Universidad del Zulia (LUZ)',     'PUNTO_INTERES',  ST_SetSRID(ST_MakePoint(-71.6200,  10.7180), 4326)),
    (6,  'Terminal de Pasajeros',           'PARADA_AUTOBUS', ST_SetSRID(ST_MakePoint(-71.6830,  10.6840), 4326)),
    (7,  'Zona Industrial (Av. El Milagro)','ESQUINA',        ST_SetSRID(ST_MakePoint(-71.6124,  10.6254), 4326)),
    (8,  'Hospital Universitario',          'PUNTO_INTERES',  ST_SetSRID(ST_MakePoint(-71.6240,  10.7040), 4326)),
    (9,  'Aeropuerto La Chinita',           'PUNTO_INTERES',  ST_SetSRID(ST_MakePoint(-71.7280,  10.5588), 4326)),
    (10, 'Paseo Ciencias',                  'ESQUINA',        ST_SetSRID(ST_MakePoint(-71.6091,  10.6419), 4326))
ON CONFLICT (id) DO NOTHING;

SELECT setval('nodos_id_seq', (SELECT MAX(id) FROM nodos));

-- Líneas de bus por puesto. Tarifa pública de Maracaibo: US$ 0,50 por
-- persona y abordaje = Bs 200 a la tasa de referencia usada en la GUI.
INSERT INTO lineas (id, nombre, tipo, tarifa_bolivares) VALUES
    (1, 'MAÑONGO',   'BUS_POR_PUESTO', 200.0),
    (2, 'LA COROMOTO','BUS_POR_PUESTO', 200.0),
    (3, 'CHINITA',   'BUS_POR_PUESTO', 200.0),
    (4, 'SABANETA',  'BUS_POR_PUESTO', 200.0)
ON CONFLICT (id) DO NOTHING;

SELECT setval('lineas_id_seq', (SELECT MAX(id) FROM lineas));

-- -----------------------------------------------------------------------------
-- Tramos (aristas dirigidas). La geometría se deriva de los nodos origen/destino.
-- linea_id = NULL => tramo a pie (PIE). linea_id = N  => arista de la línea N.
-- -----------------------------------------------------------------------------
INSERT INTO tramos (origen_id, destino_id, modo, distancia_metros, tiempo_base_min, linea_id, peso_dinamico, geom)
SELECT o.id, d.id, v.modo, v.dist, v.tiempo, v.linea, 1.0,
       ST_SetSRID(ST_MakeLine(o.geom, d.geom), 4326)
FROM (VALUES
    -- Caminatas del centro/lago (PIE)
    (1, 2,  'PIE',     2129, 28.4, NULL),
    (2, 1,  'PIE',     2129, 28.4, NULL),
    (1, 3,  'PIE',      950, 12.0, NULL),
    (3, 1,  'PIE',      950, 12.0, NULL),
    (3, 7,  'PIE',      230,  3.1, NULL),
    (7, 3,  'PIE',      230,  3.1, NULL),
    (2, 10, 'PIE',     2254, 30.1, NULL),
    (10, 2, 'PIE',     2254, 30.1, NULL),
    (10, 1, 'PIE',      301,  4.0, NULL),
    (1, 10, 'PIE',      301,  4.0, NULL),
    (4, 6,  'PIE',     1200, 15.0, NULL),
    (6, 4,  'PIE',     1200, 15.0, NULL),
    (8, 5,  'PIE',     1700, 21.0, NULL),
    (5, 8,  'PIE',     1700, 21.0, NULL),
    -- Línea MAÑONGO (1): Centro <-> Hospital <-> LUZ
    (1, 8,  'AUTOBUS', 6900, 14.0, 1),
    (8, 1,  'AUTOBUS', 6900, 14.0, 1),
    (8, 5,  'AUTOBUS', 1700,  4.0, 1),
    (5, 8,  'AUTOBUS', 1700,  4.0, 1),
    -- Línea LA COROMOTO (2): LUZ <-> Terminal <-> Sambil
    (5, 6,  'AUTOBUS', 4200,  9.0, 2),
    (6, 5,  'AUTOBUS', 4200,  9.0, 2),
    (6, 4,  'AUTOBUS', 1200,  3.0, 2),
    (4, 6,  'AUTOBUS', 1200,  3.0, 2),
    -- Línea CHINITA (3): Sambil <-> Aeropuerto
    (4, 9,  'AUTOBUS', 12000, 25.0, 3),
    (9, 4,  'AUTOBUS', 12000, 25.0, 3),
    -- Línea SABANETA (4): Terminal <-> Aeropuerto
    (6, 9,  'AUTOBUS', 13000, 28.0, 4),
    (9, 6,  'AUTOBUS', 13000, 28.0, 4)
) AS v(origen, destino, modo, dist, tiempo, linea)
JOIN nodos o ON o.id = v.origen
JOIN nodos d ON d.id = v.destino;

SELECT setval('tramos_id_seq', (SELECT MAX(id) FROM tramos));

-- Parada flexible de ejemplo (reportada por un usuario del público)
INSERT INTO nodos_flexibles (nombre, geom, reportado_por) VALUES
    ('Parada a la voz (Zona Industrial - El Milagro)',
     ST_SetSRID(ST_MakePoint(-71.6120, 10.6225), 4326),
     'demo');

COMMIT;

-- -----------------------------------------------------------------------------
-- Verificación rápida esperada tras correr esta migración:
--   GET /nodo-cercano?lat=10.6410&lon=-71.6065
--     -> debe devolver el nodo 1 (Plaza Bolívar Centro) como el más cercano.
--   POST /calcular-ruta {"origen_id": 1, "destino_id": 6}  (Centro -> Terminal)
--     -> la ruta más rápida mezcla bus MAÑONGO + LA COROMOTO con un transbordo
--        en el Hospital o LUZ; la respuesta incluye tramos_ruta (coordenadas
--        para dibujar el trayecto en el mapa) y tarifa_total_bolivares.
-- -----------------------------------------------------------------------------