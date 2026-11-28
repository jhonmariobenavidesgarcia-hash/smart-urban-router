-- 015_nombres_mayusculas.sql
-- Normaliza los nombres y apellidos ya registrados a MAYÚSCULAS.
-- Aditiva: no borra cuentas, contraseñas, pases ni sesiones.
-- `nombre_completo_norm` se mantiene en minúsculas sin tildes: es solo la
-- clave de búsqueda, por lo que el ingreso sigue funcionando igual.

UPDATE usuarios
   SET nombres = upper(nombres),
       apellidos = upper(apellidos),
       actualizado_en = now()
 WHERE nombres IS DISTINCT FROM upper(nombres)
    OR apellidos IS DISTINCT FROM upper(apellidos);

-- `cuentas_web` es la tabla histórica; se alinea para que no queden
-- registros del mismo usuario con distinta capitalización.
UPDATE cuentas_web
   SET nombres = upper(nombres),
       apellidos = upper(apellidos),
       actualizado_en = now()
 WHERE nombres IS DISTINCT FROM upper(nombres)
    OR apellidos IS DISTINCT FROM upper(apellidos);
