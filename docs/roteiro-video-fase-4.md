# Roteiro do vídeo — Fase 4 (até 15 minutos)

Demonstrar os quatro itens exigidos: **fluxo completo de uma OS pelos microsserviços**,
**Saga com tratamento de falhas**, **deploy automatizado de um microsserviço com validação de
testes** e **monitoramento e rastreamento dos fluxos distribuídos**.

## Preparação (antes de gravar)

Infraestrutura (ordem de provisionamento):

- [ ] _Start Lab_ e credenciais novas: `scripts/atualizar-credenciais-aws.sh` (repo
      `oficina-infra-k8s`) e os secrets `AWS_*` atualizados nos seis repositórios.
- [ ] `oficina-infra-k8s` aplicado (EKS, Traefik por namespace, tópico SNS, gateway com
      `HABILITAR_GATEWAY=true`) e `oficina-infra-db` aplicado (RDS MySQL).
- [ ] Deploy em `homolog` dos três serviços (cada CD cria as próprias filas, banco e SSM) e da
      Lambda de CPF.
- [ ] `kubectl get pods -n oficina-hml` com `oficina-api`, `oficina-billing-service` e
      `oficina-execucao-service` em `Running`.
- [ ] `GATEWAY=$(aws ssm get-parameter --name /oficina/hml/gateway/url --query Parameter.Value --output text)`

Dados e ferramentas:

- [ ] Postman com as três especificações importadas (`$GATEWAY/swagger`,
      `$GATEWAY/billing/swagger`, `$GATEWAY/execucao/swagger`) e as variáveis `gateway_url`,
      `token_admin` e `token_cliente`.
- [ ] Catálogo cadastrado no Execução: um serviço (troca de pastilhas, R$ 80) e duas peças
      (pastilha com estoque 1, disco com estoque 5).
- [ ] Mercado Pago: `MERCADO_PAGO_ACCESS_TOKEN` de teste e um comprador de teste logado numa aba
      anônima. Plano B: rota de simulação do hml (`POST /billing/webhooks/mercado-pago/simulation`
      com o header `x-simulacao-segredo`).
- [ ] New Relic aberto no dashboard "Oficina — Tech Challenge Fase 4", na página
      _Saga e mensageria_, e a lista de alertas da policy `oficina`.
- [ ] Console AWS com abas para SQS (as três filas e DLQs) e DynamoDB (`oficina-execucao-hml`).
- [ ] Uma mudança trivial preparada numa branch do `oficina-billing-service` (por exemplo, a
      descrição do Swagger) para abrir o PR ao vivo.

## Cena a cena

| #   | Tempo       | Cena                               | O que mostrar                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | Fala-chave                                                                                                                                   |
| --- | ----------- | ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | 0:00–1:15   | Abertura                           | [Visão geral da arquitetura](./arquitetura/visao-geral-fase-4.md): os três serviços, os três bancos, o tópico SNS e as filas; os seis repositórios no GitHub                                                                                                                                                                                                                                                                                                                                                                                                         | "Três microsserviços, cada um com repositório, banco e pipeline próprios; nenhum acessa o banco do outro, e eles conversam só por mensagens" |
| 2   | 1:15–2:15   | Infraestrutura                     | `kubectl get pods,ingress -n oficina-hml`; console: RDS MySQL e PostgreSQL, tabela DynamoDB, tópico SNS e as três filas com DLQ                                                                                                                                                                                                                                                                                                                                                                                                                                      | "SQL no OS e no Billing, NoSQL no Execução; cada serviço cria a própria fila com DLQ e a assinatura filtrada por tipo"                       |
| 3   | 2:15–6:15   | **Fluxo completo da OS**           | Login admin; `POST /customers`, `/vehicles`, `/work-orders` → `GET /work-orders/{id}` com `saga.passo = DIAGNOSTICO`. No Execução: `POST /execucao/work-orders/{id}/diagnosis/start`, `/items` (serviço + 1 disco), `/completion` → OS `AGUARDANDO_APROVACAO`. Login do cliente por CPF; `GET /billing/budgets/{id}`; `POST /billing/budgets/{id}/approval` → link do Mercado Pago; pagar no checkout de teste → OS `EM_EXECUCAO`; `GET /execucao/work-orders/{id}/execution`; `start` e `completion` → OS `FINALIZADA` e `saga.estado = CONCLUIDA`, com o histórico | "Cada passo é uma mensagem: o OS manda um comando, o serviço responde com um evento e o orquestrador decide o próximo passo"                 |
| 4   | 6:15–8:45   | **Saga com falha e compensação**   | Nova OS com **2 pastilhas** (estoque 1); aprovar e pagar → `ReservaDePecasFalhou`. Mostrar `saga.historico`: `CompensacaoIniciada` e depois `CompensacaoConcluida` para `EstornarPagamento`, `CancelarOrcamento` e `CancelarDiagnostico`, nessa ordem, até `SagaCompensada`; OS `CANCELADA`; pagamento `ESTORNADO` no Billing (e no painel do Mercado Pago)                                                                                                                                                                                                          | "As compensações saem uma por vez, na ordem inversa, e a OS só muda de status quando a última é confirmada"                                  |
| 5   | 8:45–9:45   | Resiliência                        | `kubectl scale deploy/oficina-billing-service --replicas=0 -n oficina-hml`; abrir e diagnosticar uma OS → `GerarOrcamento` fica na fila `oficina-billing-hml` (console SQS); voltar para 1 réplica → orçamento gerado. Citar a DLQ e o consumidor idempotente                                                                                                                                                                                                                                                                                                        | "A fila segura o comando enquanto o serviço está fora; outbox e idempotência garantem que nada se perde nem se repete"                       |
| 6   | 9:45–12:00  | **Deploy automatizado com testes** | Abrir o PR no `oficina-billing-service` → checks obrigatórios (lint, testes, cobertura ≥ 90%, Quality Gate do SonarCloud, manifestos e Terraform) → merge bloqueado até ficar verde → merge em `homolog` → CD: Terraform, imagem no GHCR, ConfigMap da infraestrutura, `kubectl apply -k`, migrations e rollout; nova versão no `/billing/docs`                                                                                                                                                                                                                      | "Cada serviço tem pipeline independente; a `main` e a `homolog` só aceitam PR com os checks verdes"                                          |
| 7   | 12:00–14:15 | **Monitoramento e rastreamento**   | New Relic: página _Saga e mensageria_ (Sagas por estado, duração, compensações por passo, DLQs); página _Microsserviços_; abrir o **trace distribuído** da OS do fluxo feliz com spans dos três serviços ligados pela fila; logs filtrados pelo `trace.id`; condições de alerta de DLQ, Saga parada e falha na compensação                                                                                                                                                                                                                                           | "O contexto do trace viaja como atributo da mensagem, então a Saga de uma OS aparece como um único trace atravessando os três serviços"      |
| 8   | 14:15–15:00 | Qualidade e encerramento           | Saída do `npm run test:bdd` (5 cenários da Saga com LocalStack), cobertura nos READMEs, ADRs 0007–0012; infraestrutura destruída ao fim da sessão                                                                                                                                                                                                                                                                                                                                                                                                                    | "BDD da Saga ponta a ponta, mais de 80% de cobertura em todos os serviços e decisões registradas"                                            |

## Dicas de gravação

- Deixe as requisições salvas no Postman na ordem do roteiro, com scripts que gravam `ordemId`,
  `orcamentoId` e os tokens em variáveis.
- O trace distribuído leva cerca de 1 minuto para aparecer no New Relic: rode o fluxo feliz no
  começo e abra o trace só na cena 7.
- Se o checkout do Mercado Pago demorar, use a rota de simulação do hml e mostre o webhook
  assinado no log do Billing.
- Grave a cena 6 enquanto o CD roda e corte a espera na edição.
