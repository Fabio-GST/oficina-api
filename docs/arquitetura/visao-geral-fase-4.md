# Visão geral da arquitetura — Fase 4

Arquitetura final do sistema da oficina com **três microsserviços**, cada um com repositório,
banco, filas e pipeline próprios. Este documento reúne o diagrama geral, a comunicação entre os
serviços, a Saga e as justificativas da divisão e das tecnologias. As decisões detalhadas estão
nos ADRs 0007 a 0012 ([`docs/adr`](../adr)).

## 1. Diagrama geral

```mermaid
flowchart LR
  subgraph Usuarios["Usuários"]
    CLI["Cliente<br/>(portal, login por CPF)"]
    ATD["Atendente / mecânico<br/>(login admin)"]
  end

  CLI & ATD --> GW["API Gateway HTTP<br/>oficina-&lt;amb&gt;"]
  GW -->|"POST /auth/cpf"| LAMBDA["Lambda auth por CPF<br/>(oficina-auth-lambda)"]
  GW -->|"VPC Link"| NLB["NLB interno"]
  MP["Mercado Pago<br/>Checkout Pro"] -->|"webhook assinado<br/>/billing/webhooks/mercado-pago"| GW

  subgraph EKS["Amazon EKS — namespaces oficina-hml e oficina-prod"]
    NLB --> TRAEFIK["Traefik<br/>(um por namespace)"]
    TRAEFIK -->|"/"| OS["OS Service<br/>oficina-api<br/>orquestrador da Saga"]
    TRAEFIK -->|"/billing"| BIL["Billing Service<br/>oficina-billing-service"]
    TRAEFIK -->|"/execucao"| EXE["Execução Service<br/>oficina-execucao-service"]
  end

  OS --> MYSQL[("RDS MySQL 8<br/>OS, clientes, veículos, Saga")]
  LAMBDA -.->|"leitura de clientes"| MYSQL
  BIL --> PG[("RDS PostgreSQL 16<br/>orçamentos e pagamentos")]
  EXE --> DDB[("DynamoDB<br/>diagnóstico, catálogo,<br/>estoque e fila de execução")]
  BIL -->|"REST: preferência,<br/>consulta e estorno"| MP

  subgraph MSG["Mensageria (por ambiente)"]
    SNS{{"SNS oficina-eventos-&lt;amb&gt;"}}
    QOS[["SQS oficina-os + DLQ"]]
    QBIL[["SQS oficina-billing + DLQ"]]
    QEXE[["SQS oficina-execucao + DLQ"]]
  end

  OS & BIL & EXE -->|"outbox → publica"| SNS
  SNS -->|"filtro por tipo"| QOS & QBIL & QEXE
  QOS --> OS
  QBIL --> BIL
  QEXE --> EXE

  OS & BIL & EXE -.->|"APM, traces, logs,<br/>eventos de negócio"| NR["New Relic"]
```

Infraestrutura de apoio (fora do diagrama para não poluir):

- **SSM Parameter Store** (`/oficina/*`) liga os repositórios: URL das filas, ARN do tópico,
  endpoint dos bancos, nome do cluster e URL do gateway.
- **Secrets Manager** guarda as credenciais dos bancos; o pipeline monta o Secret do Kubernetes a
  partir dele.
- **GitHub Actions** em cada repositório: CI (lint, testes, cobertura, SonarCloud, build da
  imagem, validação de manifestos e Terraform) e CD (Terraform do serviço, imagem no GHCR e
  `kubectl apply -k` no EKS). `homolog` → `oficina-hml`; `main` → `oficina-prod`.
- **CloudWatch**: um alarme por DLQ, criado pelo Terraform de cada serviço.

## 2. Repositórios

| Repositório                                                                         | Conteúdo                                                                                  | Banco                                             |
| ----------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------- |
| [`oficina-api`](https://github.com/Fabio-GST/oficina-api)                           | OS Service: OS, clientes, veículos, login admin, portal do cliente e orquestrador da Saga | MySQL (RDS, criado pelo `oficina-infra-db`)       |
| [`oficina-billing-service`](https://github.com/Fabio-GST/oficina-billing-service)   | Orçamento, aprovação e recusa, cobrança, webhook e estorno no Mercado Pago                | PostgreSQL (RDS, criado pelo próprio repositório) |
| [`oficina-execucao-service`](https://github.com/Fabio-GST/oficina-execucao-service) | Diagnóstico, catálogo de serviços e peças, estoque, reserva e fila de execução            | DynamoDB (criado pelo próprio repositório)        |
| [`oficina-infra-k8s`](https://github.com/Fabio-GST/oficina-infra-k8s)               | VPC, EKS, Traefik por namespace, tópico SNS, API Gateway e agente New Relic do cluster    | —                                                 |
| [`oficina-infra-db`](https://github.com/Fabio-GST/oficina-infra-db)                 | RDS MySQL do OS Service por ambiente                                                      | —                                                 |
| [`oficina-auth-lambda`](https://github.com/Fabio-GST/oficina-auth-lambda)           | Function de login do cliente por CPF, que emite o JWT aceito pelos três serviços          | lê `clientes` (ADR 0012)                          |

Cada serviço tem `Dockerfile`, manifestos Kustomize (`k8s/base` e overlays `hml`/`prod`),
`terraform/` com as próprias filas e banco, e Swagger em `/docs` (OS), `/billing/docs` e
`/execucao/docs`.

## 3. Comunicação

**Nenhum serviço acessa o banco de outro.** A coordenação entre eles é só por mensagens.

| Tipo                   | De → para                             | Uso                                                                                                                                                     |
| ---------------------- | ------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| REST síncrono          | Usuários → serviços, pelo API Gateway | Abrir e consultar OS, aprovar orçamento, operar diagnóstico e fila de execução                                                                          |
| REST síncrono          | Billing → Mercado Pago                | Criar a preferência de pagamento, consultar o pagamento e estornar                                                                                      |
| Webhook                | Mercado Pago → Billing                | Notificação de pagamento, com assinatura `x-signature` verificada                                                                                       |
| Assíncrono (SNS + SQS) | OS → Execução                         | `IniciarDiagnostico`, `CancelarDiagnostico`, `ReservarPecasEEnfileirar`, `LiberarReservas`                                                              |
| Assíncrono (SNS + SQS) | OS → Billing                          | `GerarOrcamento`, `CancelarOrcamento`, `EstornarPagamento`                                                                                              |
| Assíncrono (SNS + SQS) | Execução e Billing → OS               | 19 eventos de resposta (`DiagnosticoConcluido`, `OrcamentoAprovado`, `PagamentoConfirmado`, `ExecucaoFinalizada`, falhas e confirmações de compensação) |

Garantias da mensageria ([ADR 0009](../adr/0009-mensageria-com-sns-e-sqs.md) e
[ADR 0010](../adr/0010-outbox-transacional-e-consumidor-idempotente.md)):

- **Outbox transacional:** a mensagem é gravada na mesma transação do agregado e publicada depois
  por um laço de segundo plano. Não há mensagem sem dado salvo, nem dado salvo sem mensagem.
- **Consumidor idempotente:** cada mensagem tem um `id`; o serviço registra os ids processados na
  mesma transação do efeito, então uma reentrega do SQS não repete o efeito.
- **DLQ por serviço:** depois de 5 entregas sem sucesso, a mensagem vai para a DLQ, que é medida a
  cada minuto e gera alerta.
- **Contrato versionado:** todas as mensagens seguem o JSON Schema de
  [`docs/contratos`](../contratos/README.md), validado nos testes dos três serviços.

## 4. Saga da Ordem de Serviço

**Estratégia: orquestração**, com o orquestrador no OS Service
([ADR 0008](../adr/0008-saga-orquestrada-no-os-service.md)). O fluxo tem muitos passos, duas
decisões humanas (aprovação e pagamento), prazos e compensações em ordem inversa. Com um
orquestrador, o estado da transação fica em um só lugar (tabela `sagas`), aparece na API
(`GET /work-orders/:id`) e cada serviço conhece só os próprios comandos. Na coreografia, a mesma
lógica ficaria espalhada entre os três serviços, e acompanhar uma OS exigiria juntar eventos de
todos eles.

### Caminho feliz

```mermaid
sequenceDiagram
  autonumber
  participant OS as OS Service (orquestrador)
  participant EXE as Execução Service
  participant BIL as Billing Service
  participant MP as Mercado Pago
  OS->>EXE: IniciarDiagnostico
  EXE-->>OS: DiagnosticoIniciado / DiagnosticoConcluido (itens)
  OS->>BIL: GerarOrcamento
  BIL-->>OS: OrcamentoGerado
  Note over BIL: cliente aprova no portal
  BIL->>MP: cria a preferência de pagamento
  BIL-->>OS: OrcamentoAprovado / CobrancaGerada (link)
  MP->>BIL: webhook: pagamento aprovado
  BIL-->>OS: PagamentoConfirmado
  OS->>EXE: ReservarPecasEEnfileirar
  EXE-->>OS: ExecucaoEnfileirada / ExecucaoIniciada / ExecucaoFinalizada
  Note over OS: Saga CONCLUIDA, OS FINALIZADA
```

### Falha com compensação (peça indisponível)

```mermaid
sequenceDiagram
  autonumber
  participant OS as OS Service (orquestrador)
  participant EXE as Execução Service
  participant BIL as Billing Service
  Note over OS: pagamento já confirmado
  OS->>EXE: ReservarPecasEEnfileirar
  EXE-->>OS: ReservaDePecasFalhou
  Note over OS: Saga COMPENSANDO (ordem inversa)
  OS->>BIL: EstornarPagamento
  BIL-->>OS: PagamentoEstornado
  OS->>BIL: CancelarOrcamento
  BIL-->>OS: OrcamentoCancelado
  OS->>EXE: CancelarDiagnostico
  EXE-->>OS: DiagnosticoCancelado
  Note over OS: Saga COMPENSADA, OS CANCELADA
```

Regras de compensação:

- Cada passo concluído empilha a sua compensação. Numa falha, as compensações saem **uma por vez,
  na ordem inversa**, cada uma esperando a confirmação da anterior.
- A compensação do próprio passo que falhou é descartada, porque não há o que desfazer.
- Uma recusa do orçamento compensa só o diagnóstico, e a OS termina `RECUSADA`.
- Cada espera tem prazo. Um passo sem resposta é compensado; uma compensação sem resposta é
  reenviada até 3 vezes e depois leva a Saga a `FALHA_NA_COMPENSACAO`, que pede ação manual.
- Um evento positivo que chega depois da desistência é desfeito (por exemplo, um pagamento
  confirmado tarde gera `EstornarPagamento`).

## 5. Justificativa da divisão

A divisão segue as áreas do negócio citadas no enunciado, que mudam por motivos e em ritmos
diferentes ([ADR 0007](../adr/0007-divisao-em-tres-microsservicos.md)):

| Serviço              | Por que é um serviço próprio                                                                                                             | Por que este banco                                                                                                                                                                         |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **OS Service**       | É o ponto de contato com o cliente e o dono do ciclo de vida da OS. Concentra o estado da Saga, então é o orquestrador natural.          | **MySQL**: dados relacionais com integridade referencial (cliente → veículo → OS → histórico) e transação local para OS, Saga e outbox. Reaproveita o RDS e o modelo das fases anteriores. |
| **Billing Service**  | Integração externa com o Mercado Pago, regras financeiras e auditoria. Uma falha no provedor de pagamento não pode impedir abrir uma OS. | **PostgreSQL**: transações ACID e controle otimista de concorrência para valores e estados de pagamento, com webhook e prazos agindo ao mesmo tempo.                                       |
| **Execução Service** | Operação da oficina: diagnóstico, catálogo, estoque e fila. Escala com o volume de serviços nas filiais.                                 | **DynamoDB** (NoSQL): acesso por chave, escrita condicional para reservar estoque sem corrida e fila de execução ordenada por índice secundário, sem servidor para administrar.            |

Dois pontos de projeto:

- **Itens da OS nascem no diagnóstico** (Execução), dono do catálogo e do estoque. O OS Service
  guarda uma cópia recebida por evento, só para consulta.
- **Código comum copiado, não compartilhado:** o núcleo (`app/shared`) é copiado nos três
  repositórios para não criar uma biblioteca que acople os ciclos de entrega.

## 6. Tecnologias

| Camada            | Tecnologia                                                        | Motivo                                                                                                     |
| ----------------- | ----------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Serviços          | AdonisJS 6, TypeScript, Clean Architecture                        | Mesma base nos três serviços, herdada das fases anteriores; camadas verificadas por testes de arquitetura  |
| Mensageria        | Amazon SNS + SQS (com DLQ)                                        | Gerenciado, sem broker para operar; filtro por tipo na assinatura; disponível no Learner Lab               |
| Bancos            | RDS MySQL, RDS PostgreSQL, DynamoDB                               | Um por serviço, um relacional e um NoSQL (seção 5)                                                         |
| Pagamento         | Mercado Pago Checkout Pro                                         | Exigência do enunciado; webhook assinado e estorno pela API                                                |
| Execução          | Amazon EKS, Traefik, HPA, Kustomize                               | Plataforma da Fase 3; um Ingress por serviço sob o mesmo gateway                                           |
| Entrada           | API Gateway HTTP + VPC Link + Lambda (CPF)                        | Ponto único de entrada da Fase 3                                                                           |
| Infraestrutura    | Terraform com state em S3/DynamoDB                                | Cada repositório provisiona o que é seu                                                                    |
| CI/CD e qualidade | GitHub Actions, GHCR, SonarCloud, c8                              | Pipeline independente por serviço; gate de cobertura e Quality Gate                                        |
| Testes            | Japa (unitários, integração, HTTP), Cucumber.js (BDD), LocalStack | BDD da Saga ponta a ponta com SNS, SQS e DynamoDB locais ([`e2e`](../../e2e/README.md))                    |
| Observabilidade   | New Relic (APM, traces distribuídos, logs, eventos, alertas)      | Plataforma da Fase 3, estendida à Saga e às filas ([`docs/observabilidade`](../observabilidade/README.md)) |
