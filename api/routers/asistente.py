"""
api/routers/asistente.py

Responsabilidad ÚNICA: exponer el asistente conversacional web del sistema
(controladores HTTP). No usa ningún proveedor externo ni modelo en la nube:
es un intérprete de intenciones por reglas/palabras clave sobre una base de
conocimiento (preguntas frecuentes) del dominio TrazoGraph, más la capacidad de
disparar un cálculo de ruta real (incluido el enrutado multinodo) cuando el
cliente ya aportó los nodos de origen/destino. También guía el procedimiento
completo para planificar un viaje por lenguaje natural.
"""

from __future__ import annotations

import math
import re
import unicodedata
from datetime import datetime
from typing import Dict, List, Optional, Sequence, Set

from fastapi import APIRouter, HTTPException

from ai.prediccion import es_hora_pico, resumen_estado_red
from api.enrich import TARIFA_PASAJE_BS, TARIFA_PASAJE_USD
from api.schemas import AsistenteRequest, AsistenteResponse, FaqItem
from api.state import graph_cache
from core.models import ModoTransporte
from core.solver import DesopoPapeSolver
from database.lugares_catalogo import buscar_lugares

router = APIRouter(tags=["asistente"])


# ---------------------------------------------------------------------------
# Base de conocimiento (preguntas frecuentes del dominio)
# ---------------------------------------------------------------------------


def _usd(valor: float) -> str:
    """US$ 0,50 / US$ 1,00 con coma decimal, sin repetir el símbolo."""
    return "US$ " + f"{valor:,.2f}".replace(",", "·").replace(".", ",").replace("·", ".")


def _bs(valor: float) -> str:
    """Bs 200 / Bs 400 con punto de millar, como en la GUI."""
    return "Bs " + f"{valor:,.0f}".replace(",", "·").replace("·", ".")


def _texto_tarifa(intro: str) -> str:
    """Respuesta canónica: importes tomados de api.enrich, la misma fuente que
    replica gui/static/config.js (TRAZAGRAPH_TARIFAS). Ningún precio suelto."""
    return (
        intro
        + f"Un abordaje en bus o carro por puesto cuesta {_usd(TARIFA_PASAJE_USD)} "
        + f"({_bs(TARIFA_PASAJE_BS)}) por persona. "
        + "Al transbordar a otra línea se suma un nuevo abordaje por cada tramo "
        + "en bus o carro por puesto; caminar entre paradas sigue siendo gratis. "
        + f"Ejemplo: 2 abordajes = {_usd(TARIFA_PASAJE_USD * 2)} "
        + f"({_bs(TARIFA_PASAJE_BS * 2)}). "
        + "Consulta la ruta exacta en el mapa para ver el total acumulado."
    )


FAQ: List[dict] = [
    {
        "id": "tarifa",
        "pregunta": "¿Cuánto cuesta el pasaje?",
        "respuesta": _texto_tarifa(
            "El pasaje base de transporte público es una tarifa legal por persona y abordaje. "
        ),
    },
    {
        "id": "transbordo",
        "pregunta": "¿Cómo se cobra el transbordo?",
        "respuesta": _texto_tarifa(
            "En un transbordo no hay recargo especial: se cuenta otro abordaje. "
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
    ("transbordo", (
        "transbordo", "transbordar", "cambiar de linea", "cambio de linea",
        "otra linea", "cambiar de bus", "dos buses", "dos lineas",
    )),
    ("tarifa", ("tarifa", "cuesta", "precio", "pasaje", "bolivar", "pago", "cobran")),
    ("seguridad", ("segura", "seguro", "peligro", "riesgo", "zona", "asalto", "ladron")),
    ("lineas", ("lineas", "linea", "que buses", "por puesto", "carrito", "que rutas")),
    ("reportar", ("reportar", "reporte", "alerta", "palo de agua", "inundacion")),
    ("plan_viaje", (
        "no se donde estoy",
        "donde estoy",
        "parada mas cercana",
        "parada cercana",
        "cual es la parada",
        "cual parada",
        "ir a",
        "ir hasta",
        "llevarme a",
        "llevarme hasta",
        "me llevan a",
        "como llego a",
        "como voy a",
        "como ir a",
        "como voy",
        "como llego",
        "quiero ir",
        "necesito ir",
        "para ir a",
        "me llevo a",
    )),
    ("parada", (
        "solicitar parada",
        "pedir parada",
        "pedir una parada",
        "solicitar una parada",
        "nueva parada",
        "parada nueva",
        "a la voz",
    )),
    ("ruta", ("calcular ruta", "trazar ruta")),
]


def detectar_intencion(texto: str) -> str:
    """Clasifica el texto del usuario en una de las intenciones conocidas."""
    limpio = _normalizar(texto)

    # Prioridad ABSOLUTA: planificar viaje completo
    plan_keywords = (
        "parada mas cercana",
        "parada cercana",
        "no se donde estoy",
        "donde estoy",
        "ir a",
        "ir hasta",
        "llevarme a",
        "llevarme hasta",
        "me llevan a",
        "como llego a",
        "como voy a",
        "como ir a",
        "como voy",
        "como llego",
        "quiero ir",
        "necesito ir",
        "para ir a",
        "me llevo a",
    )
    if any(p in limpio for p in plan_keywords):
        # Excepción 1: preguntar por la ruta/zona segura sin un destino concreto.
        # "Quiero ir por una zona segura" no es un viaje: es la FAQ de seguridad.
        if any(
            p in limpio
            for p in (
                "zona segura",
                "ruta segura",
                "ruta mas segura",
                "camino seguro",
                "zona peligrosa",
            )
        ) and not any(
            x in limpio
            for x in ("ir a", "ir hasta", "llevarme", "como llego", "como voy", "hasta")
        ):
            return "seguridad"

        # Excepción 2: solo pedir/solicitar parada nueva SIN destino.
        if (
            any(
                x in limpio
                for x in (
                    "solicitar parada",
                    "pedir parada",
                    "pedir una parada",
                    "solicitar una parada",
                    "nueva parada",
                    "parada nueva",
                )
            )
            and not any(x in limpio for x in ("ir a", "ir hasta", "para ir a", "como llego", "como voy", "llevarme"))
        ):
            return "parada"
        return "plan_viaje"

    for intencion, palabras in _INTENCIONES:
        if any(palabra in limpio for palabra in palabras):
            if intencion == "parada" and ("parada mas cercana" in limpio or "parada cercana" in limpio):
                continue
            if intencion == "ruta" and any(x in limpio for x in ("como voy", "como llego", "ir a", "quiero ir", "necesito ir", "llevarme")):
                continue
            return intencion
    return "desconocida"


def _respuesta_faq(intencion: str) -> dict | None:
    for entrada in FAQ:
        if entrada["id"] == intencion:
            return entrada
    return None


_SUGERENCIAS_DEFECTO = [
    "¿Cuánto cuesta el pasaje?",
    "¿Cómo se cobra el transbordo?",
    "¿A qué hora hay más tranca?",
    "¿Cómo uso la Ruta Más Segura?",
    "¿Puedo pedir una parada nueva?",
    "No sé dónde estoy, ¿cuál es la parada más cercana para ir a la URU?",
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
        elif getattr(arista, "nombre_linea", None):
            texto = f"🚌 Toma la línea {arista.nombre_linea}"
        else:
            texto = "🚌 Sube al autobús"
        if not pasos or pasos[-1] != texto:
            pasos.append(texto)
    return pasos or ["📍 Origen y destino en el mismo punto."]


async def _responder_ruta(payload: AsistenteRequest) -> AsistenteResponse:
    if payload.origen_id is None or payload.destino_id is None:
        # Sin nodos: derivar al planificador completo (ubicación + parada más cercana)
        return await _responder_plan_viaje(payload)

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


async def _responder_plan_viaje(payload: AsistenteRequest) -> AsistenteResponse:
    texto = payload.texto
    limpio = _normalizar(texto)
    # Intentar extraer destino tras "ir a/ir hasta/llevarme a/como llego a"
    destino_texto = ""
    for marcador in ("ir hasta", "llevarme a", "como llego a", "como voy a", "ir a", "hasta"):
        if marcador in limpio:
            idx = limpio.find(marcador) + len(marcador)
            destino_texto = texto[idx:].strip().strip("?.!,;:")
            break
    if not destino_texto:
        destino_texto = texto

    # Si incluye origen ("desde X"), priorizar el tramo del destino.
    destino_busqueda = destino_texto
    m_desde = re.search(r"\bdesde\b", _normalizar(destino_busqueda))
    if m_desde:
        posible = destino_busqueda[: m_desde.start()].strip(" ,.;:-")
        if posible:
            destino_busqueda = posible

    lugares = buscar_lugares(destino_busqueda, limite=5)
    if not lugares and destino_busqueda != destino_texto:
        lugares = buscar_lugares(destino_texto, limite=5)
    if not lugares:
        lugares = buscar_lugares(texto, limite=5)
    destino_lugar = lugares[0] if lugares else None

    if payload.lat is None or payload.lon is None:
        if destino_lugar:
            return AsistenteResponse(
                intencion="plan_viaje",
                respuesta=(
                    f"Para ir a {destino_lugar['nombre']}, necesito tu ubicación. "
                    "Comparte tu ubicación (GPS) y te digo cuál es la parada más cercana "
                    "y cómo llegar paso a paso: 'bájate en esta parada' y caminata al destino."
                ),
                sugerencias=_SUGERENCIAS_DEFECTO,
                datos={"destino_lugar": destino_lugar, "necesita_ubicacion": True},
            )
        return AsistenteResponse(
            intencion="plan_viaje",
            respuesta=(
                "No sé dónde estás. Indícame tu ubicación (GPS) y a qué sitio quieres ir "
                "(nombre de lugar o parada). Te diré la parada más cercana y el recorrido."
            ),
            sugerencias=_SUGERENCIAS_DEFECTO,
            datos={"necesita_ubicacion": True},
        )

    # Tenemos ubicación: buscar paradas cercanas
    from database.geo_queries import nodos_cercanos as _nodos_cercanos_geo
    from database.connection import AsyncSessionLocal

    paradas_cercanas = []
    try:
        async with AsyncSessionLocal() as session:
            filas = await _nodos_cercanos_geo(session, lat=payload.lat, lon=payload.lon, radio_metros=1500.0, limite=6)
            paradas_cercanas = filas or []
    except Exception as e:
        print(f"[asistente] Error buscando paradas cercanas: {e}")
        paradas_cercanas = []

    if not paradas_cercanas and not destino_lugar:
        return AsistenteResponse(
            intencion="plan_viaje",
            respuesta=(
                "No pude buscar paradas cerca de tu ubicación ahora mismo. "
                "Usa el botón 'Usar mi ubicación' en el mapa o selecciona una parada manualmente."
            ),
            sugerencias=["Usar mi ubicación", "Ir a la URU", "Ir a Sabaneta Centro"],
            datos={"paradas_cercanas": []},
        )

    if not paradas_cercanas and destino_lugar:
        return AsistenteResponse(
            intencion="plan_viaje",
            respuesta=(
                f"Te ubico cerca de aquí. Encontré {destino_lugar['nombre']} en el mapa. "
                "No pude listar paradas ahora mismo, pero puedes usar 'Calcular ruta' o el botón 'Usar mi ubicación' para guiarte mejor."
            ),
            sugerencias=["Calcular ruta desde mi ubicación", "Ir a la URU"],
            datos={"destino_lugar": destino_lugar, "paradas_cercanas": [], "origen_gps": {"lat": payload.lat, "lon": payload.lon}},
        )

    parada_mas_cercana = paradas_cercanas[0] if paradas_cercanas else None
    dist_cercana = parada_mas_cercana.get("distancia_metros") if parada_mas_cercana else 0

    if destino_lugar:
        paradas_destino = []
        try:
            async with AsyncSessionLocal() as session:
                filas_d = await _nodos_cercanos_geo(session, lat=destino_lugar["lat"], lon=destino_lugar["lon"], radio_metros=4000.0, limite=6)
                paradas_destino = filas_d or []
        except Exception as e:
            print(f"[asistente] Error buscando paradas destino: {e}")
            paradas_destino = []

        resp = (
            f"Te ubico aquí. Parada más cercana: {parada_mas_cercana.get('nombre') if parada_mas_cercana else 'por definir'} "
            f"({dist_cercana:.0f} m). "
            f"Destino: {destino_lugar['nombre']}. "
        )
        if paradas_destino:
            pd = paradas_destino[0]
            resp += (
                f"Para llegar, toma el bus hacia la zona de {pd.get('nombre')} y "
                f"bájate en esta parada: {pd.get('nombre')}. "
                f"Camina {pd.get('distancia_metros', 0):.0f} m hacia {destino_lugar['nombre']}."
            )
        else:
            resp += "Selecciona el origen/destino en el mapa para trazar la ruta completa con indicaciones paso a paso."
        return AsistenteResponse(
            intencion="plan_viaje",
            respuesta=resp,
            sugerencias=[
                "Calcular ruta desde mi ubicación",
                "Ver alternativas de paradas",
                "¿Cuánto cuesta el pasaje?",
            ],
            datos={
                "origen_sugerido": parada_mas_cercana,
                "paradas_cercanas": paradas_cercanas,
                "destino_lugar": destino_lugar,
                "paradas_destino": paradas_destino,
                "origen_gps": {"lat": payload.lat, "lon": payload.lon},
            },
        )

    if parada_mas_cercana:
        resp = (
            f"Parada más cercana a ti: {parada_mas_cercana.get('nombre')} ({dist_cercana:.0f} m). "
            "Dime a qué lugar o parada quieres ir y te ayudo con el recorrido completo."
        )
        return AsistenteResponse(
            intencion="plan_viaje",
            respuesta=resp,
            sugerencias=["Ir a la URU", "Ir a Sabaneta Centro", "Ver paradas cercanas"],
            datos={"origen_sugerido": parada_mas_cercana, "paradas_cercanas": paradas_cercanas, "origen_gps": {"lat": payload.lat, "lon": payload.lon}},
        )

    return AsistenteResponse(
        intencion="plan_viaje",
        respuesta="Dime a qué lugar quieres ir y te ayudo con la ruta.",
        sugerencias=["Ir a la URU", "Ir a Sabaneta Centro"],
        datos={"origen_gps": {"lat": payload.lat, "lon": payload.lon}},
    )


@router.post("/asistente", response_model=AsistenteResponse)
async def conversar(payload: AsistenteRequest) -> AsistenteResponse:
    """Responde una pregunta o instrucción en lenguaje natural."""
    try:
        intencion = detectar_intencion(payload.texto)
        ahora = datetime.now()

        # Si el cliente ya aportó origen y destino (por ejemplo, elegidos en el
        # mapa), calculamos la ruta aunque el texto diga "cómo llego": antes se
        # ignoraban los nodos y se volvía a pedir la ubicación.
        if (
            intencion in ("ruta", "plan_viaje")
            and payload.origen_id is not None
            and payload.destino_id is not None
        ):
            try:
                return await _responder_ruta(payload)
            except Exception as e:
                print(f"[asistente] Error en ruta: {e}")
                return await _responder_plan_viaje(payload)

        if intencion == "plan_viaje":
            return await _responder_plan_viaje(payload)

        if intencion == "ruta":
            return await _responder_plan_viaje(payload)

        if intencion == "parada":
            return AsistenteResponse(
                intencion="parada",
                respuesta=(
                    "Sí. Con 📝 Solicitar parada registras una petición ciudadana "
                    "(línea deseada, referencia y ubicación) que la comunidad puede apoyar. "
                    "También puedes marcar una parada ‘a la voz’ ya existente."
                ),
                sugerencias=["Ir a la URU", "No sé dónde estoy, parada más cercana para ir a la URU"],
            )

        if intencion == "estado":
            try:
                return await _responder_estado(ahora.hour, ahora.weekday())
            except Exception as e:
                print(f"[asistente] Error en estado: {e}")
                return AsistenteResponse(intencion="estado", respuesta="No puedo consultar el estado ahora mismo.", sugerencias=_SUGERENCIAS_DEFECTO)

        if intencion in ("saludo", "ayuda"):
            return AsistenteResponse(
                intencion=intencion,
                respuesta=(
                    "¡Hola! Soy el asistente de TrazoGraph. Te ayudo a planificar tu "
                    "recorrido, entender tarifas y conocer el estado de la red. "
                    "¿Dónde estás y a dónde quieres ir?"
                ),
                sugerencias=_SUGERENCIAS_DEFECTO,
            )

        if intencion == "hora_pico":
            try:
                pico = es_hora_pico(ahora.hour, ahora.weekday())
                entrada = _respuesta_faq("hora_pico")
                extra = "Ahora mismo SÍ es hora pico." if pico else "Ahora mismo no es hora pico."
                return AsistenteResponse(
                    intencion="hora_pico",
                    respuesta=f"{entrada['respuesta']} {extra}",
                    sugerencias=_SUGERENCIAS_DEFECTO,
                )
            except Exception as e:
                print(f"[asistente] Error en hora_pico: {e}")
                entrada = _respuesta_faq("hora_pico")
                if entrada:
                    return AsistenteResponse(intencion="hora_pico", respuesta=entrada["respuesta"], sugerencias=_SUGERENCIAS_DEFECTO)

        entrada = _respuesta_faq(intencion)
        if entrada is not None:
            return AsistenteResponse(
                intencion=intencion,
                respuesta=entrada["respuesta"],
                sugerencias=_SUGERENCIAS_DEFECTO,
            )

        if intencion == "desconocida":
            return AsistenteResponse(
                intencion="desconocida",
                respuesta=(
                    "Lo siento, no cuento con esa información en este momento. "
                    "Puedo ayudarte con rutas, paradas, tarifas, transbordos o alertas en Maracaibo."
                ),
                sugerencias=_SUGERENCIAS_DEFECTO,
            )

        return await _responder_plan_viaje(payload)
    except Exception as e:
        print(f"[asistente] Error general: {e}")
        import traceback
        traceback.print_exc()
        return AsistenteResponse(
            intencion="plan_viaje",
            respuesta="Hubo un problema al procesar tu solicitud. Puedo ayudarte si me dices a dónde quieres ir y activas tu ubicación.",
            sugerencias=["Ir a la URU", "Activar mi ubicación"],
        )
