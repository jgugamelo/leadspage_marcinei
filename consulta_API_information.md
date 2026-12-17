# Documentação de Integração de API - UniCesumar

Esta documentação detalha a arquitetura de integração da Landing Page de captação de leads com a API Gateway oficial da UniCesumar. A arquitetura segue o padrão **BFF (Backend For Frontend)** para garantir segurança na autenticação, tratar restrições de CORS e enriquecer dados através de fallback inteligente e web scraping.

---

## 🏗️ Visão Geral do Fluxo de Comunicação

O fluxo de dados ocorre em três camadas principais:

```mermaid
graph TD
    A[Frontend React / TypeScript] -->|Requisição AJAX /fetch| B[BFF Proxy Server]
    B -->|Node.js server.ts / PHP api.php| C[Gateway UniCesumar]
    B -->|Opcional: Web Scraping| D[Site de Inscrições Comercial]
```

1. **Frontend (Cliente):** Executa no navegador do usuário e faz chamadas para rotas locais do BFF.
2. **BFF Proxy Server (Servidor Intermediário):**
   - Em desenvolvimento local: Express.js rodando em Node.js (`server.ts` na rota `/api/uc`).
   - Em produção (HostGator): Script PHP (`api.php` na rota `/api.php`).
3. **Gateway UniCesumar (API Oficial):** Recebe requisições autenticadas via JWT Bearer Token emitido por OAuth 2.0.

---

## 🔐 1. Fluxo de Autenticação (OAuth 2.0)

Para segurança das credenciais institucionais, o token "mestre" de autorização básica (Basic Auth) é mantido oculto no backend através de um array de códigos ASCII decimais. O BFF decodifica esse array para solicitar um token de acesso dinâmico (JWT Bearer Token).

*   **Token Base (Decodificado):** `Basic QVVUSF9TRVJWRVI6c2VjcmV0` (equivalente às credenciais `AUTH_SERVER:secret`).
*   **Serviço de Autenticação:** `POST https://gateway.unicesumar.edu.br/auth-server/oauth/token`

### 💻 Implementação do Token e Autenticação

#### No BFF Node.js (`server.ts`):
```typescript
const TA = String.fromCharCode(
  66,97,115,105,99,32,81,86,86,85,83,70,57,84,82,86,74,87,82,86,73,54,
  99,50,86,106,99,109,86,48
);

let _oauthToken = null;
let _oauthExpiry = 0;

async function getOAuthToken() {
  if (_oauthToken && Date.now() < _oauthExpiry) return _oauthToken;
  const r = await fetch(BASE + 'auth-server/oauth/token', {
    method: 'POST',
    headers: { Authorization: TA, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'grant_type=client_credentials',
  });
  if (!r.ok) throw new Error('OAuth ' + r.status);
  const d = await r.json();
  _oauthToken = d.access_token;
  _oauthExpiry = Date.now() + 55 * 60 * 1000; // Cache por 55 minutos
  return _oauthToken;
}
```

#### No BFF PHP (`api.php`):
```php
$codes = [66,97,115,105,99,32,81,86,86,85,83,70,57,84,82,86,74,87,82,86,73,54,99,50,86,106,99,109,86,48];
$TA = "";
foreach($codes as $c) $TA .= chr($c);

function getOAuthToken($BASE, $TA) {
    $ch = curl_init($BASE . 'auth-server/oauth/token');
    curl_setopt($ch, CURLOPT_RETURNTRANSFER, true);
    curl_setopt($ch, CURLOPT_POST, true);
    curl_setopt($ch, CURLOPT_POSTFIELDS, 'grant_type=client_credentials');
    curl_setopt($ch, CURLOPT_SSL_VERIFYPEER, false);
    curl_setopt($ch, CURLOPT_HTTPHEADER, [
        'Authorization: ' . $TA,
        'Content-Type: application/x-www-form-urlencoded'
    ]);
    $response = curl_exec($ch);
    $status = curl_getinfo($ch, CURLINFO_HTTP_CODE);
    curl_close($ch);
    
    if ($status !== 200) return null;
    $data = json_decode($response, true);
    return $data['access_token'] ?? null;
}
```

---

## 📡 2. Detalhamento dos Endpoints e Ações (Fluxo de Dados)

### Ação: Obter Lista de Cursos (`cursos`)
Retorna a lista completa de todos os cursos ativos cadastrados na central de captação da UniCesumar para o Brasil (idPais 90).

*   **Endpoint Externo:** `GET central-captacao-standalone-api/curso?idPais=90`
*   **Chamada no Frontend (`src/lib/api.ts`):**
    ```typescript
    export async function fetchCursos() {
      const r = await fetch(PROXY + '?action=cursos');
      if (!r.ok) throw new Error('cursos ' + r.status);
      return r.json();
    }
    ```

---

### Ação: Obter Estados por Curso (`estados`)
Obtém os estados brasileiros (UF) que possuem polos cadastrados e oferecem o curso informado.

*   **Endpoint Externo:** `GET central-captacao-standalone-api/estado?idPais=90&idCurso={idCurso}`
*   **Mecânica Especial (Fallback Semipresencial):**
    Caso a consulta inicial para um curso de Graduação (`idCurso` iniciado com `EGRAD_`) retorne vazia, o backend automaticamente tenta a busca usando o id equivalente Semipresencial (`ESPRE_`).
*   **Chamada no Frontend (`src/lib/api.ts`):**
    ```typescript
    export async function fetchEstados(idCurso: string) {
      const r = await fetch(`${PROXY}?action=estados&idCurso=${encodeURIComponent(idCurso)}`);
      if (!r.ok) throw new Error('estados ' + r.status);
      return r.json();
    }
    ```

---

### Ação: Obter Polos por Curso e Estado (`polos`)
Retorna as unidades (polos) de ensino onde o curso está disponível dentro de um estado selecionado.

*   **Endpoint Externo:** `GET central-captacao-standalone-api/polo?idPais=90&idCurso={idCurso}&idEstado={idEstado}`
*   **Mecânica Especial (Fallback Semipresencial):**
    Igual ao endpoint de estados: se o curso for `EGRAD_` e a lista inicial de polos retornar vazia, realiza uma nova busca substituindo pelo id `ESPRE_`.
*   **Chamada no Frontend (`src/lib/api.ts`):**
    ```typescript
    export async function fetchPolos(idCurso: string, idEstado: string) {
      const r = await fetch(`${PROXY}?action=polos&idCurso=${encodeURIComponent(idCurso)}&idEstado=${encodeURIComponent(idEstado)}`);
      if (!r.ok) throw new Error('polos ' + r.status);
      return r.json();
    }
    ```

---

### Ação: Consultar Preço e Mensalidade (`preco`)
Consulta os valores da mensalidade e taxas para o curso em um determinado polo específico.

*   **Endpoint Externo Principal:** `GET central-captacao-standalone-api/curso?idCurso={idCurso}&idPolo={idPolo}`
*   **Endpoint Externo Alternativo:** `GET central-captacao-standalone-api/polo/{idPolo}?idCurso={idCurso}`
*   **Fluxo de Tentativas (BFF):**
    1. Tenta buscar pelo `idCurso` original e `idPolo`.
    2. Se falhar e o curso começar com `EGRAD_`, re-tenta usando o ID equivalente semipresencial `ESPRE_`.
    3. Se ainda assim não encontrar, tenta a rota alternativa invertida da API da UniCesumar (`polo/{idPolo}?idCurso={idCurso}`).
    4. Se todas falharem, o BFF retorna um objeto de fallback sinalizando a inconsistência (`_fallback: true`).
*   **Retorno do BFF:**
    ```json
    {
      "vlPrimeira": 149.90,
      "vlDemais": 299.00,
      "vlDemaisBruto": 399.00,
      "dsTurno": "EAD",
      "dsPeriodicidade": "Mensal",
      "_isSemipresencial": true
    }
    ```
*   **Chamada no Frontend (`src/lib/api.ts`):**
    ```typescript
    export async function fetchPreco(idCurso: string, idPolo: string) {
      const r = await fetch(`${PROXY}?action=preco&idCurso=${encodeURIComponent(idCurso)}&idPolo=${encodeURIComponent(idPolo)}`);
      if (!r.ok) throw new Error('preco ' + r.status);
      return r.json();
    }
    ```

---

### Ação: Conteúdo Detalhado e Enriquecimento (`cursoConteudo`)
Consolida os dados curriculares, descrição expandida, FAQs (perguntas frequentes) e vídeos de apresentação do curso.

*   **Endpoints Externos Acessados:**
    - Metadata do Curso: `GET central-captacao-standalone-api/curso/{idCurso}`
    - Matriz Curricular: `GET central-captacao-standalone-api/matriz-curricular?idCurso={idCurso}`
*   **Mecânica de Enriquecimento por Scraping:**
    O BFF realiza paralelamente (`Promise.allSettled` no Node ou chamadas sequenciais tratadas no PHP) uma varredura (web scraping) na página comercial da UniCesumar para obter:
    1. **Descrição detalhada:** Extraída da tag `<meta name="description">` ou dos parágrafos de apresentação.
    2. **Vídeo Promocional:** Procura por embeds do YouTube no HTML da página para extrair o `videoId`.
    3. **FAQ (Perguntas Frequentes):** Identifica e extrai os blocos estruturados `<script type="application/ld+json">` com o Schema tipo `FAQPage`.
*   **Caso Especial (Pós-Graduação/Técnicos):**
    Para cursos com prefixo `EPOS_` ou `ETEC_`, busca diretamente a página específica de inscrições em `https://inscricoes.unicesumar.edu.br/view/info/{idCurso}.html` para raspar a duração real do curso (ex: *"10 meses"*) exibida nas Hero banners.
*   **Chamada no Frontend (`src/lib/api.ts`):**
    ```typescript
    export async function fetchCursoConteudo(idCurso: string, urlSlug?: string | null, nmCurso?: string | null) {
      let url = `${PROXY}?action=cursoConteudo&idCurso=${encodeURIComponent(idCurso)}`;
      if (urlSlug) url += `&urlSlug=${encodeURIComponent(urlSlug)}`;
      if (nmCurso) url += `&nmCurso=${encodeURIComponent(nmCurso)}`;
      const r = await fetch(url);
      if (!r.ok) throw new Error('cursoConteudo ' + r.status);
      return r.json();
    }
    ```

---

### Ação: Registro de Leads (`interessado`)
Cadastra o interessado na base oficial da UniCesumar (geração do lead de captação). Este registro é efetuado obrigatoriamente em **2 etapas consecutivas** usando tokens dinâmicos:

#### Fluxo do Servidor:
1. **Passo 1 (Geração do Candidato):** O BFF envia uma requisição POST ao endpoint `candidato/gerarToken` enviando parâmetros UTM nulos ou os recuperados da navegação do lead. Isso retorna um `cdToken` exclusivo da sessão de captação.
2. **Passo 2 (Vinculação de Interesse):** O BFF faz uma requisição PUT para `candidato/{cdToken}/interessado` associando o ID do curso, ID do estado e ID do polo ao candidato.
3. **Passo 3 (Cadastro de Contato):** O BFF faz um segundo PUT para `candidato/{cdToken}/contato` enviando nome, e-mail e telefone de contato do Lead.

*   **Endpoints Externos Utilizados:**
    - `POST central-captacao-standalone-api/candidato/gerarToken`
    - `PUT central-captacao-standalone-api/candidato/{cdToken}/interessado`
    - `PUT central-captacao-standalone-api/candidato/{cdToken}/contato`
*   **Chamada no Frontend (`src/lib/api.ts`):**
    ```typescript
    export async function submitInteressado(payload: any) {
      const r = await fetch(`${PROXY}?action=interessado`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      if (!r.ok) throw new Error('interessado ' + r.status);
      return r.json();
    }
    ```

---

## ⚖️ 3. Tabela Comparativa de Ambientes do BFF

A aplicação possui equivalência funcional total entre os arquivos `server.ts` (Node.js/Express) e `api.php` (PHP/cURL):

| Característica | Node.js BFF (`server.ts`) | PHP BFF (`api.php`) |
| :--- | :--- | :--- |
| **Ambiente de Uso** | Desenvolvimento local e testes | Hospedagem compartilhada (HostGator) |
| **Tecnologia HTTP** | `fetch` nativo (Node 18+) | Extensão `cURL` com SSL desabilitado (`CURLOPT_SSL_VERIFYPEER => false`) |
| **Cache de Token** | Cache em memória (`_oauthToken` e `_oauthExpiry`) | Cache não mantido em estado (re-autentica por requisição) |
| **Scraping** | Leitura de HTML via `fetch` assíncrono paralelo | Leitura de HTML via cURL sequencial |
| **Tratamento de CORS** | Middleware Express adicionando headers de acesso | Headers PHP no topo do arquivo (`Access-Control-Allow-*`) |
| **Compilação** | Requer TypeScript transpilação via Vite | Interpretação nativa direta pelo servidor PHP |
