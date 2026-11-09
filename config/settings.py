"""
config/settings.py

Responsabilidad ÚNICA: exponer la configuración global del sistema, leída
desde variables de entorno (.env). No contiene lógica de negocio ni queries.
"""

from functools import lru_cache
from typing import List

from pydantic import field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Configuración de la aplicación, cargada desde variables de entorno."""

    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    # Base de datos (local o en la nube: Supabase, Neon, RDS…)
    # En la nube la URL trae el driver de SQLAlchemy y SSL resuelto por
    # scripts/aplicar_migraciones.py / database/connection.py.
    database_url: str = (
        "postgresql+asyncpg://usuario:password@localhost:5432/smart_urban_router"
    )
    db_pool_size: int = 10
    db_max_overflow: int = 20

    # API
    api_host: str = "0.0.0.0"
    api_port: int = 8000

    # Nivel de logging (DEBUG, INFO, WARNING, ERROR). En producción INFO.
    log_level: str = "INFO"

    # Orígenes permitidos para CORS (frontend en Netlify -> API en Railway).
    # Separados por coma. "*" permite cualquiera (solo para desarrollo).
    cors_origins: str = "*"
    cors_allow_credentials: bool = False

    # Radio por defecto para "nodo más cercano" (usado por la GUI y el
    # asistente conversacional cuando el usuario no lo especifica).
    nodo_cercano_radio_metros: float = 500.0

    # "Nacimiento" de paradas/rutas propuestas por la comunidad: una
    # solicitud se materializa cuando alcanza estos apoyos o cuando pasan
    # estos días desde su creación (lo que ocurra primero).
    solicitud_apoyos_para_nacer: int = 5
    solicitud_dias_para_nacer: int = 14

    # Radio para agrupar solicitudes cercanas en un mismo foco de calor y
    # radio para avisar si una solicitud cae cerca de una zona de cuidado.
    solicitud_radio_agrupacion_metros: float = 300.0
    solicitud_radio_riesgo_metros: float = 250.0

    @property
    def cors_origins_list(self) -> List[str]:
        """Devuelve los orígenes ya separados y limpios."""
        crudo = self.cors_origins.strip()
        if not crudo or crudo == "*":
            return ["*"]
        return [o.strip() for o in crudo.split(",") if o.strip()]

    @field_validator("database_url")
    @classmethod
    def _normalizar_url(cls, valor: str) -> str:
        """Acepta URLs con o sin prefijo de driver de SQLAlchemy."""
        if valor.startswith("postgres://"):
            return valor.replace("postgres://", "postgresql+asyncpg://", 1)
        return valor


@lru_cache
def get_settings() -> Settings:
    """Devuelve una instancia única (cacheada) de la configuración."""
    return Settings()
