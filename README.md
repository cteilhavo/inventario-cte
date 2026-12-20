<div align="center">

<img src="./logo-cte.svg" alt="Logótipo Inventário CTE" width="76" height="76" />

# Inventário CTE

**Sistema interno de gestão de material, salas, computadores, mobiliário e reservas**  
Centro Tecnológico Especializado · Escola Secundária Dr. João Carlos Celestino Gomes · AgEÍlhavo

![Frontend](https://img.shields.io/badge/Frontend-HTML%20%C2%B7%20CSS%20%C2%B7%20JS-1D4ED8?style=flat-square)
![PWA](https://img.shields.io/badge/PWA-Offline%20Ready-047857?style=flat-square)
![Cache](https://img.shields.io/badge/Service%20Worker-v62-0F172A?style=flat-square)
![Backend](https://img.shields.io/badge/Backend-Google%20Apps%20Script-1D4ED8?style=flat-square)
![CODE_REV](https://img.shields.io/badge/CODE__REV-2026--12--20--a-475569?style=flat-square)

</div>

---

## ✨ Visão Geral

O **Inventário CTE** foi pensado para tornar o dia a dia nos laboratórios tecnológicos simples, rápido e direto a partir do telemóvel, tablet ou computador. Cada valência, posto de trabalho, sala e conjunto de mobiliário tem o seu próprio **código QR**, abrindo exatamente o ecrã certo sem passos desnecessários.

<p align="center">
  <img src="./src/assets/images/cte_workshop_lab_1797694912824.jpg" alt="Laboratório tecnológico do CTE" width="320" style="border-radius:16px;" />
</p>

## 🚀 Funcionalidades Principais

| Área | O que permite fazer |
| :--- | :--- |
| **📦 Quiosque (QR de Valência)** | Requisitar, devolver e registar consumos de material com identificação rápida por PIN pessoal. |
| **💻 Computadores (QR de Posto)** | Iniciar e terminar sessões de utilização por aluno, com validação automática de horário e abertura de sala. |
| **🪑 Mobiliário da Sala (QR de Mobiliário)** | Consultar diretamente a lista de mobiliário, quantidades e estado de cada sala. |
| **🧑‍🏫 Mesa do Professor (QR de Sala)** | Abrir ou encerrar a sala e acompanhar sessões ativas nos computadores. |
| **📚 Área do Professor** | Consultar stock, favoritos, kits de material, reservas, histórico, transferências e ocorrências. |
| **🛠️ Painel de Administração** | Gerir valências, inventário, utilizadores, horários, dias sem aulas, avisos, comunicados, cópias de segurança e arquivo. |
| **📷 Leitor QR Integrado** | Digitalizar códigos diretamente pela câmara ou a partir de imagem (com suporte a lanterna e troca de câmara). |
| **⚡ PWA Rápida & Offline** | Interface em vidro fosco com animações leves, modo claro/escuro, carregamento imediato por cache (Stale-While-Revalidate) e consulta só de leitura sem ligação. |

## 🔗 Rotas por Código QR

| Parâmetro URL | Ecrã aberto |
| :--- | :--- |
| `/` | Página inicial (com leitor QR, atalhos e menu retrátil) |
| `/?cab=<ID>` | Quiosque da valência (requisição e devolução por PIN) |
| `/?kiosk=1` | Escolha manual da valência |
| `/?pc=<ID>` | Registo de sessão num computador |
| `/?sala=<ID>&mob=1` | Lista dedicada do mobiliário da sala |
| `/?sala=<ID>&mesa=1` | Mesa do professor (abertura/fecho da sala e sessões) |
| `/?prof=1` | Área do professor |
| `/?admin=1` | Painel de administração |

## 🏗️ Arquitetura

```text
.
├── index.html          # Estrutura dos ecrãs, metadados PWA e estilos base
├── redesign.css        # Sistema visual em vidro fosco, pílulas, temas claro/escuro e animações leves
├── app.js              # Lógica do frontend, cache local, rotas QR e comunicação com a API
├── icons.js            # Ícones vetoriais internos
├── config.js           # Endereço da API publicada (Google Apps Script /exec)
├── sw.js               # Service Worker (cache v62, stale-while-revalidate e aviso de atualizações)
├── server.js           # Servidor Express local com compressão gzip e cabeçalhos de cache
├── qrlib.js / jsqr.js  # Geração (admin) e leitura local de códigos QR
├── verify.js           # Verificação automática de versões e assets do precache
├── privacidade.html    # Política de privacidade
└── termos.html         # Termos de utilização
```

- **Frontend (código aberto)**: Aplicação estática (HTML/CSS/JS) alojada como PWA (ex.: GitHub Pages), sem build obrigatório.
- **Backend (privado)**: Google Apps Script (`Code.gs`, não incluído neste repositório público) ligado à Google Sheet, comunicado via `POST` (`text/plain`) sem expor segredos no cliente.
- **Desempenho**: Compressão gzip no servidor local, fonte não bloqueante, carregamento diferido de scripts/imagens ocultas, cache local instantânea nos ecrãs QR e via rápida em cache no `Code.gs` para o mobiliário da sala.

## 💻 Executar Localmente

Pré-requisito: **Node.js 18+**

```bash
npm install
npm start
```

O servidor arranca em `http://localhost:3000`.

### Verificar sanidade antes de publicar

```bash
node verify.js
```

O script confirma:
1. Sincronização entre `CODE_REV` (`Code.gs`) e `CODE_REV_ESPERADA` (`app.js`).
2. Existência de todos os ficheiros declarados no `PRECACHE` de `sw.js`.
3. Integridade estrutural básica do projeto.

## 📋 Checklist de Publicação

Para manter o backend (Google Apps Script) e o frontend (GitHub Pages / PWA) em perfeita sincronia:

1. **Atualizar o Backend (privado, no Google Apps Script)**
   - Colar o `Code.gs` atualizado diretamente no editor do Google Apps Script ligado à Google Sheet (este ficheiro fica fora do repositório público via `.gitignore`).
   - Publicar uma nova versão (*Implementar > Gerir implementações > Nova versão*).
2. **Confirmar `CODE_REV`**
   - Garantir que `CODE_REV` (`Code.gs`) e `CODE_REV_ESPERADA` (`app.js`) têm exatamente o mesmo valor (atualmente `2026-12-20-a`).
3. **Atualizar o Service Worker (`sw.js`)**
   - Subir `CACHE_VERSAO` e `RELEASE_INFO.versao` (atualmente `v62`) para que os dispositivos recebam a nova versão automaticamente.
4. **Correr a verificação e sincronizar o GitHub**
   - Executar `node verify.js` e `npm run lint` antes de enviar as alterações para o repositório.

## 🔒 Privacidade e Termos

- [Política de Privacidade](./privacidade.html)
- [Termos de Utilização](./termos.html)

---

<div align="center">
  <sub>Projeto interno de código aberto · <a href="https://github.com/cteilhavo/inventario-cte">cteilhavo/inventario-cte</a> · AgEÍlhavo</sub>
</div>
