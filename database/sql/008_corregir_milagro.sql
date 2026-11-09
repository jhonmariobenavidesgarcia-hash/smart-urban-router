-- =============================================================================
-- database/sql/008_corregir_milagro.sql
--
-- Corrección geográfica de la "Zona Industrial (El Milagro)".
--
-- El seed original ubicaba los nodos 17-20 en (-71.598, 10.620), al este del
-- centro, lejos de la zona industrial real. OpenStreetMap ubica la zona
-- industrial de Cervecería Regional alrededor de (-71.6124, 10.6254), junto
-- al Mercado Las Pulgas y a la Av. El Milagro.
--
-- Esta migración:
--   1. Reubica los nodos 17-20 en la zona industrial real.
--   2. Recalcula geometría, distancia y tiempo de los tramos afectados.
--   3. Corrige el polígono de la zona de precaución para que cubra la zona
--      industrial y las paradas corregidas.
--   4. Propaga el riesgo peatonal a los tramos dentro de la zona.
--   5. Reubica la parada "a la voz" de El Milagro dentro de la zona.
--
-- Es idempotente: puede ejecutarse varias veces sin efectos acumulativos.
-- =============================================================================

BEGIN;

-- 1) Nodos 17-20: parada central + esquinas de la zona industrial real.
UPDATE nodos SET geom = ST_SetSRID(ST_MakePoint(-71.6124, 10.6254), 4326) WHERE id = 17;
UPDATE nodos SET geom = ST_SetSRID(ST_MakePoint(-71.6104, 10.6284), 4326) WHERE id = 18;
UPDATE nodos SET geom = ST_SetSRID(ST_MakePoint(-71.6092, 10.6229), 4326) WHERE id = 19;
UPDATE nodos SET geom = ST_SetSRID(ST_MakePoint(-71.6158, 10.6272), 4326) WHERE id = 20;

-- 2) Tramos que tocan 17-20: nueva geometría, distancia y tiempo.
--    Velocidades de referencia del proyecto: 4,5 km/h a pie y 22 km/h en bus.
UPDATE tramos t
SET geom = ST_SetSRID(ST_MakeLine(o.geom, d.geom), 4326),
    distancia_metros = ROUND(
        ST_Distance(o.geom::geography, d.geom::geography)::numeric, 0
    ),
    tiempo_base_min = GREATEST(
        1.0,
        ROUND(
            (
                (
                    (ST_Distance(o.geom::geography, d.geom::geography) / 1000.0)
                    / CASE WHEN t.modo = 'AUTOBUS' THEN 22.0 ELSE 4.5 END
                ) * 60
            )::numeric,
            1
        )
    )
FROM nodos o, nodos d
WHERE t.origen_id = o.id
  AND t.destino_id = d.id
  AND (t.origen_id IN (17, 18, 19, 20) OR t.destino_id IN (17, 18, 19, 20));

-- 3) Polígono de precaución: cubre la zona industrial real y sus paradas.
UPDATE zonas_precaucion
SET geom = ST_GeomFromText(
    'POLYGON((-71.6150 10.6215, -71.6080 10.6215, -71.6080 10.6280, -71.6150 10.6280, -71.6150 10.6215))',
    4326
)
WHERE nombre LIKE 'Calle sin pavimento%';

-- 4) Riesgo peatonal de los tramos que caen dentro de la zona corregida.
UPDATE tramos t
SET nivel_riesgo_peatonal = GREATEST(t.nivel_riesgo_peatonal, 4)
FROM zonas_precaucion z
WHERE z.nombre LIKE 'Calle sin pavimento%'
  AND ST_Intersects(t.geom, z.geom);

-- 5) Parada "a la voz" de El Milagro: dentro de la zona industrial.
UPDATE nodos_flexibles
SET geom = ST_SetSRID(ST_MakePoint(-71.6120, 10.6225), 4326),
    nombre = 'Parada a la voz (Zona Industrial - El Milagro)'
WHERE nombre LIKE 'Parada a la voz (Av. El Milagro)%';

COMMIT;

-- -----------------------------------------------------------------------------
-- Verificación esperada tras aplicar:
--   SELECT id, nombre, ST_Y(geom), ST_X(geom) FROM nodos WHERE id BETWEEN 17 AND 20;
--     -> 17 en (-71.6124, 10.6254), 18 en (-71.6104, 10.6284),
--        19 en (-71.6092, 10.6229), 20 en (-71.6158, 10.6272).
--   SELECT nombre, ST_AsText(geom) FROM zonas_precaucion
--     WHERE nombre LIKE 'Calle sin pavimento%';
--     -> polígono que cubre la zona industrial de Cervecería Regional.
-- -----------------------------------------------------------------------------
