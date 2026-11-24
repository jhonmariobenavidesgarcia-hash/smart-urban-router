-- ============================================================================
-- 010_cuentas_web.sql
--
-- Cuentas de la interfaz web (registro, ingreso y edición de perfil).
-- Hasta ahora vivían solo en localStorage; esta tabla las hace persistentes
-- en PostgreSQL para que una cuenta creada en la PC sirva también en el celular.
--
-- La contraseña y la "palabra de seguridad" se guardan como hashes PBKDF2
-- con sal propia por cuenta (ver api/seguridad_cuentas.py). Nunca en claro.
-- El pase (`trazograph_pase`) se guarda como JSON para restaurarlo al entrar
-- desde otro dispositivo.
-- ============================================================================

CREATE TABLE IF NOT EXISTS cuentas_web (
    id                  BIGSERIAL PRIMARY KEY,
    usuario             VARCHAR(120) NOT NULL UNIQUE,
    contrasena_hash     TEXT NOT NULL,
    nombres             VARCHAR(120) NOT NULL,
    apellidos           VARCHAR(120) NOT NULL,
    cedula              VARCHAR(20),
    telefono            VARCHAR(20),
    tipo_telefono       VARCHAR(20) NOT NULL DEFAULT 've',
    correo              VARCHAR(160) NOT NULL,
    palabra_hash        TEXT,
    cedula_foto         TEXT,
    cedula_foto_nombre  VARCHAR(255),
    pase                JSONB NOT NULL DEFAULT '{}'::jsonb,
    sesion_token_hash   TEXT,
    creado_en           TIMESTAMPTZ NOT NULL DEFAULT now(),
    actualizado_en      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS ix_cuentas_web_correo
    ON cuentas_web (lower(correo));
