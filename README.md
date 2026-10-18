# Ditado

Segure o atalho (padrão **Ctrl + Win**; **Caps Lock** é uma opção pronta), fale, solte: o texto é transcrito,
revisado por IA e colado no app em foco. A IA pode ser a **Groq** (grátis) ou o **Google Gemini**
(chave própria ou da empresa); cada pessoa usa a própria chave.
- **Primeira execução:** um assistente guia a escolha do serviço, a criação e o cadastro da chave, a privacidade,
  o microfone, o atalho e um ditado de teste. Pode ser reaberto pelo menu da bandeja.
- **Mãos livres:** dois toques rápidos no atalho travam a gravação; mais um toque termina.
- **Esc** durante a gravação cancela.
- Com Caps Lock como atalho, ele deixa de travar maiúsculas (o app desfaz a troca a cada uso).

## Instalar
```bash
npm run dist
```
Gera `dist/Ditado-Setup.exe`. Rodar o instalador põe o Ditado em
`%LOCALAPPDATA%\Programs\Ditado`, cria atalhos no Menu Iniciar e na Área de Trabalho e abre o app.
O instalador não é assinado digitalmente, então o Windows avisa "O Windows protegeu o computador":
clique em **Mais informações → Executar assim mesmo**.
Para atualizar, gere e rode o instalador da versão nova por cima; as configurações e o histórico são mantidos.
Para desinstalar: Configurações do Windows → Aplicativos → Ditado.

## Rodar sem instalar (desenvolvimento)
```bash
npm start
```
Feche o Ditado instalado antes: só uma cópia do app roda por vez.

O app fica na bandeja do Windows (ícone de microfone perto do relógio).
Clique no ícone para abrir as **Configurações**; botão direito → **Sair** para fechar.

## Configurações
| Aba | O que dá para mudar |
|---|---|
| Geral | Como usar, atalho (prontos ou "Gravar outro"), mãos livres, iniciar com o Windows, idioma, microfone (com teste de nível e "manter pronto") |
| Transcrição e IA | Serviço (Groq ou Gemini), chave de cada um com instruções de como criar, modelos em ordem de preferência, formatação ligada/desligada, prompt da IA editável |
| Dicionário | Termos próprios (grafia + como pode soar + troca forçada opcional), tabela com busca, importar/exportar `.txt` |
| Histórico | Todos os ditados, com tokens gastos por ditado, com busca, "Ouvir", "Copiar", "Apagar", texto bruto e "Tentar de novo" nos que falharam; guardar histórico e áudio ligado/desligado; apagar automaticamente (padrão: 30 dias) |

Ficam em `%APPDATA%\ditado\`:
- `configuracoes.json`: configurações; as chaves (Groq e Gemini) vão criptografadas pelo Windows
- `historico.jsonl`: histórico de ditados
- `audio\`: o áudio de cada ditado (`.webm`), se "Guardar o áudio" estiver ligado


## Privacidade
- Áudio e texto vão só para o serviço escolhido. Groq: ative o Zero Data Retention no painel dela.
  Gemini: com faturamento ativo no projeto (chave da empresa) o Google não usa os dados para treinar; na chave gratuita, pode usar.
  Detalhes em `../SEGURANCA.md`.
- O texto ditado é colado marcado como "não guardar no histórico do Win+V nem na nuvem", e uma senha que
  estava copiada volta com a mesma proteção.
- Se você trocar de janela enquanto a transcrição roda, o texto é só copiado, não colado.
- O terminal mostra só o tamanho do texto. Para depurar, `DITADO_LOG_TEXT=1` mostra o texto.

## Como funciona
| Arquivo | Papel |
|---|---|
| `src/main.js` | Liga tudo: atalho → gravação → transcrição → formatação → colar → histórico |
| `src/hotkey.js` | Atalho global, gestos (segurar, dois toques, Esc) e gravação de novos atalhos (`uiohook-napi`) |
| `src/winhelper.js` | Helper em PowerShell: evita o menu Iniciar ao soltar o Win e desfaz a troca do Caps Lock |
| `src/pipeline.js` | Áudio → texto final (usado no ditado e no "Tentar de novo") |
| `src/history.js` | Histórico e arquivos de áudio |
| `src/recorder.js` | Janela oculta que grava o microfone escolhido em WebM/Opus |
| `src/overlay.*` | Barra flutuante "Ouvindo… / Transcrevendo…" que não rouba o foco |
| `src/transcribe.js` | Groq Whisper, com troca de modelo quando um bate no limite |
| `src/format.js` | Revisão por LLM na Groq (pontuação, nomes, hesitações), com troca de modelo |
| `src/dictionary.js` | Dicionário: contexto para a transcrição e a revisão, troca forçada, arquivo de importação |
| `src/gemini.js` | Gemini: áudio → transcrição + texto revisado numa chamada só, com troca de modelo |
| `src/paste.js` | Ctrl+V simulado e restauração da área de transferência |
| `src/settings.js` | Leitura e gravação das configurações; chave criptografada |
| `src/settings-window.js`, `src/settings/` | Janela de configurações e assistente de primeira execução (`onboarding.*`) |
| `build/icon.svg`, `build/icon-small.svg`, `scripts/make-icons.js` | Ícone detalhado e simples (16–32 px); `npm run icons` gera `build/icon.ico`, `build/icon.png` e os PNGs de `assets/` |
| `src/icons.js` | Ícone da bandeja e das janelas, nítido em cada escala de tela |
