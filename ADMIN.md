# Panel interno de auditoría

Acceso: `https://trazograph.vercel.app/admin.html` (o `admin.html` en el host local).
La página lleva `noindex,nofollow` y no aparece en el menú de los usuarios.

## Cuenta administradora

- La cuenta se crea fuera del repositorio con `rol = 'administrador'` en la tabla
  `usuarios`. Las credenciales se entregan por canal privado: **nunca** se versionan.
- El registro público (`POST /cuentas/registro`) siempre crea `rol = 'usuario'`;
  no existe campo `rol` en su contrato, así que nadie puede autoasignarse el rol.
- `POST /cuentas/login` acepta un campo `rol` opcional. El panel lo envía como
  `"administrador"`; si no coincide con el rol real, la API responde 401 con el
  mismo mensaje que una contraseña incorrecta y registra `rol_incorrecto`.
- Los accesos de demostración (`demo` / invitado) no tienen rol administrativo.

## Endpoints nuevos

| Método | Ruta | Protección | Uso |
| --- | --- | --- | --- |
| `POST` | `/cuentas/salida` | token en el cuerpo | Registra la salida en `auditoria_app` y revoca la huella del token. |
| `GET` | `/cuentas/admin/auditoria` | `Authorization: Bearer <token>` + rol | Devuelve entradas, salidas, uso, fallos y actividad reciente. |

## Tablas

- `usuarios.rol` (migración `014_roles_admin.sql`, default `usuario`).
- `auditoria_app`: eventos `ingreso`, `salida`, `ruta`, con detalle JSON, IP y fecha.
- `inicio_sesion` sigue siendo la fuente de entradas y de los motivos de fallo.

Si se abre el panel desde el menú de la app, se reutiliza la sesión de esa misma
pestaña; el backend vuelve a verificar el rol antes de entregar los datos.
