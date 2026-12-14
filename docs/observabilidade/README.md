# Observabilidade — New Relic (RFC 0004 e Fase 4)

Implementação da [RFC 0004](../rfc/0004-observabilidade.md), estendida na Fase 4 aos três
microsserviços: APM de cada serviço, rastreamento distribuído que atravessa as mensagens da Saga,
infraestrutura do Kubernetes, logs JSON correlacionados por `trace.id` e eventos de negócio para
os dashboards e alertas.

| Arquivo                                              | Conteúdo                                                                            |
| ---------------------------------------------------- | ----------------------------------------------------------------------------------- |
| [`dashboard-oficina.json`](./dashboard-oficina.json) | Dashboard completo para **importar** no New Relic (Dashboards → _Import dashboard_) |
| [`alertas.md`](./alertas.md)                         | NRQL e limiares das condições de alerta (API, Kubernetes, Saga e DLQ)               |

## Como os dados chegam ao New Relic

| Camada                  | Onde está                                                                                       | O que envia                                                                                      |
| ----------------------- | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| **APM da API**          | `newrelic.cjs` + `NODE_OPTIONS="-r newrelic --import newrelic/esm-loader.mjs"` (ConfigMap)      | `Transaction` por rota (latência, Apdex, erros), consultas MySQL, traces distribuídos            |
| **Eventos de negócio**  | porta `Telemetria` (`app/shared/use-cases/telemetria.ts`) → adaptador `TelemetriaNewRelic`      | `OrdemServicoCriada`, `OrdemServicoMudouStatus`, `IntegracaoFalhou` (custom events)              |
| **Logs em contexto**    | pino JSON + `@newrelic/pino-enricher` (`config/logger.ts`)                                      | cada linha com `trace.id`, `span.id`, `entity.guid` e o `request_id` do middleware de correlação |
| **Infra do Kubernetes** | Helm `nri-bundle` no repo [`oficina-infra-k8s`](https://github.com/Fabio-GST/oficina-infra-k8s) | `K8sPodSample`, `K8sContainerSample`, eventos do cluster e coleta dos logs (`Log`)               |

## Rastreamento distribuído pela Saga

Uma requisição que abre a OS gera um trace que segue pelos três serviços, mesmo com SNS e SQS no
meio:

1. Quando um caso de uso grava uma mensagem na caixa de saída, o adaptador `RastreamentoNewRelic`
   captura o contexto do trace atual (`traceparent`, `tracestate` e `newrelic`) e o guarda junto
   com a mensagem (`caixa-de-saida-sql.ts` e, no Execução, `caixa-de-saida-documentos.ts`).
2. O publicador envia esses cabeçalhos como **atributos da mensagem** SNS, que a assinatura com
   entrega bruta repassa ao SQS (`publicador-sns.ts`).
3. O consumidor de cada serviço abre uma transação de segundo plano
   `OtherTransaction/Mensageria/<tipo>` e aceita os cabeçalhos recebidos
   (`acceptDistributedTraceHeaders('Queue', ...)`), que vira filha do mesmo trace.

No New Relic, o trace aparece em _APM → Distributed tracing_ com os spans de `oficina-api`,
`oficina-billing-service` e `oficina-execucao-service`. Sem `NEW_RELIC_LICENSE_KEY`, os serviços
usam `RastreamentoNulo` e as mensagens seguem sem esses atributos. A consulta abaixo lista os traces
que passaram por mais de um serviço:

```sql
SELECT uniqueCount(appName) FROM Span
WHERE appName RLIKE 'oficina-(api|billing-service|execucao-service)-.*'
FACET trace.id SINCE 1 hour ago
```

### Eventos de negócio

| Evento                    | Publicado por                                                                                                                                                              | Atributos                                                                                                            |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `OrdemServicoCriada`      | política `RegistrarCriacaoDaOS` em `ordem-servico.aberta`                                                                                                                  | `ordemServicoId`, `clienteId`, `veiculoId`                                                                           |
| `OrdemServicoMudouStatus` | política `RegistrarMudancaDeStatusDaOS` em cada evento de transição (`diagnostico-iniciado`, `orcamento-gerado`, `aprovada`, `recusada`, `finalizada`, `veiculo-entregue`) | `ordemServicoId`, `de`, `para`, `duracaoMs` (tempo que a OS ficou no status `de`, derivado de `historico_status_os`) |
| `IntegracaoFalhou`        | adaptador de e-mail (SMTP) e middleware do webhook de orçamento                                                                                                            | `integracao` (`email` \| `webhook`), `erro`, `assunto`/`rota`                                                        |

### Eventos da Saga e da mensageria (Fase 4)

| Evento                    | Publicado por                                                                                                    | Atributos                                                                                             |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `SagaEncerrada`           | política `RegistrarEncerramentoDaSaga` quando a Saga chega a `CONCLUIDA`, `COMPENSADA` ou `FALHA_NA_COMPENSACAO` | `sagaId`, `ordemServicoId`, `estado`, `desfecho`, `motivo`, `duracaoMs` (desde o início da Saga)      |
| `SagaCompensacaoIniciada` | política `RegistrarCompensacaoDaSaga` quando um passo falha e a Saga começa a desfazer                           | `sagaId`, `ordemServicoId`, `passo` (onde falhou), `motivo`                                           |
| `SagaPrazoVencido`        | política `RegistrarPrazoVencidoDaSaga` quando o laço de prazos encontra um passo sem resposta                    | `sagaId`, `ordemServicoId`, `passo`, `estado`, `atrasoMs`                                             |
| `FilaDeMensagens`         | laço `filas` de cada serviço (`MonitorarFilas`), a cada minuto                                                   | `servico` (`os`, `billing`, `execucao`), `fila` (`principal` ou `dlq`), `visiveis`, `emProcessamento` |

Os três primeiros nascem como eventos de domínio da `SagaDaOrdem` e só chegam às políticas depois
do commit, então uma transação desfeita não gera telemetria. O `FilaDeMensagens` lê os atributos
aproximados da fila e da DLQ (`GetQueueAttributes`); as URLs vêm do ConfigMap `oficina-infra`
(`SQS_FILA_URL` e `SQS_DLQ_URL`, lidas do SSM pelo CD).

A renegociação (`AGUARDANDO_APROVACAO → EM_DIAGNOSTICO`) não emite evento de domínio e por isso
não gera `OrdemServicoMudouStatus`; a próxima transição contabiliza o tempo desde ela.

Sem `NEW_RELIC_LICENSE_KEY` (local e testes) a porta usa `TelemetriaNula` e o agente fica
desligado — o módulo `newrelic` nem é importado.

## Configuração

1. Crie uma conta gratuita no New Relic (100 GB/mês) e copie a **ingest license key**
   (_API keys_ → tipo _INGEST - LICENSE_).
2. No repositório `oficina-api`, cadastre o secret `NEW_RELIC_LICENSE_KEY` nos environments
   `hml` e `prod`. O CD o coloca no Secret `oficina-secrets`; o `NEW_RELIC_APP_NAME`
   (`oficina-api-hml` / `oficina-api-prod`) vem do ConfigMap do overlay.
   Faça o mesmo nos repositórios `oficina-billing-service` e `oficina-execucao-service`, com a
   mesma chave: os três serviços precisam reportar à mesma conta para o trace distribuído se
   juntar (`oficina-billing-service-<amb>` e `oficina-execucao-service-<amb>`).
3. No repositório `oficina-infra-k8s`, cadastre o mesmo secret `NEW_RELIC_LICENSE_KEY` (o CD o
   passa como `TF_VAR_new_relic_license_key` para o Helm `nri-bundle`, cluster `oficina`).
4. Importe o [`dashboard-oficina.json`](./dashboard-oficina.json) e crie as condições de
   [`alertas.md`](./alertas.md).
5. (Uptime) crie um monitor **Synthetics → Ping** em `GET {gateway}/health` a cada 5 minutos.

## Consultas NRQL dos painéis

O dashboard tem seis páginas: _API_, _Saga e mensageria_, _Microsserviços_, _Kubernetes_,
_Negócio (OS)_ e _Logs e traces_. Algumas consultas:

Desfecho das Sagas nas últimas 24 horas:

```sql
SELECT count(*) FROM SagaEncerrada FACET estado SINCE 1 day ago
```

Mensagens paradas na DLQ de cada serviço:

```sql
SELECT max(visiveis) FROM FilaDeMensagens WHERE fila = 'dlq' FACET servico TIMESERIES AUTO
```

Latência p95 por rota:

```sql
SELECT percentile(duration * 1000, 50, 95) FROM Transaction
WHERE appName LIKE 'oficina-api-%' FACET request.uri TIMESERIES AUTO
```

CPU e memória por pod da API:

```sql
SELECT average(cpuUsedCores) AS 'CPU (cores)', average(memoryWorkingSetBytes) / 1e6 AS 'Memória (MB)'
FROM K8sContainerSample WHERE clusterName = 'oficina' AND containerName = 'api'
FACET podName TIMESERIES AUTO
```

Volume diário de OS:

```sql
SELECT count(*) FROM OrdemServicoCriada WHERE appName LIKE 'oficina-api-%'
TIMESERIES 1 day SINCE 30 days ago
```

Tempo médio por status (minutos):

```sql
SELECT average(duracaoMs) / 60000 AS 'minutos' FROM OrdemServicoMudouStatus
WHERE appName LIKE 'oficina-api-%' FACET de SINCE 7 days ago
```

Falhas de integração:

```sql
SELECT count(*) FROM IntegracaoFalhou WHERE appName LIKE 'oficina-api-%'
FACET integracao TIMESERIES AUTO
```

Logs de uma requisição a partir do trace:

```sql
SELECT timestamp, level, message, request_id FROM Log WHERE trace.id = '<trace.id>'
```
