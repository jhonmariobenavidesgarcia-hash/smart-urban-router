"""
tests/test_auth_login.py

Pruebas del login de demostración (api/routers/auth.py). Es un acceso simulado:
las credenciales están escritas a propósito y el token es simbólico; aquí solo
se verifica que el contrato HTTP responda como la GUI espera.
"""

import pytest
from httpx import ASGITransport, AsyncClient

from api.main import app
from api.routers.auth import CONTRASENA_DEMO, TOKEN_DEMO, USUARIO_DEMO


@pytest.mark.asyncio
async def test_login_con_credenciales_de_demo() -> None:
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        respuesta = await client.post(
            "/login",
            json={"usuario": USUARIO_DEMO, "contrasena": CONTRASENA_DEMO},
        )

    assert respuesta.status_code == 200
    cuerpo = respuesta.json()
    assert cuerpo == {
        "token": TOKEN_DEMO,
        "usuario": USUARIO_DEMO,
        "rol": "demo",
    }


@pytest.mark.asyncio
async def test_login_rechaza_contrasena_incorrecta() -> None:
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        respuesta = await client.post(
            "/login",
            json={"usuario": USUARIO_DEMO, "contrasena": "clave-erronea"},
        )

    assert respuesta.status_code == 401
    assert "Credenciales incorrectas" in respuesta.json()["detail"]


@pytest.mark.asyncio
async def test_login_rechaza_usuario_desconocido() -> None:
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        respuesta = await client.post(
            "/login",
            json={"usuario": "otra-persona", "contrasena": CONTRASENA_DEMO},
        )

    assert respuesta.status_code == 401


@pytest.mark.asyncio
async def test_login_valida_campos_obligatorios() -> None:
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        respuesta = await client.post("/login", json={"usuario": "", "contrasena": ""})

    assert respuesta.status_code == 422
