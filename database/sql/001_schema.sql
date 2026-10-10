-- =============================================================================
-- database/sql/001_schema.sql
--
-- Responsabilidad ÚNICA: definir el esquema físico (DDL) — extensión PostGIS,
-- tablas, llaves foráneas e índices. No contiene datos de ejemplo (eso vive
-- en 002_seed_ejemplo.sql) ni lógica de aplicación.
--
-- Uso:
--   psql "$DATABASE_URL" -f database/sql/001_schema.sql
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Extensión espacial
-- -----------------------------------------------------------------------------
CREATE EXTENSION IF NOT EXISTS postgis;

-- -----------------------------------------------------------------------------
-- Tabla: nodos
-- Puntos del grafo urbano (paradas de autobús, esquinas, etc.)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS nodos (
    id      SERIAL PRIMARY KEY,
    nombre  VARCHAR(255) NOT NULL,
    tipo    VARCHAR(50)  NOT NULL
            CHECK (tipo IN ('PARADA_AUTOBUS', 'ESQUINA', 'ESTACION_METRO', 'PUNTO_INTERES')),
    geom    GEOMETRY(Point, 4326) NOT NULL
);

-- Índice espacial GiST: acelera ST_DWithin, el operador KNN "<->" y ST_Distance
-- (usado por database/geo_queries.py::nodo_mas_cercano)
CREATE INDEX IF NOT EXISTS idx_nodos_geom ON nodos USING GIST (geom);

-- -----------------------------------------------------------------------------
-- Tabla: tramos
-- Aristas dirigidas del grafo (conexión origen -> destino)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS tramos (
    id                SERIAL PRIMARY KEY,
    origen_id         INTEGER NOT NULL REFERENCES nodos(id) ON DELETE CASCADE,
    destino_id        INTEGER NOT NULL REFERENCES nodos(id) ON DELETE CASCADE,
    modo              VARCHAR(20) NOT NULL CHECK (modo IN ('PIE', 'AUTOBUS')),
    distancia_metros  DOUBLE PRECISION NOT NULL CHECK (distancia_metros >= 0),
    tiempo_base_min   DOUBLE PRECISION NOT NULL CHECK (tiempo_base_min >= 0),
    peso_dinamico     DOUBLE PRECISION NOT NULL DEFAULT 1.0 CHECK (peso_dinamico > 0),
    geom              GEOMETRY(LineString, 4326) NOT NULL,

    CONSTRAINT chk_tramos_origen_destino_distintos CHECK (origen_id <> destino_id)
);

-- Acelera database/connection.py::cargar_grafo_desde_bd() (SELECT completo)
-- y cualquier búsqueda de aristas salientes de un nodo específico.
CREATE INDEX IF NOT EXISTS idx_tramos_origen_id ON tramos (origen_id);
CREATE INDEX IF NOT EXISTS idx_tramos_destino_id ON tramos (destino_id);
CREATE INDEX IF NOT EXISTS idx_tramos_geom ON tramos USING GIST (geom);

-- -----------------------------------------------------------------------------
-- Tabla: reportes_trafico
-- Historial de condiciones (congestión/clima) reportadas sobre un tramo
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS reportes_trafico (
    id                 SERIAL PRIMARY KEY,
    tramo_id           INTEGER NOT NULL REFERENCES tramos(id) ON DELETE CASCADE,
    fecha_hora         TIMESTAMPTZ NOT NULL DEFAULT now(),
    nivel_congestion   DOUBLE PRECISION NOT NULL CHECK (nivel_congestion BETWEEN 0.0 AND 1.0),
    clima              VARCHAR(50) NOT NULL,
    factor_velocidad   DOUBLE PRECISION NOT NULL DEFAULT 1.0 CHECK (factor_velocidad > 0)
);

-- Acelera consultas de historial reciente por tramo (dashboards, auditoría)
CREATE INDEX IF NOT EXISTS idx_reportes_trafico_tramo_fecha
    ON reportes_trafico (tramo_id, fecha_hora DESC);

-- -----------------------------------------------------------------------------
-- Tabla: historial_consultas
-- Auditoría de cada consulta de ruta hecha por un usuario de Telegram
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS historial_consultas (
    id                     SERIAL PRIMARY KEY,
    usuario_telegram_id    BIGINT NOT NULL,
    origen_nodo_id         INTEGER NOT NULL REFERENCES nodos(id),
    destino_nodo_id        INTEGER NOT NULL REFERENCES nodos(id),
    tiempo_respuesta_ms    DOUBLE PRECISION NOT NULL CHECK (tiempo_respuesta_ms >= 0),
    creado_en              TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Acelera "¿cuáles fueron las últimas consultas de este usuario?" (bot, capa 5)
CREATE INDEX IF NOT EXISTS idx_historial_usuario_fecha
    ON historial_consultas (usuario_telegram_id, creado_en DESC);
