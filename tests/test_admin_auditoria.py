"""
tests/test_admin_auditoria.py

Contrato del acceso administrador y del panel interno de auditoría.
La BD se sustituye por mocks: ninguna prueba necesita PostgreSQL ni un servidor.
"""

from __future__ import annotations

from pathlib import Path
from unittest.mock import AsyncMock

import pytest
from httpx import ASGITransport, AsyncClient

import api.routers.cuentas as cuentas_router
import api.routers.rutas as rutas_router
from api.main import app
from api.seguridad_cuentas import hash_token
from database.connection import get_db

RAIZ = Path(__file__).resolve().parents[1]
TOKEN = "token-admin-de-prueba-20261127"


async def _falso_db():
    yield AsyncMock()


@pytest.fixture(autouse=True)
def _inyectar_db(monkeypatch):
    app.dependency_overrides[get_db] = _falso_db
    monkeypatch.setattr(cuentas_router, "registrar_inicio_sesion", AsyncMock())
    monkeypatch.setattr(cuentas_router, "registrar_evento", AsyncMock())
    monkeypatch.setattr(
        cuentas_router, "renovar_token", AsyncMock(side_effect=lambda *a, **k: _fila())
    )
    monkeypatch.setattr(cuentas_router, "buscar_por_nombre", AsyncMock(return_value=None))
    yield
    app.dependency_overrides.clear()


def _cliente() -> AsyncClient:
    return AsyncClient(transport=ASGITransport(app=app), base_url="http://test")


def _fila(rol: str = "administrador") -> dict:
    return {
        "id": 99,
        "usuario": "admin.trazograph",
        "contrasena_hash": "hash",
        "nombres": "Administrador",
        "apellidos": "Trazograph",
        "cedula": "V-00000001",
        "telefono": "4121234567",
        "tipo_telefono": "ve",
        "correo": "trazograph.admin@gmail.com",
        "palabra_hash": "hash",
        "cedula_foto": None,
        "cedula_foto_nombre": None,
        "pase": {},
        "sesion_token_hash": hash_token(TOKEN),
        "rol": rol,
        "creado_en": None,
        "actualizado_en": None,
    }


def _resumen() -> dict:
    return {
        "generado_en": "2026-11-27T10:00:00+00:00",
        "total_cuentas": 8,
        "total_ingresos": 3,
        "total_fallos": 2,
        "total_salidas": 1,
        "total_rutas": 4,
        "por_evento": {"ingreso": 3, "salida": 1, "ruta": 4},
        "fallos": [{"motivo": "contrasena_incorrecta", "total": 2}],
        "recientes": [{"evento": "salida", "usuario": "admin.trazograph"}],
        "entradas": [{"exito": True, "usuario": "admin.trazograph"}],
    }


@pytest.mark.asyncio
async def test_login_devuelve_el_rol_real_de_la_cuenta(monkeypatch) -> None:
    monkeypatch.setattr(
        cuentas_router, "buscar_por_usuario", AsyncMock(return_value=_fila())
    )
    monkeypatch.setattr(
        cuentas_router, "verificar_clave", lambda contrasena, hash_: True
    )
    async with _cliente() as cliente:
        respuesta = await cliente.post(
            "/cuentas/login",
            json={
                "usuario": "admin.trazograph",
                "contrasena": "correcta",
                "rol": "administrador",
            },
        )
    assert respuesta.status_code == 200
    assert respuesta.json()["rol"] == "administrador"


@pytest.mark.asyncio
async def test_login_rechaza_un_rol_distinto_al_de_la_cuenta(monkeypatch) -> None:
    bitacora = AsyncMock()
    monkeypatch.setattr(cuentas_router, "registrar_inicio_sesion", bitacora)
    monkeypatch.setattr(
        cuentas_router, "buscar_por_usuario", AsyncMock(return_value=_fila())
    )
    monkeypatch.setattr(
        cuentas_router, "verificar_clave", lambda contrasena, hash_: True
    )
    async with _cliente() as cliente:
        respuesta = await cliente.post(
            "/cuentas/login",
            json={"usuario": "admin.trazograph", "contrasena": "correcta", "rol": "usuario"},
        )
    assert respuesta.status_code == 401
    assert bitacora.await_args.kwargs["motivo"] == "rol_incorrecto"


@pytest.mark.asyncio
async def test_login_de_usuario_no_acepta_credenciales_de_admin(monkeypatch) -> None:
    monkeypatch.setattr(
        cuentas_router, "buscar_por_usuario", AsyncMock(return_value=_fila("usuario"))
    )
    monkeypatch.setattr(
        cuentas_router, "verificar_clave", lambda contrasena, hash_: True
    )
    async with _cliente() as cliente:
        respuesta = await cliente.post(
            "/cuentas/login",
            json={
                "usuario": "admin.trazograph",
                "contrasena": "correcta",
                "rol": "administrador",
            },
        )
    assert respuesta.status_code == 401


@pytest.mark.asyncio
async def test_auditoria_sin_token_es_401() -> None:
    async with _cliente() as cliente:
        respuesta = await cliente.get("/cuentas/admin/auditoria")
    assert respuesta.status_code == 401


@pytest.mark.asyncio
async def test_auditoria_rechaza_token_de_usuario_normal(monkeypatch) -> None:
    monkeypatch.setattr(
        cuentas_router,
        "buscar_por_token_hash",
        AsyncMock(return_value=_fila("usuario")),
    )
    async with _cliente() as cliente:
        respuesta = await cliente.get(
            "/cuentas/admin/auditoria",
            headers={"Authorization": "Bearer " + TOKEN},
        )
    assert respuesta.status_code == 403


@pytest.mark.asyncio
async def test_auditoria_entrega_resumen_a_administrador(monkeypatch) -> None:
    buscar = AsyncMock(return_value=_fila())
    monkeypatch.setattr(cuentas_router, "buscar_por_token_hash", buscar)
    resumen = AsyncMock(return_value=_resumen())
    monkeypatch.setattr(cuentas_router, "resumen_auditoria", resumen)
    async with _cliente() as cliente:
        respuesta = await cliente.get(
            "/cuentas/admin/auditoria",
            headers={"Authorization": "Bearer " + TOKEN},
        )
    assert respuesta.status_code == 200
    assert respuesta.json()["total_cuentas"] == 8
    assert respuesta.json()["total_salidas"] == 1
    assert buscar.await_args.args[1] == hash_token(TOKEN)


@pytest.mark.asyncio
async def test_salida_registra_evento_y_revoca_token(monkeypatch) -> None:
    evento = AsyncMock()
    renovar = AsyncMock()
    monkeypatch.setattr(cuentas_router, "registrar_evento", evento)
    monkeypatch.setattr(cuentas_router, "renovar_token", renovar)
    monkeypatch.setattr(
        cuentas_router, "buscar_por_token_hash", AsyncMock(return_value=_fila())
    )
    async with _cliente() as cliente:
        respuesta = await cliente.post("/cuentas/salida", json={"token": TOKEN})
    assert respuesta.status_code == 200
    assert evento.await_args.kwargs["evento"] == "salida"
    assert renovar.await_args.args[1] == "admin.trazograph"
    assert renovar.await_args.args[2] != hash_token(TOKEN)


def test_panel_admin_es_independiente_y_no_se_indexa() -> None:
    html = (RAIZ / "gui" / "static" / "admin.html").read_text(encoding="utf-8")
    js = (RAIZ / "gui" / "static" / "admin.js").read_text(encoding="utf-8")
    app = (RAIZ / "gui" / "static" / "app.html").read_text(encoding="utf-8")
    assert 'name="robots" content="noindex,nofollow,noarchive"' in html
    assert 'id="admin-form"' in html and 'id="admin-panel"' in html
    assert "admin.js?v=" in html
    assert "TRAZAGRAPH_API_BASE" in js
    assert 'rol: "administrador"' in js
    assert 'Bearer " + token' in js
    assert "/cuentas/admin/auditoria" in js
    # La salida debe sobrevivir a la navegación; si no, no se registra ni se revoca.
    assert "keepalive: Boolean(opciones.keepalive)" in js
    assert "{ method: \"POST\", body: { token: token }, keepalive: true }" in js
    assert "login.js" not in html and "app.js" not in html
    assert 'id="btn-admin" class="menu-item oculto"' in app


def test_rutas_atribuyen_uso_solo_con_token(monkeypatch) -> None:
    codigo = (RAIZ / "api" / "routers" / "rutas.py").read_text(encoding="utf-8")
    assert "buscar_por_token_hash" in codigo
    assert 'evento="ruta"' in codigo
    assert "cabecera.lower().startswith(\"bearer \")" in codigo
    assert hasattr(rutas_router, "calcular_ruta")
