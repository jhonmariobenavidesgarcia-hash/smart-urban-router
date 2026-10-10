-- ============================================================================
-- 007_renombrar_usuario.sql
--
-- La capa de chat pasó de Telegram a un asistente web. Para desacoplar la
-- persistencia del proveedor, se renombran las columnas que aún llevaban el
-- nombre del canal ("telegram").
--
-- Idempotente: si la columna ya fue renombrada, no hace nada.
-- ============================================================================

DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'historial_consultas'
          AND column_name = 'usuario_telegram_id'
    ) THEN
        ALTER TABLE historial_consultas
            RENAME COLUMN usuario_telegram_id TO usuario_id;
    END IF;

    IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'usuarios_sociales'
          AND column_name = 'telegram_id'
    ) THEN
        ALTER TABLE usuarios_sociales
            RENAME COLUMN telegram_id TO usuario_id;
    END IF;

    IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'solicitudes_parada'
          AND column_name = 'usuario_telegram_id'
    ) THEN
        ALTER TABLE solicitudes_parada
            RENAME COLUMN usuario_telegram_id TO usuario_id;
    END IF;
END $$;
