"""
database/cuentas_repository.py

Persistencia de las cuentas creadas desde la interfaz web. La tabla canónica es
`usuarios` (ver database/sql/012_usuarios.sql); `cuentas_web` queda solo como
respaldo histórico. Usa la misma sesión asíncrona que el resto de la API y SQL
parametrizado (sin concatenar datos del usuario en las consultas).
"""

from __future__ import annotations

import datetime as dt
import json
from typing import Any, Optional

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.engine import RowMapping

# Se exponen los nombres históricos (contrasena_hash / palabra_hash) al router
# para no romper el contrato de respuesta, aunque en BD se llamen
# password_hash / palabra_activacion.
_COLUMNAS = """
    id, usuario, password_hash AS contrasena_hash, nombres, apellidos,
    nombre_completo_norm, cedula, telefono, tipo_telefono, correo,
    palabra_activacion AS palabra_hash, cedula_foto, cedula_foto_nombre,
    pase, sesion_token_hash, rol, creado_en, actualizado_en
"""


def _como_dict(fila: Optional[RowMapping]) -> Optional[dict]:
    return dict(fila) if fila is not None else None


async def buscar_por_usuario(
    session: AsyncSession, usuario: str
) -> Optional[dict]:
    resultado = await session.execute(
        text(f"SELECT {_COLUMNAS} FROM usuarios WHERE usuario = :usuario"),
        {"usuario": usuario},
    )
    return _como_dict(resultado.mappings().first())


async def buscar_por_id(session: AsyncSession, cuenta_id: int) -> Optional[dict]:
    resultado = await session.execute(
        text(f"SELECT {_COLUMNAS} FROM usuarios WHERE id = :id"),
        {"id": cuenta_id},
    )
    return _como_dict(resultado.mappings().first())


async def buscar_por_token_hash(
    session: AsyncSession, token_hash: str
) -> Optional[dict]:
    """Localiza la cuenta dueña de una sesión por la huella SHA-256 del token."""
    if not token_hash:
        return None
    resultado = await session.execute(
        text(
            f"SELECT {_COLUMNAS} FROM usuarios "
            "WHERE sesion_token_hash = :token_hash LIMIT 1"
        ),
        {"token_hash": token_hash},
    )
    return _como_dict(resultado.mappings().first())


async def buscar_duplicado(
    session: AsyncSession, *, cedula: str, nombre_completo_norm: str
) -> Optional[str]:
    """Devuelve 'cedula' o 'nombre' si ya existe la cuenta; si no, None."""
    resultado = await session.execute(
        text("""
            SELECT CASE
                     WHEN cedula = :cedula THEN 'cedula'
                     ELSE 'nombre'
                   END AS motivo
              FROM usuarios
             WHERE cedula = :cedula OR nombre_completo_norm = :norm
             LIMIT 1
        """),
        {"cedula": cedula, "norm": nombre_completo_norm},
    )
    fila = resultado.mappings().first()
    return fila["motivo"] if fila else None


async def buscar_por_nombre(
    session: AsyncSession, *, norm: str, usuario_norm: str = ""
) -> Optional[dict]:
    """
    Busca en `nombre_completo_norm` con tolerancia a tildes, mayúsculas,
    espacios extra, apellidos añadidos y cambios de nombre en Mi cuenta.
    Se prueba de más estricto a más flexible para no tomar otra cuenta.
    """
    partes = norm.split()
    primeras_dos = " ".join(partes[:2])
    candidatos: list[tuple[str, dict]] = [
        ("SELECT", {"valor": norm, "como": "exacto"}),
    ]

    def anadir(valor: str, como: str) -> None:
        if valor and all(c["valor"] != valor for _, c in candidatos):
            candidatos.append(("SELECT", {"valor": valor, "como": como}))

    anadir(norm + "%", "prefijo")
    if primeras_dos and primeras_dos != norm:
        anadir(primeras_dos + "%", "prefijo_dos_nombres")
    if len(partes) >= 2:
        anadir("%" + norm, "contiene")
    if len(partes) == 1:
        anadir("% " + norm + "%", "contiene_token")
    if usuario_norm:
        anadir(usuario_norm, "usuario_legado")

    for _, datos in candidatos:
        es_exacto = datos["como"] in ("exacto", "usuario_legado")
        comparador = "=" if es_exacto else "LIKE"
        resultado = await session.execute(
            text(f"""
                SELECT {_COLUMNAS} FROM usuarios
                 WHERE nombre_completo_norm {comparador} :valor
                 ORDER BY id LIMIT 1
            """),
            {"valor": datos["valor"]},
        )
        fila = _como_dict(resultado.mappings().first())
        if fila is not None:
            return fila
    return None


async def crear_cuenta(
    session: AsyncSession,
    *,
    usuario: str,
    contrasena_hash: str,
    nombres: str,
    apellidos: str,
    nombre_completo_norm: str,
    cedula: str,
    telefono: str,
    tipo_telefono: str,
    correo: str,
    palabra_hash: str,
    cedula_foto: Optional[str],
    cedula_foto_nombre: Optional[str],
    pase: dict,
    token_hash: str,
) -> Optional[dict]:
    """Inserta la cuenta. Devuelve None si el usuario ya existe (ON CONFLICT)."""
    resultado = await session.execute(
        text(f"""
            INSERT INTO usuarios (
                usuario, password_hash, nombres, apellidos,
                nombre_completo_norm, cedula, telefono, tipo_telefono, correo,
                palabra_activacion, cedula_foto, cedula_foto_nombre, pase,
                sesion_token_hash
            ) VALUES (
                :usuario, :contrasena_hash, :nombres, :apellidos,
                :nombre_completo_norm, :cedula, :telefono, :tipo_telefono,
                :correo, :palabra_hash, :cedula_foto, :cedula_foto_nombre,
                CAST(:pase AS jsonb), :token_hash
            )
            ON CONFLICT (usuario) DO NOTHING
            RETURNING {_COLUMNAS}
        """),
        {
            "usuario": usuario,
            "contrasena_hash": contrasena_hash,
            "nombres": nombres,
            "apellidos": apellidos,
            "nombre_completo_norm": nombre_completo_norm,
            "cedula": cedula,
            "telefono": telefono,
            "tipo_telefono": tipo_telefono,
            "correo": correo,
            "palabra_hash": palabra_hash,
            "cedula_foto": cedula_foto,
            "cedula_foto_nombre": cedula_foto_nombre,
            "pase": json.dumps(pase, ensure_ascii=False),
            "token_hash": token_hash,
        },
    )
    return _como_dict(resultado.mappings().first())


async def renovar_token(
    session: AsyncSession, usuario: str, token_hash: str
) -> Optional[dict]:
    """Guarda la huella del token de la sesión recién iniciada."""
    resultado = await session.execute(
        text(f"""
            UPDATE usuarios
               SET sesion_token_hash = :token_hash, actualizado_en = now()
             WHERE usuario = :usuario
            RETURNING {_COLUMNAS}
        """),
        {"usuario": usuario, "token_hash": token_hash},
    )
    return _como_dict(resultado.mappings().first())


async def registrar_inicio_sesion(
    session: AsyncSession,
    *,
    usuario: str,
    cuenta_id: Optional[int],
    ip: Optional[str],
    exito: bool,
    motivo: Optional[str] = None,
) -> None:
    """Escribe un intento de ingreso (correcto o fallido) en la bitácora."""
    await session.execute(
        text("""
            INSERT INTO inicio_sesion (cuenta_id, usuario, ip, exito, motivo)
            VALUES (:cuenta_id, :usuario, :ip, :exito, :motivo)
        """),
        {
            "cuenta_id": cuenta_id,
            "usuario": usuario[:120],
            "ip": (ip or "")[:64] or None,
            "exito": exito,
            "motivo": motivo,
        },
    )


async def registrar_evento(
    session: AsyncSession,
    *,
    cuenta_id: Optional[int],
    usuario: Optional[str],
    evento: str,
    detalle: Optional[dict] = None,
    ip: Optional[str] = None,
) -> None:
    """Escribe un evento de uso (salida, ruta, etc.) en `auditoria_app`."""
    es_sqlite = session.get_bind().dialect.name == "sqlite"
    valor_detalle = ":detalle" if es_sqlite else "CAST(:detalle AS jsonb)"
    await session.execute(
        text(f"""
            INSERT INTO auditoria_app (cuenta_id, usuario, evento, detalle, ip)
            VALUES (:cuenta_id, :usuario, :evento, {valor_detalle}, :ip)
        """),
        {
            "cuenta_id": cuenta_id,
            "usuario": (usuario or "")[:120] or None,
            "evento": evento[:40],
            "detalle": json.dumps(detalle or {}, ensure_ascii=False),
            "ip": (ip or "")[:64] or None,
        },
    )


def _fecha_iso(valor: Any) -> Optional[str]:
    if valor is None:
        return None
    if isinstance(valor, dt.datetime):
        return valor.isoformat()
    return str(valor)


def _detalle_dict(valor: Any) -> dict:
    if isinstance(valor, dict):
        return valor
    if isinstance(valor, str):
        try:
            datos = json.loads(valor)
            return datos if isinstance(datos, dict) else {}
        except (ValueError, TypeError):
            return {}
    return {}


async def resumen_auditoria(session: AsyncSession, limite: int = 15) -> dict:
    """
    Agrega entradas (inicio_sesion), salidas y uso (auditoria_app) para el
    panel interno. Solo lectura: nunca modifica cuentas ni bitácoras.
    """
    total_cuentas = int(
        (await session.execute(text("SELECT count(*) FROM usuarios"))).scalar_one()
    )

    fila = (
        await session.execute(text("""
            SELECT COALESCE(SUM(CASE WHEN exito THEN 1 ELSE 0 END), 0) AS ingresos,
                   COALESCE(SUM(CASE WHEN NOT exito THEN 1 ELSE 0 END), 0) AS fallos
              FROM inicio_sesion
        """))
    ).mappings().first()
    total_ingresos = int(fila["ingresos"] or 0)
    total_fallos = int(fila["fallos"] or 0)

    por_evento = {
        str(f["evento"]): int(f["total"] or 0)
        for f in (
            await session.execute(text("""
                SELECT evento, count(*) AS total
                  FROM auditoria_app GROUP BY evento ORDER BY 2 DESC
            """))
        ).mappings()
    }

    fallos = [
        {"motivo": str(f["motivo"]), "total": int(f["total"] or 0)}
        for f in (
            await session.execute(text("""
                SELECT COALESCE(motivo, 'sin_motivo') AS motivo, count(*) AS total
                  FROM inicio_sesion WHERE NOT exito
                 GROUP BY 1 ORDER BY 2 DESC
            """))
        ).mappings()
    ]

    recientes = [
        {
            "id": int(f["id"]),
            "usuario": f["usuario"],
            "evento": str(f["evento"]),
            "detalle": _detalle_dict(f["detalle"]),
            "ip": f["ip"],
            "momento": _fecha_iso(f["momento"]),
        }
        for f in (
            await session.execute(
                text("""
                    SELECT id, usuario, evento, detalle, ip, momento
                      FROM auditoria_app
                     ORDER BY momento DESC, id DESC LIMIT :limite
                """),
                {"limite": limite},
            )
        ).mappings()
    ]

    entradas = [
        {
            "id": int(f["id"]),
            "usuario": f["usuario"],
            "ip": f["ip"],
            "exito": bool(f["exito"]),
            "motivo": f["motivo"],
            "momento": _fecha_iso(f["momento"]),
        }
        for f in (
            await session.execute(
                text("""
                    SELECT id, usuario, ip, exito, motivo, momento
                      FROM inicio_sesion
                     ORDER BY momento DESC, id DESC LIMIT :limite
                """),
                {"limite": limite},
            )
        ).mappings()
    ]

    return {
        "generado_en": dt.datetime.now(dt.timezone.utc).isoformat(),
        "total_cuentas": total_cuentas,
        "total_ingresos": total_ingresos,
        "total_fallos": total_fallos,
        "total_salidas": por_evento.get("salida", 0),
        "total_rutas": por_evento.get("ruta", 0),
        "por_evento": por_evento,
        "fallos": fallos,
        "recientes": recientes,
        "entradas": entradas,
    }


async def detalle_auditoria(session: AsyncSession, limite: int = 2000) -> dict:
    """
    Volcado completo para la vista detallada: cuentas, eventos e ingresos.
    Nunca devuelve contraseñas, palabras de activación ni huellas de token.
    """
    cuentas = [
        {
            "id": int(f["id"]),
            "usuario": f["usuario"],
            "nombres": f["nombres"],
            "apellidos": f["apellidos"],
            "cedula": f["cedula"],
            "correo": f["correo"],
            "telefono": f["telefono"],
            "tipo_telefono": f["tipo_telefono"],
            "rol": f["rol"] or "usuario",
            "tiene_palabra": bool(f["tiene_palabra"]),
            "tiene_foto": bool(f["tiene_foto"]),
            "creado_en": _fecha_iso(f["creado_en"]),
            "actualizado_en": _fecha_iso(f["actualizado_en"]),
        }
        for f in (
            await session.execute(
                text("""
                    SELECT id, usuario, nombres, apellidos, cedula, correo,
                           telefono, tipo_telefono, rol,
                           (palabra_activacion IS NOT NULL
                            AND palabra_activacion <> '') AS tiene_palabra,
                           (cedula_foto IS NOT NULL AND cedula_foto <> '') AS tiene_foto,
                           creado_en, actualizado_en
                      FROM usuarios ORDER BY id LIMIT :limite
                """),
                {"limite": limite},
            )
        ).mappings()
    ]

    eventos = [
        {
            "id": int(f["id"]),
            "cuenta_id": f["cuenta_id"],
            "usuario": f["usuario"],
            "evento": str(f["evento"]),
            "detalle": _detalle_dict(f["detalle"]),
            "ip": f["ip"],
            "momento": _fecha_iso(f["momento"]),
        }
        for f in (
            await session.execute(
                text("""
                    SELECT id, cuenta_id, usuario, evento, detalle, ip, momento
                      FROM auditoria_app
                     ORDER BY momento DESC, id DESC LIMIT :limite
                """),
                {"limite": limite},
            )
        ).mappings()
    ]

    ingresos = [
        {
            "id": int(f["id"]),
            "cuenta_id": f["cuenta_id"],
            "usuario": f["usuario"],
            "ip": f["ip"],
            "exito": bool(f["exito"]),
            "motivo": f["motivo"],
            "momento": _fecha_iso(f["momento"]),
        }
        for f in (
            await session.execute(
                text("""
                    SELECT id, cuenta_id, usuario, ip, exito, motivo, momento
                      FROM inicio_sesion
                     ORDER BY momento DESC, id DESC LIMIT :limite
                """),
                {"limite": limite},
            )
        ).mappings()
    ]

    conteo = (
        await session.execute(text("""
            SELECT (SELECT count(*) FROM usuarios) AS cuentas,
                   (SELECT count(*) FROM auditoria_app) AS eventos,
                   (SELECT count(*) FROM inicio_sesion) AS ingresos,
                   (SELECT count(*) FROM inicio_sesion WHERE exito) AS exitos,
                   (SELECT count(*) FROM inicio_sesion WHERE NOT exito) AS fallos
        """))
    ).mappings().first()

    return {
        "generado_en": dt.datetime.now(dt.timezone.utc).isoformat(),
        "totales": {clave: int(valor or 0) for clave, valor in dict(conteo).items()},
        "cuentas": cuentas,
        "eventos": eventos,
        "ingresos": ingresos,
    }


async def actualizar_perfil(
    session: AsyncSession,
    *,
    usuario: str,
    token_hash: str,
    nombres: str,
    apellidos: str,
    nombre_completo_norm: str,
    cedula: str,
    telefono: str,
    tipo_telefono: str,
    correo: str,
    palabra_hash: Optional[str],
    conservar_palabra: bool,
    cedula_foto: Optional[str],
    cedula_foto_nombre: Optional[str],
    pase: dict,
) -> Optional[dict]:
    """Actualiza datos personales, palabra, foto y pase de una cuenta."""
    palabra_sql = (
        "palabra_activacion = :palabra_hash"
        if not conservar_palabra
        else "palabra_activacion = usuarios.palabra_activacion"
    )
    resultado = await session.execute(
        text(f"""
            UPDATE usuarios
               SET nombres = :nombres,
                   apellidos = :apellidos,
                   nombre_completo_norm = :nombre_completo_norm,
                   cedula = :cedula,
                   telefono = :telefono,
                   tipo_telefono = :tipo_telefono,
                   correo = :correo,
                   {palabra_sql},
                   cedula_foto = :cedula_foto,
                   cedula_foto_nombre = :cedula_foto_nombre,
                   pase = CAST(:pase AS jsonb),
                   actualizado_en = now()
             WHERE usuario = :usuario AND sesion_token_hash = :token_hash
            RETURNING {_COLUMNAS}
        """),
        {
            "usuario": usuario,
            "token_hash": token_hash,
            "nombres": nombres,
            "apellidos": apellidos,
            "nombre_completo_norm": nombre_completo_norm,
            "cedula": cedula,
            "telefono": telefono,
            "tipo_telefono": tipo_telefono,
            "correo": correo,
            "palabra_hash": palabra_hash,
            "cedula_foto": cedula_foto,
            "cedula_foto_nombre": cedula_foto_nombre,
            "pase": json.dumps(pase, ensure_ascii=False),
        },
    )
    return _como_dict(resultado.mappings().first())
