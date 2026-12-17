<p align="center">
  <img src="docs/images/banner-en.jpg" alt="StablEdge Me: un agente de IA que de verdad hace el trabajo en tu ordenador" width="880" />
</p>

<p align="center">
  Usa tus propios modelos para escribir código, corregir bugs y ejecutar pruebas, además de archivos, navegador y documentos de Office; reparte trabajos grandes entre un equipo de subagentes que trabajan en paralelo en sus propias ramas.<br/>
  Sin cuenta. Tus datos nunca pasan por nuestros servidores.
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
  <a href="CONTRIBUTING.md">Cómo contribuir</a>
</p>

## Por qué StablEdge Me

**Tus modelos, tu máquina.**
Conecta OpenAI, Anthropic, DeepSeek, Qwen, Kimi y otros proveedores, cualquier API compatible con OpenAI o Anthropic, o modelos locales mediante Ollama, vLLM y LM Studio. El núcleo de modelos se ejecuta como un proceso local junto a la aplicación y envía las solicitudes directamente al proveedor. Las claves de API se guardan en el almacén de credenciales del sistema y nunca entran en el contexto del modelo. Cada clave solo se envía a la dirección con la que se guardó; si esa dirección cambia, se te pregunta antes.

**Escribir código como con un equipo de ingeniería.**
El agente lee primero todo el repositorio antes de ponerse en marcha: cambia código, ejecuta compilaciones y pruebas, lee los errores y sigue corrigiendo hasta que pasen. Tiene editor de código y terminal integrados; también hace commits, ramas y resolución de conflictos en Git; cada conversación puede abrir su propio worktree sin tocar tus cambios en curso. Si GitHub Actions o GitLab CI falla, lee los registros de fallo, lo arregla y lo vuelve a ejecutar. También puede trabajar en servidores remotos por SSH. Pon un archivo de reglas en el proyecto y escribirá código según las convenciones de tu equipo.

**Y no solo código.**
Archivos, navegador y archivos de Word, Excel y PowerPoint también se editan directamente. Cada cambio queda registrado por conversación y se puede deshacer total o parcialmente. Las acciones arriesgadas te piden aprobación primero.

**Un agente, todo un equipo.**
Reparte un trabajo grande entre subagentes que trabajan en paralelo. Los investigadores trabajan en solo lectura y escriben informes. Los constructores cambian el código en sus propias ramas de git aisladas, así nunca se pisan, y su trabajo se integra de vuelta en tu espacio de trabajo tras la revisión.

**Se amplía solo.**
Habilidades, plugins y servidores MCP: todo es compatible. El agente puede escribirte un plugin o una habilidad nuevos. Los cambios de código solo se cargan después de que los apruebes, y puedes volver a la versión anterior en cualquier momento.

**Recuerda y encuentra cosas.**
Una base de conocimiento local indexa tus documentos sin subirlos. La memoria a largo plazo guarda tus preferencias y las convenciones de tu proyecto. Las conversaciones son totalmente buscables y se pueden programar para que se ejecuten solas.

**También fuera de tu escritorio.**
Controla tu ordenador de casa a través de canales de IM.

**Sabe lo que gastas.**
Tokens y coste por día, modelo y conversación. Introduce los precios tú mismo o deja que el agente los rellene con la lista oficial de precios del proveedor.

## Demos

**Primer arranque: conecta un modelo y empieza a charlar**

<p align="center"><img src="docs/images/demo/1-setup-en.gif" alt="Conectando un modelo en el primer arranque" width="880" /></p>

**Los subagentes cambian código en paralelo en sus propias ramas y se integran tras la revisión**

<p align="center"><img src="docs/images/demo/3-subagents-en.gif" alt="Subagentes trabajando en paralelo" width="880" /></p>

**Convierte una carpeta de facturas en PDF en un resumen de Excel con una frase**

<p align="center"><img src="docs/images/demo/2-office-en.gif" alt="Facturas resumidas en Excel" width="880" /></p>

**En el modo de creación de plugins, el agente se escribe un plugin a sí mismo, que solo se carga después de que lo apruebes**

<p align="center"><img src="docs/images/demo/4-plugin-en.gif" alt="El agente escribiendo un plugin" width="880" /></p>

**El agente controla un navegador para buscar cosas por ti**

<p align="center"><img src="docs/images/demo/5-browser-en.gif" alt="El agente controlando un navegador" width="880" /></p>

## Un vistazo rápido

|                                                                                                                                                   |                                                                                                                                                                   |
| ------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| <img src="docs/images/subagents-en.png" alt="Subagentes en paralelo" /> **Subagentes en paralelo**: ramas separadas, integradas tras la revisión  | <img src="docs/images/agent-office-en.png" alt="Agente editando Excel" /> **Edición de Office**: cambios hechos directamente en la hoja de cálculo, celda a celda |
| <img src="docs/images/providers-en.png" alt="Modelos y proveedores" /> **Modelos y proveedores**: configuración guiada, las claves van al llavero | <img src="docs/images/usage-en.png" alt="Uso y coste" /> **Uso y coste**: por día, modelo y conversación                                                          |

## Funciones

**Agente**

- Varias conversaciones y espacios de trabajo de proyecto; las conversaciones pueden enviarse mensajes entre sí para colaborar
- Subagentes para investigación, consultas rápidas y cambios de código directos, que se ejecutan en segundo plano en paralelo e informan de vuelta automáticamente
- Tareas programadas que inician una conversación a una hora fija
- Memoria a largo plazo para preferencias personales, convenciones del proyecto y lecciones aprendidas

**Programación**

- Leer todo el repositorio, cambiar código, ejecutar compilaciones y pruebas y seguir corrigiendo hasta que desaparezcan los errores
- Editor de código y terminal integrados (PowerShell, CMD, bash); los trabajos largos se ejecutan en segundo plano y te avisan al terminar
- Git: commits, ramas y resolución de conflictos; cada conversación puede abrir su propio worktree
- Los subagentes cambian código en sus propias ramas; revisa el diff y luego intégralo en tu espacio de trabajo
- CI: consultar el estado y los registros de fallo de GitHub Actions y GitLab CI, y volver a ejecutar tras corregir
- Proyectos remotos por SSH: leer y escribir archivos y ejecutar comandos en un servidor
- Archivo de reglas del proyecto: el código sigue tus convenciones; los secretos que usan los comandos van por variables de entorno y no entran en la conversación

**Trabajo en tu ordenador**

- Archivos: leer, escribir y buscar, con deshacer
- Navegador: el agente tiene su propio navegador en segundo plano y también puede trabajar en la página que estás viendo
- Office: lee y edita archivos de Word, Excel y PowerPoint directamente, con instantáneas de versiones

**Modelos**

- Locales: Ollama, LM Studio, vLLM, llama.cpp, Xinference, LocalAI
- En la nube: OpenAI, Anthropic, DeepSeek, Qwen, Kimi, Zhipu, Doubao, MiniMax, OpenRouter, y cualquier API compatible con OpenAI o Anthropic (incluidas pasarelas como New API)

- Seguimiento de uso y coste con precios separados para entrada, salida, caché y razonamiento

**Extensiones**

- Habilidades: habilidades integradas para Word, Excel, PowerPoint, PDF, escribir habilidades, escribir plugins y crear temas; instala más desde una URL, GitHub o un archivo zip
- Plugins, que pueden tener su propia interfaz y sus propias ventanas
- MCP: conecta cualquier servidor MCP
- Temas: crea tu propio paquete de temas

**Interfaz**

- 15 idiomas de interfaz
- Varias ventanas, temas claro y oscuro

<a id="get-started-in-three-steps"></a>

## Empieza en tres pasos

1. **Instálalo**: descarga el paquete de tu plataforma desde [Releases](https://github.com/stabledge/stabledge/releases/latest).
2. **Conecta un modelo**: en el asistente de primera configuración, elige un proveedor, pega tu clave de API, ejecuta la prueba y elige un modelo predeterminado. Los modelos locales no necesitan clave.
3. **Dale un trabajo**, por ejemplo:
   - "Averigua por qué este proyecto no compila, arréglalo y explica qué has cambiado."
   - "Resume las facturas en PDF de esta carpeta en un único archivo de Excel, una hoja por mes."
   - "Investiga los precios de estos tres competidores y escribe una comparación de una página con fuentes."

## ¿No quieres configurar los modelos tú mismo? Prueba StablEdge

StablEdge es la edición que te gestionamos nosotros, **disponible tanto para empresas como para particulares**. Regístrate y ponte a trabajar: los modelos ya están conectados y se facturan por uso, así que no hay proveedores que elegir ni claves de API que gestionar. También tiene funciones de equipo: asigna tareas a trabajadores de IA, revísalas en un tablero, colabora con compañeros y comparte una base de conocimiento. Las empresas también pueden desplegarla de forma privada.

<p>
  <a href="https://www.stabledge.com/download/"><b>Descargar StablEdge</b></a> ·
  <a href="https://www.stabledge.com/product/">Descubre qué puede hacer</a> ·
  <a href="https://www.stabledge.com/pricing/">Precios</a>
</p>

## Plataformas

| Plataforma                   | Paquete                          | Disponible desde                   |
| ---------------------------- | -------------------------------- | ---------------------------------- |
| Windows 10 / 11 (x64)        | `.exe`                           | 0.4.6                              |
| Linux (x64)                  | `.deb`, `.rpm`                   | 0.4.6                              |
| macOS (Apple silicon, Intel) | `.dmg`                           | se añadirá a la 0.4.6 más adelante |
| Solo terminal (TUI)          | archivos con `-tui` en el nombre | una versión posterior              |

El escritorio comprueba si hay actualizaciones automáticamente y cada actualización se verifica con firma. Me mantiene su directorio de datos y sus entradas del llavero separados de StablEdge Team, así que ambos pueden instalarse en el mismo ordenador.

<a id="how-it-works"></a>

## Cómo funciona

```mermaid
flowchart LR
  UI["Interfaz<br/>React"] <--> Host["Host<br/>Rust · Tauri"]
  Host <--> Agent["Motor del agente<br/>Python"]
  Agent --> Core["Núcleo de modelos<br/>proceso local · mh/"]
  Core --> P1["Proveedores en la nube"]
  Core --> P2["Modelos locales"]
  Host --- KC[("Llavero del sistema")]
  Host --- FS[("Archivos · terminal · navegador")]
```

- **Host (Rust)**: todas las operaciones de archivos, terminal y red pasan por él. Valida las rutas, protege los directorios propios de la aplicación, bloquea las acciones arriesgadas hasta que las apruebas y gestiona el llavero. El agente no puede saltárselo.
- **Motor del agente (Python)**: conversaciones, llamadas a herramientas, subagentes, memoria y la base de conocimiento.
- **Núcleo de modelos (`mh/`)**: una única interfaz sobre todos los proveedores, además del uso y el coste de cada llamada. Solo se ejecuta en tu máquina; el host le pasa las claves de API y el agente nunca las ve.

## Privacidad y acceso a la red

Me no necesita cuenta. Tus conversaciones, archivos, base de conocimiento y claves de API se quedan en tu ordenador.

Me solo se conecta a:

| Dónde                                                 | Cuándo                                                                                                                                                                                                                                                                                                                                                                                                                                  | Qué se envía                                                                                                                                                |
| ----------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Los proveedores de modelos que configures             | En cada llamada al modelo                                                                                                                                                                                                                                                                                                                                                                                                               | Esa solicitud, enviada directamente al proveedor                                                                                                            |
| `github.com` (y los servidores de descarga de GitHub) | Comprobación y descarga de actualizaciones                                                                                                                                                                                                                                                                                                                                                                                              | Nada sobre ti; solo descarga el manifiesto de actualizaciones, el aviso de actualización y el instalador firmado                                            |
| `stabledge.cn`                                        | Comprobación y descarga de actualizaciones; espejo para China continental, que solo se usa cuando no se puede acceder a GitHub                                                                                                                                                                                                                                                                                                          | Igual que github.com: nada sobre ti; solo descarga el manifiesto de actualizaciones, el aviso de actualización y el instalador firmado                      |
| `stats.stabledge.com`                                 | No en la 0.4.6. A partir de la próxima versión: como máximo una vez al día                                                                                                                                                                                                                                                                                                                                                              | Estadísticas de uso anónimas, consulta más abajo                                                                                                            |
| `stats.stabledge.com`                                 | No en la 0.4.6. A partir de la próxima versión: solo cuando envías comentarios                                                                                                                                                                                                                                                                                                                                                          | Los comentarios que escribas, consulta [PRIVACY.md](PRIVACY.md#feedback-window-notice)                                                                      |
| `relay.stabledge.com`                                 | Aún no está en servicio en la 0.4.6 (hasta entonces, el móvil solo se puede emparejar en la misma red local; no hará falta actualizar cuando se active). Solo después de emparejar un móvil: durante el emparejamiento o mientras un móvil emparejado esté conectado (la aplicación mantiene entonces una conexión de control abierta). La función de móvil está activada por defecto; no se conecta nada hasta que emparejas un móvil. | Mensajes entre tu móvil y tu ordenador, a través de un relé cifrado que no guarda datos                                                                     |
| Tu red local (entrante)                               | Después de emparejar un móvil, mientras la función de móvil esté activada                                                                                                                                                                                                                                                                                                                                                               | La aplicación escucha en un puerto TLS que solo pueden usar móviles emparejados, y envía el nombre de tu ordenador y tus conversaciones al móvil emparejado |

Si alguno de estos servicios no está disponible (sin conexión, red aislada), Me sigue funcionando y no muestra errores. Para cortar todas las conexiones de móvil, desactiva "Permitir la conexión de móviles" en el panel "StablEdge para móvil"; todos los móviles se desconectarán al instante y la aplicación dejará de escuchar en el puerto de la red local.

Funciones como la búsqueda web, las habilidades de terceros, los canales de chat y los plugins con modelos locales solo se conectan a sus propias direcciones cuando las usas. La lista completa está en [PRIVACY.md](PRIVACY.md).

### Estadísticas de uso anónimas

**StablEdge Me 0.4.6 no envía estadísticas de uso y no tiene ventana de comentarios. Ambas cosas llegan en la próxima versión.**

A partir de la próxima versión, la aplicación envía como máximo un ping anónimo al día. **Está activado por defecto y no se puede desactivar en Ajustes**; las compilaciones que compiles tú mismo también lo envían. Solo contiene: un ID de instalación aleatorio, producto, línea de compilación, versión, tipo de sistema operativo, arquitectura del procesador, origen del paquete, si es el primer arranque y la versión anterior justo después de una actualización. El servidor deduce el país o la región a partir de la dirección de red y luego descarta la dirección.

**Ningún dato personal**: ni cuentas, ni direcciones de correo electrónico, ni números de teléfono, ni identificadores de dispositivo, ni nombres de ordenador o de usuario, ni identificadores de hardware, ni archivos, rutas, conversaciones ni nada de lo que escribas.

Nombres y ejemplos de los campos del protocolo, periodo de conservación y cómo tratan los datos los servidores dentro y fuera de China: consulta [PRIVACY.md](PRIVACY.md#usage-statistics-fields).

## Hoja de ruta

- [x] Aplicación de escritorio para Windows y Linux (0.4.6)
- [ ] Aplicación de escritorio para macOS (se añadirá a la 0.4.6)
- [ ] Voz a texto, generación de imágenes y vídeo con tus propios proveedores (0.4.7)
- [ ] Herramienta de línea de comandos `seme`
- [ ] TUI solo para terminal
- [ ] Aplicación móvil complementaria (la aplicación de escritorio ya permite emparejar y conectar móviles, y esta función está activada por defecto; la aplicación para móvil todavía no se ha publicado)

¿Falta algo? Cuéntanoslo abriendo una [issue](https://github.com/stabledge/stabledge/issues).

<a id="faq"></a>

## Preguntas frecuentes

**¿Es de código abierto?**
Es [Fair Source](https://fair.io): el código es totalmente público y puedes usarlo, modificarlo y redistribuirlo libremente, siempre que no lo uses para crear un producto o servicio comercial competidor. Dos años después de cada versión, esa versión pasa automáticamente a Apache-2.0, una licencia de código abierto estándar.

**¿Puedo usarlo en el trabajo? ¿Cuesta algo?**
Sí, y es gratis. El uso interno dentro de una empresa está permitido explícitamente por la licencia.

**¿Necesito una cuenta?**
No. Me no tiene cuentas: instálalo, conecta un modelo y listo.

**¿Puede funcionar totalmente sin conexión?**
Con modelos locales (Ollama, vLLM, etc.), las conversaciones no necesitan internet. Solo las comprobaciones de actualizaciones necesitan internet; la 0.4.6 no envía estadísticas de uso y, a partir de la próxima versión, también se envían cuando estás en línea.

**¿Mis claves de API están seguras?**
Las claves se guardan en el almacén de credenciales de tu sistema operativo, nunca en archivos de configuración, y nunca entran en el contexto del modelo. Cada clave solo se envía a la dirección que confirmaste al guardarla. Pero esto no es un aislamiento estricto: los programas que se ejecutan con tu usuario, incluidos los comandos que ejecuta el agente, en principio podrían leer el almacén de credenciales. Si usas Me mediante SSH o WinRM, las claves vuelven a guardarse en archivos de texto plano; consulta [PRIVACY.md](PRIVACY.md).

**¿Puedo instalarlo junto a StablEdge Team?**
Sí. Sus datos se mantienen completamente separados.

## Licencia

StablEdge Me se distribuye bajo la [Functional Source License 1.1, ALv2 Future License](LICENSE).

- Puedes usarlo, copiarlo, modificarlo y redistribuirlo para cualquier fin **excepto un uso competidor (Competing Use)**: ofrecerlo, o algo sustancialmente similar, a otros como producto o servicio comercial.
- El uso personal, el uso interno dentro de tu empresa, la educación e investigación no comerciales y los servicios profesionales para licenciatarios están permitidos explícitamente.
- **Dos años después de cada versión, esa versión también estará disponible bajo [Apache-2.0](https://www.apache.org/licenses/LICENSE-2.0)**, sin la restricción anterior.

Los archivos de terceros de este repositorio (como FFmpeg, fuentes, iconos y código de terceros modificado) se rigen por sus propias licencias. La FSL no se les aplica y no pasan a Apache-2.0. La lista está en [NOTICE](NOTICE).

"StablEdge", "StablEdge Me", "稳定岛" y los logotipos son marcas registradas y no están cubiertos por estas licencias. Las compilaciones modificadas pueden mantener el nombre y el icono de StablEdge si la página Acerca de, la página de descarga o tienda y las notas de la versión indican "Modificado a partir de StablEdge Me — no es una compilación oficial" (Modified from StablEdge Me — not an official build), indican quién hizo los cambios, enlazan a este repositorio y no se presentan como oficiales. Consulta las condiciones completas en [TRADEMARKS.md](TRADEMARKS.md).

## Cómo contribuir

Se agradecen issues, reproducciones y debates de diseño. **Todavía no se aceptan pull requests**; se abrirán cuando nuestro Acuerdo de Licencia de Colaborador (CLA) esté activo. Consulta [CONTRIBUTING.md](CONTRIBUTING.md).

Para informar de un problema de seguridad, sigue [SECURITY.md](SECURITY.md). Por favor, no abras una issue pública.

## Contacto

<img src="docs/images/wechat-qr.png" alt="Código QR de WeChat" width="180" align="right" />

- Sitio web: [www.stabledge.com](https://www.stabledge.com/en/)
- WeChat: escanea el código QR de la derecha
- Correo electrónico: [iout@live.com](mailto:iout@live.com)
- Errores e ideas: [GitHub Issues](https://github.com/stabledge/stabledge/issues)

<br clear="right" />

## Historial de estrellas

<a href="https://star-history.com/#stabledge/stabledge&Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=stabledge/stabledge&type=Date&theme=dark" />
    <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/svg?repos=stabledge/stabledge&type=Date" />
    <img alt="Gráfico del historial de estrellas" src="https://api.star-history.com/svg?repos=stabledge/stabledge&type=Date" width="600" />
  </picture>
</a>

## Agradecimientos

StablEdge Me se apoya en [Tauri](https://tauri.app), [React](https://react.dev), [FastAPI](https://fastapi.tiangolo.com), [LanceDB](https://lancedb.com), [Tantivy](https://github.com/quickwit-oss/tantivy), el [Model Context Protocol](https://modelcontextprotocol.io), [FFmpeg](https://ffmpeg.org) y [Git for Windows](https://gitforwindows.org).

---

© 2026 Hangzhou Wainao Zhineng Technology Co., Ltd (杭州外脑知能科技有限公司)
