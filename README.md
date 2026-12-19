# Inventário CTE

Sistema de gestão e controlo de material, salas, computadores e reservas do Centro Tecnológico Especializado (CTE) da Escola Secundária Dr. João Carlos Celestino Gomes (AgEÍlhavo).

## 📋 Checklist de Implementação e Publicação (Ordem Recomendada)

Para garantir que o backend (Google Apps Script) e o frontend (PWA / GitHub Pages) funcionam em perfeita sincronia sem erros de versão:

1. **Atualizar o Backend (`Code.gs`)**:
   - Copiar as alterações de `Code.gs` para o editor do Google Apps Script associado à Google Sheet.
   - Publicar uma nova versão do projeto no Apps Script (*Implementar > Gerir implementações > Nova versão*).

2. **Sincronizar o Repositório GitHub**:
   - Enviar todas as alterações do frontend (`app.js`, `index.html`, `redesign.css`, `sw.js`, etc.) para o repositório oficial.

3. **Verificar Consistência de Versão (`CODE_REV`)**:
   - Garantir que a constante `CODE_REV` em `Code.gs` coincide exatamente com `CODE_REV_ESPERADA` em `app.js` (ex.: `"2026-12-19-j"`). O painel administrativo avisará automaticamente se houver desfasamento.

4. **Atualizar o Service Worker (`sw.js`)**:
   - Subir o valor de `CACHE_VERSAO` (ex.: `v45` → `v46`) e atualizar `RELEASE_INFO` com as novidades ou correções para que os browsers dos utilizadores atualizem o cache de forma limpa.

## 🛠️ Verificação Local e Testes de Sanidade

Pode executar o script de verificação local para validar a integridade dos ficheiros estáticos e correspondência de versões:

```bash
node verify.js
```
