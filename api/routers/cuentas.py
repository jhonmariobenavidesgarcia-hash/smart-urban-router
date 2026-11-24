"""
api/routers/cuentas.py

Cuentas persistentes de la interfaz web: registro, ingreso y edición de perfil.
Contrasta con `auth.py` (login de demostración con credenciales fijas): aquí las
cuentas se guardan en PostgreSQL y la contraseña viaja como hash PBKDF2 con sal.
"""

from __future__ import annotations

import secrets
from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession

from api.schemas import (
    CuentaActualizarRequest,
    CuentaLoginRequest,
    CuentaRegistroRequest,
    CuentaResponse,
)
from api.seguridad_cuentas import hash_clave, hash_token, verificar_clave
from api.validacion_cuentas import (
    derivar_de_login,
    derivar_usuario,
    limpiar_nombre,
    sanitizar_pase,
    validar_cedula,
    validar_correo,
    validar_contrasena,
    validar_nombre_persona,
    validar_palabra,
    validar_telefono,
)
from database.connection import get_db
from database.cuentas_repository import (
    actualizar_perfil,
    buscar_por_usuario,
    crear_cuenta,
    renovar_token,
)

router = APIRouter(prefix="/cuentas", tags=["cuentas"])


def _datos_validados(payload: Any, *, requiere_palabra: bool) -> dict:
    """Normaliza y valida con las mismas reglas que la GUI. Lanza ValueError."""
    nombres = validar_nombre_persona(limpiar_nombre(payload.nombres), "nombres")
    apellidos = validar_nombre_persona(limpiar_nombre(payload.apellidos), "apellidos")
    cedula = validar_cedula(payload.cedula)
    telefono = validar_telefono(payload.telefono, payload.tipo_telefono)
    correo = validar_correo(payload.correo)
    contrasena = validar_contrasena(payload.contrasena) if requiere_palabra else ""
    palabra = None
    if requiere_palabra or getattr(payload, "palabra", None):
        palabra = validar_palabra(
            payload.palabra, nombres, apellidos, cedula, telefono, correo
        )
    return {
        "nombres": nombres,
        "apellidos": apellidos,
        "cedula": cedula,
        "telefono": telefono,
        "tipo_telefono": (
            payload.tipo_telefono if payload.tipo_telefono in ("ve", "extranjero") else "ve"
        ),
        "correo": correo,
        "contrasena": contrasena,
        "palabra": palabra,
    }


def _validar_foto(valor: Optional[str]) -> Optional[str]:
    if valor is None:
        return None
    if not isinstance(valor, str) or not valor.startswith("data:image/"):
        raise ValueError("La foto de cédula no tiene un formato válido.")
    if len(valor) > 2_000_000:
        raise ValueError("La foto de cédula es demasiado grande.")
    return valor


def _respuesta(fila: dict, token: str) -> CuentaResponse:
    return CuentaResponse(
        token=token,
        usuario=fila["usuario"],
        rol="usuario",
        id=int(fila["id"]),
        nombres=fila["nombres"],
        apellidos=fila["apellidos"],
        cedula=fila["cedula"] or "",
        telefono=fila["telefono"] or "",
        tipo_telefono=fila["tipo_telefono"] or "ve",
        correo=fila["correo"],
        tiene_palabra=bool(fila["palabra_hash"]),
        cedula_foto=fila["cedula_foto"],
        cedula_foto_nombre=fila["cedula_foto_nombre"],
        pase=fila["pase"] or {},
    )


@router.post(
    "/registro",
    response_model=CuentaResponse,
    status_code=status.HTTP_201_CREATED,
)
async def registrar_cuenta(
    payload: CuentaRegistroRequest, session: AsyncSession = Depends(get_db)
) -> CuentaResponse:
    """Crea una cuenta en la base de datos y devuelve la sesión inicial."""
    try:
        datos = _datos_validados(payload, requiere_palabra=True)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc

    usuario = derivar_usuario(datos["nombres"], datos["apellidos"])
    token = secrets.token_urlsafe(32)
    fila = await crear_cuenta(
        session,
        usuario=usuario,
        contrasena_hash=hash_clave(datos["contrasena"]),
        nombres=datos["nombres"],
        apellidos=datos["apellidos"],
        cedula=datos["cedula"],
        telefono=datos["telefono"],
        tipo_telefono=datos["tipo_telefono"],
        correo=datos["correo"],
        palabra_hash=hash_clave(datos["palabra"]),
        cedula_foto=_validar_foto(payload.cedula_foto),
        cedula_foto_nombre=payload.cedula_foto_nombre,
        pase=sanitizar_pase(payload.pase),
        token_hash=hash_token(token),
    )
    if fila is None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Ya existe una cuenta con esos nombres y apellidos. "
            "Prueba con otros datos o entra con tu contraseña.",
        )
    return _respuesta(fila, token)


@router.post("/login", response_model=CuentaResponse)
async def ingresar_cuenta(
    payload: CuentaLoginRequest, session: AsyncSession = Depends(get_db)
) -> CuentaResponse:
    """Autentica contra la BD. Acepta nombres con tildes, mayúsculas o 'usuario'."""
    try:
        usuario = derivar_de_login(payload.usuario)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc

    fila = await buscar_por_usuario(session, usuario)
    if fila is None or not verificar_clave(payload.contrasena, fila["contrasena_hash"]):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="No encontramos esa cuenta o la contraseña es incorrecta.",
        )

    token = secrets.token_urlsafe(32)
    fila = await renovar_token(session, usuario, hash_token(token))
    return _respuesta(fila, token)


@router.put("/perfil", response_model=CuentaResponse)
async def editar_perfil(
    payload: CuentaActualizarRequest, session: AsyncSession = Depends(get_db)
) -> CuentaResponse:
    """Sincroniza datos, palabra, foto y pase con la copia local del navegador."""
    try:
        datos = _datos_validados(payload, requiere_palabra=False)
        usuario = derivar_de_login(payload.usuario)
        foto = _validar_foto(payload.cedula_foto)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc

    conservar_palabra = not payload.limpiar_palabra and not datos["palabra"]
    palabra_hash = hash_clave(datos["palabra"]) if datos["palabra"] else None
    fila = await actualizar_perfil(
        session,
        usuario=usuario,
        token_hash=hash_token(payload.token),
        nombres=datos["nombres"],
        apellidos=datos["apellidos"],
        cedula=datos["cedula"],
        telefono=datos["telefono"],
        tipo_telefono=datos["tipo_telefono"],
        correo=datos["correo"],
        palabra_hash=palabra_hash,
        conservar_palabra=conservar_palabra,
        cedula_foto=foto,
        cedula_foto_nombre=payload.cedula_foto_nombre,
        pase=sanitizar_pase(payload.pase),
    )
    if fila is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Tu sesión venció. Entra de nuevo para sincronizar tus cambios.",
        )
    return _respuesta(fila, payload.token)
