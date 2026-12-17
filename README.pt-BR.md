<p align="center">
  <img src="docs/images/banner-en.jpg" alt="StablEdge Me: um agente de IA que realmente faz o trabalho no seu computador" width="880" />
</p>

<p align="center">
  Use seus próprios modelos para escrever código, corrigir bugs e rodar testes, além de arquivos, navegador e documentos do Office; divida trabalhos grandes entre uma equipe de subagentes que trabalham em paralelo em seus próprios branches.<br/>
  Sem conta. Seus dados nunca passam pelos nossos servidores.
</p>

<p align="center">
  <a href="https://github.com/stabledge/stabledge/releases/latest"><img alt="Release" src="https://img.shields.io/github/v/release/stabledge/stabledge?label=download"></a>
  <a href="LICENSE"><img alt="License" src="https://img.shields.io/badge/license-FSL--1.1--ALv2-blue"></a>
  <img alt="Platforms" src="https://img.shields.io/badge/platforms-Windows%20%7C%20Linux%20%7C%20macOS-lightgrey">
  <img alt="Languages" src="https://img.shields.io/badge/UI%20languages-15-green">
</p>

<p align="center">
  <a href="README.md">English</a> · <a href="README.zh-CN.md">简体中文</a> · <a href="README.zh-TW.md">繁體中文（台灣）</a> · <a href="README.zh-HK.md">繁體中文（香港）</a> · <a href="README.ja-JP.md">日本語</a> · <a href="README.ko-KR.md">한국어</a> · <a href="README.de-DE.md">Deutsch</a> · <a href="README.fr-FR.md">Français</a> · <a href="README.es-ES.md">Español</a> · <b>Português (Brasil)</b> · <a href="README.ru-RU.md">Русский</a> · <a href="README.ar-EG.md">العربية</a> · <a href="README.bn-BD.md">বাংলা</a> · <a href="README.th-TH.md">ไทย</a> · <a href="README.ms-MY.md">Bahasa Melayu</a>
</p>

<p align="center">
  <img src="docs/images/hero-en.png" alt="Janela principal do StablEdge Me" width="880" />
</p>

<p align="center">
  <a href="https://www.stabledge.com/en/"><b>Site</b></a> ·
  <a href="https://github.com/stabledge/stabledge/releases/latest"><b>Baixar</b></a> ·
  <a href="#get-started-in-three-steps">Primeiros passos</a> ·
  <a href="#how-it-works">Como funciona</a> ·
  <a href="#faq">Perguntas frequentes</a> ·
  <a href="CONTRIBUTING.md">Como contribuir</a>
</p>

## Por que o StablEdge Me

**Seus modelos, sua máquina.**
Conecte OpenAI, Anthropic, DeepSeek, Qwen, Kimi e outros provedores, qualquer API compatível com OpenAI ou Anthropic, ou modelos locais via Ollama, vLLM e LM Studio. O núcleo de modelos roda como um processo local junto com o aplicativo e envia as requisições direto ao provedor. As chaves de API ficam no armazenamento de credenciais do sistema e nunca entram no contexto do modelo. Cada chave só é enviada para o endereço com que foi salva; se esse endereço mudar, você é consultado antes.

**Escrever código como ter uma equipe de engenharia.**
O agente lê todo o repositório antes de começar: altera código, roda builds e testes, lê os erros e continua corrigindo até passar. Tem editor de código e terminal integrados; também faz commits, branches e resolução de conflitos no Git; cada conversa pode abrir seu próprio worktree sem tocar nas suas alterações em andamento. Se o GitHub Actions ou o GitLab CI falhar, ele lê os logs de falha, corrige e roda de novo. Também pode trabalhar em servidores remotos via SSH. Coloque um arquivo de regras no projeto e ele escreve código seguindo as convenções da sua equipe.

**E não só código.**
Arquivos, navegador e arquivos do Word, Excel e PowerPoint também podem ser editados diretamente. Cada alteração fica registrada por conversa e pode ser desfeita por inteiro ou em parte. Ações arriscadas pedem sua aprovação primeiro.

**Um agente, uma equipe inteira.**
Divida um trabalho grande entre subagentes rodando em paralelo. Pesquisadores trabalham somente em leitura e escrevem relatórios. Construtores alteram código em seus próprios branches do git isolados, então nunca sobrescrevem o trabalho um do outro, e o trabalho é mesclado de volta ao seu espaço de trabalho após a revisão.

**Ele se expande sozinho.**
Habilidades, plugins e servidores MCP são todos compatíveis. O agente pode escrever um novo plugin ou habilidade para você. Alterações de código só são carregadas depois que você aprova, e você pode voltar à versão anterior a qualquer momento.

**Ele lembra e encontra coisas.**
Uma base de conhecimento local indexa seus documentos sem enviá-los. A memória de longo prazo guarda suas preferências e convenções de projeto. As conversas são totalmente pesquisáveis e podem ser executadas de forma agendada.

**Também longe da sua mesa.**
Controle seu computador de casa por canais de IM.

**Saiba quanto você gasta.**
Tokens e custo por dia, modelo e conversa. Informe os preços você mesmo ou deixe o agente preenchê-los a partir da lista oficial de preços do provedor.

## Demos

**Primeira execução: conecte um modelo e comece a conversar**

<p align="center"><img src="docs/images/demo/1-setup-en.gif" alt="Conectando um modelo na primeira execução" width="880" /></p>

**Subagentes alteram código em paralelo em seus próprios branches, mesclados após a revisão**

<p align="center"><img src="docs/images/demo/3-subagents-en.gif" alt="Subagentes trabalhando em paralelo" width="880" /></p>

**Transforme uma pasta de faturas em PDF em um resumo no Excel com uma frase**

<p align="center"><img src="docs/images/demo/2-office-en.gif" alt="Faturas resumidas no Excel" width="880" /></p>

**No modo de criação de plugins, o agente escreve um plugin para si mesmo, carregado só depois que você aprova**

<p align="center"><img src="docs/images/demo/4-plugin-en.gif" alt="O agente escrevendo um plugin" width="880" /></p>

**O agente controla um navegador para pesquisar coisas para você**

<p align="center"><img src="docs/images/demo/5-browser-en.gif" alt="O agente controlando um navegador" width="880" /></p>

## Uma olhada rápida

|                                                                                                                                                  |                                                                                                                                                         |
| ------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| <img src="docs/images/subagents-en.png" alt="Subagentes em paralelo" /> **Subagentes em paralelo**: branches separados, mesclados após a revisão | <img src="docs/images/agent-office-en.png" alt="Agente editando o Excel" /> **Edição de Office**: alterações feitas direto na planilha, célula a célula |
| <img src="docs/images/providers-en.png" alt="Modelos e provedores" /> **Modelos e provedores**: configuração guiada, chaves vão para o chaveiro  | <img src="docs/images/usage-en.png" alt="Uso e custo" /> **Uso e custo**: por dia, modelo e conversa                                                    |

## Recursos

**Agente**

- Várias conversas e espaços de trabalho de projeto; conversas podem trocar mensagens entre si para colaborar
- Subagentes para pesquisa, consultas rápidas e alterações de código na prática, rodando em segundo plano em paralelo e relatando de volta automaticamente
- Tarefas agendadas que iniciam uma conversa em um horário definido
- Memória de longo prazo para preferências pessoais, convenções de projeto e lições aprendidas

**Programação**

- Ler todo o repositório, alterar código, rodar builds e testes e continuar corrigindo até os erros sumirem
- Editor de código e terminal integrados (PowerShell, CMD, bash); trabalhos longos rodam em segundo plano e avisam quando terminam
- Git: commits, branches e resolução de conflitos; cada conversa pode abrir seu próprio worktree
- Subagentes alteram código em seus próprios branches; revise o diff e depois mescle de volta ao seu espaço de trabalho
- CI: ver o status e os logs de falha do GitHub Actions e do GitLab CI e rodar de novo depois de corrigir
- Projetos remotos via SSH: ler e gravar arquivos e executar comandos em um servidor
- Arquivo de regras do projeto: o código segue suas convenções; segredos usados pelos comandos vêm de variáveis de ambiente e não entram na conversa

**Trabalhando no seu computador**

- Arquivos: ler, gravar e pesquisar, com desfazer
- Navegador: o agente tem seu próprio navegador em segundo plano e também pode trabalhar na página que você está vendo
- Office: leia e edite arquivos do Word, Excel e PowerPoint diretamente, com instantâneos de versão

**Modelos**

- Locais: Ollama, LM Studio, vLLM, llama.cpp, Xinference, LocalAI
- Na nuvem: OpenAI, Anthropic, DeepSeek, Qwen, Kimi, Zhipu, Doubao, MiniMax, OpenRouter, além de qualquer API compatível com OpenAI ou Anthropic (incluindo gateways como o New API)

- Acompanhamento de uso e custo com entrada, saída, cache e raciocínio precificados separadamente

**Extensões**

- Habilidades: habilidades integradas para Word, Excel, PowerPoint, PDF, escrever habilidades, escrever plugins e criar temas; instale mais a partir de uma URL, do GitHub ou de um arquivo zip
- Plugins, que podem ter sua própria interface e janelas
- MCP: conecte qualquer servidor MCP
- Temas: crie seu próprio pacote de temas

**Interface**

- 15 idiomas de interface
- Várias janelas, temas claro e escuro

<a id="get-started-in-three-steps"></a>

## Comece em três passos

1. **Instale**: baixe o pacote da sua plataforma em [Releases](https://github.com/stabledge/stabledge/releases/latest).
2. **Conecte um modelo**: no assistente de primeira execução, escolha um provedor, cole sua chave de API, execute o teste e escolha um modelo padrão. Modelos locais não precisam de chave.
3. **Dê uma tarefa a ele**, por exemplo:
   - "Descubra por que este projeto não compila, corrija e explique o que você mudou."
   - "Resuma as faturas em PDF desta pasta em um único arquivo do Excel, uma planilha por mês."
   - "Pesquise os preços destes três concorrentes e escreva uma comparação de uma página com fontes."

## Não quer configurar os modelos sozinho? Experimente o StablEdge

StablEdge é a edição que nós operamos para você, **disponível tanto para empresas quanto para pessoas físicas**. Cadastre-se e comece a trabalhar: os modelos já estão conectados e cobrados pelo uso, então não há provedores para escolher nem chaves de API para gerenciar. Também tem recursos de equipe: atribua tarefas a trabalhadores de IA, revise-as em um quadro, colabore com colegas e compartilhe uma base de conhecimento. Empresas também podem implantá-lo de forma privada.

<p>
  <a href="https://www.stabledge.com/download/"><b>Baixar o StablEdge</b></a> ·
  <a href="https://www.stabledge.com/product/">Veja o que ele pode fazer</a> ·
  <a href="https://www.stabledge.com/pricing/">Preços</a>
</p>

## Plataformas

| Plataforma                   | Pacote                      | Disponível a partir de             |
| ---------------------------- | --------------------------- | ---------------------------------- |
| Windows 10 / 11 (x64)        | `.exe`                      | 0.4.6                              |
| Linux (x64)                  | `.deb`, `.rpm`              | 0.4.6                              |
| macOS (Apple silicon, Intel) | `.dmg`                      | será adicionado à 0.4.6 mais tarde |
| Somente terminal (TUI)       | arquivos com `-tui` no nome | uma versão posterior               |

O aplicativo desktop verifica atualizações automaticamente, e cada atualização é verificada por assinatura. O Me mantém seu diretório de dados e entradas do chaveiro separados do StablEdge Team, então os dois podem ser instalados no mesmo computador.

<a id="how-it-works"></a>

## Como funciona

```mermaid
flowchart LR
  UI["Interface<br/>React"] <--> Host["Host<br/>Rust · Tauri"]
  Host <--> Agent["Motor do agente<br/>Python"]
  Agent --> Core["Núcleo de modelos<br/>processo local · mh/"]
  Core --> P1["Provedores na nuvem"]
  Core --> P2["Modelos locais"]
  Host --- KC[("Chaveiro do sistema")]
  Host --- FS[("Arquivos · terminal · navegador")]
```

- **Host (Rust)**: toda operação de arquivo, terminal e rede passa por ele. Ele valida caminhos, protege os diretórios do próprio aplicativo, condiciona ações arriscadas à sua aprovação e cuida do chaveiro. O agente não pode contorná-lo.
- **Motor do agente (Python)**: conversas, chamadas de ferramentas, subagentes, memória e a base de conhecimento.
- **Núcleo de modelos (`mh/`)**: uma única interface sobre todos os provedores, além do uso e custo de cada chamada. Ele roda só na sua máquina; o host entrega as chaves de API a ele, e o agente nunca as vê.

## Privacidade e acesso à rede

O Me não precisa de conta. Suas conversas, arquivos, base de conhecimento e chaves de API ficam no seu computador.

O Me só se conecta a:

| Onde                                                 | Quando                                                                                                                                                                                                                                                                                                                                                                                                             | O que é enviado                                                                                                                                 |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| Os provedores de modelos que você configura          | Em cada chamada de modelo                                                                                                                                                                                                                                                                                                                                                                                          | Essa requisição, enviada direto ao provedor                                                                                                     |
| `github.com` (e os servidores de download do GitHub) | Verificações e downloads de atualizações                                                                                                                                                                                                                                                                                                                                                                           | Nada sobre você; só baixa o manifesto de atualização, o aviso de atualização e o instalador assinado                                            |
| `stabledge.cn`                                       | Verificações e downloads de atualizações; espelho para a China continental, usado somente quando não é possível acessar o GitHub                                                                                                                                                                                                                                                                                   | Igual ao github.com: nada sobre você; só baixa o manifesto de atualização, o aviso de atualização e o instalador assinado                       |
| `stats.stabledge.com`                                | Não na 0.4.6. A partir da próxima versão: no máximo uma vez por dia                                                                                                                                                                                                                                                                                                                                                | Estatísticas de uso anônimas, veja abaixo                                                                                                       |
| `stats.stabledge.com`                                | Não na 0.4.6. A partir da próxima versão: só quando você envia feedback                                                                                                                                                                                                                                                                                                                                            | O feedback que você escreve, veja [PRIVACY.md](PRIVACY.md#feedback-window-notice)                                                               |
| `relay.stabledge.com`                                | Ainda não está no ar na 0.4.6 (até lá, o celular só pode ser emparelhado na mesma rede local; não será preciso atualizar quando entrar no ar). Só depois de emparelhar um celular: durante o emparelhamento ou enquanto um celular emparelhado estiver conectado (o app mantém então uma conexão de controle aberta). O recurso de celular vem ativado por padrão; nada se conecta até você emparelhar um celular. | Mensagens entre seu celular e seu computador, por meio de um relay criptografado que não guarda dados                                           |
| Sua rede local (entrada)                             | Depois de emparelhar um celular, enquanto o recurso de celular estiver ativado                                                                                                                                                                                                                                                                                                                                     | O app escuta em uma porta TLS que só celulares emparelhados podem usar e envia o nome do seu computador e suas conversas ao celular emparelhado |

Se algum desses serviços estiver inacessível (offline, rede isolada), o Me continua funcionando e não mostra erros. Para cortar todas as conexões de celular, desligue "Permitir conexão de celulares" no painel "StablEdge Mobile"; todos os celulares serão desconectados na hora e o app deixa de escutar na porta da rede local.

Recursos como busca na web, habilidades de terceiros, canais de chat e plugins com modelos locais só se conectam aos endereços deles quando você os usa. A lista completa está em [PRIVACY.md](PRIVACY.md).

### Estatísticas de uso anônimas

**O StablEdge Me 0.4.6 não envia estatísticas de uso e não tem janela de feedback. As duas coisas chegam na próxima versão.**

A partir da próxima versão, o aplicativo envia no máximo um ping anônimo por dia. **Está ativado por padrão e não pode ser desligado nas Configurações**; builds que você mesmo compila também o enviam. Ele contém apenas: um ID de instalação aleatório, produto, linha de build, versão, tipo de sistema operacional, arquitetura do processador, origem do pacote, se é a primeira execução e a versão anterior logo após uma atualização. O servidor deriva o país ou a região a partir do endereço de rede e depois descarta o endereço.

**Nenhum dado pessoal**: nem contas, e-mails, números de telefone, IDs de dispositivo, nomes de computador ou usuário, identificadores de hardware, arquivos, caminhos, conversas nem nada que você digite.

Nomes e exemplos dos campos do protocolo, período de retenção e como os servidores dentro e fora da China tratam os dados: veja [PRIVACY.md](PRIVACY.md#usage-statistics-fields).

## Roadmap

- [x] Aplicativo desktop para Windows e Linux (0.4.6)
- [ ] Aplicativo desktop para macOS (será adicionado à 0.4.6)
- [ ] Voz para texto, geração de imagem e vídeo com seus próprios provedores (0.4.7)
- [ ] Ferramenta de linha de comando `seme`
- [ ] TUI somente terminal
- [ ] Aplicativo móvel complementar (o aplicativo desktop já permite emparelhar e conectar celulares, e isso vem ativado por padrão; o aplicativo para celular ainda não foi lançado ao público)

Faltou algo? Conte para a gente em uma [issue](https://github.com/stabledge/stabledge/issues).

<a id="faq"></a>

## Perguntas frequentes

**Isso é código aberto?**
É [Fair Source](https://fair.io): o código é totalmente público e você pode usá-lo, modificá-lo e redistribuí-lo livremente, desde que não o use para criar um produto ou serviço comercial concorrente. Dois anos após cada lançamento, esse lançamento se torna automaticamente Apache-2.0, uma licença de código aberto padrão.

**Posso usar no trabalho? Custa alguma coisa?**
Sim, e é gratuito. O uso interno dentro de uma empresa é explicitamente permitido pela licença.

**Preciso de uma conta?**
Não. O Me não tem contas: instale, conecte um modelo e pronto.

**Ele funciona totalmente offline?**
Com modelos locais (Ollama, vLLM e assim por diante), as conversas não precisam de internet. Só as verificações de atualização precisam de internet; a 0.4.6 não envia estatísticas de uso, e a partir da próxima versão elas também são enviadas quando você está online.

**Minhas chaves de API estão seguras?**
As chaves ficam no armazenamento de credenciais do seu sistema operacional, nunca em arquivos de configuração, e nunca entram no contexto do modelo. Cada chave só é enviada para o endereço que você confirmou ao salvá-la. Mas isso não é um isolamento rígido: programas executados como seu usuário, incluindo os comandos que o agente executa, em princípio podem ler o armazenamento de credenciais. Ao usar o Me via SSH ou WinRM, as chaves voltam a ser gravadas em arquivos em texto simples; veja [PRIVACY.md](PRIVACY.md).

**Posso instalá-lo junto com o StablEdge Team?**
Sim. Os dados deles ficam completamente separados.

## Licença

O StablEdge Me é licenciado sob a [Functional Source License 1.1, ALv2 Future License](LICENSE).

- Você pode usá-lo, copiá-lo, modificá-lo e redistribuí-lo para qualquer finalidade **exceto um uso concorrente (Competing Use)**: oferecê-lo, ou algo substancialmente semelhante, a terceiros como produto ou serviço comercial.
- Uso pessoal, uso interno na sua empresa, educação e pesquisa não comerciais e serviços profissionais para licenciados são explicitamente permitidos.
- **Dois anos após cada lançamento, esse lançamento também fica disponível sob a [Apache-2.0](https://www.apache.org/licenses/LICENSE-2.0)**, sem a restrição acima.

Arquivos de terceiros neste repositório (como FFmpeg, fontes, ícones e código de terceiros modificado) seguem suas próprias licenças. A FSL não se aplica a eles, e eles não passam para a Apache-2.0. A lista está em [NOTICE](NOTICE).

"StablEdge", "StablEdge Me", "稳定岛" e os logotipos são marcas registradas e não estão cobertos por estas licenças. Compilações modificadas podem manter o nome e o ícone do StablEdge se a página Sobre, a página de download ou da loja e as notas de lançamento disserem "Modificado a partir do StablEdge Me — não é uma compilação oficial" (Modified from StablEdge Me — not an official build), informarem quem fez as alterações, tiverem um link de volta para este repositório e não se apresentarem como oficiais. Veja as condições completas em [TRADEMARKS.md](TRADEMARKS.md).

## Contribuindo

Issues, reproduções e discussões de design são bem-vindas. **Pull requests ainda não são aceitos**; eles serão abertos quando nosso Contrato de Licença de Contribuidor (CLA) estiver ativo. Veja [CONTRIBUTING.md](CONTRIBUTING.md).

Para relatar um problema de segurança, siga o [SECURITY.md](SECURITY.md). Por favor, não abra uma issue pública.

## Contato

<img src="docs/images/wechat-qr.png" alt="Código QR do WeChat" width="180" align="right" />

- Site: [www.stabledge.com](https://www.stabledge.com/en/)
- WeChat: escaneie o código QR à direita
- E-mail: [iout@live.com](mailto:iout@live.com)
- Bugs e ideias: [GitHub Issues](https://github.com/stabledge/stabledge/issues)

<br clear="right" />

## Histórico de estrelas

<a href="https://star-history.com/#stabledge/stabledge&Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=stabledge/stabledge&type=Date&theme=dark" />
    <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/svg?repos=stabledge/stabledge&type=Date" />
    <img alt="Gráfico do histórico de estrelas" src="https://api.star-history.com/svg?repos=stabledge/stabledge&type=Date" width="600" />
  </picture>
</a>

## Agradecimentos

O StablEdge Me se apoia em [Tauri](https://tauri.app), [React](https://react.dev), [FastAPI](https://fastapi.tiangolo.com), [LanceDB](https://lancedb.com), [Tantivy](https://github.com/quickwit-oss/tantivy), no [Model Context Protocol](https://modelcontextprotocol.io), [FFmpeg](https://ffmpeg.org) e [Git for Windows](https://gitforwindows.org).

---

© 2026 Hangzhou Wainao Zhineng Technology Co., Ltd (杭州外脑知能科技有限公司)
