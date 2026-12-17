# Configuração do Google Sheets (Apps Script) — Leadspage Marcinei

Este projeto substitui o Supabase por uma **Planilha do Google** via **Google Apps Script**.
As abas `Leads` e `Visitas` são criadas automaticamente na primeira execução.

## Passo 1: Criar a Planilha e o Script

1. Acesse [sheets.new](https://sheets.new) e crie uma nova planilha (ex.: `Leads UniCesumar - Marcinei`).
2. No menu superior, clique em **Extensões → Apps Script**.
3. Apague o conteúdo padrão e cole todo o código do arquivo [`google-apps-script/Code.gs`](file:///Users/jgugamelo/Downloads/leadspage_marcinei/google-apps-script/Code.gs).
4. Altere a senha padrão `'marcinei2026'` na constante `ADMIN_PASSWORD` (ou defina em **Configurações do Projeto → Propriedades do Script** com a chave `ADMIN_PASSWORD`).
5. Salve (`Ctrl+S` / `Cmd+S`).

## Passo 2: Publicar como App da Web

1. Clique em **Implantar → Nova implantação**.
2. Em **Selecionar tipo**, escolha **App da Web**.
3. Configure:
   - **Descrição:** `API Leads Marcinei`
   - **Executar como:** `Eu`
   - **Quem tem acesso:** `Qualquer pessoa`
4. Clique em **Implantar**, autorize o acesso à planilha e copie a **URL do app da Web** (`https://script.google.com/macros/s/.../exec`).

## Passo 3: Configurar no Projeto

No arquivo `.env.local` (ou variáveis de ambiente do build):

```env
VITE_SHEETS_WEBAPP_URL="https://script.google.com/macros/s/SEU_ID_AQUI/exec"
VITE_WHATSAPP_NUMBER="5567981558486"
```

> Sempre que editar o `Code.gs` no Apps Script, lembre-se de clicar em **Implantar → Gerenciar implantações → Editar → Nova versão** para que a URL pública receba as alterações.
