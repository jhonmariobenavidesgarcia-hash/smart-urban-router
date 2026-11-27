-- 014_roles_admin.sql
-- Separación administrador/usuario y bitácora interna de uso de la app.
-- Aditiva: no borra ni reemplaza cuentas, pases ni sesiones existentes.
-- Las cuentas ya creadas quedan como 'usuario' por el DEFAULT.

ALTER TABLE usuarios
    ADD COLUMN IF NOT EXISTS rol VARCHAR(20) NOT NULL DEFAULT 'usuario';

CREATE INDEX IF NOT EXISTS ix_usuarios_rol ON usuarios (rol);

-- Eventos de la aplicación que no tenían tabla propia (salidas y uso).
-- Los ingresos y sus fallos siguen viviendo en `inicio_sesion`.
CREATE TABLE IF NOT EXISTS auditoria_app (
    id         BIGSERIAL PRIMARY KEY,
    cuenta_id  BIGINT REFERENCES usuarios (id) ON DELETE SET NULL,
    usuario    VARCHAR(120),
    evento     VARCHAR(40) NOT NULL,
    detalle    JSONB NOT NULL DEFAULT '{}'::jsonb,
    ip         VARCHAR(64),
    momento    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ix_auditoria_app_momento ON auditoria_app (momento DESC);
CREATE INDEX IF NOT EXISTS ix_auditoria_app_evento ON auditoria_app (evento);
CREATE INDEX IF NOT EXISTS ix_auditoria_app_cuenta ON auditoria_app (cuenta_id);
