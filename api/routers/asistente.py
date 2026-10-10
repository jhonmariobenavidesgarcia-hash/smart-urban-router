"""
api/routers/asistente.py

Responsabilidad ÚNICA: exponer el asistente conversacional web del sistema
(controladores HTTP). No usa ningún proveedor externo ni modelo en la nube:
es un intérprete de intenciones por reglas/palabras clave sobre una base de
conocimiento (preguntas frecuentes) del dominio TrazoGraph, más la capacidad de
disparar un cálculo de ruta real (incluido el enrutado multinodo) cuando el
cliente ya aportó los nodos de origen/destino.

Endpoints:
    GET  /asistente/faq  -> catálogo de preguntas frecuentes.
    POST /asistente      -> responde una pregunta/instrucción en lenguaje natural.

Diseño testeable: el cálculo de ruta usa el grafo en RAM (`api.state`), por lo
que la suite puede inyectar un grafo de prueba sin PostgreSQL real.
"""

from __future__ import annotations

import unicodedata
from datetime import datetime
from typing import Dict, List, Sequence, Set

from fastapi import APIRouter, HTTPException

from ai.prediccion import es_hora_pico, resumen_estado_red
from api.schemas import AsistenteRequest, AsistenteResponse, FaqItem
from api.state import graph_cache
from core.models import ModoTransporte
from core.solver import DesopoPapeSolver

router = APIRouter(tags=["asistente"])


# ---------------------------------------------------------------------------
# Base de conocimiento (preguntas frecuentes del dominio)
# ---------------------------------------------------------------------------

FAQ: List[dict] = [
    {
        "id": "tarifa",
        "pregunta": "¿Cuánto cuesta el pasaje?",
        "respuesta": (
            "Cada línea de bus por puesto tiene su tarifa en bolívares "
            "(se muestra al elegir la ruta). Se cobra un pasaje por abordaje: "
            "si haces transbordo a otra línea, pagas de nuevo. Caminar es gratis."
        ),
    },
    {
        "id": "seguridad",
        "pregunta": "¿Cómo uso la Ruta Más Segura?",
        "respuesta": (
            "Activa el perfil 🛡️ Segura: el motor penaliza las zonas de cuidado "
            "(sin iluminación, sin pavimento, aisladas) y las rodea cuando puede. "
            "Si el riesgo es inevitable, te avisa con una advertencia."
        ),
    },
    {
        "id": "lineas",
        "pregunta": "¿Qué líneas hay?",
        "respuesta": (
            "Trabajamos con líneas de bus por puesto (MAÑONGO, LA COROMOTO, "
            "CHINITA, SABANETA, entre otras). Consulta el mapa para ver las "
            "líneas cargadas con su trazado y tarifa."
        ),
    },
    {
        "id": "hora_pico",
        "pregunta": "¿A qué hora hay más tranca?",
        "respuesta": (
            "En Maracaibo la hora pico es de 6:00–9:00 y 16:00–19:00 de lunes a "
            "viernes. El panel de estado muestra si ahora mismo es hora pico y "
            "un factor sugerido para estimar el tiempo real de viaje."
        ),
    },
    {
        "id": "reportar",
        "pregunta": "¿Cómo reporto un problema en la vía?",
        "respuesta": (
            "Usa el botón ➕ Reportar del mapa y elige la alerta (palo de agua, "
            "tranca, calle inundada…). Tu reporte geolocalizado ayuda a toda la "
            "comunidad y ajusta el ruteo de las vías afectadas."
        ),
    },
    {
        "id": "parada",
        "pregunta": "¿Puedo pedir una parada nueva?",
        "respuesta": (
            "Sí. Con 📝 Solicitar parada registras una petición ciudadana "
            "(línea deseada, referencia y ubicación) que la comunidad puede "
            "apoyar. También puedes marcar una parada ‘a la voz’ ya existente."
        ),
    },
    {
        "id": "ruta",
        "pregunta": "¿Cómo calculo una ruta?",
        "respuesta": (
            "Toca el mapa para fijar origen y destino (se ajustan a la parada "
            "más cercana) y pulsa Calcular ruta. Puedes añadir vías o paradas "
            "intermedias para forzar el recorrido."
        ),
    },
]


def _normalizar(texto: str) -> str:
    """Minúsculas y sin tildes, para comparar palabras clave de forma robusta."""
    sin_tildes = "".join(
        c
        for c in unicodedata.normalize("NFKD", texto.lower())
        if not unicodedata.combining(c)
    )
    return sin_tildes


# Prioridad de evaluación: de lo más específico a lo más genérico.
_INTENCIONES: List[tuple[str, Sequence[str]]] = [
    ("saludo", ("hola", "buenas", "buenos dias", "buenas tardes", "hey", "que tal")),
    ("ayuda", ("ayuda", "help", "que puedes", "opciones", "como funciona")),
    ("estado", ("estado de la red", "estado", "cuantos nodos", "tamano del grafo")),
    ("hora_pico", ("hora pico", "tranca", "congestion", "trafico", "demora", "cola")),
    ("tarifa", ("tarifa", "cuesta", "precio", "pasaje", "bolivar", "pago", "cobran")),
    ("seguridad", ("segura", "seguro", "peligro", "riesgo", "zona", "asalto", "ladron")),
    ("lineas", ("lineas", "linea", "que buses", "por puesto", "carrito", "que rutas")),
    ("reportar", ("reportar", "reporte", "alerta", "palo de agua", "inundacion")),
    ("parada", ("parada", "a la voz", "solicitar", "nueva parada")),
    ("ruta", ("como llego", "llegar", "ruta", "ir a", "como voy", "camino", "viaje")),
]


def detectar_intencion(texto: str) -> str:
    """Clasifica el texto del usuario en una de las intenciones conocidas."""
    limpio = _normalizar(texto)
    for intencion, palabras in _INTENCIONES:
        if any(palabra in limpio for palabra in palabras):
            return intencion
    return "desconocida"


def _respuesta_faq(intencion: str) -> dict | None:
    for entrada in FAQ:
        if entrada["id"] == intencion:
            return entrada
    return None


_SUGERENCIAS_DEFECTO = [
    "¿Cuánto cuesta el pasaje?",
    "¿A qué hora hay más tranca?",
    "¿Cómo uso la Ruta Más Segura?",
    "¿Puedo pedir una parada nueva?",
]


# ---------------------------------------------------------------------------
# Respuestas que dependen del grafo en RAM
# ---------------------------------------------------------------------------

def _contar_desde_grafo(grafo: dict) -> Dict[str, int]:
    """Conteos del grafo vivos en RAM (sin tocar la base de datos)."""
    aristas = [a for lista in grafo.values() for a in lista]
    lineas: Set[str] = {
        a.nombre_linea for a in aristas if a.nombre_linea is not None
    }
    return {
        "nodos": len(grafo),
        "tramos": len(aristas),
        "lineas": len(lineas),
    }


async def _responder_estado(hora: int, dia_semana: int) -> AsistenteResponse:
    grafo = await graph_cache.get()
    conteos = _contar_desde_grafo(grafo)
    resumen = resumen_estado_red(
        total_nodos=conteos["nodos"],
        total_tramos=conteos["tramos"],
        total_lineas=conteos["lineas"],
        total_paradas_flexibles=0,
        hora=hora,
        dia_semana=dia_semana,
    )
    pico = "sí" if resumen["ahora"]["hora_pico"] else "no"
    respuesta = (
        f"La red tiene {conteos['nodos']} paradas y {conteos['tramos']} tramos "
        f"({conteos['lineas']} líneas). ¿Hora pico ahora? {pico}. "
        f"Factor ETA sugerido: {resumen['factor_eta_sugerido']}."
    )
    return AsistenteResponse(
        intencion="estado", respuesta=respuesta, datos=resumen
    )


def _pasos_humanos(aristas) -> List[str]:
    """Resumen de indicaciones a partir de las aristas de la ruta."""
    pasos: List[str] = []
    for arista in aristas:
        if arista.modo == ModoTransporte.PIE:
            texto = "🚶 Camina"
        elif arista.nombre_linea:
            texto = f"🚌 Toma la línea {arista.nombre_linea}"
        else:
            texto = "🚌 Sube al autobús"
        if not pasos or pasos[-1] != texto:
            pasos.append(texto)
    return pasos or ["📍 Origen y destino en el mismo punto."]


async def _responder_ruta(payload: AsistenteRequest) -> AsistenteResponse:
    if payload.origen_id is None or payload.destino_id is None:
        return AsistenteResponse(
            intencion="ruta",
            respuesta=(
                "Para trazarte la ruta necesito el origen y el destino. "
                "Tócalos en el mapa y vuelve a preguntarme, o dime las vías "
                "intermedias si quieres pasar por algún punto."
            ),
            sugerencias=_SUGERENCIAS_DEFECTO,
        )

    grafo = await graph_cache.get()
    solver = DesopoPapeSolver(grafo)
    puntos = [payload.origen_id, *payload.waypoints, payload.destino_id]
    if len(puntos) > 2:
        resultado = solver.calcular_ruta_multinodo(
            puntos, preferencia_seguridad=payload.preferencia_seguridad
        )
    else:
        resultado = solver.calcular_ruta(
            payload.origen_id,
            payload.destino_id,
            preferencia_seguridad=payload.preferencia_seguridad,
        )

    if not resultado.encontrada:
        return AsistenteResponse(
            intencion="ruta",
            respuesta=(
                "No encontré un camino con esos puntos. Prueba con otras "
                "paradas cercanas o quita algún punto intermedio."
            ),
            sugerencias=_SUGERENCIAS_DEFECTO,
        )

    pasos = _pasos_humanos(resultado.aristas_ruta)
    perfil = "más segura" if payload.preferencia_seguridad else "más rápida"
    respuesta = (
        f"Ruta {perfil}: ~{resultado.distancia_total_min:.1f} min. "
        + " → ".join(pasos)
    )
    return AsistenteResponse(
        intencion="ruta",
        respuesta=respuesta,
        datos={
            "nodos_ruta": resultado.nodos_ruta,
            "distancia_total_min": round(resultado.distancia_total_min, 2),
            "modos_ruta": [a.modo.value for a in resultado.aristas_ruta],
            "perfil": "segura" if payload.preferencia_seguridad else "rapida",
        },
    )


# ---------------------------------------------------------------------------
# Endpoints
# ---------------------------------------------------------------------------

@router.get("/asistente/faq", response_model=List[FaqItem])
async def listar_faq() -> List[FaqItem]:
    """Catálogo de preguntas frecuentes (para los chips del widget de chat)."""
    return [FaqItem(**entrada) for entrada in FAQ]


@router.post("/asistente", response_model=AsistenteResponse)
async def conversar(payload: AsistenteRequest) -> AsistenteResponse:
    """Responde una pregunta o instrucción en lenguaje natural."""
    intencion = detectar_intencion(payload.texto)
    ahora = datetime.now()

    if intencion == "ruta":
        return await _responder_ruta(payload)

    if intencion == "estado":
        return await _responder_estado(ahora.hour, ahora.weekday())

    if intencion in ("saludo", "ayuda"):
        return AsistenteResponse(
            intencion=intencion,
            respuesta=(
                "¡Hola! Soy el asistente de TrazoGraph. Te ayudo a planificar tu "
                "recorrido, entender tarifas y conocer el estado de la red. "
                "¿Qué necesitas?"
            ),
            sugerencias=_SUGERENCIAS_DEFECTO,
        )

    if intencion == "hora_pico":
        pico = es_hora_pico(ahora.hour, ahora.weekday())
        entrada = _respuesta_faq("hora_pico")
        extra = "Ahora mismo SÍ es hora pico." if pico else "Ahora mismo no es hora pico."
        return AsistenteResponse(
            intencion="hora_pico",
            respuesta=f"{entrada['respuesta']} {extra}",
            sugerencias=_SUGERENCIAS_DEFECTO,
        )

    entrada = _respuesta_faq(intencion)
    if entrada is not None:
        return AsistenteResponse(
            intencion=intencion,
            respuesta=entrada["respuesta"],
            sugerencias=_SUGERENCIAS_DEFECTO,
        )

    return AsistenteResponse(
        intencion="desconocida",
        respuesta=(
            "No estoy seguro de haber entendido. Puedo ayudarte con rutas, "
            "tarifas, seguridad, líneas, tráfico, reportes y paradas. "
            "Prueba con una de estas preguntas."
        ),
        sugerencias=_SUGERENCIAS_DEFECTO,
    )
