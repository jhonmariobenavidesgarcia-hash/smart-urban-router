# Informe de seguridad informática — TrazoGraph / Smart Urban Router

**Proyecto:** `smart-urban-router` (TrazoGraph)
**Tipo de revisión:** auditoría de seguridad de aplicación web (caja gris), análisis estático + verificación en instancia local
**Fecha:** 26 de octubre de 2026
**Alcance:** API FastAPI (`api/`), capa de persistencia (`database/`), interfaz web (`gui/static/`), configuración (`.env`, CORS, despliegue) y flujo de pago del Pase Libre.
**Autorización:** revisión sobre un proyecto propio, en entorno local. No se probaron servicios de terceros ni se ejecutaron ataques de denegación de servicio.

> **Aviso:** este documento describe debilidades reales del prototipo. Debe tratarse como material interno hasta aplicar las correcciones. No incluye credenciales reales: cualquier valor sensible aparece redactado.
>
> **Actualización de alcance (19 nov 2026):** el sistema desplegado es una
> **demo universitaria con datos simulados**; el backend público es un túnel
> efímero de Cloudflare, no Railway (antes se decía lo contrario). Se han
> corregido tres fallos que hacían que la app mintiera o fuera especialmente
> frágil: límite de caminata de 600 m en la GUI, `/health` con `SELECT 1` y
> fallo rápido del engine, y reversión de pesos expirados + escrituras
> atómicas/idempotentes en la capa social. El resto de hallazgos siguen
> abiertos; ver `README.md` para el alcance completo de la demo.

---

## 1. Resumen ejecutivo

TrazoGraph es un prototipo funcional y bien estructurado, con buenas prácticas puntuales (SQL parametrizado, validación Pydantic de coordenadas, `.env` fuera de Git, escapado de HTML en la GUI). Sin embargo, **la API está diseñada sin autenticación ni autorización** y el **Pase Libre se emite y valida enteramente en el navegador**. Eso convierte dos funciones centrales del producto —la confianza en las rutas y el cobro del pase— en controles evadibles por cualquiera que pueda llamar a la API o abrir las herramientas del desarrollador.

El riesgo más grave no es un robo de datos, sino la **manipulación silenciosa del grafo de rutas**: un tercero puede alterar pesos de tráfico, crear zonas de peligro falsas o inflar la reputación de reportes comunitarios, y con ello desviar a los usuarios hacia trayectos peores o más inseguros. En una aplicación de movilidad urbana, eso es un problema de **seguridad física**, no solo de TI.

### Hallazgos por severidad

| ID | Severidad | Hallazgo | Impacto principal |
|----|-----------|----------|-------------------|
| S-01 | **Crítica** | Endpoints de escritura sin autenticación (grafo, tráfico, zonas, reportes) | Manipulación de rutas, desinformación, DoS |
| S-02 | **Alta** | Pase Libre emitido y validado solo en el cliente | Fraude de pase ilimitado, códigos falsificables |
| S-03 | **Alta** | Credenciales de Supabase en texto plano y con rol *superusuario* | Compromiso total de la base si se filtran |
| S-04 | **Alta** | Identidad auto-declarada (`usuario_id`, `alias`) y votos sin identidad | Suplantación, reputación inflada, reportes falsos “confiables” |
| S-05 | **Media** | CORS `*` en producción y ausencia de *rate limiting* | Abuso automatizado desde cualquier sitio, agotamiento de recursos |
| S-06 | **Media** | Entradas sin cota (`waypoints`, `limite`, `radio_km`, polígonos) | Consumo excesivo de CPU/BD, denegación de servicio |
| S-07 | **Media** | Sin CSP/HSTS y CDN sin SRI | *Supply chain*, XSS amplificado, secuestro de sesión/pase |
| S-08 | **Media** | Historial de consultas y datos sociales sin retención ni borrado | Incumplimiento de privacidad (LOPDP/GDPR-like) |
| S-09 | **Baja** | Dependencias sin *lockfile* ni auditoría continua | Regresiones y vulnerabilidades de terceros |
| S-10 | **Baja** | Documentación interactiva y errores detallados en producción | Huella tecnológica y fuga de detalles internos |

**Prioridad inmediata:** S-01, S-02 y S-03. Las tres se pueden mitigar sin rediseñar la arquitectura: autenticación de escritura, emisión server-side del pase y rotación/privilegios mínimos de la base.

---

## 2. Alcance, método y limitaciones

### 2.1 Activos revisados

| Activo | Ubicación | Por qué importa |
|--------|-----------|-----------------|
| Motor de rutas y grafo en RAM | `core/`, `api/state.py` | Determina por dónde camina y viaja una persona |
| API REST | `api/routers/*.py`, `api/main.py` | Superficie pública de lectura y escritura |
| Base de datos PostGIS | `database/`, Supabase | Integridad del catastro, reportes e historial |
| Pase Libre | `gui/static/index.html` | Cobro y control de acceso al servicio |
| GUI y estáticos | `gui/static/` | XSS, *clickjacking*, cadena de suministro |
| Configuración y despliegue | `.env`, `config/settings.py`, `netlify.toml`, `railway.json` | Secretos, CORS, cabeceras |

### 2.2 Método

1. Revisión estática de routers, esquemas Pydantic, repositorios SQL, configuración y JavaScript.
2. Verificación de contratos contra la instancia local (`http://127.0.0.1:8000`): `/openapi.json`, `/nodos-cercanos`, `/calcular-ruta`, `/nodos`, `/tramos`.
3. Búsqueda de patrones peligrosos: SQL concatenado, `eval`/`exec`, `innerHTML` con datos no escapados, secretos en el repositorio, cabeceras y CORS.
4. Revisión del flujo del Pase Libre y de la identidad de usuario en la capa social.

### 2.3 Lo que **no** se hizo

- No se realizaron pruebas de carga, *fuzzing* masivo ni ataques de denegación de servicio.
- No se auditó la infraestructura de Railway/Supabase (reglas de red, backups, IAM) por falta de acceso.
- No se probó el flujo contra pasarelas de pago reales: **no existen** en el código.
- Los CVSS son **estimaciones** y deben recalibrarse con el modelo de despliegue final.

---

## 3. Hallazgos detallados

### S-01 — Endpoints de escritura sin autenticación (Crítica)

**CVSS v3.1 aproximado:** 9.3 — `AV:N/AC:L/PR:N/UI:N/S:U/C:L/I:H/A:H`
**Categoría:** OWASP A01:2021 *Broken Access Control* / A08 *Software and Data Integrity Failures*

#### Evidencia

Ningún router declara dependencias de autenticación. `api/main.py` monta todos los routers directamente y el único *middleware* es CORS:

```python
# api/main.py (62-79)
app.include_router(rutas.router)
app.include_router(trafico.router)
app.include_router(nodos.router)
app.include_router(catastro.router)
app.include_router(ia.router)
app.include_router(social.router)
app.include_router(asistente.router)
```

Endpoints que **modifican estado** y son accesibles sin credenciales:

| Endpoint | Efecto |
|----------|--------|
| `POST /actualizar-trafico` | Cambia el `peso_dinamico` de un tramo y **recarga el grafo en RAM** |
| `POST /zona-precaucion` | Inserta polígonos de peligro y recalcula el grafo |
| `POST /reportar-evento` | Sube el peso de tramos cercanos y recarga el grafo |
| `POST /nodo-flexible` | Crea paradas informales en el catastro |
| `POST /solicitar-parada` | Crea solicitudes ciudadanas |
| `POST /solicitud-parada/{id}/apoyar` | Infla apoyos sin límite |
| `POST /confirmar-reporte` | Cambia la confiabilidad de un reporte y la reputación del autor |

```python
# api/routers/trafico.py (30-64) — sin auth, sin rate limit
@router.post("/actualizar-trafico", response_model=ActualizarTraficoResponse)
async def actualizar_trafico(payload: ActualizarTraficoRequest, ...):
    ...
    await actualizar_peso_dinamico_tramo(session, payload.tramo_id, nuevo_factor)
    await session.commit()
    grafo_actualizado = await cargar_grafo_desde_bd()
    await graph_cache.set(grafo_actualizado)
```

La GUI pública apunta al backend configurado en `gui/static/config.js` (hoy, un túnel público efímero de Cloudflare; el plan de producción es Railway), por lo que **mientras ese túnel esté activo estos endpoints son alcanzables desde Internet**.

#### Impacto

- **Manipulación de rutas:** subir artificialmente el peso de un tramo hace que el solver lo esquive; bajarlo puede atraer usuarios hacia una zona insegura.
- **Desinformación:** crear zonas de peligro inexistentes o alertas falsas de tranca/palo de agua.
- **Degradación del servicio:** cada escritura recarga el grafo completo desde la base; un bucle de escrituras produce un DoS de bajo esfuerzo.
- **Envenenamiento del catastro:** paradas flexibles y solicitudes falsas contaminan datos que luego se muestran a todos.
- **Seguridad física:** en una app de transporte, una ruta manipulada puede exponer a una persona a un riesgo real.

#### Prueba de concepto (segura, local)

```bash
# Sin token, sin cookie, sin API key:
curl -X POST http://127.0.0.1:8000/actualizar-trafico \
  -H "Content-Type: application/json" \
  -d '{"tramo_id": 1, "nivel_congestion": 1.0, "clima": "tormenta"}'
# 200 OK: el peso del tramo cambia y el grafo se recarga.
```

#### Remediación

1. **Autenticación obligatoria** en todo método no-GET (API key de servicio, OAuth2/JWT o *signed requests*). Lecturas públicas pueden seguir abiertas.
2. **Autorización por rol:** `ciudadano` (reportar), `moderador` (confirmar/zonas), `admin` (tráfico/catastro). No usar un único token para todo.
3. **Aprobación humana o por consenso** para zonas de peligro y cambios de tráfico; no aplicar al grafo inmediatamente.
4. ***Rate limiting*** por IP/token (p. ej. `slowapi`) y cuotas diarias por usuario.
5. **Auditoría:** registrar quién cambió qué, con *timestamp* y valores anteriores/nuevos.
6. Mientras no exista auth: **no exponer** estos endpoints públicamente (bloquear en el proxy o deshabilitarlos en el despliegue de demo).

---

### S-02 — Pase Libre emitido y validado solo en el cliente (Alta)

**CVSS v3.1 aproximado:** 7.5 — `AV:N/AC:L/PR:N/UI:N/S:U/C:N/I:H/A:N` (impacto de negocio adicional: fraude)
**Categoría:** OWASP A04:2021 *Insecure Design* / A02 *Cryptographic Failures*

#### Evidencia

Todo el ciclo del pase vive en `gui/static/index.html` (líneas 529-687). No hay endpoint de emisión, validación ni conciliación de pago.

```javascript
// index.html (582-595)
function codigoPase(){
  var abc = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  var grupo = function(){ var s=""; for(var i=0;i<4;i++)
    s += abc.charAt(Math.floor(Math.random()*abc.length)); return s; };
  return "TG-" + grupo() + "-" + grupo() + "-" + grupo();
}
function generarPase(metodo){
  var emitido = Date.now(), expira = emitido + DIAS*24*60*60*1000;
  var code = codigoPase();
  var uid = usuarioAnonimo();
  var token = btoa(JSON.stringify({ c: code, e: expira, u: uid }));  // Base64 ≠ firma
  ...
  guardarPase(pase);   // localStorage
  return pase;
}
```

```javascript
// index.html (674-681) — la “verificación” es longitud >= 4
var ref = $("ref-pago").value.trim();
if(ref.length < 4){ ... return; }
var pase = generarPase(metodoActual());
```

Problemas concretos:

1. `Math.random()` **no es criptográficamente seguro**; los códigos son predecibles en entornos con suficiente observación.
2. El token es **Base64 de JSON sin firma**. Cualquiera puede fabricar `{"c":"TG-AAAA-BBBB-CCCC","e":9999999999999,"u":"123456"}` y el “validador” lo aceptará.
3. La fecha de expiración y el estado viven en `localStorage`; el usuario puede editarlos.
4. No se verifica el pago: basta una referencia de 4 caracteres.
5. El QR contiene un token legible, no un *nonce* de corta vida.
6. No hay revocación, límite de usos ni control anti-replay.

#### Impacto

- Pases de 30 días **gratis e ilimitados**.
- Extensión arbitraria de la vigencia.
- Imposibilidad de auditar o revocar accesos.
- Si el pase se usa como identificador de usuario, permite suplantación.

#### Remediación

1. **Emitir el pase en el servidor** tras confirmar el pago con la pasarela (webhook firmado). Nunca en el navegador.
2. Firmar el token con **Ed25519 o JWT asimétrico**; incluir `sub`, `iat`, `exp`, `jti`, `version` y un identificador de dispositivo.
3. Validar **siempre** en el servidor (o en el lector con clave pública), no en `localStorage`.
4. Usar `crypto.getRandomValues()` para cualquier identificador generado en cliente (solo para *nonces*, no para autorización).
5. QR con **token efímero rotativo** (p. ej. TOTP de 30-60 s) y control anti-replay.
6. Añadir endpoint de revocación y lista de pases activos por usuario.
7. No mostrar el token completo en la UI ni registrarlo en logs.

---

### S-03 — Credenciales de Supabase en texto plano y con rol superusuario (Alta; Crítica si se filtran)

**CVSS v3.1 aproximado:** 8.0 condicional (depende del canal de fuga)
**Categoría:** OWASP A05:2021 *Security Misconfiguration* / CWE-798 *Use of Hard-coded Credentials*

#### Evidencia

- `.env` contiene una `DATABASE_URL` real de Supabase con el usuario `postgres` del proyecto (formato `postgres.<ref>`) y la contraseña en claro. **Valor redactado a propósito en este informe.**
- `config/settings.py` carga `.env` automáticamente y lo usa para todas las conexiones.
- El usuario es **`postgres`**, el superusuario por defecto de Supabase, no un rol limitado a la aplicación.
- El archivo está en una carpeta de trabajo local; cualquier backup, sincronización de carpeta, captura de pantalla o compartición del proyecto lo expone.

**Punto positivo verificado:** `.env` está en `.gitignore`, **nunca fue versionado** (`git log --all -- .env` no devuelve commits) y `.env.example` usa marcadores genéricos. El riesgo es de exposición local/operativa, no de historial Git.

#### Impacto

Un atacante con esa URL puede leer, modificar o borrar todo el catastro, el historial y los reportes; incluso crear objetos o extraer datos masivamente. Al ser superusuario, el daño no se limita al esquema de la app.

#### Remediación

1. **Rotar la contraseña ahora** (Supabase → Database → Reset password) y actualizar `.env` y las variables de Railway.
2. Crear un **rol de aplicación** con privilegios mínimos: `SELECT/INSERT/UPDATE` solo sobre las tablas necesarias; sin `CREATE`, `DROP`, `ALTER`, sin acceso a otros esquemas.
3. Restringir red: *connection pooling* con IP allowlist / *private networking* cuando esté disponible.
4. Mover secretos a un **gestor de secretos** (Railway Variables, 1Password, Vault) y no mantenerlos en disco.
5. Separar credenciales de desarrollo y producción; no reutilizar el proyecto Supabase para ambos.
6. Añadir detección de secretos en CI (`gitleaks`, `trufflehog`) y en el hook de pre-commit.
7. Revisar logs y accesos recientes de Supabase por si la URL ya se filtró.

---

### S-04 — Identidad auto-declarada y votos sin identidad (Alta)

**CVSS v3.1 aproximado:** 7.5 — `AV:N/AC:L/PR:N/UI:N/S:U/C:N/I:H/A:N`
**Categoría:** OWASP A01:2021 *Broken Access Control* / A07 *Identification and Authentication Failures*

#### Evidencia

```python
# api/schemas.py (22-25, 247-249)
usuario_id: Optional[int] = Field(default=None, ...)
...
usuario_id: Optional[int] = None
alias: Optional[str] = None
```

```python
# database/social_repository.py (61-76)
async def obtener_o_crear_usuario(session, usuario_id, alias=None):
    if usuario_id is not None:
        existente = await session.scalar(
            select(UsuarioSocial).where(UsuarioSocial.usuario_id == usuario_id))
        if existente is not None:
            return existente          # ← se confía en el ID enviado por el cliente
    usuario = UsuarioSocial(usuario_id=usuario_id, alias=alias)
```

```python
# database/social_repository.py (274-304)
if es_valido:
    reporte.votos_positivos += 1
    reporte.confiabilidad_score += 1.0
...
usuario.reportes_confirmados += 1
```

- `usuario_id` llega en el cuerpo y **no se vincula a ninguna sesión**.
- `/confirmar-reporte` no recibe votante ni dispositivo: se puede votar infinitas veces el mismo reporte.
- `/perfil/{usuario_id}` es enumerable y expone alias y métricas (IDOR de baja sensibilidad).
- `alias` no tiene límite de longitud ni moderación.

#### Impacto

- **Suplantación:** reportar en nombre de otro usuario.
- **Reputación artificial:** inflar un reporte hasta que parezca “confiable” y luego usarlo para desviar rutas.
- **Envenenamiento del historial:** asociar consultas falsas a un usuario real.
- **Acoso/atribución falsa** mediante alias libres.

#### Remediación

1. Derivar la identidad de un **token de sesión** (no del cuerpo). Si el producto es anónimo, usar un identificador de dispositivo firmado y rotativo.
2. Tabla de votos `(reporte_id, votante_id)` con **clave única** para impedir doble voto; exigir un mínimo de reputación o antigüedad.
3. Limitar y moderar `alias` (`max_length`, filtro de contenido).
4. No devolver perfiles por ID secuencial sin control; usar identificadores opacos o exigir autenticación.
5. Añadir *rate limit* por usuario/dispositivo a reportes y votos.

---

### S-05 — CORS `*` y ausencia de rate limiting (Media)

**CVSS v3.1 aproximado:** 5.3 — `AV:N/AC:L/PR:N/UI:N/S:U/C:L/I:N/A:N` (se agrava al combinarse con S-01)
**Categoría:** OWASP A05:2021 *Security Misconfiguration*

#### Evidencia

```python
# config/settings.py (33-36)
cors_origins: str = "*"
cors_allow_credentials: bool = False
```

```python
# api/main.py (73-79)
app.add_middleware(
    CORSMiddleware,
    allow_origins=_settings.cors_origins_list,   # ["*"] en el .env actual
    allow_credentials=_settings.cors_allow_credentials,
    allow_methods=["*"],
    allow_headers=["*"],
)
```

`.env` actual: `CORS_ORIGINS=*`. No hay middleware de límite de peticiones en `api/main.py`.

CORS no protege la API: cualquier web puede invocar endpoints públicos. El daño real viene de que **las escrituras no requieren credenciales** (S-01). `allow_credentials=false` evita el robo de cookies, pero no el abuso directo.

#### Impacto

- Automatización de escrituras desde sitios de terceros.
- Fuerza bruta / *scraping* del catastro completo (`/nodos`, `/tramos`, `/lineas`).
- Agotamiento de conexiones a Supabase y de CPU por recálculo del grafo.

#### Remediación

1. En producción, fijar `CORS_ORIGINS` a los dominios exactos (Netlify/dominio propio), sin `*`.
2. Añadir *rate limiting* por IP y por token; *timeouts* y límites de tamaño de cuerpo.
3. Poner la API detrás de un proxy/CDN con reglas de abuso (Cloudflare, Railway Edge).
4. Cachear catálogo (`/nodos`, `/lineas`, `/tramos`) con ETag y TTL para reducir carga.

---

### S-06 — Entradas sin cota que alimentan CPU/BD (Media)

**CVSS v3.1 aproximado:** 5.3–7.5 (disponibilidad)
**Categoría:** OWASP A04:2021 *Insecure Design* / CWE-770 *Allocation of Resources Without Limits*

#### Evidencia

```python
# api/schemas.py (33-39) — sin max_length ni unicidad
waypoints: List[int] = Field(default_factory=list, ...)
```

```python
# api/schemas.py (224-234) — polígono sin mínimo/máximo de puntos
anillo: List[List[float]] = Field(..., description="... mínimo 4 puntos.")
```

- `CalcularRutaRequest.waypoints` no tiene cota: el solver ejecuta un camino mínimo por cada par consecutivo.
- `SolicitudParadaRequest.radio_metros` sí está acotado (`le=5000`), pero `GET /solicitudes-parada?limite=` y `GET /feed-cerca?radio_km=&limite=` **no**.
- `/nodo-cercano` acepta `radio_metros` sin máximo (solo `gt=0`), a diferencia de `/nodos-cercanos` (`le=20000`, `limite` 1-25).
- `GET /feed-cerca` y `GET /nodo-cercano` reciben `lat`/`lon` como `float` libre, sin rango válido; una coordenada imposible puede provocar errores de PostGIS o consultas inútiles.
- `ZonaPrecaucionRequest.nombre` tiene mínimo pero no máximo; `ActualizarTraficoRequest.clima` es un `str` libre.

#### Impacto

- Peticiones con cientos/miles de *waypoints* o polígonos enormes consumen CPU y memoria.
- `limite` negativo puede comportarse de forma inesperada según el motor SQL.
- Facilita DoS de bajo esfuerzo, especialmente sin autenticación.

#### Remediación

1. `waypoints`: `max_length=10` y validar que sean IDs existentes y distintos.
2. `anillo`: mínimo 4 y máximo ~200 puntos; validar cierre del polígono.
3. Acotar `limite` (`ge=1, le=100`) y `radio_km` (`gt=0, le=50`) en todos los endpoints.
4. Igualar `/nodo-cercano` a `/nodos-cercanos` (`le=20000`).
5. Validar `lat`/`lon` (`ge=-90/le=90`, `ge=-180/le=180`) también en los endpoints de consulta (`/feed-cerca`, `/nodo-cercano`).
6. Añadir `max_length` a todos los `str` libres (`clima`, `alias`, `nombre`, `tipo_riesgo`).
7. Limitar el tamaño del cuerpo HTTP en el proxy.

---

### S-07 — Sin CSP/HSTS y CDN sin Subresource Integrity (Media)

**CVSS v3.1 aproximado:** 6.1 — `AV:N/AC:L/PR:N/UI:R/S:C/C:L/I:L/A:N`
**Categoría:** OWASP A05:2021 / A06:2021 *Vulnerable and Outdated Components*

#### Evidencia

`netlify.toml` define `X-Content-Type-Options`, `X-Frame-Options` y `Referrer-Policy`, pero **no** `Content-Security-Policy`, `Strict-Transport-Security` ni `Permissions-Policy`.

Terceros cargados sin `integrity`:

```html
<!-- gui/static/app.html (9-11, 274-276) -->
<link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css" />
<script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"></script>
<script src="https://unpkg.com/leaflet.markercluster@1.5.3/dist/leaflet.markercluster.js"></script>
```

```html
<!-- gui/static/index.html (522) -->
<script src="https://cdnjs.cloudflare.com/ajax/libs/qrcodejs/1.0.0/qrcode.min.js"></script>
```

Aunque las versiones están fijadas, un compromiso del CDN o un cambio de contenido servido ejecuta código en el origen de TrazoGraph. Ese código podría leer `localStorage` (incluido el Pase Libre) y llamar a la API en nombre del usuario.

Además, la app usa `onclick="..."` inline (p. ej. `app.js` líneas 276-277, 402, 745, 819-820, 1090, 1144), lo que obliga a `'unsafe-inline'` si se implanta una CSP estricta. Conviene migrar a `addEventListener`/delegación de eventos.

#### Impacto

- XSS de terceros con acceso al pase y a la sesión.
- *Clickjacking* parcialmente mitigado por `X-Frame-Options`, pero sin CSP `frame-ancestors`.
- Sin HSTS, un primer acceso por HTTP puede ser interceptado.

#### Remediación

1. Añadir `Content-Security-Policy` restrictiva (`default-src 'self'`; permitir solo los CDN necesarios; `frame-ancestors 'none'`; `object-src 'none'`; `base-uri 'self'`).
2. Añadir `Strict-Transport-Security: max-age=31536000; includeSubDomains` y `Permissions-Policy` (geolocalización solo para el propio origen).
3. Añadir `integrity="sha384-..."` y `crossorigin="anonymous"` a cada script/estilo de CDN, o **vendorizar** Leaflet y qrcodejs en `gui/static/vendor/`.
4. Eliminar handlers inline y usar `addEventListener` para permitir CSP sin `'unsafe-inline'`.
5. Auditar la CSP con `Content-Security-Policy-Report-Only` antes de imponerla.

---

### S-08 — Historial y datos sociales sin retención ni borrado (Media)

**CVSS v3.1 aproximado:** 4.3 (privacidad/legal)
**Categoría:** OWASP A02:2021 *Privacy* / CWE-359 *Exposure of Private Personal Information*

#### Evidencia

```python
# database/consultas_repository.py (17-32)
async def registrar_consulta(session, usuario_id, origen_nodo_id, destino_nodo_id, tiempo_respuesta_ms):
    consulta = HistorialConsulta(...)
    session.add(consulta)
    await session.commit()
```

No existe purga, anonimización ni endpoint de borrado. Se almacena:
- historial de rutas por `usuario_id` (origen/destino y tiempos),
- reportes con `alias` y coordenadas,
- solicitudes con texto libre y referencias de ubicación.

**Punto positivo:** no se observa almacenamiento de IP ni de *user-agent* en el historial.

#### Impacto

- Perfilado de movilidad de personas (a qué horas, desde/hacia dónde).
- Retención indefinida sin base legal explícita ni aviso de privacidad.
- Riesgo de reidentificación si el `usuario_id` se cruza con otra fuente.
- Incumplimiento de principios de minimización y limitación de conservación (Ley de Protección de Datos Personales de Venezuela y marcos equivalentes).

#### Remediación

1. Definir retención (p. ej. 30-90 días para historial; 6-12 meses para reportes) y un job de purga.
2. Anonimizar agregando una tabla de métricas sin `usuario_id` y borrando el detalle.
3. Endpoint de “borrar mis datos” y consentimiento explícito antes de geolocalizar.
4. Publicar aviso de privacidad con finalidad, base legal y contacto.
5. Cifrar backups y restringir su acceso.
6. No registrar coordenadas exactas en logs de aplicación.

---

### S-09 — Dependencias sin *lockfile* ni auditoría continua (Baja)

**Categoría:** OWASP A06:2021 *Vulnerable and Outdated Components*

#### Evidencia

`requirements.txt` fija la mayoría de versiones, pero:
- `asyncpg>=0.30.0` queda abierto a cualquier versión futura.
- No hay `requirements.lock` / `pip-compile` con *hashes*.
- No hay CI de auditoría (`pip-audit`, Dependabot, Renovate).
- `qrcodejs 1.0.0` es un proyecto antiguo sin mantenimiento reciente.

#### Impacto

- Una versión futura con un cambio incompatible o una vulnerabilidad entra sin revisión.
- Reproducibilidad limitada entre entornos.

#### Remediación

1. Fijar `asyncpg==0.30.0` (o la versión validada) y generar un *lockfile* con hashes.
2. Añadir `pip-audit` al CI y alertas de Dependabot/Renovate.
3. Evaluar alternativas mantenidas a `qrcodejs` o vendorizar una versión auditada.
4. Ejecutar `pip-audit -r requirements.txt` antes de cada despliegue.

---

### S-10 — Documentación y errores detallados en producción (Baja)

**Categoría:** OWASP A05:2021 *Security Misconfiguration*

#### Evidencia

- `/docs`, `/redoc` y `/openapi.json` quedan expuestos por defecto en FastAPI.
- Los `HTTPException` devuelven detalles internos útiles (IDs, listas de tipos válidos, mensajes de rutas).
- No hay manejador global de excepciones que oculte *stack traces* si el servidor se ejecuta en modo debug.

#### Impacto

- Facilita el reconocimiento de la API y la construcción de ataques dirigidos.
- Puede revelar nombres de tablas/columnas o lógica interna.

#### Remediación

1. En producción: `docs_url=None`, `redoc_url=None` y `openapi_url=None` (o protegerlos con auth).
2. Mensajes de error genéricos para el cliente; detalle solo en logs internos.
3. Asegurar `debug=False` y no usar `--reload` en despliegue (hoy no se usa: correcto).
4. Añadir un manejador global que devuelva `{"detail": "Error interno"}` sin traza.

---

## 4. Controles positivos observados

No todo es deuda; estos puntos reducen el riesgo y deben mantenerse:

| Control | Evidencia |
|---------|-----------|
| **SQL parametrizado** | `database/*` usa SQLAlchemy Core/ORM y `text()` con parámetros; no se encontraron *f-strings* con SQL. |
| **Validación de coordenadas y niveles** | `api/schemas.py` acota `lat`/`lon`, `nivel_peligro` 1-5, `nivel_congestion` 0-1, longitudes de texto en reportes/solicitudes. |
| **`.env` fuera de Git** | `.gitignore` excluye `.env` y `.env.*`; verificado con `git log --all -- .env` (sin commits). |
| **Escapado de HTML en la GUI** | `escapar()` se aplica a nombres, líneas, descripciones y alertas antes de `innerHTML`. El XSS de `linea_nombre` en popups quedó corregido. |
| **Sin `eval`/`exec` ni ejecución dinámica** | Búsqueda en `gui/static` y `api/` sin resultados peligrosos. |
| **Asistente sin LLM** | `api/routers/asistente.py` es basado en reglas: no hay *prompt injection* ni fuga de contexto a un proveedor externo. |
| **Cabeceras base en Netlify** | `X-Content-Type-Options`, `X-Frame-Options`, `Referrer-Policy`. |
| **Conexión TLS a Supabase** | El pooler exige `ssl=require`; `statement_cache_size=0` en puerto 6543. |
| **Healthcheck y reinicio** | `railway.json` define `/health` y `restartPolicyType: ON_FAILURE`. |

---

## 5. Plan de remediación priorizado

### Ahora (0-7 días)

1. **Rotar la contraseña de Supabase** y crear un rol de aplicación con privilegios mínimos (S-03).
2. **Cerrar escrituras públicas:** API key/JWT para `POST`/`PUT`/`DELETE`, o deshabilitarlas en la demo pública (S-01).
3. **Quitar el Pase Libre “funcional” de la demo** o rotularlo explícitamente como simulación sin valor; no presentarlo como pago real (S-02).
4. Fijar `CORS_ORIGINS` a los dominios reales y añadir *rate limiting* básico (S-05).
5. Añadir cotas a `waypoints`, `limite`, `radio_km` y `anillo` (S-06).

### Corto plazo (2-4 semanas)

6. Emisión server-side del Pase Libre con token firmado y webhook de pago (S-02).
7. Identidad de sesión para reportes/votos + voto único por usuario (S-04).
8. CSP, HSTS, `integrity`/vendorizado y eliminación de `onclick` inline (S-07).
9. Retención, anonimización y borrado de datos; aviso de privacidad (S-08).
10. Ocultar `/docs` y unificar errores en producción (S-10).

### Mediano plazo (1-3 meses)

11. Auditoría de dependencias en CI y *lockfile* (S-09).
12. Pruebas de seguridad automatizadas: `pip-audit`, `bandit`, `semgrep`, `gitleaks`.
13. Revisión de infraestructura: backups, IP allowlist, secretos en gestor, alertas de acceso.
14. *Threat model* formal del flujo “reporte ciudadano → cambio de peso → ruta” con revisión de abuso.
15. Pruebas de carga y *chaos* sobre recarga del grafo.

---

## 6. Checklist de verificación posterior

- [ ] `POST /actualizar-trafico` sin token devuelve **401/403**.
- [ ] Un pase generado en la consola del navegador **no** es aceptado por el validador.
- [ ] El token del pase está firmado y su `exp` no se puede modificar sin invalidarlo.
- [ ] `git log --all -- .env` sigue vacío y `gitleaks` no reporta secretos.
- [ ] `CORS_ORIGINS` no contiene `*` en producción.
- [ ] `GET /nodos-cercanos?limite=999` y `/calcular-ruta` con 500 *waypoints* devuelven **422**.
- [ ] `curl -I` muestra `Content-Security-Policy` y `Strict-Transport-Security`.
- [ ] Doble voto al mismo reporte devuelve **409/429**.
- [ ] Existe un job de purga con evidencia de ejecución.
- [ ] `/docs` y `/openapi.json` no son accesibles públicamente (o están autenticados).

---

## 7. Anexo — Evidencia y archivos revisados

### 7.1 Archivos clave

| Archivo | Hallazgos |
|---------|-----------|
| `api/main.py` | CORS, montaje de routers, estáticos, ausencia de auth/rate limit |
| `api/routers/trafico.py` | S-01: escritura de pesos sin auth |
| `api/routers/social.py` | S-01, S-04: reportes, votos y perfiles sin auth |
| `api/routers/rutas.py` | S-04, S-06: `usuario_id` y `waypoints` sin cota |
| `api/routers/nodos.py` | S-06: `/nodo-cercano` sin máximo de radio; `/nodos-cercanos` correctamente acotado |
| `api/schemas.py` | S-04, S-06: identidad y entradas sin límites |
| `database/social_repository.py` | S-04: confianza en `usuario_id`; voto sin identidad |
| `database/consultas_repository.py` | S-08: historial sin retención |
| `gui/static/index.html` | S-02: Pase Libre íntegramente cliente; S-07: CDN sin SRI |
| `gui/static/app.html` | S-07: Leaflet/MarkerCluster sin `integrity`; `onclick` inline |
| `gui/static/app.js` | S-07: handlers inline; escapado correcto en la mayoría de rutas |
| `gui/static/config.js` | Backend público de la demo (túnel Cloudflare) hardcodeado; antes se documentó como Railway |
| `config/settings.py` | S-03, S-05: secretos y CORS por defecto |
| `.env` / `.env.example` | S-03: credenciales reales vs. marcadores |
| `netlify.toml` | S-07: cabeceras incompletas |
| `requirements.txt` | S-09: versión abierta y sin lockfile |
| `railway.json` / `Procfile` | Despliegue sin `--reload` (correcto) |

### 7.2 Comandos de verificación usados

```bash
# Contratos y endpoints
curl -s http://127.0.0.1:8000/openapi.json
curl -s "http://127.0.0.1:8000/nodos-cercanos?lat=10.641&lon=-71.6065&radio_metros=1500&limite=6"

# Búsqueda de SQL dinámico y ejecución de código
rg -n "text\(f|execute\(f|\.format\(|eval\(|exec\(" api database core ai
rg -n "innerHTML|insertAdjacentHTML|outerHTML" gui/static

# Secretos y control de versiones
git log --all --oneline -- .env
git ls-files | rg "env|secret|key"

# Dependencias (recomendado, no ejecutado en esta pasada)
pip-audit -r requirements.txt
```

### 7.3 Nota sobre el despliegue

`gui/static/config.js` apunta a `https://api-production-76c59.up.railway.app` cuando la GUI no se sirve desde local/LAN. Si ese servicio está activo, los hallazgos S-01, S-04, S-05 y S-06 son **explotables remotamente sin autenticación**. Se recomienda tratar el despliegue actual como **entorno de demostración sin datos reales** hasta cerrar S-01 y S-03.

---

**Fin del informe.** Este documento no sustituye una prueba de penetración formal ni una revisión de infraestructura, pero sí identifica las debilidades que hoy impiden considerar a TrazoGraph listo para producción con datos reales.
