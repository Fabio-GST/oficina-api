# Condições de alerta (RFC 0004 e Fase 4)

Crie uma _policy_ `oficina` em **Alerts → Alert conditions → New condition (NRQL)** e cadastre
as condições abaixo: as cinco da Fase 3 e as quatro da Saga e da mensageria (Fase 4). Ligue a policy a um canal (e-mail do time) em _Workflows_.

| #   | Condição                       | NRQL                                                                                                                                                                                 | Limiar (critical)             | Janela |
| --- | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------- | ------ |
| 1   | Erros no processamento de OS   | `SELECT percentage(count(*), WHERE error IS true) FROM Transaction WHERE appName LIKE 'oficina-api-%' AND (request.uri LIKE '/work-orders%' OR request.uri LIKE '/me/work-orders%')` | `> 5` por pelo menos 5 min    | 1 min  |
| 2   | Falha nas integrações          | `SELECT count(*) FROM IntegracaoFalhou WHERE appName LIKE 'oficina-api-%'`                                                                                                           | `>= 1` em 5 min               | 5 min  |
| 3   | Degradação de latência (Apdex) | `SELECT apdex(duration, t: 0.5) FROM Transaction WHERE appName LIKE 'oficina-api-%'`                                                                                                 | `< 0.7` por pelo menos 10 min | 1 min  |
| 4a  | Pods em CrashLoopBackOff       | `SELECT uniqueCount(podName) FROM K8sContainerSample WHERE clusterName = 'oficina' AND namespaceName LIKE 'oficina-%' AND reason = 'CrashLoopBackOff'`                               | `>= 1` por pelo menos 5 min   | 1 min  |
| 4b  | Réplicas disponíveis da API    | `SELECT latest(podsAvailable) FROM K8sDeploymentSample WHERE clusterName = 'oficina' AND namespaceName = 'oficina-prod' AND deploymentName = 'oficina-api'`                          | `< 2` por pelo menos 5 min    | 1 min  |
| 5   | Uptime do healthcheck          | monitor Synthetics **Ping** em `GET {gateway}/health` (5 min) — condição _Synthetics → Monitor failure_                                                                              | 2 falhas consecutivas         | —      |

Observações:

- Em `hml` o Deployment roda com 1 réplica; a condição 4b vale para `oficina-prod`.
- A condição 1 cobre "falhas no processamento de ordens de serviço" (requisito do enunciado);
  erros 4xx de validação não contam como `error` no APM, apenas 5xx e exceções.
- Para a condição 5 o New Relic exige o monitor criado antes (a URL do gateway sai em
  `/oficina/<amb>/gateway/url` no SSM).

## Saga e mensageria (Fase 4)

Os eventos vêm dos três serviços (`FilaDeMensagens`) e do orquestrador no OS Service
(`SagaEncerrada`, `SagaPrazoVencido`). Use a mesma policy `oficina`.

| #   | Condição                  | NRQL                                                                                           | Limiar (critical)            | Janela |
| --- | ------------------------- | ---------------------------------------------------------------------------------------------- | ---------------------------- | ------ |
| 6   | Mensagens na DLQ          | `SELECT max(visiveis) FROM FilaDeMensagens WHERE fila = 'dlq' FACET servico`                   | `> 0` por pelo menos 5 min   | 5 min  |
| 7   | Saga parada               | `SELECT count(*) FROM SagaPrazoVencido WHERE passo IN ('ORCAMENTO', 'RESERVA', 'COMPENSACAO')` | `>= 1` em 15 min             | 15 min |
| 8   | Falha na compensação      | `SELECT count(*) FROM SagaEncerrada WHERE estado = 'FALHA_NA_COMPENSACAO'`                     | `>= 1` em 5 min              | 5 min  |
| 9   | Fila acumulando (warning) | `SELECT max(visiveis) FROM FilaDeMensagens WHERE fila = 'principal' FACET servico`             | `> 50` por pelo menos 10 min | 5 min  |

Observações:

- **6:** uma mensagem só chega à DLQ depois de 5 entregas sem sucesso (`maxReceiveCount`). O
  alerta pede ação: corrigir a causa no serviço indicado pelo facet e reenviar a DLQ para a fila
  (_SQS → Start DLQ redrive_). Cada serviço também tem um alarme do CloudWatch na sua DLQ, criado
  pelo Terraform do próprio repositório.
- **7:** só os passos com prazo técnico de resposta (`PRAZO_RESPOSTA_MINUTOS`, 30 min) contam:
  orçamento, reserva de peças e compensações. Vencer a aprovação, o pagamento ou o diagnóstico é
  decisão do cliente ou da oficina, e a Saga já trata como desistência. O evento sai quando o laço
  de prazos encontra a Saga parada; a própria Saga compensa ou reenvia a compensação, e o alerta
  avisa que um serviço deixou de responder.
- **8:** a Saga esgotou os reenvios de uma compensação ou recebeu `EstornoFalhou`. A OS fica com o
  motivo registrado e exige ação manual (por exemplo, estornar pelo painel do Mercado Pago).
- **9:** um backlog que não esvazia indica consumidor parado ou lento; costuma vir antes do
  alerta 6.
- Configure `Fill data gaps` como _Last known value_ nas condições 6 e 9: o evento é medido a cada
  minuto e um intervalo sem dado não deve fechar o incidente.
