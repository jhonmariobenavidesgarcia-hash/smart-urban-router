-- La bitácora debe apuntar a la tabla canónica `usuarios`; si seguía
-- referenciando a `cuentas_web`, los ingresos de cuentas nuevas fallaban
-- silenciosamente por violación de FK.

ALTER TABLE inicio_sesion
    DROP CONSTRAINT IF EXISTS inicio_sesion_cuenta_id_fkey;

ALTER TABLE inicio_sesion
    ADD CONSTRAINT inicio_sesion_cuenta_id_fkey
    FOREIGN KEY (cuenta_id) REFERENCES usuarios(id) ON DELETE CASCADE;
