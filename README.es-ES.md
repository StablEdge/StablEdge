<p align="center">
  <img src="docs/images/banner-en.jpg" alt="StablEdge Me: un Agent de IA que de verdad trabaja en tu ordenador" width="880" />
</p>

<p align="center">
  StablEdge Me es un asistente de IA que se ejecuta en tu ordenador. Conecta tus propios modelos y pídele que cambie código, ejecute pruebas, maneje el navegador u organice archivos de Word, Excel y PowerPoint; las tareas grandes se pueden repartir entre sub-Agent para que trabajen en paralelo.<br/>
  No hace falta crear una cuenta de StablEdge: las solicitudes al modelo salen directamente de tu ordenador hacia el proveedor o el modelo local que elijas.
</p>

<p align="center">
  <a href="https://github.com/stabledge/stabledge/releases/latest"><img alt="Release" src="https://img.shields.io/github/v/release/stabledge/stabledge?label=download"></a>
  <a href="LICENSE"><img alt="License" src="https://img.shields.io/badge/license-FSL--1.1--ALv2-blue"></a>
  <img alt="Platforms" src="https://img.shields.io/badge/platforms-Windows%20%7C%20Linux%20%7C%20macOS-lightgrey">
  <img alt="Languages" src="https://img.shields.io/badge/UI%20languages-15-green">
</p>

<p align="center">
  <a href="README.md">English</a> · <a href="README.zh-CN.md">简体中文</a> · <a href="README.zh-TW.md">繁體中文（台灣）</a> · <a href="README.zh-HK.md">繁體中文（香港）</a> · <a href="README.ja-JP.md">日本語</a> · <a href="README.ko-KR.md">한국어</a> · <a href="README.de-DE.md">Deutsch</a> · <a href="README.fr-FR.md">Français</a> · <b>Español</b> · <a href="README.pt-BR.md">Português (Brasil)</a> · <a href="README.ru-RU.md">Русский</a> · <a href="README.ar-EG.md">العربية</a> · <a href="README.bn-BD.md">বাংলা</a> · <a href="README.th-TH.md">ไทย</a> · <a href="README.ms-MY.md">Bahasa Melayu</a>
</p>

<p align="center">
  <img src="docs/images/hero-en.png" alt="Ventana principal de StablEdge Me" width="880" />
</p>

<p align="center">
  <a href="https://www.stabledge.com/en/"><b>Sitio web</b></a> ·
  <a href="https://github.com/stabledge/stabledge/releases/latest"><b>Descargar</b></a> ·
  <a href="#get-started-in-three-steps">Primeros pasos</a> ·
  <a href="#how-it-works">Cómo funciona</a> ·
  <a href="#faq">Preguntas frecuentes</a> ·
  <a href="CONTRIBUTING.md">Participar</a>
</p>

## Por qué usar StablEdge Me

**Tus modelos, tu ordenador.**
Conecta OpenAI, Anthropic, DeepSeek, Qwen, Kimi y otros proveedores, cualquier API compatible con OpenAI o Anthropic, o modelos locales mediante Ollama, vLLM y LM Studio. El núcleo del modelo arranca como proceso local junto a la aplicación, y las solicitudes se envían directamente al proveedor. Las API Key se guardan por defecto en el almacén de credenciales del sistema y nunca entran en el contexto del modelo; además, una API Key solo se envía a la dirección con la que la guardaste, y si la dirección cambia, te pedimos confirmación.

**Escribe código como con un equipo de ingeniería.**
El Agent primero lee todo el repositorio y luego actúa: cambia código, ejecuta compilaciones y pruebas, lee los errores y sigue corrigiendo hasta que pasan. Editor de código y terminal integrados; también hace commits, ramas y resolución de conflictos en Git; cada conversación puede abrir su propio worktree sin tocar los cambios que tienes en marcha. Si fallan GitHub Actions o GitLab CI, lee los registros de fallo, lo corrige y lo vuelve a lanzar. También puede trabajar por SSH en servidores remotos. Pon un archivo de reglas en el proyecto y escribirá código según las convenciones de tu equipo.

**No solo código.**
Archivos, navegador, Word, Excel y PowerPoint también se editan directamente. Cada cambio queda registrado por conversación y se puede deshacer entero o en parte. Las acciones de riesgo te preguntan primero.

**Un Agent, todo un equipo.**
Las tareas grandes se pueden repartir entre sub-Agent en paralelo: los de investigación solo leen y escriben informes; los de acción cambian el código en sus propias ramas de git, sin pisarse unos a otros, y tras la revisión se fusionan de vuelta en tu espacio de trabajo.

**Se amplía a sí mismo.**
Admite Skill, plugins y servidores MCP. El Agent puede escribirte un plugin o un Skill nuevos. Los cambios de código solo se cargan después de que los confirmes, y puedes volver a la versión anterior en cualquier momento.

**Recuerda y encuentra.**
Una base de conocimiento local indexa tus documentos sin subirlos. La memoria a largo plazo guarda tus preferencias y las convenciones de tus proyectos. Las conversaciones se pueden buscar a texto completo y también ejecutar automáticamente a una hora fija.

**Úsalo aunque no estés delante del ordenador.**
Dirige a distancia el ordenador de casa por canales de IM.

**Cuánto gastas, de un vistazo.**
Tokens y costes por día, modelo y conversación. Puedes rellenar los precios tú mismo o pedir al Agent que los rellene según la lista oficial de precios.

## Demostraciones

**Primer arranque: conecta un modelo y empieza a chatear**

<p align="center"><img src="docs/images/demo/1-setup-en.gif" alt="Conectar un modelo en el primer arranque" width="880" /></p>

**Los sub-Agent abren cada uno su rama y cambian código en paralelo, se fusionan tras la revisión**

<p align="center"><img src="docs/images/demo/3-subagents-en.gif" alt="Sub-Agent cambiando código en paralelo" width="880" /></p>

**Resumir en una frase los PDF de facturas en un Excel**

<p align="center"><img src="docs/images/demo/2-office-en.gif" alt="Facturas resumidas en Excel" width="880" /></p>

**Abre el modo de creación de plugins: el Agent se escribe un plugin y solo se carga si lo confirmas**

<p align="center"><img src="docs/images/demo/4-plugin-en.gif" alt="El Agent escribe un plugin" width="880" /></p>

**El Agent abre un navegador para buscar información por ti**

<p align="center"><img src="docs/images/demo/5-browser-en.gif" alt="El Agent maneja el navegador" width="880" /></p>

## Un vistazo

|  |  |
| --- | --- |
| <img src="docs/images/subagents-en.png" alt="Sub-Agent en paralelo" /> **Sub-Agent en paralelo**: cada uno en su rama, se fusiona tras la revisión | <img src="docs/images/agent-office-en.png" alt="El Agent edita Excel" /> **Editar documentos de Office**: directamente en la hoja, cambios visibles celda a celda |
| <img src="docs/images/providers-en.png" alt="Modelos y proveedores" /> **Modelos y proveedores**: conexión guiada, API Key al llavero | <img src="docs/images/usage-en.png" alt="Consumo y coste" /> **Consumo y coste**: por día, modelo y conversación |

## Funciones

**Agent**

- Varias conversaciones y espacios de trabajo de proyecto; las conversaciones pueden enviarse mensajes para colaborar
- Sub-Agent: roles de investigación, consulta rápida y cambio de código, en paralelo en segundo plano, resultados devueltos automáticamente
- Tareas programadas: lanzar automáticamente una ronda de conversación a la hora fijada
- Memoria a largo plazo: preferencias personales, convenciones de proyecto y experiencia guardadas por niveles

**Escribir código**

- Leer todo el repositorio, cambiar código, ejecutar compilaciones y pruebas, leer los errores y seguir corrigiendo
- Editor de código y terminal integrados (PowerShell, CMD, bash); tareas largas en segundo plano con aviso al terminar
- Git: commits, ramas y resolución de conflictos; cada conversación puede abrir un worktree independiente
- Los sub-Agent cambian cada uno en su rama independiente; revisa el diff y fusiona de vuelta al espacio de trabajo
- CI: ver el estado y los registros de fallo de GitHub Actions y GitLab CI, relanzar tras arreglarlo
- Proyectos remotos por SSH: leer y escribir archivos y ejecutar comandos en el servidor
- Archivo de reglas del proyecto: escribir código según tus convenciones; los secretos de los comandos van por variables de entorno y no entran en la conversación

**Trabajar en el ordenador**

- Archivos: leer, escribir, buscar; los cambios se pueden deshacer
- Navegador: el Agent tiene su propio navegador en segundo plano y también puede manejar la página que estás viendo
- Office: leer y escribir directamente Word, Excel y PowerPoint, con instantáneas de versión

**Modelos**

- Locales: Ollama, LM Studio, vLLM, llama.cpp, Xinference, LocalAI
- En la nube: OpenAI, Anthropic, DeepSeek, Qwen, Kimi, Zhipu, Doubao, MiniMax, OpenRouter, y cualquier API compatible con OpenAI o Anthropic (incluidas pasarelas como New API)

- Estadísticas de uso y coste, con precios multidimensionales de entrada, salida, caché, razonamiento, etc.

**Extensiones**

- Skill: integrados para Word, Excel, PowerPoint, PDF, escribir Skill, crear plugins, crear temas, etc.; también se pueden instalar desde una URL, GitHub o un archivo comprimido
- Plugins: pueden tener su propia interfaz y sus propias ventanas
- MCP: conectar cualquier servidor MCP
- Temas: puedes hacer tu propio paquete de temas

**Interfaz**

- 15 idiomas de interfaz
- Varias ventanas, temas claro y oscuro

<a id="get-started-in-three-steps"></a>

## Empezar en tres pasos

1. **Descargar e instalar**: descarga el paquete para tu plataforma desde [Releases](https://github.com/stabledge/stabledge/releases/latest).
2. **Conectar un modelo**: en el asistente del primer arranque elige un proveedor, pega tu API Key y, cuando pase la prueba, elige un modelo predeterminado. Si usas un modelo local, la API Key puede quedar vacía si el servicio local no tiene autenticación activada. La versión de Windows puede que ahora mismo no consiga conectarse a los servicios locales; las versiones de Linux y macOS no tienen este problema.
3. **Dale una tarea**, por ejemplo:
   - «Mira por qué este proyecto no compila, arréglalo y explica bien qué has cambiado»
   - «Resume los PDF de facturas de esta carpeta en un solo Excel, con una hoja por mes»
   - «Investiga los precios de tres competidores y escribe una página de comparación con fuentes»

## ¿Equipo de empresa? Prueba la versión oficial de StablEdge

La versión oficial de StablEdge la operamos nosotros y **solo está dirigida a clientes empresa, no está abierta a particulares**. Cuando la empresa se activa, sus miembros inician sesión y pueden usarla: nosotros conectamos los modelos y la empresa paga de forma centralizada, sin que cada persona tenga que buscar proveedor ni solicitar una API Key. Además incluye funciones de equipo: asignar tareas a empleados de IA, validar en un tablero, colaborar con compañeros, compartir base de conocimiento, panel de administración. El despliegue privado está en planificación; contáctanos si lo necesitas.

<p>
  <a href="https://www.stabledge.com/product/"><b>Conocer la versión oficial</b></a> ·
  <a href="https://www.stabledge.com/download/">Descargar</a> ·
  <a href="mailto:support@stabledge.com">Contáctanos para activarla</a>
</p>

## Plataformas compatibles

| Plataforma | Versión gráfica | Versión terminal (TUI) |
| ------------------------------ | -------------- | ------------------------------- |
| Windows 10 / 11 (x64) | `.exe` | archivo con `-tui` en el nombre, en `.zip` |
| Linux (x64) | `.deb`, `.rpm` | archivo con `-tui` en el nombre, en `.deb` y `.rpm` |
| macOS 12+ (chip Apple, Intel) | `.pkg` | aún no publicado |

- La versión gráfica comprueba las actualizaciones automáticamente y cada paquete de actualización lleva verificación de firma. La versión de terminal todavía no se actualiza automáticamente; para actualizar, descarga la nueva versión.
- En Linux solo se puede instalar una de las dos versiones, la gráfica o la de terminal. Instálala con `sudo apt install ./<file>.deb` o `sudo dnf install ./<file>.rpm`; las dependencias se instalan automáticamente.
- El paquete de Windows sigue siendo la versión de lanzamiento de 0.4.6; los paquetes de Linux y macOS son más recientes y traen algunas correcciones más, consulta las [notas de versión](https://github.com/stabledge/stabledge/releases/tag/v0.4.6).
- El directorio de datos y la entrada del llavero de Me están separados de StablEdge Team, así que ambos pueden instalarse en el mismo ordenador.

<a id="how-it-works"></a>

## Cómo funciona

```mermaid
flowchart LR
  UI["Interfaz<br/>React"] <--> Host["Anfitrión<br/>Rust · Tauri"]
  Host <--> Agent["Motor Agent<br/>Python"]
  Agent --> Core["Núcleo del modelo<br/>proceso local · mh/"]
  Core --> P1["Proveedores en la nube"]
  Core --> P2["Modelos locales"]
  Host --- KC[("Llavero del sistema")]
  Host --- FS[("Archivos · Terminal · Navegador")]
```

- **Anfitrión (Rust)**: todas las operaciones de archivos, terminal y red pasan por él. Se encarga de validar rutas, proteger los directorios del producto, aprobar acciones de riesgo y leer y escribir el llavero; el Agent no puede saltárselo.
- **Motor Agent (Python)**: se encarga de conversaciones, llamadas a herramientas, sub-Agent, memoria y base de conocimiento.
- **Núcleo del modelo (`mh/`)**: unifica las interfaces de los proveedores y calcula el uso y el coste de cada llamada. Solo se ejecuta en tu ordenador; el anfitrión le pasa las API Key y el Agent nunca las ve.

## Privacidad y conexiones

Me no necesita cuenta. Las conversaciones, los archivos, la base de conocimiento y las API Key se quedan en tu ordenador.

Me solo se conecta a estos lugares:

| Conexión | Cuándo | Qué se envía |
| --- | --- | --- |
| Los proveedores de modelos que configuras | En cada llamada al modelo | El contenido de esa petición, enviado directamente al proveedor |
| `github.com` (y los servidores de descarga de GitHub) | Comprobar y descargar actualizaciones | No envía nada sobre ti; solo descarga la lista de actualizaciones, los avisos de actualización y los paquetes de instalación firmados |
| `stabledge.cn` | Comprobar y descargar actualizaciones; dirección de respaldo para China continental, solo se conecta cuando GitHub no responde | Igual que github.com: no envía nada sobre ti; solo descarga la lista de actualizaciones, los avisos de actualización y los paquetes de instalación firmados |
| `stats.stabledge.com` | No se conecta en 0.4.6; desde la próxima versión, como mucho una vez al día | Estadísticas de uso anónimas, ver abajo |
| `stats.stabledge.com` | No se conecta en 0.4.6; desde la próxima versión, solo cuando envías comentarios | Los comentarios que rellenes, ver [PRIVACY.md](PRIVACY.md#feedback-window-notice) |
| `relay.stabledge.com` | Aún no está en línea en 0.4.6 (hasta entonces el móvil solo puede emparejarse en la misma red local; cuando salga, no hará falta actualizar). Solo se conecta tras emparejar un móvil: mientras se empareja o mientras el móvil emparejado está conectado (en ese caso se mantiene una conexión de control). La función de móvil viene activada por defecto; si nunca has emparejado un móvil, no se conecta. | Mensajes entre el móvil y el ordenador, pasando por un relé cifrado que no guarda datos |
| Tu red local (entrante) | Tras emparejar un móvil, siempre que la función de móvil esté activada | Escucha en la red local un puerto TLS que solo pueden usar los móviles emparejados; envía el nombre del ordenador y el contenido de las conversaciones al móvil emparejado |

Si estos servicios no responden (sin red, intranet aislada), Me funciona igual y no muestra error. Si quieres cortar todas las conexiones de móvil, desactiva «Permitir conexión de móviles» en el panel «StablEdge Móvil»; se desconectan todos los móviles al instante y deja de escuchar el puerto de la red local.

La búsqueda web, los Skill de terceros, los canales de chat, los plugins con modelos locales y otras funciones solo se conectan a la dirección correspondiente cuando las usas; la lista completa está en [PRIVACY.md](PRIVACY.md).

### Estadísticas de uso anónimas

**La versión 0.4.6 no envía estadísticas de uso y no tiene ventana de comentarios; ambas llegan en la próxima versión.**

Desde la próxima versión, la aplicación envía como mucho una vez al día estadísticas anónimas, **activadas por defecto y no se pueden desactivar en los ajustes**; las versiones compiladas desde el código fuente también las envían. El contenido es solo: número de instalación aleatorio, tipo de producto, línea de compilación, número de versión, tipo de sistema operativo, arquitectura del procesador, origen del paquete de instalación, si es el primer arranque y el número de versión anterior a la actualización; el país o la región los deduce el servidor a partir de la dirección de red y luego descarta la dirección de red.

**No contiene ningún dato personal**: no recoge cuentas, correos, teléfonos, identificadores de dispositivo, nombre del ordenador, nombre de usuario, información de hardware, archivos, rutas, conversaciones ni nada que escribas.

Nombres de protocolo y ejemplos de los campos, periodo de conservación y cómo tratan los datos los servidores dentro y fuera de China: ver [PRIVACY.md](PRIVACY.md#usage-statistics-fields).

## Hoja de ruta

- [x] Versión gráfica y versión de terminal para Windows y Linux (0.4.6)
- [x] Versión gráfica para macOS (0.4.6)
- [ ] Versión de terminal para macOS
- [ ] Transcripción de voz, generación de imágenes y vídeos, conectando tu propio proveedor (0.4.7)
- [ ] Pequeña aplicación de línea de comandos independiente (no es lo mismo que la versión de terminal)
- [ ] App móvil complementaria (en el ordenador ya se puede emparejar y conectar el móvil y viene activada por defecto; la app móvil aún no se ha publicado)

Si quieres alguna función, abre un [Issue](https://github.com/stabledge/stabledge/issues) y cuéntanoslo.

<a id="faq"></a>

## Preguntas frecuentes

**¿Es software de código abierto?**
Es [Fair Source](https://fair.io): el código fuente es totalmente público, puedes usarlo, modificarlo y redistribuirlo libremente, solo que no puedes usarlo para hacer un producto o servicio comercial que compita con nosotros. Cada versión, dos años después de publicarse, pasa automáticamente a Apache-2.0, que para entonces es una licencia de código abierto estándar.

**¿Se puede usar en una empresa? ¿Hay que pagar?**
Sí, es gratis. El uso interno en una empresa está permitido expresamente por la licencia.

**¿Hay que registrar una cuenta?**
No. Me no tiene sistema de cuentas; lo instalas, conectas un modelo y ya puedes usarlo.

**¿Se puede usar totalmente sin conexión?**
Con modelos locales (Ollama, vLLM, etc.), las conversaciones no necesitan conexión. Solo hace falta conexión para comprobar actualizaciones; 0.4.6 no envía estadísticas de uso, y desde la próxima versión las estadísticas también se enviarán cuando haya conexión.

**¿Son seguras las API Key?**
Las API Key se guardan por defecto en el almacén de credenciales del sistema operativo, no se escriben en archivos de configuración y no entran en el contexto del modelo. Una API Key solo se envía a la dirección que confirmaste al guardarla. Pero esto no es un aislamiento fuerte: los programas que se ejecutan en tu equipo con tu identidad, incluidos los comandos que ejecuta el Agent, en teoría pueden leerlas. Si la versión de terminal de Linux (incluido el modo sin ventana) no encuentra un llavero disponible, o si la sesión de inicio de sesión de Windows no tiene un conjunto de credenciales (por ejemplo, algunas sesiones SSH o WinRM), las API Key se guardan en su lugar en un archivo local sin cifrar; la versión de terminal te lo avisa; ver [PRIVACY.md](PRIVACY.md).

**¿Se puede instalar en el mismo ordenador que la versión Team?**
Sí, los datos de ambas están completamente separados.

## Licencia

StablEdge Me usa la [Functional Source License 1.1 (ALv2 Future License)](LICENSE).

- Puedes usarlo, copiarlo, modificarlo y redistribuirlo para cualquier fin, **con una única excepción, el uso competitivo**: ofrecérselo a otros como producto o servicio comercial, él mismo o algo con funciones sustancialmente iguales.
- El uso propio, el uso interno en la empresa, la enseñanza e investigación no comerciales y los servicios profesionales prestados a licenciatarios están permitidos expresamente.
- **Dos años después de publicarse una versión, esa versión también se ofrece bajo [Apache-2.0](https://www.apache.org/licenses/LICENSE-2.0)**, y desaparece la restricción anterior.

Los archivos de terceros del repositorio (por ejemplo FFmpeg, fuentes, iconos, código de terceros modificado) se licencian según sus propias licencias; no se les aplica FSL ni pasan a Apache-2.0; la lista está en [NOTICE](NOTICE).

Los nombres y logotipos «StablEdge», «StablEdge Me» y «稳定岛» son marcas registradas y quedan fuera del alcance de las licencias anteriores. Las versiones modificadas que distribuyas pueden seguir usando el nombre e iconos de StablEdge si indicas en la página Acerca de, la página de descarga o de tienda y las notas de versión «Basado en StablEdge Me, versión no oficial», pones quién modificó, enlazas a este repositorio y no te presentas como versión oficial. Las condiciones completas están en [TRADEMARKS.md](TRADEMARKS.md).

## Cómo contribuir

Se agradecen los Issue, los pasos para reproducir y las discusiones de diseño. Por ahora **no aceptamos PR todavía**: se abrirá cuando entre en vigor el Contributor License Agreement (CLA). Detalles en [CONTRIBUTING.md](CONTRIBUTING.md).

Si encuentras un problema de seguridad, repórtalo en privado según [SECURITY.md](SECURITY.md), no abras un Issue público.

## Contacto

<img src="docs/images/wechat-qr.png" alt="Código QR de WeChat" width="180" align="right" />

- Sitio web: [www.stabledge.com](https://www.stabledge.com/en/)
- WeChat: escanea el código QR de la derecha para añadir un contacto
- Correo: [iout@live.com](mailto:iout@live.com)
- Dudas y sugerencias: [GitHub Issues](https://github.com/stabledge/stabledge/issues)

<br clear="right" />

## Tendencia de estrellas

<a href="https://star-history.com/#stabledge/stabledge&Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=stabledge/stabledge&type=Date&theme=dark" />
    <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/svg?repos=stabledge/stabledge&type=Date" />
    <img alt="Gráfico de tendencia de estrellas" src="https://api.star-history.com/svg?repos=stabledge/stabledge&type=Date" width="600" />
  </picture>
</a>

## Agradecimientos

StablEdge Me se apoya en estos proyectos: [Tauri](https://tauri.app), [React](https://react.dev), [FastAPI](https://fastapi.tiangolo.com), [LanceDB](https://lancedb.com), [Tantivy](https://github.com/quickwit-oss/tantivy), [Model Context Protocol](https://modelcontextprotocol.io), [FFmpeg](https://ffmpeg.org), [Git for Windows](https://gitforwindows.org).

---

© 2026 杭州外脑知能科技有限公司
