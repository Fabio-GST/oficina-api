# ADR 0009 — Mensageria entre serviços com SNS e SQS

- **Status:** Aceito
- **Data:** 2026-12-14
- **Substitui em parte:** [ADR 0005](./0005-comunicacao-sincrona-http-e-eventos-internos.md), que não previa broker

## Contexto

O ADR 0005 mantinha os eventos de domínio dentro do processo e registrava que a troca por fila
ocorreria quando houvesse um segundo serviço consumidor. Com três serviços (ADR 0007) e uma Saga
orquestrada (ADR 0008), comandos e eventos precisam de entrega garantida, retentativa e
isolamento de falhas. A conta é AWS Academy Learner Lab: não é possível criar papéis IAM e o
cluster tem poucos nós pequenos.

## Decisão

| Fronteira | Padrão |
| --- | --- |
| Comandos e eventos entre serviços | **Assíncrono**: um tópico **SNS** por ambiente (`oficina-eventos-{ambiente}`) e uma fila **SQS** por serviço (`oficina-{servico}-{ambiente}`), cada uma com **DLQ** |
| Leituras para tela entre serviços (por exemplo, o portal do cliente exibindo o orçamento) | **HTTP síncrono** interno, com timeout curto e resposta degradada |
| Dentro de cada serviço | Eventos de domínio em processo (ADR 0001), inalterado |

Detalhes:

- Todo serviço publica no tópico. Cada fila assina o tópico com **filtro pelo atributo `tipo`**,
  recebendo apenas as mensagens que consome. A lista por serviço está no
  [catálogo de contratos](../contratos/README.md).
- Atributos da mensagem: `tipo`, `versao`, `sagaId` e os cabeçalhos de rastreamento distribuído
  (`traceparent` e `newrelic`), para que o New Relic ligue os três serviços em um único trace.
- Consumo por *long polling* em um processo consumidor dentro de cada serviço. Após **5**
  tentativas a mensagem segue para a DLQ; mensagem em DLQ gera alerta.
- A entrega é **ao menos uma vez** e **sem ordem garantida**; por isso os consumidores são
  idempotentes e toleram reordenação (ADR 0010).
- O tópico é criado no `oficina-infra-k8s`; cada serviço cria a própria fila, a DLQ e a
  assinatura no seu `terraform/`.

## Consequências

**Positivas**

- Funciona com a `LabRole` existente, tem custo desprezível no volume do projeto e não consome
  memória do cluster.
- Serviço fora do ar não perde mensagem: ela aguarda na fila.
- Novos consumidores (por exemplo, relatórios) entram com uma nova assinatura, sem alterar quem
  publica.

**Negativas**

- Acoplamento à AWS. Mitigação: publicação e consumo ficam atrás de portas (`PublicadorDeMensagens`,
  `ConsumidorDeMensagens`); em desenvolvimento local usa-se LocalStack.
- Sem ordenação nem entrega única: a complexidade vai para os consumidores.
- Consistência eventual visível ao usuário (o status da OS muda instantes depois da ação).

## Alternativas consideradas

- **RabbitMQ no cluster**: roteamento mais rico, porém exige StatefulSet, volume persistente e
  memória nos nós, além de operação própria.
- **Kafka (MSK)**: custo e tempo de provisionamento incompatíveis com sessões de laboratório que
  são destruídas ao final.
- **SQS FIFO**: daria ordem e deduplicação por cinco minutos, mas tópicos FIFO limitam o fan-out
  e a deduplicação por janela não dispensa a idempotência no consumidor.
- **EventBridge**: exigiria papéis IAM para os alvos, indisponíveis no Learner Lab.
