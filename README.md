# oficina-api — OS Service da Oficina Mecânica (Tech Challenge SOAT, Fase 4)

**OS Service** do Sistema Integrado de Atendimento e Execução de Serviços de uma oficina
mecânica. Abre e acompanha as **Ordens de Serviço (OS)**, mantém clientes e veículos e
**orquestra a Saga** que coordena os outros dois microsserviços por mensagens assíncronas
(SNS + SQS): o **Execução Service** (diagnóstico, peças e fila de execução) e o **Billing
Service** (orçamento e pagamento no Mercado Pago). Roda em **Kubernetes (Amazon EKS)** atrás de
um **API Gateway**, com banco próprio (**RDS MySQL**) e deploy automático por ambiente.

Desenvolvido com **AdonisJS v6 + TypeScript**, Lucid ORM e arquitetura **DDD / Clean
Architecture** com Linguagem Ubíqua em português.

## Propósito deste repositório

Na Fase 4 o monólito foi dividido em **três microsserviços**, cada um com repositório, banco e
pipeline próprios ([ADR 0007](./docs/adr/0007-divisao-em-tres-microsservicos.md)):

| Repositório | Papel | Banco |
| --- | --- | --- |
| **`oficina-api`** (este) | **OS Service**: OS, clientes, veículos, autenticação de admin e **orquestrador da Saga** | MySQL (RDS) |
| [`oficina-billing-service`](https://github.com/Fabio-GST/oficina-billing-service) | Orçamento, aprovação pelo cliente, cobrança e estorno no Mercado Pago | PostgreSQL (RDS) |
| [`oficina-execucao-service`](https://github.com/Fabio-GST/oficina-execucao-service) | Diagnóstico, catálogo de serviços e peças, estoque e fila de execução | DynamoDB |
| [`oficina-infra-k8s`](https://github.com/Fabio-GST/oficina-infra-k8s) | VPC, EKS, Traefik por namespace, tópico SNS de eventos e API Gateway com VPC Link | — |
| [`oficina-infra-db`](https://github.com/Fabio-GST/oficina-infra-db) | RDS MySQL deste serviço por ambiente e credenciais no Secrets Manager | — |
| [`oficina-auth-lambda`](https://github.com/Fabio-GST/oficina-auth-lambda) | Function que autentica o **cliente por CPF** e emite o JWT aceito pelos serviços ([ADR 0012](./docs/adr/0012-lambda-de-cpf-como-componente-do-os-service.md)) | lê `clientes` |

Os repositórios se comunicam por parâmetros no **SSM Parameter Store** (`/oficina/*`) e
segredos no **Secrets Manager**, sem acoplar os states do Terraform. Os serviços conversam
entre si **só por mensagens** ([ADR 0009](./docs/adr/0009-mensageria-com-sns-e-sqs.md)),
com o contrato em [`docs/contratos`](./docs/contratos/README.md).

### Tecnologias

AdonisJS 6 · TypeScript · Lucid (MySQL 8 / SQLite nos testes) · VineJS · JWT HS256 ·
Japa (testes) · Ajv (contrato das mensagens) · Docker · Kubernetes (EKS) + Kustomize · Terraform ·
GitHub Actions · AWS (EKS, RDS, SNS, SQS, API Gateway, SSM, Secrets Manager) em conta **AWS
Academy Learner Lab** · New Relic.

---

## Sumário

- [Arquitetura da solução (Fase 4)](#arquitetura-da-solução-fase-4)
- [Saga da Ordem de Serviço](#saga-da-ordem-de-serviço)
- [Deploy automático no EKS (CI/CD)](#deploy-automático-no-eks-cicd)
- [Documentação](#documentação)
- [Collection das APIs](#collection-das-apis)
- [Arquitetura](#arquitetura)
- [Como executar com Docker](#como-executar-com-docker-recomendado)
- [Como executar localmente](#como-executar-localmente)
- [Autenticação](#autenticação)
- [Endpoints](#endpoints)
- [Observabilidade](#observabilidade-new-relic-correlação-e-healthcheck)
- [Deploy em Kubernetes](#deploy-em-kubernetes)
- [Testes e cobertura](#testes-e-cobertura)
- [Segurança](#segurança)

---

## Arquitetura da solução (Fase 4)

```mermaid
flowchart LR
  U[Cliente / Atendente] --> GW["API Gateway HTTP<br/>(oficina-infra-k8s)"]
  GW -->|"POST /auth/cpf"| LAMBDA["Lambda auth por CPF"]
  GW -->|VPC Link| NLB["NLB interno → Traefik<br/>(um por namespace)"]

  subgraph EKS["EKS — namespaces oficina-hml / oficina-prod"]
    NLB -->|"/"| OS["OS Service<br/>(este repo)"]
    NLB -->|"/billing"| BIL["Billing Service"]
    NLB -->|"/execucao"| EXE["Execução Service"]
  end

  OS --> MYSQL[("RDS MySQL")]
  LAMBDA -->|"leitura de clientes"| MYSQL
  BIL --> PG[("RDS PostgreSQL")]
  EXE --> DDB[("DynamoDB")]
  BIL <--> MP["Mercado Pago"]

  OS -->|"comandos e eventos (outbox)"| SNS{{"Tópico SNS<br/>oficina-eventos-&lt;amb&gt;"}}
  BIL --> SNS
  EXE --> SNS
  SNS -->|"filtro por tipo"| QOS[["SQS oficina-os-&lt;amb&gt;<br/>+ DLQ"]] --> OS
  SNS --> QBIL[["SQS billing + DLQ"]] --> BIL
  SNS --> QEXE[["SQS execução + DLQ"]] --> EXE
```

- **Um banco por serviço**: este serviço guarda a OS, o cliente, o veículo e o **estado da
  Saga** no MySQL. Nenhum outro serviço acessa esse banco (a Lambda de CPF é tratada como
  componente deste serviço).
- **Comunicação assíncrona**: comandos e eventos passam pelo tópico SNS do ambiente; cada
  serviço assina só os tipos que atende e tem a sua fila com DLQ. As mensagens saem por um
  **outbox transacional** e são consumidas de forma **idempotente**
  ([ADR 0010](./docs/adr/0010-outbox-transacional-e-consumidor-idempotente.md)).
- **Dois tipos de JWT, um só segredo (HS256)**: o administrador faz login por e-mail/senha nesta
  API (`papel: admin`); o cliente faz login por CPF na Function (`papel: cliente`).
- **Ambientes**: `homolog` → namespace `oficina-hml`; `main` → `oficina-prod`, no mesmo cluster.
- **Sem IAM próprio** (restrição do Learner Lab): não há OIDC nem IRSA. Os pods usam a role do
  nó para SNS e SQS, e o pipeline monta o Secret do Kubernetes a partir do Secrets Manager.

---

## Saga da Ordem de Serviço

A abertura da OS dispara uma **Saga orquestrada** por este serviço
([ADR 0008](./docs/adr/0008-saga-orquestrada-no-os-service.md)). Escolhemos **orquestração**
em vez de coreografia porque o fluxo tem muitos passos, decisões humanas (aprovação, pagamento),
prazos e compensações em ordem inversa: com um orquestrador, o estado da transação fica em um
só lugar (`sagas`), é consultável pela API e cada serviço só conhece os próprios comandos.

```mermaid
sequenceDiagram
  participant OS as OS Service (orquestrador)
  participant EXE as Execução Service
  participant BIL as Billing Service
  OS->>EXE: IniciarDiagnostico
  EXE-->>OS: DiagnosticoConcluido (itens)
  OS->>BIL: GerarOrcamento
  BIL-->>OS: OrcamentoGerado
  Note over BIL: cliente aprova no portal
  BIL-->>OS: OrcamentoAprovado / CobrancaGerada (link do Mercado Pago)
  BIL-->>OS: PagamentoConfirmado
  OS->>EXE: ReservarPecasEEnfileirar
  EXE-->>OS: ExecucaoEnfileirada → ExecucaoIniciada → ExecucaoFinalizada
```

| Passo | Comando enviado | Resposta de sucesso | Falha | Compensação empilhada |
| --- | --- | --- | --- | --- |
| Diagnóstico | `IniciarDiagnostico` (Execução) | `DiagnosticoConcluido` | `DiagnosticoFalhou` | `CancelarDiagnostico` |
| Orçamento | `GerarOrcamento` (Billing) | `OrcamentoGerado` | — | `CancelarOrcamento` |
| Aprovação | — (decisão do cliente no Billing) | `OrcamentoAprovado` | `OrcamentoRecusado`, `OrcamentoExpirado` | — |
| Pagamento | — (Mercado Pago, no Billing) | `PagamentoConfirmado` | `PagamentoRecusado` | `EstornarPagamento`, `LiberarReservas` |
| Reserva e fila | `ReservarPecasEEnfileirar` (Execução) | `ExecucaoEnfileirada` | `ReservaDePecasFalhou` | — |
| Execução | — | `ExecucaoFinalizada` | — | (fim da Saga) |

**Compensações.** Em qualquer falha, recusa, prazo vencido ou cancelamento pela oficina, a Saga
entra em `COMPENSANDO` e envia as compensações **uma por vez, na ordem inversa** em que foram
empilhadas. A compensação do próprio passo que falhou é descartada (não há o que desfazer). A OS
só recebe o status final (`RECUSADA` ou `CANCELADA`) quando a última compensação é confirmada
(`COMPENSADA`). Um `EstornoFalhou`, ou três reenvios sem resposta, leva a Saga a
`FALHA_NA_COMPENSACAO`, que exige ação manual.

**Prazos.** Cada espera tem um prazo (`PRAZO_*_MINUTOS`): diagnóstico 72 h, decisão do cliente
8 dias, pagamento 48 h e resposta de um serviço 30 min. Um verificador roda a cada 30 s em cada
pod; um prazo vencido compensa a Saga ou, durante a compensação, reenvia o mesmo comando.

**Eventos atrasados.** Um evento positivo que chega depois de a Saga desistir é desfeito: um
`OrcamentoGerado` tardio gera `CancelarOrcamento`, um `PagamentoConfirmado` gera
`EstornarPagamento` e uma `ExecucaoEnfileirada` gera `LiberarReservas`.

**Decisões da oficina.** A renegociação (`POST /work-orders/:id/renegotiation`) cancela o
orçamento vigente e pede um novo diagnóstico com `revisao + 1`. O cancelamento
(`POST /work-orders/:id/cancellation`) só é aceito antes de a OS entrar na fila de execução.
A entrega do veículo acontece fora da Saga.

O estado completo (passo, prazo, pilha de compensações e histórico) aparece no campo `saga` de
`GET /work-orders/:id`. Os testes de cada caminho estão em
[`tests/integration/ordens-servico/saga.spec.ts`](./tests/integration/ordens-servico/saga.spec.ts).

---

## Deploy automático no EKS (CI/CD)

| Workflow | Gatilho | O que faz |
| --- | --- | --- |
| [`ci.yml`](./.github/workflows/ci.yml) | PR e push em `homolog`/`main` | lint, typecheck, testes (SQLite), cobertura com gate de 99%, SonarCloud com Quality Gate, build, build da imagem sem push, renderização dos overlays Kustomize e `terraform validate` |
| [`cd.yml`](./.github/workflows/cd.yml) | push em `homolog` (→ **hml**) e `main` (→ **prod**) | imagem no GHCR (`sha` + `hml`/`prod`); `terraform apply` da fila SQS, DLQ e assinatura no tópico ([`terraform/`](./terraform)); kubeconfig via SSM; ConfigMap `oficina-infra` (fila e tópico do SSM); Secret a partir do Secrets Manager; `kubectl apply`; Job de migração; `rollout status`; smoke test pelo API Gateway |

### Secrets e variáveis necessários no GitHub

Em **Settings → Environments** crie `hml` e `prod` (em `prod`, adicione *required reviewers*
para aprovação manual) e configure em cada um:

| Secret | Origem |
| --- | --- |
| `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_SESSION_TOKEN` | Credenciais temporárias do Learner Lab (painel *AWS Details* → *AWS CLI*). **Expiram a cada sessão**: atualize após cada *Start Lab*, antes de fazer push |
| `APP_KEY` | 32+ caracteres aleatórios (`node ace generate:key`) |
| `JWT_SECRET` | Segredo HS256: **o mesmo** da Function `oficina-auth-lambda` e dos outros serviços do ambiente |
| `NEW_RELIC_LICENSE_KEY` | *Ingest license key* da conta New Relic (opcional: vazio desliga o agente APM) |

| Variable (repositório) | Uso |
| --- | --- |
| `TF_STATE_BUCKET`, `TF_LOCK_TABLE` | Bucket S3 e tabela DynamoDB do state remoto (os mesmos dos outros repositórios); a chave é `oficina-api/<amb>.tfstate` |
| `SONAR_ORGANIZATION`, `SONAR_PROJECT_KEY` | Organização e chave do projeto no SonarCloud |

O secret de repositório `SONAR_TOKEN` (token do SonarCloud) habilita a análise no CI; sem ele o
passo é pulado com um aviso.

### Branches protegidas

`main` e `homolog` só recebem alterações por pull request, com os três jobs do CI aprovados
(`Lint, testes e build`, `Validar manifestos Kubernetes (Kustomize)` e `Validar Terraform`).
Push direto e force push são bloqueados, inclusive para
administradores. A mesma regra vale nos repositórios do Billing e do Execução, cada um com os
seus jobs.

As credenciais do banco (`DB_*`) **não** ficam no GitHub: o CD as lê do Secrets Manager
`oficina/<ambiente>/db`, publicado pelo `oficina-infra-db`.

> A imagem no GHCR precisa ser **pública** (Packages → oficina-api → *Change visibility*) ou o
> cluster precisará de um `imagePullSecret`; o pipeline assume a imagem pública.

### Ordem de provisionamento

1. `oficina-infra-k8s`: VPC, EKS, namespaces, Traefik e tópico SNS de eventos.
2. `oficina-infra-db`: RDS MySQL e Secrets Manager.
3. **Este repo**: push em `homolog` cria a fila do serviço e sobe a API em `oficina-hml`.
4. `oficina-billing-service` e `oficina-execucao-service`, na mesma sequência.
5. `oficina-infra-k8s` com `HABILITAR_GATEWAY=true`: API Gateway + VPC Link → NLB do Traefik.
6. `oficina-auth-lambda`: rota `POST /auth/cpf` no gateway.

---

## Documentação

Este repositório concentra a **documentação arquitetural** do projeto. O modelo de dados (ER e
justificativa do banco) fica no repositório do banco e é linkado aqui. O enunciado da Fase 2 e
o seu resumo continuam em [`docs/tech-challenge-fase-2.md`](./docs/tech-challenge-fase-2.md).

### Arquitetura

| Documento | Conteúdo |
| --- | --- |
| [**Visão geral da Fase 4**](./docs/arquitetura/visao-geral-fase-4.md) | Diagrama geral com os três microsserviços, bancos e mensageria; comunicação; Saga (caminho feliz e compensação); justificativa da divisão e das tecnologias |
| [Diagrama de componentes](./docs/arquitetura/diagrama-de-componentes.md) | Visão de nuvem: API Gateway, Lambda, EKS, RDS, SSM/Secrets Manager, GitHub Actions e New Relic, por repositório |
| [Diagramas de sequência](./docs/arquitetura/diagrama-de-sequencia.md) | Autenticação por CPF, uso do token no portal do cliente e abertura de Ordem de Serviço |
| [Modelo de dados (ER)](https://github.com/Fabio-GST/oficina-infra-db/blob/main/docs/modelo-de-dados.md) | Justificativa formal do MySQL/RDS, diagrama ER, relacionamentos e ajustes propostos — no repo `oficina-infra-db` |

### RFCs (decisões técnicas em discussão → aceitas)

| RFC | Decisão |
| --- | --- |
| [0001 — Escolha da nuvem](./docs/rfc/0001-escolha-da-nuvem.md) | AWS (conta Academy Learner Lab) e as adaptações às suas restrições |
| [0002 — Banco gerenciado](./docs/rfc/0002-banco-gerenciado.md) | RDS MySQL 8 por ambiente; por que relacional, por que MySQL, ajustes no modelo |
| [0003 — Estratégia de autenticação](./docs/rfc/0003-estrategia-de-autenticacao.md) | CPF via Function Serverless, JWT HS256 compartilhado, papéis `admin`/`cliente` |
| [0004 — Observabilidade](./docs/rfc/0004-observabilidade.md) | New Relic (APM, infra K8s, logs com `trace.id`), dashboards e alertas exigidos |

### ADRs (decisões arquiteturais permanentes)

| ADR | Decisão |
| --- | --- |
| [0001 — Arquitetura orientada a eventos](./docs/adr/0001-arquitetura-orientada-a-eventos.md) | Barramento de eventos de domínio in-process com publicação após commit (Fase 2) |
| [0002 — Segregação em quatro repositórios](./docs/adr/0002-segregacao-em-quatro-repositorios.md) | Um state por repositório; contrato via SSM Parameter Store e Secrets Manager |
| [0003 — API Gateway como ponto único de entrada](./docs/adr/0003-api-gateway-como-ponto-unico-de-entrada.md) | HTTP API + VPC Link → NLB interno; rota `/auth/cpf` para a Lambda |
| [0004 — HPA por CPU e memória](./docs/adr/0004-hpa-por-cpu-e-memoria.md) | HPA 2–5 réplicas + Cluster Autoscaler no node group |
| [0005 — Comunicação síncrona HTTP e eventos internos](./docs/adr/0005-comunicacao-sincrona-http-e-eventos-internos.md) | HTTP entre serviços, eventos de domínio dentro da aplicação, sem broker nesta fase |
| [0006 — Migrações pertencem à aplicação](./docs/adr/0006-migracoes-pertencem-a-aplicacao.md) | Lucid + Job de migração no CD; o repo do banco provisiona e documenta |
| [0007 — Divisão em três microsserviços](./docs/adr/0007-divisao-em-tres-microsservicos.md) | OS Service (MySQL), Billing Service (PostgreSQL) e Execução Service (DynamoDB) (Fase 4) |
| [0008 — Saga orquestrada no OS Service](./docs/adr/0008-saga-orquestrada-no-os-service.md) | Orquestrador no OS Service, com passos, compensações e estado persistido |
| [0009 — Mensageria com SNS e SQS](./docs/adr/0009-mensageria-com-sns-e-sqs.md) | Um tópico por ambiente, uma fila com DLQ por serviço; HTTP só para leituras |
| [0010 — Outbox e consumidor idempotente](./docs/adr/0010-outbox-transacional-e-consumidor-idempotente.md) | Mensagem gravada na transação do agregado; consumo deduplicado pelo `id` |
| [0011 — Pagamento na aprovação do orçamento](./docs/adr/0011-pagamento-na-aprovacao-do-orcamento.md) | Cobrança no Mercado Pago antes da execução; estorno como compensação |
| [0012 — Lambda de CPF como componente do OS Service](./docs/adr/0012-lambda-de-cpf-como-componente-do-os-service.md) | Leitura restrita de `clientes`; os outros serviços não alcançam o banco |

Os contratos das mensagens entre os serviços estão em [`docs/contratos`](./docs/contratos/README.md).

### Outros

| Documento | Conteúdo |
| --- | --- |
| [Roteiro do vídeo da Fase 4](./docs/roteiro-video-fase-4.md) | Cena a cena (≤ 15 min): fluxo completo da OS, Saga com compensação, resiliência, deploy com testes, monitoramento e trace distribuído |
| [Roteiro do vídeo da Fase 3](./docs/roteiro-video-fase-3.md) | Cena a cena (≤ 15 min) cobrindo autenticação, pipeline, deploy, APIs, dashboard, logs e traces |
| [Mapa de Contexto](./docs/diagrama-de-contexto.md) | Eventos entre os bounded contexts |
| [Documentação da Fase 1](./docs/documentacao-fase-1.md) | Documento de entrega: visão geral, Linguagem Ubíqua, fluxos DDD por contexto e relatório SonarQube |
| [Enunciado da Fase 2](./docs/tech-challenge-fase-2.md) | Requisitos obrigatórios e entregáveis da Fase 2 |

---

## Collection das APIs

- **Especificação OpenAPI 3:** [`docs/openapi.json`](./docs/openapi.json), importável no
  Postman/Insomnia (File → Import) para gerar a collection com todas as rotas.
- **Swagger UI interativo:** `/docs` com a aplicação em execução (spec bruta em `/swagger`).

A especificação é gerada das anotações dos controllers por `npm run docs:gerar`, que grava
`swagger.json`. O Dockerfile roda esse comando antes do build, e em produção o serviço serve o
arquivo gerado. Depois de mudar rotas, copie o `swagger.json` para `docs/openapi.json`.

---

## Vídeo demonstrativo

- **Fase 4** (até 15 min — fluxo completo da OS pelos três serviços, Saga com falha e
  compensação, deploy automatizado com testes, monitoramento e rastreamento distribuído):
  _link a publicar após a gravação_ — roteiro em
  [`docs/roteiro-video-fase-4.md`](./docs/roteiro-video-fase-4.md).
- **Fase 3** (até 15 min — autenticação por CPF, pipeline, deploy, APIs protegidas, dashboard,
  logs e traces): **[assistir ao vídeo](https://drive.google.com/file/d/1RDWC32xFUaCeHpzbTpB_Rg1yz7Fi58Ie/view?usp=sharing)** — roteiro em
  [`docs/roteiro-video-fase-3.md`](./docs/roteiro-video-fase-3.md).
- **Fase 2** (12min20s — deploy, CI/CD, consumo das APIs e escalabilidade automática):
  **[assistir ao vídeo](https://drive.google.com/file/d/1wLm3q3dAi6ljX0bM3NB71IYAEVS5qotA/view?usp=sharing)**.

---

## Arquitetura

Serviço **modular em camadas**, organizado por **bounded contexts**, com as camadas nomeadas
segundo o Clean Architecture (entities, use cases, interface adapters, frameworks & drivers):

```
app/
  shared/                      # Building blocks de DDD, mensageria (outbox, publicador, consumidor) e SQL
  modulos/
    autenticacao/              # Usuários administrativos + JWT
    clientes/                  # Clientes (CPF/CNPJ)
    veiculos/                  # Veículos (placa)
    ordens-servico/            # Núcleo: OS, Saga da ordem e orquestrador
  politicas/                   # Reações aos eventos de domínio (avisos ao cliente, telemetria)
terraform/                     # Fila SQS do serviço, DLQ e assinatura no tópico do ambiente
```

Os módulos de serviços, estoque e pagamento saíram deste repositório na Fase 4 (Execução e
Billing). A migração `1700000000013` retira as tabelas deles.

Cada módulo segue:

```
<contexto>/
  entities/            # entidades, objetos-de-valor, eventos, servicos de dominio
  use-cases/           # casos de uso (orquestração) + DTOs + ports/ (interfaces de repositório)
  interface-adapters/  # controllers, gateways (repositórios Lucid + mapeadores), manipuladores de mensagens
  frameworks-drivers/  # models Lucid, validadores VineJS, fabrica (composition root)
```

**DDD desacoplado:** as entidades e Objetos de Valor são puros (sem dependência do ORM). As
interfaces de repositório (ports) pertencem ao anel dos casos de uso; as implementações Lucid
ficam nos gateways e são conectadas aos casos de uso por uma _composition root_
(`frameworks-drivers/fabrica.ts`). A `SagaDaOrdem` também é uma entidade pura: recebe um evento
e devolve os comandos a enviar, e o orquestrador grava a Saga, a OS e as mensagens do outbox na
mesma transação.

### Conceitos da Linguagem Ubíqua

`OrdemServico` (raiz de agregado) · `ItemOrdemServico` · `SagaDaOrdem` · `Cliente` · `Veiculo` ·
`Usuario` · Objetos de Valor: `Documento` (CPF/CNPJ), `Placa`, `Dinheiro`, `StatusOrdemServico`.

**Ciclo de vida da OS (máquina de estados):**
`Recebida → EmDiagnostico → AguardandoAprovacao → AguardandoPagamento → EmExecucao → Finalizada → Entregue`.
Desvios: **renegociação** (volta a `EmDiagnostico`), **recusa** (`Recusada`: orçamento recusado
ou expirado, pagamento não concluído) e **cancelamento** (`Cancelada`: pela oficina ou por falha
de um serviço). Os dois estados terminais só são aplicados depois das compensações da Saga.
Cada OS tem uma **prioridade** (`NORMAL`/`ALTA`) definida na abertura.

### Eventos de Domínio e Políticas

Dentro do serviço, os **Eventos de Domínio** são publicados após o commit (barramento
in-process; ver `app/shared/frameworks-drivers/eventos`) e as **Políticas** (`app/politicas`)
reagem a eles. Registro no boot: `start/eventos.ts`.

| Evento | Política → ação |
| --- | --- |
| `ordem-servico.aberta` | Avisa o cliente + registra `OrdemServicoCriada` na telemetria |
| `ordem-servico.status-alterado` | Avisa o cliente + registra `OrdemServicoMudouStatus` |

Para fora do serviço, as mesmas mudanças viram mensagens no outbox: `OrdemServicoAberta`,
`StatusDaOrdemServicoAlterado` e `OrdemServicoCancelada`, além dos comandos da Saga.

Mais detalhes: [ADR 0001](./docs/adr/0001-arquitetura-orientada-a-eventos.md),
[ADR 0010](./docs/adr/0010-outbox-transacional-e-consumidor-idempotente.md) e o
[Mapa de Contexto](./docs/diagrama-de-contexto.md).

---

## Por que MySQL

- O domínio é **relacional e transacional** (OS ↔ cliente ↔ veículo ↔ itens ↔ Saga). As
  transações **ACID** são a base do outbox: a OS, o estado da Saga e as mensagens a publicar
  são gravados numa única transação (Unidade de Trabalho).
- Suporte de primeira classe no **Lucid** (ORM do AdonisJS) e facilidade para subir o ambiente
  completo via Docker Compose.

---

## Como executar com Docker (recomendado)

Pré-requisitos: Docker + Docker Compose.

```bash
# 1. (opcional) copie o arquivo de variáveis
cp .env.example .env

# 2. suba a API + MySQL (aplica migrations e popula dados de exemplo automaticamente)
docker compose up --build
```

- API: <http://localhost:3333>
- Documentação Swagger: <http://localhost:3333/docs>

O serviço `app` executa, no boot: `migration:run` → `db:seed` → inicia o servidor. Com
`MENSAGERIA_DRIVER=memoria` o serviço roda isolado: as mensagens ficam no outbox e não saem
do processo. Para rodar a Saga ponta a ponta com os três serviços e o LocalStack, veja
[`e2e/README.md`](./e2e/README.md).

---

## Como executar localmente

Pré-requisitos: Node.js 24+ e um MySQL acessível.

```bash
npm install
cp .env.example .env          # ajuste as credenciais do MySQL e o JWT_SECRET
node ace migration:run        # cria as tabelas
node ace db:seed              # cria o admin e os clientes de exemplo
npm run dev                   # inicia em modo desenvolvimento (http://localhost:3333)
```

---

## Autenticação

As rotas protegidas exigem **JWT HS256** no header `Authorization: Bearer <token>`. Há dois
portadores, verificados pelo mesmo middleware e distinguidos pela claim `papel`:

| Papel | Quem emite | Claims | Acesso |
| --- | --- | --- | --- |
| `admin` | `POST /auth/login` desta API (e-mail/senha) | `sub` (id do usuário), `nome`, `email`, `papel`, `exp` | Todas as rotas administrativas |
| `cliente` | `POST /auth/cpf` da Function [`oficina-auth-lambda`](https://github.com/Fabio-GST/oficina-auth-lambda), pelo API Gateway | `sub` (id do cliente), `cpf`, `papel`, `exp` | `GET /me` e o portal (`/me/vehicles`, `/me/work-orders`) |

Um token de cliente em rota administrativa recebe **403** (`ACESSO_NEGADO`); token ausente,
inválido, expirado ou sem `papel` recebe **401**. O contrato das claims com a Function é
garantido pelo teste [`tests/unit/contrato-jwt.spec.ts`](./tests/unit/contrato-jwt.spec.ts):
`JWT_SECRET` e algoritmo precisam ser idênticos nos dois repositórios.

Clientes têm o campo **`ativo`** (`PUT /customers/:id` com `{"ativo": false}` inativa): a
Function recusa o login de cliente inativo. O seeder cria clientes de demonstração com CPF
válido (`111.444.777-35` e `529.982.247-25` ativos; `123.456.789-09` inativo).

**Administrador inicial** (criado pelo seeder):

| E-mail              | Senha        |
| ------------------- | ------------ |
| `admin@oficina.com` | `admin12345` |

```bash
# obter o token
curl -X POST http://localhost:3333/auth/login \
  -H "Content-Type: application/json" \
  -d '{"email":"admin@oficina.com","senha":"admin12345"}'
```

> A consulta pública de andamento da OS (`GET /work-orders/:id/tracking`) e o healthcheck
> (`/health`, `/health/ready`) **não** exigem token.

---

## Endpoints

> URLs em inglês (convenção REST); o domínio por trás usa a Linguagem Ubíqua em português.
> Documentação interativa completa em **`/docs`**, incluindo glossário da Linguagem Ubíqua,
> mapeamento rota → conceito de domínio, ciclo de vida da OS e exemplos de request/response.

| Método | Rota                                | Auth   | Descrição                                          |
| ------ | ----------------------------------- | ------ | -------------------------------------------------- |
| GET    | `/health`                           | —      | Liveness                                           |
| GET    | `/health/ready`                     | —      | Readiness (consulta o banco)                       |
| POST   | `/auth/login`                       | —      | Autentica o admin e retorna o JWT                  |
| POST   | `/auth/register`                    | JWT    | Cadastra novo administrador                        |
| GET    | `/me`                               | JWT*   | Claims do portador (admin ou cliente)              |
| CRUD   | `/customers`                        | JWT    | Clientes                                           |
| GET    | `/customers/by-document/:doc`       | JWT    | Identifica cliente por CPF/CNPJ                    |
| CRUD   | `/vehicles`                         | JWT    | Veículos (`?clienteId=` filtra)                    |
| GET    | `/vehicles/by-plate/:placa`         | JWT    | Busca veículo por placa                            |
| PATCH  | `/vehicles/:id/owner`               | JWT    | Vincula/transfere veículo a cliente                |
| GET    | `/work-orders`                      | JWT    | Lista OS                                           |
| POST   | `/work-orders`                      | JWT    | Abre a OS e inicia a Saga (pede o diagnóstico)     |
| GET    | `/work-orders/:id`                  | JWT    | Detalha a OS com o estado da Saga                  |
| POST   | `/work-orders/:id/renegotiation`    | JWT    | Renegocia: novo diagnóstico (202)                  |
| POST   | `/work-orders/:id/cancellation`     | JWT    | Cancela antes da execução e compensa (202)         |
| POST   | `/work-orders/:id/delivery`         | JWT    | Entrega do veículo                                 |
| GET    | `/work-orders/:id/tracking`         | —      | Acompanhamento público da OS                       |
| GET    | `/metrics/average-execution-time`   | JWT    | Tempo médio de execução das OS                     |
| GET    | `/me/vehicles`                      | Cliente | Veículos do cliente autenticado                   |
| GET    | `/me/work-orders`                   | Cliente | OS do cliente autenticado                         |
| GET    | `/me/work-orders/:id`               | Cliente | OS com orçamento e link de pagamento vigentes     |

O orçamento, a aprovação, a recusa e o pagamento ficam no **Billing Service** (`/billing/*`);
o diagnóstico, o catálogo, o estoque e a fila ficam no **Execução Service** (`/execucao/*`).

`JWT` = exige papel `admin`; `JWT*` = qualquer portador válido; `Cliente` = papel `cliente`.

---

## Observabilidade: New Relic, correlação e healthcheck

Plataforma: **New Relic** ([RFC 0004](./docs/rfc/0004-observabilidade.md)). Dashboards
importáveis, consultas NRQL e as condições de alerta estão em
[`docs/observabilidade/`](./docs/observabilidade/README.md).

- **APM**: o agente `newrelic` é carregado antes da aplicação
  (`NODE_OPTIONS="-r newrelic --import newrelic/esm-loader.mjs"` no ConfigMap) com a configuração
  de [`newrelic.cjs`](./newrelic.cjs): app `oficina-api-<amb>` (`NEW_RELIC_APP_NAME`) e traces
  distribuídos. Sem `NEW_RELIC_LICENSE_KEY` (local e testes) o agente **não inicia**.
- **Eventos de negócio** (porta `Telemetria`, no-op nos testes): `OrdemServicoCriada` ao abrir a
  OS, `OrdemServicoMudouStatus { de, para, duracaoMs }` a cada transição (derivado de
  `historico_status_os`) e `IntegracaoFalhou { integracao: email, erro }` quando o SMTP
  falha. Falhas ao processar uma mensagem da fila vão para o log com o contexto da mensagem.
- **Saga e mensageria (Fase 4)**: `SagaEncerrada { estado, desfecho, duracaoMs }`,
  `SagaCompensacaoIniciada { passo }` e `SagaPrazoVencido { passo, atrasoMs }`, publicados depois
  do commit a partir dos eventos de domínio da Saga, e `FilaDeMensagens { fila, visiveis }`, que
  mede a fila e a DLQ a cada minuto nos três serviços. Alimentam a página _Saga e mensageria_ do
  dashboard e os alertas de **mensagens na DLQ**, **Saga parada** e **falha na compensação**.
- **Trace distribuído entre os serviços**: o contexto do trace vai como atributo das mensagens no
  SNS/SQS e é retomado pelo consumidor, então a Saga de uma OS aparece como um único trace com
  spans do OS Service, do Billing e do Execução
  ([detalhes](./docs/observabilidade/README.md#rastreamento-distribuído-pela-saga)).
- **Logs com `trace.id`**: `@newrelic/pino-enricher` acrescenta `trace.id`/`span.id` às linhas JSON
  do pino, coletadas pelo `nri-bundle` do cluster (repo `oficina-infra-k8s`).

- **`x-request-id`**: cada requisição recebe um id de correlação. Se o header vier do API
  Gateway (ou de qualquer cliente) ele é reaproveitado; caso contrário a API gera um UUID. O id
  vai em **todos os logs da requisição** (child logger com `request_id`) e volta no header
  `x-request-id` da resposta, inclusive em erros.
- **Log estruturado por requisição** (JSON em produção, via pino): `metodo`, `rota`, `status`,
  `duracaoMs`, `usuarioId` e `papel`.
- **Healthcheck**: `GET /health` (liveness — o processo responde) e `GET /health/ready`
  (readiness — executa `select 1` no banco; `503` se o RDS estiver inacessível). O Deployment
  usa um em cada probe, para o pod só receber tráfego quando consegue falar com o banco.

---

## Deploy em Kubernetes

Os manifestos estão em [`/k8s`](./k8s) com **Kustomize**: `base/` (ConfigMap, Deployment,
Service `ClusterIP`, Ingress na raiz `/`, HPA e Job de migração) e `overlays/hml` e
`overlays/prod` (namespace, réplicas, nível de log e tag da imagem). O `Secret oficina-secrets`
e o ConfigMap `oficina-infra` (fila e tópico) não são versionados: o CD os monta. Passo a
passo manual, validação local e demonstração do HPA em [`k8s/README.md`](./k8s/README.md):

```bash
kubectl kustomize k8s/overlays/hml | kubectl apply -f -
```

A fila SQS do serviço, a DLQ (com alarme no CloudWatch) e a assinatura no tópico ficam em
[`terraform/`](./terraform): o filtro da assinatura lista os eventos que movem a Saga e tem de
coincidir com `EVENTOS_DA_SAGA` no orquestrador.

---

## Testes e cobertura

Testes com **Japa** (runner oficial do AdonisJS), em três suítes:

- **unit** (`tests/unit`): domínio e aplicação em memória, **sem banco**. Inclui a máquina de
  estados da `SagaDaOrdem` (`saga-da-ordem.spec.ts`) e a mensageria (`mensageria.spec.ts`).
- **integration** (`tests/integration`): repositórios, outbox e consumidor contra o banco, e a
  **Saga completa** (`ordens-servico/saga.spec.ts`): fluxo feliz, cada compensação, prazos,
  reenvios, eventos atrasados e decisões da oficina. Toda mensagem publicada é validada contra
  [`docs/contratos/mensagens.schema.json`](./docs/contratos/mensagens.schema.json).
- **functional** (`tests/functional`): fluxos via HTTP, incluindo `fluxo_os.spec.ts`, que leva
  uma OS da abertura à entrega respondendo às mensagens dos outros serviços.

```bash
npm run test:ci                         # todas as suítes (usado no CI)
npm run test:ci -- unit integration     # só algumas suítes
npm run coverage:sonar                  # cobertura (lcov) com gate de 99% de linhas
```

**Saga ponta a ponta (BDD).** Os cenários em Gherkin de [`e2e/`](./e2e/README.md) rodam com
Cucumber.js contra os três serviços reais e o LocalStack (SNS, SQS e DynamoDB). Cobrem o fluxo
feliz, a recusa do orçamento, o estorno por falta de peça, a reentrega de uma mensagem e o
Billing fora do ar:

```bash
npm run saga:subir && npm run test:bdd
```

### Evidência de cobertura

Medida em 14/12/2026 com `npm run coverage:sonar` sobre o build compilado (232 testes):

| Métrica | Cobertura |
| --- | --- |
| Linhas | **99,60%** |
| Instruções | 99,59% |
| Funções | 99,38% |
| Ramos | 97,16% |

O CI repete essa medição a cada PR e push. Ele falha se a cobertura de linhas ficar abaixo de
99%, publica o `lcov.info` como artefato (`cobertura-lcov`) e o envia ao SonarCloud, onde o
Quality Gate também precisa passar. O requisito da Fase 4 é de 80%.

### Banco de testes

As suítes `integration` e `functional` usam **SQLite em memória** (driver `better-sqlite3`),
selecionado por `DB_CONNECTION=sqlite` no `.env.test` — **não exigem MySQL**, são rápidas e
autocontidas (ideais para CI). O ciclo é automatizado:

- as migrations são aplicadas uma vez por suíte (`tests/bootstrap.ts`);
- cada teste roda numa **transação global** que sofre rollback ao final (isolamento), via o
  helper `prepararBanco(group, { comAdmin })` em `tests/helpers/banco.ts`;
- `prepararBanco` também semeia o admin e oferece `logarComoAdmin(client)` para os testes HTTP.

---

## Análise de qualidade (SonarCloud e SonarQube local)

No CI, a análise roda no **SonarCloud** a cada PR, com Quality Gate (ver
[Deploy automático](#deploy-automático-no-eks-cicd)). Para analisar localmente, sem conta, há uma
stack de análise estática (bugs, code smells, vulnerabilidades, duplicação e cobertura) via
Docker, isolada do runtime da aplicação (`docker-compose.sonar.yml`: SonarQube + Postgres +
scanner).

```bash
# 1. Sobe o SonarQube + banco (aguarde ~1-2 min até ficar UP)
docker compose -f docker-compose.sonar.yml up -d sonarqube sonar-db

# 2. (forma automatizada) gera cobertura, token e roda o scanner de uma vez
bash scripts/sonar-analyze.sh

# --- ou manualmente ---
npm run coverage:sonar          # gera coverage/lcov.info (suíte unitária)
$env:SONAR_TOKEN="<token>"      # token gerado em http://localhost:9000 (admin/admin)
npm run sonar                   # roda o scanner

# 3. Resultado no dashboard
#    http://localhost:9000  (projeto: oficina-backend)
```

> Se o SonarQube reiniciar em loop, o Elasticsearch interno pode exigir `vm.max_map_count`:
> `wsl -d docker-desktop sysctl -w vm.max_map_count=262144` (Docker Desktop/WSL2).

---

## Segurança

- Autenticação **JWT** (HS256) com autorização por **papel** (`admin`/`cliente`); rotas
  administrativas só com `admin`.
- Segredos fora do git: credenciais do banco no **Secrets Manager**, chaves da aplicação nos
  secrets do GitHub por ambiente; o pipeline monta o Secret do Kubernetes a cada deploy.
- Validação de entrada com **VineJS** e validação de **dados sensíveis** no domínio
  (dígitos verificadores de **CPF/CNPJ**, formato de **placa**).
- Senhas armazenadas com **hash** (scrypt, via serviço de hash do AdonisJS).

O relatório de análise de vulnerabilidades (scan de dependências) está em
[`SECURITY.md`](./SECURITY.md).

---

## Scripts úteis

| Script                   | Descrição                         |
| ------------------------ | --------------------------------- |
| `npm run dev`            | Servidor em desenvolvimento (HMR) |
| `npm run build`          | Build de produção (`./build`)     |
| `npm run typecheck`      | Checagem de tipos                 |
| `npm run lint`           | ESLint                            |
| `npm run test:unit`      | Testes unitários (sem banco)      |
| `npm run test:integration` | Testes de integração (SQLite)   |
| `npm run test:functional`  | Testes funcionais HTTP (SQLite) |
| `npm run coverage:sonar` | Cobertura (lcov) para o SonarQube |
| `npm run docs:gerar`     | Gera o `swagger.json` (OpenAPI)   |
| `npm run saga:subir`     | Sobe os três serviços com LocalStack |
| `npm run test:bdd`       | Cenários BDD da Saga ponta a ponta |
| `npm run saga:descer`    | Derruba o ambiente da Saga        |
| `npm run sonar`          | Roda o scanner do SonarQube       |
| `node ace migration:run` | Aplica migrations                 |
| `node ace db:seed`       | Popula dados iniciais             |
