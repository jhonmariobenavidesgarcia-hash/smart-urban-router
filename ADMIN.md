# Panel interno de auditoría

Acceso: `https://trazograph.vercel.app/admin.html` (o `admin.html` en el host local).
La página lleva `noindex,nofollow` para que no la indexen los buscadores.

La app tiene una casilla única en la barra superior («Invitado · solo consultas» /
«Administrador · panel interno») para alternar la vista de demostración del proyecto.
Elegir «Administrador» muestra al instante la barra y los accesos admin; el panel
queda a un clic del botón «Panel de auditoría». **No cambia permisos**: los datos
siguen exigiendo el token de la cuenta administradora. Al entrar con esa cuenta, la
casilla se pone sola en «Administrador»; al cerrar su sesión vuelve a «Invitado».

Vista detallada: `https://trazograph.vercel.app/auditoria.html`. Se abre en una
pestaña nueva con un clic desde «Auditoría detallada» del panel o desde la barra/menú
de la app (visibles al elegir «Administrador» en la casilla). Incluye pestañas de
eventos, ingresos y cuentas, búsqueda, filtros, paginación y el JSON completo de
cada fila. No devuelve contraseñas, palabras de activación ni huellas de token.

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
| `GET` | `/cuentas/admin/auditoria/detalle` | `Authorization: Bearer <token>` + rol | Volcado completo de cuentas, eventos e ingresos para la vista detallada. |

## Tablas

- `usuarios.rol` (migración `014_roles_admin.sql`, default `usuario`).
- `auditoria_app`: eventos `ingreso`, `salida`, `ruta`, con detalle JSON, IP y fecha.
- `inicio_sesion` sigue siendo la fuente de entradas y de los motivos de fallo.

Si se abre el panel desde la barra o el menú de la app, se reutiliza la sesión de
esa misma pestaña; el backend vuelve a verificar el rol antes de entregar los datos.
