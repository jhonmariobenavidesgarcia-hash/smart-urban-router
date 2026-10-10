-- ============================================================================
-- 006_solicitudes_parada.sql
--
-- Capa participativa "TrazoGraph": peticiones ciudadanas de paradas o líneas de
-- bus. A diferencia de `nodos_flexibles` (que son paradas YA existentes y
-- útiles para rutear), una solicitud es un pedido que queda pendiente de
-- revisión por la comunidad/administrador.
-- ============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS solicitudes_parada (
    id                   BIGSERIAL PRIMARY KEY,
    texto                TEXT NOT NULL,
    linea_deseada        VARCHAR(120),
    referencia           VARCHAR(160),
    geom                 geometry(POINT, 4326),
    radio_metros         DOUBLE PRECISION NOT NULL DEFAULT 400.0,
    estado               VARCHAR(20) NOT NULL DEFAULT 'PENDIENTE',
    usuario_telegram_id  BIGINT,
    alias                VARCHAR(80),
    apoyos               INTEGER NOT NULL DEFAULT 0,
    creado_en            TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_solicitudes_parada_geom
    ON solicitudes_parada USING GIST (geom);

CREATE INDEX IF NOT EXISTS idx_solicitudes_parada_estado
    ON solicitudes_parada (estado);

CREATE INDEX IF NOT EXISTS idx_solicitudes_parada_creado
    ON solicitudes_parada (creado_en DESC);

COMMIT;
