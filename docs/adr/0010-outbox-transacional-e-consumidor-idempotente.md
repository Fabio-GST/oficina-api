# ADR 0010 — Outbox transacional e consumidor idempotente

- **Status:** Aceito
- **Data:** 2026-12-14

## Contexto

Com mensageria entre serviços (ADR 0009), duas falhas tornariam a Saga (ADR 0008) insegura:

1. **Escrita dupla**: gravar no banco e publicar na fila são operações separadas. Se o processo
   cair entre elas, o estado muda e a mensagem se perde, ou o contrário.
2. **Reentrega**: o SQS entrega ao menos uma vez. Sem proteção, um `EstornarPagamento` repetido
   estornaria duas vezes e um `ReservarPecasEEnfileirar` repetido reservaria em dobro.

## Decisão

### Publicação: outbox

- Toda mensagem a publicar é gravada em uma tabela `mensagens_a_publicar` **na mesma transação**
  que altera o agregado (e, no OS Service, o estado da Saga).
- Um **publicador** dentro do serviço lê as pendentes em ordem de criação, publica no tópico e
  marca como publicadas. Falha de publicação mantém a mensagem pendente para nova tentativa.
- O adaptador implementa a porta `DespachanteDeEventos` já existente, de modo que agregados e
  casos de uso não mudam.
- No Execução Service (DynamoDB) a gravação do item e da mensagem usa `TransactWriteItems`; o
  publicador lê as pendentes por índice.

### Consumo: idempotência

- Toda mensagem tem um `id` único (ver envelope em [`docs/contratos`](../contratos/README.md)).
- O consumidor grava o `id` em `mensagens_processadas` **na mesma transação** do efeito. Se o
  `id` já existe, a mensagem é confirmada sem repetir o efeito.
- Operações externas levam chave de idempotência derivada da mensagem: as chamadas ao Mercado
  Pago usam o cabeçalho `X-Idempotency-Key` com o `id` do comando.
- Os manipuladores também verificam o estado atual antes de agir (por exemplo, cancelar um
  orçamento já cancelado é sucesso), o que cobre reordenação.
- A mensagem só é removida da fila depois do commit. Erro mantém a mensagem na fila; após cinco
  tentativas ela vai para a DLQ.

### Retenção

`mensagens_a_publicar` publicadas e `mensagens_processadas` são removidas após 14 dias, prazo
igual à retenção máxima do SQS.

## Consequências

**Positivas**

- Não há estado alterado sem mensagem nem mensagem sem estado; o rollback da Saga é seguro mesmo
  com quedas e reentregas.
- A tabela de saída serve de trilha de auditoria do que cada serviço publicou.

**Negativas**

- Latência adicional entre o commit e a publicação (intervalo do publicador, inicialmente 1 s).
- Mais duas tabelas por serviço e um processo em segundo plano para manter e monitorar.
- Com várias réplicas, publicadores concorrem pelas mesmas linhas. Mitigação: leitura com
  `FOR UPDATE SKIP LOCKED` em MySQL e PostgreSQL e escrita condicional no DynamoDB; ainda assim
  pode haver publicação duplicada, absorvida pela idempotência do consumidor.

## Alternativas consideradas

- **Publicar logo após o commit, sem outbox**: é o comportamento atual do barramento em memória;
  perde a mensagem se o processo cair no intervalo.
- **Captura de alterações (Debezium, DynamoDB Streams)**: elimina o publicador, mas adiciona
  infraestrutura e difere entre os três bancos.
- **Confiar na deduplicação do SQS FIFO**: cobre apenas cinco minutos e não protege efeitos
  externos como o estorno.
