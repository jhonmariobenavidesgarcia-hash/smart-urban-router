-- ============================================================================
-- 011_inicio_sesion.sql
--
-- Bitácora de ingresos a las cuentas de la interfaz web.
-- Cada intento de POST /cuentas/login deja una fila con quién intentó entrar,
-- cuándo, desde qué IP y si tuvo éxito. Los intentos fallidos también se
-- guardan (cuenta_id nula cuando el usuario no existe).
--
-- La contraseña NUNCA se escribe aquí: solo el usuario normalizado y el motivo
-- del fallo. Las filas se borran automáticamente si se elimina la cuenta.
-- ============================================================================

CREATE TABLE IF NOT EXISTS inicio_sesion (
    id          BIGSERIAL PRIMARY KEY,
    cuenta_id   BIGINT REFERENCES cuentas_web(id) ON DELETE CASCADE,
    usuario     VARCHAR(120) NOT NULL,
    momento     TIMESTAMPTZ NOT NULL DEFAULT now(),
    ip          VARCHAR(64),
    exito       BOOLEAN NOT NULL,
    motivo      VARCHAR(40)
);

CREATE INDEX IF NOT EXISTS ix_inicio_sesion_momento
    ON inicio_sesion (momento DESC);

CREATE INDEX IF NOT EXISTS ix_inicio_sesion_usuario
    ON inicio_sesion (usuario, momento DESC);
