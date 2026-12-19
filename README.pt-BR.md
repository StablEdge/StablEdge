<p align="center">
  <img src="docs/images/banner-en.jpg" alt="StablEdge Me: um Agent de IA que realmente trabalha no seu computador" width="880" />
</p>

<p align="center">
  StablEdge Me é um assistente de IA que roda no seu computador. Conecte seus próprios modelos e peça para ele alterar código, rodar testes, operar o navegador ou organizar arquivos do Word, Excel e PowerPoint; tarefas grandes podem ser divididas entre sub-Agent para trabalharem em paralelo.<br/>
  Não precisa criar conta no StablEdge: as solicitações ao modelo saem direto do seu computador para o provedor ou o modelo local que você escolher.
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
  <a href="CONTRIBUTING.md">Contribuir</a>
</p>

## Por que usar o StablEdge Me

**Seus modelos, seu computador.**
Conecte OpenAI, Anthropic, DeepSeek, Qwen, Kimi e outros provedores, qualquer API compatível com OpenAI ou Anthropic, ou modelos locais via Ollama, vLLM e LM Studio. O núcleo do modelo inicia como um processo local junto com o aplicativo, e as solicitações vão direto para o provedor. As API Key ficam guardadas por padrão no armazenamento de credenciais do sistema e nunca entram no contexto do modelo; além disso, uma API Key só é enviada para o endereço em que você a salvou, e se o endereço mudar, você precisa confirmar.

**Escrever código como com um time de engenharia.**
O Agent primeiro lê o repositório inteiro e depois começa: altera código, roda builds e testes, lê os erros e continua corrigindo até passar. Editor de código e terminal integrados; commits, branches e resolução de conflitos no Git também funcionam; cada conversa pode abrir seu próprio worktree sem mexer nas suas alterações em andamento. Se o GitHub Actions ou o GitLab CI falhar, ele lê os logs de falha, corrige e roda de novo. Também trabalha em servidores remotos via SSH. Coloque um arquivo de regras no projeto e ele escreve código seguindo as convenções do seu time.

**Não só código.**
Arquivos, navegador, Word, Excel e PowerPoint também podem ser editados diretamente. Cada alteração fica registrada por conversa e pode ser desfeita no todo ou em parte. Ações de risco pedem sua confirmação antes.

**Um Agent, um time inteiro.**
Tarefas grandes podem ser divididas entre sub-Agent em paralelo: os de pesquisa só leem e escrevem relatórios; os de execução alteram código em branches git próprias, sem sobrescrever uns aos outros, e depois de revisadas são mescladas de volta na sua área de trabalho.

**Ele se expande sozinho.**
Suporta Skill, plugins e servidores MCP. O Agent pode escrever um plugin ou um Skill novo para você. Alterações de código só são carregadas depois que você confirma, e dá para voltar à versão anterior a qualquer momento.

**Lembra e encontra.**
Uma base de conhecimento local indexa seus documentos sem enviá-los para fora. A memória de longo prazo guarda suas preferências e as convenções do projeto. As conversas são pesquisáveis por texto completo e também podem rodar automaticamente em horário agendado.

**Funciona mesmo longe do computador.**
Comande o computador de casa à distância por canais de IM.

**Quanto você gastou, na hora.**
Tokens e custos por dia, modelo e conversa. Você pode preencher os preços ou pedir para o Agent preencher conforme a tabela oficial de preços.

## Demonstrações

**Primeira execução: conecte um modelo e comece a conversar**

<p align="center"><img src="docs/images/demo/1-setup-en.gif" alt="Conectar um modelo na primeira execução" width="880" /></p>

**Sub-Agent abrem cada um sua branch e alteram código em paralelo, depois da revisão são mesclados**

<p align="center"><img src="docs/images/demo/3-subagents-en.gif" alt="Sub-Agent alterando código em paralelo" width="880" /></p>

**Resumir os PDFs de faturas em um Excel com uma frase**

<p align="center"><img src="docs/images/demo/2-office-en.gif" alt="Faturas resumidas no Excel" width="880" /></p>

**Abra o modo de criação de plugins: o Agent escreve um plugin para si mesmo, e ele só é carregado depois que você aprova**

<p align="center"><img src="docs/images/demo/4-plugin-en.gif" alt="O Agent escreve um plugin" width="880" /></p>

**O Agent abre o navegador para pesquisar informações para você**

<p align="center"><img src="docs/images/demo/5-browser-en.gif" alt="O Agent operando o navegador" width="880" /></p>

## Uma olhada

|  |  |
| --- | --- |
| <img src="docs/images/subagents-en.png" alt="Sub-Agent em paralelo" /> **Sub-Agent em paralelo**: cada um na sua branch, mescla após revisão | <img src="docs/images/agent-office-en.png" alt="O Agent editando Excel" /> **Editar documentos do Office**: direto na planilha, cada alteração visível célula a célula |
| <img src="docs/images/providers-en.png" alt="Modelos e provedores" /> **Modelos e provedores**: conexão guiada, API Key vai para o chaveiro | <img src="docs/images/usage-en.png" alt="Uso e custos" /> **Uso e custos**: por dia, modelo e conversa |

## Recursos

**Agent**

- Várias conversas e áreas de trabalho de projetos; conversas podem trocar mensagens entre si para colaborar
- Sub-Agent: papéis de pesquisa, consulta rápida e alteração de código, em paralelo no fundo, resultados devolvidos automaticamente
- Tarefas agendadas: iniciam automaticamente uma rodada de conversa no horário definido
- Memória de longo prazo: preferências pessoais, convenções de projeto e experiência salvas em camadas

**Escrever código**

- Ler o repositório inteiro, alterar código, rodar builds e testes, ler os erros e continuar corrigindo
- Editor de código e terminal integrados (PowerShell, CMD, bash); tarefas longas rodam em segundo plano e avisam quando terminam
- Git: commits, branches, resolução de conflitos; cada conversa pode abrir um worktree independente
- Sub-Agent alteram cada um em sua branch independente; revise o diff e mescle de volta na área de trabalho
- CI: ver o status e os logs de falha do GitHub Actions e do GitLab CI, rodar de novo depois de corrigir
- Projetos remotos via SSH: ler e escrever arquivos e rodar comandos no servidor
- Arquivo de regras do projeto: escrever código conforme suas convenções; segredos de comandos ficam em variáveis de ambiente e não entram na conversa

**Trabalhar no computador**

- Arquivos: ler, escrever, pesquisar, alterações podem ser desfeitas
- Navegador: o Agent tem um navegador próprio em segundo plano e também pode operar a página que você está vendo
- Office: ler e escrever diretamente em Word, Excel e PowerPoint, com snapshots de versão

**Modelos**

- Locais: Ollama, LM Studio, vLLM, llama.cpp, Xinference, LocalAI
- Nuvem: OpenAI, Anthropic, DeepSeek, Qwen, Kimi, Zhipu, Doubao, MiniMax, OpenRouter, e qualquer API compatível com OpenAI ou Anthropic (incluindo gateways como New API)

- Estatísticas de uso e custos, com preços multidimensionais para entrada, saída, cache, raciocínio etc.

**Extensões**

- Skill: integrados para Word, Excel, PowerPoint, PDF, escrever Skill, criar plugins, criar temas etc.; também dá para instalar por URL, GitHub ou arquivo compactado
- Plugins: podem ter interface e janelas próprias
- MCP: conectar qualquer servidor MCP
- Temas: crie seu próprio pacote de temas

**Interface**

- 15 idiomas de interface
- Várias janelas, temas claro e escuro

<a id="get-started-in-three-steps"></a>

## Começar em três passos

1. **Baixar e instalar**: baixe o pacote da sua plataforma em [Releases](https://github.com/stabledge/stabledge/releases/latest).
2. **Conectar um modelo**: no assistente da primeira execução escolha um provedor, cole sua API Key e, depois que o teste passar, escolha um modelo padrão. Se usar modelo local, a API Key pode ficar em branco se o serviço local não tiver autenticação ativada. A versão para Windows pode não conseguir se conectar aos serviços locais no momento; as versões para Linux e macOS não têm esse problema.
3. **Passe uma tarefa para ele**, por exemplo:
   - “Veja por que este projeto não compila, corrija e explique claramente o que você mudou”
   - “Resuma os PDFs de faturas desta pasta em um único Excel, com uma planilha por mês”
   - “Pesquise os preços de três concorrentes e escreva uma página de comparação com fontes”

## Equipe da empresa? Experimente a versão oficial do StablEdge

A versão oficial do StablEdge é operada por nós e **é só para clientes empresariais, não está aberta a pessoas físicas**. Depois que a empresa é ativada, os membros entram e já podem usar: os modelos são conectados por nós e a empresa paga de forma centralizada, sem que cada um precise procurar provedor nem pedir uma API Key. Também tem recursos de equipe: distribuir tarefas para funcionários de IA, aprovar em um quadro, colaborar com colegas, compartilhar base de conhecimento, painel administrativo. A implantação privada está em planejamento; entre em contato se precisar.

<p>
  <a href="https://www.stabledge.com/product/"><b>Conhecer a versão oficial</b></a> ·
  <a href="https://www.stabledge.com/download/">Baixar</a> ·
  <a href="mailto:support@stabledge.com">Fale conosco para ativar</a>
</p>

## Plataformas compatíveis

| Plataforma | Versão gráfica | Versão terminal (TUI) |
| ------------------------------ | -------------- | ------------------------------- |
| Windows 10 / 11 (x64) | `.exe` | arquivo com `-tui` no nome, em `.zip` |
| Linux (x64) | `.deb`, `.rpm` | arquivo com `-tui` no nome, em `.deb` e `.rpm` |
| macOS 12+ (chip Apple, Intel) | `.pkg` | ainda não lançado |

- A versão gráfica verifica atualizações automaticamente, e cada pacote de atualização tem verificação de assinatura. A versão de terminal ainda não se atualiza automaticamente; para atualizar, baixe a nova versão.
- No Linux só dá para instalar uma das duas versões, a gráfica ou a de terminal. Instale com `sudo apt install ./<file>.deb` ou `sudo dnf install ./<file>.rpm`; as dependências são instaladas automaticamente.
- O pacote do Windows ainda é a versão de lançamento da 0.4.6; os pacotes de Linux e macOS são mais novos e trazem algumas correções a mais, veja as [notas de versão](https://github.com/stabledge/stabledge/releases/tag/v0.4.6).
- O diretório de dados e a entrada do chaveiro do Me ficam separados do StablEdge Team, então os dois podem ser instalados no mesmo computador.

<a id="how-it-works"></a>

## Como funciona

```mermaid
flowchart LR
  UI["Interface<br/>React"] <--> Host["Host<br/>Rust · Tauri"]
  Host <--> Agent["Motor Agent<br/>Python"]
  Agent --> Core["Núcleo do modelo<br/>processo local · mh/"]
  Core --> P1["Provedores na nuvem"]
  Core --> P2["Modelos locais"]
  Host --- KC[("Chaveiro do sistema")]
  Host --- FS[("Arquivos · Terminal · Navegador")]
```

- **Host (Rust)**: todas as operações de arquivo, terminal e rede passam por ele. Ele valida caminhos, protege diretórios do produto, aprova ações de risco e lê e grava o chaveiro; o Agent não consegue contorná-lo.
- **Motor Agent (Python)**: responsável por conversas, chamadas de ferramenta, sub-Agent, memória e base de conhecimento.
- **Núcleo do modelo (`mh/`)**: unifica as interfaces dos provedores e calcula uso e custo de cada chamada. Roda só no seu computador; o Host entrega as API Key a ele, e o Agent nunca as vê.

## Privacidade e rede

O Me não precisa de conta. Conversas, arquivos, base de conhecimento e API Key ficam no seu computador.

O Me só se conecta a estes lugares:

| Conexão | Quando | O que é enviado |
| --- | --- | --- |
| Provedores de modelo que você configurou | A cada chamada de modelo | O conteúdo da solicitação atual, enviado direto ao provedor |
| `github.com` (e os servidores de download do GitHub) | Verificar e baixar atualizações | Nada sobre você; só baixa a lista de atualizações, os avisos de atualização e os instaladores assinados |
| `stabledge.cn` | Verificar e baixar atualizações; endereço reserva para a China continental, só conecta quando o GitHub não responde | Igual ao github.com: nada sobre você; só baixa a lista de atualizações, os avisos de atualização e os instaladores assinados |
| `stats.stabledge.com` | Não conecta na 0.4.6; a partir da próxima versão, no máximo uma vez por dia | Estatísticas de uso anônimas, veja abaixo |
| `stats.stabledge.com` | Não conecta na 0.4.6; a partir da próxima versão, só quando você envia feedback | O feedback que você preenche, veja [PRIVACY.md](PRIVACY.md#feedback-window-notice) |
| `relay.stabledge.com` | Ainda não está no ar na 0.4.6 (até lá o celular só pode ser pareado na mesma rede local; quando entrar no ar não será preciso atualizar). Só conecta depois de parear um celular: durante o pareamento ou enquanto o celular pareado estiver conectado (nesse caso mantém uma conexão de controle). O recurso de celular vem ativado por padrão; se nenhum celular foi pareado, não conecta. | Mensagens entre o celular e o computador, passando por um relay criptografado que não guarda dados |
| Sua rede local (entrada) | Depois de parear um celular, enquanto o recurso de celular estiver ativado | Escuta na rede local uma porta TLS que só os celulares pareados podem usar; envia o nome do computador e o conteúdo das conversas ao celular pareado |

Quando esses serviços não respondem (sem internet, intranet isolada), o Me continua funcionando normalmente e não mostra erro. Para cortar todas as conexões de celular, desligue “Permitir conexão de celulares” no painel “StablEdge Celular”; todos os celulares são desconectados na hora e ele para de escutar a porta da rede local.

Recursos como busca na web, Skill de terceiros, canais de chat, plugins com modelo local etc. só se conectam ao endereço correspondente quando você os usa; a lista completa está em [PRIVACY.md](PRIVACY.md).

### Estatísticas de uso anônimas

**A 0.4.6 não envia estatísticas de uso e não tem janela de feedback; os dois chegam na próxima versão.**

A partir da próxima versão, o aplicativo envia no máximo uma vez por dia estatísticas anônimas, **ativadas por padrão e sem opção de desligar nas configurações**; versões compiladas por conta própria a partir do código-fonte também enviam. O conteúdo é só: número de instalação aleatório, tipo de produto, linha de build, número de versão, tipo de sistema operacional, arquitetura do processador, origem do pacote de instalação, se é a primeira execução e o número da versão antes da atualização; o país ou região é calculado pelo servidor a partir do endereço de rede, que é descartado logo em seguida.

**Não contém nenhuma informação pessoal**: não coleta conta, e-mail, telefone, identificador de dispositivo, nome do computador, nome de usuário, informações de hardware, arquivos, caminhos, conversas nem nada que você digite.

Nomes de protocolo e exemplos dos campos, prazo de retenção e como servidores dentro e fora da China tratam os dados: veja [PRIVACY.md](PRIVACY.md#usage-statistics-fields).

## Roteiro

- [x] Versão gráfica e versão de terminal para Windows e Linux (0.4.6)
- [x] Versão gráfica para macOS (0.4.6)
- [ ] Versão de terminal para macOS
- [ ] Transcrição de voz, geração de imagens e vídeos, conectando seu próprio provedor (0.4.7)
- [ ] Pequeno aplicativo de linha de comando independente (não é a mesma coisa que a versão de terminal)
- [ ] Aplicativo móvel complementar (no computador já dá para parear e conectar o celular, ativado por padrão; o app móvel ainda não foi publicado)

Se quiser algum recurso, abra um [Issue](https://github.com/stabledge/stabledge/issues) e nos conte.

<a id="faq"></a>

## Perguntas frequentes

**Isso é software de código aberto?**
É [Fair Source](https://fair.io): o código-fonte é totalmente público, você pode usar, modificar e redistribuir livremente, só não pode usá-lo para oferecer um produto ou serviço comercial que concorra com o nosso. Dois anos após o lançamento de cada versão, ela passa automaticamente para Apache-2.0, que então é uma licença de código aberto padrão.

**Dá para usar na empresa? Precisa pagar?**
Sim, de graça. O uso interno na empresa é explicitamente permitido pela licença.

**Precisa criar conta?**
Não. O Me não tem sistema de contas; instale, conecte um modelo e use.

**Dá para usar totalmente offline?**
Com modelos locais (Ollama, vLLM etc.), as conversas não precisam de internet. Só a verificação de atualizações precisa de internet; a 0.4.6 não envia estatísticas de uso, e a partir da próxima versão as estatísticas também serão enviadas quando estiver online.

**As API Key são seguras?**
As API Key ficam por padrão no armazenamento de credenciais do sistema operacional, não são gravadas em arquivos de configuração e não entram no contexto do modelo. Uma API Key só é enviada ao endereço que você confirmou ao salvá-la. Mas isso não é isolamento rígido: programas que rodam no seu computador com a sua identidade, inclusive os comandos executados pelo Agent, em teoria conseguem lê-las. Se a versão de terminal do Linux (incluindo o modo sem janela) não encontrar um chaveiro disponível, ou se a sessão de logon do Windows não tiver um conjunto de credenciais (por exemplo, algumas sessões SSH ou WinRM), as API Key passam a ser gravadas em um arquivo local sem criptografia; a versão de terminal avisa você; veja [PRIVACY.md](PRIVACY.md).

**Dá para instalar no mesmo computador que a versão Team?**
Sim, os dados dos dois ficam totalmente separados.

## Licença

O StablEdge Me é distribuído sob a [Functional Source License 1.1 (ALv2 Future License)](LICENSE).

- Você pode usar, copiar, modificar e redistribuir para qualquer finalidade, **com uma única exceção, o uso concorrente**: oferecer a outros como produto ou serviço comercial, ele mesmo ou algo com funções essencialmente iguais.
- Uso próprio, uso interno na empresa, ensino e pesquisa sem fins comerciais e serviços profissionais prestados a licenciados são explicitamente permitidos.
- **Dois anos após o lançamento de cada versão, essa versão também fica disponível sob [Apache-2.0](https://www.apache.org/licenses/LICENSE-2.0)**, sem a restrição acima.

Arquivos de terceiros no repositório (como FFmpeg, fontes, ícones, código de terceiros modificado) seguem suas próprias licenças; a FSL não se aplica a eles e eles também não passam para Apache-2.0; a lista está em [NOTICE](NOTICE).

Os nomes e logotipos “StablEdge”, “StablEdge Me” e “稳定岛” são marcas registradas e não entram nas licenças acima. Versões modificadas distribuídas podem continuar usando o nome e os ícones do StablEdge, desde que informem na página Sobre, na página de download ou de loja e nas notas de versão “Modificado a partir do StablEdge Me, versão não oficial”, indiquem quem modificou, linkem para este repositório e não se apresentem como versão oficial. As condições completas estão em [TRADEMARKS.md](TRADEMARKS.md).

## Contribuir

Issues, passos para reproduzir e discussões de design são bem-vindos. No momento **ainda não aceitamos PR**: isso só será aberto depois que o Contributor License Agreement (CLA) entrar em vigor. Veja [CONTRIBUTING.md](CONTRIBUTING.md).

Se encontrar um problema de segurança, relate em particular conforme [SECURITY.md](SECURITY.md), sem abrir um Issue público.

## Fale conosco

<img src="docs/images/wechat-qr.png" alt="QR code do WeChat" width="180" align="right" />

- Site: [www.stabledge.com](https://www.stabledge.com/en/)
- WeChat: escaneie o QR code à direita para adicionar
- E-mail: [iout@live.com](mailto:iout@live.com)
- Dúvidas e sugestões: [GitHub Issues](https://github.com/stabledge/stabledge/issues)

<br clear="right" />

## Tendência de estrelas

<a href="https://star-history.com/#stabledge/stabledge&Date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/svg?repos=stabledge/stabledge&type=Date&theme=dark" />
    <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/svg?repos=stabledge/stabledge&type=Date" />
    <img alt="Gráfico de tendência de estrelas" src="https://api.star-history.com/svg?repos=stabledge/stabledge&type=Date" width="600" />
  </picture>
</a>

## Agradecimentos

StablEdge Me está apoiado nesses projetos: [Tauri](https://tauri.app), [React](https://react.dev), [FastAPI](https://fastapi.tiangolo.com), [LanceDB](https://lancedb.com), [Tantivy](https://github.com/quickwit-oss/tantivy), [Model Context Protocol](https://modelcontextprotocol.io), [FFmpeg](https://ffmpeg.org), [Git for Windows](https://gitforwindows.org).

---

© 2026 杭州外脑知能科技有限公司
