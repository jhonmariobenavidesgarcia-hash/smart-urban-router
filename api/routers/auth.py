"""
api/routers/auth.py

Login de DEMOSTRACIÓN para la interfaz web. No es seguridad de producción:
el usuario y la contraseña están escritos a propósito para que cualquier
persona que abra la app sepa con qué entrar (es una simulación universitaria).

Este módulo solo valida credenciales y entrega un token simbólico. La
autenticación real de escrituras (RS-03) se diseñará por separado.
"""

from __future__ import annotations

import secrets

from fastapi import APIRouter, HTTPException, status

from api.schemas import LoginRequest, LoginResponse

router = APIRouter(tags=["auth"])

# Credenciales visibles de la simulación (intencionalmente en claro).
USUARIO_DEMO = "demo"
CONTRASENA_DEMO = "trazograph2026"
TOKEN_DEMO = "trazograph-demo-token-2026"
ROL_DEMO = "demo"


@router.post("/login", response_model=LoginResponse)
async def iniciar_sesion(payload: LoginRequest) -> LoginResponse:
    """Valida las credenciales de demostración y devuelve un token simbólico."""
    usuario_ok = secrets.compare_digest(payload.usuario.strip(), USUARIO_DEMO)
    clave_ok = secrets.compare_digest(payload.contrasena, CONTRASENA_DEMO)
    if not (usuario_ok and clave_ok):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Credenciales incorrectas. Usuario: demo · Contraseña: trazograph2026",
        )

    return LoginResponse(
        token=TOKEN_DEMO,
        usuario=USUARIO_DEMO,
        rol=ROL_DEMO,
    )
