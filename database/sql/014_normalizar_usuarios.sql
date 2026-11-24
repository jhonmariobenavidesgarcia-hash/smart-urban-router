-- ============================================================================
-- 014_normalizar_usuarios.sql
--
-- Normalización (1FN / 2FN / 3FN) del modelo de cuentas:
--   * 1FN: una fila por cuenta; sin grupos repetidos ni columnas multivaluadas.
--   * 2FN: todos los atributos de la cuenta dependen de `usuarios.id`.
--   * 3FN: reputación y bitácora NO se guardan dentro de `usuarios`; se
--         relacionan por clave foránea (`usuario_id` / `cuenta_id`).
--
-- Resultado: `usuarios` es la ÚNICA tabla de datos de cuenta. `cuentas_web`
-- se elimina porque ya no aporta nada y duplicaba la misma información.
-- ============================================================================

-- Claves de la tabla canónica (idempotente; 012 ya las creó).
CREATE UNIQUE INDEX IF NOT EXISTS ux_usuarios_nombre_norm
    ON usuarios (nombre_completo_norm);

CREATE INDEX IF NOT EXISTS ix_usuarios_correo
    ON usuarios (lower(correo));

-- -----------------------------------------------------------------------------
-- reputación comunitaria -> depende de la cuenta, no de un alias suelto
-- -----------------------------------------------------------------------------
ALTER TABLE usuarios_sociales
    ADD COLUMN IF NOT EXISTS usuario_id BIGINT,
    ADD COLUMN IF NOT EXISTS actualizado_en TIMESTAMPTZ NOT NULL DEFAULT now();

-- Enlace de registros históricos: solo si el alias coincide con un usuario.
UPDATE usuarios_sociales us
   SET usuario_id = u.id
  FROM usuarios u
 WHERE us.usuario_id IS NULL
   AND lower(COALESCE(us.alias, '')) = lower(u.usuario)
   AND NOT EXISTS (
       SELECT 1 FROM usuarios_sociales otro
        WHERE otro.usuario_id = u.id
   );

-- NULL = perfil anónimo (el asistente web permite reporteros sin cuenta).
-- La FK de abajo garantiza que todo valor no nulo apunte a una cuenta real.
ALTER TABLE usuarios_sociales ALTER COLUMN usuario_id DROP NOT NULL;

-- En algunas instalaciones el índice único se llamaba "telegram_id_key" pero
-- ya apuntaba a usuario_id. Se quita para no duplicar la misma restricción.
ALTER TABLE usuarios_sociales
    DROP CONSTRAINT IF EXISTS usuarios_sociales_telegram_id_key;

CREATE UNIQUE INDEX IF NOT EXISTS ux_usuarios_sociales_usuario_id
    ON usuarios_sociales (usuario_id);

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
         WHERE conname = 'usuarios_sociales_usuario_id_fkey'
    ) THEN
        ALTER TABLE usuarios_sociales
            ADD CONSTRAINT usuarios_sociales_usuario_id_fkey
            FOREIGN KEY (usuario_id) REFERENCES usuarios(id) ON DELETE CASCADE;
    END IF;
END
$$;

-- -----------------------------------------------------------------------------
-- bitácora de ingresos -> depende de la cuenta, no se repite en `usuarios`
-- -----------------------------------------------------------------------------
ALTER TABLE inicio_sesion
    DROP CONSTRAINT IF EXISTS inicio_sesion_cuenta_id_fkey;

ALTER TABLE inicio_sesion
    ADD CONSTRAINT inicio_sesion_cuenta_id_fkey
    FOREIGN KEY (cuenta_id) REFERENCES usuarios(id) ON DELETE CASCADE;

CREATE INDEX IF NOT EXISTS ix_inicio_sesion_momento
    ON inicio_sesion (momento DESC);

CREATE INDEX IF NOT EXISTS ix_inicio_sesion_usuario
    ON inicio_sesion (usuario, momento DESC);

-- -----------------------------------------------------------------------------
-- tabla duplicada: se elimina SOLO después de asegurar la canónica
-- -----------------------------------------------------------------------------
DROP TABLE IF EXISTS cuentas_web;
