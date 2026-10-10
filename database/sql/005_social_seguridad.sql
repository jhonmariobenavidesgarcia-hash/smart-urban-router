-- =============================================================================
-- database/sql/005_social_seguridad.sql
--
-- Responsabilidad ÚNICA: añadir la capa social/participativa y el modelo de
-- seguridad vial:
--   - zonas_precaucion     : polígonos de cuidado (riesgo) con nivel 1..5
--   - reportes_comunitarios: alertas ciudadanas geolocalizadas con caducidad
--   - usuarios_sociales    : reputación (reporteros confiables)
--   - tramos.nivel_riesgo_peatonal / pavimentado
--
-- Idempotente: puede reaplicarse sin romper datos existentes.
-- Uso:
--   psql "$DATABASE_URL" -f database/sql/005_social_seguridad.sql
-- =============================================================================

BEGIN;

-- -----------------------------------------------------------------------------
-- Atributos de seguridad en tramos
-- -----------------------------------------------------------------------------
ALTER TABLE tramos
    ADD COLUMN IF NOT EXISTS nivel_riesgo_peatonal INTEGER NOT NULL DEFAULT 1,
    ADD COLUMN IF NOT EXISTS pavimentado BOOLEAN NOT NULL DEFAULT TRUE;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'chk_tramos_nivel_riesgo'
    ) THEN
        ALTER TABLE tramos
            ADD CONSTRAINT chk_tramos_nivel_riesgo
            CHECK (nivel_riesgo_peatonal BETWEEN 1 AND 5);
    END IF;
END $$;

-- -----------------------------------------------------------------------------
-- Tabla: zonas_precaucion  (polígonos de cuidado)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS zonas_precaucion (
    id             SERIAL PRIMARY KEY,
    nombre         VARCHAR(255) NOT NULL,
    tipo_riesgo    VARCHAR(40)  NOT NULL
                   CHECK (tipo_riesgo IN (
                       'ZONA_AISLADA', 'CALLE_SIN_PAVIMENTO',
                       'ILUMINACION_NULA', 'ZONA_ROJA'
                   )),
    nivel_peligro  INTEGER NOT NULL DEFAULT 1
                   CHECK (nivel_peligro BETWEEN 1 AND 5),
    geom           GEOMETRY(Polygon, 4326) NOT NULL,
    creado_en      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_zonas_precaucion_geom
    ON zonas_precaucion USING GIST (geom);

-- -----------------------------------------------------------------------------
-- Tabla: reportes_comunitarios  (alertas ciudadanas con caducidad)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS reportes_comunitarios (
    id                   SERIAL PRIMARY KEY,
    usuario_id           BIGINT,
    tipo_alerta          VARCHAR(30) NOT NULL
                         CHECK (tipo_alerta IN (
                             'PALO_DE_AGUA', 'INUNDACION_C1', 'TRANCA',
                             'PARADA_SATURADA', 'UNIDAD_EN_CAMINO', 'RIESGO'
                         )),
    geom                 GEOMETRY(Point, 4326) NOT NULL,
    descripcion          VARCHAR(280),
    confiabilidad_score  DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    votos_positivos      INTEGER NOT NULL DEFAULT 0,
    votos_negativos      INTEGER NOT NULL DEFAULT 0,
    tiempo_vida_min      INTEGER NOT NULL DEFAULT 45 CHECK (tiempo_vida_min > 0),
    creado_en            TIMESTAMPTZ NOT NULL DEFAULT now(),
    expira_en            TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_reportes_com_geom
    ON reportes_comunitarios USING GIST (geom);
CREATE INDEX IF NOT EXISTS idx_reportes_com_expira
    ON reportes_comunitarios (expira_en DESC);

-- -----------------------------------------------------------------------------
-- Tabla: usuarios_sociales  (reputación comunitaria)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS usuarios_sociales (
    id                    SERIAL PRIMARY KEY,
    telegram_id           BIGINT UNIQUE,
    alias                 VARCHAR(80),
    reportes_confirmados  INTEGER NOT NULL DEFAULT 0,
    reportes_totales      INTEGER NOT NULL DEFAULT 0,
    reputacion            DOUBLE PRECISION NOT NULL DEFAULT 0.0,
    creado_en             TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- -----------------------------------------------------------------------------
-- Seed de ZONAS DE PRECAUCIÓN (DEMOSTRACIÓN, coordenadas aproximadas).
-- NO son un levantamiento real; sirven para probar la preferencia de seguridad.
-- -----------------------------------------------------------------------------
INSERT INTO zonas_precaucion (nombre, tipo_riesgo, nivel_peligro, geom)
SELECT * FROM (VALUES
    ('Sector La Cañada - tramo oscuro/aislado', 'ILUMINACION_NULA', 5,
     ST_GeomFromText('POLYGON((-71.6420 10.6020, -71.6180 10.6020, -71.6180 10.6180, -71.6420 10.6180, -71.6420 10.6020))', 4326)),
    ('Calle sin pavimento - Zona Industrial (El Milagro)', 'CALLE_SIN_PAVIMENTO', 4,
     ST_GeomFromText('POLYGON((-71.6060 10.6120, -71.5900 10.6120, -71.5900 10.6280, -71.6060 10.6280, -71.6060 10.6120))', 4326)),
    ('Zona roja nocturna - Bella Vista', 'ZONA_ROJA', 5,
     ST_GeomFromText('POLYGON((-71.6820 10.6560, -71.6640 10.6560, -71.6640 10.6740, -71.6820 10.6740, -71.6820 10.6560))', 4326)),
    ('Sector aislado - vía San Francisco', 'ZONA_AISLADA', 3,
     ST_GeomFromText('POLYGON((-71.6680 10.5620, -71.6520 10.5620, -71.6520 10.5780, -71.6680 10.5780, -71.6680 10.5620))', 4326))
) AS v(nombre, tipo_riesgo, nivel_peligro, geom)
WHERE NOT EXISTS (SELECT 1 FROM zonas_precaucion);

-- Marcar riesgo peatonal en los tramos que caen dentro de zonas de precaución.
UPDATE tramos t
SET nivel_riesgo_peatonal = GREATEST(t.nivel_riesgo_peatonal, z.nivel_peligro),
    pavimentado = CASE WHEN z.tipo_riesgo = 'CALLE_SIN_PAVIMENTO' THEN FALSE ELSE t.pavimentado END
FROM zonas_precaucion z
WHERE ST_Intersects(t.geom, z.geom);

COMMIT;
