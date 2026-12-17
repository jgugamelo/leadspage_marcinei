# Documentação de Extração de Dados da UniCesumar (API Oficial + Scraping + Fallback)

Esta documentação explica em detalhes como os dados acadêmicos, valores de mensalidades, polos e conteúdos de cursos são extraídos **em tempo real** do site oficial da UniCesumar — com foco em reutilização para um **agente de atendimento via WhatsApp**.

A implementação de referência neste projeto está em:
- Node.js/TypeScript: [`server/ucService.ts`](file:///Users/jgugamelo/Downloads/unicesumar_leadspage/server/ucService.ts) (exposto via Express em [`server.ts`](file:///Users/jgugamelo/Downloads/unicesumar_leadspage/server.ts) na rota `/api/uc`)
- PHP (espelho para produção): [`public/api.php`](file:///Users/jgugamelo/Downloads/unicesumar_leadspage/public/api.php)

---

## 1. Visão Geral da Arquitetura de Extração

A extração combina **3 fontes de dados em ordem de prioridade** para garantir dados atualizados (preços, bolsas e ofertas reais do site) com alta disponibilidade:

```mermaid
flowchart TD
    A[Agente WhatsApp / Cliente] --> B[Camada BFF / Extrator]
    B -->|1. Prioridade| C["API Nova do Site<br/>unicesumar.edu.br/api/v1/"]
    B -->|2. Conteúdo Rico| D["Página do Curso Next.js RSC<br/>unicesumar.edu.br/cursos/..."]
    B -->|3. Fallback e Leads| E["Gateway Legado OAuth2<br/>gateway.unicesumar.edu.br"]
```

| Ordem | Fonte | Base URL | O que extrai |
| :--- | :--- | :--- | :--- |
| **1** | **API Nova Oficial** | `https://www.unicesumar.edu.br/api/v1/` | Catálogo de cursos, estados, polos/unidades, preços/ofertas e matriz curricular |
| **2** | **Página do Curso (Next.js RSC)** | `https://www.unicesumar.edu.br/cursos/...` | Descrição completa ("Sobre o curso"), destaques, mercado de trabalho e FAQ |
| **3** | **Gateway Legado (Reserva + Leads)** | `https://gateway.unicesumar.edu.br/` | Fallback quando a API nova falha e envio oficial de leads (`interessado`) |

---

## 2. Fonte 1: API Nova Oficial (`unicesumar.edu.br/api/v1/`)

A API nova não exige token OAuth, mas exige **headers de navegador** simulando uma origem válida do próprio site da UniCesumar.

### Headers Obrigatórios

```http
Accept: application/json
User-Agent: Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36
Origin: https://www.unicesumar.edu.br
Referer: https://www.unicesumar.edu.br/cursos/
Accept-Language: pt-BR,pt;q=0.9
```

### Normalização de Resposta (`itemsOf`)

A API nova pode devolver listas em formatos ligeiramente diferentes dependendo da rota. Sempre normalize nesta ordem:
1. Se a resposta já for um array (`Array.isArray(j)`), use-o diretamente.
2. Caso contrário, verifique `j.items`, depois `j.data.items`, depois `j.data`.
3. Se `j.success === false`, trate como erro (`j.error?.message`).

---

### Endpoints da API Nova

#### 2.1. Catálogo de Cursos
Retorna todos os cursos disponíveis, já com categoria, modalidade, duração e preços iniciais ("a partir de").

- **Requisição:** `GET https://www.unicesumar.edu.br/api/v1/courses/unicesumar`
- **Campos principais extraídos por item:**
  - `courseId` → `idCurso` (ex.: `EGRAD_ADM`, `EPOS_...`)
  - `name` → `nmCurso`
  - `courseCategory` → mapeado para `EGRAD` (`GRADUACAO`), `EPOS` (`POS_GRADUACAO`), `ETEC` (`TECNICO`)
  - `modality` → `EAD`, `SEMIPRESENCIAL` ou `PRESENCIAL`
  - `modalityName` / `courseType` → ex.: `BACHARELADO`, `TECNÓLOGO`, `ESPECIALIZAÇÃO`
  - `contentstack.showcase_course_data.duration` ou `duration` → duração (convertida em meses)
  - `contentstack.showcase_course_data.description` → descrição curta
  - `contentstack.featured_card.href` → `cdUrlCurso` (URL relativa da página do curso para scraping de conteúdo)
  - `minPrice`, `firstPaymentAmount`, `originalPrice` → valores de referência iniciais
  - `area` → área/nicho do curso

> **Importante:** Guarde `idCurso`, `modalidade`, `cdCategoria` e `cdUrlCurso` do catálogo, pois os próximos endpoints exigem esses parâmetros.

---

#### 2.2. Estados Disponíveis por Curso
Lista as UFs onde o curso possui oferta ativa.

- **Requisição:** `GET https://www.unicesumar.edu.br/api/v1/locations/unicesumar/states`
- **Query Params:**
  | Parâmetro | Exemplo | Obrigatório |
  | :--- | :--- | :--- |
  | `countryId` | `90` (Brasil) | Sim |
  | `courseId` | `EGRAD_ADM` | Sim |
  | `modality` | `EAD` | Sim |
  | `courseCategory` | `GRADUACAO` | Sim |
- **Campos extraídos:** `stateCode` (ex.: `"PR"`, `"SP"`), `name` (ex.: `"Paraná"`).

---

#### 2.3. Polos / Unidades por Curso e Estado
Lista os polos disponíveis em uma determinada UF para o curso escolhido.

- **Requisição:** `GET https://www.unicesumar.edu.br/api/v1/campuses/unicesumar`
- **Query Params:**
  | Parâmetro | Exemplo | Observação |
  | :--- | :--- | :--- |
  | `stateCode` | `sp` | **Sempre em minúsculas** |
  | `courseId` | `EGRAD_ADM` | Do catálogo |
  | `modality` | `EAD` | Do catálogo |
  | `courseCategory` | `GRADUACAO` | Do catálogo |
- **Campos extraídos:**
  - `campusId` → `idPolo`
  - `name` → `nmPolo`
  - `address` → `dsEndereco`
  - `cityName` → `nmCidade`
  - `phone` → `nrTelefone`
  - `stateCode` → `sgEstado`
  - `campusTypeName` → `tpUnidade`

---

#### 2.4. Preço e Oferta em Tempo Real (por Curso + Polo)
A consulta de preço segue **2 etapas** na API nova porque cursos EAD/Semipresenciais retornam oferta única, enquanto Presenciais retornam uma lista de ofertas por turno:

1. **Tentativa 1 — Oferta Única (EAD / Semipresencial):**
   - **Requisição:** `GET https://www.unicesumar.edu.br/api/v1/courses/unicesumar/offer`
   - **Query Params:** `courseId`, `campusId` (`idPolo`), `modality`
   - **Campos extraídos** (de `o.data` ou da raiz `o`):
     - `firstPaymentAmount` (fallback `price`) → `vlPrimeira` (1ª mensalidade)
     - `price` → `vlDemais` (mensalidade com bolsa/desconto)
     - `originalPrice` → `vlDemaisBruto` (valor integral sem bolsa)
     - `percentual` → `percentualBolsa`
     - `periodName` (se `period !== 'SEM_PERIODO'`) → `dsTurno`
     - `duration`, `beginDate`, `endDate`
     - `externalStateId` / `externalCourseId` → úteis se precisar enviar lead no gateway legado.

2. **Tentativa 2 — Lista de Ofertas por Turno (Presencial):**
   - **Requisição:** `GET https://www.unicesumar.edu.br/api/v1/courses/unicesumar/offers`
   - **Query Params:** `courseId`, `campusId`, `modality`
   - **Lógica:** Filtra itens com `pricing.recurringAmount != null`, ordena pelo menor `recurringAmount`, usa o menor como oferta principal e mantém todos os turnos em `turnos[]` (`period.name`, `pricing.recurringAmount`, `pricing.firstPaymentAmount`).

---

#### 2.5. Matriz Curricular e Pré-requisitos
Retorna as disciplinas organizadas por módulo/período, disciplinas optativas e pré-requisitos de ingresso.

- **Requisição:** `GET https://www.unicesumar.edu.br/api/v1/courses/unicesumar/composition`
- **Query Params:** `courseId`, `modality`
- **Campos extraídos:**
  - `curriculumMatrix.disciplinesList[]`: `periodNumber`, `periodLabel`, `disciplines[]`, `optionalDisciplines[]`
  - `requirements[]`: `title` ou `description`

---

## 3. Fonte 2: Extração de Conteúdo da Página do Curso (Next.js RSC)

A API nova não retorna a descrição longa, os diferenciais, o mercado de trabalho nem o FAQ completo. Esses dados estão embutidos no HTML da página oficial do curso (`https://www.unicesumar.edu.br{cdUrlCurso}`), renderizada em **Next.js App Router (React Server Components)** com dados do **Contentstack**.

### Como funciona o parser (`parseCoursePage`)

1. **Requisição HTML:** Faz `GET` na URL do curso (`cdUrlCurso`) com `Accept: text/html`. Valida se não houve redirect para fora de `/cursos/`.
2. **Decodificação do Flight Payload (`decodeFlight`):**
   - Extrai todos os blocos `self.__next_f.push([1,"..."])` do HTML.
   - Faz `JSON.parse` de cada string escapada e concatena em um único buffer de texto (`flight`).
3. **Extração das Seções CMS (`sectionData`):**
   - Localiza `"name":"section_about_course"`, `"name":"area_atuacao"` e `"name":"faq"`.
   - A partir de cada marcador, encontra o objeto `{"data": ...}` usando contagem balanceada de chaves (`{` / `}`).
4. **Resolução de Referências RSC (`resolveRef`):**
   - No payload do Next.js, textos grandes ou objetos são referenciados como `"$56"` (ID hexadecimal).
   - Se o payload tiver `56:T<hex_len>,`, lê exatamente `hex_len` bytes UTF-8 a partir da vírgula.
   - Se tiver `56:{...}` ou `56:[...]`, extrai o JSON balanceado.
5. **Limpeza de Texto:**
   - `section_about_course`: extrai `main_content.content` (HTML limpo para texto) e `badge[].description` (destaques).
   - `area_atuacao`: extrai `title`, `description` e `carrousel[].title` (oportunidades de carreira).
   - `faq`: percorre `items[]` convertendo a árvore Rich Text (`question_json_rte` e `answer_json_rte`) em texto simples (`rteText`).
   - **Fallback de descrição:** `<meta name="description" content="...">` do HTML.

---

## 4. Fonte 3: Gateway Legado (`gateway.unicesumar.edu.br`) — Reserva e Envio de Leads

O gateway antigo é usado em **dois cenários**:
1. **Fallback automático** quando a API nova estiver fora do ar ou não retornar determinado curso/estado/polo/preço.
2. **Registro oficial de leads (`interessado`)**, que ainda ocorre exclusivamente no gateway legado.

### 4.1. Autenticação OAuth 2.0 (`client_credentials`)

- **Endpoint:** `POST https://gateway.unicesumar.edu.br/auth-server/oauth/token`
- **Headers:**
  - `Authorization`: `Basic QVVUSF9TRVJWRVI6c2VjcmV0` (decodificado de array ASCII no código)
  - `Content-Type`: `application/x-www-form-urlencoded`
- **Body:** `grant_type=client_credentials`
- **Retorno:** `{ "access_token": "<JWT>" }` — cacheado em memória por **55 minutos**.

Todas as requisições seguintes ao gateway legado usam `https://gateway.unicesumar.edu.br/central-captacao-standalone-api/` com o header `Authorization: bearer <access_token>`.

### 4.2. Endpoints de Consulta Reserva

| Dado | Endpoint Legado | Regra de Fallback Especial |
| :--- | :--- | :--- |
| Cursos | `GET curso?idPais=90` | Prefixos `ESPRE_` → `EGRAD_` (Semipresencial) e `HPOS_` → `EPOS_` |
| Estados | `GET estado?idPais=90&idCurso={idCurso}` | Se `EGRAD_` vier vazio, tenta `ESPRE_...` |
| Polos | `GET polo?idPais=90&idCurso={idCurso}&idEstado={idEstadoNum}` | Converte sigla (`SP`) para `idEstado` numérico; tenta `ESPRE_` se vazio |
| Preço | `GET curso?idCurso={idCurso}&idPolo={idPolo}` | Tenta `EGRAD_` → `ESPRE_` → rota alternativa `polo/{idPolo}?idCurso={idCurso}` |
| Curso (meta) | `GET curso/{idCurso}` | Tenta `EGRAD_` → `ESPRE_` |
| Matriz | `GET matriz-curricular?idCurso={idCurso}` | Agrupa por `nrSerieIdeal` |

### 4.3. Envio de Lead em 3 Etapas (`postInteressado`)

Para cadastrar um interessado no CRM oficial da UniCesumar:

1. **Gerar token de sessão do candidato:**
   - `POST central-captacao-standalone-api/candidato/gerarToken`
   - Body JSON com UTMs (`dsUtmCampaign`, `dsUtmMedium`, `dsUtmSource`, `dsUtmContent`, `dsUtmTerm`, `dsGclid`) e `cdIp: ""`.
   - Retorna `{ cdToken }`.
2. **Vincular curso, estado e polo:**
   - `PUT central-captacao-standalone-api/candidato/{cdToken}/interessado`
   - Body: `{ pais: { idPais: 90 }, curso: { idCurso }, estado: { idEstado }, polo: { idPolo } }`
   - Retorna `{ idCandidato, cdToken }`.
3. **Registrar contato do lead:**
   - `PUT central-captacao-standalone-api/candidato/{token2}/contato`
   - Body: `{ nmCandidato, dsEmail, nrTelefone, idOpcaoEnsinoMedio: null }` (`nrTelefone` apenas dígitos).

---

## 5. Como Usar no Agente de Atendimento por WhatsApp (Tempo Real)

Você tem **duas formas** de integrar seu agente de WhatsApp:

### Opção A (Recomendada): Consumir o BFF já pronto (`/api/uc` ou `api.php`)

Em vez de reimplementar o parser Next.js RSC, o cache e os fallbacks no bot, o agente pode fazer requisições HTTP simples para o próprio BFF:

| Action | Método | Parâmetros | Uso no Agente WhatsApp |
| :--- | :--- | :--- | :--- |
| `cursos` | `GET` | — | Buscar/filtrar cursos pelo nome pedido pelo aluno |
| `estados` | `GET` | `idCurso` | Verificar em quais estados o curso está disponível |
| `polos` | `GET` | `idCurso`, `idEstado` (UF, ex: `SP`) | Listar polos/cidades disponíveis para o aluno escolher |
| `preco` | `GET` | `idCurso`, `idPolo` | Informar 1ª mensalidade, valor com bolsa, valor bruto e turnos |
| `cursoConteudo` | `GET` | `idCurso` | Responder dúvidas sobre ementa/matriz, duração, mercado e FAQ |
| `interessado` | `POST` | JSON (`nome`, `whatsapp`, `email`, `id_curso`, `id_polo`, `id_estado`) | Enviar o lead qualificado para a UniCesumar |
| `diagnostico` | `GET` | — | Healthcheck de todas as fontes (API nova, página, gateway legado) |
| `limparCache` | `GET` | — | Forçar atualização imediata do cache em memória/disco |

**Exemplo de chamada:**
```bash
GET https://seu-dominio.com/api/uc?action=preco&idCurso=EGRAD_ADM&idPolo=423
```

---

### Opção B: Fluxo Conversacional Recomendado para o Bot no WhatsApp

Para consultas em tempo real sem sobrecarregar o usuário ou a API:

1. **Identificação do Curso:** Consulte `cursos` (cache de 1h) e faça busca fuzzy pelo nome/área/modalidade que o usuário digitou.
2. **Localização (UF + Cidade/Polo):**
   - Pergunte o estado (UF) e valide em `estados`.
   - Pergunte a cidade e filtre os resultados de `polos` (que já retorna `nmCidade`, `nmPolo`, `dsEndereco` e `nrTelefone`).
3. **Consulta de Valor em Tempo Real:**
   - Chame `preco` com `idCurso` + `idPolo`.
   - Apresente `vlPrimeira` (1ª mensalidade), `vlDemais` (demais mensalidades), `vlDemaisBruto` (valor sem bolsa) e `turnos` (se presencial).
4. **Tira-dúvidas (Sob demanda):**
   - Só chame `cursoConteudo` se o aluno perguntar sobre disciplinas (`matriz`), mercado de trabalho (`mercado`), pré-requisitos (`prerequisitos`) ou perguntas frequentes (`faq`).
5. **Conversão / Matrícula:**
   - Ao coletar `nome`, `whatsapp` (já disponível na sessão) e `email`, dispare `POST ?action=interessado`.

---

## 6. Boas Práticas de Performance e Cache para Tempo Real

O extrator implementa políticas de cache e resiliência essenciais para evitar lentidão no WhatsApp ou bloqueios por excesso de requisições:

| Tipo de Dado | TTL Recomendado | Motivo |
| :--- | :--- | :--- |
| Catálogo de cursos | **1 hora** (`3600s`) | Lista muda raramente |
| Estados e polos | **1 hora** (`3600s`) | Rede de polos é estável |
| Ofertas e preços | **15 minutos** (`900s`) | Garante valores e bolsas atualizados em tempo real |
| Conteúdo da página e matriz | **6 horas** (`21600s`) | Scraping de HTML é mais pesado e raramente muda |
| Circuit breaker de falha | **60 segundos** (`60s`) | Evita martelar a API nova se ela cair temporariamente |

Outras proteções já implementadas em [`server/ucService.ts`](file:///Users/jgugamelo/Downloads/unicesumar_leadspage/server/ucService.ts):
- **Deduplicação `inflight`:** Se 10 usuários no WhatsApp consultarem o mesmo curso/preço ao mesmo tempo com cache vazio, apenas 1 requisição externa é feita e todas aguardam a mesma `Promise`.
- **Timeout controlado:** `12s` para APIs JSON e `15s` para HTML da página do curso (`AbortController` no Node / `CURLOPT_TIMEOUT` no PHP).
