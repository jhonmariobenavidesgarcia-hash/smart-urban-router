"""
tests/test_tarifas_y_cuenta.py

Pruebas estáticas de los archivos que se publican tal cual (sin build):
config.js (precios y planes), app.html (login + cuenta) y la ausencia del
registro de actividad descargable. Complementan las pruebas HTTP de /login.
"""

from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
ESTATICO = ROOT / "gui" / "static"


def test_config_publica_la_tarifa_legal_y_los_planes() -> None:
    config = (ESTATICO / "config.js").read_text(encoding="utf-8")
    assert "pasajeUsd: 0.5" in config
    assert "tasaBsPorUsd: 400" in config
    assert '{ id: "mensual", nombre: "Mensual", dias: 30, bs: 9500' in config
    assert '{ id: "trimestral", nombre: "Trimestral", dias: 90, bs: 25650' in config
    assert '{ id: "anual", nombre: "Anual", dias: 365, bs: 91200' in config


def test_gui_exige_login_y_ofrece_cuenta_con_boleto() -> None:
    html = (ESTATICO / "app.html").read_text(encoding="utf-8")
    assert 'id="login-overlay"' in html
    assert 'id="modal-cuenta"' in html
    assert 'id="btn-cuenta"' in html
    assert 'id="boleto-viaje"' in html
    assert "qrcode.min.js" in html
    assert "cuenta.js" in html


def test_no_queda_registro_de_actividad_descargable() -> None:
    html = (ESTATICO / "app.html").read_text(encoding="utf-8")
    assert "Registro de actividad" not in html
    assert "logger.js" not in html
    assert "btn-log" not in html
    assert not (ESTATICO / "logger.js").exists()


def test_cuenta_valida_palabra_y_guarda_datos_personales() -> None:
    html = (ESTATICO / "app.html").read_text(encoding="utf-8")
    js = (ESTATICO / "cuenta.js").read_text(encoding="utf-8")
    for campo in ("nombres", "apellidos", "cedula", "telefono", "correo"):
        assert "cuenta-" + campo in js
    assert "validarPalabra" in js
    assert "validarCedula" in js
    assert "validarTelefono" in js
    assert "validarCorreo" in js
    assert "validarNombrePersona" in js
    assert "RE_CEDULA_VE" in js
    assert "RE_TELEFONO_VE" in js
    assert "RE_TELEFONO_EXT" in js
    assert "RE_CORREO" in js
    assert "trazograph_pase" in js  # comparte el boleto con la landing
    assert "boletoDesbloqueado" in js
    # Se eliminó el autocompletado; ahora la persona escribe sus datos reales.
    assert "btn-autocompletar" not in html
    assert "btn-autocompletar" not in js
    assert 'id="cuenta-cedula-foto"' in html  # foto opcional de la cédula
    assert 'data-target="cuenta-cedula" data-prefijo="V"' in html
    assert "prepararFotoCedula" in js
    # Dos vistas: cuenta/estatus y pase con viajes.
    assert 'id="cuenta-seccion-cuenta"' in html
    assert 'id="cuenta-seccion-boleto"' in html
    assert 'id="cuenta-seccion-viajes"' not in html
    assert 'id="cuenta-seccion-plan"' not in html
    # El QR se muestra directo: no hay textos de "respaldo" ni desbloqueo por clave.
    assert "Desbloquear QR" not in js
    assert "respaldo" not in js.lower()
    assert "aplicarMenu" in js  # el menú refleja el pase sin recargar


def test_registro_y_perfil_guardan_nombres_en_mayusculas() -> None:
    def bloque(ruta: str, inicio: str, fin: str) -> str:
        texto = (ESTATICO / ruta).read_text(encoding="utf-8")
        return texto.split(inicio, 1)[1].split(fin, 1)[0]

    for archivo in ("usuario.js", "cuenta.js"):
        cuerpo = bloque(
            archivo, "function limpiarNombre(valor) {", "return v.slice(0, 50);"
        )
        assert ".toUpperCase()" in cuerpo, archivo

    entrada = bloque(
        "login.js", "function soloLetrasEspacios(valor) {", "slice(0, 50);"
    )
    assert ".toUpperCase()" in entrada

    usuario = (ESTATICO / "usuario.js").read_text(encoding="utf-8")
    migracion = bloque(
        "usuario.js", "function migrarNombresMayusculas() {", "migrarNombresMayusculas();"
    )
    assert ".toUpperCase()" in migracion
    assert "CLAVE_CUENTA" in migracion


def test_migracion_sql_normaliza_cuentas_existentes() -> None:
    sql = (ROOT / "database" / "sql" / "015_nombres_mayusculas.sql").read_text(
        encoding="utf-8"
    )
    assert "UPDATE usuarios" in sql
    assert "UPDATE cuentas_web" in sql
    assert "upper(nombres)" in sql
    assert "upper(apellidos)" in sql


def test_nombres_visibles_se_muestran_en_mayusculas() -> None:
    def bloque(texto: str, inicio: str, fin: str) -> str:
        return texto.split(inicio, 1)[1].split(fin, 1)[0]

    usuario = (ESTATICO / "usuario.js").read_text(encoding="utf-8")
    visible = bloque(
        usuario,
        "function nombreVisibleDesde(nombres, apellidos) {",
        "function nombreVisible(u)",
    )
    assert ".toUpperCase()" in visible

    publico = bloque(
        usuario, "function nombre() {", "// Se conserva para la barra de la landing"
    )
    assert ".toUpperCase()" in publico

    cuenta = (ESTATICO / "cuenta.js").read_text(encoding="utf-8")
    pintado = bloque(cuenta, "function pintarDatos() {", "var cedula =")
    assert 'campo === "nombres"' in pintado
    assert 'campo === "apellidos"' in pintado
    assert "limpiarNombre" in pintado


def test_menu_usuario_vs_menu_consulta() -> None:
    html = (ESTATICO / "app.html").read_text(encoding="utf-8")
    assert 'id="menu-identidad"' in html       # cabecera del usuario
    assert 'id="menu-invitado"' in html        # modo consulta
    assert 'id="btn-crear-cuenta"' in html
    assert 'id="btn-ingresar"' in html
    assert 'id="btn-cuenta"' in html           # único acceso a cuenta/boleto/viajes
    assert 'id="btn-boleto"' not in html       # sin accesos duplicados
    assert 'id="btn-viajes"' not in html
    assert 'id="btn-perfil"' not in html       # "Mi reputación" se eliminó
    assert 'id="chip-usuario-top"' in html
    assert "Modo consulta" in html


def test_login_permite_crear_usuario_y_entrar_como_invitado() -> None:
    html = (ESTATICO / "app.html").read_text(encoding="utf-8")
    assert 'id="registro-form"' in html
    assert 'id="registro-cedula-foto"' in html
    assert 'id="login-demo"' in html            # entrada directa, sin "Rellenar"
    assert 'id="login-invitado"' in html
    assert 'id="registro-usuario"' not in html  # no hay campo "Usuario"
    assert 'id="login-usuario"' not in html
    assert 'id="registro-ejemplo"' not in html
    assert 'id="login-rellenar-demo"' not in html
    assert 'id="registro-nombres"' in html
    assert 'id="registro-apellidos"' in html
    assert 'title="Solo letras y espacios simples."' in html
    assert 'id="registro-cedula"' in html
    assert 'data-target="registro-cedula" data-prefijo="V"' in html
    assert 'data-target="registro-cedula" data-prefijo="E"' in html
    assert 'title="Cédula: 7 u 8 dígitos (desde 1.000.000)."' in html
    assert 'id="registro-tipo-telefono"' in html
    assert 'data-target="registro-telefono" data-prefijo="ve"' in html
    assert 'id="registro-telefono"' in html
    assert 'title="Teléfono venezolano: +58 y 10 dígitos (ej. 412-1234567)."' in html
    assert "gmail\\.com|yahoo\\.com|yahoo\\.es|outlook\\.com|outlook\\.es" in html
    assert "Usa @gmail.com, @yahoo.com, @yahoo.es, @outlook.com o @outlook.es." in html
    login = (ESTATICO / "login.js").read_text(encoding="utf-8")
    assert "trazographUsuario" in login
    assert "iniciarInvitado" in login
    assert "/login" in login

    usuario_js = (ESTATICO / "usuario.js").read_text(encoding="utf-8")
    assert "identificador" in usuario_js       # derivado de nombre + apellido
    assert "nombreVisible" in usuario_js
    assert "datosEjemplo" not in usuario_js
    assert "validarCedula" in usuario_js
    assert "validarTelefono" in usuario_js
    assert "validarCorreo" in usuario_js
    assert "normalizarCedula" in usuario_js
    assert "normalizarTelefono" in usuario_js
    assert "limpiarNombre" in usuario_js
    assert "cedulaPrefijo" in login
    assert "cuenta-cedula-prefijo" in (ESTATICO / "cuenta.js").read_text(encoding="utf-8")
    assert "registro-cedula-prefijo" in html


def test_api_base_de_produccion_apunta_al_backend_de_render() -> None:
    config = (ESTATICO / "config.js").read_text(encoding="utf-8")
    assert '"https://trazograph-api.onrender.com"' in config
    assert 'window.TRAZAGRAPH_API_BASE = esLocal' in config
    for nombre in ("login.js", "usuario.js"):
        js = (ESTATICO / nombre).read_text(encoding="utf-8")
        assert "TRAZAGRAPH_API_BASE" in js
    # cuenta.js no construye URLs: delega en usuario.js ( una sola base ).
    cuenta = (ESTATICO / "cuenta.js").read_text(encoding="utf-8")
    assert "sincronizarPerfilRemoto" in cuenta
    assert '"/cuentas/' not in cuenta


def test_mira_central_ubica_zona_y_parada_sin_gps() -> None:
    html = (ESTATICO / "app.html").read_text(encoding="utf-8")
    js = (ESTATICO / "app.js").read_text(encoding="utf-8")
    css = (ESTATICO / "style.css").read_text(encoding="utf-8")
    for id_html in (
        "mira-reticula", "mira-panel", "mira-zona", "mira-direccion", "mira-parada",
        "btn-mira-confirmar", "btn-mira-paradas", "btn-mira-limpiar",
        "btn-mira-top", "btn-mira-centro", "btn-mira-origen", "btn-mira-destino",
    ):
        assert 'id="' + id_html + '"' in html
    for funcion in (
        "posicionMira", "puntoBajoMira", "zonaBajoMira", "textoDireccionMira",
        "direccionBajoMira", "actualizarMira", "activarMira", "confirmarMira",
        "verParadasMira", "abrirParadasCerca",
    ):
        assert funcion in js
    assert 'mapa.on("move"' in js          # zona y dirección en tiempo real
    assert 'mapa.on("moveend"' in js       # consulta final al soltar
    assert "m.direccion = direccionBajoMira" in js
    assert "mira-coords" not in html       # no se muestran coordenadas
    assert "Coordenadas:" not in html
    assert "Dirección:" in html
    assert "sin GPS" in html
    assert ".mira-reticula" in css
    assert "pointer-events: none" in css   # la retícula no estorba el arrastre


def test_contraste_de_texto_ambos_temas() -> None:
    css = (ESTATICO / "style.css").read_text(encoding="utf-8")
    for token in (
        "--primario-texto", "--azul-texto", "--ambar-texto",
        "--peligro-texto", "--sobre-peligro",
    ):
        assert token in css
    # Modo claro: gris secundario y acentos más oscuros que en modo oscuro.
    bloque_claro = css.split('body[data-tema="claro"]', 1)[1].split("}", 1)[0]
    assert "#526175" in bloque_claro
    assert "#0069A0" in bloque_claro
    assert "#8A4B00" in bloque_claro
    assert "#B3261E" in bloque_claro
    assert "color: var(--sobre-peligro)" in css  # rojo con texto legible


def test_contraste_final_y_orden_visual_con_menu() -> None:
    css = (ESTATICO / "style.css").read_text(encoding="utf-8")
    cuenta_css = (ESTATICO / "cuenta.css").read_text(encoding="utf-8")
    js = (ESTATICO / "app.js").read_text(encoding="utf-8")
    usuario_js = (ESTATICO / "usuario.js").read_text(encoding="utf-8")

    # Superficies casi opacas: el mapa no tiñe textos, chips, avisos ni mira.
    assert "--solido" in css
    bloque_claro = css.split('body[data-tema="claro"]', 1)[1].split("}", 1)[0]
    assert "--solido" in bloque_claro  # se recalcula con la paleta clara
    for selector in (".toast", ".mira-panel", ".chip {", ".menu {"):
        bloque = css.split(selector, 1)[1].split("}", 1)[0]
        assert "var(--solido)" in bloque
    toast_css = css.split(".toast {", 1)[1].split("}", 1)[0]
    assert "font-weight: 700" in toast_css
    assert "top: calc(max(10px, env(safe-area-inset-top)) + var(--top) + 10px)" in toast_css
    assert "z-index: 1100" in toast_css
    assert "bottom: auto" in toast_css
    assert "resumirToast" in js
    assert "color: var(--texto)" in cuenta_css.split(
        ".menu-identidad-datos small", 1)[1].split("}", 1)[0]

    # El subtítulo de la cuenta ya no muestra el identificador ana.gonzalez.
    assert 'escaparHtml(handle()) + " · "' not in usuario_js
    assert 'planActivo() ? "Pase Libre" : "Sin plan"' in usuario_js

    # Con el menú abierto, mira/retícula/chips/zoom ceden el paso.
    assert "body.menu-abierto .mira-panel" in css
    assert "body.menu-abierto .leaflet-top.leaflet-right" in css
    assert "classList.toggle(\"menu-abierto\"" in js


def test_logo_tiene_variante_oscura_por_tema() -> None:
    html = (ESTATICO / "app.html").read_text(encoding="utf-8")
    css = (ESTATICO / "style.css").read_text(encoding="utf-8")

    assert (ESTATICO / "logo-mark-oscuro.png").is_file()
    assert (ESTATICO / "logo-trazograph-oscuro.png").is_file()
    assert "logo-mark-oscuro.png" in html
    assert "logo-claro" in html and "logo-oscuro" in html
    assert "body[data-tema=\"claro\"] .logo-claro" in css
    assert "body[data-tema=\"claro\"] .logo-oscuro" in css


def test_asistente_usa_tarifas_de_config_y_avatar_png() -> None:
    html = (ESTATICO / "app.html").read_text(encoding="utf-8")
    js = (ESTATICO / "app.js").read_text(encoding="utf-8")
    css = (ESTATICO / "style.css").read_text(encoding="utf-8")
    bloque_chat = html.split('id="chat"', 1)[1].split("</section>", 1)[0]

    assert "asistente_avatar.png" in html
    assert (ESTATICO / "asistente_avatar.png").is_file()
    assert "🤖" not in bloque_chat          # ya no hay emoji genérico
    assert "chat-avatar" in bloque_chat
    assert "respuestaTarifaDesdeConfig" in js
    assert "TRAZAGRAPH_TARIFAS" in js
    assert "chat-burbuja-avatar" in js
    assert "chat-burbuja-avatar" in css
    assert "transbordo" in js


def test_landing_toma_precios_y_planes_de_config() -> None:
    html = (ESTATICO / "index.html").read_text(encoding="utf-8")
    for id_html in (
        "precio-mensual", "periodo-mensual", "precio-diario",
        "precio-pase-mensual", "precio-ahorro", "precio-nota-planes",
        "precio-pasaje", "pase-plan", "modal-dias",
    ):
        assert 'id="' + id_html + '"' in html
    assert "config.js" in html

    # El bloque del modal ya no define precios: los lee de la configuración.
    bloque = html.split("/* Estado del servicio", 1)[1]
    assert "var T = window.TRAZAGRAPH_TARIFAS" in bloque
    assert "var DIAS" not in bloque
    assert "PRECIO_BS" not in bloque
    assert "plan: plan.id" in bloque

    config = (ESTATICO / "config.js").read_text(encoding="utf-8")
    assert "T.bs = function" in config
    assert "T.usd = function" in config
    assert "T.planPorId = function" in config

    landing = (ESTATICO / "landing.js").read_text(encoding="utf-8")
    assert "TRAZAGRAPH_TARIFAS" in landing
    assert "pintarPrecios" in landing
    assert "pasajeBs" in landing
    assert "planPorId" in landing


def test_landing_muestra_estado_de_usuario_en_la_barra() -> None:
    html = (ESTATICO / "index.html").read_text(encoding="utf-8")
    assert 'id="nav-invitado"' in html
    assert 'id="nav-guardada"' in html
    assert 'id="nav-logueado"' in html
    assert 'id="nav-user-menu"' in html
    assert "Crear cuenta" in html
    assert "landing.js" in html
    landing = (ESTATICO / "landing.js").read_text(encoding="utf-8")
    assert "tieneCuentaGuardada" in landing
    assert "esUsuario" in landing


def test_scripts_de_acceso_no_tienen_fragmentos_corruptos() -> None:
    """Regresion: un reemplazo incompleto dejo `}~@-]...` y rompio el registro."""
    for nombre in ("login.js", "cuenta.js", "usuario.js", "app.js"):
        js = (ESTATICO / nombre).read_text(encoding="utf-8")
        assert "\n  }~@-" not in js, nombre


def test_cuentas_viven_en_el_backend_y_respaldan_el_pase() -> None:
    """Registro, ingreso y edición deben usar la API centralizada."""
    login = (ESTATICO / "login.js").read_text(encoding="utf-8")
    assert "crearRemoto" in login
    assert "ingresarRemoto" in login
    assert "sin conexión con el servidor" in login.lower()

    usuario = (ESTATICO / "usuario.js").read_text(encoding="utf-8")
    for endpoint in ("/cuentas/registro", "/cuentas/login", "/cuentas/perfil"):
        assert endpoint in usuario
    assert "trazograph_sesion_remota_v1" in usuario
    assert 'guardarJSON("trazograph_pase", pase)' in usuario

    cuenta = (ESTATICO / "cuenta.js").read_text(encoding="utf-8")
    assert "sincronizarPerfilRemoto" in cuenta

    html = (ESTATICO / "app.html").read_text(encoding="utf-8")
    # El patrón permite espacios sobrantes: el backend los normaliza al entrar.
    assert 'id="login-nombre"' in html
    assert 'pattern="\\s*' in html
