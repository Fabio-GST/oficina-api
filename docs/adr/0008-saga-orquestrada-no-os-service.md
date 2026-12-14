# ADR 0008 — Saga orquestrada, com o orquestrador no OS Service

- **Status:** Aceito
- **Data:** 2026-12-14

## Contexto

Com a divisão do ADR 0007, o ciclo de uma Ordem de Serviço atravessa três serviços e três bancos:
abrir a OS, diagnosticar, orçar, aprovar, cobrar, reservar peças, executar. Não há transação
distribuída; é preciso coordenar os passos e desfazer os já concluídos quando um deles falha. O
enunciado admite Saga orquestrada ou coreografada e pede que a escolha seja justificada.

## Decisão

Adota-se a **Saga orquestrada**. O orquestrador é um componente do **OS Service**, que envia
comandos aos outros serviços e reage aos eventos de resposta. Os contratos estão em
[`docs/contratos`](../contratos/README.md).

Motivos:

- O fluxo é **linear** e a OS já possui uma máquina de estados (`StatusOrdemServico`); a Saga é a
  extensão natural dela.
- Há **esperas humanas longas** (diagnóstico, aprovação, pagamento). Um estado central com prazo
  por passo torna os timeouts explícitos.
- A compensação depende de **quais passos já ocorreram**; com o estado em um só lugar a decisão é
  simples e testável.
- O andamento fica consultável em uma tabela, o que facilita suporte, dashboard e demonstração.

### Passos e compensações

| # | Passo | Dono | Comando | Resposta de sucesso | Status da OS | Compensação |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | Abrir OS | OS | — | — | `RECEBIDA` | Cancelar OS |
| 2 | Diagnóstico | Execução | `IniciarDiagnostico` | `DiagnosticoIniciado`, `DiagnosticoConcluido` | `EM_DIAGNOSTICO` | `CancelarDiagnostico` |
| 3 | Orçamento | Billing | `GerarOrcamento` | `OrcamentoGerado` | `AGUARDANDO_APROVACAO` | `CancelarOrcamento` |
| 4 | Aprovação | Billing | — (ação do cliente) | `OrcamentoAprovado`, `CobrancaGerada` | `AGUARDANDO_PAGAMENTO` | `CancelarOrcamento` |
| 5 | Pagamento | Billing | — (webhook Mercado Pago) | `PagamentoConfirmado` | `AGUARDANDO_PAGAMENTO` | `EstornarPagamento` |
| 6 | Reserva e fila | Execução | `ReservarPecasEEnfileirar` | `ExecucaoEnfileirada` | `EM_EXECUCAO` | `LiberarReservas` |
| 7 | Execução | Execução | — (ação do mecânico) | `ExecucaoFinalizada` | `FINALIZADA` | — |

A entrega do veículo (`ENTREGUE`) é local ao OS Service e ocorre após o fim da Saga.

### Falhas tratadas

| Falha | Evento | Compensações (ordem inversa) | Status final |
| --- | --- | --- | --- |
| Diagnóstico inviável | `DiagnosticoFalhou` | — | `CANCELADA` |
| Orçamento recusado | `OrcamentoRecusado` | `CancelarDiagnostico` | `RECUSADA` |
| Orçamento expirado | `OrcamentoExpirado` | `CancelarDiagnostico` | `CANCELADA` |
| Pagamento recusado ou expirado | `PagamentoRecusado` | `CancelarOrcamento`, `CancelarDiagnostico` | `CANCELADA` |
| Peças indisponíveis após o pagamento | `ReservaDePecasFalhou` | `EstornarPagamento`, `CancelarOrcamento`, `CancelarDiagnostico` | `CANCELADA` |
| Comando sem resposta no prazo | timeout do orquestrador | as do passo em que parou | `CANCELADA` |

Uma compensação que falha (por exemplo `EstornoFalhou`) não é desfeita: a Saga vai para o estado
`FALHA_NA_COMPENSACAO`, gera alerta e exige ação manual.

### Estado

Tabela `sagas` no MySQL do OS Service: `id`, `ordem_servico_id`, `estado`, `passo_atual`,
`prazo_do_passo`, `dados` (identificadores devolvidos pelos outros serviços, como `orcamentoId` e
`pagamentoId`) e `historico` (cada comando enviado e evento recebido, com horário). Estados:
`EM_ANDAMENTO`, `COMPENSANDO`, `CONCLUIDA`, `COMPENSADA`, `FALHA_NA_COMPENSACAO`.

A transição da Saga, a mudança de status da OS e a gravação do próximo comando ocorrem na **mesma
transação local** (ADR 0010).

### Mudanças na máquina de estados da OS

- Novos status: `AGUARDANDO_PAGAMENTO` e `CANCELADA` (terminal).
- A renegociação (`AGUARDANDO_APROVACAO` → `EM_DIAGNOSTICO`) é mantida: o orquestrador cancela o
  orçamento vigente e reenvia `IniciarDiagnostico` com `revisao` incrementada.

## Consequências

**Positivas**

- Um único lugar descreve o fluxo e as compensações; os outros serviços só conhecem os seus
  comandos e eventos.
- Timeouts, retentativas e histórico ficam visíveis e auditáveis.

**Negativas**

- O OS Service concentra a coordenação: se ficar indisponível, as Sagas em andamento esperam (as
  mensagens permanecem na fila e são processadas na volta).
- Risco de o orquestrador acumular regra de negócio dos outros contextos. Mitigação: ele decide
  apenas **qual o próximo passo**; cálculo de orçamento, cobrança e reserva permanecem nos donos.

## Alternativas consideradas

- **Coreografia**: menos acoplamento a um coordenador e é o estilo das Políticas atuais (ADR
  0001), mas o fluxo ficaria implícito, espalhado em três repositórios, e a ordem das
  compensações dependeria de cada serviço conhecer o que os outros já fizeram.
- **Orquestrador como quarto serviço**: isolaria a coordenação, ao custo de mais um repositório,
  banco e pipeline, sem ganho enquanto existir uma única Saga.
- **Motor de workflow (Step Functions, Temporal)**: Step Functions exigiria papéis IAM que o
  Learner Lab não permite criar; Temporal exigiria operar mais um cluster.
