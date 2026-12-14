import path from 'node:path'
import url from 'node:url'

/**
 * Configuração do adonis-autoswagger. Gera a especificação OpenAPI a partir das
 * rotas e dos comentários dos controllers, servida em `/docs` (Swagger UI).
 */
const descricaoLinguagemUbiqua = `
**OS Service** do Sistema Integrado de Atendimento e Execução de Serviços de uma oficina mecânica.
Abre a Ordem de Serviço, mantém clientes e veículos e **orquestra a Saga** que coordena o
Execução Service (diagnóstico, peças e fila) e o Billing Service (orçamento e pagamento no
Mercado Pago) por mensagens assíncronas (SNS/SQS).
As URLs REST seguem convenção em inglês; o domínio e esta documentação usam a **Linguagem Ubíqua** em português.

## Agregados e entidades

| Termo | Descrição |
| --- | --- |
| **OrdemServico (OS)** | Raiz de agregado central; ciclo de vida com máquina de estados |
| **ItemOrdemServico** | Linha de serviço ou peça dentro da OS |
| **Cliente** | Dono do veículo; identificado por **Documento** (CPF/CNPJ) |
| **Veiculo** | Identificado por **Placa**; vinculável a um Cliente |
| **SagaDaOrdem** | Estado da transação distribuída da OS: passo atual, prazo e pilha de compensações |
| **Usuario** | Operador administrativo do sistema (autenticação JWT) |

## Objetos de valor

**Documento** (CPF/CNPJ) · **Placa** · **Dinheiro** · **StatusOrdemServico** · **PrioridadeOS**

## Ciclo de vida da Ordem de Serviço

\`RECEBIDA\` → \`EM_DIAGNOSTICO\` → \`AGUARDANDO_APROVACAO\` → \`AGUARDANDO_PAGAMENTO\` → \`EM_EXECUCAO\` → \`FINALIZADA\` → \`ENTREGUE\`

Desvios: \`RECUSADA\` (orçamento recusado, expirado ou pagamento não concluído) e \`CANCELADA\` (cancelamento pela oficina ou falha de um serviço), ambos depois de concluídas as compensações da Saga. A renegociação volta a OS para \`EM_DIAGNOSTICO\`.

Prioridades: \`NORMAL\`, \`ALTA\`. As rotas que movem a Saga respondem **202 Accepted**: o resultado chega pelas mensagens dos outros serviços e aparece em \`GET /work-orders/:id\` (campo \`saga\`).

## Mapeamento rota → domínio

| Rota | Conceito de domínio |
| --- | --- |
| \`/customers\` | Cliente |
| \`/vehicles\` | Veículo |
| \`/work-orders\` | Ordem de Serviço |
| \`/work-orders/:id/tracking\` | Acompanhamento da OS (público) |
| \`/auth/*\`, \`/me\` | Usuário / Autenticação |
| \`/metrics/average-execution-time\` | Tempo médio de execução das OS |

## Autenticação

Toda rota protegida exige **JWT Bearer** (\`Authorization: Bearer <token>\`), assinado em HS256 com o segredo compartilhado. Há dois emissores e dois papéis:

| Papel | Emissor | Como obter | Rotas |
| --- | --- | --- | --- |
| \`admin\` | esta API | \`POST /auth/login\` (e-mail e senha do operador) | Rotas administrativas |
| \`cliente\` | Function Serverless (\`oficina-auth-lambda\`) via API Gateway | \`POST /auth/cpf\` com \`{ "cpf": "111.444.777-35" }\` → valida o CPF, confere existência e status em \`clientes\` e devolve \`{ token, tipo, expiraEm, cliente }\` | **Portal do Cliente** (\`/me/*\`) |

Exceção pública: \`GET /work-orders/:id/tracking\`. O token de cliente carrega \`sub\` (id do cliente), \`cpf\` e \`papel\`; a API nunca aceita o id do cliente pela URL nas rotas \`/me/*\`.

## Códigos de erro

| Código | Significado |
| --- | --- |
| \`RECURSO_NAO_ENCONTRADO\` | Entidade inexistente |
| \`VALIDACAO\` | Dados de entrada inválidos |
| \`REGRA_DE_NEGOCIO_VIOLADA\` | Transição ou operação não permitida no domínio |
| \`CONFLITO_DE_RECURSO\` | Duplicidade (ex.: documento ou placa já cadastrados) |
`.trim()

export default {
  path: path.dirname(url.fileURLToPath(import.meta.url)) + '/../',
  title: 'API - Oficina Mecânica',
  version: '1.0.0',
  description: descricaoLinguagemUbiqua,
  tagIndex: 2,
  snakeCase: true,
  ignore: ['/swagger', '/docs', '/', '/health', '/health/ready'],
  preferredPutPatch: 'PUT',
  common: {
    parameters: {},
    headers: {},
  },
  securitySchemes: {
    BearerAuth: {
      type: 'http',
      scheme: 'bearer',
      bearerFormat: 'JWT',
    },
  },
  authMiddlewares: ['auth'],
  defaultSecurityScheme: 'BearerAuth',
  persistAuthorization: true,
}
