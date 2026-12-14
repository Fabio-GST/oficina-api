# language: pt
Funcionalidade: Saga da Ordem de Serviço entre os três microsserviços
  Como oficina mecânica
  Quero que a abertura de uma OS coordene diagnóstico, orçamento, pagamento e execução
  Para que o serviço só comece pago e qualquer desistência desfaça o que já foi feito

  Contexto:
    Dado que o atendente está autenticado
    E que o Execução oferece o serviço "Troca de óleo" por R$ 120
    E que o estoque tem a peça "Filtro de óleo" por R$ 30 com 5 unidades
    E que o estoque tem a peça "Pastilha de freio" por R$ 80 com 1 unidade
    E uma OS aberta para um novo cliente

  Cenário: Fluxo feliz, da abertura à entrega do veículo
    Quando o mecânico conclui o diagnóstico com os itens:
      | item           | quantidade |
      | Troca de óleo  | 1          |
      | Filtro de óleo | 1          |
    Então o Billing gera o orçamento de R$ 150
    E a OS fica "AGUARDANDO_APROVACAO"
    Quando o cliente aprova o orçamento
    Então a OS fica "AGUARDANDO_PAGAMENTO"
    Quando o Mercado Pago confirma o pagamento
    Então a OS entra na fila de execução
    E 1 unidade de "Filtro de óleo" fica reservada no estoque
    Quando o mecânico executa o serviço
    Então a OS fica "FINALIZADA" e a Saga "CONCLUIDA"
    Quando o atendente entrega o veículo
    Então a OS fica "ENTREGUE"

  Cenário: Orçamento recusado pelo cliente desfaz o diagnóstico
    Quando o mecânico conclui o diagnóstico com os itens:
      | item          | quantidade |
      | Troca de óleo | 1          |
    Então o Billing gera o orçamento de R$ 120
    Quando o cliente recusa o orçamento
    Então a Saga envia as compensações nesta ordem:
      | CancelarDiagnostico |
    E o diagnóstico fica "CANCELADO" no Execução
    E a OS termina "RECUSADA" com a Saga compensada

  Cenário: Falta de peça depois do pagamento estorna a cobrança
    Quando o mecânico conclui o diagnóstico com os itens:
      | item              | quantidade |
      | Troca de óleo     | 1          |
      | Pastilha de freio | 2          |
    Então o Billing gera o orçamento de R$ 280
    Quando o cliente aprova o orçamento
    E o Mercado Pago confirma o pagamento
    Então o Execução responde "ReservaDePecasFalhou"
    E a Saga envia as compensações nesta ordem:
      | EstornarPagamento   |
      | CancelarOrcamento   |
      | CancelarDiagnostico |
    E o pagamento fica "ESTORNADO" no Billing
    E nenhuma unidade de "Pastilha de freio" fica reservada no estoque
    E a OS termina "CANCELADA" com a Saga compensada
