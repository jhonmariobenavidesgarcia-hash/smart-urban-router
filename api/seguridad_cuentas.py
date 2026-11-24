"""
api/seguridad_cuentas.py

Hash de contraseñas con PBKDF2-HMAC-SHA256 usando solo la biblioteca estándar.
Cada cuenta recibe una sal aleatoria distinta; el formato guardado es:

    pbkdf2_sha256$<iteraciones>$<sal en base64>$<digest en base64>

No se guarda ninguna contraseña en claro. La comparación es de tiempo constante.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import secrets

ALGORITMO = "pbkdf2_sha256"
ITERACIONES = 210_000


def hash_clave(clave: str) -> str:
    """Devuelve un hash con sal para almacenar en la base de datos."""
    sal = secrets.token_bytes(16)
    digest = hashlib.pbkdf2_hmac(
        "sha256", clave.encode("utf-8"), sal, ITERACIONES
    )
    return "$".join(
        (
            ALGORITMO,
            str(ITERACIONES),
            base64.b64encode(sal).decode("ascii"),
            base64.b64encode(digest).decode("ascii"),
        )
    )


def verificar_clave(clave: str, guardado: str | None) -> bool:
    """Comprueba una clave contra el hash guardado, sin filtrar el secreto."""
    if not guardado:
        return False
    try:
        algoritmo, iteraciones_txt, sal_txt, digest_txt = guardado.split("$")
        if algoritmo != ALGORITMO:
            return False
        iteraciones = int(iteraciones_txt)
        if iteraciones < 100_000 or iteraciones > 1_000_000:
            return False
        sal = base64.b64decode(sal_txt, validate=True)
        esperado = base64.b64decode(digest_txt, validate=True)
    except (ValueError, TypeError):
        return False

    calculado = hashlib.pbkdf2_hmac(
        "sha256", clave.encode("utf-8"), sal, iteraciones
    )
    return hmac.compare_digest(calculado, esperado)


def hash_token(token: str) -> str:
    """Huella del token de sesión; el token en claro solo vive en el navegador."""
    return hashlib.sha256(token.encode("utf-8")).hexdigest()
