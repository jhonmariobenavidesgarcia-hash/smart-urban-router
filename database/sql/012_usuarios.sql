-- ============================================================================
-- 012_usuarios.sql
--
-- Tabla canónica `usuarios` del backend. Sustituye a `cuentas_web` como fuente
-- de verdad para registro, ingreso y edición de perfil. La tabla antigua se
-- conserva intacta como respaldo (y para las FK de inicio_sesion).
--
-- `nombre_completo_norm` permite buscar al iniciar sesión con mayúsculas,
-- tildes, espacios extra, apellidos añadidos o cambios de nombre en Mi cuenta.
-- ============================================================================

CREATE TABLE IF NOT EXISTS usuarios (
    id                    BIGSERIAL PRIMARY KEY,
    usuario               VARCHAR(120) NOT NULL UNIQUE,
    nombres               VARCHAR(120) NOT NULL,
    apellidos             VARCHAR(120) NOT NULL,
    nombre_completo_norm  VARCHAR(240) NOT NULL,
    cedula                VARCHAR(20) UNIQUE,
    tipo_telefono         VARCHAR(20) NOT NULL DEFAULT 've',
    telefono              VARCHAR(20),
    correo                VARCHAR(160) NOT NULL,
    password_hash         TEXT NOT NULL,
    palabra_activacion    TEXT,
    cedula_foto           TEXT,
    cedula_foto_nombre    VARCHAR(255),
    pase                  JSONB NOT NULL DEFAULT '{}'::jsonb,
    sesion_token_hash     TEXT,
    creado_en             TIMESTAMPTZ NOT NULL DEFAULT now(),
    actualizado_en        TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_usuarios_nombre_norm
    ON usuarios (nombre_completo_norm);

CREATE INDEX IF NOT EXISTS ix_usuarios_correo
    ON usuarios (lower(correo));

-- Copia de las cuentas ya existentes, sin sobrescribir nada.
INSERT INTO usuarios (
    id, usuario, nombres, apellidos, nombre_completo_norm, cedula,
    tipo_telefono, telefono, correo, password_hash, palabra_activacion,
    cedula_foto, cedula_foto_nombre, pase, sesion_token_hash,
    creado_en, actualizado_en
)
SELECT
    id, usuario, nombres, apellidos,
    regexp_replace(
        translate(lower(nombres || ' ' || apellidos),
                  'áéíóúüñÁÉÍÓÚÜÑ', 'aeiouunaeiouun'),
        '\s+', ' ', 'g'
    ),
    cedula, tipo_telefono, telefono, correo, contrasena_hash, palabra_hash,
    cedula_foto, cedula_foto_nombre, pase, sesion_token_hash,
    creado_en, actualizado_en
FROM cuentas_web
ON CONFLICT (id) DO NOTHING;

-- La copia insertó IDs explícitos: hay que alinear la secuencia con ellos.
SELECT setval(
    pg_get_serial_sequence('usuarios', 'id'),
    GREATEST(COALESCE((SELECT MAX(id) FROM usuarios), 1), 1)
);
