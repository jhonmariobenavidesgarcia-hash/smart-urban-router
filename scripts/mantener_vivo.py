#!/usr/bin/env python3
"""Mantiene despierto el backend de Render haciendo una petición periódica.

Render (plan free) duerme el servicio web tras ~15 minutos sin tráfico y la
primera petición siguiente tarda ~30-60 s en arrancar. Este script llama a
``/health`` cada 10 minutos para evitar ese apagón. Ese endpoint además ejecuta
``SELECT 1`` contra Supabase, así que también registra actividad en la BD.

Uso:
    python scripts/mantener_vivo.py              # bucle forever
    python scripts/mantener_vivo.py --once       # una sola petición (prueba)
    python scripts/mantener_vivo.py --interval 540

 Variables de entorno opcionales:
    TRAZAGRAPH_KEEP_ALIVE_URL       (por defecto /health de Render)
    TRAZAGRAPH_KEEP_ALIVE_INTERVAL  (segundos, por defecto 600)

Solo usa la biblioteca estándar de Python.
"""

from __future__ import annotations

import argparse
import datetime as dt
import os
import time
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

URL_POR_DEFECTO = "https://trazograph-api.onrender.com/health"
INTERVALO_POR_DEFECTO = 600  # 10 min < 15 min de inactividad de Render
TIMEOUT_SEGUNDOS = 90        # arranque en frío de Render puede tardar ~60 s
REINTENTO_SEGUNDOS = 60      # si falla, volver a intentar antes


def _hora() -> str:
    return dt.datetime.now().astimezone().strftime("%Y-%m-%d %H:%M:%S %z")


def ping(url: str) -> tuple[int, str, float]:
    """Hace GET a la URL con cache-buster; devuelve (status, cuerpo, segundos)."""
    separador = "&" if "?" in url else "?"
    destino = f"{url}{separador}_={int(time.time())}"
    peticion = Request(
        destino,
        headers={
            "User-Agent": "trazograph-keep-alive/1.0",
            "Cache-Control": "no-cache",
        },
    )
    inicio = time.monotonic()
    with urlopen(peticion, timeout=TIMEOUT_SEGUNDOS) as respuesta:
        cuerpo = respuesta.read(256).decode("utf-8", errors="replace").strip()
        return respuesta.status, cuerpo, time.monotonic() - inicio


def main() -> int:
    analizador = argparse.ArgumentParser(description="Keep-alive de Trazograph")
    analizador.add_argument("--url", help="URL a consultar")
    analizador.add_argument(
        "--interval", type=int, help="Segundos entre peticiones (por defecto 600)"
    )
    analizador.add_argument(
        "--once", action="store_true", help="Hacer una sola petición y salir"
    )
    args = analizador.parse_args()

    url = args.url or os.getenv("TRAZAGRAPH_KEEP_ALIVE_URL", URL_POR_DEFECTO)
    intervalo = args.interval or int(
        os.getenv("TRAZAGRAPH_KEEP_ALIVE_INTERVAL", str(INTERVALO_POR_DEFECTO))
    )
    if intervalo < 30:
        analizador.error("el intervalo debe ser de al menos 30 segundos")

    print(f"[{_hora()}] Iniciando keep-alive -> {url} cada {intervalo}s", flush=True)
    ultimo_fue_ok = False

    while True:
        try:
            estado, cuerpo, segundos = ping(url)
            ultimo_fue_ok = estado == 200
            marca = "OK" if ultimo_fue_ok else "AVISO"
            print(
                f"[{_hora()}] {marca} HTTP {estado} en {segundos:.1f}s {cuerpo}",
                flush=True,
            )
            espera = intervalo if ultimo_fue_ok else REINTENTO_SEGUNDOS
        except HTTPError as exc:
            ultimo_fue_ok = False
            print(f"[{_hora()}] ERROR HTTP {exc.code} {exc.reason}", flush=True)
            espera = REINTENTO_SEGUNDOS
        except (URLError, TimeoutError, OSError) as exc:
            ultimo_fue_ok = False
            print(f"[{_hora()}] ERROR red: {exc}", flush=True)
            espera = REINTENTO_SEGUNDOS

        if args.once:
            return 0 if ultimo_fue_ok else 1
        time.sleep(espera)


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except KeyboardInterrupt:
        print(f"\n[{_hora()}] Detenido por el usuario", flush=True)
        raise SystemExit(0)
