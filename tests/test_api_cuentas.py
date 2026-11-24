"""
tests/test_api_cuentas.py

Contrato HTTP de las cuentas persistentes de la GUI. La base de datos se
sustituye por mocks para que las pruebas no dependan de PostgreSQL.
"""

from __future__ import annotations

import re
from pathlib import Path
from unittest.mock import AsyncMock

import pytest
from httpx import ASGITransport, AsyncClient

import api.routers.cuentas as cuentas_router
from api.main import app
from api.seguridad_cuentas import hash_clave
from api.validacion_cuentas import (
    DOMINIOS_CORREO_PERMITIDOS,
    MENSAJE_CORREO_INVALIDO,
    validar_correo,
)
from database.connection import get_db

RAIZ = Path(__file__).resolve().parents[1]


async def _falso_db():
    yield AsyncMock()


@pytest.fixture(autouse=True)
def _inyectar_db(monkeypatch):
    app.dependency_overrides[get_db] = _falso_db
    # Aísla la BD: las pruebas que no verifican una consulta no la ejecutan.
    monkeypatch.setattr(cuentas_router, "registrar_inicio_sesion", AsyncMock())
    monkeypatch.setattr(cuentas_router, "buscar_duplicado", AsyncMock(return_value=None))
    monkeypatch.setattr(cuentas_router, "buscar_por_nombre", AsyncMock(return_value=None))
    monkeypatch.setattr(cuentas_router, "buscar_por_id", AsyncMock(return_value=None))
    yield
    app.dependency_overrides.clear()


def _cliente() -> AsyncClient:
    return AsyncClient(transport=ASGITransport(app=app), base_url="http://test")


def _fila(**cambios) -> dict:
    fila = {
        "id": 42,
        "usuario": "ana.gonzalez",
        "contrasena_hash": "hash",
        "nombres": "Ana María",
        "apellidos": "González Pérez",
        "cedula": "V-12345678",
        "telefono": "4121234567",
        "tipo_telefono": "ve",
        "correo": "ana.perez@gmail.com",
        "palabra_hash": "hash",
        "cedula_foto": None,
        "cedula_foto_nombre": None,
        "pase": {"plan": "mensual", "code": "TG-ABCD-EFGH-IJKL"},
        "sesion_token_hash": "huella",
        "creado_en": None,
        "actualizado_en": None,
    }
    fila.update(cambios)
    return fila


def _registro(**cambios) -> dict:
    datos = {
        "nombres": "Ana María",
        "apellidos": "González Pérez",
        "contrasena": "girasol123",
        "cedula": "V-12345678",
        "telefono": "412-1234567",
        "tipo_telefono": "ve",
        "correo": "ana.perez@gmail.com",
        "palabra": "girasol",
        "pase": {"plan": "mensual", "code": "TG-ABCD-EFGH-IJKL", "extra": "no"},
    }
    datos.update(cambios)
    return datos


@pytest.mark.asyncio
async def test_registro_guarda_hash_y_devuelve_sesion(monkeypatch) -> None:
    crear = AsyncMock(return_value=_fila())
    monkeypatch.setattr(cuentas_router, "crear_cuenta", crear)

    async with _cliente() as cliente:
        respuesta = await cliente.post("/cuentas/registro", json=_registro())

    assert respuesta.status_code == 201
    cuerpo = respuesta.json()
    assert cuerpo["usuario"] == "ana.gonzalez"
    assert cuerpo["rol"] == "usuario"
    assert len(cuerpo["token"]) >= 10
    assert cuerpo["pase"]["plan"] == "mensual"
    kwargs = crear.await_args.kwargs
    assert kwargs["correo"] == "ana.perez@gmail.com"
    assert kwargs["contrasena_hash"].startswith("pbkdf2_sha256$")
    assert "girasol123" not in kwargs["contrasena_hash"]
    assert kwargs["palabra_hash"].startswith("pbkdf2_sha256$")
    assert kwargs["nombre_completo_norm"] == "ana maria gonzalez perez"
    assert "extra" not in kwargs["pase"]


@pytest.mark.asyncio
async def test_registro_rechaza_correo_invalido(monkeypatch) -> None:
    crear = AsyncMock(return_value=_fila())
    monkeypatch.setattr(cuentas_router, "crear_cuenta", crear)
    async with _cliente() as cliente:
        respuesta = await cliente.post(
            "/cuentas/registro", json=_registro(correo="ana@dom")
        )
    assert respuesta.status_code == 422
    crear.assert_not_awaited()


@pytest.mark.asyncio
async def test_registro_rechaza_correo_institucional(monkeypatch) -> None:
    crear = AsyncMock(return_value=_fila())
    monkeypatch.setattr(cuentas_router, "crear_cuenta", crear)
    async with _cliente() as cliente:
        respuesta = await cliente.post(
            "/cuentas/registro", json=_registro(correo="ana@ujgh.edu.ve")
        )
    assert respuesta.status_code == 422
    assert MENSAJE_CORREO_INVALIDO in respuesta.json()["detail"]
    crear.assert_not_awaited()


def test_modelo_normalizado_no_duplica_cuentas() -> None:
    sql_012 = (RAIZ / "database" / "sql" / "012_usuarios.sql").read_text(
        encoding="utf-8"
    )
    sql_014 = (RAIZ / "database" / "sql" / "014_normalizar_usuarios.sql").read_text(
        encoding="utf-8"
    )
    repositorio = (RAIZ / "database" / "cuentas_repository.py").read_text(
        encoding="utf-8"
    )
    assert "FROM cuentas_web" not in sql_012
    assert "ADD COLUMN IF NOT EXISTS usuario_id BIGINT" in sql_014
    assert "ALTER TABLE usuarios_sociales ALTER COLUMN usuario_id DROP NOT NULL" in sql_014
    assert "SET NOT NULL" not in sql_014
    assert "FOREIGN KEY (usuario_id) REFERENCES usuarios(id) ON DELETE CASCADE" in sql_014
    assert "FOREIGN KEY (cuenta_id) REFERENCES usuarios(id) ON DELETE CASCADE" in sql_014
    assert "DROP TABLE IF EXISTS cuentas_web;" in sql_014
    assert "queda solo como respaldo" not in repositorio.lower()


def test_dominios_de_correo_coinciden_entre_config_js_y_backend() -> None:
    config = (RAIZ / "gui" / "static" / "config.js").read_text(encoding="utf-8")
    lista = config.split("dominios:", 1)[1].split("]", 1)[0]
    dominios_js = set(re.findall(r'"([^"]+)"', lista))
    assert dominios_js == DOMINIOS_CORREO_PERMITIDOS
    assert "institucional" not in MENSAJE_CORREO_INVALIDO.lower()


@pytest.mark.parametrize(
    "correo",
    [
        "ana@gmail.com",
        "ana@yahoo.com",
        "ana@yahoo.es",
        "ana@outlook.com",
        "ana@outlook.es",
    ],
)
def test_validar_correo_acepta_los_cinco_dominios(correo: str) -> None:
    assert validar_correo(correo) == correo


@pytest.mark.parametrize(
    "correo",
    ["ana@ujgh.edu.ve", "ana@hotmail.com", "ana@yahoo.com.mx", "ana@gmail.es"],
)
def test_validar_correo_rechaza_otros_dominios(correo: str) -> None:
    with pytest.raises(ValueError) as info:
        validar_correo(correo)
    assert str(info.value) == MENSAJE_CORREO_INVALIDO


@pytest.mark.asyncio
async def test_registro_conflicto_es_409(monkeypatch) -> None:
    monkeypatch.setattr(cuentas_router, "crear_cuenta", AsyncMock(return_value=None))
    async with _cliente() as cliente:
        respuesta = await cliente.post("/cuentas/registro", json=_registro())
    assert respuesta.status_code == 409


@pytest.mark.asyncio
async def test_registro_rechaza_cedula_duplicada(monkeypatch) -> None:
    monkeypatch.setattr(
        cuentas_router, "buscar_duplicado", AsyncMock(return_value="cedula")
    )
    crear = AsyncMock(return_value=_fila())
    monkeypatch.setattr(cuentas_router, "crear_cuenta", crear)
    async with _cliente() as cliente:
        respuesta = await cliente.post("/cuentas/registro", json=_registro())
    assert respuesta.status_code == 409
    assert "cédula" in respuesta.json()["detail"]
    crear.assert_not_awaited()


@pytest.mark.asyncio
async def test_login_normaliza_tildes_mayusculas_y_espacios(monkeypatch) -> None:
    buscar = AsyncMock(
        return_value=_fila(contrasena_hash=hash_clave("girasol123"))
    )
    renovar = AsyncMock(return_value=_fila(contrasena_hash=hash_clave("girasol123")))
    monkeypatch.setattr(cuentas_router, "buscar_por_usuario", buscar)
    monkeypatch.setattr(cuentas_router, "renovar_token", renovar)

    async with _cliente() as cliente:
        respuesta = await cliente.post(
            "/cuentas/login",
            json={"usuario": "  ANA   GONZALEZ  ", "contrasena": "girasol123"},
        )

    assert respuesta.status_code == 200
    buscar.assert_awaited_once()
    assert buscar.await_args.args[1] == "ana.gonzalez"
    cuerpo = respuesta.json()
    assert cuerpo["nombres"] == "Ana María"
    assert cuerpo["pase"]["plan"] == "mensual"


@pytest.mark.asyncio
async def test_login_busca_por_nombre_completo_normalizado(monkeypatch) -> None:
    """El nombre puede haber cambiado en Mi cuenta o incluir más apellidos."""
    fila = _fila(
        usuario="jhon.benavides",
        nombres="Jhon Marioo",
        apellidos="Benavides",
        contrasena_hash=hash_clave("girasol123"),
    )
    monkeypatch.setattr(
        cuentas_router, "buscar_por_usuario", AsyncMock(return_value=None)
    )
    por_nombre = AsyncMock(return_value=fila)
    monkeypatch.setattr(cuentas_router, "buscar_por_nombre", por_nombre)
    monkeypatch.setattr(cuentas_router, "renovar_token", AsyncMock(return_value=fila))

    async with _cliente() as cliente:
        respuesta = await cliente.post(
            "/cuentas/login",
            json={
                "usuario": "  JHON   MARIO BENAVIDES GARCÍA  ",
                "contrasena": "girasol123",
            },
        )

    assert respuesta.status_code == 200
    kwargs = por_nombre.await_args.kwargs
    assert kwargs["norm"] == "jhon mario benavides garcia"
    renovar = cuentas_router.renovar_token
    assert renovar.await_args.args[1] == "jhon.benavides"


@pytest.mark.asyncio
async def test_login_contrasena_incorrecta_es_401(monkeypatch) -> None:
    monkeypatch.setattr(
        cuentas_router,
        "buscar_por_usuario",
        AsyncMock(return_value=_fila(contrasena_hash=hash_clave("otra_clave"))),
    )
    async with _cliente() as cliente:
        respuesta = await cliente.post(
            "/cuentas/login",
            json={"usuario": "ana.gonzalez", "contrasena": "girasol123"},
        )
    assert respuesta.status_code == 401
    assert "contraseña" in respuesta.json()["detail"]


@pytest.mark.asyncio
async def test_login_correcto_se_registra_en_bitacora(monkeypatch) -> None:
    registrar = AsyncMock()
    monkeypatch.setattr(cuentas_router, "registrar_inicio_sesion", registrar)
    fila = _fila(contrasena_hash=hash_clave("girasol123"))
    monkeypatch.setattr(cuentas_router, "buscar_por_usuario", AsyncMock(return_value=fila))
    monkeypatch.setattr(cuentas_router, "renovar_token", AsyncMock(return_value=fila))

    async with _cliente() as cliente:
        respuesta = await cliente.post(
            "/cuentas/login",
            json={"usuario": "Ana González", "contrasena": "girasol123"},
            headers={"x-forwarded-for": "201.1.2.3, 10.0.0.1"},
        )

    assert respuesta.status_code == 200
    kwargs = registrar.await_args.kwargs
    assert kwargs["exito"] is True
    assert kwargs["cuenta_id"] == 42
    assert kwargs["usuario"] == "ana.gonzalez"
    assert kwargs["ip"] == "201.1.2.3"
    assert kwargs["motivo"] is None


@pytest.mark.asyncio
async def test_login_cuenta_inexistente_se_registra_como_fallido(monkeypatch) -> None:
    registrar = AsyncMock()
    monkeypatch.setattr(cuentas_router, "registrar_inicio_sesion", registrar)
    monkeypatch.setattr(
        cuentas_router, "buscar_por_usuario", AsyncMock(return_value=None)
    )

    async with _cliente() as cliente:
        respuesta = await cliente.post(
            "/cuentas/login",
            json={"usuario": "nadie.ninguno", "contrasena": "girasol123"},
        )

    assert respuesta.status_code == 401
    kwargs = registrar.await_args.kwargs
    assert kwargs["exito"] is False
    assert kwargs["motivo"] == "cuenta_no_encontrada"
    assert kwargs["cuenta_id"] is None


@pytest.mark.asyncio
async def test_login_clave_incorrecta_se_registra_como_fallido(monkeypatch) -> None:
    registrar = AsyncMock()
    monkeypatch.setattr(cuentas_router, "registrar_inicio_sesion", registrar)
    monkeypatch.setattr(
        cuentas_router,
        "buscar_por_usuario",
        AsyncMock(return_value=_fila(contrasena_hash=hash_clave("otra_clave"))),
    )

    async with _cliente() as cliente:
        respuesta = await cliente.post(
            "/cuentas/login",
            json={"usuario": "ana.gonzalez", "contrasena": "girasol123"},
        )

    assert respuesta.status_code == 401
    kwargs = registrar.await_args.kwargs
    assert kwargs["exito"] is False
    assert kwargs["motivo"] == "contrasena_incorrecta"
    assert kwargs["cuenta_id"] == 42


@pytest.mark.asyncio
async def test_editar_perfil_sincroniza_datos_y_pase(monkeypatch) -> None:
    actualizar = AsyncMock(return_value=_fila())
    monkeypatch.setattr(cuentas_router, "actualizar_perfil", actualizar)
    payload = {
        "token": "token-de-sesion-largo",
        "usuario": "ana.gonzalez",
        "nombres": "Ana María",
        "apellidos": "González Pérez",
        "cedula": "V-12345678",
        "telefono": "4121234567",
        "tipo_telefono": "ve",
        "correo": "ana.perez@gmail.com",
        "pase": {"plan": "anual", "code": "TG-ABCD-EFGH-IJKL"},
    }
    async with _cliente() as cliente:
        respuesta = await cliente.put("/cuentas/perfil", json=payload)

    assert respuesta.status_code == 200
    kwargs = actualizar.await_args.kwargs
    assert kwargs["usuario"] == "ana.gonzalez"
    assert kwargs["conservar_palabra"] is True
    assert kwargs["palabra_hash"] is None
    assert kwargs["nombre_completo_norm"] == "ana maria gonzalez perez"
    assert kwargs["pase"]["plan"] == "anual"


@pytest.mark.asyncio
async def test_editar_perfil_puede_limpiar_palabra(monkeypatch) -> None:
    actualizar = AsyncMock(return_value=_fila(palabra_hash=None))
    monkeypatch.setattr(cuentas_router, "actualizar_perfil", actualizar)
    payload = {
        "token": "token-de-sesion-largo",
        "usuario": "ana.gonzalez",
        "nombres": "Ana María",
        "apellidos": "González Pérez",
        "cedula": "V-12345678",
        "telefono": "4121234567",
        "tipo_telefono": "ve",
        "correo": "ana.perez@gmail.com",
        "limpiar_palabra": True,
        "pase": {},
    }
    async with _cliente() as cliente:
        respuesta = await cliente.put("/cuentas/perfil", json=payload)

    assert respuesta.status_code == 200
    assert respuesta.json()["tiene_palabra"] is False
    kwargs = actualizar.await_args.kwargs
    assert kwargs["conservar_palabra"] is False
    assert kwargs["palabra_hash"] is None


@pytest.mark.asyncio
async def test_editar_perfil_sesion_vencida_es_401(monkeypatch) -> None:
    monkeypatch.setattr(
        cuentas_router, "actualizar_perfil", AsyncMock(return_value=None)
    )
    payload = {
        "token": "token-de-sesion-largo",
        "usuario": "ana.gonzalez",
        "nombres": "Ana María",
        "apellidos": "González Pérez",
        "cedula": "V-12345678",
        "telefono": "4121234567",
        "tipo_telefono": "ve",
        "correo": "ana.perez@gmail.com",
        "pase": {},
    }
    async with _cliente() as cliente:
        respuesta = await cliente.put("/cuentas/perfil", json=payload)
    assert respuesta.status_code == 401


def test_endpoints_publicos_api_auth_existen() -> None:
    rutas = set(app.openapi()["paths"])
    for ruta in (
        "/api/auth/registro",
        "/api/auth/login",
        "/api/auth/usuario/{id}",
    ):
        assert ruta in rutas


@pytest.mark.asyncio
async def test_alias_registro_api_auth_guarda_en_usuarios(monkeypatch) -> None:
    crear = AsyncMock(return_value=_fila())
    monkeypatch.setattr(cuentas_router, "crear_cuenta", crear)
    async with _cliente() as cliente:
        respuesta = await cliente.post("/api/auth/registro", json=_registro())
    assert respuesta.status_code == 201
    assert crear.await_args.kwargs["nombre_completo_norm"] == "ana maria gonzalez perez"
