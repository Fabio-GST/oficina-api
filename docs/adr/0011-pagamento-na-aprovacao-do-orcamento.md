# ADR 0011 — Pagamento na aprovação do orçamento, via Mercado Pago

- **Status:** Aceito
- **Data:** 2026-12-14

## Contexto

Até a Fase 3 a cobrança nasce quando a OS é finalizada (Política `gerar-cobranca-ao-finalizar`) e
o pagamento é registrado manualmente por um usuário administrativo. A Fase 4 exige integração com
o Mercado Pago, atualização do status da OS após o pagamento e uma Saga com compensação em
qualquer etapa.

Com a cobrança ao final, o pagamento fica fora do trecho em que há algo a desfazer: a execução já
ocorreu e não existe compensação para ela.

## Decisão

- O pagamento passa a ocorrer **após a aprovação do orçamento e antes da execução**. Ao aprovar,
  o Billing Service cria a cobrança no Mercado Pago e devolve o link de pagamento; a OS fica em
  `AGUARDANDO_PAGAMENTO` até a confirmação.
- A confirmação chega por **webhook** do Mercado Pago no Billing Service, que valida a assinatura
  (`x-signature`), consulta o pagamento na API e publica `PagamentoConfirmado` ou
  `PagamentoRecusado`.
- A compensação de um pagamento confirmado é o **estorno integral** pela API do Mercado Pago,
  acionado pelo comando `EstornarPagamento` (ADR 0008).
- A cobrança expira em 24 horas; expirada, o Billing publica `PagamentoRecusado` com o motivo
  `EXPIRADO`.
- Usam-se as credenciais de **teste** do Mercado Pago em homologação e produção do projeto. O
  token fica no Secrets Manager e chega ao pod como Secret do Kubernetes.
- Em homologação existe um endpoint de simulação de webhook, protegido por segredo, para testes
  automatizados e como contingência na demonstração. Ele não é implantado em produção.
- A Política `gerar-cobranca-ao-finalizar` e o registro manual de pagamento são removidos. A
  emissão de nota fiscal continua ocorrendo após a confirmação do pagamento.

## Consequências

**Positivas**

- A Saga ganha uma compensação financeira real e demonstrável (estorno quando faltam peças).
- A oficina só reserva peças e ocupa a fila de execução com o pagamento garantido.
- O registro de pagamento deixa de depender de ação manual.

**Negativas**

- **Muda uma regra de negócio** das fases anteriores: o cliente paga antes do serviço. Custos
  descobertos durante a execução exigem um novo orçamento (fora do escopo desta fase).
- Os testes funcionais `fluxo_os.spec.ts` e `pagamentos.spec.ts` precisam ser reescritos.
- Dependência de um serviço externo no caminho crítico. Mitigação: a cobrança é criada de forma
  assíncrona com retentativa e chave de idempotência (ADR 0010), e a expiração libera a OS.
- O estorno pode falhar ou demorar; o caso é tratado como `FALHA_NA_COMPENSACAO`, com alerta.

## Alternativas consideradas

- **Manter a cobrança na finalização**: preserva a regra atual, mas deixa a Saga sem
  compensação de pagamento e o passo "pagamento" depois do último passo compensável.
- **Pré-autorização na aprovação e captura na finalização**: é o modelo mais fiel ao negócio,
  porém só vale para cartão de crédito e tem prazo de captura curto; fica registrado como
  evolução.
- **Sinal na aprovação e saldo na entrega**: duas cobranças e duas compensações, com
  complexidade desproporcional ao objetivo da fase.
