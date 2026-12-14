# ADR 0007 — Divisão em três microsserviços

- **Status:** Aceito
- **Data:** 2026-12-14

## Contexto

Até a Fase 3 a aplicação é um monólito modular: sete módulos (`autenticacao`, `clientes`,
`veiculos`, `servicos`, `estoque`, `ordens-servico`, `pagamento`) em um único processo e um único
MySQL. A Fase 4 exige no mínimo três microsserviços, cada um com repositório, infraestrutura e
banco próprios, sendo ao menos um banco relacional e um não relacional, e proíbe que um serviço
acesse o banco de outro.

Os módulos já se comunicam apenas por eventos de domínio (ADR 0001) e por portas com adaptadores
anticorrupção (`ordens-servico/interface-adapters/gateways/acl`), o que torna o corte viável sem
reescrever agregados.

## Decisão

| Serviço | Repositório | Responsabilidade | Módulos de origem | Banco |
| --- | --- | --- | --- | --- |
| **OS Service** | `oficina-os-service` (este repositório, renomeado) | Clientes, veículos, abertura e status da OS, histórico, portal do cliente, login administrativo, orquestração da Saga | `autenticacao`, `clientes`, `veiculos`, `ordens-servico` | MySQL 8 (RDS) |
| **Billing Service** | `oficina-billing-service` | Orçamento, aprovação e recusa, cobrança e pagamento via Mercado Pago, estorno, nota fiscal | `pagamento` e o serviço de domínio `calculadora-orcamento` | PostgreSQL (RDS) |
| **Execução Service** | `oficina-execucao-service` | Diagnóstico, fila de execução, catálogo de serviços, estoque e reserva de peças | `servicos`, `estoque` | DynamoDB |

Regras que decorrem da divisão:

- Cada repositório carrega `terraform/` (banco e filas do serviço), `k8s/`, `Dockerfile` e pipeline
  próprios. O `oficina-infra-k8s` mantém apenas o que é compartilhado (cluster, gateway, tópico de
  eventos, observabilidade).
- Os itens da OS (serviços e peças, com preço) passam a nascer no **diagnóstico**, dentro do
  Execução Service, que é o dono do catálogo e do estoque. O OS Service guarda uma cópia para
  consulta, recebida por evento.
- O orçamento deixa de ser um cálculo dentro do agregado `OrdemServico` e passa a ser um agregado
  do Billing Service.
- Os três serviços usam AdonisJS 6 e TypeScript, com a mesma estrutura de Clean Architecture.

## Consequências

**Positivas**

- A divisão segue as áreas do negócio citadas pelo enunciado (atendimento, diagnóstico e
  execução, cobrança), que mudam por motivos e em ritmos diferentes.
- Cada serviço escala e é implantado sozinho; uma falha no Billing não impede abrir uma OS.
- DynamoDB atende bem à fila de execução e ao estoque (leitura por chave, escrita condicional
  para reserva) e cumpre a exigência de NoSQL sem servidor para manter.

**Negativas**

- Consultas que antes eram um `JOIN` (OS com itens, preços e pagamento) passam a depender de
  cópias locais alimentadas por evento ou de chamadas HTTP entre serviços.
- Código compartilhado (`app/shared`: entidade, objeto de valor, `Dinheiro`, erros) é copiado
  para os três repositórios. Aceita-se a duplicação para não criar uma biblioteca comum que
  acople os ciclos de entrega.
- Três bancos e três pipelines aumentam o custo e o tempo de provisionamento no Learner Lab.

## Alternativas consideradas

- **Estoque e catálogo no OS Service**: manteria o OS Service como "cadastros", mas deixaria o
  Execução Service sem dados próprios relevantes e sem compensação real (liberar reserva).
- **Serviço de cadastro separado (clientes e veículos)**: quarto serviço sem ganho para o fluxo
  avaliado; aumentaria custo e número de chamadas síncronas.
- **Biblioteca npm compartilhada para o kernel de domínio**: adiaria a duplicação, porém exigiria
  registro privado e versionamento coordenado.
