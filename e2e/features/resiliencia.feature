# language: pt
Funcionalidade: Resiliência da mensageria da Saga
  Como oficina mecânica
  Quero que mensagens repetidas e serviços fora do ar não quebrem a Saga
  Para que a OS avance uma única vez e nenhum pedido se perca

  Contexto:
    Dado que o atendente está autenticado
    E que o Execução oferece o serviço "Alinhamento" por R$ 90

  Cenário: Mensagem entregue duas vezes é processada uma única vez
    Dado uma OS aberta para um novo cliente
    Quando o mecânico conclui o diagnóstico com os itens:
      | item        | quantidade |
      | Alinhamento | 1          |
    Então o Billing gera o orçamento de R$ 90
    Quando a mensagem "DiagnosticoConcluido" é entregue de novo
    Então a OS recebe um único "GerarOrcamento"
    E a OS continua "AGUARDANDO_APROVACAO" na revisão 1

  Cenário: Billing fora do ar não perde o pedido de orçamento
    Dado que o Billing Service está fora do ar
    E uma OS aberta para um novo cliente
    Quando o mecânico conclui o diagnóstico com os itens:
      | item        | quantidade |
      | Alinhamento | 1          |
    Então o pedido "GerarOrcamento" fica esperando na fila do Billing
    E a OS continua "EM_DIAGNOSTICO"
    Quando o Billing Service volta
    Então o Billing gera o orçamento de R$ 90
    E a OS fica "AGUARDANDO_APROVACAO"
