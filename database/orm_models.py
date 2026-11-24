"""
database/orm_models.py

Responsabilidad ÚNICA: definir el esquema ORM (SQLAlchemy 2.0 declarativo)
que refleja las tablas descritas en el esquema PostGIS del proyecto. No
contiene lógica del solver ni endpoints.
"""

from __future__ import annotations

import datetime as dt

from geoalchemy2 import Geometry
from sqlalchemy import (
    BigInteger,
    Boolean,
    DateTime,
    Float,
    ForeignKey,
    Integer,
    String,
    Text,
    func,
)
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column


class Base(DeclarativeBase):
    """Base declarativa común para todos los modelos ORM del proyecto."""


class Nodo(Base):
    """Punto del grafo urbano: parada de autobús, esquina, etc."""

    __tablename__ = "nodos"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    nombre: Mapped[str] = mapped_column(String(255))
    tipo: Mapped[str] = mapped_column(String(50))  # 'PARADA_AUTOBUS' | 'ESQUINA' | ...
    geom: Mapped[str] = mapped_column(Geometry(geometry_type="POINT", srid=4326))


class Tramo(Base):
    """Conexión dirigida entre dos nodos (arista del grafo)."""

    __tablename__ = "tramos"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    origen_id: Mapped[int] = mapped_column(ForeignKey("nodos.id"))
    destino_id: Mapped[int] = mapped_column(ForeignKey("nodos.id"))
    modo: Mapped[str] = mapped_column(String(20))  # 'PIE' | 'AUTOBUS'
    distancia_metros: Mapped[float] = mapped_column(Float)
    tiempo_base_min: Mapped[float] = mapped_column(Float)
    peso_dinamico: Mapped[float] = mapped_column(Float, default=1.0)
    linea_id: Mapped[int | None] = mapped_column(
        ForeignKey("lineas.id"), nullable=True, default=None
    )
    nivel_riesgo_peatonal: Mapped[int] = mapped_column(Integer, default=1)
    pavimentado: Mapped[bool] = mapped_column(Boolean, default=True)
    geom: Mapped[str] = mapped_column(Geometry(geometry_type="LINESTRING", srid=4326))


class Linea(Base):
    """Línea de transporte (bus por puesto) con su tarifa en bolívares."""

    __tablename__ = "lineas"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    nombre: Mapped[str] = mapped_column(String(255))
    tipo: Mapped[str] = mapped_column(String(50), default="BUS_POR_PUESTO")
    tarifa_bolivares: Mapped[float] = mapped_column(Float, default=0.0)


class NodoFlexible(Base):
    """Parada informal ('a la voz') reportada por el público vía GPS."""

    __tablename__ = "nodos_flexibles"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    nombre: Mapped[str] = mapped_column(String(255))
    geom: Mapped[str] = mapped_column(Geometry(geometry_type="POINT", srid=4326))
    reportado_por: Mapped[str | None] = mapped_column(String(255), nullable=True)
    creado_en: Mapped[dt.datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )


class ReporteTrafico(Base):
    """Reporte histórico/tiempo real de condiciones sobre un tramo."""

    __tablename__ = "reportes_trafico"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    tramo_id: Mapped[int] = mapped_column(ForeignKey("tramos.id"))
    fecha_hora: Mapped[dt.datetime]
    nivel_congestion: Mapped[float] = mapped_column(Float)
    clima: Mapped[str] = mapped_column(String(50))
    factor_velocidad: Mapped[float] = mapped_column(Float, default=1.0)


class HistorialConsulta(Base):
    """Registro de cada consulta de ruta hecha por un usuario."""

    __tablename__ = "historial_consultas"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    usuario_id: Mapped[int] = mapped_column(Integer)
    origen_nodo_id: Mapped[int] = mapped_column(ForeignKey("nodos.id"))
    destino_nodo_id: Mapped[int] = mapped_column(ForeignKey("nodos.id"))
    tiempo_respuesta_ms: Mapped[float] = mapped_column(Float)


class ZonaPrecaucion(Base):
    """Polígono de cuidado (riesgo vial) reportado por la comunidad."""

    __tablename__ = "zonas_precaucion"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    nombre: Mapped[str] = mapped_column(String(255))
    tipo_riesgo: Mapped[str] = mapped_column(String(40))  # ILUMINACION_NULA | ...
    nivel_peligro: Mapped[int] = mapped_column(Integer, default=1)
    geom: Mapped[str] = mapped_column(Geometry(geometry_type="POLYGON", srid=4326))
    creado_en: Mapped[dt.datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )


class ReporteComunitario(Base):
    """Alerta ciudadana geolocalizada con caducidad y validación comunitaria."""

    __tablename__ = "reportes_comunitarios"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    usuario_id: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    tipo_alerta: Mapped[str] = mapped_column(String(30))
    geom: Mapped[str] = mapped_column(Geometry(geometry_type="POINT", srid=4326))
    descripcion: Mapped[str | None] = mapped_column(String(280), nullable=True)
    confiabilidad_score: Mapped[float] = mapped_column(Float, default=0.0)
    votos_positivos: Mapped[int] = mapped_column(Integer, default=0)
    votos_negativos: Mapped[int] = mapped_column(Integer, default=0)
    tiempo_vida_min: Mapped[int] = mapped_column(Integer, default=45)
    creado_en: Mapped[dt.datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )
    expira_en: Mapped[dt.datetime] = mapped_column(DateTime(timezone=True))


class UsuarioSocial(Base):
    """Perfil comunitario con reputación de 'Reportero Confiable'."""

    __tablename__ = "usuarios_sociales"

    id: Mapped[int] = mapped_column(Integer, primary_key=True)
    usuario_id: Mapped[int | None] = mapped_column(BigInteger, unique=True, nullable=True)
    alias: Mapped[str | None] = mapped_column(String(80), nullable=True)
    reportes_confirmados: Mapped[int] = mapped_column(Integer, default=0)
    reportes_totales: Mapped[int] = mapped_column(Integer, default=0)
    reputacion: Mapped[float] = mapped_column(Float, default=0.0)
    creado_en: Mapped[dt.datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )
    actualizado_en: Mapped[dt.datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )


class SolicitudParada(Base):
    """Petición ciudadana de una nueva parada o línea de bus."""

    __tablename__ = "solicitudes_parada"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True)
    texto: Mapped[str] = mapped_column(Text)
    linea_deseada: Mapped[str | None] = mapped_column(String(120), nullable=True)
    referencia: Mapped[str | None] = mapped_column(String(160), nullable=True)
    geom: Mapped[str | None] = mapped_column(
        Geometry(geometry_type="POINT", srid=4326), nullable=True
    )
    radio_metros: Mapped[float] = mapped_column(Float, default=400.0)
    estado: Mapped[str] = mapped_column(String(20), default="PENDIENTE")
    usuario_id: Mapped[int | None] = mapped_column(BigInteger, nullable=True)
    alias: Mapped[str | None] = mapped_column(String(80), nullable=True)
    apoyos: Mapped[int] = mapped_column(Integer, default=0)
    creado_en: Mapped[dt.datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )
