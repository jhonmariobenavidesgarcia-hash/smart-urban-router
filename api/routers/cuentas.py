"""
api/routers/cuentas.py

Cuentas persistentes de la interfaz web: registro, ingreso y edición de perfil.
Contrasta con `auth.py` (login de demostración con credenciales fijas): aquí las
cuentas se guardan en PostgreSQL y la contraseña viaja como hash PBKDF2 con sal.
"""

from __future__ import annotations

import logging
import secrets
from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException, Request, status
from sqlalchemy.ext.asyncio import AsyncSession

from api.schemas import (
    AdminAuditoriaResponse,
    AdminDetalleResponse,
    CuentaActualizarRequest,
    CuentaLoginRequest,
    CuentaRegistroRequest,
    CuentaResponse,
    CuentaSalidaRequest,
)
from api.seguridad_cuentas import hash_clave, hash_token, verificar_clave
from api.validacion_cuentas import (
    derivar_de_login,
    derivar_usuario,
    limpiar_nombre,
    normalizar_nombre_completo,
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
    buscar_duplicado,
    buscar_por_id,
    buscar_por_nombre,
    buscar_por_token_hash,
    buscar_por_usuario,
    crear_cuenta,
    detalle_auditoria,
    registrar_evento,
    renovar_token,
    registrar_inicio_sesion,
    resumen_auditoria,
)

router = APIRouter(prefix="/cuentas", tags=["cuentas"])
logger = logging.getLogger("trazograph.cuentas")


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
        rol=fila.get("rol") or "usuario",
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


def _ip_cliente(request: Request) -> Optional[str]:
    """IP detrás del proxy de Render, o la IP directa si no hay proxy."""
    reenviada = request.headers.get("x-forwarded-for", "")
    if reenviada:
        return reenviada.split(",")[0].strip() or None
    return request.client.host if request.client else None


async def _bitacora(
    session: AsyncSession,
    *,
    usuario: str,
    cuenta_id: Optional[int],
    ip: Optional[str],
    exito: bool,
    motivo: Optional[str] = None,
    confirmar: bool = False,
) -> None:
    """Registra el intento sin romper el login si la bitácora falla."""
    try:
        await registrar_inicio_sesion(
            session,
            usuario=usuario,
            cuenta_id=cuenta_id,
            ip=ip,
            exito=exito,
            motivo=motivo,
        )
        # En los intentos fallidos se cierra la transacción antes del 401:
        # la dependencia de BD haría rollback al propagarse HTTPException.
        if confirmar:
            await session.commit()
    except Exception:
        logger.exception("no_se_pudo_registrar_inicio_sesion usuario=%s", usuario)


async def _evento(
    session: AsyncSession,
    fila: dict,
    evento: str,
    *,
    ip: Optional[str],
    detalle: Optional[dict] = None,
) -> None:
    """Registra uso en `auditoria_app` sin afectar la respuesta al cliente."""
    try:
        await registrar_evento(
            session,
            cuenta_id=int(fila["id"]),
            usuario=fila["usuario"],
            evento=evento,
            detalle=detalle,
            ip=ip,
        )
    except Exception:
        logger.exception("no_se_pudo_registrar_evento evento=%s", evento)


async def requerir_admin(
    request: Request, session: AsyncSession = Depends(get_db)
) -> dict:
    """Solo acepta el token de una cuenta con rol 'administrador'."""
    cabecera = request.headers.get("authorization", "")
    if not cabecera.lower().startswith("bearer "):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Se requiere una sesión de administrador.",
        )
    token = cabecera.split(None, 1)[1].strip()
    fila = await buscar_por_token_hash(session, hash_token(token))
    if fila is None or (fila.get("rol") or "usuario") != "administrador":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Esta sección es solo para administradores.",
        )
    return fila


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
    norm = normalizar_nombre_completo(datos["nombres"], datos["apellidos"])
    duplicado = await buscar_duplicado(
        session, cedula=datos["cedula"], nombre_completo_norm=norm
    )
    if duplicado == "cedula":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Ya existe una cuenta con esa cédula. Entra con tus datos o "
            "recupera tu cuenta desde Mi cuenta.",
        )
    if duplicado == "nombre":
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="Ya existe una cuenta con esos nombres y apellidos. "
            "Prueba con otros datos o entra con tu contraseña.",
        )
    token = secrets.token_urlsafe(32)
    fila = await crear_cuenta(
        session,
        usuario=usuario,
        contrasena_hash=hash_clave(datos["contrasena"]),
        nombres=datos["nombres"],
        apellidos=datos["apellidos"],
        nombre_completo_norm=norm,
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
    payload: CuentaLoginRequest,
    request: Request,
    session: AsyncSession = Depends(get_db),
) -> CuentaResponse:
    """Autentica contra la BD y deja constancia del intento en `inicio_sesion`."""
    try:
        usuario = derivar_de_login(payload.usuario)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc

    fila = await buscar_por_usuario(session, usuario)
    if fila is None:
        # El usuario se deriva de los nombres originales; si la persona cambió
        # su nombre en Mi cuenta o escribió apellidos distintos, se localiza
        # por la clave normalizada guardada en la tabla `usuarios`.
        norm = normalizar_nombre_completo(payload.usuario)
        usuario_norm = normalizar_nombre_completo(str(payload.usuario).replace(".", " "))
        fila = await buscar_por_nombre(
            session, norm=norm, usuario_norm=usuario_norm
        )
    ip = _ip_cliente(request)

    if fila is None:
        await _bitacora(
            session, usuario=usuario, cuenta_id=None, ip=ip, exito=False,
            motivo="cuenta_no_encontrada", confirmar=True,
        )
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="No encontramos esa cuenta o la contraseña es incorrecta.",
        )

    if not verificar_clave(payload.contrasena, fila["contrasena_hash"]):
        await _bitacora(
            session, usuario=fila["usuario"], cuenta_id=int(fila["id"]), ip=ip,
            exito=False, motivo="contrasena_incorrecta", confirmar=True,
        )
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="No encontramos esa cuenta o la contraseña es incorrecta.",
        )

    # Separación real de accesos: si el cliente pidió un rol concreto, debe
    # coincidir con el guardado. El mensaje es idéntico al de credenciales
    # incorrectas para no revelar qué cuentas son administradoras.
    rol_solicitado = (payload.rol or "").strip().lower() or None
    rol_real = (fila.get("rol") or "usuario").lower()
    if rol_solicitado is not None and rol_solicitado != rol_real:
        await _bitacora(
            session, usuario=fila["usuario"], cuenta_id=int(fila["id"]), ip=ip,
            exito=False, motivo="rol_incorrecto", confirmar=True,
        )
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="No encontramos esa cuenta o la contraseña es incorrecta.",
        )

    token = secrets.token_urlsafe(32)
    fila = await renovar_token(session, fila["usuario"], hash_token(token))
    await _bitacora(
        session, usuario=fila["usuario"], cuenta_id=int(fila["id"]), ip=ip, exito=True
    )
    await _evento(
        session, fila, "ingreso", ip=ip,
        detalle={"rol": rol_real, "alias": "/api/auth/login" if request.url.path.startswith("/api/auth") else "/cuentas/login"},
    )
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
        nombre_completo_norm=normalizar_nombre_completo(
            datos["nombres"], datos["apellidos"]
        ),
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


@router.post("/salida")
async def cerrar_sesion(
    payload: CuentaSalidaRequest,
    request: Request,
    session: AsyncSession = Depends(get_db),
) -> dict:
    """Registra la salida y revoca la huella del token en la BD."""
    ip = _ip_cliente(request)
    fila = await buscar_por_token_hash(session, hash_token(payload.token))
    if fila is None:
        return {"ok": True}
    await _evento(session, fila, "salida", ip=ip, detalle={"rol": fila.get("rol") or "usuario"})
    # Se sobrescribe con una huella desconocida: el token ya no sirve para
    # sincronizar el perfil ni para consultar el panel interno.
    await renovar_token(session, fila["usuario"], hash_token(secrets.token_urlsafe(32)))
    return {"ok": True}


@router.get("/admin/auditoria", response_model=AdminAuditoriaResponse)
async def auditoria_administrador(
    admin: dict = Depends(requerir_admin),
    session: AsyncSession = Depends(get_db),
) -> AdminAuditoriaResponse:
    """Entregue solo a un administrador el resumen de uso y entradas/salidas."""
    return AdminAuditoriaResponse(**await resumen_auditoria(session))


@router.get("/admin/auditoria/detalle", response_model=AdminDetalleResponse)
async def auditoria_detallada(
    admin: dict = Depends(requerir_admin),
    session: AsyncSession = Depends(get_db),
) -> AdminDetalleResponse:
    """Volcado completo (sin secretos) para la vista detallada del panel."""
    return AdminDetalleResponse(**await detalle_auditoria(session))


# ---------------------------------------------------------------------------
# Aliases públicos `/api/auth/*` sobre la MISMA tabla `usuarios`.
# Se mantienen las rutas `/cuentas/*` para no romper clientes ni pruebas.
# ---------------------------------------------------------------------------
auth_router = APIRouter(prefix="/api/auth", tags=["auth-usuarios"])

auth_router.add_api_route(
    "/registro",
    registrar_cuenta,
    methods=["POST"],
    response_model=CuentaResponse,
    status_code=status.HTTP_201_CREATED,
)
auth_router.add_api_route(
    "/login",
    ingresar_cuenta,
    methods=["POST"],
    response_model=CuentaResponse,
)


async def actualizar_usuario_por_id(
    id: int,
    payload: CuentaActualizarRequest,
    session: AsyncSession = Depends(get_db),
) -> CuentaResponse:
    """PUT /api/auth/usuario/{id}: edición por ID con el token de sesión."""
    fila = await buscar_por_id(session, id)
    if fila is None or fila["sesion_token_hash"] != hash_token(payload.token):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Tu sesión venció. Entra de nuevo para sincronizar tus cambios.",
        )
    seguro = payload.model_copy(update={"usuario": fila["usuario"]})
    return await editar_perfil(seguro, session)


auth_router.add_api_route(
    "/usuario/{id}",
    actualizar_usuario_por_id,
    methods=["PUT"],
    response_model=CuentaResponse,
)
