"""
api/validacion_cuentas.py

Validación en servidor de los datos de cuenta. Refleja las reglas que ya tiene
la interfaz (gui/static/usuario.js) para que PC y celular vean los mismos
mensajes y no se acepten datos inválidos aunque se llame a la API directamente.
"""

from __future__ import annotations

import re
import unicodedata
from typing import Any

_LETRAS = r"A-Za-zÁÉÍÓÚÜÑáéíóúüñ"
_RE_NOMBRE = re.compile(rf"^[{_LETRAS}]+(?: [{_LETRAS}]+)*$")
_RE_CEDULA = re.compile(r"^[VE]-[1-9]\d{6,7}$")
_RE_TELEFONO_VE = re.compile(r"^(?:412|414|424|416|426|2\d\d)\d{7}$")
_RE_TELEFONO_EXT = re.compile(r"^\+\d{8,15}$")
_RE_CORREO = re.compile(
    r"^[A-Za-z0-9](?:[A-Za-z0-9._%+-]{0,62}[A-Za-z0-9])?"
    r"@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,}$"
)
_CORREO_PERMITIDO = set("abcdefghijklmnopqrstuvwxyz0123456789.!#$%&'*+/=?^_`{|}~@-")

# Debe coincidir EXACTAMENTE con window.TRAZAGRAPH_CORREO.dominios en
# gui/static/config.js. No se acepta "correo institucional": la GUI y la API
# usan la misma lista de dominios.
DOMINIOS_CORREO_PERMITIDOS = frozenset(
    {"gmail.com", "yahoo.com", "yahoo.es", "outlook.com", "outlook.es"}
)
MENSAJE_CORREO_INVALIDO = (
    "Correo inválido. Usa @gmail.com, @yahoo.com, @yahoo.es, "
    "@outlook.com o @outlook.es."
)


def normalizar(texto: Any) -> str:
    """Igual que usuario.js: sin tildes, minúsculas y solo letras/dígitos."""
    bruto = unicodedata.normalize("NFD", str(texto if texto is not None else ""))
    sin_tildes = "".join(c for c in bruto if unicodedata.category(c) != "Mn")
    return re.sub(r"[^a-z0-9]", "", sin_tildes.lower())


def normalizar_nombre_completo(*partes: Any) -> str:
    """Clave de búsqueda: sin tildes, minúsculas y espacios colapsados."""
    texto = " ".join(str(p or "") for p in partes)
    descompuesto = unicodedata.normalize("NFKD", texto)
    sin_tildes = "".join(c for c in descompuesto if not unicodedata.combining(c))
    return re.sub(r"\s+", " ", sin_tildes).strip().lower()[:240]


def primer_token(texto: Any) -> str:
    limpio = str(texto if texto is not None else "").strip()
    palabras = limpio.split()
    return palabras[0] if palabras else ""


def limpiar_nombre(valor: Any) -> str:
    """Limpia y deja TODOS los nombres y apellidos en mayúsculas."""
    bruto = re.sub(rf"[^{_LETRAS} ]+", "", str(valor if valor is not None else ""))
    return re.sub(r"\s{2,}", " ", bruto).strip().upper()[:50]


def validar_nombre_persona(valor: Any, etiqueta: str) -> str:
    """Valida y devuelve el nombre ya normalizado en mayúsculas."""
    limpio = re.sub(r"\s+", " ", str(valor if valor is not None else "").strip())
    if len(limpio) < 2:
        raise ValueError(f"Escribe {etiqueta} (mínimo 2 letras).")
    if len(limpio) > 50:
        raise ValueError(f"{etiqueta.capitalize()}: máximo 50 caracteres.")
    if not _RE_NOMBRE.fullmatch(limpio):
        raise ValueError(f"{etiqueta.capitalize()}: solo letras y espacios simples.")
    return limpio.upper()


def normalizar_cedula(valor: Any, prefijo: Any = None) -> str:
    raw = str(valor if valor is not None else "").upper()
    p = str(prefijo if prefijo is not None else "").upper()
    if p not in ("V", "E"):
        p = "E" if raw.startswith("E") else "V"
    digitos = re.sub(r"\D", "", raw)[:8]
    return f"{p}-{digitos}"


def validar_cedula(valor: Any, prefijo: Any = None) -> str:
    cedula = normalizar_cedula(valor, prefijo)
    if not cedula or cedula in ("V-", "E-"):
        raise ValueError("Escribe tu cédula.")
    if not _RE_CEDULA.fullmatch(cedula):
        raise ValueError(
            "Cédula inválida. Usa V- o E- y 7 u 8 dígitos (desde 1.000.000)."
        )
    numero = int(cedula[2:])
    if numero < 1_000_000 or numero > 99_999_999:
        raise ValueError("Cédula inválida: debe ser desde 1.000.000 en adelante.")
    return cedula


def normalizar_telefono(valor: Any, tipo: str = "ve") -> str:
    raw = str(valor if valor is not None else "").strip()
    if tipo == "extranjero":
        extendido = re.sub(r"[^\d+]", "", raw)
        if not extendido.startswith("+"):
            extendido = "+" + extendido.replace("+", "")
        return "+" + re.sub(r"\D", "", extendido[1:])[:15]
    digitos = re.sub(r"\D", "", raw)
    if len(digitos) == 12 and digitos.startswith("58"):
        digitos = digitos[2:]
    if len(digitos) == 11 and digitos.startswith("0"):
        digitos = digitos[1:]
    return digitos[:10]


def validar_telefono(valor: Any, tipo: str = "ve") -> str:
    telefono = normalizar_telefono(valor, tipo)
    if not telefono or (tipo == "extranjero" and telefono == "+"):
        return ""
    if tipo == "extranjero":
        if not _RE_TELEFONO_EXT.fullmatch(telefono):
            raise ValueError("Teléfono extranjero inválido. Usa + y 8 a 15 dígitos.")
    elif not _RE_TELEFONO_VE.fullmatch(telefono):
        raise ValueError(
            "Teléfono venezolano inválido: +58 y 10 dígitos (ej. 4121234567)."
        )
    return telefono


def normalizar_correo(valor: Any) -> str:
    bruto = str(valor if valor is not None else "").lower()
    return "".join(c for c in bruto if c in _CORREO_PERMITIDO)[:120]


def validar_correo(valor: Any) -> str:
    correo = normalizar_correo(valor)
    if not correo:
        raise ValueError("Escribe tu correo de verificación.")
    if len(correo) > 120:
        raise ValueError("Correo inválido: máximo 120 caracteres.")
    if not _RE_CORREO.fullmatch(correo):
        raise ValueError(MENSAJE_CORREO_INVALIDO)
    if correo.rpartition("@")[2] not in DOMINIOS_CORREO_PERMITIDOS:
        raise ValueError(MENSAJE_CORREO_INVALIDO)
    return correo


def validar_contrasena(valor: Any) -> str:
    clave = str(valor if valor is not None else "")
    if len(clave) < 4 or len(clave) > 60:
        raise ValueError("La contraseña debe tener entre 4 y 60 caracteres.")
    return clave


def validar_palabra(
    valor: Any,
    nombres: str,
    apellidos: str,
    cedula: str,
    telefono: str,
    correo: str,
) -> str:
    palabra = normalizar(valor)
    if len(palabra) < 4:
        raise ValueError("La palabra de seguridad debe tener al menos 4 caracteres.")
    if palabra.isdigit():
        raise ValueError("No uses solo números como palabra de seguridad.")
    if re.search(r"(?:19|20)\d{2}", palabra):
        raise ValueError("No uses años ni fechas de nacimiento.")
    prohibidas: list[str] = [
        nombres, apellidos, cedula, telefono, str(correo or "").split("@")[0]
    ]
    prohibidas.extend(str(nombres or "").split())
    prohibidas.extend(str(apellidos or "").split())
    for token in prohibidas:
        normalizado = normalizar(token)
        if len(normalizado) >= 4 and (
            normalizado in palabra or palabra in normalizado
        ):
            raise ValueError(
                "La palabra no puede contener tu nombre, apellido, cédula, "
                "teléfono ni correo."
            )
    return str(valor if valor is not None else "")


def derivar_usuario(nombres: str, apellidos: str) -> str:
    """Primer nombre + primer apellido sin tildes ni símbolos, como en la GUI."""
    nombre = normalizar(primer_token(nombres))
    apellido = normalizar(primer_token(apellidos))
    if nombre and apellido:
        return f"{nombre}.{apellido}"
    return nombre or apellido


def derivar_de_login(texto: Any) -> str:
    """Acepta 'Ana González', 'ana.gonzalez', 'ANA GONZALEZ', etc."""
    limpio = re.sub(r"\s+", " ", str(texto if texto is not None else "").strip())
    if not limpio:
        raise ValueError("Escribe tus nombres y apellidos.")
    partes = limpio.split(" ")
    if len(partes) >= 2:
        usuario = derivar_usuario(partes[0], partes[1])
        if usuario:
            return usuario
    if "." in limpio and " " not in limpio:
        trozos = [normalizar(p) for p in limpio.split(".") if p]
        if len(trozos) >= 2 and all(trozos[:2]):
            return ".".join(trozos[:2])
    return normalizar(limpio)


_CAMPOS_PASE = {
    "code", "emitido", "expira", "uid", "plan", "metodo", "token", "bs", "dias"
}


def sanitizar_pase(pase: Any) -> dict:
    """Conserva solo el formato que ya produce la landing/cuenta.js."""
    if not isinstance(pase, dict):
        return {}
    limpio: dict[str, Any] = {}
    for clave, valor in pase.items():
        if clave in _CAMPOS_PASE and isinstance(valor, (str, int, float, bool)):
            if len(str(valor)) <= 500:
                limpio[clave] = valor
    return limpio
