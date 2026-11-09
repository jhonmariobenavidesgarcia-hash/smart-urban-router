-- =============================================================================
-- database/sql/009_corregir_paradas_lago.sql
--
-- Corrección geográfica de las paradas del seed que caían dentro del polígono
-- del Lago de Maracaibo (relación OSM 5872303).
--
-- Nodos corregidos:
--   5-8    Paseo Ciencias  -> Parque Paseo Ciencias (casco central),
--                             OSM way 389178097, centro 10.6419, -71.6091.
--   9-12   Vereda del Lago -> Parque Vereda del Lago (1ª Etapa),
--                             OSM way 255831910, centro 10.6556, -71.5939.
--   14-15  Mercado Las Pulgas -> esquinas desplazadas al oeste de la costa.
--   18-19  Zona Industrial (El Milagro) -> esquinas al oeste de la costa.
--
-- Además reubica la parada flexible "frente a la bodega", que también estaba
-- sobre el agua, y recalcula geometría, distancia y tiempo de todos los tramos
-- que tocan esos nodos. Por último reaplica el riesgo peatonal de las zonas de
-- precaución, porque al mover las paradas algunos tramos dejan de cruzarlas.
--
-- Es idempotente: puede ejecutarse varias veces sin efectos acumulativos.
-- =============================================================================

BEGIN;

-- 1) Nodos reubicados sobre tierra firme.
--    ST_MakePoint(lon, lat).
UPDATE nodos SET geom = ST_SetSRID(ST_MakePoint(-71.6091, 10.6419), 4326) WHERE id = 5;
UPDATE nodos SET geom = ST_SetSRID(ST_MakePoint(-71.6071, 10.6449), 4326) WHERE id = 6;
UPDATE nodos SET geom = ST_SetSRID(ST_MakePoint(-71.6059, 10.6394), 4326) WHERE id = 7;
UPDATE nodos SET geom = ST_SetSRID(ST_MakePoint(-71.6125, 10.6437), 4326) WHERE id = 8;

UPDATE nodos SET geom = ST_SetSRID(ST_MakePoint(-71.5939, 10.6556), 4326) WHERE id = 9;
UPDATE nodos SET geom = ST_SetSRID(ST_MakePoint(-71.5919, 10.6571), 4326) WHERE id = 10;
UPDATE nodos SET geom = ST_SetSRID(ST_MakePoint(-71.5924, 10.6536), 4326) WHERE id = 11;
UPDATE nodos SET geom = ST_SetSRID(ST_MakePoint(-71.5959, 10.6541), 4326) WHERE id = 12;

UPDATE nodos SET geom = ST_SetSRID(ST_MakePoint(-71.6175, 10.6282), 4326) WHERE id = 14;
UPDATE nodos SET geom = ST_SetSRID(ST_MakePoint(-71.6163, 10.6227), 4326) WHERE id = 15;

UPDATE nodos SET geom = ST_SetSRID(ST_MakePoint(-71.6154, 10.6284), 4326) WHERE id = 18;
UPDATE nodos SET geom = ST_SetSRID(ST_MakePoint(-71.6142, 10.6229), 4326) WHERE id = 19;

-- 2) Tramos que tocan los nodos movidos: nueva geometría, distancia y tiempo.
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
  AND (
      t.origen_id IN (5, 6, 7, 8, 9, 10, 11, 12, 14, 15, 18, 19)
      OR t.destino_id IN (5, 6, 7, 8, 9, 10, 11, 12, 14, 15, 18, 19)
  );

-- 3) Riesgo peatonal: se recalcula desde cero para los tramos afectados y se
--    vuelve a aplicar la intersección con las zonas de precaución.
UPDATE tramos t
SET nivel_riesgo_peatonal = 1,
    pavimentado = TRUE
WHERE t.origen_id IN (5, 6, 7, 8, 9, 10, 11, 12, 14, 15, 18, 19)
   OR t.destino_id IN (5, 6, 7, 8, 9, 10, 11, 12, 14, 15, 18, 19);

UPDATE tramos t
SET nivel_riesgo_peatonal = GREATEST(t.nivel_riesgo_peatonal, z.nivel_peligro),
    pavimentado = CASE WHEN z.tipo_riesgo = 'CALLE_SIN_PAVIMENTO' THEN FALSE ELSE t.pavimentado END
FROM zonas_precaucion z
WHERE (t.origen_id IN (5, 6, 7, 8, 9, 10, 11, 12, 14, 15, 18, 19)
       OR t.destino_id IN (5, 6, 7, 8, 9, 10, 11, 12, 14, 15, 18, 19))
  AND ST_Intersects(t.geom, z.geom);

-- 4) Parada "a la voz" de demostración que también caía en el lago.
UPDATE nodos_flexibles
SET geom = ST_SetSRID(ST_MakePoint(-71.6170, 10.6380), 4326)
WHERE nombre LIKE 'Parada a la voz (frente a la bodega)%';

COMMIT;

-- -----------------------------------------------------------------------------
-- Verificación esperada tras aplicar:
--   SELECT id, nombre, ST_Y(geom), ST_X(geom) FROM nodos WHERE id IN (5,6,7,8,9,10,11,12,14,15,18,19);
--     -> todas al oeste de la línea de costa del lago.
--   SELECT id, ST_AsText(geom) FROM tramos WHERE id IN (13,17,19,107,109,165,167,171);
--     -> geometría recalculada con los nodos nuevos.
--   SELECT nombre, ST_Y(geom), ST_X(geom) FROM nodos_flexibles
--     WHERE nombre LIKE 'Parada a la voz (frente a la bodega)%';
--     -> 10.6380, -71.6170.
-- -----------------------------------------------------------------------------
