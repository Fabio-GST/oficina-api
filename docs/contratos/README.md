# Contratos de mensagens entre os microsserviços

Catálogo dos comandos e eventos trocados pelo OS Service, pelo Billing Service e pelo Execução
Service. As decisões que dão origem a estes contratos estão nos ADRs
[0007](../adr/0007-divisao-em-tres-microsservicos.md),
[0008](../adr/0008-saga-orquestrada-no-os-service.md),
[0009](../adr/0009-mensageria-com-sns-e-sqs.md) e
[0010](../adr/0010-outbox-transacional-e-consumidor-idempotente.md).

- Esquema: [`mensagens.schema.json`](./mensagens.schema.json) (JSON Schema draft-07).
- Exemplos válidos, na ordem em que ocorrem: [`exemplos/fluxo-feliz.json`](./exemplos/fluxo-feliz.json)
  e [`exemplos/compensacao-sem-pecas.json`](./exemplos/compensacao-sem-pecas.json).

Este repositório é a fonte dos contratos. Os outros dois serviços mantêm uma cópia do esquema e a
usam nos testes de publicação e de consumo.

## Envelope

| Campo | Tipo | Descrição |
| --- | --- | --- |
| `id` | UUID | Identificador único da mensagem; chave de idempotência do consumidor |
| `tipo` | texto | Nome do comando ou evento (tabelas abaixo) |
| `versao` | inteiro | Versão do contrato de `dados` para o tipo |
| `origem` | `os`, `billing` ou `execucao` | Serviço que publicou |
| `sagaId` | UUID | Saga à qual a mensagem pertence |
| `ordemServicoId` | UUID | Ordem de Serviço |
| `causadaPor` | UUID, opcional | `id` da mensagem que originou esta |
| `ocorridoEm` | data e hora ISO 8601 | Momento do fato ou da emissão do comando |
| `dados` | objeto | Conteúdo específico do tipo, validado por `definitions.dados.<tipo>` |

Atributos da mensagem no SNS/SQS: `tipo`, `versao`, `sagaId`, `traceparent` e `newrelic`. O
filtro das assinaturas usa `tipo`.

Valores monetários trafegam em **centavos** (inteiro). Identificadores são UUID gerados no
domínio de cada serviço.

## Comandos

Enviados pelo orquestrador (OS Service). Nome no imperativo; têm um único destinatário.

| Comando | Destino | Efeito esperado | Respostas |
| --- | --- | --- | --- |
| `IniciarDiagnostico` | Execução | Abre o diagnóstico da OS (ou uma nova revisão) | `DiagnosticoIniciado`, depois `DiagnosticoConcluido` ou `DiagnosticoFalhou` |
| `CancelarDiagnostico` | Execução | Descarta o diagnóstico (compensação) | `DiagnosticoCancelado` |
| `GerarOrcamento` | Billing | Calcula e envia o orçamento ao cliente | `OrcamentoGerado` |
| `CancelarOrcamento` | Billing | Invalida o orçamento e a cobrança pendente (compensação) | `OrcamentoCancelado` |
| `EstornarPagamento` | Billing | Estorna o pagamento no Mercado Pago (compensação) | `PagamentoEstornado` ou `EstornoFalhou` |
| `ReservarPecasEEnfileirar` | Execução | Reserva as peças e coloca a OS na fila de execução | `ExecucaoEnfileirada` ou `ReservaDePecasFalhou` |
| `LiberarReservas` | Execução | Devolve as peças reservadas e retira a OS da fila (compensação) | `ReservasLiberadas` |

## Eventos

Fatos já ocorridos. Nome no particípio.

### Publicados pelo Execução Service

| Evento | Quando |
| --- | --- |
| `DiagnosticoIniciado` | O mecânico assumiu o diagnóstico |
| `DiagnosticoConcluido` | Diagnóstico fechado, com serviços e peças e seus preços |
| `DiagnosticoFalhou` | Não foi possível diagnosticar ou o serviço não é atendido |
| `DiagnosticoCancelado` | Compensação concluída |
| `ExecucaoEnfileirada` | Peças reservadas e OS na fila |
| `ReservaDePecasFalhou` | Estoque insuficiente; nenhuma peça fica reservada |
| `ExecucaoIniciada` | O mecânico iniciou o reparo |
| `ExecucaoFinalizada` | Reparo concluído e peças baixadas do estoque |
| `ReservasLiberadas` | Compensação concluída |

### Publicados pelo Billing Service

| Evento | Quando |
| --- | --- |
| `OrcamentoGerado` | Orçamento calculado e enviado ao cliente |
| `OrcamentoAprovado` | O cliente aprovou |
| `OrcamentoRecusado` | O cliente recusou |
| `OrcamentoExpirado` | Prazo de aprovação vencido |
| `OrcamentoCancelado` | Compensação concluída |
| `CobrancaGerada` | Cobrança criada no Mercado Pago, com link de pagamento |
| `PagamentoConfirmado` | Webhook confirmou o pagamento |
| `PagamentoRecusado` | Pagamento recusado, cancelado ou cobrança expirada |
| `PagamentoEstornado` | Compensação concluída |
| `EstornoFalhou` | O estorno não pôde ser feito; exige ação manual |

### Publicados pelo OS Service

| Evento | Quando |
| --- | --- |
| `OrdemServicoAberta` | OS criada e Saga iniciada |
| `StatusDaOrdemServicoAlterado` | Qualquer mudança de status da OS |
| `OrdemServicoCancelada` | Saga compensada |

Estes três não têm consumidor obrigatório nesta fase; existem para projeções e relatórios.

## Assinaturas por fila

| Fila | Tipos recebidos |
| --- | --- |
| `oficina-execucao-{ambiente}` | `IniciarDiagnostico`, `CancelarDiagnostico`, `ReservarPecasEEnfileirar`, `LiberarReservas` |
| `oficina-billing-{ambiente}` | `GerarOrcamento`, `CancelarOrcamento`, `EstornarPagamento` |
| `oficina-os-{ambiente}` | Todos os eventos do Execução Service e do Billing Service |

## Regras de evolução

- Acrescentar campo **opcional** não muda a `versao`.
- Remover campo, torná-lo obrigatório ou mudar o significado exige nova `versao`; o publicador
  mantém a anterior até todos os consumidores migrarem.
- O consumidor ignora tipos que não conhece e rejeita (para a DLQ) versões que não suporta.
- Toda alteração de contrato é feita primeiro neste diretório, no mesmo pull request que
  atualiza os exemplos.
