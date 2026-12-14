# Saga ponta a ponta (BDD)

Cenários BDD em Gherkin, em português, executados com **Cucumber.js** contra os três
microsserviços reais rodando juntos. O ambiente sobe com Docker Compose e usa o
**LocalStack** no papel de SNS, SQS e DynamoDB.

```
e2e/
  docker-compose.yml          # OS, Billing, Execução, MySQL, PostgreSQL e LocalStack
  localstack/criar-recursos.sh # tópico, filas + DLQ, assinaturas filtradas, tabela DynamoDB
  features/                    # cenários em Gherkin (# language: pt)
  passos/                      # definições dos passos
  suporte/                     # World do Cucumber, clientes HTTP, fila espiã
```

## Pré-requisitos

- Docker com Docker Compose.
- Os três repositórios clonados lado a lado, na mesma pasta pai:

```
<pasta>/
  oficina-api/
  oficina-billing-service/
  oficina-execucao-service/
```

O compose constrói as imagens a partir das cópias locais dos repositórios. Para testar
outra versão de um serviço, troque a branch na pasta dele.

## Como rodar

```bash
npm run saga:subir   # constrói as imagens e espera os serviços ficarem saudáveis
npm run test:bdd     # roda os cenários (relatório em e2e/relatorio/saga.html)
npm run saga:descer  # derruba tudo e apaga os volumes
```

| Serviço | Endereço local |
| --- | --- |
| OS Service | <http://localhost:4333> (Swagger em `/docs`) |
| Billing Service | <http://localhost:4334/billing> |
| Execução Service | <http://localhost:4335/execucao> |
| LocalStack | <http://localhost:4566> |

As portas 43xx evitam conflito com a 3333 de desenvolvimento e com a 3334 usada pelos
testes funcionais.

## Como o ambiente imita a AWS

- O script `localstack/criar-recursos.sh` cria o tópico `oficina-eventos-local`, uma fila com
  DLQ por serviço e a tabela `oficina-execucao-local`.
- O filtro de cada assinatura é lido do `terraform/variables.tf` do próprio serviço. Assim, o
  ambiente local usa exatamente os mesmos filtros que vão para a AWS.
- Os serviços apontam para o LocalStack pela variável padrão do SDK, `AWS_ENDPOINT_URL`, sem
  nenhum código específico para o ambiente local.
- O Billing roda com o gateway de pagamento simulado (sem token do Mercado Pago). A rota de
  simulação faz o papel do webhook de pagamento aprovado.
- Uma quarta fila, a **espiã**, assina o tópico sem filtro. Os cenários usam essa fila para ver
  a sequência de mensagens de cada OS e para reentregar uma mensagem já processada.

## Cenários

| Funcionalidade | Cenário | O que comprova |
| --- | --- | --- |
| Saga da OS | Fluxo feliz, da abertura à entrega | Diagnóstico → orçamento → aprovação → pagamento → reserva e fila → execução → entrega |
| Saga da OS | Orçamento recusado pelo cliente | Compensação `CancelarDiagnostico`; OS `RECUSADA` só depois da compensação confirmada |
| Saga da OS | Falta de peça depois do pagamento | `ReservaDePecasFalhou` dispara `EstornarPagamento`, `CancelarOrcamento` e `CancelarDiagnostico`, nessa ordem; pagamento `ESTORNADO`; nenhuma peça reservada; OS `CANCELADA` |
| Resiliência | Mensagem entregue duas vezes | O consumidor idempotente descarta a cópia: um único `GerarOrcamento` e a Saga segue na mesma revisão |
| Resiliência | Billing fora do ar | O `GerarOrcamento` espera na fila do Billing e é processado quando o serviço volta; nenhuma etapa se perde |

Depois de cada cenário, um gancho valida **todas** as mensagens da OS que passaram pelo
barramento contra o contrato comum
([`docs/contratos/mensagens.schema.json`](../docs/contratos/mensagens.schema.json)). Se algum
serviço publicar algo fora do contrato, o cenário falha.

## Por que não roda no CI

A suíte precisa dos três repositórios, que são privados e independentes, e de cerca de 5 GB de
imagens. Cada repositório continua testando a sua parte da Saga no próprio CI, com testes de
integração validados contra o mesmo contrato. Esta suíte é a verificação integrada, feita
localmente antes de promover as versões para a `homolog`.
