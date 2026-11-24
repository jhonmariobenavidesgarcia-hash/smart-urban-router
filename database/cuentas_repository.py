"""
database/cuentas_repository.py

Persistencia de las cuentas creadas desde la interfaz web. La tabla canónica y
ÚNICA de datos de cuenta es `usuarios` (ver database/sql/012_usuarios.sql y
014_normalizar_usuarios.sql); la antigua `cuentas_web` fue eliminada. Usa la
misma sesión asíncrona que el resto de la API y SQL parametrizado (sin
concatenar datos del usuario en las consultas).
"""

from __future__ import annotations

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
    pase, sesion_token_hash, creado_en, actualizado_en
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
